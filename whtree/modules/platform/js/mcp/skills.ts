/* The skills an MCP server offers (mcpSkills in any module's moduledefinition.yml). Skills are folders with a SKILL.md
   file (Agent Skills format: YAML frontmatter with name and description) and optional supporting files.

   They're offered in several ways, as MCP clients differ in what they support:
   - the Skills extension (io.modelcontextprotocol/skills, SEP-2640): skills/list and skills/get
   - every file of a skill as a resource, at skill://<module>/<skill>/<file>
   - every skill as a prompt
   - a get_skill tool (offered as platform-get_skill on other modules' servers) whose description lists the skills, plus a
     line in the server's instructions pointing to it. Most clients don't support the Skills extension yet, but all of them
     support tools

   Skill files are checked on every request, so changes to a skill don't need a 'wh apply config' (except for adding or
   removing skills in moduledefinition.yml). The frontmatter of SKILL.md files and the digests of skill files are cached
   until the file's modification time or size changes */

import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import YAML from "yaml";
import { toFSPath } from "@webhare/services";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import type { MCPSkillDescriptor, MCPToolDescriptor } from "@mod-system/js/internal/generation/gen_extract_mcp";
import type { MCPPrompt, MCPPromptResult, MCPResource, MCPResourceContents, MCPSkill, MCPSkillFile, MCPToolHandler } from "@webhare/mcp";
import { getMCPToolName } from "./toolnames";

/** Name of the Skills extension in the capabilities of a server */
export const skillsExtensionName = "io.modelcontextprotocol/skills";

/** Limits from the Skills extension: a skill shouldn't have more files or a larger total size */
export const maxSkillFiles = 512;
export const maxSkillSize = 16 * 1024 * 1024;

/** Name of the get_skill tool in the platform module. Other modules' servers offer it as platform-get_skill */
const getSkillToolKey = "get_skill";

const skillURIPrefix = "skill://";

/** Split a markdown file into its YAML frontmatter and its body
    @returns The frontmatter (null if it's missing or isn't a YAML mapping) and the body */
export function parseSkillFrontmatter(text: string): { frontmatter: Record<string, unknown> | null; body: string } {
  if (text.startsWith("\uFEFF")) //a UTF-8 BOM, some editors save one
    text = text.substring(1);
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match)
    return { frontmatter: null, body: text };
  try {
    const parsed: unknown = YAML.parse(match[1]);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return { frontmatter: parsed as Record<string, unknown>, body: text.slice(match[0].length) };
  } catch {
    //invalid YAML, report it as missing frontmatter
  }
  return { frontmatter: null, body: text.slice(match[0].length) };
}

/** Get the URI of a file of a skill
    @param file - Path of the file within the skill, '/' separated. Its segments are percent-encoded in the URI */
export function getSkillFileURI(skill: MCPSkillDescriptor, file: string): string {
  return `${skillURIPrefix}${skill.module}/${skill.skillName}/${file.split("/").map(encodeURIComponent).join("/")}`;
}

/** List the files of a skill folder: all regular files, except those starting with a '.' (or in such a folder). Symbolic
    links aren't followed
    @param folder - Path of the folder on disk
    @returns Paths relative to the folder, '/' separated, sorted */
export async function listSkillFolder(folder: string): Promise<string[]> {
  return (await readdir(folder, { withFileTypes: true, recursive: true }))
    .filter(entry => entry.isFile())
    .map(entry => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter(path => !path.split("/").some(part => part.startsWith(".")))
    .sort();
}

/** Cached frontmatter of SKILL.md files, by path on disk */
const frontmatterCache = new Map<string, { mtimeMs: number; size: number; frontmatter: Record<string, unknown> | null }>();
/** Cached digests of skill files, by path on disk */
const digestCache = new Map<string, { mtimeMs: number; size: number; digest: string }>();

/** Read the frontmatter of a skill's SKILL.md. This is synchronous, as the tools and instructions of a server are built
    synchronously, but it only reads and parses the file again when its modification time or size changed
    @returns The frontmatter, or null if SKILL.md is missing, isn't a regular file (eg. a symbolic link, which
      listSkillFolder skips too), or has no valid frontmatter with the skill's name and a description. 'wh checkmodule'
      reports those */
function readSkillFrontmatter(skill: MCPSkillDescriptor): MCPSkill["frontmatter"] | null {
  let frontmatter;
  try {
    const path = join(toFSPath(skill.path), "SKILL.md"); //toFSPath throws if the path can't be mapped, eg. the module was just removed
    const info = lstatSync(path);
    if (!info.isFile())
      return null;
    const cached = frontmatterCache.get(path);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size)
      frontmatter = cached.frontmatter;
    else {
      frontmatter = parseSkillFrontmatter(readFileSync(path, "utf8")).frontmatter;
      frontmatterCache.set(path, { mtimeMs: info.mtimeMs, size: info.size, frontmatter });
    }
  } catch {
    return null; //SKILL.md is missing or its folder can't be found
  }
  //The name must match the key, or skills/list would show a different name than the prompts, get_skill and the URIs
  if (frontmatter?.name === skill.skillName && typeof frontmatter.description === "string")
    return frontmatter as MCPSkill["frontmatter"];
  return null;
}

/** Get the skills a server offers, with their frontmatter. Only skills with a valid SKILL.md are offered: skills without
    one are declared, but clients don't see them. If several modules offer a valid skill with the same name, the server only
    offers the one from the module whose name sorts first (the extract is ordered by module name and then by key)
    @param server - Fully qualified name of the server */
export function getOfferedSkills(server: string): Array<{ skill: MCPSkillDescriptor; frontmatter: MCPSkill["frontmatter"] }> {
  const skills = new Map<string, { skill: MCPSkillDescriptor; frontmatter: MCPSkill["frontmatter"] }>();
  for (const skill of getExtractedConfig("mcp").skills ?? [])
    if (skill.addToServers.includes(server) && !skills.has(skill.skillName)) {
      //Check validity before picking the winner, so a broken skill doesn't hide a valid one with the same name
      const frontmatter = readSkillFrontmatter(skill);
      if (frontmatter)
        skills.set(skill.skillName, { skill, frontmatter });
    }
  return [...skills.values()];
}

/** Get the skills a server offers (see getOfferedSkills)
    @param server - Fully qualified name of the server */
function getSkills(server: string): MCPSkillDescriptor[] {
  return getOfferedSkills(server).map(({ skill }) => skill);
}

/** Get the size and digest of a skill file, as skills/list reports them
    @returns The size and digest, or null if the file can't be read (eg. it was removed since we listed the folder) */
async function getSkillFileDigest(path: string): Promise<{ digest: string; size: number } | null> {
  try {
    const info = await stat(path);
    const cached = digestCache.get(path);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size)
      return { digest: cached.digest, size: cached.size };
    const data = await readFile(path);
    const digest = "sha256:" + createHash("sha256").update(data).digest("hex");
    digestCache.set(path, { mtimeMs: info.mtimeMs, size: data.length, digest });
    return { digest, size: data.length };
  } catch {
    return null;
  }
}

/** Describe a skill as skills/list and skills/get do
    @returns The skill, or null if it can't be read (eg. its SKILL.md was removed) */
async function describeSkill(skill: MCPSkillDescriptor): Promise<MCPSkill | null> {
  const frontmatter = readSkillFrontmatter(skill);
  if (!frontmatter)
    return null;

  const folder = toFSPath(skill.path);
  const resources: MCPSkillFile[] = [];
  for (const file of await listSkillFolder(folder).catch((): string[] => [])) {
    const digest = await getSkillFileDigest(join(folder, file));
    if (digest) //may have been removed since we listed the folder
      resources.push({ uri: getSkillFileURI(skill, file), ...digest });
  }
  return { uri: getSkillFileURI(skill, "SKILL.md"), frontmatter, resources };
}

/** Get the skills of a server, as skills/list returns them */
export async function listSkillEntries(server: string): Promise<MCPSkill[]> {
  return (await Promise.all(getSkills(server).map(describeSkill))).filter(skill => skill !== null);
}

/** Find the skill and file a skill:// URI refers to
    @returns The skill and the file's path within it, or null if the server offers no such skill */
function parseSkillURI(server: string, uri: unknown): { skill: MCPSkillDescriptor; file: string } | null {
  if (typeof uri !== "string" || !uri.startsWith(skillURIPrefix))
    return null;
  const [module, skillName, ...fileParts] = uri.substring(skillURIPrefix.length).split("/");
  const skill = getSkills(server).find(s => s.module === module && s.skillName === skillName);
  if (!skill || !fileParts.length)
    return null;
  try {
    return { skill, file: fileParts.map(decodeURIComponent).join("/") };
  } catch {
    return null; //invalid percent-encoding
  }
}

/** Get a skill as skills/get does
    @param uri - URI of the skill's SKILL.md
    @returns The skill, or null if the server offers no skill with this URI */
export async function getSkillEntry(server: string, uri: unknown): Promise<MCPSkill | null> {
  const parsed = parseSkillURI(server, uri);
  return parsed?.file === "SKILL.md" ? await describeSkill(parsed.skill) : null;
}

/** Guess the MIME type of a skill file from its extension */
function getSkillFileMimeType(file: string): string {
  /* TODO use a central, hardcoded table/API with the basic extension -> file type associations, ones that should never
     change (unlike the webserver's admin-editable system.mimetypes). TypeScript has none yet, see
     https://gitlab.webhare.com/arnoldhendriks/plans/-/work_items/59 */
  const types: Record<string, string> = {
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".json": "application/json",
    ".yml": "application/yaml",
    ".yaml": "application/yaml",
    ".xml": "application/xml",
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".ts": "text/x-typescript",
    ".tsx": "text/x-typescript",
    ".py": "text/x-python",
    ".sh": "text/x-shellscript",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".pdf": "application/pdf"
  };
  return types[extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** List the files of all skills of a server as resources, as resources/list does */
export async function listSkillResources(server: string): Promise<MCPResource[]> {
  const resources: MCPResource[] = [];
  for (const { skill, frontmatter } of getOfferedSkills(server)) {
    for (const file of await listSkillFolder(toFSPath(skill.path)).catch((): string[] => []))
      resources.push({
        uri: getSkillFileURI(skill, file),
        name: `${skill.skillName}/${file}`,
        ...file === "SKILL.md" ? { description: frontmatter.description } : {},
        mimeType: getSkillFileMimeType(file)
      });
  }
  return resources;
}

/** Read a file of a skill. Only files listed for the skill can be read, so a URI can't refer to files outside the skill's
    folder (eg. skill://mymodule/myskill/../../moduledefinition.yml)
    @param server - Fully qualified name of the server
    @param uri - URI of the file
    @returns The file's contents (as text if it's valid UTF-8, otherwise base64 encoded), or null if the server has no
      such file */
export async function readSkillResource(server: string, uri: unknown): Promise<MCPResourceContents | null> {
  const parsed = parseSkillURI(server, uri);
  if (!parsed || !readSkillFrontmatter(parsed.skill))
    return null;

  const folder = toFSPath(parsed.skill.path);
  if (!(await listSkillFolder(folder).catch((): string[] => [])).includes(parsed.file))
    return null;

  const data = await readFile(join(folder, parsed.file)).catch(() => null);
  if (!data) //may have been removed since we listed the folder
    return null;

  //Return the canonical URI, as resources/list has it, even if the client percent-encoded more characters
  const canonicalURI = getSkillFileURI(parsed.skill, parsed.file);
  const mimeType = getSkillFileMimeType(parsed.file);
  try {
    return { uri: canonicalURI, mimeType, text: new TextDecoder("utf-8", { fatal: true }).decode(data) };
  } catch {
    return { uri: canonicalURI, mimeType, blob: data.toString("base64") };
  }
}

/** List the skills of a server as prompts, as prompts/list does */
export function listSkillPrompts(server: string): MCPPrompt[] {
  return getOfferedSkills(server).map(({ skill, frontmatter }) => ({ name: skill.skillName, description: frontmatter.description }));
}

/** Get the text of a skill for a client's model: the body of its SKILL.md, followed by a list of its supporting files
    @param toolName - Name of the get_skill tool on the server, to explain how to load supporting files */
async function getSkillText(skill: MCPSkillDescriptor, toolName: string): Promise<string | null> {
  const folder = toFSPath(skill.path);
  let text;
  try {
    text = await readFile(join(folder, "SKILL.md"), "utf8");
  } catch {
    return null;
  }

  const supportingFiles = (await listSkillFolder(folder).catch((): string[] => [])).filter(file => file !== "SKILL.md");
  if (supportingFiles.length)
    text += `\n\n---\nSupporting files of this skill, load them with the ${toolName} tool (name: '${skill.skillName}', file: <file>) when the skill refers to them:\n` +
      supportingFiles.map(file => `- ${file}`).join("\n") + "\n";
  return text;
}

/** Get a skill as a prompt, as prompts/get does
    @returns The prompt, or null if the server has no such skill */
export async function getSkillPrompt(server: string, name: unknown): Promise<MCPPromptResult | null> {
  const skill = getSkills(server).find(s => s.skillName === name);
  const frontmatter = skill && readSkillFrontmatter(skill);
  const text = frontmatter && await getSkillText(skill, getSkillToolName(server));
  if (!frontmatter || !text)
    return null;
  return {
    description: frontmatter.description,
    messages: [{ role: "user", content: { type: "text", text } }]
  };
}

/** Get the name under which a server offers the get_skill tool */
export function getSkillToolName(server: string): string {
  return getMCPToolName("platform", getSkillToolKey, server);
}

/** Get the declaration of the get_skill tool for a server, as if the platform module declared it in its mcpTools
    @returns The tool, or null if the server offers no skills */
export function getSkillToolDescriptor(server: string): MCPToolDescriptor | null {
  const skills = getOfferedSkills(server).map(({ skill, frontmatter }) => ({ name: skill.skillName, description: frontmatter.description }));
  if (!skills.length)
    return null;

  return {
    name: `platform:${getSkillToolKey}`,
    module: "platform",
    toolName: getSkillToolKey,
    addToServers: [server],
    title: "Get skill",
    description: "Load a skill: instructions for a specific kind of task. Before working on a task that matches one of the skills below, load it with this tool and follow its instructions.\n\n" +
      "Available skills:\n" + skills.map(skill => `- ${skill.name}: ${skill.description.replace(/\s+/g, " ").trim()}`).join("\n"),
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", enum: skills.map(skill => skill.name), description: "Name of the skill to load" },
        file: { type: "string", minLength: 1, description: "Supporting file of the skill to load, as listed when loading the skill. Defaults to SKILL.md" }
      },
      required: ["name"],
      additionalProperties: false
    },
    onCall: "mod::platform/js/mcp/skills.ts#getSkillTool"
  };
}

/** Get the line the instructions of a server end with if it offers skills, pointing clients to the get_skill tool
    @returns The line, or undefined if the server offers no skills */
export function getSkillInstructions(server: string): string | undefined {
  if (!getSkillToolDescriptor(server))
    return undefined;
  return `This server offers skills: instructions for specific kinds of tasks. Before working on a task that matches a skill listed in the description of the ${getSkillToolName(server)} tool, load the skill with that tool and follow its instructions.`;
}

/** Implements the get_skill tool */
export const getSkillTool = (async (input, context) => {
  const skill = getOfferedSkills(context.server).find(s => s.skill.skillName === input.name)?.skill;
  const toolName = getSkillToolName(context.server);
  if (!skill)
    return { content: [{ type: "text", text: `Unknown skill '${input.name}'` }], isError: true };

  if (!input.file || input.file === "SKILL.md") {
    const text = await getSkillText(skill, toolName);
    return text ? { content: [{ type: "text", text }] } : { content: [{ type: "text", text: `Skill '${input.name}' is not available` }], isError: true };
  }

  const contents = await readSkillResource(context.server, getSkillFileURI(skill, input.file));
  if (!contents)
    return { content: [{ type: "text", text: `Skill '${input.name}' has no file '${input.file}'` }], isError: true };
  if (!("text" in contents))
    return { content: [{ type: "text", text: `File '${input.file}' of skill '${input.name}' is not a text file. Read it as resource ${contents.uri} instead` }], isError: true };
  return { content: [{ type: "text", text: contents.text }] };
}) satisfies MCPToolHandler<{ name: string; file?: string }>;
