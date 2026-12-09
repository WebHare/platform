import { decryptForThisServer, encryptForThisServer } from "@webhare/services";
import { resolveLoginPageURL } from "@webhare/auth/src/support";
import type { OAuth2PromptFlag } from "@webhare/auth/src/oauth2-client";
import type { WRDAuthPluginSettings } from "@webhare/whfs/src/applytester";
import type { NavigateInstruction } from "@webhare/env";
import { getSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";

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
    /** Login proof (wrdauth_proof) the login flow adds when returning to the page, see __GenerateLoginProofRedirect */
    "wrd:authplugin.loginproof": {
      /** 'wrdauth' or 'external' */
      type: string;
      entityid?: number;
      until: Date;
    };
  }
}

const logincontrolValidMsecs = 60 * 60 * 1000; // login control token is valid for 1 hour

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

  //Proofs are encrypted with the schema's domain secret, see EncryptForWRDSchema in pluginhelpers.whlib
  const { domainSecret } = await getSchemaSettings(wrd<WRDSchemaLike["system:usermgmt"]>(settings.wrdSchema), ["domainSecret"]);
  const decrypted = decryptForThisServer("wrd:authplugin.loginproof", proof, { secret: domainSecret, nullIfInvalid: true });
  return Boolean(decrypted && decrypted.until.getTime() >= Date.now());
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
    const loginPage = new URL(await resolveLoginPageURL(settings.loginPage || "", siteWebRoot));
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
