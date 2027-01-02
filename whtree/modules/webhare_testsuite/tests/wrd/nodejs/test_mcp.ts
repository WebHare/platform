import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { createFirstPartyToken, type JWTPayload } from "@webhare/auth";
import { createCodeVerifier, decompressUUID, IdentityProvider } from "@webhare/auth/src/identity";
import { createMCPClient, describeMCPServer, openMCPServer, type MCPClient, type MCPHTTPError, type MCPProtocolError, type MCPServerConnection, type MCPServerOpenError, type MCPToolOutput } from "@webhare/mcp";
import type { whoami } from "@mod-webhare_testsuite/js/mcp-tools";
import { HTTPSuccessCode } from "@webhare/router";
import { IncomingWebRequest } from "@webhare/router/src/request";
import { backendConfig, broadcast, decryptForThisServer, toResourcePath } from "@webhare/services";
import { throwError, updateURL } from "@webhare/std";
import { runInWork } from "@webhare/whdb";
import { getSchemaSettings, updateSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";
import { createCodeChallenge } from "@webhare/auth/src/pkce";
import { retrieveTokens, returnAuthorizeFlow, startAuthorizeFlow } from "@mod-platform/js/auth/openid";
import { getMCPToolName } from "@mod-platform/js/mcp/toolnames";
import { matchMCPRedirectURI } from "@mod-platform/js/mcp/clients";
import { getMCPServerForPath, getMCPServersForSchema, getMCPServerWRDSchema } from "@mod-platform/js/mcp/servers";
import { getMCPRegistrationSettings } from "@mod-platform/js/mcp/registration";
import { getMCPServerPropertiesForHS, getMCPServerTreeForHS, getMCPToolSchemasForHS, getMCPToolTemplate, getMCPToolTestInfoForHS, runMCPToolForHS } from "@mod-platform/js/mcp/dashboard";
import { getPrimaryUserSchemaTag } from "@webhare/auth/src/support";
import { getAuthSettings } from "@webhare/auth/src/settings";
import { getMCPServerInstructions, getTools } from "@mod-platform/js/mcp/tools";
import { getSkillFileURI, parseSkillFrontmatter } from "@mod-platform/js/mcp/skills";
import { collectMCPInstructions, collectMCPSkills } from "@mod-system/js/internal/generation/gen_extract_mcp";
import { installTestModule } from "@mod-webhare_testsuite/js/config/testhelpers";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { YAML } from "@webhare/deps";

const mcpClientCallback = "http://127.0.0.1:33418/callback";
/** The client registered by testDynamicRegistration */
let mcpClient: { clientId: string; clientSecret: string } | undefined;

async function setupMCP() {
  await test.resetWTS({
    users: {
      sysop: { grantRights: ["system:sysop"] },
      blocked: {},
      closed: {}
    },
    wrdSchema: "webhare_testsuite:testschema",
    schemaDefinitionResource: toResourcePath(__dirname + "/data/usermgmt_oidc.wrdschema.xml")
  });

  broadcast("system:internal.clearopenidcaches");
}

async function getMCPURLs() {
  //webhare_testsuite:testserver is offered on the host of testschema's identity provider, the JS test site
  const testsite = await test.getTestSiteJS();
  const origin = new URL(testsite.webRoot).origin;
  return {
    issuer: testsite.webRoot.replace(/\/$/, ""),
    //The issuer MCP clients are sent to, where they register. Its metadata is at the well-known path inserted before its path
    mcpIssuer: origin + "/.wh/openid/webhare_testsuite/testschema/mcp",
    mcpIssuerMetadataUrl: origin + "/.well-known/oauth-authorization-server/.wh/openid/webhare_testsuite/testschema/mcp",
    mcpUrl: origin + "/.wh/mcp/webhare_testsuite/testserver",
    protectedResourceUrl: origin + "/.well-known/oauth-protected-resource/.wh/mcp/webhare_testsuite/testserver"
  };
}

function testServerPaths() {
  test.eqPartial({ name: "webhare_testsuite:testserver", wrdSchema: "webhare_testsuite:testschema", title: "WebHare testsuite" }, getMCPServerForPath("/.wh/mcp/webhare_testsuite/testserver"));
  test.eq(null, getMCPServerForPath("/.wh/mcp/webhare_testsuite/nosuchserver"));
  test.eq(null, getMCPServerForPath("/.wh/mcp/webhare_testsuite/testserver/"));
  test.eq(null, getMCPServerForPath("/.wh/mcp/webhare_testsuite"));
}

async function testPlatformServer() {
  //The platform's own server is offered on the backend, for the users of the primary user management schema
  const platformServer = getMCPServerForPath("/.wh/mcp/platform/webhare") ?? throwError("platform:webhare not found");
  test.eqPartial({ name: "platform:webhare", wrdSchema: null }, platformServer);
  const primarySchema = await getPrimaryUserSchemaTag();
  test.eq(primarySchema, await getMCPServerWRDSchema(platformServer));
  //Servers with a fixed schema keep it
  test.eq("webhare_testsuite:testschema", await getMCPServerWRDSchema(getMCPServerForPath("/.wh/mcp/webhare_testsuite/testserver") ?? throwError("testserver not found")));

  const backendOrigin = new URL(backendConfig.backendURL).origin;
  const metadata = await fetch(backendOrigin + "/.well-known/oauth-protected-resource/.wh/mcp/platform/webhare");
  //MCP clients can register with the primary user management schema unless the installation disabled that
  if (metadata.ok)
    test.eqPartial({ resource: backendOrigin + "/.wh/mcp/platform/webhare" }, await metadata.json());
  else
    test.eqPartial({ error: new RegExp(`MCP clients can't register with WRD schema '${primarySchema}'|No identity provider site`) }, await metadata.json());
}

async function testLocalServer() {
  //openMCPServer calls the server in-process, without going through HTTP and OAuth tokens
  const sysop = test.getUser("sysop");
  const server = await openMCPServer("webhare_testsuite:testserver", { user: sysop.wrdId, scopes: ["testfw"] });
  test.eqPartial({ server: "webhare_testsuite:testserver", title: "WebHare testsuite", wrdSchema: "webhare_testsuite:testschema" }, server);
  test.assert(server.instructions?.includes("This is the MCP server of the WebHare testsuite."), `Expected our instructions in ${JSON.stringify(server.instructions)}`);
  test.eq(["whoami", "greet", "fail"], (await server.listTools()).map(tool => tool.name).filter(name => ["whoami", "greet", "fail"].includes(name)));

  //Tools get the user, server and scopes we opened the server with
  const whoamiResult = await server.callTool<MCPToolOutput<typeof whoami>>("whoami");
  test.eq(undefined, whoamiResult.isError);
  test.eqPartial({ wrdSchema: "webhare_testsuite:testschema", entityId: sysop.wrdId, login: sysop.login, scopes: ["testfw"] }, whoamiResult.structuredContent);

  //Arguments are validated, and failing tools don't reveal their exception, just like over HTTP
  test.eq({ content: [{ type: "text", text: "Hello, Arnold!" }], structuredContent: { greeting: "Hello, Arnold!" } }, await server.callTool("greet", { name: "Arnold" }));
  test.eqPartial({ isError: true, content: [{ text: /^Invalid arguments for tool 'greet': .*must have required property 'name'/ }] }, await server.callTool("greet"));
  test.eq({ content: [{ type: "text", text: "Tool 'fail' failed with an internal error" }], isError: true }, await server.callTool("fail"));

  //Unknown tools and non-object arguments are protocol errors, as over HTTP
  test.eq(-32602, (await test.throws(/error -32602.*Unknown tool: nosuchtool/, server.callTool("nosuchtool")) as MCPProtocolError).code);
  test.eq(-32602, (await test.throws(/error -32602/, server.callTool("whoami", ["x"] as unknown as Record<string, unknown>)) as MCPProtocolError).code);

  //The server must be declared, and the user must be an entity of its schema
  test.eq("unknown-server", (await test.throws(/No MCP server named 'webhare_testsuite:nosuchserver'/, openMCPServer("webhare_testsuite:nosuchserver", { user: sysop.wrdId })) as MCPServerOpenError).code);
  test.eq("unknown-user", (await test.throws(/User #2147483647 is not an entity of WRD schema 'webhare_testsuite:testschema'/, openMCPServer("webhare_testsuite:testserver", { user: 2147483647 })) as MCPServerOpenError).code);

  //Like the HTTP endpoint for the owner of a token, we refuse users whose account isn't active
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const blocked = test.getUser("blocked").wrdId;
  await openMCPServer("webhare_testsuite:testserver", { user: blocked });
  await runInWork(() => testSchema.update("wrdPerson", blocked, { wrdauthAccountStatus: { status: "blocked", reason: "test_mcp" } }));
  test.eq("account-disabled", (await test.throws(new RegExp(`User #${blocked} of MCP server 'webhare_testsuite:testserver' has been disabled`), openMCPServer("webhare_testsuite:testserver", { user: blocked })) as MCPServerOpenError).code);
  const closed = test.getUser("closed").wrdId;
  await openMCPServer("webhare_testsuite:testserver", { user: closed });
  await runInWork(() => testSchema.close("wrdPerson", closed));
  test.eq("user-closed", (await test.throws(new RegExp(`User #${closed} has been closed in WRD schema 'webhare_testsuite:testschema'`), openMCPServer("webhare_testsuite:testserver", { user: closed })) as MCPServerOpenError).code);
  const primarySchema = await getPrimaryUserSchemaTag();
  //A fresh installation (eg. CI) has no users in the primary schema yet, so we add our own
  const primaryUserSchema = wrd<"*">(primarySchema);
  const authSettings = await getAuthSettings(primaryUserSchema) ?? throwError(`No account type set for '${primarySchema}'`);
  const loginAttribute = authSettings.loginAttribute ?? throwError(`No login attribute set for '${primarySchema}'`);
  const backendUserLogin = "mcp-backenduser@beta.webhare.net";
  const backendUser = await runInWork(async () => {
    //Remove the account left behind by an earlier run, so we always start with a fresh, active account
    const oldUsers = await primaryUserSchema.query(authSettings.accountType).where(loginAttribute, "=", backendUserLogin).historyMode("all").select("wrdId").execute();
    if (oldUsers.length)
      await primaryUserSchema.delete(authSettings.accountType, oldUsers);
    //The account closes itself after an hour, so it won't linger in the user management of the server running this test
    return await primaryUserSchema.insert(authSettings.accountType, {
      wrdClosed: new Date(Date.now() + 60 * 60 * 1000),
      [loginAttribute]: backendUserLogin,
      ...(authSettings.emailAttribute ? { [authSettings.emailAttribute]: backendUserLogin } : {}),
      wrdFirstName: "MCP",
      wrdLastName: "Backend user",
      ...(authSettings.hasWhuserUnit ? { whuserUnit: await primaryUserSchema.search("whuserUnit", "wrdTitle", "Users", { matchCase: false }) ?? await primaryUserSchema.insert("whuserUnit", { wrdTitle: "Users" }) } : {}),
      ...(authSettings.hasAccountStatus ? { wrdauthAccountStatus: { status: "active" } } : {})
    });
  });
  await test.throws(/is not an entity of WRD schema 'webhare_testsuite:testschema'/, openMCPServer("webhare_testsuite:testserver", { user: backendUser }));

  //A server with primaryUserSchema is opened for the users of the primary user management schema
  const platformServer = await openMCPServer("platform:webhare", { user: backendUser });
  test.eq(primarySchema, platformServer.wrdSchema);
  await test.throws(new RegExp(`is not an entity of WRD schema '${primarySchema}'`), openMCPServer("platform:webhare", { user: sysop.wrdId }));
}

async function testDashboardPanel() {
  //The 'MCP Tools' dashboard panel offers the WRD schemas of servers with tools, defaulting to the primary user schema
  const { schemas, primary } = await getMCPToolSchemasForHS();
  test.assert(schemas.includes("webhare_testsuite:testschema"));
  //Only modules add tools to platform:webhare, and a bare installation (eg. CI) has none. Other installed modules may
  //also offer tools on the primary user schema, so we only check that platform:webhare's tools get it offered
  if (getTools("platform:webhare").length)
    test.assert(schemas.includes(primary), "The primary user schema is offered when platform:webhare has tools");

  //It lists the schema's servers with their tools under the names clients see
  const testtree = await getMCPServerTreeForHS("webhare_testsuite:testschema");
  const testserver = testtree.find(row => row.name === "webhare_testsuite:testserver") ?? throwError("testserver not listed");
  test.eqPartial({ source: "", istool: false }, testserver);
  test.eq(["fail", "greet", "whoami"], testserver.subnodes.map(row => row.name).filter(name => ["whoami", "greet", "fail"].includes(name)));
  test.eqPartial({ rowkey: "webhare_testsuite:testserver/greet", server: "webhare_testsuite:testserver", source: "webhare_testsuite", readonly: true, istool: true }, testserver.subnodes.find(row => row.name === "greet"));
  test.assert(!testtree.some(row => row.name === "platform:webhare"), "platform:webhare's users are in another schema");
  test.assert((await getMCPServerTreeForHS(primary)).some(row => row.name === "platform:webhare"));

  //describeMCPServer gives the URL a server is offered at, on the host of its schema's identity provider
  const { mcpUrl } = await getMCPURLs();
  test.eq({ title: "WebHare testsuite", wrdSchema: "webhare_testsuite:testschema", primaryUserSchema: false, url: mcpUrl }, await describeMCPServer("webhare_testsuite:testserver"));
  test.eqPartial({ wrdSchema: primary, primaryUserSchema: true }, await describeMCPServer("platform:webhare"));
  test.eq("unknown-server", (await test.throws(/No MCP server named 'webhare_testsuite:nosuchserver' has been declared/, describeMCPServer("webhare_testsuite:nosuchserver")) as MCPServerOpenError).code);

  //The properties dialog shows the URL the server is offered at
  test.eq({
    title: "WebHare testsuite",
    wrdschema: "webhare_testsuite:testschema",
    primaryuserschema: false,
    url: mcpUrl,
    claudecommand: `claude mcp add --scope user --transport http webhare_testsuite-testserver ${mcpUrl}`
  }, await getMCPServerPropertiesForHS("webhare_testsuite:testserver"));
  await test.throws(/No MCP server named 'webhare_testsuite:nosuchserver' has been declared/, getMCPServerPropertiesForHS("webhare_testsuite:nosuchserver"));

  //The test dialog offers a template that passes the tool's validation once the required values are filled in
  const greetInfo = await getMCPToolTestInfoForHS("webhare_testsuite:testserver", "greet");
  test.eqPartial({ title: "Greet", wrdschema: "webhare_testsuite:testschema", needsconfirm: false }, greetInfo);
  test.eq({ name: "" }, YAML.parse(greetInfo.template));
  test.eq(/# Name of the person to greet\nname: "" {2}# required, string/, greetInfo.template);
  test.eqPartial({ required: ["name"] }, YAML.parse(greetInfo.inputschema));
  test.eqPartial({ needsconfirm: true, template: "# This tool takes no arguments\n" }, await getMCPToolTestInfoForHS("webhare_testsuite:testserver", "fail"));
  await test.throws(/doesn't offer a tool named 'nosuchtool'/, getMCPToolTestInfoForHS("webhare_testsuite:testserver", "nosuchtool"));

  //Optional properties are commented out, values that YAML would wrap stay on one line, and required objects always get a value
  const template = getMCPToolTemplate({
    type: "object",
    properties: {
      longdefault: { type: "string", default: "x".repeat(100) + " " + "y".repeat(100) },
      listdefault: { type: "array", items: { type: "string" }, default: ["a".repeat(30), "b".repeat(30), "c".repeat(30)] },
      count: { type: "integer", minimum: 1 },
      kind: { enum: ["first", "second"] },
      options: { type: "object", properties: { verbose: { type: "boolean" } } },
      target: { type: "object", properties: { id: { type: "integer" }, label: { type: "string" } }, required: ["id"] },
      choice: { anyOf: [{ type: "string" }, { type: "integer" }] }
    },
    required: ["longdefault", "kind", "options", "target"]
  });
  test.eq({ longdefault: "x".repeat(100) + " " + "y".repeat(100), kind: "first", options: {}, target: { id: 0 } }, YAML.parse(template));
  test.eq(/^# count: 1 {2}# optional, integer$/m, template);
  test.eq(/^# listdefault: \["a+","b+","c+"\] {2}# optional, array of string$/m, template);
  test.eq(/^kind: "first" {2}# required, one of: "first", "second"$/m, template);
  test.eq(/^# choice: null {2}# optional, see input schema$/m, template);
  //Properties are separated by an empty line, but nested objects start right below their key
  test.eq(/^longdefault: .*\n\n# listdefault: /m, template);
  test.eq(/^target: {2}# required, object\n {2}id: 0 /m, template);
  test.assert(!template.startsWith("\n"));

  //Run tools as a user of the server's schema
  const sysop = test.getUser("sysop");
  //greet's text isn't the JSON of its structuredContent, so that is shown too
  test.eq(/^isError: false.*\n\ncontent\[0\]:\nHello, Arnold!\n\nstructuredContent:\ngreeting: Hello, Arnold!\n$/, await runMCPToolForHS("webhare_testsuite:testserver", "greet", "name: Arnold", sysop.wrdId));
  //whoami returns its structuredContent as JSON text, so it's only shown once
  test.eq(/^isError: false.*\n\ncontent\[0\]:\n\{\n.*"login": /s, await runMCPToolForHS("webhare_testsuite:testserver", "whoami", "", sysop.wrdId));
  test.assert(!(await runMCPToolForHS("webhare_testsuite:testserver", "whoami", "", sysop.wrdId)).includes("structuredContent:"));
  test.eq(/^isError: true.*\n\ncontent\[0\]:\nInvalid arguments for tool 'greet'/, await runMCPToolForHS("webhare_testsuite:testserver", "greet", greetInfo.template, sysop.wrdId));
  test.eq(/^isError: true.*failed with an internal error\n\nThe exception has been logged/s, await runMCPToolForHS("webhare_testsuite:testserver", "fail", "", sysop.wrdId));
  test.eq(/^Invalid YAML in the parameters:/, await runMCPToolForHS("webhare_testsuite:testserver", "greet", "name: [", sysop.wrdId));
  test.eq("The parameters must be an object (a YAML mapping)", await runMCPToolForHS("webhare_testsuite:testserver", "greet", "- Arnold", sysop.wrdId));
  test.eq(/^Calling the tool failed.*\nUser #2147483647 is not an entity of WRD schema 'webhare_testsuite:testschema'/, await runMCPToolForHS("webhare_testsuite:testserver", "whoami", "", 2147483647));
}

async function testMCPRegistrationSettings() {
  //The servers of a schema, also those using the primary user management schema
  test.eq(["webhare_testsuite:testserver"], (await getMCPServersForSchema("webhare_testsuite:testschema")).map(server => server.name));
  test.assert((await getMCPServersForSchema(await getPrimaryUserSchemaTag())).some(server => server.name === "platform:webhare"));
  test.eq([], await getMCPServersForSchema("webhare_testsuite:no_such_schema"));

  //MCP registration is available by default for a schema with MCP servers, independent of dynamicRegistration.enabled
  const schema = wrd<WRDSchemaLike["platform:basewrdschema"]>("webhare_testsuite:testschema");
  const { dynamicRegistration } = await getSchemaSettings(schema, ["dynamicRegistration"]);
  test.eqPartial({ mcpRegistration: true, acceptsMCPClients: true, extraRedirectURIs: [] }, await getMCPRegistrationSettings("webhare_testsuite:testschema"));

  await runInWork(() => updateSchemaSettings(schema, { dynamicRegistration: { enabled: dynamicRegistration?.enabled ?? false, mcp: { enabled: false, extraRedirectURIs: ["https://mcp.example.com/callback"] } } }));
  test.eqPartial({ mcpRegistration: false, acceptsMCPClients: false, extraRedirectURIs: ["https://mcp.example.com/callback"] }, await getMCPRegistrationSettings("webhare_testsuite:testschema"));
  await runInWork(() => updateSchemaSettings(schema, { dynamicRegistration }));
  test.eqPartial({ mcpRegistration: true, acceptsMCPClients: true, extraRedirectURIs: [] }, await getMCPRegistrationSettings("webhare_testsuite:testschema"));
}

async function printConnectionInfo() {
  const { mcpUrl } = await getMCPURLs();
  const sysop = test.getUser("sysop");
  console.log(`MCP server:      ${mcpUrl}`);
  console.log(`Sign in as:      ${sysop.login}`);
  console.log(`Password:        ${sysop.password}`);
  console.log(`Add to Claude:   claude mcp add --transport http webhare-testserver ${mcpUrl}`);
}

async function testProtectedResourceMetadata() {
  const { issuer, mcpIssuer, mcpIssuerMetadataUrl, mcpUrl, protectedResourceUrl } = await getMCPURLs();

  //MCP clients are sent to the schema's MCP issuer, not to the schema's own issuer
  const metadataResponse = await fetch(protectedResourceUrl);
  test.assert(metadataResponse.ok, "Cannot find protected resource metadata on " + metadataResponse.url);
  test.eq({
    resource: mcpUrl,
    authorization_servers: [mcpIssuer],
    bearer_methods_supported: ["header"],
    scopes_supported: []
  }, await metadataResponse.json());

  /* The MCP issuer has a path, so RFC 8414 clients look for its metadata with the well-known path inserted. It shares the
     schema's endpoints, except for its registration endpoint. It's plain OAuth2, without OpenID Connect fields */
  const mcpIssuerMetadataResponse = await fetch(mcpIssuerMetadataUrl);
  test.assert(mcpIssuerMetadataResponse.ok, "Cannot find authorization server metadata on " + mcpIssuerMetadataUrl);
  const mcpIssuerMetadata = await mcpIssuerMetadataResponse.json() as Record<string, unknown>;
  const issuerMetadata = await (await fetch(issuer + "/.well-known/oauth-authorization-server")).json() as Record<string, unknown>;
  test.eqPartial({
    issuer: mcpIssuer,
    authorization_endpoint: issuerMetadata.authorization_endpoint,
    token_endpoint: issuerMetadata.token_endpoint,
    registration_endpoint: mcpIssuer + "/register",
    code_challenge_methods_supported: ["S256"]
  }, mcpIssuerMetadata);
  test.eq(false, "jwks_uri" in mcpIssuerMetadata);
  //Unknown schemas have no MCP issuer, and invalid paths are a 404, not a crash
  for (const issuerPath of ["webhare_testsuite/nosuchschema/mcp", "webhare_testsuite/test%3Aschema/mcp"]) {
    const metadataUrl = mcpIssuerMetadataUrl.replace("webhare_testsuite/testschema/mcp", issuerPath);
    test.eq(404, (await fetch(metadataUrl)).status, `Expected a 404 for ${metadataUrl}`);
  }

  /* The schema's own issuer still offers its metadata. It has a path, so RFC 8414 clients look for it with the well-known
     path inserted, OpenID clients with the well-known path appended */
  const issuerUrl = new URL(issuer);
  const insertedMetadataUrl = issuerUrl.origin + "/.well-known/oauth-authorization-server" + issuerUrl.pathname;
  test.assert(issuerUrl.pathname.length > 1, "This test expects an issuer with a path");
  for (const metadataUrl of [insertedMetadataUrl, issuer + "/.well-known/oauth-authorization-server"]) {
    const authServerResponse = await fetch(metadataUrl);
    test.assert(authServerResponse.ok, "Cannot find authorization server metadata on " + metadataUrl);
    test.eqPartial({ issuer }, await authServerResponse.json());
  }

  //The inserted form refuses to serve metadata for a location that isn't an issuer
  test.eq(404, (await fetch(issuerUrl.origin + "/.well-known/oauth-authorization-server/no/such/site")).status);
  //An empty issuer path refers to the root of the host, the backend, which is an issuer itself (this used to crash with 'Invalid URL')
  const rootMetadataResponse = await fetch(issuerUrl.origin + "/.well-known/oauth-authorization-server/");
  test.assert(rootMetadataResponse.ok, "Cannot find authorization server metadata for the root of " + issuerUrl.origin);
  test.eqPartial({ issuer: issuerUrl.origin }, await rootMetadataResponse.json());
  //RFC 8414 puts the metadata of an issuer without a path at the well-known URI itself, without a trailing slash. Clients may not follow a redirect
  const bareRootMetadataResponse = await fetch(issuerUrl.origin + "/.well-known/oauth-authorization-server", { redirect: "manual" });
  test.eq(200, bareRootMetadataResponse.status);
  test.eqPartial({ issuer: issuerUrl.origin }, await bareRootMetadataResponse.json());

  //Browser based MCP clients read all metadata with cross-origin requests
  const browserHeaders = { origin: "https://claude.ai" };
  for (const metadataUrl of [protectedResourceUrl, mcpIssuerMetadataUrl, insertedMetadataUrl, issuerUrl.origin + "/.well-known/oauth-authorization-server", issuer + "/.well-known/openid-configuration"])
    test.eq("*", (await fetch(metadataUrl, { headers: browserHeaders })).headers.get("access-control-allow-origin"), `Missing CORS headers on ${metadataUrl}`);

  //Servers that aren't declared have no metadata
  test.eq(404, (await fetch(protectedResourceUrl.replace("/testserver", "/nosuchserver"))).status);
  test.eq(404, (await fetch(protectedResourceUrl.replace("/webhare_testsuite/", "/nosuchmodule/"))).status);
}

async function testMCPClientRegistration() {
  const { issuer, mcpIssuerMetadataUrl, mcpUrl, protectedResourceUrl } = await getMCPURLs();
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const issuerUrl = new URL(issuer);
  const getMetadata = async () => await (await fetch(mcpIssuerMetadataUrl)).json() as { registration_endpoint?: string };
  const getIssuerMetadata = async () => await (await fetch(issuerUrl.origin + "/.well-known/oauth-authorization-server" + issuerUrl.pathname)).json() as { registration_endpoint?: string };
  const register = async (registrationEndpoint: string, redirectURIs: string[]) => await fetch(registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "test_mcp (MCP registration)", redirect_uris: redirectURIs })
  });

  ////////////////////////////////////////////////////////////////
  // STORY: A schema with MCP servers lets MCP clients register, even though its dynamic registration isn't enabled
  test.eq({ dynamicRegistration: null }, await getSchemaSettings(testSchema, ["dynamicRegistration"]));
  const registrationEndpoint = (await getMetadata()).registration_endpoint;
  test.assert(registrationEndpoint, "The schema has an MCP server, so its MCP issuer should offer a registration_endpoint");

  /* The schema's own issuer doesn't offer one, and its endpoint refuses MCP clients. Only clients that came through an MCP
     server's metadata register as MCP clients: WebHare peers on a development server use a loopback redirect URI too */
  test.eq(undefined, (await getIssuerMetadata()).registration_endpoint);
  test.eq(403, (await register(issuerUrl.origin + "/.wh/openid/webhare_testsuite/testschema/register", [mcpClientCallback])).status);

  //Only redirect URIs listed for MCP clients are accepted, and all redirect URIs must be. Others get a 403, like when registration is disabled
  for (const redirectURIs of [["https://www.example.net/callback"], [mcpClientCallback, "https://www.example.net/callback"], ["http://192.168.1.1:33418/callback"]]) {
    const refused = await register(registrationEndpoint, redirectURIs);
    test.eq(403, refused.status, `Expected ${JSON.stringify(redirectURIs)} to be refused`);
    test.eqPartial({ error: "invalid_redirect_uri", error_description: /isn't allowed for MCP clients/ }, await refused.json());
  }

  const registration = await register(registrationEndpoint, [mcpClientCallback]);
  test.eq(201, registration.status);
  const { client_id } = await registration.json() as { client_id: string };
  const [stored] = await testSchema.query("wrdauthApplication").where("wrdGuid", "=", decompressUUID(client_id)).select(["dynamicRegistration"]).execute();
  test.eq(true, stored.dynamicRegistration?.mcpOnly);

  //Such a client can only ask for tokens for an MCP server: not for the schema's other APIs
  const provider = new IdentityProvider(testSchema);
  const authorizeUrl = updateURL("http://example.net/", {
    client_id,
    response_type: "code",
    redirect_uri: mcpClientCallback,
    code_challenge: createCodeChallenge(createCodeVerifier(), "S256"),
    code_challenge_method: "S256"
  });
  const authorize = async (params: Record<string, string>) => {
    const response = await startAuthorizeFlow(provider, updateURL(authorizeUrl.toString(), params).toString(), "https://www.example.net/login/", null);
    return new URL(response.headers.get("location") ?? throwError("No location header in startAuthorizeFlow response"));
  };
  test.eq("invalid_target", (await authorize({})).searchParams.get("error"));
  test.eq("invalid_scope", (await authorize({ resource: mcpUrl, scope: "testfw" })).searchParams.get("error"));
  //For the MCP server, it gets to log in
  const loginRedirect = await authorize({ resource: mcpUrl });
  test.eq("https://www.example.net/login/", loginRedirect.origin + loginRedirect.pathname);

  ////////////////////////////////////////////////////////////////
  // STORY: Extra redirect URIs, and disabling MCP registration
  await runInWork(() => updateSchemaSettings(testSchema, { dynamicRegistration: { enabled: false, mcp: { extraRedirectURIs: ["https://www.example.net/mcp/*"] } } }));
  test.eq(201, (await register(registrationEndpoint, ["https://www.example.net/mcp/callback"])).status);
  test.eq(403, (await register(registrationEndpoint, ["https://www.example.net/other/callback"])).status);

  //Without any registration, MCP clients can't connect, so the MCP server is unavailable
  await runInWork(() => updateSchemaSettings(testSchema, { dynamicRegistration: { enabled: false, mcp: { enabled: false } } }));
  test.eq(404, (await fetch(mcpIssuerMetadataUrl)).status);
  test.eq(403, (await register(registrationEndpoint, [mcpClientCallback])).status);
  test.eq(404, (await fetch(protectedResourceUrl)).status);
  test.eq(404, (await test.throws(/HTTP status 404/, createMCPClient(mcpUrl).ping()) as MCPHTTPError).status);
  test.eq("invalid_target", (await authorize({ resource: mcpUrl })).searchParams.get("error"));

  await runInWork(() => updateSchemaSettings(testSchema, { dynamicRegistration: null }));
}

async function testDynamicRegistration() {
  const { issuer, mcpIssuerMetadataUrl, mcpUrl, protectedResourceUrl } = await getMCPURLs();
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const issuerUrl = new URL(issuer);
  const insertedMetadataUrl = issuerUrl.origin + "/.well-known/oauth-authorization-server" + issuerUrl.pathname;
  const getMetadata = async () => await (await fetch(insertedMetadataUrl)).json() as { registration_endpoint?: string };

  //Open dynamic registration is up to the admin. Until then, the schema's own metadata offers no registration endpoint (MCP clients register with the MCP issuer, see testMCPClientRegistration)
  test.eq({ dynamicRegistration: null }, await getSchemaSettings(testSchema, ["dynamicRegistration"]));
  test.eq(undefined, (await getMetadata()).registration_endpoint);

  //The MCP server doesn't need it, as MCP clients can register anyway
  test.eq(200, (await fetch(protectedResourceUrl)).status);
  test.eq(401, (await test.throws(/HTTP status 401/, createMCPClient(mcpUrl).ping()) as MCPHTTPError).status);

  await runInWork(() => updateSchemaSettings(testSchema, { dynamicRegistration: { enabled: true } }));
  const registrationEndpoint = (await getMetadata()).registration_endpoint;
  test.assert(registrationEndpoint, "Expected a registration_endpoint in the RFC 8414 metadata once dynamic registration is enabled");

  const registration = await fetch(registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "test_mcp", redirect_uris: [mcpClientCallback] })
  });
  test.eq(201, registration.status);
  const registered = await registration.json() as { client_id: string; client_secret: string; client_name: string; redirect_uris: string[] };
  test.eqPartial({ client_name: "test_mcp", redirect_uris: [mcpClientCallback] }, registered);
  mcpClient = { clientId: registered.client_id, clientSecret: registered.client_secret };

  //With open registration, MCP clients registering with the MCP issuer aren't limited to MCP redirect URIs and servers either
  const mcpRegistrationEndpoint = (await (await fetch(mcpIssuerMetadataUrl)).json() as { registration_endpoint: string }).registration_endpoint;
  const openMCPRegistration = await fetch(mcpRegistrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "test_mcp (open registration)", redirect_uris: ["https://www.example.net/callback"] })
  });
  test.eq(201, openMCPRegistration.status);
  const { client_id: openClientId } = await openMCPRegistration.json() as { client_id: string };
  const [openClient] = await testSchema.query("wrdauthApplication").where("wrdGuid", "=", decompressUUID(openClientId)).select(["dynamicRegistration"]).execute();
  test.eq(undefined, openClient.dynamicRegistration?.mcpOnly);
}

async function testMCPEndpoint() {
  const { mcpUrl, protectedResourceUrl } = await getMCPURLs();
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");

  //Servers that aren't declared don't exist
  test.eq(404, (await test.throws(/HTTP status 404/, createMCPClient(mcpUrl.replace("/testserver", "/nosuchserver")).ping()) as MCPHTTPError).status);

  ////////////////////////////////////////////////////////////////
  // STORY: Unauthenticated requests are pointed to the protected resource metadata
  const unauthenticated = await test.throws(/HTTP status 401/, createMCPClient(mcpUrl).ping()) as MCPHTTPError;
  test.eq(`Bearer resource_metadata="${protectedResourceUrl}"`, unauthenticated.headers.get("www-authenticate"));

  //Browser based MCP clients need CORS to read the challenge on the 401 (so it must be exposed) and to send the Authorization header
  test.eq("*", unauthenticated.headers.get("access-control-allow-origin"));
  test.eq(/\bwww-authenticate\b/i, unauthenticated.headers.get("access-control-expose-headers"));
  const preflight = await fetch(mcpUrl, {
    method: "OPTIONS",
    headers: {
      "origin": "https://claude.ai",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,content-type,mcp-protocol-version"
    }
  });
  test.assert(preflight.ok, "Preflight request should succeed");
  test.eq("*", preflight.headers.get("access-control-allow-origin"));
  test.eq(/\bPOST\b/, preflight.headers.get("access-control-allow-methods"));
  for (const header of ["authorization", "content-type", "mcp-protocol-version"])
    test.eq(new RegExp(`\\b${header}\\b`, "i"), preflight.headers.get("access-control-allow-headers"));

  const badToken = await test.throws(/HTTP status 401/, createMCPClient(mcpUrl, { bearerToken: "not-a-token" }).ping()) as MCPHTTPError;
  test.eq(/^Bearer resource_metadata=".*", error="invalid_token"/, badToken.headers.get("www-authenticate"));

  ////////////////////////////////////////////////////////////////
  // STORY: Only tokens issued for the MCP server are accepted (RFC 8707), not tokens for other APIs of the schema
  const schemaToken = await createFirstPartyToken(testSchema, "api", test.getUser("sysop").wrdId);
  const schemaTokenError = await test.throws(/HTTP status 401/, createMCPClient(mcpUrl, { bearerToken: schemaToken.accessToken }).ping()) as MCPHTTPError;
  test.eq(/error="invalid_token", error_description="Token is not valid for resource/, schemaTokenError.headers.get("www-authenticate"));

  const otherResourceToken = await createFirstPartyToken(testSchema, "api", test.getUser("sysop").wrdId, { resource: mcpUrl + "x" });
  await test.throws(/HTTP status 401/, createMCPClient(mcpUrl, { bearerToken: otherResourceToken.accessToken }).ping());

  ////////////////////////////////////////////////////////////////
  // STORY: Talk to the MCP server with a valid token
  const { accessToken } = await createFirstPartyToken(testSchema, "api", test.getUser("sysop").wrdId, { resource: mcpUrl });

  //A token restricted to the MCP server can't be used for the schema's other APIs
  const provider = new IdentityProvider(testSchema);
  test.eq({ error: `Token is restricted to resource '${mcpUrl}'` }, await provider.verifyAccessToken("api", accessToken));
  test.eqPartial({ entity: test.getUser("sysop").wrdId }, await provider.verifyAccessToken("api", accessToken, { resource: mcpUrl }));

  const client = createMCPClient(mcpUrl, { bearerToken: accessToken, clientInfo: { name: "test_mcp", version: "1.0" } });

  const initializeResult = await client.initialize(); //also sends notifications/initialized, which must be accepted
  test.eqPartial({
    protocolVersion: "2025-06-18",
    serverInfo: { name: "webhare_testsuite:testserver", title: "WebHare testsuite" }
  }, initializeResult);

  /* The instructions added to the server are returned, ordered by key and separated by a blank line. Other installed modules
     may add instructions to testserver too, so only verify that ours are in there */
  test.assert(initializeResult.instructions?.includes(
    "This is the MCP server of the WebHare testsuite. Nothing here is real data.\n\n" +
    "Call whoami first to find out who you're signed in as.\nThe fail tool always fails, don't retry it."),
    `Expected our instructions in ${JSON.stringify(initializeResult.instructions)}`);
  test.assert(!initializeResult.instructions?.includes("a server that doesn't exist"));
  await client.ping();
  test.eq(-32601, (await test.throws(/Method not found/, client.request("no/such/method")) as MCPProtocolError).code);

  ////////////////////////////////////////////////////////////////
  // STORY: The tools added to the server are listed and can be called
  /* Other installed modules may add tools to testserver too (addToServers works across modules), so only verify ours are
     listed as declared, in declaration order */
  const ourToolNames = ["whoami", "greet", "fail"];
  test.eq([
    {
      name: "whoami",
      title: "Who am I",
      description: "Returns the user you're signed in as, and the WRD schema that authenticated you",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true }
    }, {
      name: "greet",
      title: "Greet",
      description: "Returns a greeting for the given name. Used to test tool arguments",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Name of the person to greet", minLength: 1, maxLength: 100, pattern: "\\S" }
        },
        required: ["name"],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true }
    }, {
      name: "fail",
      description: "Always fails with an internal error. Used to test error handling",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }
    }
  ], (await client.listTools()).filter(tool => ourToolNames.includes(tool.name)));

  //The server offers the same tools in-process
  const localServer = await openMCPServer("webhare_testsuite:testserver", { user: test.getUser("sysop").wrdId });
  test.eq(await client.listTools(), await localServer.listTools());
  test.eq(initializeResult.instructions, localServer.instructions);

  //whoami reads the user from the schema of the site's wrdauth configuration, using the schema's account settings
  const sysop = test.getUser("sysop");
  const whoamiResult = await client.callTool<MCPToolOutput<typeof whoami>>("whoami", {});
  test.eqPartial({
    structuredContent: {
      wrdSchema: "webhare_testsuite:testschema",
      accountType: "wrdPerson",
      entityId: sysop.wrdId,
      login: sysop.login,
      email: sysop.login
    }
  }, whoamiResult);
  test.eq(undefined, whoamiResult.isError);
  test.eq("text", whoamiResult.content[0].type);
  test.eqPartial({ entityId: sysop.wrdId }, JSON.parse(whoamiResult.content[0].text));

  //The server validates arguments against the tool's inputSchema. Invalid arguments give a tool error the client's model can act on
  const callGreet = (args?: Record<string, unknown>) => client.callTool<{ greeting: string }>("greet", args);
  test.eq({ content: [{ type: "text", text: "Hello, Arnold!" }], structuredContent: { greeting: "Hello, Arnold!" } }, await callGreet({ name: " Arnold " }));

  const invalidCalls: Array<[Record<string, unknown> | undefined, RegExp]> = [
    [{}, /must have required property 'name'/],
    [undefined, /must have required property 'name'/], //arguments may be omitted, but that's an empty object to validate
    [{ name: "" }, /must NOT have fewer than 1 characters/],
    [{ name: "   " }, /must match pattern/],
    [{ name: 42 }, /must be string.*\(at "\/name"\)/],
    [{ name: "x".repeat(101) }, /must NOT have more than 100 characters/],
    [{ name: "Arnold", extra: true }, /must NOT have additional properties.*additionalProperty="extra"/]
  ];
  for (const [args, expectError] of invalidCalls) {
    const result = await callGreet(args);
    test.eq(true, result.isError, `Arguments ${JSON.stringify(args)} should be rejected`);
    test.eq(/^Invalid arguments for tool 'greet': /, result.content[0].text);
    test.eq(expectError, result.content[0].text);
  }

  //All errors are reported at once
  test.eq(/must have required property 'name'.*; .*additionalProperty="extra"/, (await callGreet({ extra: true })).content[0].text);

  //An exception in a tool is a tool error, but doesn't reveal the exception's message
  const failResult = await client.callTool("fail", {});
  test.eq({ content: [{ type: "text", text: "Tool 'fail' failed with an internal error" }], isError: true }, failResult);
  test.assert(!JSON.stringify(failResult).includes("secret"));

  //Unknown tools and invalid arguments are protocol errors
  test.eq(-32602, (await test.throws(/error -32602/, client.callTool("nosuchtool")) as MCPProtocolError).code);
  test.eq(-32602, (await test.throws(/error -32602/, client.request("tools/call", { name: "whoami", arguments: ["x"] })) as MCPProtocolError).code);
  //Omitted arguments are an empty object, but an explicit null isn't
  test.eq(-32602, (await test.throws(/error -32602/, client.request("tools/call", { name: "whoami", arguments: null })) as MCPProtocolError).code);

  //Request ids must be strings or integers. Our client always sends valid ids, so post these ourselves
  for (const id of [{}, false, null, 1.5]) {
    const response = await fetch(mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "accept": "application/json, text/event-stream", "authorization": "Bearer " + accessToken },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "whoami" } })
    });
    test.eq(400, response.status, `Expected id ${JSON.stringify(id)} to be rejected`);
    test.eqPartial({ jsonrpc: "2.0", id: null, error: { code: -32600 } }, await response.json());
  }

  //We don't offer a server-to-client SSE stream, so GET isn't allowed
  test.eq(405, (await fetch(mcpUrl, { headers: { authorization: "Bearer " + accessToken } })).status);
}

async function testToolsFromOtherModules() {
  /* Install a module that adds tools to webhare_testsuite:testserver, and declares a server of its own for the same schema.
     Its tools reuse the testsuite's implementations */
  const otherModule = `${test.tempModuleNamePrefix}mcptools`;
  /* A module that sorts before otherModule and offers a broken other-skill (its frontmatter name doesn't match the key).
     It must not hide otherModule's valid other-skill */
  const brokenSkillModule = `${test.tempModuleNamePrefix}mcpskills`;
  await installTestModule(brokenSkillModule, {
    "moduledefinition.xml": `<?xml version="1.0"?>
<module xmlns="http://www.webhare.net/xmlns/system/moduledefinition">
  <meta>
    <version>0.0.1</version>
  </meta>
</module>`,
    "moduledefinition.yml": `
mcpSkills:
  other-skill:
    addToServers: [webhare_testsuite:testserver]
    path: skills/other-skill/
`,
    "skills/other-skill/SKILL.md": "---\nname: not-other-skill\ndescription: A broken skill\n---\n"
  });
  await installTestModule(otherModule, {
    "moduledefinition.xml": `<?xml version="1.0"?>
<module xmlns="http://www.webhare.net/xmlns/system/moduledefinition">
  <meta>
    <version>0.0.1</version>
  </meta>
</module>`,
    "moduledefinition.yml": `
mcpServers:
  otherserver:
    wrdSchema: webhare_testsuite:testschema
mcpTools:
  hello:
    addToServers: [otherserver, webhare_testsuite:testserver]
    inputSchema:
      type: object
      properties:
        name: { type: string, minLength: 1 }
      required: [name]
      additionalProperties: false
    onCall: mod::webhare_testsuite/js/mcp-tools.ts#greet
  crash:
    addToServers: [webhare_testsuite:testserver]
    onCall: mod::webhare_testsuite/js/mcp-tools.ts#failTool
mcpSkills:
  test-skill: # testserver already offers a test-skill from webhare_testsuite, which sorts first
    addToServers: [webhare_testsuite:testserver]
    path: skills/test-skill/
  other-skill:
    addToServers: [webhare_testsuite:testserver]
    path: skills/other-skill/
`,
    "skills/test-skill/SKILL.md": "---\nname: test-skill\ndescription: Duplicate of the testsuite's test-skill\n---\n",
    "skills/other-skill/SKILL.md": "---\nname: other-skill\ndescription: A skill another module adds to testserver\n---\n\nOther skill\n"
  });

  const { mcpUrl } = await getMCPURLs();
  const otherServerUrl = new URL(mcpUrl).origin + `/.wh/mcp/${otherModule}/otherserver`;
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const sysopId = test.getUser("sysop").wrdId;

  ////////////////////////////////////////////////////////////////
  // STORY: Tools added to another module's server are offered and called with their module's name as prefix
  const { accessToken } = await createFirstPartyToken(testSchema, "api", sysopId, { resource: mcpUrl });
  const client = createMCPClient(mcpUrl, { bearerToken: accessToken });
  await client.initialize();

  const helloName = `${otherModule}-hello`, crashName = `${otherModule}-crash`;
  await test.wait(async () => (await client.listTools()).some(tool => tool.name === helloName), `Expected ${helloName} on testserver after installing ${otherModule}`);
  const toolNames = (await client.listTools()).map(tool => tool.name);
  test.assert(toolNames.includes(crashName), `Expected ${crashName} in ${JSON.stringify(toolNames)}`);
  test.assert(!toolNames.includes("hello") && !toolNames.includes("crash"), `Tools of ${otherModule} must not be offered under their bare name`);

  test.eq({ content: [{ type: "text", text: "Hello, Arnold!" }], structuredContent: { greeting: "Hello, Arnold!" } }, await client.callTool(helloName, { name: "Arnold" }));
  test.eq(-32602, (await test.throws(/error -32602/, client.callTool("hello", { name: "Arnold" })) as MCPProtocolError).code);

  //Errors name the tool as the client knows it
  const invalidHello = await client.callTool(helloName, {});
  test.eq(true, invalidHello.isError);
  test.eq(new RegExp(`^Invalid arguments for tool '${helloName}': .*must have required property 'name'`), invalidHello.content[0].text);
  test.eq({ content: [{ type: "text", text: `Tool '${crashName}' failed with an internal error` }], isError: true }, await client.callTool(crashName, {}));

  ////////////////////////////////////////////////////////////////
  // STORY: Other modules can add skills to the server. Of valid skills with the same name, the module sorting first wins
  const skills = await client.listSkills();
  test.eq([testSkillURI + "SKILL.md"], skills.filter(skill => skill.frontmatter.name === "test-skill").map(skill => skill.uri));
  test.eq({
    uri: `skill://${otherModule}/other-skill/SKILL.md`,
    frontmatter: { name: "other-skill", description: "A skill another module adds to testserver" },
    resources: [{ uri: `skill://${otherModule}/other-skill/SKILL.md`, digest: /^sha256:[0-9a-f]{64}$/, size: 94 }]
  }, skills.find(skill => skill.frontmatter.name === "other-skill"));
  test.eq({ content: [{ type: "text", text: "---\nname: other-skill\ndescription: A skill another module adds to testserver\n---\n\nOther skill\n" }] }, await client.callTool("platform-get_skill", { name: "other-skill" }));
  test.eq(-32002, (await test.throws(/error -32002/, client.readResource(`skill://${otherModule}/test-skill/SKILL.md`)) as MCPProtocolError).code);
  test.eq(-32002, (await test.throws(/error -32002/, client.readResource(`skill://${brokenSkillModule}/other-skill/SKILL.md`)) as MCPProtocolError).code);

  ////////////////////////////////////////////////////////////////
  // STORY: The module's own server offers its tools without prefix. Servers of the same schema don't accept each other's tokens
  await test.throws(/HTTP status 401/, createMCPClient(otherServerUrl, { bearerToken: accessToken }).ping());
  const otherToken = await createFirstPartyToken(testSchema, "api", sysopId, { resource: otherServerUrl });
  await test.throws(/HTTP status 401/, createMCPClient(mcpUrl, { bearerToken: otherToken.accessToken }).ping());

  const otherClient = createMCPClient(otherServerUrl, { bearerToken: otherToken.accessToken });
  //A server without skills only declares tools, and has no instructions
  const otherInit = await otherClient.initialize();
  test.eqPartial({ serverInfo: { name: `${otherModule}:otherserver` }, capabilities: { tools: {} } }, otherInit);
  test.eq({ tools: {} }, otherInit.capabilities);
  test.eq(undefined, otherInit.instructions);
  test.eq([], await otherClient.listSkills());
  test.eq(["hello"], (await otherClient.listTools()).map(tool => tool.name));
  test.eqPartial({ structuredContent: { greeting: "Hello, Arnold!" } }, await otherClient.callTool("hello", { name: "Arnold" }));

  await test.deleteTestModule(otherModule);
  await test.deleteTestModule(brokenSkillModule);
}

function testInstructions() {
  //Contributions are ordered by module name and then by key, whatever the order of declaration. Unqualified servers refer to the declaring module
  const contributions = collectMCPInstructions([
    { module: "mod_b", mcpInstructions: { intro: { addToServers: ["mod_a:customers", "customers"], instructions: "B intro\n" } } },
    { module: "mod_a1", mcpInstructions: { intro: { addToServers: ["mod_a:customers"], instructions: "A1 intro" } } },
    {
      module: "mod_a",
      mcpInstructions: {
        tools: { addToServers: ["customers"], instructions: "  A tools\n  second line\n" },
        intro: { addToServers: ["customers", "other"], instructions: "A intro" },
        blank: { addToServers: ["customers"], instructions: " \n" } //invalid, reported by validation
      }
    },
    { module: "mod_c" }
  ]);

  test.eq([
    { name: "mod_a:intro", addToServers: ["mod_a:customers", "mod_a:other"], instructions: "A intro" },
    { name: "mod_a:tools", addToServers: ["mod_a:customers"], instructions: "A tools\n  second line" },
    { name: "mod_a1:intro", addToServers: ["mod_a:customers"], instructions: "A1 intro" },
    { name: "mod_b:intro", addToServers: ["mod_a:customers", "mod_b:customers"], instructions: "B intro" }
  ], contributions);

  //A server returns its contributions, separated by a blank line
  test.eq("A intro\n\nA tools\n  second line\n\nA1 intro\n\nB intro", getMCPServerInstructions(contributions, "mod_a:customers"));
  test.eq("A intro", getMCPServerInstructions(contributions, "mod_a:other"));
  test.eq("B intro", getMCPServerInstructions(contributions, "mod_b:customers"));
  //A server without contributions gets no instructions at all
  test.eq(undefined, getMCPServerInstructions(contributions, "mod_c:customers"));
  test.eq(undefined, getMCPServerInstructions([], "mod_a:customers"));

  //File paths are percent-encoded in skill:// URIs
  test.eq("skill://mod_a/a-skill/references/api%20notes.md", getSkillFileURI({ name: "mod_a:a-skill", module: "mod_a", skillName: "a-skill", addToServers: [], path: "mod::mod_a/skills/a/" }, "references/api notes.md"));

  //Frontmatter is found after a UTF-8 BOM too
  test.eq({ frontmatter: { name: "a-skill", description: "A skill" }, body: "# A skill\n" }, parseSkillFrontmatter("\uFEFF---\nname: a-skill\ndescription: A skill\n---\n# A skill\n"));
}

const testSkillURI = "skill://webhare_testsuite/test-skill/";
const testSkillDescription = "A skill offered by the MCP server of the WebHare testsuite. Used to test mcpSkills";

/** Get the size and digest of a file of the testsuite's test skill, as skills/list reports them */
function getTestSkillFile(file: string) {
  const data = readFileSync(backendConfig.module.webhare_testsuite.root + "data/mcp-skills/test-skill/" + file);
  return { uri: testSkillURI + file, digest: "sha256:" + createHash("sha256").update(data).digest("hex"), size: data.length };
}

/** Verify the skills of webhare_testsuite:testserver, over HTTP or in-process (both offer the same methods) */
async function verifyTestServerSkills(server: MCPClient | MCPServerConnection) {
  ////////////////////////////////////////////////////////////////
  // STORY: Skills are offered through the Skills extension. Files starting with a '.' aren't part of a skill
  const testSkill = {
    uri: testSkillURI + "SKILL.md",
    frontmatter: { name: "test-skill", description: testSkillDescription, metadata: { version: "1.0" } },
    resources: ["SKILL.md", "references/binary.bin", "references/details.md"].map(getTestSkillFile)
  };
  //Other installed modules may add skills to testserver too, so only verify ours
  test.eq(testSkill, (await server.listSkills()).find(skill => skill.frontmatter.name === "test-skill"));
  test.eq(testSkill, await server.getSkill(testSkillURI + "SKILL.md"));
  for (const uri of [testSkillURI + "references/details.md", testSkillURI, "skill://webhare_testsuite/no-such-skill/SKILL.md", "skill://other_module/test-skill/SKILL.md"])
    test.eq(-32602, (await test.throws(/error -32602.*Unknown skill/, server.getSkill(uri)) as MCPProtocolError).code, `skills/get should refuse ${uri}`);

  ////////////////////////////////////////////////////////////////
  // STORY: The files of the skill are resources
  test.eq([
    { uri: testSkillURI + "SKILL.md", name: "test-skill/SKILL.md", description: testSkillDescription, mimeType: "text/markdown" },
    { uri: testSkillURI + "references/binary.bin", name: "test-skill/references/binary.bin", mimeType: "application/octet-stream" },
    { uri: testSkillURI + "references/details.md", name: "test-skill/references/details.md", mimeType: "text/markdown" }
  ], (await server.listResources()).filter(resource => resource.uri.startsWith(testSkillURI)));

  const [skillMD] = await server.readResource(testSkillURI + "SKILL.md");
  test.eqPartial({ uri: testSkillURI + "SKILL.md", mimeType: "text/markdown", text: /^---\nname: test-skill\n/ }, skillMD);
  test.eq([{ uri: testSkillURI + "references/details.md", mimeType: "text/markdown", text: "Details of the test skill.\n" }], await server.readResource(testSkillURI + "references/details.md"));
  //File paths in URIs are percent-encoded. The canonical URI is returned
  test.eq([{ uri: testSkillURI + "references/details.md", mimeType: "text/markdown", text: "Details of the test skill.\n" }], await server.readResource(testSkillURI + "references/details%2Emd"));
  test.eq(-32002, (await test.throws(/error -32002/, server.readResource(testSkillURI + "references/%E0.md")) as MCPProtocolError).code);
  //Files that aren't valid UTF-8 are returned as a base64 encoded blob
  test.eq([{ uri: testSkillURI + "references/binary.bin", mimeType: "application/octet-stream", blob: "AAEC/w==" }], await server.readResource(testSkillURI + "references/binary.bin"));

  //Only the files listed for a skill can be read
  for (const uri of [
    testSkillURI + ".hidden.md",
    testSkillURI + "references",
    testSkillURI + "../../moduledefinition.yml",
    testSkillURI + "references/../../../moduledefinition.yml",
    "skill://webhare_testsuite/test-skill",
    "skill://webhare_testsuite/no-such-skill/SKILL.md",
    "file:///etc/passwd"
  ])
    test.eq(-32002, (await test.throws(/error -32002.*Resource not found/, server.readResource(uri)) as MCPProtocolError).code, `resources/read should refuse ${uri}`);

  ////////////////////////////////////////////////////////////////
  // STORY: Skills are prompts too
  test.eq({ name: "test-skill", description: testSkillDescription }, (await server.listPrompts()).find(prompt => prompt.name === "test-skill"));
  const prompt = await server.getPrompt("test-skill");
  test.eq(testSkillDescription, prompt.description);
  test.eq(1, prompt.messages.length);
  test.eqPartial({ role: "user", content: { type: "text", text: /^---\nname: test-skill\n[\s\S]*# Test skill[\s\S]*Supporting files of this skill, load them with the platform-get_skill tool \(name: 'test-skill', file: <file>\)[^\n]*\n- references\/binary.bin\n- references\/details.md\n$/ } }, prompt.messages[0]);
  test.eq(-32602, (await test.throws(/error -32602.*Unknown prompt/, server.getPrompt("no-such-skill")) as MCPProtocolError).code);

  ////////////////////////////////////////////////////////////////
  // STORY: The server offers a get_skill tool for clients that don't support the Skills extension. The platform module
  // offers it, so it gets the platform- prefix on other modules' servers
  const getSkillTool = (await server.listTools()).find(tool => tool.name === "platform-get_skill");
  test.eqPartial({
    title: "Get skill",
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: { properties: { name: { enum: (enumValues: string[]) => enumValues.includes("test-skill") } }, required: ["name"] }
  }, getSkillTool);
  test.eq(new RegExp(`\n- test-skill: ${testSkillDescription}(\n|$)`), getSkillTool?.description);

  test.eq({ content: [{ type: "text", text: prompt.messages[0].content.text }] }, await server.callTool("platform-get_skill", { name: "test-skill" }));
  test.eq({ content: [{ type: "text", text: prompt.messages[0].content.text }] }, await server.callTool("platform-get_skill", { name: "test-skill", file: "SKILL.md" }));
  test.eq({ content: [{ type: "text", text: "Details of the test skill.\n" }] }, await server.callTool("platform-get_skill", { name: "test-skill", file: "references/details.md" }));
  test.eqPartial({ isError: true, content: [{ text: /^File 'references\/binary.bin' of skill 'test-skill' is not a text file/ }] }, await server.callTool("platform-get_skill", { name: "test-skill", file: "references/binary.bin" }));
  test.eq({ isError: true, content: [{ type: "text", text: "Skill 'test-skill' has no file '../../moduledefinition.yml'" }] }, await server.callTool("platform-get_skill", { name: "test-skill", file: "../../moduledefinition.yml" }));
  test.eqPartial({ isError: true, content: [{ text: /^Invalid arguments for tool 'platform-get_skill'/ }] }, await server.callTool("platform-get_skill", { name: "no-such-skill" }));
}

async function testSkills() {
  //Skills are collected ordered by module name and then by key, with their path resolved and ending with a slash
  test.eq([
    { name: "mod_a:a-skill", module: "mod_a", skillName: "a-skill", addToServers: ["mod_a:customers", "mod_b:other"], path: "mod::mod_a/skills/a/" },
    { name: "mod_a:b-skill", module: "mod_a", skillName: "b-skill", addToServers: ["mod_a:customers"], path: "mod::mod_a/data/b/" },
    { name: "mod_b:a-skill", module: "mod_b", skillName: "a-skill", addToServers: ["mod_a:customers"], path: "mod::mod_b/a/" }
  ], collectMCPSkills([
    { module: "mod_b", baseResourcePath: "mod::mod_b/moduledefinition.yml", mcpSkills: { "a-skill": { addToServers: ["mod_a:customers"], path: "a" } } },
    {
      module: "mod_a",
      baseResourcePath: "mod::mod_a/moduledefinition.yml",
      mcpSkills: {
        "b-skill": { addToServers: ["customers"], path: "data/b/" },
        "a-skill": { addToServers: ["customers", "mod_b:other"], path: "skills/a/" },
        "no-path": { addToServers: ["customers"] } as unknown as { addToServers: string[]; path: string }, //invalid, reported by validation
        "outside": { addToServers: ["customers"], path: "../mod_b/a/" }, //leaves the module, reported by validation
        "absolute": { addToServers: ["customers"], path: "mod::mod_b/a/" }, //absolute paths are refused too, reported by validation
        "storage": { addToServers: ["customers"], path: "storage::mod_a/skills/" }
      }
    }
  ]));

  const { mcpUrl } = await getMCPURLs();
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const { accessToken } = await createFirstPartyToken(testSchema, "api", test.getUser("sysop").wrdId, { resource: mcpUrl });
  const client = createMCPClient(mcpUrl, { bearerToken: accessToken });

  //A server offering skills declares resources, prompts and the Skills extension, and its instructions point to get_skill
  const initializeResult = await client.initialize();
  test.eq({ tools: {}, resources: {}, prompts: {}, extensions: { "io.modelcontextprotocol/skills": {} } }, initializeResult.capabilities);
  test.eq(/\n\nThis server offers skills: .*load the skill with that tool/, initializeResult.instructions);
  test.assert(initializeResult.instructions?.includes("listed in the description of the platform-get_skill tool"));
  test.eq({ resourceTemplates: [] }, await client.request("resources/templates/list"));

  await verifyTestServerSkills(client);
  await verifyTestServerSkills(await openMCPServer("webhare_testsuite:testserver", { user: test.getUser("sysop").wrdId }));
}

/** Run an authorization code flow like an MCP client does: requesting a token for the MCP server with the resource
    parameter (RFC 8707). Runs the authorize and token endpoints directly, without a browser login */
async function testAuthorizeWithResource() {
  const { mcpUrl } = await getMCPURLs();
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const provider = new IdentityProvider(testSchema);
  const loginUrl = "https://www.example.net/login/";
  const { clientId, clientSecret } = mcpClient ?? throwError("testDynamicRegistration didn't register a client");
  const codeVerifier = createCodeVerifier();

  const startFlow = async (resources: string[], extraParams: Record<string, string> = {}) => {
    const authorizeUrl = updateURL("http://example.net/", {
      client_id: clientId,
      response_type: "code",
      redirect_uri: mcpClientCallback,
      state: "teststate",
      code_challenge: createCodeChallenge(codeVerifier, "S256"),
      code_challenge_method: "S256",
      ...extraParams
    });
    authorizeUrl.searchParams.set("scope", extraParams.scope ?? ""); //clients that omit the scope may still send an empty one, which must request no scopes
    for (const resource of resources)
      authorizeUrl.searchParams.append("resource", resource);

    const response = await startAuthorizeFlow(provider, authorizeUrl.toString(), loginUrl, extraParams.prompt === "none" ? { user: test.getUser("sysop").wrdId, claims: {} as JWTPayload } : null);
    test.eq(HTTPSuccessCode.SeeOther, response.status);
    return new URL(response.headers.get("location") ?? throwError("No location header in startAuthorizeFlow response"));
  };

  //Unknown resources, and more than one resource, are refused with invalid_target before the user logs in
  for (const resources of [[mcpUrl + "x"], ["https://www.example.net/"], [mcpUrl + "#fragment"], [mcpUrl, mcpUrl]]) {
    const refused = await startFlow(resources);
    test.eq(mcpClientCallback, refused.origin + refused.pathname, `Expected an error for resources ${JSON.stringify(resources)}`);
    test.eq("invalid_target", refused.searchParams.get("error"));
  }

  /** Log in as sysop and return to the authorization flow, either just returning (GET) or answering the permission request (POST)
      @returns The response of returnAuthorizeFlow */
  const testSite = await test.getTestSiteJS();
  const returnAfterLogin = async (loginRedirect: URL, approve?: "yes" | "no", postedFrom?: Record<string, string>) => {
    test.eq(loginUrl, loginRedirect.origin + loginRedirect.pathname);
    const loginControl = decryptForThisServer("wrd:authplugin.logincontroltoken", loginRedirect.searchParams.get("wrdauth_logincontrol")!);
    const returnUrl = new URL(loginControl.returnto, loginUrl).toString();
    //Like a browser, the permission page's form posts with its own origin unless postedFrom overrides the Origin/Referer headers
    const request = approve
      ? new IncomingWebRequest(returnUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...(postedFrom ?? { origin: new URL(returnUrl).origin }) },
        body: new TextEncoder().encode(`approve=${approve}`).buffer as ArrayBuffer
      })
      : new IncomingWebRequest(returnUrl);
    return await returnAuthorizeFlow(provider, request, test.getUser("sysop").wrdId, testSite.id);
  };

  //Requesting the MCP server sends the user to the login page. Scheme and host are case-insensitive
  const loginRedirect = await startFlow([mcpUrl.replace(/^https?:\/\/[^/]+/, origin => origin.toUpperCase())]);

  /* After logging in, the user must approve the request: otherwise any client could get a token for a user who's already logged
     in, just by sending them to the authorize URL. The page explains that an AI assistant wants to connect to this website's MCP
     server (named by its title, as a host can offer several), shows where the user returns to (the redirect URI is verified, the
     client's name isn't), and warns that a dynamically registered client can't be verified */
  const permissionPage = await returnAfterLogin(loginRedirect);
  test.eq(HTTPSuccessCode.Ok, permissionPage.status);
  const permissionHTML = await permissionPage.text();
  test.eq(/Permission Request/, permissionHTML);
  test.eq(new RegExp(`An AI assistant or other application at <strong>127\\.0\\.0\\.1:33418</strong> wants to connect to <strong>WebHare testsuite</strong> at <strong>${new URL(mcpUrl).host.replaceAll(".", "\\.")}</strong> as you`), permissionHTML);
  test.eq(/its identity can't be verified/, permissionHTML);
  test.eq(/name="?approve"? value="?yes"?/, permissionHTML); //the HTML is minified, so attributes may be unquoted

  //Denying returns to the client with an error
  const denied = await returnAfterLogin(await startFlow([mcpUrl]), "no");
  test.eq(HTTPSuccessCode.SeeOther, denied.status);
  test.eq("interaction_required", new URL(denied.headers.get("location")!).searchParams.get("error"));

  //prompt=none can't ask for approval, so it fails even for a logged in user
  const noPrompt = await returnAfterLogin(await startFlow([mcpUrl], { prompt: "none" }));
  test.eq("interaction_required", new URL(noPrompt.headers.get("location")!).searchParams.get("error"));

  /* An approval posted from another origin is refused, and doesn't affect the flow: otherwise another site could make a logged
     in user's browser approve a flow the attacker started */
  const forgedHeaders: Array<Record<string, string>> = [{ origin: "https://attacker.example.net" }, { referer: "https://attacker.example.net/page.html" }, { origin: "null" }, { referer: "not a url" }];
  for (const postedFrom of forgedHeaders) {
    const forged = await returnAfterLogin(loginRedirect, "yes", postedFrom);
    test.eq(403, forged.status, `Expected an approval posted with ${JSON.stringify(postedFrom)} to be refused`);
  }

  //Approving returns to the client with a code
  const endFlow = await returnAfterLogin(loginRedirect, "yes");
  test.eq(HTTPSuccessCode.SeeOther, endFlow.status);
  const code = new URL(endFlow.headers.get("location")!).searchParams.get("code") ?? throwError("No code returned");

  //The token request may repeat the resource, but can't ask for another one
  const tokenRequest = { code, client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code", redirect_uri: mcpClientCallback, code_verifier: codeVerifier };
  //Post this one to the token endpoint, to check that the error reaches the client as RFC 8707's invalid_target
  const issuerUrl = new URL((await getMCPURLs()).issuer);
  const { token_endpoint } = await (await fetch(issuerUrl.origin + "/.well-known/oauth-authorization-server" + issuerUrl.pathname)).json() as { token_endpoint: string };
  const wrongResource = await fetch(token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...tokenRequest, resource: mcpUrl + "x" })
  });
  test.eq(400, wrongResource.status);
  test.eq({ error: "invalid_target", error_description: /must ask for the resource of the authorization request/ }, await wrongResource.json());

  const tokens = await retrieveTokens(provider, new URLSearchParams({ ...tokenRequest, resource: mcpUrl }), new Headers);
  test.assert(tokens.error === null, "Token request failed: " + tokens.error);

  //The token works on the MCP server, but not for the schema's other APIs
  test.eqPartial({ serverInfo: { name: "webhare_testsuite:testserver" } }, await createMCPClient(mcpUrl, { bearerToken: tokens.body.access_token }).initialize());
  test.eq({ error: `Token is restricted to resource '${mcpUrl}'` }, await provider.verifyAccessToken("api", tokens.body.access_token));

  ////////////////////////////////////////////////////////////////
  // STORY: Approving a scope for the MCP server doesn't approve it for the schema's other APIs
  const mcpScopeFlow = await returnAfterLogin(await startFlow([mcpUrl], { scope: "testfw" }), "yes");
  const mcpScopeCode = new URL(mcpScopeFlow.headers.get("location")!).searchParams.get("code") ?? throwError("No code returned");
  const mcpScopeTokens = await retrieveTokens(provider, new URLSearchParams({ ...tokenRequest, code: mcpScopeCode }), new Headers);
  test.assert(mcpScopeTokens.error === null, "Token request failed: " + mcpScopeTokens.error);
  test.eqPartial({ scopes: ["testfw"] }, await provider.verifyAccessToken("api", mcpScopeTokens.body.access_token, { resource: mcpUrl }));

  //Asking for the same scope without a resource still needs approval, so prompt=none fails and otherwise the user is asked
  const noResourceNoPrompt = await returnAfterLogin(await startFlow([], { scope: "testfw", prompt: "none" }));
  test.eq("interaction_required", new URL(noResourceNoPrompt.headers.get("location")!).searchParams.get("error"));
  test.eq(HTTPSuccessCode.Ok, (await returnAfterLogin(await startFlow([], { scope: "testfw" }))).status);
}

function testToolNames() {
  //tools keep their name on their own module's servers, and get their module's name as prefix on other modules' servers
  test.eq("whoami", getMCPToolName("webhare_testsuite", "whoami", "webhare_testsuite:testserver"));
  test.eq("webhare_testsuite-whoami", getMCPToolName("webhare_testsuite", "whoami", "platform:webhare"));
  //a module whose name is a prefix of the server's module is still another module
  test.eq("webhare-whoami", getMCPToolName("webhare", "whoami", "webhare_testsuite:testserver"));
}

async function testMCPRedirectURIs() {
  //Native clients listen on a loopback address, with any port and path (RFC 8252 section 7.3)
  test.eq({ name: "Local application" }, await matchMCPRedirectURI("http://127.0.0.1:7799/mcp-oauth/callback"));
  test.eq({ name: "Local application" }, await matchMCPRedirectURI("http://localhost:64544/callback"));
  test.eq({ name: "Local application" }, await matchMCPRedirectURI("http://[::1]:5000/callback?state=1"));
  test.eq({ name: "Local application" }, await matchMCPRedirectURI("http://127.0.0.1/callback"));
  test.eq(null, await matchMCPRedirectURI("https://127.0.0.1:7799/callback"), "loopback clients don't use https");
  test.eq(null, await matchMCPRedirectURI("http://127.0.0.1.example.com:7799/callback"));
  test.eq(null, await matchMCPRedirectURI("http://localhost.example.com/callback"));
  test.eq(null, await matchMCPRedirectURI("http://192.168.1.1:7799/callback"));

  //Hosted clients only get their exact redirect URIs
  test.eq({ name: "Claude" }, await matchMCPRedirectURI("https://claude.ai/api/mcp/auth_callback"));
  test.eq({ name: "Claude" }, await matchMCPRedirectURI("HTTPS://CLAUDE.AI/api/mcp/auth_callback"));
  test.eq({ name: "ChatGPT" }, await matchMCPRedirectURI("https://chatgpt.com/connector_platform_oauth_redirect"));
  test.eq(null, await matchMCPRedirectURI("https://claude.ai/api/mcp/auth_callback/other"));
  test.eq(null, await matchMCPRedirectURI("http://claude.ai/api/mcp/auth_callback"));
  test.eq(null, await matchMCPRedirectURI("https://claude.ai:8443/api/mcp/auth_callback"));
  test.eq(null, await matchMCPRedirectURI("https://evil.example.com/api/mcp/auth_callback"));

  //Gemini callbacks are a path per app or user, under /r/ or /a/ on Google's hosts
  test.eq({ name: "Gemini" }, await matchMCPRedirectURI("https://oauth-redirect.googleusercontent.com/r/app-123"));
  test.eq(null, await matchMCPRedirectURI("https://oauth-redirect.googleusercontent.com/x/app-123"));
  test.eq(null, await matchMCPRedirectURI("https://oauth-redirect.googleusercontent.com.example.com/r/app-123"));

  //Never credentials, fragments or other schemes
  test.eq(null, await matchMCPRedirectURI("http://user:secret@127.0.0.1:7799/callback"));
  test.eq(null, await matchMCPRedirectURI("https://user@claude.ai/api/mcp/auth_callback"));
  test.eq(null, await matchMCPRedirectURI("http://127.0.0.1:7799/callback#fragment"));
  test.eq(null, await matchMCPRedirectURI("cursor://anysphere.cursor-mcp/oauth/callback"));
  test.eq(null, await matchMCPRedirectURI("not a url"));
}

function runWHMCP(args: string[]) {
  return spawnSync("wh", ["mcp", ...args], { shell: false, encoding: "utf-8", stdio: ["inherit", "pipe", "pipe"] });
}

async function testMCPCli() {
  const { mcpUrl, issuer, protectedResourceUrl } = await getMCPURLs();

  const list = runWHMCP(["list", "--json"]);
  test.eq(0, list.status, list.stderr);
  const servers = JSON.parse(list.stdout);
  test.eqPartial({ wrdSchema: "webhare_testsuite:testschema", primaryUserSchema: false, url: mcpUrl, mcpRegistration: { enabled: true } },
    servers.find((server: { name: string }) => server.name === "webhare_testsuite:testserver"));
  test.eqPartial({ wrdSchema: await getPrimaryUserSchemaTag(), primaryUserSchema: true },
    servers.find((server: { name: string }) => server.name === "platform:webhare"));

  const filtered = runWHMCP(["list", "--json", "--schema", "webhare_testsuite:testschema"]);
  test.eq(["webhare_testsuite:testserver"], JSON.parse(filtered.stdout).map((server: { name: string }) => server.name));

  const describe = runWHMCP(["describe", "--json", "webhare_testsuite:testserver"]);
  test.eq(0, describe.status, describe.stderr);
  const info = JSON.parse(describe.stdout);
  test.eqPartial({ url: mcpUrl, issuer, protectedResourceMetadataUrl: protectedResourceUrl }, info);
  test.assert(info.tools.some((tool: { name: string }) => tool.name === "whoami"));
  test.assert(info.instructions);

  //Tools added by another module get its prefix
  const platform = JSON.parse(runWHMCP(["describe", "--json", "platform:webhare"]).stdout);
  test.assert(platform.tools.every((tool: { name: string; module: string }) => tool.name.startsWith(tool.module + "-")));

  const unknown = runWHMCP(["describe", "webhare_testsuite:no_such_server"]);
  test.eq(1, unknown.status);
  test.eq(/No MCP server 'webhare_testsuite:no_such_server'/, unknown.stderr);

  //wh auth describe shows MCP registration next to dynamic registration
  const authDescribe = spawnSync("wh", ["auth", "--schema", "webhare_testsuite:testschema", "describe", "--json"], { shell: false, encoding: "utf-8", stdio: ["inherit", "pipe", "pipe"] });
  test.eq(0, authDescribe.status, authDescribe.stderr);
  test.eqPartial({ dynamicRegistration: true, mcpRegistration: { enabled: true, servers: ["webhare_testsuite:testserver"] } }, JSON.parse(authDescribe.stdout));

  ////////////////////////////////////////////////////////////////
  // STORY: wh mcp setup configures MCP registration for the server's schema
  const schema = wrd<WRDSchemaLike["platform:basewrdschema"]>("webhare_testsuite:testschema");
  const setup = (args: string[]) => {
    const result = runWHMCP(["setup", "--json", "webhare_testsuite:testserver", ...args]);
    test.eq(0, result.status, result.stderr);
    return JSON.parse(result.stdout);
  };
  test.eqPartial({ wrdSchema: "webhare_testsuite:testschema", servers: ["webhare_testsuite:testserver"], mcpRegistration: { enabled: true, extraRedirectURIs: ["https://app.example.com/callback"] } },
    setup(["--add-redirect-uri", "https://app.example.com/callback"]));
  test.eqPartial({ mcpRegistration: { enabled: false, extraRedirectURIs: ["https://app.example.com/callback"] } }, setup(["--registration=false"]));
  //Changing MCP registration leaves open registration alone
  test.eqPartial({ dynamicRegistration: { enabled: true, mcp: { enabled: false } } }, await getSchemaSettings(schema, ["dynamicRegistration"]));

  test.eq(1, runWHMCP(["setup", "webhare_testsuite:testserver", "--remove-redirect-uri", "https://other.example.com/"]).status);
  test.eq(1, runWHMCP(["setup", "webhare_testsuite:testserver", "--add-redirect-uri", "not a pattern"]).status);
  test.eq(1, runWHMCP(["setup", "webhare_testsuite:testserver"]).status, "nothing to configure");

  test.eqPartial({ mcpRegistration: { enabled: true, extraRedirectURIs: [] } }, setup(["--registration=true", "--remove-redirect-uri", "https://app.example.com/callback"]));
  test.eq({ dynamicRegistration: { enabled: true, mcp: {} } }, await getSchemaSettings(schema, ["dynamicRegistration"]));

  ////////////////////////////////////////////////////////////////
  // STORY: wh mcp clients lists (and deletes) the clients registered by testMCPClientRegistration, not the others
  const listClients = () => {
    const result = runWHMCP(["clients", "--json", "webhare_testsuite:testserver"]);
    test.eq(0, result.status, result.stderr);
    return JSON.parse(result.stdout) as Array<{ clientId: string; name: string; redirectURIs: string[] }>;
  };
  const clients = listClients();
  test.eq(2, clients.length);
  test.assert(clients.every(client => client.name === "test_mcp (MCP registration)"));
  test.assert(!clients.some(client => client.clientId === mcpClient?.clientId), "the client registered with open registration isn't an MCP client");

  const deleted = runWHMCP(["clients", "--json", "webhare_testsuite:testserver", "--delete", clients[0].clientId]);
  test.eq(0, deleted.status, deleted.stderr);
  test.eq([clients[1].clientId], listClients().map(client => client.clientId));
  test.eq(1, runWHMCP(["clients", "webhare_testsuite:testserver", "--delete", mcpClient?.clientId ?? ""]).status);

  //wh auth setup changes open registration without losing the MCP registration settings
  setup(["--registration=false"]);
  const authSetup = spawnSync("wh", ["auth", "--schema", "webhare_testsuite:testschema", "setup", "--dynamic-registrations=false"], { shell: false, encoding: "utf-8", stdio: ["inherit", "pipe", "pipe"] });
  test.eq(0, authSetup.status, authSetup.stderr);
  test.eq({ dynamicRegistration: { enabled: false, mcp: { enabled: false } } }, await getSchemaSettings(schema, ["dynamicRegistration"]));
  setup(["--registration=true"]);
}

test.runTests([
  testToolNames,
  testMCPRedirectURIs,
  setupMCP,
  testServerPaths,
  testPlatformServer,
  testLocalServer,
  testDashboardPanel,
  testMCPRegistrationSettings,
  testMCPClientRegistration,
  testDynamicRegistration, //enables dynamic registration, which the MCP server requires
  printConnectionInfo,
  testProtectedResourceMetadata,
  testMCPEndpoint,
  testToolsFromOtherModules,
  testInstructions,
  testSkills,
  testAuthorizeWithResource,
  testMCPCli
]);
