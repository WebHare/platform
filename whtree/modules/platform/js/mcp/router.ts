/* MCP (Model Context Protocol) servers over the Streamable HTTP transport, served at /.wh/mcp/<module>/<server>. Modules
   declare servers in mcpServers, with the WRD schema providing their users (see servers.ts). Authentication uses OAuth2
   access tokens issued by that schema's identity provider for the server's URL (MCP authorization spec, RFC 9728,
   RFC 8707)

   Tools are added to MCP servers by mcpTools in any module's moduledefinition.yml, instructions for its clients by
   mcpInstructions */

import { createJSONResponse, createWebResponse, HTTPErrorCode, HTTPSuccessCode, type WebHareRouter, type WebRequest, type WebResponse } from "@webhare/router";
import { backendConfig, importJSFunction, logError } from "@webhare/services";
import { IdentityProvider } from "@webhare/auth/src/identity";
import { getSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import type { MCPInstructionsDescriptor, MCPToolDescriptor } from "@mod-system/js/internal/generation/gen_extract_mcp";
import type { MCPToolContext, MCPToolHandler, MCPToolResult } from "@webhare/mcp";
import { getOpenIDIssuer } from "../auth/openid";
import { getMCPServerForPath, getMCPServerURL, getMCPServerWRDSchema } from "./servers";
import { validateToolInput } from "./inputvalidation";
import { getMCPToolName } from "./toolnames";

/** Protocol versions we support, latest first */
const supportedProtocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];

const protectedResourcePrefix = "/.well-known/oauth-protected-resource";

type JSONRPCId = string | number;

type JSONRPCMessage = {
  jsonrpc: "2.0";
  id?: JSONRPCId;
  method?: string;
  params?: Record<string, unknown>;
};

const JSONRPCErrors = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
} as const;

/** An MCP server as offered at a specific URL */
type MCPServerInstance = {
  /** Fully qualified name of the MCP server, eg mymodule:portal */
  server: string;
  /** Human readable title of the server. Empty if not set */
  title: string;
  /** WRD schema providing the users */
  wrdSchemaTag: string;
  /** OAuth2 issuer (authorization server) for the WRD schema */
  issuer: string;
  /** URL of the MCP endpoint, which is also the OAuth2 resource identifier (RFC 8707) and the audience of its tokens */
  resource: string;
  /** URL of the RFC 9728 protected resource metadata for this endpoint */
  resourceMetadata: string;
};

type MCPContext = {
  server: MCPServerInstance;
  /** Entity owning the access token */
  user: number;
  scopes: string[];
};

function jsonRPCError(id: JSONRPCId | null, code: number, message: string, status: HTTPErrorCode = HTTPErrorCode.BadRequest): WebResponse {
  return createJSONResponse(status, { jsonrpc: "2.0", id, error: { code, message } });
}

function jsonRPCResult(id: JSONRPCId, result: unknown): WebResponse {
  return createJSONResponse(HTTPSuccessCode.Ok, { jsonrpc: "2.0", id, result });
}

/** Find the MCP server for a path of the form /.wh/mcp/<module>/<server>
    @param origin - Origin the server was requested on
    @param mcpPath - Path of the MCP endpoint
    @returns The MCP server, or an error response */
async function lookupMCPServer(origin: string, mcpPath: string): Promise<MCPServerInstance | WebResponse> {
  const declaration = getMCPServerForPath(mcpPath);
  if (!declaration)
    return createJSONResponse(HTTPErrorCode.NotFound, { error: `No MCP server is offered at ${mcpPath}` });

  const wrdSchemaTag = await getMCPServerWRDSchema(declaration);
  const authSchema = wrd<WRDSchemaLike["platform:basewrdschema"]>(wrdSchemaTag);
  if (!await authSchema.exists())
    return createJSONResponse(HTTPErrorCode.NotFound, { error: `WRD schema '${wrdSchemaTag}' of MCP server '${declaration.name}' does not exist` });

  /* MCP clients register themselves (dynamic client registration), so a server is only usable once the admin has enabled
     that for its schema */
  const { dynamicRegistration } = await getSchemaSettings(authSchema, ["dynamicRegistration"]);
  if (dynamicRegistration?.enabled !== true)
    return createJSONResponse(HTTPErrorCode.NotFound, { error: `MCP server '${declaration.name}' is unavailable, as dynamic client registration isn't enabled for WRD schema '${wrdSchemaTag}'` });

  const issuer = await getOpenIDIssuer(wrdSchemaTag);
  if (!issuer)
    return createJSONResponse(HTTPErrorCode.NotFound, { error: `No identity provider site found for WRD schema '${wrdSchemaTag}'` });

  /* We serve the MCP server only on the host of the identity provider. Serving it everywhere would offer the same
     resource under many different identifiers */
  const issuerOrigin = new URL(issuer).origin;
  if (origin !== issuerOrigin)
    return createJSONResponse(HTTPErrorCode.NotFound, { error: `MCP server '${declaration.name}' is only available at ${issuerOrigin}${mcpPath}` });

  return {
    server: declaration.name,
    title: declaration.title,
    wrdSchemaTag,
    issuer,
    resource: getMCPServerURL(declaration.name, issuer), //equals origin + mcpPath, as we checked the origin above
    //RFC 9728 section 3.1: the well-known URI is inserted between the host and the path of the resource
    resourceMetadata: origin + protectedResourcePrefix + mcpPath
  };
}

/** Build the 401 response that points MCP clients to the protected resource metadata (RFC 9728 section 5.1) */
function requireAuthentication(server: MCPServerInstance, error?: string): WebResponse {
  const challenge = [
    `resource_metadata="${server.resourceMetadata}"`,
    ...error ? [`error="invalid_token"`, `error_description="${error.replaceAll(`"`, `'`)}"`] : []
  ];
  return createJSONResponse(HTTPErrorCode.Unauthorized, { error: error ? "invalid_token" : "unauthorized" }, {
    headers: { "www-authenticate": "Bearer " + challenge.join(", ") }
  });
}

/** A tool offered by an MCP server */
type OfferedTool = {
  /** Name of the tool as seen by the MCP server's clients */
  name: string;
  tool: MCPToolDescriptor;
};

/** Get the tools offered by an MCP server. Tools from other modules than the server's are prefixed with their module's
    name, so names are unique */
function getTools(server: string): OfferedTool[] {
  return getExtractedConfig("mcp").tools
    .filter(tool => tool.addToServers?.includes(server))
    .map(tool => ({ name: getMCPToolName(tool.module, tool.toolName, server), tool }));
}

/** Build the instructions an MCP server returns on initialize: the contributions for the server, separated by a blank
    line. Every user of the server gets every contribution
    @param contributions - All contributions, in the order to return them (see collectMCPInstructions)
    @param server - Fully qualified name of the MCP server
    @returns The instructions, undefined if no module contributed any for this server */
export function getMCPServerInstructions(contributions: MCPInstructionsDescriptor[], server: string): string | undefined {
  return contributions.filter(c => c.addToServers?.includes(server)).map(c => c.instructions).join("\n\n") || undefined;
}

/** Describe a tool for tools/list */
function describeTool({ name, tool }: OfferedTool) {
  return {
    name,
    ...tool.title ? { title: tool.title } : {},
    ...tool.description ? { description: tool.description } : {},
    inputSchema: tool.inputSchema,
    ...Object.keys(tool.annotations).length ? { annotations: tool.annotations } : {}
  };
}

/** Invoke a tool. Arguments that don't match the tool's inputSchema are reported to the client as a tool error (as the MCP
    spec recommends, so the client's model can correct its call) and the handler isn't called.
    An exception (including an invalid inputSchema) is logged and reported to the client as a tool error (rather than a
    protocol error) without its message: exception messages may reveal internal details (paths, queries, data) the caller
    shouldn't see */
async function callTool({ name, tool }: OfferedTool, args: Record<string, unknown>, context: MCPToolContext): Promise<MCPToolResult> {
  try {
    const inputError = validateToolInput(tool.inputSchema, args);
    if (inputError)
      return { content: [{ type: "text", text: `Invalid arguments for tool '${name}': ${inputError}` }], isError: true };

    const handler = await importJSFunction<MCPToolHandler<Record<string, unknown>>>(tool.onCall);
    return await handler(args, context);
  } catch (e) {
    logError(e as Error, { info: { mcpTool: tool.name, mcpServer: context.server, wrdSchema: context.wrdSchema } });
    return { content: [{ type: "text", text: `Tool '${name}' failed with an internal error` }], isError: true };
  }
}

async function handleMCPRequest(context: MCPContext, message: JSONRPCMessage): Promise<WebResponse> {
  if (message.id === undefined) //A notification (eg notifications/initialized) or a response to a server request. We don't act on any yet
    return createWebResponse("", { status: HTTPSuccessCode.Accepted });

  switch (message.method) {
    case "initialize": {
      const requestedVersion = message.params?.protocolVersion;
      const instructions = getMCPServerInstructions(getExtractedConfig("mcp").instructions ?? [], context.server.server);
      return jsonRPCResult(message.id, {
        protocolVersion: typeof requestedVersion === "string" && supportedProtocolVersions.includes(requestedVersion) ? requestedVersion : supportedProtocolVersions[0],
        capabilities: {
          tools: {}
        },
        serverInfo: {
          name: context.server.server,
          ...context.server.title ? { title: context.server.title } : {},
          version: backendConfig.whVersion
        },
        ...instructions ? { instructions } : {}
      });
    }
    case "ping":
      return jsonRPCResult(message.id, {});
    case "tools/list":
      return jsonRPCResult(message.id, { tools: getTools(context.server.server).map(describeTool) });
    case "tools/call": {
      const tool = getTools(context.server.server).find(t => t.name === message.params?.name);
      if (!tool)
        return jsonRPCError(message.id, JSONRPCErrors.InvalidParams, `Unknown tool: ${message.params?.name}`);
      //Arguments may be omitted, but an explicit null (or any other non-object) is invalid
      const args = message.params?.arguments === undefined ? {} : message.params.arguments;
      if (!args || typeof args !== "object" || Array.isArray(args))
        return jsonRPCError(message.id, JSONRPCErrors.InvalidParams, `Tool arguments must be an object`);

      return jsonRPCResult(message.id, await callTool(tool, args as Record<string, unknown>, {
        server: context.server.server,
        wrdSchema: context.server.wrdSchemaTag,
        user: context.user,
        scopes: context.scopes
      }));
    }
    default:
      return jsonRPCError(message.id, JSONRPCErrors.MethodNotFound, `Method not found: ${message.method}`, HTTPErrorCode.NotFound);
  }
}

/** Implements the MCP servers at /.wh/mcp/<module>/<server> */
export async function mcpRouter(req: WebRequest): Promise<WebResponse> {
  const url = new URL(req.url);
  const server = await lookupMCPServer(url.origin, url.pathname);
  if ("status" in server)
    return server;

  const accessToken = req.headers.get("Authorization")?.match(/^Bearer +(.+)$/i)?.[1];
  if (!accessToken)
    return requireAuthentication(server);

  const authSchema = wrd<WRDSchemaLike["platform:basewrdschema"]>(server.wrdSchemaTag);
  //Only accept tokens issued for this MCP server (RFC 8707), not tokens for other APIs of the schema
  const tokenInfo = await new IdentityProvider(authSchema).verifyAccessToken("api", accessToken, { resource: server.resource });
  if ("error" in tokenInfo)
    return requireAuthentication(server, tokenInfo.error);

  if (req.method !== "POST") //we don't offer a server-to-client SSE stream (GET) or sessions (DELETE) yet
    return createWebResponse("", { status: HTTPErrorCode.MethodNotAllowed, headers: { "allow": "POST" } });

  let message: JSONRPCMessage;
  try {
    message = await req.json() as JSONRPCMessage;
  } catch {
    return jsonRPCError(null, JSONRPCErrors.ParseError, "Parse error");
  }
  if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0")
    return jsonRPCError(null, JSONRPCErrors.InvalidRequest, "Invalid request");
  //A message without an id is a notification. If there is an id, MCP requires a string or an integer (unlike JSON-RPC, not null)
  if (message.id !== undefined && typeof message.id !== "string" && !Number.isInteger(message.id))
    return jsonRPCError(null, JSONRPCErrors.InvalidRequest, "Invalid request: the id must be a string or an integer");

  return await handleMCPRequest({ server, user: tokenInfo.entity, scopes: tokenInfo.scopes }, message);
}

/** Implements the RFC 9728 protected resource metadata for the MCP servers, at
    /.well-known/oauth-protected-resource/.wh/mcp/<module>/<server> (the path of the resource inserted after the well-known URI) */
export async function mcpProtectedResourceRouter(req: WebRequest): Promise<WebResponse> {
  const url = new URL(req.url);
  const server = await lookupMCPServer(url.origin, url.pathname.substring(protectedResourcePrefix.length));
  if ("status" in server)
    return server;

  return createJSONResponse(HTTPSuccessCode.Ok, {
    resource: server.resource,
    authorization_servers: [server.issuer],
    bearer_methods_supported: ["header"],
    /* We don't have scopes for MCP servers (yet). Advertise that explicitly: without scopes_supported, clients such as
       mcp-remote fall back to requesting 'openid email profile', which the identity provider rejects if the schema isn't an
       OpenID Connect provider. An empty list tells them to omit the scope (MCP authorization, scope selection strategy) */
    scopes_supported: []
  });
}

// validate signatures
mcpRouter satisfies WebHareRouter;
mcpProtectedResourceRouter satisfies WebHareRouter;
