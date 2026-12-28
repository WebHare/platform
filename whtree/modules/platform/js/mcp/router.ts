/* MCP (Model Context Protocol) servers over the Streamable HTTP transport, served at /.wh/mcp/<module>/<server>. Modules
   declare servers in mcpServers, with the WRD schema providing their users (see servers.ts). Authentication uses OAuth2
   access tokens issued by that schema's identity provider for the server's URL (MCP authorization spec, RFC 9728,
   RFC 8707)

   Tools are added to MCP servers by mcpTools in any module's moduledefinition.yml, instructions for its clients by
   mcpInstructions and skills by mcpSkills (offered as resources, prompts, the Skills extension and a tool, see skills.ts) */

import { createJSONResponse, createWebResponse, HTTPErrorCode, HTTPSuccessCode, type WebHareRouter, type WebRequest, type WebResponse } from "@webhare/router";
import { backendConfig } from "@webhare/services";
import { IdentityProvider } from "@webhare/auth/src/identity";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { canMCPClientsRegister } from "./registration";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import { getMCPIssuer, getOpenIDIssuer } from "../auth/openid";
import { getMCPServerForPath, getMCPServerURL, getMCPServerWRDSchema } from "./servers";
import { callTool, describeTool, getMCPServerInstructions, getTools, JSONRPCErrors, prepareToolCall } from "./tools";
import { getSkillEntry, getSkillPrompt, listSkillEntries, listSkillPrompts, listSkillResources, readSkillResource, skillsExtensionName } from "./skills";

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

/** An MCP server as offered at a specific URL */
type MCPServerInstance = {
  /** Fully qualified name of the MCP server, eg mymodule:portal */
  server: string;
  /** Human readable title of the server. Empty if not set */
  title: string;
  /** WRD schema providing the users */
  wrdSchemaTag: string;
  /** The authorization server MCP clients are sent to: the schema's MCP issuer (getMCPIssuer), where they can register */
  authorizationServer: string;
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

  //MCP clients register themselves (dynamic client registration), so a server is only usable while they can
  if (!await canMCPClientsRegister(wrdSchemaTag))
    return createJSONResponse(HTTPErrorCode.NotFound, { error: `MCP server '${declaration.name}' is unavailable, as MCP clients can't register with WRD schema '${wrdSchemaTag}'` });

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
    authorizationServer: getMCPIssuer(wrdSchemaTag, issuer),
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

async function handleMCPRequest(context: MCPContext, message: JSONRPCMessage): Promise<WebResponse> {
  if (message.id === undefined) //A notification (eg notifications/initialized) or a response to a server request. We don't act on any yet
    return createWebResponse("", { status: HTTPSuccessCode.Accepted });

  switch (message.method) {
    case "initialize": {
      const requestedVersion = message.params?.protocolVersion;
      const instructions = getMCPServerInstructions(getExtractedConfig("mcp").instructions ?? [], context.server.server);
      const hasSkills = listSkillPrompts(context.server.server).length > 0; //only skills with a valid SKILL.md
      return jsonRPCResult(message.id, {
        protocolVersion: typeof requestedVersion === "string" && supportedProtocolVersions.includes(requestedVersion) ? requestedVersion : supportedProtocolVersions[0],
        capabilities: {
          tools: {},
          /* Skills are offered as resources and prompts. The Skills extension is meant to be declared in server/discover
             (protocol 2026-07-28), which we don't support yet. Until then we declare it here, clients that don't know it
             ignore it */
          ...hasSkills ? { resources: {}, prompts: {}, extensions: { [skillsExtensionName]: {} } } : {}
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
      const call = prepareToolCall(context.server.server, message.params?.name, message.params?.arguments);
      if ("error" in call)
        return jsonRPCError(message.id, JSONRPCErrors.InvalidParams, call.error);

      return jsonRPCResult(message.id, await callTool(call.tool, call.args, {
        server: context.server.server,
        wrdSchema: context.server.wrdSchemaTag,
        user: context.user,
        scopes: context.scopes
      }));
    }
    /* Skills. These methods are also answered (with empty lists) for servers without skills, which don't declare the
       capabilities, so clients won't call them anyway */
    case "resources/list":
      return jsonRPCResult(message.id, { resources: await listSkillResources(context.server.server) });
    case "resources/templates/list":
      return jsonRPCResult(message.id, { resourceTemplates: [] });
    case "resources/read": {
      const contents = await readSkillResource(context.server.server, message.params?.uri);
      if (!contents) //the MCP spec uses -32002 for resources that don't exist
        return jsonRPCError(message.id, JSONRPCErrors.ResourceNotFound, `Resource not found: ${String(message.params?.uri)}`);
      return jsonRPCResult(message.id, { contents: [contents] });
    }
    case "prompts/list":
      return jsonRPCResult(message.id, { prompts: listSkillPrompts(context.server.server) });
    case "prompts/get": {
      const prompt = await getSkillPrompt(context.server.server, message.params?.name);
      if (!prompt)
        return jsonRPCError(message.id, JSONRPCErrors.InvalidParams, `Unknown prompt: ${String(message.params?.name)}`);
      return jsonRPCResult(message.id, prompt);
    }
    case "skills/list":
      return jsonRPCResult(message.id, { resultType: "complete", skills: await listSkillEntries(context.server.server) });
    case "skills/get": {
      const skill = await getSkillEntry(context.server.server, message.params?.uri);
      if (!skill)
        return jsonRPCError(message.id, JSONRPCErrors.InvalidParams, `Unknown skill: ${String(message.params?.uri)}`);
      return jsonRPCResult(message.id, { resultType: "complete", skill });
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
    authorization_servers: [server.authorizationServer],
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
