/* The tools and instructions an MCP server offers, and calling its tools. Shared by the HTTP endpoint (router.ts) and the
   in-process API (local.ts), so both offer the same tools under the same names and call them the same way */

import { importJSFunction, logError } from "@webhare/services";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import type { MCPInstructionsDescriptor, MCPToolDescriptor } from "@mod-system/js/internal/generation/gen_extract_mcp";
import type { MCPToolContext, MCPToolDefinition, MCPToolHandler, MCPToolResult } from "@webhare/mcp";
import { validateToolInput } from "./inputvalidation";
import { getMCPToolName } from "./toolnames";
import { getSkillInstructions, getSkillToolDescriptor, getSkillToolName } from "./skills";

/** JSON-RPC error codes */
export const JSONRPCErrors = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  /** Used by the MCP spec for resources/read of a resource that doesn't exist */
  ResourceNotFound: -32002,
} as const;

/** A tool offered by an MCP server */
export type OfferedTool = {
  /** Name of the tool as seen by the MCP server's clients */
  name: string;
  tool: MCPToolDescriptor;
};

/** Get the tools offered by an MCP server. Tools from other modules than the server's are prefixed with their module's
    name, so names are unique. A server offering skills also offers the platform's get_skill tool (see skills.ts) */
export function getTools(server: string): OfferedTool[] {
  const tools = getExtractedConfig("mcp").tools.filter(tool => tool.addToServers?.includes(server));
  const skillTool = getSkillToolDescriptor(server);
  if (skillTool)
    tools.push(skillTool);
  return tools.map(tool => ({ name: getMCPToolName(tool.module, tool.toolName, server), tool }));
}

/** Find a tool offered by an MCP server by the name its clients see. Only reads the server's skills if that's the get_skill
    tool, as building its declaration reads every SKILL.md */
function findTool(server: string, name: unknown): OfferedTool | undefined {
  if (name === getSkillToolName(server)) {
    const skillTool = getSkillToolDescriptor(server);
    return skillTool ? { name, tool: skillTool } : undefined;
  }
  return getExtractedConfig("mcp").tools
    .filter(tool => tool.addToServers?.includes(server))
    .map(tool => ({ name: getMCPToolName(tool.module, tool.toolName, server), tool }))
    .find(tool => tool.name === name);
}

/** Find the tool for a tools/call and check its arguments
    @param server - Fully qualified name of the MCP server
    @param name - Name of the tool, as sent by the client
    @param args - Arguments for the tool, as sent by the client. May be omitted, but an explicit null (or any other non-object) is invalid
    @returns The tool and its arguments, or the message for a JSONRPCErrors.InvalidParams error */
export function prepareToolCall(server: string, name: unknown, args: unknown): { tool: OfferedTool; args: Record<string, unknown> } | { error: string } {
  const tool = findTool(server, name);
  if (!tool)
    return { error: `Unknown tool: ${String(name)}` };
  if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args)))
    return { error: `Tool arguments must be an object` };
  return { tool, args: (args ?? {}) as Record<string, unknown> };
}

/** Build the instructions an MCP server returns on initialize: the contributions for the server, separated by a blank
    line. Every user of the server gets every contribution. If the server offers skills, the instructions end with a line
    pointing to its get_skill tool. So the result doesn't only depend on the contributions passed in: it also depends on the
    skills installed for the server (from the extracted configuration and their SKILL.md files)
    @param contributions - All contributions, in the order to return them (see collectMCPInstructions)
    @param server - Fully qualified name of the MCP server
    @returns The instructions, undefined if no module contributed any for this server and it offers no skills */
export function getMCPServerInstructions(contributions: MCPInstructionsDescriptor[], server: string): string | undefined {
  const parts = contributions.filter(c => c.addToServers?.includes(server)).map(c => c.instructions);
  const skillInstructions = getSkillInstructions(server);
  if (skillInstructions)
    parts.push(skillInstructions);
  return parts.join("\n\n") || undefined;
}

/** Describe a tool as tools/list does */
export function describeTool({ name, tool }: OfferedTool): MCPToolDefinition {
  return {
    name,
    ...tool.title ? { title: tool.title } : {},
    ...tool.description ? { description: tool.description } : {},
    inputSchema: tool.inputSchema as MCPToolDefinition["inputSchema"],
    ...Object.keys(tool.annotations).length ? { annotations: tool.annotations } : {}
  };
}

/** Get the text of the tool error that {@link callTool} returns when a tool throws
    @param name - Name of the tool as the server offers it to clients */
export function getInternalToolErrorText(name: string): string {
  return `Tool '${name}' failed with an internal error`;
}

/** Invoke a tool. Arguments that don't match the tool's inputSchema are reported to the client as a tool error (as the MCP
    spec recommends, so the client's model can correct its call) and the handler isn't called.
    An exception (including an invalid inputSchema) is logged and reported to the client as a tool error (rather than a
    protocol error) without its message: exception messages may reveal internal details (paths, queries, data) the caller
    shouldn't see */
export async function callTool({ name, tool }: OfferedTool, args: Record<string, unknown>, context: MCPToolContext): Promise<MCPToolResult> {
  try {
    const inputError = validateToolInput(tool.inputSchema, args);
    if (inputError)
      return { content: [{ type: "text", text: `Invalid arguments for tool '${name}': ${inputError}` }], isError: true };

    const handler = await importJSFunction<MCPToolHandler<Record<string, unknown>>>(tool.onCall);
    return await handler(args, context);
  } catch (e) {
    logError(e as Error, { info: { mcpTool: tool.name, mcpServer: context.server, wrdSchema: context.wrdSchema } });
    return { content: [{ type: "text", text: getInternalToolErrorText(name) }], isError: true };
  }
}
