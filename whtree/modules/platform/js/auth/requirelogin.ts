import { openSite } from "@webhare/whfs";
import { encryptForThisServer } from "@webhare/services";
import type { OAuth2PromptFlag } from "@webhare/auth/src/oauth2-client";
import type { WRDAuthPluginSettings } from "@webhare/whfs/src/applytester";
import type { NavigateInstruction } from "@webhare/env";
import { loadlib } from "@webhare/harescript";

declare module "@webhare/services" {
  interface ServerEncryptionScopes {
    "wrd:authplugin.logincontroltoken": {
      afterlogin: string;
      /** Expected logintypes, eg 'wrdauth' or 'external' */
      logintypes: string[];
      ruleid: number;
      returnto: string;
      validuntil: Date;
      prompt: OAuth2PromptFlag;
    };
  }
}

const logincontrolValidMsecs = 60 * 60 * 1000; // login control token is valid for 1 hour

/** Joins a path to a URL, eliminating any double slash (similar to NodeJS path.join)
 * @param baseurl - URL to join to
 * @param path - Path to join. May not contain '.' or '..' segments in the path
 * @returns Joined URL, with a single slash between both parts
*/
export function joinURL(baseurl: string, path: string) {
  const pathtoks = path.match(/([^?#]*)(.*)/)!; //this will always return something
  if (pathtoks[1].match(/(\/\/)|:/))
    throw new Error(`Invalid path to merge with: ${path}`);
  //look for any . or .. path segments
  if (("/" + path + "/").match(/\/\.\.?\//))
    throw new Error(`Invalid path to merge with: ${path}`);

  if (baseurl.endsWith("/"))
    baseurl = baseurl.substring(0, baseurl.length - 1);
  return baseurl + (path.startsWith("/") ? path : "/" + path);
}

/** Resolve the loginPage setting of a wrdauth configuration to an absolute URL. Follows the rules of the HareScript
 * wrdauth plugin (ParseRelativePath and __RedirectToLogin):
 * - `currentsite::<path>`: path inside the current site, a trailing slash is added
 * - `site::<sitename>/<path>`: path inside another site
 * - `/<path>`: path on the server hosting the current site
 * @param loginPage - The loginPage setting
 * @param siteWebRoot - Webroot of the site the wrdauth configuration applies to
 * @returns Absolute URL of the login page
 */
export async function resolveLoginPage(loginPage: string, siteWebRoot: string): Promise<string> {
  if (!loginPage)
    throw new Error(`No loginPage configured`);

  if (loginPage.startsWith("currentsite::")) {
    const url = joinURL(siteWebRoot, loginPage.substring(13));
    return url.endsWith("/") ? url : url + "/";
  }

  if (loginPage.startsWith("site::")) {
    const targeted = loginPage.match(/^site::([^/]+)\/(.*)$/);
    if (!targeted)
      throw new Error(`Invalid loginPage '${loginPage}'`);

    const site = await openSite(targeted[1]);
    if (!site.webRoot)
      throw new Error(`loginPage '${loginPage}' is not on a published website`);

    return joinURL(site.webRoot, targeted[2]);
  }

  if (loginPage.startsWith("/"))
    return new URL(loginPage, siteWebRoot).href;

  throw new Error(`Invalid loginPage '${loginPage}'`);
}

/** Create the token for the wrdauth_logincontrol variable of a login page. It tells the login page to accept a WRD login
 * and to return to the specified URL afterwards. See __GenerateAccessRuleLoginControlToken in webdesignplugin.whlib
 * @param returnTo - URL to return to after logging in
 * @param prompt - Prompt mode. With "" or "none", a user who is already logged in returns immediately
 * @returns Encrypted login control token
 */
export function createLoginControlToken(returnTo: string, prompt: OAuth2PromptFlag = ""): string {
  return encryptForThisServer("wrd:authplugin.logincontroltoken", {
    afterlogin: "siteredirect",
    logintypes: ["wrdauth"],
    ruleid: 0,
    returnto: returnTo,
    prompt,
    validuntil: new Date(Date.now() + logincontrolValidMsecs)
  });
}

/** Result of checkLoginRequired: the logged in user, or where to send the user first */
export type LoginRequirement = { userId: number } | { navigateTo: NavigateInstruction };

/** Variables the login flow adds to the URL of the page that required the login */
const loginReturnVariables = ["wrdauth_returned", "wrdauth_proof"];

/** Check whether a wrdauth_proof is one the login flow just issued. A proof that is left in a URL (eg. in a bookmark or a
 * shared link) has expired, as a proof is only valid for a minute
 * @param settings - wrdauth settings of the page
 * @param proof - Value of wrdauth_proof
 * @returns True if the proof is valid and hasn't expired yet
 */
async function isFreshLoginProof(settings: WRDAuthPluginSettings, proof: string): Promise<boolean> {
  if (!proof || !settings.wrdSchema)
    return false;

  //Login proofs use the legacy Blowfish encryption, which only HareScript supports
  //TODO move the proof decryption to TypeScript, so HareScript pages don't need a HS -> CallJS -> HS roundtrip for any proof a visitor puts in the URL
  const pluginHelpers = loadlib("mod::wrd/lib/internal/auth/pluginhelpers.whlib");
  const decrypted = await pluginHelpers.DecryptWRDAuthData(await pluginHelpers.GetWRDAuthConfig(settings.wrdSchema), proof, "") as { until?: Date } | null;
  return Boolean(decrypted?.until && decrypted.until.getTime() >= Date.now());
}

/** Remove variables from a URL. Leaves the rest of the query string as it is, as URLSearchParams would reencode it */
function removeURLVariables(url: URL, names: string[]) {
  if (!url.search)
    return;

  const kept = url.search.substring(1).split("&").filter(part => {
    try {
      return !names.includes(decodeURIComponent(part.split("=")[0].replaceAll("+", " ")));
    } catch { //not a valid encoding, so not one of our variables
      return true;
    }
  });
  url.search = kept.length ? "?" + kept.join("&") : "";
}

/** Check whether a user is logged in on a page that requires a login, and where to send them if not. This implements
 * RequireLoggedInUser of the wrdauth plugin for both TypeScript and HareScript
 * @param pageURL - URL of the page
 * @param userId - The logged in user according to the wrdauth plugin, null if none
 * @param settings - wrdauth settings of the page
 * @param siteWebRoot - Webroot of the site of the page, used to resolve the loginPage setting
 * @returns The id of the logged in user, or a navigation to the login page or to a cleaned up version of the URL
 */
export async function checkLoginRequired(pageURL: string, userId: number | null, settings: WRDAuthPluginSettings, siteWebRoot: string): Promise<LoginRequirement> {
  const url = new URL(pageURL);
  if (!userId) {
    if (!siteWebRoot)
      throw new Error(`A page that requires a login must be in a published site`);

    /* The login flow sends the user back with wrdauth_returned or (from gologin, if the login page saw a login)
       wrdauth_proof. If we still don't see a login (eg. because the account is disabled), redirecting to the login page
       again would loop. A proof that has expired was left in the URL, so the user can log in again */
    if (["true", "1", "0", "loggedin"].includes(url.searchParams.get("wrdauth_returned") || "")
      || await isFreshLoginProof(settings, url.searchParams.get("wrdauth_proof") || ""))
      throw new Error(`Returned to the page requiring a login but still no credentials available (expected cookie: '${settings.cookieName}')`);

    removeURLVariables(url, loginReturnVariables);
    const loginPage = new URL(await resolveLoginPage(settings.loginPage || "", siteWebRoot));
    loginPage.searchParams.set("wrdauth_logincontrol", createLoginControlToken(url.toString()));

    /* Go through gologin to get rid of login cookies that don't make sense, and to prevent login loops if they exist but the
       login cookie doesn't */
    const goLogin = new URL("/.wrd/auth/gologin", loginPage);
    goLogin.searchParams.set("url", loginPage.toString());
    return { navigateTo: { type: "redirect", url: goLogin.toString() } };
  }

  if (loginReturnVariables.some(name => url.searchParams.get(name))) {
    removeURLVariables(url, loginReturnVariables);
    return { navigateTo: { type: "redirect", url: url.toString() } };
  }

  return { userId };
}
