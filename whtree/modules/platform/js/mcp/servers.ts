/* MCP servers are declared in mcpServers in a module's moduledefinition.yml, with the WRD schema providing their users.
   A server is offered at /.wh/mcp/<module>/<server> on the origin of that schema's identity provider.

   TODO let modules offer servers at other URLs (eg bound by siteprofile webRules) once the webserver rules are generated in
   TypeScript, so the identity provider and the protected resource metadata can look up which server a URL offers */

import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import { getPrimaryUserSchemaTag } from "@webhare/auth/src/support";
import type { MCPServerDescriptor } from "@mod-system/js/internal/generation/gen_extract_mcp";

export const mcpPathPrefix = "/.wh/mcp/";

/** Find the MCP server offered at a path
    @param pathname - Path of the MCP endpoint, eg /.wh/mcp/mymodule/portal
    @returns The server's declaration, or null if the path doesn't name a declared server */
export function getMCPServerForPath(pathname: string): MCPServerDescriptor | null {
  const match = pathname.match(/^\/\.wh\/mcp\/([a-z0-9_]+)\/([a-z_][a-z0-9_]*)$/);
  if (!match)
    return null;
  return getMCPServerDeclaration(`${match[1]}:${match[2]}`);
}

/** Find a declared MCP server by name
    @param server - Fully qualified name of the server, eg mymodule:portal
    @returns The server's declaration, or null if no such server is declared */
export function getMCPServerDeclaration(server: string): MCPServerDescriptor | null {
  return getExtractedConfig("mcp").servers?.find(declaration => declaration.name === server) ?? null;
}

/** Get the URL of an MCP server, which is also its OAuth2 resource identifier (RFC 8707) and the audience of its tokens
    @param server - Fully qualified name of the server, eg mymodule:portal
    @param issuer - OAuth2 issuer of the server's WRD schema
    @returns The URL */
export function getMCPServerURL(server: string, issuer: string): string {
  return new URL(issuer).origin + mcpPathPrefix + server.replace(":", "/");
}

/** Get the WRD schema whose users sign in to an MCP server. For a server declared with primaryUserSchema, that's the
    primary user management schema, which is a setting of the installation and so is looked up on every call
    @param server - The server's declaration
    @returns The schema's tag */
export async function getMCPServerWRDSchema(server: MCPServerDescriptor): Promise<string> {
  return server.wrdSchema ?? await getPrimaryUserSchemaTag();
}

/** Get the MCP servers whose users sign in with a WRD schema
    @param wrdSchema - Tag of the schema
    @returns The declarations of its servers, in the order they're declared */
export async function getMCPServersForSchema(wrdSchema: string): Promise<MCPServerDescriptor[]> {
  const servers = getExtractedConfig("mcp").servers ?? [];
  //Without a primary user management schema (the backend has no wrdAuth settings), servers using it have no users
  const primarySchema = servers.some(server => server.wrdSchema === null) ? await getPrimaryUserSchemaTag().catch(() => null) : null;
  return servers.filter(server => (server.wrdSchema ?? primarySchema) === wrdSchema);
}
