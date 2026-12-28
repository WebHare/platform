/* Types for implementing the MCP tools that modules offer through MCP servers (mcpTools in moduledefinition.yml), a
   client to call MCP servers using the Streamable HTTP transport, and in-process access to the servers modules declare */

// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/mcp" {
}

/** Context a tool is called in */
export type MCPToolContext = {
  /** MCP server that received the call, eg mymodule:portal */
  server: string;
  /** WRD schema providing the users of the server (wrdSchema in its declaration). Use this instead of hardcoding a schema:
      a tool can be added to the servers of several schemas */
  wrdSchema: string;
  /** Entity in wrdSchema that owns the access token, ie the user calling the tool */
  user: number;
  /** Scopes of the access token */
  scopes: string[];
};

/** Content block returned by a tool. Only text content is supported for now */
export type MCPToolContent = {
  type: "text";
  text: string;
};

/** Result of a tool call, as defined by the MCP CallToolResult
    @typeParam Structured - Type of the structuredContent */
export type MCPToolResult<Structured extends Record<string, unknown> = Record<string, unknown>> = {
  content: MCPToolContent[];
  /** Structured (JSON) version of the result */
  structuredContent?: Structured;
  /** Set if the tool failed. The content should then describe the error so the client (and its model) can act on it */
  isError?: boolean;
};

/** Signature of an MCP tool's onCall function. Declare handlers using `satisfies MCPToolHandler` rather than as `MCPToolHandler`
    to keep their inferred result type, so clients can use {@link MCPToolOutput} to get the type of their structuredContent
    @typeParam Input - Arguments the tool accepts, matching its inputSchema
    @typeParam Structured - Type of the structuredContent the tool returns */
export type MCPToolHandler<Input extends Record<string, unknown> = Record<string, never>, Structured extends Record<string, unknown> = Record<string, unknown>> = (input: Input, context: MCPToolContext) => Promise<MCPToolResult<Structured>> | MCPToolResult<Structured>;

/** Type of the structuredContent returned by a tool handler, eg `client.callTool<MCPToolOutput<typeof whoami>>("whoami")`
    @typeParam Handler - Type of the tool's onCall function */
export type MCPToolOutput<Handler extends (...args: never[]) => unknown> =
  Awaited<ReturnType<Handler>> extends infer Result ? Result extends { structuredContent: infer Structured extends Record<string, unknown> } ? Structured : never : never;

export { createMCPClient, MCPProtocolError, MCPHTTPError, defaultProtocolVersion } from "./client";
export type { MCPClient, MCPClientOptions, MCPToolDefinition, MCPToolAnnotations, MCPImplementation, MCPInitializeResult, MCPResource, MCPResourceContents, MCPPrompt, MCPPromptResult, MCPSkill, MCPSkillFile } from "./client";
export { openMCPServer, describeMCPServer, MCPServerOpenError } from "@mod-platform/js/mcp/local";
export type { MCPServerConnection, MCPServerDescription, MCPServerOpenErrorCode, OpenMCPServerOptions } from "@mod-platform/js/mcp/local";
