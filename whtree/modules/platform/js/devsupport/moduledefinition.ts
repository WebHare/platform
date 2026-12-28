/* Validation of moduledefinition.yml beyond what its JSON schema can express. Invoked by `wh validate` and `wh checkmodule`
   (through moduleFileTypes), not by `wh apply` */

import { addModule } from "@webhare/services/src/naming";
import type { ModuleDefinition } from "@mod-platform/generated/schema/moduledefinition";
import { checkInputSchema } from "@mod-platform/js/mcp/inputvalidation";
import { getMCPToolName, maxMCPToolNameLength } from "@mod-platform/js/mcp/toolnames";
import type { TrackedYAML } from "./yaml";
import type { ValidationState } from "./validation";
import { toFSPath } from "@webhare/services";
import { resolveSkillPath } from "@mod-system/js/internal/generation/gen_extract_mcp";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { listSkillFolder, maxSkillFiles, maxSkillSize, parseSkillFrontmatter } from "@mod-platform/js/mcp/skills";

/** Check a skill folder offered with mcpSkills
    @param folder - Path of the folder on disk
    @param name - Name of the skill, the key in mcpSkills
    @returns Problems with the skill */
async function checkSkillFolder(folder: string, name: string): Promise<string[]> {
  let files;
  try {
    files = await listSkillFolder(folder);
  } catch {
    return [`MCP skill '${name}': folder '${folder}' doesn't exist`];
  }
  if (!files.includes("SKILL.md"))
    return [`MCP skill '${name}': folder '${folder}' has no SKILL.md`];

  const problems: string[] = [];
  const { frontmatter } = parseSkillFrontmatter(await readFile(join(folder, "SKILL.md"), "utf8"));
  if (!frontmatter)
    problems.push(`MCP skill '${name}': SKILL.md must start with YAML frontmatter (between '---' lines) with a name and description`);
  else {
    if (frontmatter.name !== name)
      problems.push(`MCP skill '${name}': the name in the frontmatter of SKILL.md must be '${name}', not ${JSON.stringify(frontmatter.name ?? null)}`);
    if (typeof frontmatter.description !== "string" || !frontmatter.description.trim())
      problems.push(`MCP skill '${name}': the frontmatter of SKILL.md needs a description, saying what the skill does and when to use it`);
    else if (frontmatter.description.length > 1024) //Agent Skills limit
      problems.push(`MCP skill '${name}': the description in the frontmatter of SKILL.md is longer than 1024 characters`);
  }

  if (files.length > maxSkillFiles)
    problems.push(`MCP skill '${name}' has ${files.length} files, which is more than ${maxSkillFiles}`);
  let totalSize = 0;
  for (const file of files)
    totalSize += (await stat(join(folder, file))).size;
  if (totalSize > maxSkillSize)
    problems.push(`MCP skill '${name}' is ${totalSize} bytes, which is more than ${maxSkillSize}`);
  return problems;
}

/** Content validator for moduledefinition.yml (see moduleFileTypes in the platform's moduledefinition.yml) */
export async function validateModuleDefinition(resourceName: string, content: TrackedYAML<ModuleDefinition>, result: ValidationState): Promise<void> {
  const module = resourceName.match(/^mod::([^/]+)\//)?.[1];
  const ownServers = Object.keys(content.doc?.mcpServers || {});

  /* Unqualified server names, and names qualified with this module's name, refer to servers of this module, so they must be
     declared in this file. We don't check names of other modules' servers: that module may not be installed */
  const checkServers = (pointer: string, addToServers: unknown) => {
    for (const [idx, server] of (Array.isArray(addToServers) ? addToServers : []).entries()) {
      if (typeof server !== "string" || !module)
        continue;
      const qualified = addModule(module, server);
      if (qualified.startsWith(module + ":") && !ownServers.includes(qualified.substring(module.length + 1)))
        result.messages.push({
          type: "error",
          resourcename: resourceName,
          line: 0,
          col: 0,
          ...content.getPositionForPointer(`${pointer}/addToServers/${idx}`),
          message: `MCP server '${server}' is not declared in mcpServers`,
          source: "validation"
        });
    }
  };
  //A server's users come from either a fixed WRD schema or the primary user management schema
  for (const [name, server] of Object.entries(content.doc?.mcpServers || {})) {
    const hasWRDSchema = server?.wrdSchema !== undefined, hasPrimary = server?.primaryUserSchema === true;
    if (hasWRDSchema !== hasPrimary)
      continue;
    result.messages.push({
      type: "error",
      resourcename: resourceName,
      line: 0,
      col: 0,
      ...content.getPositionForPointer(`/mcpServers/${name}`),
      message: hasWRDSchema
        ? `MCP server '${name}' can't have both a wrdSchema and primaryUserSchema`
        : `MCP server '${name}' needs a wrdSchema or primaryUserSchema`,
      source: "validation"
    });
  }

  for (const [name, contribution] of Object.entries(content.doc?.mcpInstructions || {}))
    checkServers(`/mcpInstructions/${name}`, contribution?.addToServers);

  for (const [name, skill] of Object.entries(content.doc?.mcpSkills || {})) {
    checkServers(`/mcpSkills/${name}`, skill?.addToServers);
    if (typeof skill?.path !== "string" || !skill.path)
      continue; //the JSON schema validation already reported it

    const skillPath = resolveSkillPath(resourceName, skill.path);
    const folder = skillPath && toFSPath(skillPath, { allowUnmatched: true });
    if (skillPath && !folder)
      continue; //the module isn't installed, so we can't find its files
    for (const message of folder ? await checkSkillFolder(folder, name) : [`MCP skill '${name}': path '${skill.path}' is outside the module`])
      result.messages.push({
        type: "error",
        resourcename: resourceName,
        line: 0,
        col: 0,
        ...content.getPositionForPointer(`/mcpSkills/${name}/path`),
        message,
        source: "validation"
      });
  }

  for (const [name, tool] of Object.entries(content.doc?.mcpTools || {})) {
    checkServers(`/mcpTools/${name}`, tool?.addToServers);

    if (name.includes("-")) //the JSON schema rejects it too, but without saying why
      result.messages.push({
        type: "error",
        resourcename: resourceName,
        line: 0,
        col: 0,
        ...content.getPositionForPointer(`/mcpTools/${name}`),
        message: `MCP tool '${name}': tool names can't contain a '-', as it separates the module name from the tool name on other modules' MCP servers`,
        source: "validation"
      });

    /* On another module's server, clients see the tool with our module name as prefix. That name must still fit (the JSON
       schema already reports names that are too long without a prefix) */
    const longestName = module && Array.isArray(tool?.addToServers) ? tool.addToServers
      .map(server => getMCPToolName(module, name, addModule(module, String(server))))
      .sort((a, b) => b.length - a.length)[0] : undefined;
    if (longestName && longestName !== name && longestName.length > maxMCPToolNameLength)
      result.messages.push({
        type: "error",
        resourcename: resourceName,
        line: 0,
        col: 0,
        ...content.getPositionForPointer(`/mcpTools/${name}`),
        message: `MCP tool '${name}' is offered as '${longestName}', which is longer than ${maxMCPToolNameLength} characters`,
        source: "validation"
      });

    //The router validates tool arguments against inputSchema, so the schema must be a usable JSON Schema for an object
    if (!tool?.inputSchema || typeof tool.inputSchema !== "object")
      continue; //missing, or not an object, which the JSON schema validation already reported

    const error = checkInputSchema(tool.inputSchema as Record<string, unknown>);
    if (error)
      result.messages.push({
        type: "error",
        resourcename: resourceName,
        line: 0,
        col: 0,
        ...content.getPositionForPointer(`/mcpTools/${name}/inputSchema`),
        message: `MCP tool '${name}': ${error}`,
        source: "validation"
      });
  }
}
