/* In-process access to the MCP servers that modules declare, for server-side code that wants to use a server's tools (eg.
   a chatbot offering them to a model) without going through the HTTP endpoint and OAuth2 */

import { describeEntity, wrd } from "@webhare/wrd";
import { throwError } from "@webhare/std";
import { getOpenIDIssuer, type WRDAuthAccountStatus } from "@webhare/auth";
import { getAuthSettings } from "@webhare/auth/src/support";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import type { MCPPrompt, MCPPromptResult, MCPResource, MCPResourceContents, MCPSkill, MCPToolDefinition, MCPToolResult } from "@webhare/mcp";
import { MCPProtocolError } from "@webhare/mcp/src/client";
import { getMCPServerDeclaration, getMCPServerURL, getMCPServerWRDSchema } from "./servers";
import { callTool, describeTool, getMCPServerInstructions, getTools, JSONRPCErrors, prepareToolCall } from "./tools";
import { getSkillEntry, getSkillPrompt, listSkillEntries, listSkillPrompts, listSkillResources, readSkillResource } from "./skills";

/** Description of a declared MCP server, as returned by {@link describeMCPServer} */
export type MCPServerDescription = {
  /** Title of the server */
  title: string;
  /** WRD schema whose users sign in to the server */
  wrdSchema: string;
  /** Whether wrdSchema is the primary user management schema because the server was declared with primaryUserSchema */
  primaryUserSchema: boolean;
  /** URL clients connect to, or null if no site hosts an identity provider for wrdSchema, so the server isn't offered
      over HTTP */
  url: string | null;
};

/** Describe a declared MCP server
    @param server - Name of the server, eg mymodule:portal
    @returns The server's title, WRD schema and URL
    @throws MCPServerOpenError with code unknown-server if no MCP server with this name has been declared */
export async function describeMCPServer(server: string): Promise<MCPServerDescription> {
  const declaration = getMCPServerDeclaration(server);
  if (!declaration)
    throw new MCPServerOpenError("unknown-server", `No MCP server named '${server}' has been declared`);

  //For a server with primaryUserSchema, this is the primary user management schema at the time of the call
  const wrdSchema = await getMCPServerWRDSchema(declaration);
  //The server is offered on the origin of its schema's identity provider, so it has no URL without one
  const issuer = await getOpenIDIssuer(wrdSchema);
  return {
    title: declaration.title,
    wrdSchema,
    primaryUserSchema: declaration.wrdSchema === null,
    url: issuer ? getMCPServerURL(server, issuer) : null
  };
}

/** Reason {@link openMCPServer} refused to open a server:
    - unknown-server: no MCP server with this name has been declared
    - unknown-schema: the server's WRD schema doesn't exist
    - unknown-user: the user isn't an entity of the server's WRD schema
    - user-closed: the user has been closed
    - account-disabled: the user's account status isn't active */
export type MCPServerOpenErrorCode = "unknown-server" | "unknown-schema" | "unknown-user" | "user-closed" | "account-disabled";

/** Thrown when {@link openMCPServer} refuses to open a server. unknown-server and unknown-schema usually point to a bug or
    a missing module, the other codes to a user who isn't (or no longer) allowed to use the server */
export class MCPServerOpenError extends Error {
  readonly code: MCPServerOpenErrorCode;

  constructor(code: MCPServerOpenErrorCode, message: string) {
    super(message);
    this.name = "MCPServerOpenError";
    this.code = code;
  }
}

/** Options for {@link openMCPServer} */
export type OpenMCPServerOptions = {
  /** Entity id of the user in the server's WRD schema. The server's tools get this as context.user */
  user: number;
  /** Scopes to pass to the tools as context.scopes. Defaults to none */
  scopes?: string[];
};

/** Connection to an MCP server in this process, as a specific user. Create one using {@link openMCPServer}.
    listTools() and callTool() have the same signatures as on MCPClient, so code that only lists and calls tools can use
    either */
export interface MCPServerConnection {
  /** Fully qualified name of the server, eg mymodule:portal */
  readonly server: string;
  /** Human readable title of the server. Empty if not set */
  readonly title: string;
  /** WRD schema providing the users of the server */
  readonly wrdSchema: string;
  /** The instructions the server returns on initialize, undefined if no module contributed any */
  readonly instructions: string | undefined;
  /** List the tools offered by the server, as tools/list does over HTTP */
  listTools(): Promise<MCPToolDefinition[]>;
  /** Call a tool, as tools/call does over HTTP. Invalid arguments and tools that fail (including tools that throw) return a
      result with isError set
      @typeParam Structured - Expected type of the result's structuredContent
      @param name - Name of the tool, as listed by listTools
      @param args - Arguments for the tool
      @throws MCPProtocolError (code -32602) if the server offers no tool with this name */
  callTool<Structured extends Record<string, unknown> = Record<string, unknown>>(name: string, args?: Record<string, unknown>): Promise<MCPToolResult<Structured>>;
  /** List the resources offered by the server (the files of its skills), as resources/list does over HTTP */
  listResources(): Promise<MCPResource[]>;
  /** Read a resource, as resources/read does over HTTP
      @throws MCPProtocolError (code -32002) if the server has no such resource */
  readResource(uri: string): Promise<MCPResourceContents[]>;
  /** List the prompts offered by the server (its skills), as prompts/list does over HTTP */
  listPrompts(): Promise<MCPPrompt[]>;
  /** Get a prompt, as prompts/get does over HTTP
      @throws MCPProtocolError (code -32602) if the server has no such prompt */
  getPrompt(name: string): Promise<MCPPromptResult>;
  /** List the skills offered by the server, as skills/list does over HTTP */
  listSkills(): Promise<MCPSkill[]>;
  /** Get a skill, as skills/get does over HTTP
      @param uri - URI of the skill's SKILL.md
      @throws MCPProtocolError (code -32602) if the server has no such skill */
  getSkill(uri: string): Promise<MCPSkill>;
}

class LocalMCPServerConnection implements MCPServerConnection {
  readonly server: string;
  readonly title: string;
  readonly wrdSchema: string;
  readonly instructions: string | undefined;
  private readonly user: number;
  private readonly scopes: string[];

  constructor(server: string, title: string, wrdSchema: string, user: number, scopes: string[]) {
    this.server = server;
    this.title = title;
    this.wrdSchema = wrdSchema;
    this.user = user;
    this.scopes = scopes;
    this.instructions = getMCPServerInstructions(getExtractedConfig("mcp").instructions ?? [], server);
  }

  async listTools(): Promise<MCPToolDefinition[]> {
    return getTools(this.server).map(describeTool);
  }

  async callTool<Structured extends Record<string, unknown> = Record<string, unknown>>(name: string, args?: Record<string, unknown>): Promise<MCPToolResult<Structured>> {
    const call = prepareToolCall(this.server, name, args);
    if ("error" in call)
      throw new MCPProtocolError("tools/call", JSONRPCErrors.InvalidParams, call.error);

    return await callTool(call.tool, call.args, {
      server: this.server,
      wrdSchema: this.wrdSchema,
      user: this.user,
      scopes: [...this.scopes]
    }) as MCPToolResult<Structured>;
  }

  async listResources(): Promise<MCPResource[]> {
    return await listSkillResources(this.server);
  }

  async readResource(uri: string): Promise<MCPResourceContents[]> {
    const contents = await readSkillResource(this.server, uri);
    if (!contents)
      throw new MCPProtocolError("resources/read", JSONRPCErrors.ResourceNotFound, `Resource not found: ${uri}`);
    return [contents];
  }

  async listPrompts(): Promise<MCPPrompt[]> {
    return listSkillPrompts(this.server);
  }

  async getPrompt(name: string): Promise<MCPPromptResult> {
    return await getSkillPrompt(this.server, name) ?? throwError(new MCPProtocolError("prompts/get", JSONRPCErrors.InvalidParams, `Unknown prompt: ${name}`));
  }

  async listSkills(): Promise<MCPSkill[]> {
    return await listSkillEntries(this.server);
  }

  async getSkill(uri: string): Promise<MCPSkill> {
    return await getSkillEntry(this.server, uri) ?? throwError(new MCPProtocolError("skills/get", JSONRPCErrors.InvalidParams, `Unknown skill: ${uri}`));
  }
}

/** Open an MCP server declared by a module (mcpServers in its moduledefinition.yml) in this process, to list and call its
    tools as a user of its WRD schema.

    This bypasses the HTTP endpoint and its OAuth2 authentication, so the caller must have authenticated the user itself
    (eg. using getRequestUser in an RPC). The server doesn't need to be offered over HTTP: dynamic client registration
    and an identity provider aren't required.

    The user is only checked here, not on every call, so open the server for each request rather than keeping the
    connection.

    @param server - Fully qualified name of the server, eg mymodule:portal
    @param options - The user to call the tools as
    @returns A connection to the server
    @throws MCPServerOpenError if the server isn't declared, its WRD schema doesn't exist, or the user isn't an entity of
      that schema, has been closed or has an account status that isn't active. Its code tells which */
export async function openMCPServer(server: string, options: OpenMCPServerOptions): Promise<MCPServerConnection> {
  const declaration = getMCPServerDeclaration(server);
  if (!declaration)
    throw new MCPServerOpenError("unknown-server", `No MCP server named '${server}' has been declared`);

  //For a server with primaryUserSchema, this is the primary user management schema at the time of the call
  const wrdSchemaTag = await getMCPServerWRDSchema(declaration);
  const schema = wrd<"*">(wrdSchemaTag);
  if (!await schema.exists())
    throw new MCPServerOpenError("unknown-schema", `WRD schema '${wrdSchemaTag}' of MCP server '${server}' does not exist`);

  /* Check the user as the HTTP endpoint checks an access token's owner (IdentityProvider.verifyAccessToken): an entity of
     the server's schema that hasn't been closed and, if the schema keeps an account status, whose account is active */
  const entityInfo = await describeEntity(options.user);
  if (entityInfo?.schema !== wrdSchemaTag)
    throw new MCPServerOpenError("unknown-user", `User #${options.user} is not an entity of WRD schema '${wrdSchemaTag}' of MCP server '${server}'`);

  const authSettings = await getAuthSettings(schema);
  const checkAccountStatus = authSettings?.hasAccountStatus && authSettings.accountType === entityInfo.type;
  const entity = await schema.getFields(entityInfo.type, options.user, checkAccountStatus ? ["wrdauthAccountStatus"] : ["wrdId"], { historyMode: "active", allowMissing: true }) as { wrdauthAccountStatus?: WRDAuthAccountStatus | null } | null;
  if (!entity)
    throw new MCPServerOpenError("user-closed", `User #${options.user} has been closed in WRD schema '${wrdSchemaTag}' of MCP server '${server}'`);
  if (checkAccountStatus && entity.wrdauthAccountStatus?.status !== "active")
    throw new MCPServerOpenError("account-disabled", `User #${options.user} of MCP server '${server}' has been disabled`);

  return new LocalMCPServerConnection(server, declaration.title, wrdSchemaTag, options.user, options.scopes ?? []);
}
