/** Maximum length of a tool name. Clients turning MCP tools into model tool definitions (eg the Anthropic and OpenAI APIs)
    accept at most 64 characters, and some (eg Claude Code's 'mcp__<server>__') take their own prefix out of that */
export const maxMCPToolNameLength = 64;

/** Get the name under which an MCP server offers a tool.

    Tools from the module declaring the server keep their name. Tools that a module adds to another module's server get
    that module's name as a prefix: `<module>-<tool>`. Neither module names nor tool names may contain a '-', so tools from
    different modules can never get the same name.

    @param declaringModule - Module declaring the tool
    @param toolKey - Name of the tool in the module's mcpTools
    @param server - Fully qualified name of the MCP server offering the tool, eg mymodule:portal
*/
export function getMCPToolName(declaringModule: string, toolKey: string, server: string): string {
  return server.startsWith(declaringModule + ":") ? toolKey : `${declaringModule}-${toolKey}`;
}
