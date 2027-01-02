/* Completes logins through an external OpenID provider (we're the relying party) */

import { doLoginHeaders } from "@mod-platform/js/auth/authservice";
import { claimOAuth2Login, setOAuth2InitiationLocalUser } from "@mod-platform/js/auth/oauth2-initiations";
import { writeAuthAuditEvent, type AuthAuditContext, type AuthCustomizer, type AuthEventData, type JWTPayload, type LoginDeniedInfo } from "@webhare/auth";
import { IdentityProvider, prepareLogin, verifyAllowedToLogin } from "@webhare/auth/src/identity";
import { handleOAuth2AuthorizeLanding } from "@webhare/auth/src/oauth2-client";
import { getAuthSettings, prepAuthForURL } from "@webhare/auth/src/support";
import { parseUserAgent } from "@webhare/dompack/src/browser";
import { debugFlags, type NavigateInstruction } from "@webhare/env";
import { createRedirectResponse, createWebResponse, HTTPErrorCode, HTTPSuccessCode, type WebRequest, type WebResponse } from "@webhare/router";
import { importJSObject, logDebug } from "@webhare/services";
import { runInWork } from "@webhare/whdb";
import { describeEntity, wrd, WRDSchema, type WRDSchemaLike } from "@webhare/wrd";
import type { AnyWRDSchema } from "@webhare/wrd/src/schema";

type OpenIDLogin = {
  wrdSchema: WRDSchema;
  customizer: AuthCustomizer | undefined;
  /** wrdauthServer entity */
  provider: number;
  /** Claim containing the login name */
  loginField: string;
  jwtPayload: JWTPayload;
  accessToken: string | null;
  finalURL: string;
  authAuditContext: AuthAuditContext;
};

/** Get the login name the provider sent us
    @returns The login name, empty if the provider didn't send the claim */
function getLoginName(jwtPayload: JWTPayload, loginField: string): string {
  const claim = (jwtPayload as Record<string, unknown>)[loginField];
  return claim ? String(claim) : "";
}

/** Find the user to login. Failures are written to the audit log */
async function lookupOpenIDUser(login: OpenIDLogin): Promise<number | NavigateInstruction | LoginDeniedInfo> {
  const { wrdSchema, customizer, provider, loginField, jwtPayload } = login;
  const loginName = getLoginName(jwtPayload, loginField);

  async function auditFailure(data: AuthEventData["platform:login-failed"]) {
    await runInWork(() => writeAuthAuditEvent(wrdSchema, {
      type: "platform:login-failed",
      entity: null,
      entityLogin: loginName,
      ...login.authAuditContext,
      data: { ...data, client: provider }
    }));
  }

  const authSettings = await getAuthSettings(wrdSchema);

  /** Customizers can return any id, eg. of a deleted person. Don't create tokens for those */
  async function verifyAccount(userId: number): Promise<number> {
    if (authSettings && await (wrdSchema as AnyWRDSchema).getFields(authSettings.accountType, userId, ["wrdId"], { historyMode: "active", allowMissing: true }))
      return userId;

    await auditFailure({ code: "unknown-account", error: `Entity #${userId} is not an active '${authSettings?.accountType}'` });
    return 0;
  }

  if (customizer?.processOpenIdAuth) {
    const result = await customizer.processOpenIdAuth({
      wrdSchema,
      provider,
      jwtPayload,
      finalURL: login.finalURL,
      get finalUrl() { return this.finalURL; },
      set finalUrl(value: string) { this.finalURL = value; },
      accessToken: login.accessToken,
    });
    if (result !== null) { //null means 'run normal lookup procedure'
      if (result === 0)
        await auditFailure({ code: "unknown-account" });
      else if (typeof result === "object" && "code" in result)
        await auditFailure({ code: result.code, error: result.error });
      return typeof result === "number" && result ? await verifyAccount(result) : result;
    }
  }

  if (!loginName) {
    await auditFailure({ code: "internal-error", error: `OIDC id_token missing expected login field '${loginField}'` });
    return 0;
  }

  const user = authSettings ? await new IdentityProvider(wrdSchema).lookupUser(authSettings, loginName, customizer) : null;
  if (!user) {
    await auditFailure({ code: "unknown-account" });
    return 0;
  }
  return await verifyAccount(user);
}

function redirectToFailurePage(finalURL: string, reason: string, loginName = ""): WebResponse {
  //TODO we should recover the original login request from the oauth2session so we can send the user back to the actual original login page
  const failurePage = new URL("/.wh/common/authpages/", finalURL);
  failurePage.searchParams.set("wrd_pwdaction", "oidc-failure");
  //The failure page's Retry link needs the full URL: the query may eg. have a wrdauth_logincontrol
  failurePage.searchParams.set("pathname", finalURL.substring(new URL(finalURL).origin.length + 1));
  failurePage.searchParams.set("reason", reason);
  failurePage.searchParams.set("loginname", loginName);
  return createRedirectResponse(failurePage, HTTPSuccessCode.Found);
}

/** Handles /.wh/auth/oidc, where users return to after a login started by OAuth2Client.createLoginRequest */
export async function handleOpenIDLoginLanding(req: WebRequest): Promise<WebResponse> {
  const url = new URL(req.url);
  const oauth2Session = url.searchParams.get("oauth2session") || "";
  //The result of a login can only be used once, so the URL can't be replayed
  if (!await runInWork(() => claimOAuth2Login(oauth2Session)))
    return createWebResponse("Login session expired or already used", { status: HTTPErrorCode.Gone });

  const landing = await handleOAuth2AuthorizeLanding("platform:openidlogin", oauth2Session);
  if (!landing)
    return createWebResponse("Login session expired", { status: HTTPErrorCode.Gone });

  const { redirect: finalURL, provider } = landing.userData as { redirect: string; provider: number };
  /* We always land on the host we'll return to. If this is another host, someone else is using a session id that was sent there.
     prepAuthForURL below wouldn't notice: on ports without virtual hosting any host is accepted. The scheme and port aren't
     compared, a proxy may have changed those.
     This doesn't stop a client that sends a fake Host header, only refusing unknown hosts when the login starts would */
  if (new URL(finalURL).hostname !== url.hostname)
    return createWebResponse("Invalid target", { status: HTTPErrorCode.Forbidden });

  if (!landing.tokens) //eg a 'none' prompt that failed to find a session simply redirects back to us
    return createRedirectResponse(finalURL, HTTPSuccessCode.Found);
  if (!landing.idPayload)
    throw new Error("No ID token received from OIDC provider. Was 'openid' scope passed?");

  const providerInfo = await describeEntity(provider);
  if (!providerInfo)
    throw new Error(`OpenID provider #${provider} no longer exists`);
  const providerSettings = await wrd<WRDSchemaLike["system:usermgmt"]>(providerInfo.schema).getFields("wrdauthServer", provider, ["loginField"]);
  const loginField = providerSettings.loginField || "sub";

  if (debugFlags.openid)
    logDebug("platform:oauth2-client", { step: "handleOpenIDLoginLanding", payload: landing.idPayload, userData: landing.userData });

  const prepped = await prepAuthForURL(finalURL, null);
  if ("error" in prepped)
    throw new Error(prepped.error);
  if (prepped.settings.wrdSchema !== providerInfo.schema) //a provider may only be used to log in to its own schema
    return createWebResponse("Invalid target", { status: HTTPErrorCode.Forbidden });

  const wrdSchema = new WRDSchema(prepped.settings.wrdSchema);
  const customizer = prepped.settings.customizer ? await importJSObject<AuthCustomizer>(prepped.settings.customizer) : undefined;
  const jwtPayload = landing.idPayload as JWTPayload;
  const authAuditContext: AuthAuditContext = {
    clientIp: req.clientIp,
    browserTriplet: parseUserAgent(req.headers.get("user-agent") || "")?.triplet || ""
  };

  const user = await lookupOpenIDUser({
    wrdSchema, customizer, provider, loginField, jwtPayload, finalURL, authAuditContext,
    accessToken: landing.tokens.access_token || null
  });
  if (typeof user === "object")
    return "code" in user ? redirectToFailurePage(finalURL, user.code) : createRedirectResponse(user);
  if (!user)
    return redirectToFailurePage(finalURL, "unknown-login", getLoginName(jwtPayload, loginField));

  const denied = await verifyAllowedToLogin(wrdSchema, user, req.clientIp, customizer);
  if (denied) {
    await runInWork(() => writeAuthAuditEvent(wrdSchema, {
      type: "platform:login-failed",
      entity: user,
      ...authAuditContext,
      data: { code: denied.code, error: denied.error, client: provider }
    }));
    return redirectToFailurePage(finalURL, "account-disabled"); //the failure page doesn't have a text for every code
  }

  const setAuth = await prepareLogin(prepped, user, {
    customizer,
    thirdParty: true,
    authAuditContext,
    loginProvider: provider,
    //Record who logged in, for wh auth list-oauth2-initiations and the dashboard
    onSuccess: () => setOAuth2InitiationLocalUser(oauth2Session, wrdSchema.tag, user)
  });

  const headers = new Headers;
  doLoginHeaders(setAuth, headers);
  return createRedirectResponse(finalURL, HTTPSuccessCode.Found, { headers });
}
