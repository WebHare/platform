/* To see what Puppeteer is doing:
   WEBHARE_DEBUG=test-showbrowser wh run mod::webhare_testsuite/tests/wrd/nodejs/test_openid.ts
*/

import { loadlib, makeObject } from "@webhare/harescript";
import * as test from "@mod-webhare_testsuite/js/wts-backend";

import { beginWork, commitWork, runInWork } from "@webhare/whdb";
import { fetchUserInfo, randomNonce, randomPKCECodeVerifier } from 'openid-client';
import type { Puppeteer } from "@webhare/deps";
import { registerOAuthApplication, enableOpenIDServer, type WRDAuthLoginSettings } from "@webhare/auth";
import { createCodeVerifier, IdentityProvider } from "@webhare/auth/src/identity";
import { broadcast, getServerSession, toResourcePath } from "@webhare/services";
import { AuthenticationSettings, createSchema, updateSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";
import { defaultWRDAuthLoginSettings, joinURL } from "@webhare/auth/src/support";
import { handleOAuth2AuthorizeLanding, OAuth2Client } from "@webhare/auth/src/oauth2-client";
import { generateRandomId } from "@webhare/std";
import { openTestPuppeteer, RequestRecorder, runWebHareLoginFlow } from "@mod-webhare_testsuite/js/wts-backend";

const callbackUrl = "http://localhost:3000/cb";
let clientWrdId = 0, clientId = '', clientSecret = '';
let puppeteer: Puppeteer.Browser | undefined;
const oidcAuthSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>("webhare_testsuite:testschema");
const newPassword = "pass$" + Math.random().toString(36).substring(2, 16);

async function runAuthorizeFlowInContext(context: Puppeteer.BrowserContext, authorizeURL: string | URL) {
  const page = await context.newPage();

  console.log("Oauth starting on", authorizeURL);
  await page.goto(authorizeURL.toString());

  await page.setRequestInterception(true);

  const waitForLocalhost = new Promise<string>((resolve) => {
    page.on('request', req => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
        if (req.url().startsWith(callbackUrl)) {
          resolve(req.url());
          void req.respond(req.redirectChain().length
            ? { body: '' } // prevent 301/302 redirect
            : { status: 204 } // prevent navigation by js
          );
          return;
        }
      }
      void req.continue();
    });
  });

  const path = await runWebHareLoginFlow(page);

  const finalurl = await waitForLocalhost;
  console.log("Oauth done, landed on", finalurl);

  return { path, finalurl };
}

async function runAuthorizeFlow(authorizeURL: string | URL) {
  const context = await puppeteer!.createBrowserContext(); //separate cookie storage
  const res = await runAuthorizeFlowInContext(context, authorizeURL);
  await context.close();
  return res;
}

function testJoinURL() {
  test.eq("http://beta.webhare.net/abcdef", joinURL("http://beta.webhare.net", "abcdef"));
  test.eq("http://beta.webhare.net/abcdef", joinURL("http://beta.webhare.net/", "abcdef"));
  test.eq("http://beta.webhare.net/abcdef", joinURL("http://beta.webhare.net", "/abcdef"));
  test.eq("http://beta.webhare.net/abcdef", joinURL("http://beta.webhare.net/", "/abcdef"));
  test.eq("http://beta.webhare.net/", joinURL("http://beta.webhare.net/", ""));
  test.eq("http://beta.webhare.net/", joinURL("http://beta.webhare.net", ""));
  test.eq("http://beta.webhare.net/", joinURL("http://beta.webhare.net", "/"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "../abcdef"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "./abcdef"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "/../abcdef"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "/./abcdef"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "x/../abcdef"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "x/./abcdef"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "/.."));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "//abcdef"));
  test.throws(/Invalid path/, () => joinURL("http://beta.webhare.net", "http://x.webhare.net"));
  test.eq("http://beta.webhare.net/.wh", joinURL("http://beta.webhare.net", ".wh"));
  test.eq("http://beta.webhare.net/.wh", joinURL("http://beta.webhare.net", "/.wh"));
  test.eq("http://beta.webhare.net/abcdef?../ghi", joinURL("http://beta.webhare.net/", "/abcdef?../ghi"));
  test.eq("http://beta.webhare.net/abcdef#../ghi", joinURL("http://beta.webhare.net/", "/abcdef#../ghi"));
  test.eq("http://beta.webhare.net/abcdef?//ghi", joinURL("http://beta.webhare.net/", "/abcdef?//ghi"));
  test.eq("http://beta.webhare.net/?http://example.net", joinURL("http://beta.webhare.net/", "?http://example.net"));
}

async function setupOIDC() {
  await test.resetWTS({ //resetWTS also links platform:identityprovider to the testsiteJS which we need to see the testsiteJS .well-known/openid-configuration
    users: {
      sysop: { grantRights: ["system:sysop"] },
      marge: {},
      bart: {}
    },
    wrdSchema: "webhare_testsuite:testschema",
    schemaDefinitionResource: toResourcePath(__dirname + "/data/usermgmt_oidc.wrdschema.xml"),
  });

  await runInWork(async () => {
    await createSchema("webhare_testsuite:oidc-sp", {
      schemaDefinitionResource: "mod::system/data/wrdschemas/default.wrdschema.xml",
      userManagement: true
    });

    await enableOpenIDServer(oidcAuthSchema);

    //TODO convert client creation to a @webhare/wrd or wrdauth api ?
    ({ wrdId: clientWrdId, clientId, clientSecret } = await registerOAuthApplication(oidcAuthSchema, { title: "testClient", callbackUrls: [await loadlib("mod::system/lib/webapi/oauth2.whlib").GetDefaultOauth2RedirectURL(), callbackUrl] }));

    //Also register it ourselves for later use
    const testsite = await test.getTestSiteJS();

    const schemaSP = wrd<WRDSchemaLike["wrd:testschema"]>("webhare_testsuite:oidc-sp");
    await schemaSP.insert("wrdauthServer", {
      isIdp: true,
      wrdTag: "TESTFW_OIDC_SP",
      wrdTitle: "OIDC self sp",
      metadataUrl: testsite.webRoot + ".well-known/openid-configuration", //TODO There should be an API getting this URL for us, using the identityprovider site configuration
      clientId,
      clientSigning: { type: "client_secret", secret: clientSecret },
      additionalScopes: "testfw profile",
      extraParams: [{ param: "testparam", value: "testvalue" }]
    });

    await updateSchemaSettings(schemaSP, {
      loginSettings: {
        ...defaultWRDAuthLoginSettings,
        expireLogin: 4 * 86400 * 1000,
        expireThirdPartyLogin: 2 * 86400 * 1000,
        roundLongLoginsTo: -1 //disabling rounding, it'll cause CI issues when testing around midnight
      } satisfies WRDAuthLoginSettings
    });
  });

  broadcast("system:internal.clearopenidcaches");

  puppeteer = await openTestPuppeteer();
}

async function verifyRoutes_HSClient() {
  const testsite = await test.getTestSiteJS();
  const openidconfigReq = await fetch(testsite.webRoot + ".well-known/openid-configuration");
  test.assert(openidconfigReq.ok, "Cannot find config on " + openidconfigReq.url);
  const openidconfig = await openidconfigReq.json();
  test.eq(testsite.webRoot.replace(/\/$/, ""), openidconfig.issuer);

  const jwksReq = await fetch(openidconfig.jwks_uri);
  const jwks = await jwksReq.json();
  test.eq(2, jwks.keys.length);

  // const jwks = await jwksReq.json();
  const oauth2 = await makeObject("mod::system/lib/webapi/oauth2.whlib#Oauth2Connection",
    {
      authorizeurl: openidconfig.authorization_endpoint,
      authtokenurl: openidconfig.token_endpoint,
      rpclogsource: "webhare_testsuite:test_oidc",
      clientid: clientId,
      clientsecret: clientSecret,
    });

  //FIXME verify invalid secret fails

  //FIXME WH should verify callback url validation
  //FIXME WH should verify valid and acceptable scopes
  const authorize = await oauth2.StartAuthorizeClient(callbackUrl, { scopes: ["openid", "email"], code_verifier: createCodeVerifier() });
  test.eq("redirect", authorize.type);

  const { finalurl } = await runAuthorizeFlow(authorize.url);

  //Get the oauth2ession
  const oauth2session = new URL(finalurl).searchParams.get("oauth2session");
  test.assert(oauth2session, "No oauth2session in " + finalurl);
  test.eq({ success: true }, await oauth2.HandleAuthorizedLanding(oauth2session));

  const oauth2tokens = await oauth2.$get("token") as { id_token: string };
  if (!oauth2tokens.id_token)
    throw new Error("No id_token received");

  const [, payload] = oauth2tokens.id_token.split(".");
  const parsedPayload = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));

  const { wrdGuid: sysopguid } = await oidcAuthSchema.getFields("wrdPerson", test.getUser("sysop").wrdId, ["wrdGuid"]);
  test.eq(sysopguid, parsedPayload.sub);
  test.eq("sysop@beta.webhare.net", parsedPayload.email);
}

async function verifyRoutes_TSClient() {
  const testsite = await test.getTestSiteJS();
  const metadataURL = testsite.webRoot + ".well-known/openid-configuration";
  const clientScope = "webhare_testsuite:test_openid_" + generateRandomId();

  //Manual metadata checks
  const openidconfigReq = await fetch(metadataURL);
  test.assert(openidconfigReq.ok, "Cannot find config on " + openidconfigReq.url);
  const openidconfig = await openidconfigReq.json();
  test.eq(testsite.webRoot.replace(/\/$/, ""), openidconfig.issuer);
  const jwksReq = await fetch(openidconfig.jwks_uri);
  const jwks = await jwksReq.json();
  test.eq(2, jwks.keys.length);

  //RFC 8414 metadata should offer the same server, including its OpenID fields
  const oauthconfigReq = await fetch(testsite.webRoot + ".well-known/oauth-authorization-server");
  test.assert(oauthconfigReq.ok, "Cannot find config on " + oauthconfigReq.url);
  test.eq(openidconfig, await oauthconfigReq.json());

  //Run the new client
  const client = new OAuth2Client({
    metadataURL,
    additionalScopes: ["email"],
    clientScope,
    clientId,
    clientSecret,
    extraParams: [{ param: "var", value: "42" }]
  });

  { //STORY: Simple authorize flow, using defaults
    const authorize = await client.createAuthorizeLink(callbackUrl, { addScopes: ["openid"], codeVerifier: createCodeVerifier(), responseMode: "query", userData: { testData: 42 } });

    //FIXME verify invalid secret fails

    //FIXME WH should verify callback url validation
    //FIXME WH should verify valid and acceptable scopes
    test.assert(authorize.type === "redirect");
    test.eq("42", new URL(authorize.url).searchParams.get("var"), "Extra var=42 param must be passed to authorize URL: " + authorize.url);

    const { finalurl, path } = await runAuthorizeFlow(authorize.url);
    const oauth2Url = path.find(_ => _.pathname.endsWith("/common/oauth2/"));
    //verify params were passed on the URL
    test.assert(oauth2Url?.searchParams.get("code"));
    test.assert(oauth2Url?.searchParams.get("state"));

    //Get the oauth2ession
    const oauth2session = new URL(finalurl).searchParams.get("oauth2session");
    test.assert(oauth2session, "No oauth2session in " + finalurl);

    const landing = await handleOAuth2AuthorizeLanding(clientScope, oauth2session);
    test.assert(landing?.tokens?.id_token);
    test.eq(42, landing.userData?.testData);

    const { wrdGuid: sysopguid } = await oidcAuthSchema.getFields("wrdPerson", test.getUser("sysop").wrdId, ["wrdGuid"]);
    test.eq(sysopguid, landing.idPayload?.sub);
    test.eq("sysop@beta.webhare.net", landing.idPayload?.email);

    /* Whoever started the flow knows the state, but may have sent the authorize link to someone else. So the state must not
       give access to the result */
    const state = new URL(authorize.url).searchParams.get("state");
    test.assert(state);
    test.assert(state !== oauth2session, "The landing must use a new session id");
    test.eq(null, await handleOAuth2AuthorizeLanding(clientScope, state));

    //The id of a completed authorization isn't a state: it can't be used to extend the lifetime of the tokens or to overwrite the result
    for (const extraParams of [{}, { error: "access_denied" }]) {
      const replayURL = new URL(new URL(authorize.url).searchParams.get("redirect_uri")!);
      for (const [key, value] of Object.entries({ state: oauth2session, ...extraParams }))
        replayURL.searchParams.set(key, value);
      test.eq(400, (await fetch(replayURL, { redirect: "manual" })).status);
    }
    test.eq(landing.tokens, (await handleOAuth2AuthorizeLanding(clientScope, oauth2session))?.tokens);
  }


  { //STORY: Errors are also only returned under a new session id
    const authorize = await client.createAuthorizeLink(callbackUrl, { codeVerifier: createCodeVerifier(), responseMode: "query" });
    test.assert(authorize.type === "redirect");
    const authorizeParams = new URL(authorize.url).searchParams;
    const state = authorizeParams.get("state")!;
    const errorLanding = new URL(authorizeParams.get("redirect_uri")!);
    errorLanding.searchParams.set("state", state);
    errorLanding.searchParams.set("error", "access_denied");

    const oauth2session = new URL((await fetch(errorLanding, { redirect: "manual" })).headers.get("location")!).searchParams.get("oauth2session");
    test.assert(oauth2session && oauth2session !== state);
    test.eqPartial({ error: { error: "access_denied" } }, await handleOAuth2AuthorizeLanding(clientScope, oauth2session));

    //A failed authorization is completed too
    errorLanding.searchParams.set("state", oauth2session);
    test.eq(400, (await fetch(errorLanding, { redirect: "manual" })).status);
    test.eq(null, await handleOAuth2AuthorizeLanding(clientScope, state));
  }

  { //STORY: Login requests store the return URL the way it's parsed, so HareScript can't see another host in it
    const loginClient = new OAuth2Client({ metadataURL, additionalScopes: [], extraParams: [], clientScope, clientId, clientSecret, clientWrdId });
    const login = await loginClient.createLoginRequest("https://attacker.example.net\\@www.example.com/portal/");
    test.assert(login.type === "redirect");
    const session = await getServerSession("system:oauth2", new URL(login.url).searchParams.get("state")!);
    test.eq("https://attacker.example.net/.wh/auth/oidc", session?.finalreturnurl);
    test.eq("https://attacker.example.net/@www.example.com/portal/", (session?.user_data as { redirect: string }).redirect);
    test.eq("https://attacker.example.net", (await loadlib("wh::internet/urls.whlib").UnpackURL((session?.user_data as { redirect: string }).redirect)).origin);
  }

  { //STORY: Authorize flow with response_mode form_post
    const authorize = await client.createAuthorizeLink(callbackUrl, { addScopes: ["openid"], codeVerifier: createCodeVerifier(), responseMode: "form_post", userData: { testData: 47 } });
    test.assert(authorize.type === "redirect");

    const { finalurl, path } = await runAuthorizeFlow(authorize.url);
    const oauth2Url = path.find(_ => _.pathname.endsWith("/common/oauth2/"));
    //verify params were passed through POST
    test.eq(null, oauth2Url?.searchParams.get("code"));
    test.eq(null, oauth2Url?.searchParams.get("state"));

    //Get the oauth2ession
    const oauth2session = new URL(finalurl).searchParams.get("oauth2session");
    test.assert(oauth2session, "No oauth2session in " + finalurl);

    const landing = await handleOAuth2AuthorizeLanding(clientScope, oauth2session);
    test.assert(landing?.tokens?.id_token);
    test.eq(47, landing.userData?.testData);

    const { wrdGuid: sysopguid } = await oidcAuthSchema.getFields("wrdPerson", test.getUser("sysop").wrdId, ["wrdGuid"]);
    test.eq(sysopguid, landing.idPayload?.sub);
    test.eq("sysop@beta.webhare.net", landing.idPayload?.email);
  }

}

async function verifyOpenIDClient() {
  const testsite = await test.getTestSiteJS();

  //update client to use firstname as subject
  await beginWork();
  await oidcAuthSchema.update("wrdauthApplication", clientWrdId, { subjectField: "wrdFirstName" });
  await commitWork();

  test.eqPartial({ error: "invalid_scope" }, await test.runOpenIDLoginFlow(puppeteer!, {
    metadataUrl: testsite.webRoot + '.well-known/openid-configuration',
    clientId,
    clientSecret,
    callbackUrl,
    scope: 'openid email invalidscope'
  }));

  const { config, tokenSet } = await test.runOpenIDLoginFlow(puppeteer!, {
    metadataUrl: testsite.webRoot + '.well-known/openid-configuration',
    clientId,
    clientSecret,
    callbackUrl,
    scope: 'openid email'
  });

  test.eq(testsite.webRoot.replace(/\/$/, ""), config?.serverMetadata().issuer);
  test.assert(tokenSet);

  test.eq("bearer", tokenSet.token_type);
  const accesTokenClaims = JSON.parse(Buffer.from(tokenSet.access_token!.split(".")[1], "base64url").toString());
  test.eq("openid email", accesTokenClaims.scope);

  test.eq("Sysop", tokenSet.claims()?.sub);

  test.assert(tokenSet.id_token);
  await test.throws(/unexpected HTTP response status code/, fetchUserInfo(config, tokenSet.id_token, tokenSet.claims()!.sub!), "Shouldn't accept id_token");
  const userinfo = await fetchUserInfo(config, tokenSet.access_token!, tokenSet.claims()!.sub!);

  test.eqPartial({ "sub": "Sysop", email: "sysop@beta.webhare.net", answer: 43 }, userinfo);

  //Now with a nonce
  const nonce = randomNonce();
  const { tokenSet: tokenSet2 } = await test.runOpenIDLoginFlow(puppeteer!, {
    metadataUrl: testsite.webRoot + '.well-known/openid-configuration',
    clientId,
    clientSecret,
    callbackUrl,
    nonce
  });

  test.assert(tokenSet2);
  test.eq("Sysop", tokenSet2.claims()?.sub);

  // Verify discovery advertises S256 and complete a login using its verifier.
  test.eq(true, config.serverMetadata().supportsPKCE("S256"));
  const { tokenSet: pkceTokenSet } = await test.runOpenIDLoginFlow(puppeteer!, {
    metadataUrl: testsite.webRoot + '.well-known/openid-configuration',
    clientId,
    clientSecret,
    callbackUrl,
    pkceCodeVerifier: randomPKCECodeVerifier()
  });
  test.assert(pkceTokenSet);
  test.eq("bearer", pkceTokenSet.token_type);
  test.assert(pkceTokenSet.id_token);
  test.eq("Sysop", pkceTokenSet.claims()?.sub);
}

//delete the cookeies associated with /portal1-oidc/ but not our parent portal
async function logoutRelyingParty(context: Puppeteer.BrowserContext) {
  for (const cookie of await context.cookies())
    if (cookie.name.endsWith("webharelogin-portal1-oidc"))
      await context.deleteCookie(cookie);
}

async function logoutAtIDP(context: Puppeteer.BrowserContext) {
  for (const cookie of await context.cookies())
    if (cookie.name.endsWith("webharelogin-wrdauthjs"))
      await context.deleteCookie(cookie);
}

async function consentToTestfwScope(page: Puppeteer.Page) {
  //Handle consent question triggered by asking for 'testfw'
  await page.waitForSelector('button[name="approve"][value="no"]');
  test.eq([/testfw/], await page.$$eval("form ul li", items => items.map(item => item.textContent?.trim())));
  await Promise.all([
    page.waitForNavigation(),
    page.click('button[name="approve"][value="yes"]')
  ]);
}

async function verifyLoginReturnURL() {
  const testsite = await test.getTestSiteJS();
  const oidcLandingURL = new URL("/.wh/auth/oidc", testsite.webRoot);

  { //STORY: the caller of the startLogin RPC can't choose the host to return to
    const response = await fetch(new URL("/wh_services/wrd/auth", testsite.webRoot), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 1, method: "startLogin", params: ["oidc", "TESTFW_OIDC_SP", `https://attacker.example.net${new URL(testsite.webRoot).pathname}portal1-oidc/`, {}] })
    });
    const { result } = await response.json() as { result: { url: string } };
    const session = await getServerSession("system:oauth2", new URL(result.url).searchParams.get("state")!);
    test.eq(oidcLandingURL.toString(), session?.finalreturnurl);
    test.eq(testsite.webRoot + "portal1-oidc/", (session?.user_data as { redirect: string }).redirect);
  }

  { //STORY: logins started before the upgrade to 6.2 still return to oidc.shtml
    const response = await fetch(new URL("/.wrd/endpoints/oidc.shtml?oauth2session=a%26b", testsite.webRoot), { redirect: "manual" });
    test.eq(303, response.status);
    test.eq(oidcLandingURL.href + "?oauth2session=a%26b", response.headers.get("location"));
  }

  //STORY: the landing page only accepts logins that return to its own host, and to a page that uses the provider's schema
  const schemaSP = wrd<WRDSchemaLike["wrd:testschema"]>("webhare_testsuite:oidc-sp");
  const provider = await schemaSP.find("wrdauthServer", { wrdTag: "TESTFW_OIDC_SP" });
  const client = new OAuth2Client({ metadataURL: testsite.webRoot + ".well-known/openid-configuration", additionalScopes: [], extraParams: [], clientScope: "platform:openidlogin", clientId, clientSecret });
  for (const redirect of [ //verifyAsOpenIDSP tests a login that's accepted
    testsite.webRoot.replace(new URL(testsite.webRoot).hostname, "attacker.example.net") + "portal1-oidc/",
    testsite.webRoot + "portal1/" //uses webhare_testsuite:testschema
  ]) {
    //Return to callbackUrl instead of the landing page, so we can open that one ourselves
    const authorize = await client.createAuthorizeLink(callbackUrl, { addScopes: ["openid", "email"], codeVerifier: createCodeVerifier(), userData: { redirect, provider } });
    test.assert(authorize.type === "redirect");
    const { finalurl } = await runAuthorizeFlow(authorize.url);

    const landingURL = new URL(oidcLandingURL);
    landingURL.searchParams.set("oauth2session", new URL(finalurl).searchParams.get("oauth2session")!);
    const landing = await fetch(landingURL, { redirect: "manual" });
    test.eq(403, landing.status, `Login returning to '${redirect}' should be refused`);
  }
}

async function verifyLoginMethodWithCustomLoginPage() {
  const testsite = await test.getTestSiteJS();
  const portalURL = testsite.webRoot + "portal1-oidc/customloginpage/";
  const schemaSP = wrd<WRDSchemaLike["wrd:testschema"]>("webhare_testsuite:oidc-sp");

  async function getRedirect(loginMethod?: string) {
    const response = await fetch(portalURL, {
      redirect: "manual",
      ...loginMethod !== undefined ? { method: "POST", body: new URLSearchParams({ wrdauth_loginmethod: loginMethod }) } : {}
    });
    const location = response.headers.get("location");
    test.assert(location, `Expected a redirect, got status ${response.status}`);
    return new URL(location, portalURL);
  }

  //STORY: a portal with usewrdauthloginpage sends us to its login page
  const loginPage = await getRedirect();
  test.eq("/.wrd/auth/gologin", loginPage.pathname);

  async function startsProviderLogin(tag: string) {
    const authorize = await getRedirect(`oidc:${tag}`);
    if (authorize.searchParams.get("client_id") !== clientId)
      return false;

    const session = await getServerSession("system:oauth2", authorize.searchParams.get("state")!);
    test.eq(portalURL, (session?.user_data as { redirect: string }).redirect);
    return true;
  }

  //STORY: ... but directly starts a login method posted to it
  await test.wait(() => startsProviderLogin("TESTFW_OIDC_SP")); //wait, as the portal configuration is cached

  //STORY: ... even if that method is hidden. This needs its own provider, a cached configuration might still have an existing one as visible
  const hiddenProvider = await runInWork(() => schemaSP.insert("wrdauthServer", {
    isIdp: true,
    wrdTag: "TESTFW_OIDC_SP_HIDDEN",
    wrdTitle: "OIDC self sp (hidden)",
    metadataUrl: testsite.webRoot + ".well-known/openid-configuration",
    clientId,
    clientSigning: { type: "client_secret", secret: clientSecret },
    visibility: "hidden"
  }));
  await test.wait(() => startsProviderLogin("TESTFW_OIDC_SP_HIDDEN"));
  await runInWork(() => schemaSP.delete("wrdauthServer", hiddenProvider));

  //STORY: unknown methods just get us back to the portal
  test.eq(portalURL, (await getRedirect("oidc:NOSUCHPROVIDER")).toString());
}

async function verifyAsOpenIDSP() {
  const starttest = new Date();
  const testsite = await test.getTestSiteJS();

  //Setup test sysop user
  await beginWork();
  const pwd = AuthenticationSettings.fromPasswordHash("PLAIN:pass$");
  await oidcAuthSchema.update("wrdPerson", test.getUser("sysop").wrdId, { whuserPassword: pwd });
  await commitWork();

  const context = await puppeteer!.createBrowserContext(); //separate cookie storage

  const page = await context.newPage();
  console.log("\nVisiting OIDC SP portal at", testsite.webRoot + "portal1-oidc/");
  await page.goto(testsite.webRoot + "portal1-oidc/");
  //wait for the OIDC button
  await page.waitForFunction('[...document.querySelectorAll("a,button")].find(_ => _.textContent.includes("OIDC self sp"))');
  //click the OIDC button
  using recorder = new RequestRecorder(page);
  await Promise.all([
    page.waitForNavigation(),  //wait for navigation so runWebHareLoginFlow doesn't attempt to fill the username on page
    page.evaluate('[...document.querySelectorAll("a,button")].find(_ => _.textContent.includes("OIDC self sp")).click()')
  ]);

  const authrequest = recorder.urls.find(_ => _.searchParams.get("redirect_uri"));
  test.assert(authrequest);
  test.eq("testvalue", authrequest.searchParams.get("testparam"), "Extra param must be passed to authorize URL: " + authrequest);

  await runWebHareLoginFlow(page, { password: "pass$", changePasswordTo: newPassword });
  await consentToTestfwScope(page);
  console.log("Password changed to: " + newPassword);

  { //wait for WebHare username
    const usernameNode = await page.waitForSelector("#t-usermenu:not([hidden])");
    test.eq(/portal1-oidc\/$/, page.url(), "We should be on the OIDC protected portal (and especially NOT on /portal1/ or it forgot to redirect us back");
    test.eq("Sysop McTestsuite (OIDC)", await page.evaluate(el => (el as HTMLElement | null)?.dataset.userdisplayname, usernameNode), "If (OIDC) is missing we're on the wrong portal!");
  }

  { //the login can't be redeemed again by someone else, not with the state (known to whoever started the login) nor with the URL the user landed on
    const landingUrl = recorder.urls.find(_ => _.pathname === "/.wh/auth/oidc");
    test.assert(landingUrl);
    const state = authrequest.searchParams.get("state");
    test.assert(state);
    for (const oauth2session of [state, landingUrl.searchParams.get("oauth2session")!]) {
      const replayUrl = new URL(landingUrl);
      replayUrl.searchParams.set("oauth2session", oauth2session);
      const replay = await fetch(replayUrl, { redirect: "manual" });
      test.eq(410, replay.status);
      test.eq([], replay.headers.getSetCookie().filter(_ => _.includes("webharelogin")));
    }
  }

  //verify user's lastlogin was updated
  const schemaSP = wrd<WRDSchemaLike["wrd:testschema"]>("webhare_testsuite:oidc-sp");
  const { wrdId, whuserLastlogin } = await schemaSP.query("wrdPerson").where("wrdContactEmail", "=", test.getUser("sysop").login).select(["wrdId", "whuserLastlogin"]).executeRequireExactlyOne();
  test.assert(whuserLastlogin && whuserLastlogin.epochMilliseconds > starttest.getTime(), "Last login not set by OIDC login flow");

  //and verify audit event
  const providerId = await schemaSP.find("wrdauthServer", { wrdTag: "TESTFW_OIDC_SP" });
  test.assert(providerId);
  test.eqPartial({
    entity: wrdId,
    type: "platform:login",
    clientIp: /^.+$/,
    browserTriplet: /^.+$/,
    entityLogin: "sysop@beta.webhare.net",
    impersonatedBy: null,
    data: { client: providerId }
  }, await test.getLastAuthAuditEvent(schemaSP, { type: "platform:login" }));

  //analyze the login cookies so we can verify the expiration.
  const loginCookie = (await context.cookies()).find(c => c.name.endsWith("webharelogin-portal1-oidc"));
  test.assert(loginCookie, "No login cookie found");
  test.eq(-1, loginCookie?.expires, "Should be a session cookie");
  const accessToken = decodeURIComponent(loginCookie.value).match(/ accessToken:(.+)$/)?.[1];
  test.assert(accessToken, "No access token found in login cookie");
  const cookieInfo = await (new IdentityProvider(schemaSP)).verifyAccessToken("id", accessToken);
  if ("error" in cookieInfo)
    console.error("Error verifying access token", cookieInfo);
  test.assert(!("error" in cookieInfo));
  test.assert(cookieInfo.expires, "Cookie should have an expiration date");
  console.log(cookieInfo.expires.toString());
  test.eq(2, Math.round((cookieInfo.expires.epochMilliseconds - Temporal.Now.instant().epochMilliseconds) / 86400_000), "thirdparty login should expire in 2 days");

  await logoutRelyingParty(context);  //log out of portal1-oidc, just delete cookies

  //Test GenerateLoginRequest to go straight towards TESTFW_OIDC_SP. we're stil loggedin at the IDP so we shouldn't see a login
  const portal1LoginRequest = testsite.webRoot + "portal1-oidc/wrdauthtest/?tryoidc=TESTFW_OIDC_SP";
  console.log(`portal1LoginRequest: ${portal1LoginRequest}`);
  await page.goto(portal1LoginRequest);
  test.eq(String(wrdId), await (await (await page.waitForSelector("#userid"))?.getProperty("textContent"))?.jsonValue());

  await logoutRelyingParty(context);

  //Test GenerateLoginRequest again, but now we require a prompt
  const portal1LoginRequestWithPrompt = testsite.webRoot + "portal1-oidc/wrdauthtest/?tryoidc=TESTFW_OIDC_SP&withprompt=login";
  console.log(`portal1LoginRequestWithPrompt: ${portal1LoginRequestWithPrompt}`);
  await page.goto(portal1LoginRequestWithPrompt);
  await runWebHareLoginFlow(page, { password: newPassword });
  test.eq(String(wrdId), await (await (await page.waitForSelector("#userid"))?.getProperty("textContent"))?.jsonValue());

  await logoutRelyingParty(context);
  await logoutAtIDP(context);

  //Test with prompt=none - we should NOT be logged in and not see a page
  const portal1LoginRequestSilent = testsite.webRoot + "portal1-oidc/wrdauthtest/?tryoidc=TESTFW_OIDC_SP&withprompt=none";
  console.log(`portal1LoginRequestSilent: ${portal1LoginRequestSilent}`);
  await page.goto(portal1LoginRequestSilent);
  test.eq('0', await (await (await page.waitForSelector("#userid"))?.getProperty("textContent"))?.jsonValue());

  await logoutRelyingParty(context);

  await runInWork(() => schemaSP.update("wrdPerson", wrdId, { wrdauthAccountStatus: { status: "blocked", reason: "test" } }));

  const portal1LoginRequestBlocked = testsite.webRoot + "portal1-oidc/wrdauthtest/?tryoidc=TESTFW_OIDC_SP&keep=me";
  console.log(`portal1LoginRequestBlocked: ${portal1LoginRequestBlocked}`);
  await page.goto(portal1LoginRequestBlocked);
  await runWebHareLoginFlow(page, { password: newPassword });
  test.eq(/The account has been disabled/, await (await (await page.waitForSelector("div.wh-wrdauth-extloginfailure"))?.getProperty("textContent"))?.jsonValue());
  test.eqPartial({
    entity: wrdId,
    type: "platform:login-failed",
    clientIp: /^.+$/,
    data: { code: "account-disabled", client: providerId }
  }, await test.getLastAuthAuditEvent(schemaSP, { type: "platform:login-failed" }));
  test.eq(testsite.webRoot + "portal1-oidc/wrdauthtest/?keep=me", await page.$eval(".wh-wrdauth-extloginfailure__retrybutton", el => (el as HTMLAnchorElement).href), "Retry should keep the query of the page we tried to log in to");

  //Test a user refused by isAllowedToLogin. The audit log has the actual reason
  await runInWork(() => schemaSP.update("wrdPerson", wrdId, { wrdauthAccountStatus: { status: "active" }, whuserComment: "DENYME" }));
  await page.goto(portal1LoginRequestBlocked);
  test.eq(/The account has been disabled/, await (await (await page.waitForSelector("div.wh-wrdauth-extloginfailure"))?.getProperty("textContent"))?.jsonValue());
  test.eqPartial({
    entity: wrdId,
    data: { code: "require-external-login", error: "you're DENYME", client: providerId }
  }, await test.getLastAuthAuditEvent(schemaSP, { type: "platform:login-failed" }));

  await context.close();
}

async function verifyCustomOpenIDFlow() {
  const testsite = await test.getTestSiteJS();

  //Setup test sysop user
  await beginWork();
  await oidcAuthSchema.update("wrdPerson", test.getUser("marge").wrdId, {
    whuserPassword: AuthenticationSettings.fromPasswordHash("PLAIN:marge$"),
    wrdLastName: "BLOCKME"
  });
  await oidcAuthSchema.update("wrdPerson", test.getUser("bart").wrdId, {
    whuserPassword: AuthenticationSettings.fromPasswordHash("PLAIN:bart$"),
  });
  await commitWork();

  const context = await puppeteer!.createBrowserContext(); //separate cookie storage

  const page = await context.newPage();
  console.log("\nVisiting OIDC SP portal at", testsite.webRoot + "portal1-oidc/");

  const portal1LoginRequest = testsite.webRoot + "portal1-oidc/wrdauthtest/?tryoidc=TESTFW_OIDC_SP";
  console.log(`portal1LoginRequest: ${portal1LoginRequest}`);
  await page.goto(portal1LoginRequest);

  await runWebHareLoginFlow(page, { user: "marge", password: "marge$", changePasswordTo: newPassword });
  await consentToTestfwScope(page);

  //We're blocked so this should show Login failed page
  const heading = await page.waitForSelector("h2");
  test.eq("Login failed", await page.evaluate(el => el?.textContent, heading));
  const schemaSP = wrd<WRDSchemaLike["wrd:testschema"]>("webhare_testsuite:oidc-sp");
  test.eqPartial({ type: "platform:login-failed", entity: null, data: { code: "account-disabled", error: "you're BLOCKME" } }, await test.getLastAuthAuditEvent(schemaSP, { type: "platform:login-failed" }));

  //Test NavigateInstruction now
  await runInWork(() => oidcAuthSchema.update("wrdPerson", test.getUser("marge").wrdId, { wrdLastName: "REDIRECTME" }));
  await page.goto(portal1LoginRequest);

  await test.wait(() => page.url().endsWith("/redirected-away"));

  //Test an account that can't be found
  await runInWork(() => oidcAuthSchema.update("wrdPerson", test.getUser("marge").wrdId, { wrdLastName: "UNKNOWNME" }));
  await page.goto(portal1LoginRequest);
  const unknownAccountText = await (await (await page.waitForSelector("div.wh-wrdauth-extloginfailure"))?.getProperty("textContent"))?.jsonValue();
  const unknownAccount = unknownAccountText?.match(/The account '(.+)' is unknown/)?.[1];
  test.assert(unknownAccount, `Unexpected failure text: '${unknownAccountText}'`);

  //The page should mention the same login name as the audit log
  test.eqPartial({ type: "platform:login-failed", entity: null, entityLogin: unknownAccount, clientIp: /^.+$/, data: { code: "unknown-account" } }, await test.getLastAuthAuditEvent(schemaSP, { type: "platform:login-failed" }));

  //Test a customizer returning an id that isn't an account
  await runInWork(() => oidcAuthSchema.update("wrdPerson", test.getUser("marge").wrdId, { wrdLastName: "NOACCOUNTME" }));
  await page.goto(portal1LoginRequest);
  test.eq(/The account '.+' is unknown/, await (await (await page.waitForSelector("div.wh-wrdauth-extloginfailure"))?.getProperty("textContent"))?.jsonValue());
  test.eqPartial({ type: "platform:login-failed", entity: null, data: { code: "unknown-account", error: /is not an active 'wrdPerson'/ } }, await test.getLastAuthAuditEvent(schemaSP, { type: "platform:login-failed" }));
  await runInWork(() => oidcAuthSchema.update("wrdPerson", test.getUser("marge").wrdId, { wrdLastName: "UNKNOWNME" }));

  //Test a provider that doesn't send the configured login field
  await runInWork(() => schemaSP.update("wrdauthServer", { wrdTag: "TESTFW_OIDC_SP" }, { loginField: "nosuchclaim" }));
  await page.goto(portal1LoginRequest);
  await page.waitForSelector("div.wh-wrdauth-extloginfailure");
  test.eqPartial({ type: "platform:login-failed", entity: null, data: { code: "internal-error", error: /missing expected login field 'nosuchclaim'/ } }, await test.getLastAuthAuditEvent(schemaSP, { type: "platform:login-failed" }));
  await runInWork(() => schemaSP.update("wrdauthServer", { wrdTag: "TESTFW_OIDC_SP" }, { loginField: "" }));

  await context.close();
}

async function testUserAutoCreation() {
  const testsite = await test.getTestSiteJS();

  const autocreateContext = await puppeteer!.createBrowserContext(); //separate cookie storage
  const schemaSP = wrd<"*">("webhare_testsuite:oidc-sp");
  test.eq(null, await schemaSP.find("wrdPerson", { wrdContactEmail: test.getUser("bart").login }), "User bart should not exist yet");

  const page = await autocreateContext.newPage();
  const loginRequest = testsite.webRoot + "portal1-oidc/wrdauthtest/?tryoidc=TESTFW_OIDC_SP";
  console.log(`portal1LoginRequest: ${loginRequest}`);
  await page.goto(loginRequest);

  await runWebHareLoginFlow(page, { user: "bart", password: "bart$", changePasswordTo: newPassword });
  await consentToTestfwScope(page);
  const newUser = await schemaSP.query("wrdPerson").where("wrdContactEmail", "=", test.getUser("bart").login).select(["wrdId", "wrdLastName", "whuserComment"]).executeRequireExactlyOne();
  test.eq(testsite.webRoot + "portal1-oidc/wrdauthtest/", newUser.whuserComment, "Autocreated user should have final URL in whuserComment");

  await autocreateContext.close();
}

async function verifySSOAPI() {
  //ensure password is set even if earlier test is skipped
  await runInWork(() => oidcAuthSchema.update("wrdPerson", test.getUser("bart").wrdId, {
    whuserPassword: AuthenticationSettings.fromPasswordHash("PLAIN:bart$"),
  }));

  { //Test SSO button and user data
    const context = await puppeteer!.createBrowserContext(); //separate cookie storage

    const testsite = await test.getTestSiteJS();
    const page = await context.newPage();
    const startUrl = testsite.webRoot + "portal1-oidc/wrdauthtest/";

    console.log("Doing passive SSO login on ", startUrl);
    await page.goto(startUrl);
    test.eq("0", await (await (await page.waitForSelector("#userid"))?.getProperty("textContent"))?.jsonValue());

    //Click passive SSO button
    await page.click("#ssopassivebutton");
    await test.wait(async () => {
      try {
        const result = await page.evaluate(`document.querySelector("#ssopassivestatus")?.textContent`) === "Completed passive SSO login";
        return result;
      } catch (e) { //sometimes the page is not ready yet
        return false;
      }
    });

    test.eq("0", await (await (await page.waitForSelector("#userid"))?.getProperty("textContent"))?.jsonValue());

    console.log("Doing SSO login on ", startUrl);
    await page.click("#ssobutton");
    await runWebHareLoginFlow(page, { user: "bart", password: "bart$", changePasswordTo: newPassword });

    const schemaSP = wrd<"*">("webhare_testsuite:oidc-sp");
    const targetBart = await schemaSP.query("wrdPerson").where("wrdContactEmail", "=", test.getUser("bart").login).select(["wrdId", "wrdLastName", "whuserComment"]).executeRequireExactlyOne();
    test.eq(String(targetBart.wrdId), await (await (await page.waitForSelector("#userid"))?.getProperty("textContent"))?.jsonValue());

    //Log out from this page
    await page.click(".wh-wrdauth__logout");

    await test.wait(async () => {
      try {
        const result = await page.evaluate(`document.querySelector("#userid")?.textContent`) === "0";
        return result;
      } catch (e) { //sometimes the page is not ready yet
        return false;
      }
    });

    //TODO improve these 'prompt=none with scopes' tests/scenarios. eg automatic rejection if you try to add scopes with prompt=none. Or have test_wrd_auth do those
    console.log("Doing second passive SSO login on ", startUrl);
    await page.goto(startUrl);
    await page.click("#ssopassivebutton");
    await test.wait(async () => {
      try {
        const result = await page.evaluate(`document.querySelector("#ssopassivestatus")?.textContent`) === "Completed passive SSO login";
        return result;
      } catch (e) { //sometimes the page is not ready yet
        return false;
      }
    });

    test.eq(String(targetBart.wrdId), await (await (await page.waitForSelector("#userid"))?.getProperty("textContent"))?.jsonValue());

    await context.close();
  }
}

test.runTests([
  testJoinURL,
  setupOIDC, //implies test.reset
  verifyRoutes_HSClient,
  verifyRoutes_TSClient,
  verifyOpenIDClient,
  verifyLoginReturnURL,
  verifyLoginMethodWithCustomLoginPage,
  verifyAsOpenIDSP,
  verifyCustomOpenIDFlow,
  testUserAutoCreation,
  verifySSOAPI,
]);
