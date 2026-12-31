import type { SchemaTypeDefinition } from "@webhare/wrd/src/types";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { verifyJWT, type JWKS } from "./identity";
import type { AnyWRDSchema, WRDEntityMatch, WRDSchema, WRDSchemaLike, WRDSchemaType } from "@webhare/wrd";
import { encodeString, pick, throwError, toCamelCase, toSnakeCase, type ToSnakeCase } from "@webhare/std";
import { debugFlags, type NavigateInstruction } from "@webhare/env";
import { backendConfig, closeServerSession, createServerSession, getServerSession, logDebug, logNotice, subscribe, type SessionScopes } from "@webhare/services";
import type { GrantTypesSupported, OAuth2Tokens, OpenIdConfiguration, ResponseModesScopes, ResponseType } from "./types";
import { runInWork } from "@webhare/whdb/src/impl";
import * as crypto from "node:crypto";
import type { WebRequestInfo, WebResponseInfo } from "@mod-system/js/internal/types";
import { newWebRequestFromInfo } from "@webhare/router/src/request";
import { createRedirectResponse, createWebResponse, type WebRequest, type WebResponse } from "@webhare/router";
import type { JWTPayload } from "./customizer";

declare module "@webhare/services" {
  interface SessionScopes {
    "system:oauth2": { //Shared with HareScript oauth2 code. Updated by HS so keep every key lowercased
      finalreturnurl: string;
      code_verifier: string;
      redirect_uri?: string;
      requeststart: Date;
      client_scope?: string; //optional as not set or validated yet by HS
      metadata_url?: string; //optional as not set or validated yet by HS
      user_data?: Record<string, unknown>; //optional as not set or validated yet by HS
      oauthconfig: {
        clientid: string;
        clientsecret: string;
        clientsigning: ToSnakeCase<ClientSigning> | null;
        redirecturl: string;
        authorizeurl: string;
        authtokenurl: string;
        extra_params: Array<{ param: string; value: string }>;
      };
      tokeninfo?: OAuth2Tokens;
      /** Set if the authorization or token request failed */
      error?: { error: string; error_description: string | null };
      /** Login name of the local user this authorization was completed for, if the caller recorded it */
      local_user?: string;
      /** Scopes requested from the authorization server (not set by HS) */
      scopes?: string[];
      /** WRD schema of the client's wrdauthServer, if known (not set by HS) */
      wrd_schema?: string;
      /** Set once a login used this session, see claimOAuth2Login (not set by HS) */
      redeemed?: boolean;
    };
  }
}

/** Error from an OAuth2 authorization, see RFC 6749 sections 4.1.2.1 and 5.2 */
export interface OAuth2AuthorizeError {
  /** Error code, eg 'access_denied'. 'token_request_failed' if the token request failed without a proper OAuth2 error response */
  error: string;
  /** Human readable description, if provided */
  errorDescription: string | null;
}

export type OAuth2PromptFlag = "" | "login" | "none" | "consent" | "select_account";

export interface OAuth2LoginRequestOptions {
  prompt?: OAuth2PromptFlag;
  addScopes?: string[];
  /** Enable to receive a 'raw' landing on the returnto url. Handle the landing using handleOAuth2AuthorizeLanding */
  rawLanding?: boolean;
}

export interface OAuth2AuthorizeRequestOptions extends OAuth2LoginRequestOptions {
  login?: boolean;
  codeVerifier?: string;
  userData?: Record<string, unknown>;
  clientScope?: string;
  responseMode?: ResponseModesScopes;
}

/** Stores a client secret configuration */
export type ClientSigning = {
  /** Type */
  type: "client_secret";
  /** The actual secret given by the server */
  secret: string;
  /** Secret ID (provided by Microsoft) */
  secretId?: string;
} | {
  /** Type */
  type: "private_key_jwt";
  /** Private key */
  privateKey: string;
  /** JWT Token values to use */
  jwtParams: JWTPayload;
  /** Key ID (provided by the server) */
  keyId: string;
  /** Algorithm to use */
  algorithm: "ES256";
};

interface OIDCMetadata {
  config: OpenIdConfiguration;
  expires: number; //Date
  jwks?: JWKS;
}

/** How long the user has to complete the authorization, and how long we keep its result for listOAuth2Initiations */
const oauth2SessionExpiry = "PT90M";

let crudeMetadataCache: Record<string, OIDCMetadata> | undefined;

export function getDefaultOAuth2RedirectURL() {
  return backendConfig.backendURL + ".wh/common/oauth2/";
}

function createCodeChallenge(verifier: string, method: "plain" | "S256"): string {
  switch (method) {
    case "plain": {
      return verifier;
    }
    case "S256": {
      return crypto.createHash("sha256").update(verifier).digest().toString('base64url');
    }
    default: {

      throw new Error(`Invalid code challenge method '${method}', allowed are 'plain' or 'S256`);
    }
  }
}

async function getOpenIDConnectMetadata(metadataurl: string) {
  if (!crudeMetadataCache) { //initialize the cache
    crudeMetadataCache = {};
    //poor man's adhoc cache
    await subscribe("system:internal.clearopenidcaches", () => crudeMetadataCache = {});
  }

  if (crudeMetadataCache[metadataurl]?.expires > Date.now()) //still good
    return crudeMetadataCache[metadataurl];

  try {
    const timeout = AbortSignal.timeout(5000);
    const metadata: OIDCMetadata = {
      config: await (await fetch(metadataurl, { signal: timeout })).json(),
      expires: Date.now() + 15 * 60_000 //15 minutes
    };

    if (metadata.config.jwks_uri) {
      const jwksResponse: JWKS = await (await fetch(metadata.config.jwks_uri, { signal: timeout })).json();
      metadata.jwks = jwksResponse;
    }

    crudeMetadataCache[metadataurl] = metadata;
    return metadata;
  } catch (error) {
    throw new Error(`Failed to fetch OpenID Connect metadata from ${metadataurl}`, { cause: error });
  }
}

type OAuth2ClientInfo = {
  metadataURL: string;
  /** WRD Schema tag or other identifier to bind responses to the application */
  clientScope: string;
  redirectURL?: string;
  clientId: string;
  /** Holds string based secret */
  clientSecret?: string;
  /** Holds client signing information, will replace clientSecret in the future */
  clientSigning?: ClientSigning;
  additionalScopes: string[];
  /** WRD schema containing the wrdauthServer (clientWrdId) */
  wrdSchema?: string;
  clientWrdId?: number;
  extraParams: Array<{ param: string; value: string }>;
};

export class OAuth2Client {
  clientinfo: OAuth2ClientInfo;

  constructor(clientinfo: OAuth2ClientInfo) {
    this.clientinfo = clientinfo;
  }

  /** Create an OpenID login request
   * @param redirectTo - Absolute URL to redirect to after login
   * @param options - Options for the authorize request
   */
  async createLoginRequest(redirectTo: string, options?: OAuth2LoginRequestOptions): Promise<NavigateInstruction> {
    /* Store the URL as we (and browsers) parse it. HareScript's UnpackURL sees another host in eg. 'https://a.example\@b.example/',
       so the landing would look up the login for b.example after we sent the user (and the session id) to a.example */
    redirectTo = new URL(redirectTo).toString();
    const finalurl = options?.rawLanding ? redirectTo : new URL("/.wrd/endpoints/oidc.shtml", redirectTo).toString();

    return await this.createAuthorizeLink(finalurl, {
      ...options,
      // One scope for all logins should be enough, we'll still verify the provider
      clientScope: "platform:openidlogin",
      addScopes: [...options?.addScopes || [], "openid"],
      userData: {
        redirect: redirectTo,
        //TODO we shouldn't need a clientWrdId? isn't all the info stored in the session? or better, actually avoid storing all that provider metadata (eg clientsecret) in the session...
        provider: this.clientinfo.clientWrdId || throwError("OAuth2Client was not initialized with a clientWrdId")
      }
    });
  }

  /** Create a redirect instruction that starts the OAuth2 authorization flow.
   * @param finalurl - Absolute URL to visit after the OAuth2 landing page exchanges the authorization code for tokens.
   * Receives an `oauth2session` query parameter; pass it to handleOAuth2AuthorizeLanding to retrieve the result.
   * This is not the redirect URI registered with the provider, and the session id is not the `state` sent to the provider.
   * @param options - Optional authorization request settings.
   * @param options.prompt - Provider prompt behavior, such as `login`, `consent`, or `none`.
   * @param options.addScopes - Scopes to request in addition to the client's configured scopes.
   * @param options.codeVerifier - PKCE verifier; enables an S256 challenge and is reused during token exchange.
   * @param options.userData - Application data to return from handleOAuth2AuthorizeLanding.
   * @param options.clientScope - Scope binding checked by handleOAuth2AuthorizeLanding; defaults to the client's scope.
   * @param options.responseMode - Provider response mode; defaults to `form_post` when advertised, otherwise the provider's default.
   */
  async createAuthorizeLink(finalurl: string, options?: OAuth2AuthorizeRequestOptions): Promise<NavigateInstruction> {
    const metadata = await getOpenIDConnectMetadata(this.clientinfo.metadataURL);
    const redirecturl = this.clientinfo.redirectURL || getDefaultOAuth2RedirectURL();
    const authorizeurl = metadata.config.authorization_endpoint ?? throwError(`Authentication server at ${this.clientinfo.metadataURL} has no authorization_endpoint`);

    //TODO avoid storing this all in webserver sessions, WRD clientid should often suffice. And link that up to JWT caching for apple logins
    const state: SessionScopes["system:oauth2"] = {
      finalreturnurl: finalurl.toString(),
      code_verifier: options?.codeVerifier || '',
      requeststart: new Date,
      client_scope: options?.clientScope || this.clientinfo.clientScope,
      metadata_url: this.clientinfo.metadataURL,
      user_data: options?.userData ? toSnakeCase(options?.userData) : undefined,
      oauthconfig: {
        clientid: this.clientinfo.clientId,
        clientsecret: this.clientinfo.clientSecret || '',
        clientsigning: this.clientinfo.clientSigning ? toSnakeCase(this.clientinfo.clientSigning) : null,
        extra_params: this.clientinfo.extraParams,
        redirecturl,
        authorizeurl,
        authtokenurl: metadata.config.token_endpoint ?? throwError(`Authentication server at ${this.clientinfo.metadataURL} has no token_endpoint`),
      }
    };

    const scopes: string[] = [...this.clientinfo.additionalScopes]; //copy, don't modify the client's configuration
    if (options?.addScopes)
      for (const s of options.addScopes) {
        if (!scopes.includes(s))
          scopes.push(s);
      }
    state.scopes = scopes;
    if (this.clientinfo.wrdSchema)
      state.wrd_schema = this.clientinfo.wrdSchema;

    const session = await runInWork(() => createServerSession("system:oauth2", state, { expires: oauth2SessionExpiry }));
    const authurl = new URL(authorizeurl);
    authurl.searchParams.set("state", session);
    authurl.searchParams.set("client_id", this.clientinfo.clientId);
    authurl.searchParams.set("response_type", "code");
    if (options?.responseMode)
      authurl.searchParams.set("response_mode", options.responseMode);
    else if (metadata.config.response_modes_supported?.includes("form_post")) {
      /* Prefer responseMode: form_post if available and the client can actually navigate (eg. not a SPA).
         Safer becauser it keeps tokens off the URL but it does require a client that can navigate. but as we're going
         to return a NavigateInstruction anyway, that should be fine */
      authurl.searchParams.set("response_mode", "form_post");
    }
    authurl.searchParams.set("scope", scopes.join(" "));
    authurl.searchParams.set("redirect_uri", redirecturl);
    if (options?.prompt)
      authurl.searchParams.set("prompt", options.prompt);

    authurl.searchParams.set("access_type", "online"); //FIXME should have an option?
    if (options?.codeVerifier) {
      authurl.searchParams.set("code_challenge", createCodeChallenge(options.codeVerifier, "S256"));
      authurl.searchParams.set("code_challenge_method", "S256");
    }
    for (const addVar of state.oauthconfig.extra_params)
      authurl.searchParams.set(addVar.param, addVar.value);

    if (debugFlags.openid)
      logDebug("platform:oauth2-client", {
        step: "createAuthorizeLink",
        clientId: this.clientinfo.clientId,
        metadataURL: this.clientinfo.metadataURL,
        authURLOrigin: authurl.origin,
        redirectURLOrigin: URL.parse(redirecturl)?.origin,
        returnURLOrigin: URL.parse(finalurl)?.origin
      });

    return { type: "redirect", url: authurl.toString() };
  }
}

export async function createOAuth2Client<S extends SchemaTypeDefinition>(wrdSchemaIn: WRDSchemaType<S>, server: WRDEntityMatch<"system:usermgmt", "wrdauthServer">) {
  const wrdSchema = wrdSchemaIn as unknown as WRDSchema<WRDSchemaLike["system:usermgmt"]>; //TODO better schema type but at least this one has the OIDC Client
  const spData = await wrdSchema.getFields("wrdauthServer", server, ["wrdId", "metadataUrl", "clientId", "additionalScopes", "redirectUri", "clientSigning", "extraParams"]);

  return new OAuth2Client({
    metadataURL: spData.metadataUrl,
    clientScope: wrdSchema.tag,
    redirectURL: spData.redirectUri,
    clientId: spData.clientId,
    clientSigning: spData.clientSigning || undefined,
    additionalScopes: spData.additionalScopes.split(" ").map(s => s.trim()).filter(s => s),
    wrdSchema: wrdSchema.tag,
    clientWrdId: spData.wrdId,
    extraParams: spData.extraParams
  });
}

/** Handle a landing from createAuthorizeLink.
 * @param clientScope - WRD Schema tag or other identifier to bind responses to the application as specified when creating the OAuth2Client
 * @param oauth2Session - OAuth2 session id (take from the URL searchParameter)   */
export async function handleOAuth2AuthorizeLanding(clientScope: string, oauth2Session: string): Promise<{
  tokens?: OAuth2Tokens;
  expires?: Temporal.Instant;
  idPayload?: JwtPayload;
  userData?: Record<string, unknown>;
  /** Set if the authorization failed (eg. the user denied consent) or the tokens could not be retrieved */
  error?: OAuth2AuthorizeError;
} | null> {
  const sessdata = await getServerSession("system:oauth2", oauth2Session);
  if (debugFlags.openid)
    logDebug("platform:oauth2-client", {
      step: "handleOAuth2AuthorizeLanding",
      clientScope,
      hasSession: Boolean(sessdata),
      hasTokens: Boolean(sessdata?.tokeninfo)
    });

  if (!sessdata || sessdata.client_scope !== clientScope)
    return null; //expired or invalid sessions

  let idPayload: JwtPayload | undefined;
  if (sessdata?.tokeninfo?.id_token) {
    const decoded = jwt.decode(sessdata.tokeninfo.id_token, { complete: true });
    const metadata = await getOpenIDConnectMetadata(sessdata.metadata_url || throwError("No metadata_url in oauth2 session"));
    const matchKey = metadata.jwks?.keys.find(k => k.kid === decoded?.header.kid);
    if (!matchKey)
      throw new Error(`Unable to find key '${decoded?.header.kid}' in the authentication server's JWKS`);

    let verifyIssuer = metadata.config.issuer;

    if (verifyIssuer === "https://login.microsoftonline.com/{tenantid}/v2.0" && typeof decoded?.payload === "object" && decoded.payload.tid) {
      /* https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens#validate-tokens
         Instead of expecting the issuer claim in the token to exactly match the issuer value from metadata,
          the application should replace the {tenantid} value in the issuer metadata with the tenant id that
          is the target of the current request, and then check the exact match.
      */
      verifyIssuer = verifyIssuer.replace("{tenantid}", decoded.payload.tid);
    }

    idPayload = await verifyJWT(matchKey, verifyIssuer, sessdata.tokeninfo.id_token, { audience: sessdata.oauthconfig.clientid });
  }

  return {
    tokens: sessdata.tokeninfo || undefined,
    userData: sessdata.user_data ? toCamelCase(sessdata.user_data) : undefined,
    idPayload,
    expires: sessdata.tokeninfo?.expires_in ? Temporal.Instant.fromEpochMilliseconds(sessdata.requeststart.getTime()).add({ seconds: sessdata.tokeninfo.expires_in }) : undefined,
    ...sessdata.error ? { error: { error: sessdata.error.error, errorDescription: sessdata.error.error_description } } : {}
  };
}

function createError(text: string) {
  return createWebResponse(`<html><body>${encodeString(text, "html")}</body></html>`, { status: 400, headers: { "content-type": "text/html; charset=utf-8" } });
}

export async function handleOAuth2LandingPage_HS(reqInfo: WebRequestInfo): Promise<WebResponseInfo> {
  return (await handleOAuth2LandingPage(await newWebRequestFromInfo(reqInfo))).asWebResponseInfo();
}

async function getParams(req: WebRequest) {
  const params = {
    state: null as string | null,
    code: null as string | null,
    error: null as string | null,
    error_description: null as string | null
  };

  const props = ['state', 'code', 'error', 'error_description'] as const;
  if (req.method === "POST") {
    const data = await req.formData();
    for (const prop of props) {
      const val = data.get(prop);
      if (typeof val === "string")
        params[prop] = val;
    }
  } else {
    const url = new URL(req.url.toString());
    for (const prop of props) {
      params[prop] = url.searchParams.get(prop);
    }
  }
  return params;
}

function buildClientSecret(signing: ClientSigning): string {
  if (signing.type === "client_secret")
    return signing.secret;
  if (signing.type === "private_key_jwt") {
    const now = Math.floor(Date.now() / 1000);
    const clientSecret = jwt.sign(
      {
        ...signing.jwtParams,
        iat: now,
        nbf: now - 600, // tolerate 10 minutes clock skew
        exp: now + 86_400 + 600, // max 1 day plus 10 minutes tolerance
      },
      signing.privateKey,
      {
        algorithm: signing.algorithm,
        keyid: signing.keyId,
      }
    );
    return clientSecret;
  }
  throw new Error("Invalid client signing configuration: " + (signing satisfies never as ClientSigning).type);
}

export async function handleOAuth2LandingPage(req: WebRequest): Promise<WebResponse> {
  const { state, code, error, error_description } = await getParams(req);
  if (!state)
    return createError("Missing state or code parameters");
  const sessdata = await getServerSession("system:oauth2", state);
  if (!sessdata)
    return createError("Session has expired");
  /* A session with a result is an oauth2session we handed out below, not a state. Accepting it would allow extending the
     lifetime of its tokens or overwriting its result. HareScript starts with tokeninfo set to null, so test for truthiness */
  if (sessdata.tokeninfo || sessdata.error)
    return createError("This authorization has already been completed");

  if (error || error_description) {
    logNotice("error", "Error from oauth2 redirect", { data: { error, error_description } });
    //Record the error so handleOAuth2AuthorizeLanding can report it
    sessdata.error = { error: error || "unknown_error", error_description: error_description || null };
  } else if (code) {
    const tokenRequest = new URLSearchParams;
    tokenRequest.set("code", code);
    tokenRequest.set("client_id", sessdata.oauthconfig.clientid);
    //TODO cache the clientsecret for re-use, at least if we know the clientid and can listen for changes
    if (sessdata.oauthconfig.clientsigning)
      tokenRequest.set("client_secret", buildClientSecret(toCamelCase(sessdata.oauthconfig.clientsigning)));
    else if (sessdata.oauthconfig.clientsecret)
      tokenRequest.set("client_secret", sessdata.oauthconfig.clientsecret);
    else
      throw new Error("No client secret or signing method available for oauth2 token request");

    tokenRequest.set("redirect_uri", sessdata.redirect_uri || sessdata.oauthconfig.redirecturl);
    tokenRequest.set("grant_type", "authorization_code");
    if (sessdata.code_verifier)
      tokenRequest.set("code_verifier", sessdata.code_verifier);

    const res = await fetch(sessdata.oauthconfig.authtokenurl, {
      method: "POST",
      body: tokenRequest,
    });
    if (!res.ok) {
      /* Still return to the caller, so it learns about the failure instead of waiting for a result that never comes.
         RFC 6749 5.2 error responses are JSON with error/error_description, but don't count on getting one */
      const body = await res.text();
      let tokenError: { error?: unknown; error_description?: unknown } = {};
      try {
        tokenError = JSON.parse(body);
      } catch (ignore) {
      }
      logNotice("error", "Error retrieving tokens", { data: { status: res.status, body: body.substring(0, 4000) } });
      sessdata.error = {
        error: typeof tokenError.error === "string" && tokenError.error ? tokenError.error : "token_request_failed",
        error_description: typeof tokenError.error_description === "string" && tokenError.error_description ? tokenError.error_description : `Token request failed with HTTP ${res.status}`
      };
    } else {
      sessdata.tokeninfo = pick(await res.json(), ["access_token", "refresh_token", "expires_in", "token_type", "id_token"]) as OAuth2Tokens;
    }
  }

  /* Never hand out the result under the original state. Whoever started the authorization knows the state, but may have sent
     the authorize link to someone else. They could then use the state to pick up that user's tokens or login. Only the browser
     that completed the authorization gets to see the new session id */
  const landingSession = await runInWork(async () => {
    await closeServerSession(state);
    return await createServerSession("system:oauth2", sessdata, { expires: oauth2SessionExpiry });
  });

  const gotoUrl = new URL(sessdata.finalreturnurl);
  gotoUrl.searchParams.set("oauth2session", landingSession);
  return createRedirectResponse(gotoUrl.toString());
}

/** Get user details from the userinfo endpoint
 * @param wrdSchema - WRD Schema containing the provider
 * @param server - Provider entity ID or field-value match
 * @param accessToken - Access token to use for the userinfo request
*/
export async function fetchUserInfo(wrdSchema: AnyWRDSchema, server: WRDEntityMatch<"system:usermgmt", "wrdauthServer">, accessToken: string) {
  const spData = await wrdSchema.getFields("wrdauthServer", server, ["metadataUrl"]);
  const providerInfo = await getOpenIDConnectMetadata(spData.metadataUrl);
  if (!providerInfo.config.userinfo_endpoint)
    throw new Error(`Authentication server at ${spData.metadataUrl} has no userinfo_endpoint, can't fetch user info`);

  const res = await fetch(providerInfo.config.userinfo_endpoint, {
    headers: {
      "Authorization": `Bearer ${accessToken}`
    }
  });
  if (!res.ok)
    throw new Error(`Error retrieving userinfo`);

  return await res.json();
}

export type DynamicClientRegistrationParameters = {
  client_name: string;
  redirect_uris: string[];
  grant_types?: GrantTypesSupported[];
  response_types?: ResponseType[];
};

/** Find the authorization server metadata for a service root. Tries OAuth 2.0 Authorization Server Metadata (RFC 8414) first and falls back to OpenID Connect Discovery
 * @returns The metadata URL and its contents, or null if neither is available (HTTP 404)
 */
async function discoverAuthServerMetadata(serviceRoot: string) {
  for (const wellKnown of [".well-known/oauth-authorization-server", ".well-known/openid-configuration"]) {
    const metadataUrl = new URL(wellKnown, serviceRoot).toString();
    const metadataResponse = await fetch(metadataUrl);
    if (metadataResponse.status === 404)
      continue;
    if (!metadataResponse.ok)
      throw new Error(`Cannot load authorization server metadata from ${metadataUrl}: HTTP ${metadataResponse.status}`);
    return { metadataUrl, metadata: await metadataResponse.json() as { registration_endpoint?: unknown } };
  }
  return null;
}

/** Register a client, or return null when there is no authorization server (metadata returns HTTP 404), the server does not advertise registration or refuses it with HTTP 403. */
export async function registerDynamicClient(serviceRoot: string, registration: DynamicClientRegistrationParameters) {
  const discovered = await discoverAuthServerMetadata(serviceRoot);
  if (!discovered) //eg. a WebHare without OAuth2 server support, which may still support legacy peering
    return null;
  const { metadataUrl, metadata } = discovered;
  if (typeof metadata.registration_endpoint !== "string" || !metadata.registration_endpoint)
    return null;

  const registrationResponse = await fetch(metadata.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(registration)
  });
  if (registrationResponse.status === 403)
    return null;
  if (registrationResponse.status !== 201)
    throw new Error(`Dynamic registration failed: HTTP ${registrationResponse.status}`);
  const registeredClient: {
    client_id?: unknown;
    client_secret?: unknown;
    registration_access_token?: unknown;
    registration_client_uri?: unknown;
  } = await registrationResponse.json();
  if (typeof registeredClient.client_id !== "string" || !registeredClient.client_id
    || typeof registeredClient.client_secret !== "string" || !registeredClient.client_secret)
    throw new Error("Dynamic registration did not return client credentials");

  if (registeredClient.registration_access_token !== undefined
    && (typeof registeredClient.registration_access_token !== "string" || !registeredClient.registration_access_token))
    throw new Error("Dynamic registration returned an invalid registration_access_token");
  if (registeredClient.registration_client_uri !== undefined
    && (typeof registeredClient.registration_client_uri !== "string" || !URL.canParse(registeredClient.registration_client_uri)))
    throw new Error("Dynamic registration returned an invalid registration_client_uri");

  return {
    metadataUrl,
    clientId: registeredClient.client_id,
    clientSigning: { type: "client_secret" as const, secret: registeredClient.client_secret },
    ...typeof registeredClient.registration_access_token === "string" ? { registrationAccessToken: registeredClient.registration_access_token } : {},
    ...typeof registeredClient.registration_client_uri === "string" ? { registrationClientUri: registeredClient.registration_client_uri } : {}
  };
}

/** Read a client's current registration using its registration-management token. */
export async function getDynamicClientRegistration(registrationClientUri: string, registrationAccessToken: string): Promise<Record<string, unknown> & { client_id: string }> {
  const response = await fetch(registrationClientUri, {
    headers: { Authorization: "Bearer " + registrationAccessToken }
  });
  if (!response.ok)
    throw new Error(`Cannot retrieve dynamic client registration: HTTP ${response.status}`);

  const registration: unknown = await response.json();
  if (!registration || typeof registration !== "object" || Array.isArray(registration)
    || !("client_id" in registration) || typeof registration.client_id !== "string" || !registration.client_id)
    throw new Error("Dynamic client registration did not return a client_id");

  return { ...registration, client_id: registration.client_id };
}

/** Deprovision a client at its provider using its registration-management token (RFC 7592 section 2.3). */
export async function deleteDynamicClientRegistration(registrationClientUri: string, registrationAccessToken: string): Promise<void> {
  const response = await fetch(registrationClientUri, {
    method: "DELETE",
    headers: { Authorization: "Bearer " + registrationAccessToken }
  });
  if (response.status !== 204)
    throw new Error(`Cannot delete dynamic client registration: HTTP ${response.status}`);
}
