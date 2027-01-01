/* To see what Puppeteer is doing:
   WEBHARE_DEBUG=test-showbrowser wh run mod::webhare_testsuite/tests/wrd/nodejs/test_dynamicregistration.ts
*/

import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { defaultWRDAuthLoginSettings } from "@webhare/auth/src/support";
import { deletePeerRegistrations, getPeerServerToken, registerAtRemoteWebHare } from "@mod-platform/js/remote/connect";
import { createCodeVerifier, decompressUUID, hashClientSecret } from "@webhare/auth/src/identity";
import { deleteDynamicClientRegistration, getDynamicClientRegistration } from "@webhare/auth/src/oauth2-client";
import { cleanupDynamicClients } from "@webhare/auth/src/maintenance";
import { createOpenAPIClient } from "@webhare/openapi-client";
import { broadcast, toResourcePath } from "@webhare/services";
import { updateURL } from "@webhare/std";
import { runInWork } from "@webhare/whdb";
import { updateSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";

async function setupDynamicRegistration() {
  await test.resetWTS({
    users: {
      sysop: { grantRights: ["system:sysop"] }
    },
    wrdSchema: "webhare_testsuite:testschema",
    schemaDefinitionResource: toResourcePath(__dirname + "/data/usermgmt_oidc.wrdschema.xml")
  });

  await runInWork(async () => {
    const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
    //Dynamic registration and OAuth2 shouldn't require the schema to be an OpenID Connect provider
    await updateSchemaSettings(testSchema, {
      dynamicRegistration: { enabled: true },
      loginSettings: null
    });
  });

  broadcast("system:internal.clearopenidcaches");
}

// Verify a dynamically registered client is persisted in wrdauthServer and works in the OAuth login flow.
async function testRegisterDynamicClient() {
  const testsite = await test.getTestSiteJS();
  //We're not an OpenID Connect provider, so no OpenID metadata
  test.eq(404, (await fetch(testsite.webRoot + ".well-known/openid-configuration")).status);

  const metadataResponse = await fetch(testsite.webRoot + ".well-known/oauth-authorization-server");
  test.assert(metadataResponse.ok, "Cannot find config on " + metadataResponse.url);
  const metadata: Record<string, unknown> & { registration_endpoint?: string } = await metadataResponse.json();
  test.assert(metadata.registration_endpoint, "OAuth2 metadata must advertise a registration_endpoint");
  test.eq(testsite.webRoot.replace(/\/$/, ""), metadata.issuer, "Issuer should be derived from the identity provider site");
  for (const oidcField of ["jwks_uri", "userinfo_endpoint", "id_token_signing_alg_values_supported", "scopes_supported"])
    test.eq(false, oidcField in metadata, `OAuth2-only metadata should not contain ${oidcField}`);

  const oidcEndpointBase = new URL(".", metadata.authorization_endpoint as string).toString();
  test.eq(404, (await fetch(oidcEndpointBase + "jwks")).status);
  test.eq(404, (await fetch(oidcEndpointBase + "userinfo")).status);

  ////////////////////////////////////////////////////////////////
  // STORY: Register a dynamic client
  const registration = {
    redirect_uris: ["http://localhost:3000/cb"],
  };
  const userSchema = wrd<WRDSchemaLike["system:usermgmt"]>("webhare_testsuite:testschema");
  const connectedServer = await registerAtRemoteWebHare(testsite.webRoot, {
    wrdSchema: userSchema,
    authCallback: registration.redirect_uris[0],
    clientName: "Dynamic registration test client"
  });
  test.assert(connectedServer.status === "connected");
  const registeredClient = await userSchema.getFields("wrdauthServer", connectedServer.server, ["metadataUrl", "clientId", "clientSigning", "registrationAccessToken", "registrationClientUri"]);
  test.assert(registeredClient.clientId);
  test.assert(registeredClient.clientSigning?.type === "client_secret");
  test.assert(registeredClient.registrationAccessToken);
  test.assert(registeredClient.registrationClientUri);
  test.eq(false, registeredClient.registrationAccessToken === registeredClient.clientSigning?.secret);

  const storedRegistration = (await wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema")
    .query("wrdauthApplication")
    .where("wrdGuid", "=", decompressUUID(registeredClient.clientId))
    .select("dynamicRegistration")
    .execute())[0];
  test.assert(storedRegistration);
  test.eq(hashClientSecret(registeredClient.registrationAccessToken), storedRegistration.registrationAccessTokenHash);

  const registrationDetailsResponse = await fetch(registeredClient.registrationClientUri, {
    headers: { Authorization: "Bearer " + registeredClient.registrationAccessToken }
  });
  test.eq(200, registrationDetailsResponse.status);
  test.eq("no-store", registrationDetailsResponse.headers.get("cache-control"));
  test.eq(401, (await fetch(registeredClient.registrationClientUri)).status);

  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");

  // Verify it looks okay in the database
  const applications = await testSchema.query("wrdauthApplication")
    .where("wrdGuid", "=", decompressUUID(registeredClient.clientId))
    .select(["wrdId", "dynamicStatus", "dynamicRegistration", "callbackUrls", "clientSecrets"])
    .execute();
  test.eq(1, applications.length);
  const application = applications[0];
  test.eq("created", application.dynamicStatus);
  test.eq(registration.redirect_uris.map(url => ({ url })), application.callbackUrls);
  test.eq(hashClientSecret(registeredClient.clientSigning?.secret), application.clientSecrets[0].secretHash);
  test.assert(application.dynamicRegistration && "clientIp" in application.dynamicRegistration && "request" in application.dynamicRegistration);
  test.assert(typeof application.dynamicRegistration.clientIp === "string" && application.dynamicRegistration.clientIp.length > 0);
  test.eqPartial({ request: registration }, application.dynamicRegistration);

  ////////////////////////////////////////////////////////////////
  // STORY: Verify the server still recognizes the client registration
  await test.throws(/Cannot retrieve dynamic client registration: HTTP 401/,
    getDynamicClientRegistration(registeredClient.registrationClientUri, registeredClient.clientSigning?.secret));
  const registrationDetails = await getDynamicClientRegistration(registeredClient.registrationClientUri, registeredClient.registrationAccessToken);
  test.eqPartial({
    redirect_uris: registration.redirect_uris,
    client_id: registeredClient.clientId,
    registration_access_token: registeredClient.registrationAccessToken,
    registration_client_uri: registeredClient.registrationClientUri
  }, registrationDetails);
  await runInWork(() => userSchema.delete("wrdauthServer", connectedServer.server));

  ////////////////////////////////////////////////////////////////
  // STORY: Start a login flow with the dynamically registered client

  const browser = await test.openTestPuppeteer(); //managed by the test framework, don't dispose

  //Dynamically registered clients must use PKCE (S256), even confidential ones
  test.eqPartial({ error: "invalid_request", error_description: /PKCE/ }, await test.runOpenIDLoginFlow(browser, {
    metadataUrl: registeredClient.metadataUrl,
    clientId: registeredClient.clientId,
    clientSecret: registeredClient.clientSigning.secret,
    callbackUrl: registration.redirect_uris[0],
    scope: "platform:sysop"
  }));

  await test.throws(/authorization response from the server is an error/, test.runOpenIDLoginFlow(browser, {
    metadataUrl: registeredClient.metadataUrl,
    clientId: registeredClient.clientId,
    clientSecret: registeredClient.clientSigning?.secret,
    callbackUrl: registration.redirect_uris[0],
    scope: "platform:sysop",
    pkceCodeVerifier: createCodeVerifier(),
    async handleConsent(page) {
      await page.waitForSelector('button[name="approve"][value="no"]');
      test.eq([/sysop/], await page.$$eval("form ul li", items => items.map(item => item.textContent?.trim())));
      test.eq("created", (await testSchema.getFields("wrdauthApplication", application.wrdId, ["dynamicStatus"]))?.dynamicStatus);
      await Promise.all([
        page.waitForNavigation(),
        page.click('button[name="approve"][value="no"]')
      ]);
      const deniedCallback = new URL(page.url());
      test.eq("interaction_required", deniedCallback.searchParams.get("error"));
      test.eq(null, deniedCallback.searchParams.get("code"));
    }
  }));
  test.eq("created", (await testSchema.getFields("wrdauthApplication", application.wrdId, ["dynamicStatus"]))?.dynamicStatus);

  const { tokenSet: tokens } = await test.runOpenIDLoginFlow(browser, {
    metadataUrl: registeredClient.metadataUrl,
    clientId: registeredClient.clientId,
    clientSecret: registeredClient.clientSigning.secret,
    callbackUrl: registration.redirect_uris[0],
    scope: "platform:sysop",
    pkceCodeVerifier: createCodeVerifier(),
    async handleConsent(page) {
      await page.waitForSelector('button[name="approve"][value="yes"]');
      test.eq([/sysop/], await page.$$eval("form ul li", items => items.map(item => item.textContent?.trim())));
      await Promise.all([
        page.waitForNavigation(),
        page.click('button[name="approve"][value="yes"]')
      ]);
    }
  });
  test.assert(tokens?.access_token);
  test.eq("bearer", tokens.token_type);
  test.eq(undefined, tokens.id_token);
  test.assert(tokens.access_token);
  //Without loginSettings.apiTokenDuration access tokens fall back to a 7 day expiry
  test.assert(tokens.expires_in && tokens.expires_in > 7 * 86400 - 60 && tokens.expires_in <= 7 * 86400, `Expected ~7 days expiry, got ${tokens.expires_in} seconds`);
  test.eq("active", (await testSchema.getFields("wrdauthApplication", application.wrdId, ["dynamicStatus"])).dynamicStatus);

  //////////////////////////////////////////////////////////////
  // STORY: Verify we got a functional bearer token
  const baseUrl = testsite.webRoot + "testsuiteportal/.wh/api/v1/";
  const api = createOpenAPIClient<"platform:api">(baseUrl, { bearerToken: tokens.access_token });
  test.eqPartial({ status: 200, body: { user: { email: test.getUser("sysop").login } } }, await api.get("/meta"));

  ////////////////////////////////////////////////////////////////
  // STORY: OpenID scopes are refused as we're not an OpenID Connect provider
  test.eqPartial({ error: "invalid_scope" }, await test.runOpenIDLoginFlow(browser, {
    metadataUrl: registeredClient.metadataUrl,
    clientId: registeredClient.clientId,
    clientSecret: registeredClient.clientSigning.secret,
    callbackUrl: registration.redirect_uris[0],
    scope: "openid platform:sysop",
    pkceCodeVerifier: createCodeVerifier()
  }));

  ////////////////////////////////////////////////////////////////
  // STORY: Verify error handling/edge cases
  const wrongMethodResponse = await fetch(metadata.registration_endpoint);
  test.eq(405, wrongMethodResponse.status);
  const invalidRegistrationResponse = await fetch(metadata.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ redirect_uris: [] })
  });
  test.eq(400, invalidRegistrationResponse.status);
  test.eq(1, (await testSchema.query("wrdauthApplication").select(["wrdId"]).execute()).length);

  ////////////////////////////////////////////////////////////////
  // STORY: Deleting the client invalidates its registration-management token
  await runInWork(async () => {
    await testSchema.delete("wrdauthApplication", [application.wrdId]);
  });
  test.eq(0, (await testSchema.query("wrdauthApplication").select("wrdId").execute()).length);
  await test.throws(/Cannot retrieve dynamic client registration: HTTP 401/,
    getDynamicClientRegistration(registeredClient.registrationClientUri, registeredClient.registrationAccessToken));
}

async function disableDynamicRegistration() {
  const testsite = await test.getTestSiteJS();
  const metadataUrl = testsite.webRoot + ".well-known/oauth-authorization-server";
  const metadata: { registration_endpoint?: string } = await (await fetch(metadataUrl)).json();
  test.assert(metadata.registration_endpoint);
  const registrationEndpoint = metadata.registration_endpoint;

  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  await runInWork(() => updateSchemaSettings(testSchema, { dynamicRegistration: { enabled: false } }));

  const userSchema = wrd<WRDSchemaLike["system:usermgmt"]>("webhare_testsuite:testschema");
  const existingServers = await userSchema.query("wrdauthServer").select(["wrdId", "registrationAccessToken", "registrationClientUri"]).execute();

  // Deprovision our existing registrations so registerAtRemoteWebHare can't just reuse them
  for (const server of existingServers)
    if (server.registrationAccessToken && server.registrationClientUri) {
      await deleteDynamicClientRegistration(server.registrationClientUri, server.registrationAccessToken);
      test.eq(401, (await fetch(server.registrationClientUri, { headers: { Authorization: "Bearer " + server.registrationAccessToken } })).status);
    }

  const register = async (redirectURI: string) => await fetch(registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ redirect_uris: [redirectURI] })
  });

  /* The test schema has an MCP server, so MCP clients can still register, but only with its MCP issuer. Its own metadata
     offers no registration endpoint, so peers fall back to legacy peering. That includes peers with a loopback callback,
     which MCP registration would accept as a local application (eg. a development server, and our own default callback
     in CI): those used to be registered as MCP clients, which can't get the tokens a peer needs */
  test.eq(false, "registration_endpoint" in await (await fetch(metadataUrl)).json());
  for (const authCallback of ["https://peer.example.net/.wh/common/oauth2/", "http://127.0.0.1:8000/.wh/common/oauth2/", undefined])
    test.eq({ status: "dynamicRegistrationUnavailable" }, await registerAtRemoteWebHare(testsite.webRoot, { wrdSchema: userSchema, authCallback }));
  test.eq(existingServers.length, (await userSchema.query("wrdauthServer").select("wrdId").execute()).length);
  // A previously discovered endpoint must reject registration independently, also for redirect URIs MCP clients may use
  for (const redirectURI of ["http://localhost:3000/cb", "http://127.0.0.1:8000/.wh/common/oauth2/"])
    test.eq(403, (await register(redirectURI)).status);

  //Without MCP registration either, the schema accepts no registrations at all
  await runInWork(() => updateSchemaSettings(testSchema, { dynamicRegistration: { enabled: false, mcp: { enabled: false } } }));
  const disabledMetadataResponse = await fetch(metadataUrl);
  test.eq(200, disabledMetadataResponse.status);
  test.eq(false, "registration_endpoint" in await disabledMetadataResponse.json());
  test.eq(403, (await register("http://localhost:3000/cb")).status);
  test.eq(0, (await testSchema.query("wrdauthApplication").select(["wrdId"]).execute()).length);
}

// Verify registration reuses a recognized client and replaces one the peer no longer recognizes.
async function testRegisterAtRemoteWebHare() {
  const testsite = await test.getTestSiteJS();
  const userSchema = wrd<WRDSchemaLike["system:usermgmt"]>("webhare_testsuite:testschema");
  const priorApplications = await userSchema.query("wrdauthApplication").select("wrdId").execute();

  //a regular login provider for the same remote (eg. an SSO client configured by hand) must not be taken over by the peer registration
  const loginServerFields = {
    wrdTitle: "Employee login",
    metadataUrl: testsite.webRoot + ".well-known/oauth-authorization-server",
    clientId: "manually-configured-client",
    additionalScopes: "openid email"
  };
  const loginServer = await runInWork(() => userSchema.insert("wrdauthServer", loginServerFields));

  const connectedServer = await registerAtRemoteWebHare(testsite.webRoot, { wrdSchema: userSchema });
  test.assert(connectedServer.status === "connected");
  const storedServer = await userSchema.getFields("wrdauthServer", connectedServer.server, ["wrdTag", "isIdp", "isPeer", "clientId"]);

  test.assert(connectedServer.server !== loginServer, "A login provider that isn't a peer must not be reused for a peer registration");
  test.eq({ ...loginServerFields, isPeer: false, registrationAccessToken: "" },
    await userSchema.getFields("wrdauthServer", loginServer, ["wrdTitle", "metadataUrl", "clientId", "additionalScopes", "isPeer", "registrationAccessToken"]));

  test.eq(true, connectedServer.registrationCreated);
  test.eq(false, storedServer.isIdp, "A server we want to push modules to shouldn't become an identity provider for us");
  test.eq(true, storedServer.isPeer, "Servers registered by registerAtRemoteWebHare should be marked as peers");

  const reusedServer = await registerAtRemoteWebHare(testsite.webRoot, { wrdSchema: userSchema });
  test.assert(reusedServer.status === "connected");
  test.eq(connectedServer.server, reusedServer.server);
  test.eq(false, reusedServer.registrationCreated);
  test.eq(priorApplications.length + 1, (await userSchema.query("wrdauthApplication").select("wrdId").execute()).length);

  //a changed callback URL requires a new registration, and the one it replaces should be deprovisioned
  const replacedRegistration = await userSchema.getFields("wrdauthServer", connectedServer.server, ["clientId", "registrationAccessToken", "registrationClientUri"]);
  const newCallbackServer = await registerAtRemoteWebHare(testsite.webRoot, { wrdSchema: userSchema, authCallback: "http://localhost:3000/othercb" });
  test.assert(newCallbackServer.status === "connected");
  test.eq(connectedServer.server, newCallbackServer.server);
  test.eq(true, newCallbackServer.registrationCreated);
  test.assert(replacedRegistration.clientId !== (await userSchema.getFields("wrdauthServer", connectedServer.server, ["clientId"])).clientId);
  await test.throws(/Cannot retrieve dynamic client registration: HTTP 401/,
    getDynamicClientRegistration(replacedRegistration.registrationClientUri, replacedRegistration.registrationAccessToken));
  test.eq(priorApplications.length + 1, (await userSchema.query("wrdauthApplication").select("wrdId").execute()).length);

  //zap the registration access token to force re-registration
  const originalRegistration = await userSchema.getFields("wrdauthServer", connectedServer.server, ["registrationAccessToken", "registrationClientUri"]);
  await runInWork(() => userSchema.update("wrdauthServer", connectedServer.server, { registrationAccessToken: "XXX" }));
  const reconnectedServer = await registerAtRemoteWebHare(testsite.webRoot, { wrdSchema: userSchema });
  test.assert(reconnectedServer.status === "connected");
  test.eq(connectedServer.server, reconnectedServer.server);
  test.eq(true, reconnectedServer.registrationCreated);
  const refreshedServer = await userSchema.getFields("wrdauthServer", connectedServer.server, ["clientId", "registrationAccessToken", "registrationClientUri"]);
  test.assert(refreshedServer.clientId !== storedServer.clientId);
  test.eq(refreshedServer.clientId, (await getDynamicClientRegistration(refreshedServer.registrationClientUri, refreshedServer.registrationAccessToken)).client_id);

  //the original registration is orphaned at the provider (we lost its token), clean it up so it doesn't linger
  await deleteDynamicClientRegistration(originalRegistration.registrationClientUri, originalRegistration.registrationAccessToken);
  test.eq(priorApplications.length + 1, (await userSchema.query("wrdauthApplication").select("wrdId").execute()).length);

  //deleting the peer removes our wrdauthServer, the registration at the remote and the user's stored token for that peer
  const userEntity = test.getUser("sysop").wrdId;
  const [peerToken, otherPeerToken] = await runInWork(async () => [
    await userSchema.insert("whuserPeerserver", { wrdLeftEntity: userEntity, serverurl: testsite.webRoot.replace(/\/$/, ""), wrdTitle: "this peer" }),
    await userSchema.insert("whuserPeerserver", { wrdLeftEntity: userEntity, serverurl: "https://other.example.net/", wrdTitle: "other peer" })
  ]);
  test.eq({ authServers: [{ wrdId: connectedServer.server, wrdTitle: /.+/, remoteError: null }], peerServers: 1 },
    await deletePeerRegistrations(testsite.webRoot, { wrdSchema: userSchema, userEntity }));
  test.eq(null, await userSchema.search("whuserPeerserver", "wrdId", peerToken));
  test.eq(otherPeerToken, await userSchema.search("whuserPeerserver", "wrdId", otherPeerToken));
  await runInWork(() => userSchema.delete("whuserPeerserver", otherPeerToken));
  test.eq(null, await userSchema.search("wrdauthServer", "wrdId", connectedServer.server));
  await test.throws(/Cannot retrieve dynamic client registration: HTTP 401/,
    getDynamicClientRegistration(refreshedServer.registrationClientUri, refreshedServer.registrationAccessToken));
  test.eq(priorApplications.length, (await userSchema.query("wrdauthApplication").select("wrdId").execute()).length);
  test.eq({ authServers: [], peerServers: 0 }, await deletePeerRegistrations(testsite.webRoot, { wrdSchema: userSchema, userEntity }));
}

// Verify a peer can obtain an access token for the WebHare API through DCR and the regular login screens.
// We act as our own peer: the testsite (backed by the testschema) is the 'remote' WebHare
async function testPeerServerToken() {
  const testsite = await test.getTestSiteJS();
  const userSchema = wrd<WRDSchemaLike["system:usermgmt"]>("webhare_testsuite:testschema");
  const userEntity = test.getUser("sysop").wrdId;
  const priorApplications = await userSchema.query("wrdauthApplication").select("wrdId").execute();

  //Configure a shorter access token duration so we can verify it's applied to OAuth2 access tokens
  const apiTokenDuration = 2 * 3600 * 1000; //2 hours
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  await runInWork(() => updateSchemaSettings(testSchema, { loginSettings: { ...defaultWRDAuthLoginSettings, apiTokenDuration } }));

  ////////////////////////////////////////////////////////////////
  // STORY: Request a token, registering ourselves as a dynamic client at the remote
  test.eqPartial({ status: "error", error: "noToken" }, await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, interactive: false }));
  const tokenRequest = await getPeerServerToken(testsite.webRoot, { userSchema, userEntity });
  test.assert(tokenRequest.status === "interactionRequired");
  test.eq(priorApplications.length + 1, (await userSchema.query("wrdauthApplication").select("wrdId").execute()).length, "Expected a new dynamic client registration");
  const authServer = await userSchema.query("wrdauthServer").where("isPeer", "=", true).select(["wrdId", "metadataUrl"]).execute();
  test.eq([{ wrdId: authServer[0].wrdId, metadataUrl: testsite.webRoot + ".well-known/oauth-authorization-server" }], authServer);

  ////////////////////////////////////////////////////////////////
  // STORY: Log in at the remote and approve the request
  const browser = await test.openTestPuppeteer(); //managed by the test framework, don't dispose
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.goto(tokenRequest.requestUrl);
    await test.runWebHareLoginFlow(page);
    await page.waitForSelector('button[name="approve"][value="yes"]');
    test.eq([/sysop/], await page.$$eval("form ul li", items => items.map(item => item.textContent?.trim())));
    await page.click('button[name="approve"][value="yes"]');

    const result = await tokenRequest.tokenPromise;
    test.assert(result.status === "ok");
    const token = result.token;
    test.eq(["platform:sysop"], token.scopes);
    test.assert(token.expires.getTime() > Date.now() + apiTokenDuration - 60_000 && token.expires.getTime() <= Date.now() + apiTokenDuration, `Expected the configured apiTokenDuration, got expiry ${token.expires.toISOString()}`);
    test.eqPartial({ status: "ok", token: { peerId: token.peerId, token: token.token } }, await getPeerServerToken(testsite.webRoot, { userSchema, userEntity }));
    test.eqPartial({ status: "error", error: "insufficientScopes" }, await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, scopes: ["platform:other"], interactive: false }));

    ////////////////////////////////////////////////////////////////
    // STORY: WRD sync can use a sysop token, and doesn't replace it with a token that's limited to exports
    const exportScopes = ["platform:wrd.export"];
    test.eqPartial({ status: "ok", token: { token: token.token } }, await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, scopes: exportScopes }));

    const getRequestedScopes = async (options: { prompt?: "consent"; ignoreStoredToken?: boolean }) => {
      const request = await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, scopes: exportScopes, ...options });
      test.assert(request.status === "interactionRequired");
      const requestParams = new URL(request.requestUrl).searchParams;
      //Deny the request, as the remote would, so it doesn't stay open
      await fetch(updateURL(requestParams.get("redirect_uri")!, { error: "access_denied", state: requestParams.get("state")! }));
      test.eqPartial({ status: "error", error: "authorizationFailed" }, await request.tokenPromise);
      return requestParams.get("scope")?.split(" ").filter(scope => scope.startsWith("platform:")).sort();
    };
    const setStoredToken = (changes: { expires?: Date; scopes?: string[] }) => runInWork(() => userSchema.update("whuserPeerserver", token.peerId, {
      currentToken: { token: token.token, expires: token.expires, scopes: token.scopes, ...changes }
    }));

    test.eq(["platform:sysop", "platform:wrd.export"], await getRequestedScopes({ ignoreStoredToken: true }), "Ignores the usable token, but keeps its access");
    test.eq(["platform:wrd.export"], await getRequestedScopes({ prompt: "consent" }), "An explicit prompt only requests the specified scopes");

    await setStoredToken({ expires: new Date(Date.now() - 1000) });
    test.eq(["platform:sysop", "platform:wrd.export"], await getRequestedScopes({}), "Renewing an expired sysop token should keep sysop access");
    await setStoredToken({ expires: new Date(Date.now() - 1000), scopes: exportScopes });
    test.eq(["platform:wrd.export"], await getRequestedScopes({}), "Renewing an export token shouldn't request sysop access");
    await setStoredToken({ scopes: exportScopes });
    test.eqPartial({ status: "error", error: "insufficientScopes" }, await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, interactive: false }));
    await setStoredToken({});

    ////////////////////////////////////////////////////////////////
    // STORY: prompt=consent (as used by the HareScript peer dialog) skips the stored token and asks for approval again, even though we're logged in and approved before
    const consentRequest = await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, prompt: "consent" });
    test.assert(consentRequest.status === "interactionRequired");
    await page.goto(consentRequest.requestUrl);
    await page.waitForSelector('button[name="approve"][value="yes"]');
    await page.click('button[name="approve"][value="yes"]');

    const consentResult = await consentRequest.tokenPromise;
    test.assert(consentResult.status === "ok");
    test.eq(token.peerId, consentResult.token.peerId);
    test.assert(consentResult.token.token !== token.token, "Expected a new token");

    ////////////////////////////////////////////////////////////////
    // STORY: Denying consent settles the request right away, reporting the remote's error
    const deniedRequest = await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, prompt: "consent" });
    test.assert(deniedRequest.status === "interactionRequired");
    await page.goto(deniedRequest.requestUrl);
    await page.waitForSelector('button[name="approve"][value="no"]');
    await page.click('button[name="approve"][value="no"]');

    test.eq({ status: "error", error: "authorizationFailed", message: /^Authorization failed: interaction_required/ }, await deniedRequest.tokenPromise);
    test.eqPartial({ status: "ok", token: { token: consentResult.token.token } }, await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, interactive: false }), "Denying shouldn't affect the stored token");
  } finally {
    await context.close();
  }

  ////////////////////////////////////////////////////////////////
  // STORY: Verify the token gives us access to the WebHare API as the user that approved it
  const stored = await getPeerServerToken(testsite.webRoot, { userSchema, userEntity, interactive: false });
  test.assert(stored.status === "ok");
  const { token } = stored.token;
  const api = createOpenAPIClient<"platform:api">(testsite.webRoot + "testsuiteportal/.wh/api/v1/", { bearerToken: token });
  test.eqPartial({ status: 200, body: { user: { email: test.getUser("sysop").login } } }, await api.get("/meta"));

  const badApi = createOpenAPIClient<"platform:api">(testsite.webRoot + "testsuiteportal/.wh/api/v1/", { bearerToken: token + "x" });
  test.eqPartial({ status: 401 }, await badApi.get("/meta"));

  ////////////////////////////////////////////////////////////////
  // STORY: Clean up the peering
  test.eqPartial({ authServers: [{ wrdId: authServer[0].wrdId, remoteError: null }], peerServers: 1 },
    await deletePeerRegistrations(testsite.webRoot, { wrdSchema: userSchema, userEntity }));
  test.eq(priorApplications.length, (await userSchema.query("wrdauthApplication").select("wrdId").execute()).length);
  await runInWork(() => updateSchemaSettings(testSchema, { loginSettings: null }));
}

async function testCleanupDynamicClients() {
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const now = Temporal.Now.instant().round({ smallestUnit: "milliseconds" });
  const retainedClientIds = await testSchema.query("wrdauthApplication").select("wrdId").execute();

  await runInWork(async () => {
    for (const status of ["created", "active"] as const) {
      const cutoff = now.subtract({ hours: status === "created" ? 6 : 14 * 24 });
      await testSchema.insert("wrdauthApplication", {
        wrdTitle: `Expired ${status} client`,
        dynamicStatus: status,
        wrdCreated: cutoff.subtract({ seconds: 1 })
      });
      retainedClientIds.push(await testSchema.insert("wrdauthApplication", {
        wrdTitle: `Boundary ${status} client`,
        dynamicStatus: status,
        wrdCreated: cutoff
      }));
      retainedClientIds.push(await testSchema.insert("wrdauthApplication", {
        wrdTitle: `Recent ${status} client`,
        dynamicStatus: status,
        wrdCreated: cutoff.add({ seconds: 1 })
      }));
    }
    retainedClientIds.push(await testSchema.insert("wrdauthApplication", {
      wrdTitle: "Old nondynamic client",
      wrdCreated: now.subtract({ hours: 30 * 24 })
    }));
  });

  await cleanupDynamicClients(testSchema, now);
  const remainingClientIds = await testSchema.query("wrdauthApplication").select("wrdId").execute();
  test.eq(retainedClientIds.sort((first, second) => first - second), remainingClientIds.sort((first, second) => first - second));
}

// Public clients (token_endpoint_auth_method "none") are registered as confidential clients instead (RFC 7591 section 3.2.1)
async function testRegisterPublicClient() {
  const testsite = await test.getTestSiteJS();
  const metadata = await (await fetch(testsite.webRoot + ".well-known/oauth-authorization-server")).json() as { registration_endpoint: string };
  const registerResponse = await fetch(metadata.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      redirect_uris: ["http://localhost:3000/cb"],
      client_name: "Public client",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], //as requested by MCP clients
      scope: "openid offline_access", //metadata we don't support shouldn't be echoed back
      logo_uri: "http://localhost:3000/logo.png"
    })
  });
  test.eq(201, registerResponse.status);
  const registered = await registerResponse.json() as Record<string, unknown> & { client_id: string; client_secret: string; registration_access_token: string; registration_client_uri: string };
  test.eqPartial({ redirect_uris: ["http://localhost:3000/cb"], client_name: "Public client", token_endpoint_auth_method: "client_secret_basic", grant_types: ["authorization_code"], response_types: ["code"], client_secret_expires_at: 0 }, registered);
  test.assert(!("scope" in registered) && !("logo_uri" in registered), "Unsupported metadata should not be echoed back");
  test.assert(registered.client_id);
  test.assert(registered.client_secret);

  //The secret we gave out must work
  const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
  const application = await testSchema.query("wrdauthApplication")
    .where("wrdGuid", "=", decompressUUID(registered.client_id))
    .select(["clientSecrets", "dynamicRegistration"])
    .executeRequireExactlyOne();
  test.eq([hashClientSecret(registered.client_secret)], application.clientSecrets.map(secret => secret.secretHash));
  test.eqPartial({ request: { token_endpoint_auth_method: "none" } }, application.dynamicRegistration); //we keep the original request

  //Reading back the registration reports the method we actually granted
  const readBack = await fetch(registered.registration_client_uri, { headers: { authorization: "Bearer " + registered.registration_access_token } });
  test.eq(200, readBack.status);
  const readBackMetadata = await readBack.json() as Record<string, unknown>;
  test.eqPartial({ client_name: "Public client", token_endpoint_auth_method: "client_secret_basic", grant_types: ["authorization_code"] }, readBackMetadata);
  test.assert(!("scope" in readBackMetadata) && !("logo_uri" in readBackMetadata), "Unsupported metadata should not be echoed back");

  //Public clients must use PKCE (S256) too, they probably can't keep the client_secret confidential
  const browser = await test.openTestPuppeteer(); //managed by the test framework, don't dispose
  test.eqPartial({ error: "invalid_request", error_description: /PKCE/ }, await test.runOpenIDLoginFlow(browser, {
    metadataUrl: testsite.webRoot + ".well-known/oauth-authorization-server",
    clientId: registered.client_id,
    clientSecret: registered.client_secret,
    callbackUrl: "http://localhost:3000/cb",
    scope: "platform:sysop"
  }));

  await deleteDynamicClientRegistration(registered.registration_client_uri, registered.registration_access_token);

  //Unsupported methods are still rejected
  const unsupported = await fetch(metadata.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["http://localhost:3000/cb"], token_endpoint_auth_method: "private_key_jwt" })
  });
  test.eq(400, unsupported.status);
  const noAuthCode = await fetch(metadata.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["http://localhost:3000/cb"], grant_types: ["client_credentials"] })
  });
  test.eq(400, noAuthCode.status);
}

test.runTests([
  setupDynamicRegistration,
  testRegisterDynamicClient,
  testRegisterPublicClient,
  testRegisterAtRemoteWebHare,
  testPeerServerToken,
  disableDynamicRegistration,
  testCleanupDynamicClients
]);
