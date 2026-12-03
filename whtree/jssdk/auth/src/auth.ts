import type { LoginErrorCode } from "./shared";
import type { PasswordCheck } from "./passwords";

// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/auth" {
}

/** Type for wrdauthAccountStatus fields */
export type WRDAuthAccountStatus = {
  status: "active" | "inactive" | "blocked";
  since?: Temporal.Instant;
} & ({
  status: "active" | "inactive";
} | {
  status: "blocked";
  /* Reason for the block */
  reason: string;
});

/** Auth audit log event formats */
export interface AuthEventData {
  "platform:login": { tokenHash: string; tokenId: number; scopes?: string[] };
  "platform:login-failed": {
    code: LoginErrorCode;
    client?: number;
    error?: string;
  };
  "platform:logout": { tokenHash: string; tokenId: number };
  "platform:apikey": { tokenHash: string; tokenId: number; scopes?: string[]; resource?: string };
  "platform:accountstatus": { oldStatus?: WRDAuthAccountStatus | null; newStatus: WRDAuthAccountStatus | null };
  "platform:insufficient-security": { failedChecks: PasswordCheck[]; badPasswordTime: Temporal.Instant | null };
  "platform:resetpassword": void;
  "platform:resetpassword-failed": {
    code: "unknown-account";
  };
  "platform:secondfactor.challenge": { challenge: string };
  "platform:secondfactor.ok": { code: string };
  "platform:secondfactor.failed": { failurecode: string };
  /** Two-factor authentication was disabled for the user by an administrator */
  "platform:secondfactor.disabled": void;
  "platform:testuser-created": { rights: string[]; roles: string[]; expires: Temporal.Instant };
  /** A user was created by an administrator, in the user management application or using `wh user add`. The unit and rights
      are only logged by `wh user add` */
  "platform:createuser": { unit?: number | null; rights?: string[] };
  //FIXME old style, remove
  "wrd:loginbyid:ok": void;
}

export { createFirstPartyToken, listTokens, deleteToken, getToken, updateToken, prepareFrontendLogin } from "./identity";
export type { FirstPartyToken } from "./identity";

export { getOpenIDMetadataURL, getOpenIDIssuer } from "@mod-platform/js/auth/openid";
export { registerOAuthApplication, enableOpenIDServer, initializeIssuer } from "./oauth2";
export type { RelyingPartyConfig as ClientConfig, RelyingProviderInit as ServiceProviderInit } from "./oauth2";

export { getDefaultOAuth2RedirectURL, createOAuth2Client, handleOAuth2AuthorizeLanding, fetchUserInfo } from "./oauth2-client";
export type { OAuth2LoginRequestOptions, OAuth2AuthorizeRequestOptions, ClientSigning } from "./oauth2-client";

//export all the types needed to implement a AuthCustomizer
export type { LoginDeniedInfo, AuthCustomizer, OpenIdAuthenticationParameters, JWTPayload, LookupUsernameParameters, IsAllowedToLoginParameters, OpenIdRequestParameters, FrontendRequestParameters, FrontendUserInfoParameters, ReportedUserInfo } from "./customizer";

export type { LoginErrorCode as LoginErrorCodes } from "./shared";

export { writeAuthAuditEvent, getAuditContext, updateAuditContext, getAuditEvents } from "./audit";
export type { AuthAuditEvent, AuthAuditContext } from "./audit";

export { getRequestUser } from "./authfrontend";

export type { AuthorizationInterface, GlobalRight, TargettedRight } from "./userrights";
export { getAuthorizationInterface, getAuthorizationUser, getAuthorizationUsers } from "./userrights";

export type { WRDAuthLoginSettings } from "./support";
