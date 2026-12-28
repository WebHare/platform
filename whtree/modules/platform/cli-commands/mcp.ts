// @webhare/cli: Manage MCP servers

import { CLIRuntimeError, enumOption, runCli } from "@webhare/cli";
import { getOpenIDIssuer } from "@webhare/auth";
import { describeMCPServer } from "@webhare/mcp";
import { getSchemaSettings, updateSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";
import { runInWork } from "@webhare/whdb";
import { compressUUID } from "@webhare/auth/src/identity";
import { isValidURLPattern } from "@mod-platform/js/mcp/clients";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import type { MCPServerDescriptor } from "@mod-system/js/internal/generation/gen_extract_mcp";
import { getMCPAuthServerMetadataURL, getMCPIssuer } from "@mod-platform/js/auth/openid";
import { formatTable } from "@mod-platform/js/cli/output";
import { getMCPServerInstructions, getTools } from "@mod-platform/js/mcp/tools";
import { getOfferedSkills } from "@mod-platform/js/mcp/skills";
import { getMCPServersForSchema, getMCPServerWRDSchema, mcpPathPrefix } from "@mod-platform/js/mcp/servers";
import { getMCPRegistrationSettings } from "@mod-platform/js/mcp/registration";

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
  const { title, wrdSchema, primaryUserSchema, url } = await describeMCPServer(server.name);
  const schemaExists = await wrd<WRDSchemaLike["platform:basewrdschema"]>(wrdSchema).exists();
  const issuer = schemaExists ? await getOpenIDIssuer(wrdSchema) : null;
  const registration = schemaExists ? await getMCPRegistrationSettings(wrdSchema) : null;
  return {
    name: server.name,
    title,
    wrdSchema,
    primaryUserSchema,
    schemaExists,
    issuer,
    url,
    protectedResourceMetadataUrl: url ? new URL(url).origin + "/.well-known/oauth-protected-resource" + new URL(url).pathname : null,
    //MCP clients are sent to the schema's MCP issuer, where they register. It only exists while they can
    authServerMetadataUrl: issuer && registration && (registration.openRegistration || registration.acceptsMCPClients) ? getMCPAuthServerMetadataURL(getMCPIssuer(wrdSchema, issuer)) : null,
    mcpRegistration: registration ? {
      enabled: registration.mcpRegistration,
      extraRedirectURIs: registration.extraRedirectURIs
    } : null
  };
}

/** List the tools an MCP server offers, under the names its clients see */
function getServerTools(server: string) {
  return getTools(server)
    .map(({ name, tool }) => ({
      name,
      module: tool.module,
      title: tool.title,
      readOnly: tool.annotations.readOnlyHint === true
    }))
    .toSorted((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** List the skills an MCP server offers. Skills without a valid SKILL.md aren't offered to clients, so they're left out */
function getServerSkills(server: string) {
  return getOfferedSkills(server).map(({ skill }) => ({
    name: skill.skillName,
    module: skill.module,
    path: skill.path
  }));
}

function describeRegistration(info: Awaited<ReturnType<typeof describeServer>>): string {
  if (!info.mcpRegistration)
    return "schema doesn't exist";
  if (!info.mcpRegistration.enabled)
    return "disabled";
  return info.issuer ? "enabled" : "enabled, but the schema has no identity provider site";
}

/** List the clients that registered with a WRD schema as MCP clients */
async function getMCPClients(wrdSchema: string) {
  const clients = await wrd<WRDSchemaLike["wrd:idp"]>(wrdSchema).query("wrdauthApplication")
    .select(["wrdId", "wrdGuid", "wrdCreated", "dynamicStatus", "dynamicRegistration", "callbackUrls"])
    .where("dynamicStatus", "!=", null)
    .execute();
  return clients.filter(client => client.dynamicRegistration?.mcpOnly).map(client => ({
    wrdId: client.wrdId,
    clientId: compressUUID(client.wrdGuid),
    name: typeof client.dynamicRegistration?.request.client_name === "string" ? client.dynamicRegistration.request.client_name : "",
    status: client.dynamicStatus,
    registered: client.wrdCreated,
    redirectURIs: client.callbackUrls.map(callback => callback.url)
  }));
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
          servers.push({ ...info, tools: getServerTools(server.name).length, skills: getServerSkills(server.name).length });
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
          skills: info.skills,
          registration: describeRegistration(info),
          url: info.url ?? ""
        }))));
      }
    },
    describe: {
      shortDescription: "Describe an MCP server",
      description: "Show where an MCP server is offered, its OAuth2 metadata, its tools (under the names its clients see), its skills and its instructions",
      arguments: [{ name: "<server>", description: "Server, eg. platform:webhare" }],
      main: async ({ opts, args }) => {
        const server = getServer(args.server);
        const info = await describeServer(server);
        const tools = getServerTools(server.name);
        const skills = getServerSkills(server.name);
        const instructions = getMCPServerInstructions(getExtractedConfig("mcp").instructions ?? [], server.name) ?? null;

        if (opts.json) {
          console.log(JSON.stringify({ ...info, tools, skills, instructions }, null, 2));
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
        console.log("\nSkills:");
        console.log(skills.length ? formatTable(skills) : "none");
        console.log("\nInstructions:");
        console.log(instructions ?? "none");
      }
    },
    clients: {
      shortDescription: "List the MCP clients registered for a server",
      description: "List the clients that registered as MCP clients with the identity provider of an MCP server's WRD schema (so for all its MCP servers). "
        + "A client's status is 'created' until it first gets a token, and 'active' after that. Clients that registered while the schema accepted any client aren't listed",
      options: {
        "delete": { description: "Delete this client (by client ID), which ends the access it was given", multiple: true }
      },
      arguments: [{ name: "<server>", description: "Server, eg. platform:webhare" }],
      main: async ({ opts, args }) => {
        const wrdSchema = await getMCPServerWRDSchema(getServer(args.server));
        if (!await wrd<WRDSchemaLike["wrd:idp"]>(wrdSchema).exists())
          throw new CLIRuntimeError(`WRD schema '${wrdSchema}' of MCP server '${args.server}' doesn't exist`);

        let clients = await getMCPClients(wrdSchema);
        if (opts.delete?.length) {
          const toDelete = opts.delete.map(clientId => clients.find(client => client.clientId === clientId) ?? (() => {
            throw new CLIRuntimeError(`No MCP client '${clientId}' is registered with WRD schema '${wrdSchema}'`);
          })());
          await runInWork(() => wrd<WRDSchemaLike["wrd:idp"]>(wrdSchema).delete("wrdauthApplication", toDelete.map(client => client.wrdId)));
          clients = clients.filter(client => !toDelete.includes(client));
          if (!opts.json)
            console.log(`Deleted ${toDelete.length === 1 ? "1 client" : `${toDelete.length} clients`}`);
        }

        if (opts.json) {
          console.log(JSON.stringify(clients.map(({ wrdId, ...client }) => client), null, 2));
          return;
        }
        if (!clients.length) {
          console.log(`No MCP clients are registered with WRD schema '${wrdSchema}'`);
          return;
        }
        console.log(formatTable(clients.map(client => ({ clientId: client.clientId, name: client.name, status: client.status, registered: client.registered, redirectURIs: client.redirectURIs.join(" ") }))));
      }
    },
    setup: {
      shortDescription: "Configure how MCP clients register",
      description: "Configure how MCP clients register with the identity provider of an MCP server's WRD schema. These settings belong to the schema, so they apply to all its MCP servers. "
        + "MCP clients can register by default, with the redirect URIs in mod::platform/data/facts/mcp-clients.yml (local applications and known hosted clients such as claude.ai and ChatGPT). "
        + "Clients that register this way can only get tokens for the schema's MCP servers",
      options: {
        "registration": { description: "Let MCP clients register themselves (true or false)", type: enumOption(["true", "false"]) },
        "add-redirect-uri": { description: "Also let MCP clients register this redirect URI, a URLPattern (eg. https://app.example.com/callback or https://*.example.com/*)", multiple: true },
        "remove-redirect-uri": { description: "Remove a redirect URI added with --add-redirect-uri", multiple: true }
      },
      arguments: [{ name: "<server>", description: "Server, eg. platform:webhare" }],
      main: async ({ opts, args }) => {
        const server = getServer(args.server);
        const wrdSchema = await getMCPServerWRDSchema(server);
        const schema = wrd<WRDSchemaLike["platform:basewrdschema"]>(wrdSchema);
        if (!await schema.exists())
          throw new CLIRuntimeError(`WRD schema '${wrdSchema}' of MCP server '${server.name}' doesn't exist`);
        const add = opts.addRedirectUri ?? [], remove = opts.removeRedirectUri ?? [];
        if (!opts.registration && !add.length && !remove.length)
          throw new CLIRuntimeError("Nothing to configure, specify eg. --registration=false or --add-redirect-uri", { showHelp: true });
        for (const pattern of add)
          if (!isValidURLPattern(pattern) || !/^https?:\/\//.test(pattern))
            throw new CLIRuntimeError(`'${pattern}' isn't a valid URLPattern for an http(s) redirect URI`);

        await runInWork(async () => {
          const { dynamicRegistration } = await getSchemaSettings(schema, ["dynamicRegistration"]);
          const current = dynamicRegistration?.mcp ?? {};
          const unknown = remove.filter(pattern => !current.extraRedirectURIs?.includes(pattern));
          if (unknown.length)
            throw new CLIRuntimeError(`Not an added redirect URI: ${unknown.join(", ")}`);

          const extraRedirectURIs = [...new Set([...(current.extraRedirectURIs ?? []).filter(pattern => !remove.includes(pattern)), ...add])];
          const enabled = opts.registration ? opts.registration === "true" : current.enabled;
          await updateSchemaSettings(schema, {
            dynamicRegistration: {
              enabled: dynamicRegistration?.enabled ?? false,
              mcp: {
                ...enabled === false ? { enabled } : {},
                ...extraRedirectURIs.length ? { extraRedirectURIs } : {}
              }
            }
          });
        });

        const info = await describeServer(server);
        const affected = (await getMCPServersForSchema(wrdSchema)).map(candidate => candidate.name);
        if (opts.json) {
          console.log(JSON.stringify({ wrdSchema, servers: affected, mcpRegistration: info.mcpRegistration }, null, 2));
          return;
        }
        console.log(`MCP registration for WRD schema ${wrdSchema}: ${describeRegistration(info)}`);
        if (info.mcpRegistration?.extraRedirectURIs.length)
          console.log("Extra redirect URIs: " + info.mcpRegistration.extraRedirectURIs.join(", "));
        if (affected.length > 1)
          console.log("This also applies to: " + affected.filter(name => name !== server.name).join(", "));
      }
    }
  }
});
