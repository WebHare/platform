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
