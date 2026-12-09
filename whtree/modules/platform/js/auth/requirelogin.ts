import { openSite } from "@webhare/whfs";
import { encryptForThisServer } from "@webhare/services";
import type { OAuth2PromptFlag } from "@webhare/auth/src/oauth2-client";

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
