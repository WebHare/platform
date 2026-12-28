/* Dynamic client registration for MCP clients. Every WRD schema with MCP servers lets MCP clients register themselves
   with its identity provider, independent of the schema's own dynamicRegistration.enabled. They register at the schema's
   MCP issuer (getMCPIssuer in auth/openid.ts), which the MCP servers' protected resource metadata points them to. Those
   clients can only get tokens for the schema's MCP servers, and must use a redirect URI listed in mcp-clients.yml (or
   added for the schema) */

import { getSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";
import { getMCPServersForSchema } from "./servers";
import type { MCPServerDescriptor } from "@mod-system/js/internal/generation/gen_extract_mcp";

export type MCPRegistrationSettings = {
  /** dynamicRegistration.enabled: any client may register, not just MCP clients */
  openRegistration: boolean;
  /** dynamicRegistration.mcp.enabled (default true): MCP clients may register with an allowed redirect URI. Only has an
      effect if the schema has MCP servers */
  mcpRegistration: boolean;
  /** dynamicRegistration.mcp.extraRedirectURIs: redirect URIs (URLPatterns) MCP clients may register in addition to
      those in mcp-clients.yml */
  extraRedirectURIs: string[];
  /** The schema's MCP servers */
  servers: MCPServerDescriptor[];
  /** Whether the schema accepts registrations from MCP clients that are limited to its MCP servers: mcpRegistration is
      set and the schema has MCP servers. This ignores openRegistration, which lets MCP clients register as normal clients */
  acceptsMCPClients: boolean;
};

/** Get the MCP registration settings of a WRD schema
    @param wrdSchema - Tag of the schema
    @returns The settings, with defaults applied */
export async function getMCPRegistrationSettings(wrdSchema: string): Promise<MCPRegistrationSettings> {
  const servers = await getMCPServersForSchema(wrdSchema);
  const { dynamicRegistration } = await getSchemaSettings(wrd<WRDSchemaLike["platform:basewrdschema"]>(wrdSchema), ["dynamicRegistration"]);
  const mcpRegistration = dynamicRegistration?.mcp?.enabled !== false;
  return {
    openRegistration: dynamicRegistration?.enabled === true,
    mcpRegistration,
    extraRedirectURIs: dynamicRegistration?.mcp?.extraRedirectURIs ?? [],
    servers,
    acceptsMCPClients: servers.length > 0 && mcpRegistration
  };
}

/** Check whether clients can register with a WRD schema to use its MCP servers: either the schema accepts any client
    (dynamicRegistration.enabled) or it accepts MCP clients. MCP clients can't connect without registering, so the schema's
    MCP servers are only offered while this is true
    @param wrdSchema - Tag of the schema
    @returns True if MCP clients can register */
export async function canMCPClientsRegister(wrdSchema: string): Promise<boolean> {
  const settings = await getMCPRegistrationSettings(wrdSchema);
  return settings.openRegistration || settings.acceptsMCPClients;
}
