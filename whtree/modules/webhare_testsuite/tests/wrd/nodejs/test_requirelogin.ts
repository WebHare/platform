import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { resolveLoginPageURL } from "@webhare/auth/src/support";
import { checkLoginRequired, type LoginRequirement } from "@mod-platform/js/auth/requirelogin";
import { getApplyTesterForObject, type WRDAuthPluginSettings } from "@webhare/whfs/src/applytester";
import { decryptForThisServer, toResourcePath } from "@webhare/services";
import { openFolder } from "@webhare/whfs";
import { loadlib } from "@webhare/harescript";
import { toSnakeCase } from "@webhare/std";

let settings: WRDAuthPluginSettings;
let webRoot: string;

async function setup() {
  await test.resetWTS({
    users: {
      sysop: { grantRights: ["system:sysop"] },
    },
    wrdSchema: "webhare_testsuite:testschema", //the schema used by the wrdauth settings of the JS test site
    schemaDefinitionResource: toResourcePath(__dirname + "/data/usermgmt_oidc.wrdschema.xml")
  });

  const testsite = await test.getTestSiteJS();
  webRoot = testsite.webRoot;
  settings = await (await getApplyTesterForObject(await openFolder(testsite.id))).getWRDAuth();
  test.eqPartial({ wrdSchema: "webhare_testsuite:testschema", loginPage: "currentsite::/portal1/" }, settings);
}

// Resolving the loginPage setting follows the HareScript wrdauth plugin's rules
async function testResolveLoginPage() {
  const testsite = await test.getTestSiteJS();
  const othersite = await test.getTestSiteHS();
  const origin = new URL(testsite.webRoot).origin;

  ////////////////////////////////////////////////////////////////
  // STORY: currentsite:: is relative to the site's webroot and always ends with a slash
  test.eq(testsite.webRoot + "portal1/", await resolveLoginPageURL("currentsite::/portal1/", testsite.webRoot));
  test.eq(testsite.webRoot + "testpages/wrdauthtest-router/", await resolveLoginPageURL("currentsite::/testpages/wrdauthtest-router", testsite.webRoot));
  test.eq(testsite.webRoot + "portal1/", await resolveLoginPageURL("currentsite::portal1", testsite.webRoot));
  test.eq(testsite.webRoot, await resolveLoginPageURL("currentsite::/", testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPageURL("currentsite::/../portal1/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: site:: points into another site
  test.eq(othersite.webRoot + "portal1/", await resolveLoginPageURL(`site::${othersite.name}/portal1/`, testsite.webRoot));
  test.eq(othersite.webRoot, await resolveLoginPageURL(`site::${othersite.name}/`, testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPageURL(`site::${othersite.name}`, testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPageURL(`site::${othersite.name}/../portal1/`, testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPageURL(`site::${othersite.name}/https://www.example.net/login/`, testsite.webRoot));
  await test.throws(/webhare_testsuite.no-such-site/, resolveLoginPageURL("site::webhare_testsuite.no-such-site/portal1/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: an absolute path is relative to the server, not the site
  test.eq(origin + "/login/", await resolveLoginPageURL("/login/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: anything else is rejected
  await test.throws(/No loginPage configured/, resolveLoginPageURL("", testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPageURL("portal1/", testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPageURL("https://www.example.net/login/", testsite.webRoot));
}

function getRedirect(result: LoginRequirement): string {
  test.assert("navigateTo" in result, "Expected a navigation");
  test.assert(result.navigateTo.type === "redirect");
  return result.navigateTo.url;
}

/** Create a wrdauth_proof as the login flow does after a login. The proof expires after validMsecs */
async function createLoginProof(entityId: number, validMsecs: number): Promise<string> {
  const pluginHelpers = loadlib("mod::wrd/lib/internal/auth/pluginhelpers.whlib");
  const proof = { type: "wrdauth", entityid: entityId, until: new Date(Date.now() + validMsecs) };
  return await pluginHelpers.EncryptForWRDSchema(await pluginHelpers.GetWRDAuthConfig(settings.wrdSchema), "wrd:authplugin.loginproof", proof) as string;
}

// checkLoginRequired sends users without a login to the login page, and cleans up after the login
async function testCheckLoginRequired() {
  const pageURL = webRoot + "testpages/requirelogin/?x=1";
  const sysopId = test.getUser("sysop").wrdId;

  ////////////////////////////////////////////////////////////////
  // STORY: Without a user, the user is sent to the login page through gologin
  const goLogin = new URL(getRedirect(await checkLoginRequired(pageURL + "&wrdauth_returned=", null, settings, webRoot)));
  test.eq(new URL(webRoot).origin + "/.wrd/auth/gologin", goLogin.origin + goLogin.pathname);

  const loginPage = new URL(goLogin.searchParams.get("url")!);
  test.eq(webRoot + "portal1/", loginPage.origin + loginPage.pathname);
  const loginControl = decryptForThisServer("wrd:authplugin.logincontroltoken", loginPage.searchParams.get("wrdauth_logincontrol")!);
  test.eqPartial({
    afterlogin: "siteredirect",
    logintypes: ["wrdauth"],
    ruleid: 0,
    returnto: pageURL,
    prompt: ""
  }, loginControl);
  test.assert(loginControl.validuntil > new Date);

  ////////////////////////////////////////////////////////////////
  // STORY: Returning from the login page without a user is an error, as we would loop
  await test.throws(/still no credentials available.*webharelogin-wrdauthjs/, checkLoginRequired(pageURL + "&wrdauth_returned=1", null, settings, webRoot));
  //gologin sends a proof if the login page saw a login. If we don't, eg. because the account is disabled, we would loop
  const freshProof = await createLoginProof(sysopId, 60_000);
  await test.throws(/still no credentials available/, checkLoginRequired(pageURL + "&wrdauth_proof=" + encodeURIComponent(freshProof), null, settings, webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: A proof left in the URL (eg. in a bookmark) has expired, so the user logs in again and returns without it
  for (const proof of [await createLoginProof(sysopId, -60_000), "abc"]) {
    const proofLogin = new URL(new URL(getRedirect(await checkLoginRequired(pageURL + "&wrdauth_proof=" + encodeURIComponent(proof), null, settings, webRoot))).searchParams.get("url")!);
    test.eq(pageURL, decryptForThisServer("wrd:authplugin.logincontroltoken", proofLogin.searchParams.get("wrdauth_logincontrol")!).returnto);
  }

  ////////////////////////////////////////////////////////////////
  // STORY: The rest of the URL is left as it is
  const rawURL = webRoot + "testpages/requirelogin/?q=a%20b&flag&path=a/b";
  const rawLogin = new URL(new URL(getRedirect(await checkLoginRequired(rawURL, null, settings, webRoot))).searchParams.get("url")!);
  test.eq(rawURL, decryptForThisServer("wrd:authplugin.logincontroltoken", rawLogin.searchParams.get("wrdauth_logincontrol")!).returnto);
  //also when login flow variables are removed from it
  const rawProofLogin = new URL(new URL(getRedirect(await checkLoginRequired(webRoot + "testpages/requirelogin/?q=a%20b&flag&wrdauth_returned=&path=a/b&wrdauth_proof=abc", null, settings, webRoot))).searchParams.get("url")!);
  test.eq(rawURL, decryptForThisServer("wrd:authplugin.logincontroltoken", rawProofLogin.searchParams.get("wrdauth_logincontrol")!).returnto);

  ////////////////////////////////////////////////////////////////
  // STORY: Without a site we can't find the login page
  await test.throws(/must be in a published site/, checkLoginRequired(pageURL, null, settings, ""));

  ////////////////////////////////////////////////////////////////
  // STORY: With a user, we get the user
  test.eq({ userId: sysopId }, await checkLoginRequired(pageURL, sysopId, settings, webRoot));
  //a logged in user doesn't need the login page, so the site isn't needed either
  test.eq({ userId: sysopId }, await checkLoginRequired(pageURL, sysopId, settings, ""));

  ////////////////////////////////////////////////////////////////
  // STORY: After returning from the login page, the login flow variables are removed from the URL
  test.eq(pageURL, getRedirect(await checkLoginRequired(pageURL + "&wrdauth_returned=1", sysopId, settings, webRoot)));
  test.eq(pageURL, getRedirect(await checkLoginRequired(pageURL + "&wrdauth_proof=abc&wrdauth_returned=1", sysopId, settings, webRoot)));
}

/** Call the HareScript entry point the way RequireLoggedInUser does, with CallJS */
async function callFromHareScript(url: string, userId: number) {
  //__WRDAuthPluginSettings_HS() passes the plugin settings with snake_case names, plus these two
  const settingsHS = { ...toSnakeCase(settings), reported_cookie_name: "", secure_request: url.startsWith("https:") };
  return await loadlib("wh::javascript.whlib").CallJS("mod::platform/js/auth/harescript.ts#requireLoggedInUser", settingsHS, url, userId, webRoot) as { userid?: number; navigateto?: { type: string; url: string } };
}

// The HareScript entry point uses the login state HareScript passes, and gives HareScript the same results as checkLoginRequired
async function testHareScriptEntryPoint() {
  const pageURL = webRoot + "testpages/requirelogin/?x=1";
  const sysopId = test.getUser("sysop").wrdId;

  ////////////////////////////////////////////////////////////////
  // STORY: Without a user, HareScript gets the navigation to the login page
  const toLogin = await callFromHareScript(pageURL, 0);
  test.eq("redirect", toLogin.navigateto?.type);
  test.eq(/\/\.wrd\/auth\/gologin\?url=/, toLogin.navigateto?.url);

  ////////////////////////////////////////////////////////////////
  // STORY: Returning without a user throws in HareScript too
  await test.throws(/still no credentials available/, callFromHareScript(pageURL + "&wrdauth_returned=1", 0));

  ////////////////////////////////////////////////////////////////
  // STORY: The user HareScript passes is used, there's no login cookie in this request
  test.eq({ userid: sysopId }, await callFromHareScript(pageURL, sysopId));

  ////////////////////////////////////////////////////////////////
  // STORY: Login flow variables are removed
  test.eq({ navigateto: { type: "redirect", url: pageURL } }, await callFromHareScript(pageURL + "&wrdauth_proof=abc", sysopId));
}

test.runTests([
  setup,
  testResolveLoginPage,
  testCheckLoginRequired,
  testHareScriptEntryPoint
]);
