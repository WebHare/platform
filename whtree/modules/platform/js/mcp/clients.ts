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
    @param extraRedirectURIs - Redirect URIs (URLPatterns) allowed for a schema in addition to mcp-clients.yml. Invalid
      patterns are ignored
    @returns The client the URI matches (with a null name for an extra redirect URI), or null if MCP clients may not
      register this redirect URI */
export async function matchMCPRedirectURI(redirectURI: string, extraRedirectURIs: string[] = []): Promise<{ name: string | null } | null> {
  const url = URL.parse(redirectURI);
  //URLPatterns match any username, password and fragment unless they say otherwise. Redirect URIs never need them
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
    return null;

  for (const client of await getMCPClients())
    if (client.patterns.some(pattern => pattern.test(url)))
      return { name: client.name };
  for (const pattern of extraRedirectURIs)
    if (isValidURLPattern(pattern) && new URLPattern(pattern).test(url))
      return { name: null };
  return null;
}

/** Check whether a string is a valid URLPattern */
export function isValidURLPattern(pattern: string): boolean {
  try {
    new URLPattern(pattern);
    return true;
  } catch {
    return false;
  }
}
