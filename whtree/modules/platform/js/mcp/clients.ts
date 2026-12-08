/* The MCP clients that may register themselves with the identity provider of a schema offering MCP servers, and the
   redirect URIs they may use. They're listed in mod::platform/data/facts/mcp-clients.yml */

import { readFile } from "node:fs/promises";
import { decodeYAML } from "@mod-platform/js/devsupport/yaml";

/** An MCP client as listed in mcp-clients.yml */
export type MCPClientDefinition = {
  /** Human readable name of the client (or kind of client) */
  name: string;
  /** Redirect URIs the client may register, as URLPatterns */
  redirectURIs: string[];
};

type MCPClientsFacts = {
  mcpClients: MCPClientDefinition[];
};

type CompiledMCPClient = {
  name: string;
  patterns: URLPattern[];
};

let mcpClients: Promise<CompiledMCPClient[]> | undefined;

async function loadMCPClients(): Promise<CompiledMCPClient[]> {
  const facts = decodeYAML<MCPClientsFacts>(await readFile(__dirname + "/../../data/facts/mcp-clients.yml", "utf8"));
  return facts.mcpClients.map(client => ({
    name: client.name,
    patterns: client.redirectURIs.map(pattern => new URLPattern(pattern))
  }));
}

/** Get the MCP clients listed in mcp-clients.yml. The file is part of the WebHare installation, so it's read only once */
async function getMCPClients(): Promise<CompiledMCPClient[]> {
  mcpClients ||= loadMCPClients();
  return await mcpClients;
}

/** Find the MCP client a redirect URI belongs to
    @param redirectURI - Redirect URI a client wants to register
    @returns The client the URI matches, or null if MCP clients may not register this redirect URI */
export async function matchMCPRedirectURI(redirectURI: string): Promise<{ name: string } | null> {
  const url = URL.parse(redirectURI);
  //URLPatterns match any username, password and fragment unless they say otherwise. Redirect URIs never need them
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
    return null;

  for (const client of await getMCPClients())
    if (client.patterns.some(pattern => pattern.test(url)))
      return { name: client.name };
  return null;
}
