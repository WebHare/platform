// @webhare/cli: Manage MCP servers

import { CLIRuntimeError, runCli } from "@webhare/cli";
import { getOpenIDIssuer } from "@webhare/auth";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import type { MCPServerDescriptor } from "@mod-system/js/internal/generation/gen_extract_mcp";
import { getAuthServerMetadataURL } from "@mod-platform/js/auth/openid";
import { formatTable } from "@mod-platform/js/cli/output";
import { getMCPServerInstructions } from "@mod-platform/js/mcp/tools";
import { getMCPServerURL, getMCPServerWRDSchema, mcpPathPrefix } from "@mod-platform/js/mcp/servers";
import { getMCPRegistrationSettings } from "@mod-platform/js/mcp/registration";
import { getMCPToolName } from "@mod-platform/js/mcp/toolnames";

function getServers(): MCPServerDescriptor[] {
  return getExtractedConfig("mcp").servers ?? [];
}

function getServer(name: string): MCPServerDescriptor {
  const server = getServers().find(candidate => candidate.name === name);
  if (!server)
    throw new CLIRuntimeError(`No MCP server '${name}' is declared. 'wh mcp list' lists the servers`);
  return server;
}

/** Describe an MCP server: where it's offered and who can use it
    @param server - The server's declaration */
async function describeServer(server: MCPServerDescriptor) {
  const wrdSchema = await getMCPServerWRDSchema(server);
  const schemaExists = await wrd<WRDSchemaLike["platform:basewrdschema"]>(wrdSchema).exists();
  const issuer = schemaExists ? await getOpenIDIssuer(wrdSchema) : null;
  const url = issuer ? getMCPServerURL(server.name, issuer) : null;
  const registration = schemaExists ? await getMCPRegistrationSettings(wrdSchema) : null;
  return {
    name: server.name,
    title: server.title,
    wrdSchema,
    primaryUserSchema: server.wrdSchema === null,
    schemaExists,
    issuer,
    url,
    protectedResourceMetadataUrl: url ? new URL(url).origin + "/.well-known/oauth-protected-resource" + new URL(url).pathname : null,
    authServerMetadataUrl: schemaExists ? await getAuthServerMetadataURL(wrdSchema) : null,
    mcpRegistration: registration ? {
      enabled: registration.mcpRegistration,
      extraRedirectURIs: registration.extraRedirectURIs
    } : null
  };
}

/** List the tools an MCP server offers, under the names its clients see */
function getServerTools(server: string) {
  return (getExtractedConfig("mcp").tools ?? [])
    .filter(tool => tool.addToServers.includes(server))
    .map(tool => ({
      name: getMCPToolName(tool.module, tool.toolName, server),
      module: tool.module,
      title: tool.title,
      readOnly: tool.annotations.readOnlyHint === true
    }))
    .toSorted((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function describeRegistration(info: Awaited<ReturnType<typeof describeServer>>): string {
  if (!info.mcpRegistration)
    return "schema doesn't exist";
  if (!info.mcpRegistration.enabled)
    return "disabled";
  return info.issuer ? "enabled" : "enabled, but the schema has no identity provider site";
}

runCli({
  description: `Manage the MCP servers that modules declare in mcpServers. A server is offered at ${mcpPathPrefix}<module>/<server> on the host of its WRD schema's identity provider`,
  flags: {
    "j,json": { description: "Output in JSON format" }
  },
  subCommands: {
    list: {
      shortDescription: "List the MCP servers",
      options: {
        "s,schema": { description: "Only list the servers of this WRD schema" }
      },
      main: async ({ opts }) => {
        const servers = [];
        for (const server of getServers()) {
          const info = await describeServer(server);
          if (opts.schema && info.wrdSchema !== opts.schema)
            continue;
          servers.push({ ...info, tools: getServerTools(server.name).length });
        }

        if (opts.json) {
          console.log(JSON.stringify(servers, null, 2));
          return;
        }
        if (!servers.length) {
          console.log(opts.schema ? `No MCP servers use WRD schema '${opts.schema}'` : "No MCP servers are declared");
          return;
        }
        console.log(formatTable(servers.map(info => ({
          server: info.name,
          title: info.title,
          wrdSchema: info.wrdSchema + (info.primaryUserSchema ? " (primary)" : ""),
          tools: info.tools,
          registration: describeRegistration(info),
          url: info.url ?? ""
        }))));
      }
    },
    describe: {
      shortDescription: "Describe an MCP server",
      description: "Show where an MCP server is offered, its OAuth2 metadata, its tools (under the names its clients see) and its instructions",
      arguments: [{ name: "<server>", description: "Server, eg. platform:webhare" }],
      main: async ({ opts, args }) => {
        const server = getServer(args.server);
        const info = await describeServer(server);
        const tools = getServerTools(server.name);
        const instructions = getMCPServerInstructions(getExtractedConfig("mcp").instructions ?? [], server.name) ?? null;

        if (opts.json) {
          console.log(JSON.stringify({ ...info, tools, instructions }, null, 2));
          return;
        }
        console.log("MCP server:       " + info.name + (info.title ? ` (${info.title})` : ""));
        console.log("WRD schema:       " + info.wrdSchema + (info.primaryUserSchema ? " (primary user management schema)" : "") + (info.schemaExists ? "" : " - doesn't exist"));
        console.log("URL:              " + (info.url ?? "not available, the schema has no identity provider site"));
        console.log("Issuer:           " + (info.issuer ?? "no identity provider site"));
        console.log("Resource metadata:" + (info.protectedResourceMetadataUrl ? " " + info.protectedResourceMetadataUrl : " not available"));
        console.log("OAuth2 metadata:  " + (info.authServerMetadataUrl ?? "not available"));
        console.log("MCP registration: " + describeRegistration(info));
        if (info.mcpRegistration?.extraRedirectURIs.length)
          console.log("Extra redirect URIs: " + info.mcpRegistration.extraRedirectURIs.join(", "));

        console.log("\nTools:");
        console.log(tools.length ? formatTable(tools.map(tool => ({ ...tool, readOnly: tool.readOnly ? "yes" : "" }))) : "none");
        console.log("\nInstructions:");
        console.log(instructions ?? "none");
      }
    }
  }
});
