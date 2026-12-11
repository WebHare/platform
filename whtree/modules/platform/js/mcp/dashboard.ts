/* Data for the 'MCP Tools' dashboard panel (tolliumapps/dashboard/mcptools.xml) and its test dialog */

import YAML from "yaml";
import { describeMCPServer, openMCPServer } from "@webhare/mcp";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import { getPrimaryUserSchemaTag } from "@webhare/auth/src/support";
import { getMCPServerDeclaration, getMCPServersForSchema, getMCPServerWRDSchema } from "./servers";
import { getInternalToolErrorText, getTools, type OfferedTool } from "./tools";

type MCPTreeRow = {
  rowkey: string;
  name: string;
  title: string;
  /** Module declaring the tool, empty for servers (the panel already filters on their WRD schema) */
  source: string;
  readonly: boolean;
  /** Server offering the tool, empty for server rows */
  server: string;
  istool: boolean;
  expanded: boolean;
  subnodes: MCPTreeRow[];
};

type JSONSchema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  minimum?: number;
  anyOf?: JSONSchema[];
  oneOf?: JSONSchema[];
  $ref?: string;
};

/** Get the WRD schemas whose users sign in to MCP servers that offer tools, for the panel's schema filter
    @returns The schemas' tags, ordered by tag, and the tag of the primary user management schema (empty if there is none) */
export async function getMCPToolSchemasForHS(): Promise<{ schemas: string[]; primary: string }> {
  //Without a primary user management schema (the backend has no wrdAuth settings), servers using it have no users
  const primary = await getPrimaryUserSchemaTag().catch(() => null);
  const schemas = new Set<string>();
  for (const server of getExtractedConfig("mcp").servers) {
    const wrdSchema = server.wrdSchema ?? primary;
    if (wrdSchema && getTools(server.name).length)
      schemas.add(wrdSchema);
  }
  return { schemas: [...schemas].toSorted(), primary: primary ?? "" };
}

/** Get the MCP servers whose users sign in with a WRD schema, with their tools (under the names their clients see),
    as a Tollium tree
    @param wrdSchema - Tag of the schema
    @returns Rows for the panel's list, ordered by name */
export async function getMCPServerTreeForHS(wrdSchema: string): Promise<MCPTreeRow[]> {
  return (await getMCPServersForSchema(wrdSchema)).map(server => ({
    rowkey: server.name,
    name: server.name,
    title: server.title,
    source: "",
    readonly: false,
    server: "",
    istool: false,
    expanded: true,
    subnodes: getTools(server.name).map(({ name, tool }) => ({
      rowkey: `${server.name}/${name}`,
      name,
      title: tool.title,
      source: tool.module,
      readonly: tool.annotations.readOnlyHint === true,
      server: server.name,
      istool: true,
      expanded: false,
      subnodes: []
    })).toSorted((a, b) => a.name.localeCompare(b.name))
  })).toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Get what the properties dialog shows for an MCP server
    @param server - Name of the server, eg mymodule:portal
*/
export async function getMCPServerPropertiesForHS(server: string) {
  const { title, wrdSchema, primaryUserSchema, url } = await describeMCPServer(server);
  return {
    title,
    wrdschema: wrdSchema,
    primaryuserschema: primaryUserSchema,
    url: url ?? "",
    //Adds the server for all of the user's projects. Claude Code names may not contain ':'
    claudecommand: url ? `claude mcp add --scope user --transport http ${server.replace(":", "-")} ${url}` : ""
  };
}

function findTool(server: string, offeredName: string): OfferedTool {
  return getTools(server).find(tool => tool.name === offeredName) ?? (() => {
    throw new Error(`MCP server '${server}' doesn't offer a tool named '${offeredName}'`);
  })();
}

function getSchemaType(schema: JSONSchema): string {
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  return types.find(type => type !== "null") ?? types[0] ?? (schema.properties ? "object" : "");
}

/** Get an example value for a schema: its default, first example, const or enum value, or an empty value of its type */
function getExampleValue(schema: JSONSchema): unknown {
  if (schema.default !== undefined)
    return schema.default;
  if (schema.examples?.length)
    return schema.examples[0];
  if (schema.const !== undefined)
    return schema.const;
  if (schema.enum?.length)
    return schema.enum[0];
  switch (getSchemaType(schema)) {
    case "string": return "";
    case "integer": case "number": return schema.minimum ?? 0;
    case "boolean": return false;
    case "array": return [];
    case "object": return {};
    default: return null;
  }
}

function describeSchema(schema: JSONSchema, required: boolean): string {
  const parts = [required ? "required" : "optional"];
  const type = getSchemaType(schema);
  if (schema.enum?.length)
    parts.push("one of: " + schema.enum.map(value => JSON.stringify(value)).join(", "));
  else if (type)
    parts.push(type + (type === "array" && schema.items ? ` of ${getSchemaType(schema.items) || "any"}` : ""));
  else if (schema.anyOf || schema.oneOf || schema.$ref) //the template doesn't resolve these, so its null value won't validate
    parts.push("see input schema");
  return parts.join(", ");
}

/** Build YAML lines for the properties of an object schema. Optional properties are commented out */
function buildTemplateLines(schema: JSONSchema, indent: string, commentOut: boolean): string[] {
  const lines: string[] = [];
  for (const [key, propSchema] of Object.entries(schema.properties ?? {})) {
    const required = schema.required?.includes(key) ?? false;
    const prefix = indent + (commentOut || !required ? "# " : "");
    if (lines.length) //separate the properties with an empty line, for readability
      lines.push("");
    if (propSchema.description)
      lines.push(`${indent}# ${propSchema.description.replace(/\s+/g, " ").trim()}`);

    //Expand nested objects that have required properties. Otherwise 'key:' with only commented-out children would be null
    if (getSchemaType(propSchema) === "object" && propSchema.required?.length && propSchema.default === undefined) {
      lines.push(`${prefix}${key}:  # ${describeSchema(propSchema, required)}`);
      lines.push(...buildTemplateLines(propSchema, indent + "  ", commentOut || !required));
    } else {
      //JSON is valid YAML and, unlike YAML.stringify, always fits on the single line that we may have to comment out
      lines.push(`${prefix}${key}: ${JSON.stringify(getExampleValue(propSchema))}  # ${describeSchema(propSchema, required)}`);
    }
  }
  return lines;
}

/** Build a YAML template for the arguments of a tool: required properties get an example value, optional ones are
    commented out. Comments give each property's description, type and allowed values
    @param inputSchema - The tool's input schema
    @returns The template */
export function getMCPToolTemplate(inputSchema: Record<string, unknown>): string {
  const lines = buildTemplateLines(inputSchema as JSONSchema, "", false);
  return lines.length ? lines.join("\n") + "\n" : "# This tool takes no arguments\n";
}

/** Get what the test dialog shows for a tool
    @param server - Server offering the tool
    @param offeredName - Name of the tool as the server offers it to clients
*/
export async function getMCPToolTestInfoForHS(server: string, offeredName: string) {
  const declaration = getMCPServerDeclaration(server);
  if (!declaration)
    throw new Error(`No MCP server '${server}' is declared`);
  const { tool } = findTool(server, offeredName);
  return {
    title: tool.title,
    description: tool.description,
    wrdschema: await getMCPServerWRDSchema(declaration),
    needsconfirm: tool.annotations.readOnlyHint !== true || tool.annotations.destructiveHint === true,
    template: getMCPToolTemplate(tool.inputSchema),
    inputschema: YAML.stringify(tool.inputSchema)
  };
}

function formatText(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Call a tool for the test dialog and describe the result
    @param server - Server offering the tool
    @param offeredName - Name of the tool as the server offers it to clients
    @param parameters - The arguments, as YAML (or JSON)
    @param user - Entity id of the user to run the tool as, in the server's WRD schema
    @returns The result as text */
export async function runMCPToolForHS(server: string, offeredName: string, parameters: string, user: number): Promise<string> {
  let args: unknown;
  try {
    args = YAML.parse(parameters) ?? {};
  } catch (e) {
    return `Invalid YAML in the parameters:\n${(e as Error).message}`;
  }
  if (typeof args !== "object" || Array.isArray(args))
    return "The parameters must be an object (a YAML mapping)";

  const start = performance.now();
  try {
    const connection = await openMCPServer(server, { user });
    const result = await connection.callTool(offeredName, args as Record<string, unknown>);
    const output = [`isError: ${result.isError === true}  (${Math.round(performance.now() - start)} ms)`];
    for (const [idx, content] of result.content.entries())
      output.push("", `content[${idx}]:`, formatText(content.text));
    //Most tools return the same data as text and as structuredContent, only show it when it adds something
    if (result.structuredContent && !result.content.some(content => formatText(content.text) === JSON.stringify(result.structuredContent, null, 2)))
      output.push("", "structuredContent:", YAML.stringify(result.structuredContent));
    //Exceptions thrown by tools are only reported as a generic error to clients, the details are in the error log
    if (result.isError && result.content.some(content => content.text === getInternalToolErrorText(offeredName)))
      output.push("", "The exception has been logged in the error log, see Logs on the dashboard");
    return output.join("\n");
  } catch (e) {
    return `Calling the tool failed after ${Math.round(performance.now() - start)} ms:\n${(e as Error).message}`;
  }
}
