import * as crypto from "node:crypto";
import { type WebHareRouter, type WebRequest, type WebResponse, createContentPageRequest, createJSONResponse, createRedirectResponse, createWebResponse, HTTPErrorCode } from "@webhare/router";
import { getApplyTesterForObject } from "@webhare/whfs/src/applytester";
import { getMCPServerForPath, getMCPServerURL, getMCPServerWRDSchema } from "@mod-platform/js/mcp/servers";
import { canMCPClientsRegister, getMCPRegistrationSettings } from "@mod-platform/js/mcp/registration";
import { matchMCPRedirectURI } from "@mod-platform/js/mcp/clients";
//TOOD make this a public export somewhere? but should it include wrdOrg and wrdPerson though
import { getSchemaSettings, wrd, type WRDSchema, type WRDSchemaLike, type WRDSchemaType } from "@webhare/wrd";
import { listSites, openFileOrFolder, openFolder, openSite } from "@webhare/whfs";
import { decompressUUID, hashClientSecret, IdentityProvider, listTokens, type AuthTokenOptions } from "@webhare/auth/src/identity";
import { closeServerSession, createServerSession, encryptForThisServer, getServerSession, importJSObject, logDebug, updateServerSession } from "@webhare/services";
import { registerOAuthApplication } from "@webhare/auth/src/oauth2";
import type { AuthCustomizer, JWTPayload } from "@webhare/auth/src/customizer";
import { getCookieBasedUser } from "@webhare/auth/src/authfrontend";
import { runInWork } from "@webhare/whdb";
import type { AnySchemaType, SchemaTypeDefinition } from "@webhare/wrd/src/types";
import type { OAuth2EndpointErrorCodes, OIDCEndpointErrorCodes, ResponseModesScopes, ResponseType, TokenEndpointAuthMethodsSupported } from "@webhare/auth/src/types";
import type { OAuth2PromptFlag } from "@webhare/auth/src/oauth2-client";
import { litty } from "@webhare/litty";
import { permissionRequestPage } from "./authpages.litty";
import { debugFlags } from "@webhare/env";

type OIDCCallerInfo = {
  state: string | null;
  response_mode: ResponseModesScopes | null;
  response_type: Array<ResponseType>;
  cbURL: string;
};

declare module "@webhare/services" {
  interface SessionScopes {
    "wrd:openid.idpstate": OIDCCallerInfo & {
      clientid: number;
      scopes: string[];
      nonce: string | null;
      code_challenge: string | null;
      code_challenge_method: CodeChallengeMethod | null;
      prompt: OAuth2PromptFlag;
      /** Resource (RFC 8707) the client requested a token for, null if none */
      resource?: string | null;
      /** User id to set */
      user?: number;
    };
  }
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

const validCodeChallengeMethods = ["plain", "S256"] as const;
/** Client authentication methods supported by our token endpoint */
const supportedTokenEndpointAuthMethods: TokenEndpointAuthMethodsSupported[] = ["client_secret_basic", "client_secret_post"];
/** Client authentication methods we accept in a dynamic registration request. We don't support public clients ("none") yet, but
    RFC 7591 section 3.2.1 allows us to replace requested metadata, so we register these as confidential clients instead. Clients
    (such as MCP clients) are expected to use the client_secret and token_endpoint_auth_method from the registration response */
const requestableTokenEndpointAuthMethods: TokenEndpointAuthMethodsSupported[] = [...supportedTokenEndpointAuthMethods, "none"];
const logincontrolValidMsecs = 60 * 60 * 1000; // login control token is valid for 1 hour
const openIdTokenExpiry = 60 * 60 * 1000; // openid id_token is valid for 1 hour

const builtinScopes = ["openid", "profile", "email"];
//TODO don't hardcode these, site/wrdauth config should explain them. different schemas do their own thing
const supportedAccessScopes = {
  "platform:sysop": "Allows full administrative access",
  "platform:wrd.export": "Allows exporting WRD data",
  "testfw": "Testframework scope"
};

export type CodeChallengeMethod = typeof validCodeChallengeMethods[number];

type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  id_token?: string;
  expires_in?: number;
};

/** Check whether a schema's identity provider issues tokens for a resource (RFC 8707). For now the only resources are the
    MCP servers of the schema, which are only usable while MCP clients can register
    @param schemaTag - WRD schema of the identity provider
    @param resource - Normalized resource URL
    @returns True if the identity provider issues tokens for this resource */
async function isProtectedResource(schemaTag: string, resource: string): Promise<boolean> {
  const server = getMCPServerForPath(new URL(resource).pathname);
  if (!server || await getMCPServerWRDSchema(server) !== schemaTag)
    return false;
  if (!await canMCPClientsRegister(schemaTag))
    return false;
  const issuer = await getOpenIDIssuer(schemaTag);
  return issuer !== null && getMCPServerURL(server.name, issuer) === resource;
}

/** Describe the MCP server a resource refers to, for the permission page
    @param resource - Resource accepted by isProtectedResource
    @returns The server's title (or name, if it has no title) and host */
function getMCPServerDisplay(resource: string): { title: string; host: string } {
  const url = new URL(resource);
  const server = getMCPServerForPath(url.pathname);
  return { title: server?.title || server?.name || url.pathname, host: url.host };
}

/** Normalize a resource parameter (RFC 8707 section 2: an absolute URI without a fragment), lowercasing its scheme and host
    @returns The normalized resource, or null if it isn't a valid resource identifier */
function normalizeResource(resource: string): string | null {
  if (resource.includes("#"))
    return null;
  try {
    return new URL(resource).href;
  } catch {
    return null;
  }
}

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

async function findLoginPageForSchema(schema: string) {
  const sites = (await listSites(["webFeatures", "webRoot"])).filter((site) => site.webFeatures?.includes("platform:identityprovider"));
  const candidates = [];
  for (const site of sites) {
    const applyTester = await getApplyTesterForObject(await openFolder(site.id));
    const wrdauth = await applyTester?.getWRDAuth();
    if (wrdauth.wrdSchema === schema)
      candidates.push({ ...site, wrdauth });
  }
  if (candidates.length > 1)
    throw new Error(`Multiple sites with an identity provider for schema ${schema}: ${candidates.map((c) => c.id).join(", ")}`);
  if (candidates.length === 0)
    throw new Error(`No identity provider site for schema ${schema}`);

  if (!candidates[0].webRoot)
    throw new Error(`Site ${candidates[0].name} hosting identity provider for schema ${schema} has no webroot`);

  let loginPage = candidates[0].wrdauth.loginPage;
  if (!loginPage)
    throw new Error(`Site ${candidates[0].name} hosting identity provider for schema ${schema} has no loginPage`);

  if (loginPage.startsWith("currentsite::")) // this might be the only remaining user in TS on currentsite:: and it's not really a resource path
    loginPage = joinURL(candidates[0].webRoot, loginPage.substring(13));
  else {
    const targeted = loginPage.match(/^site::([^/]+)\/(.+)$/);
    if (!targeted)
      throw new Error(`Site ${candidates[0].name} hosting identity provider for schema ${schema} has invalid loginPage ${loginPage}`);

    const site = await openSite(targeted[1]);
    if (!site.webRoot)
      throw new Error(`Site ${candidates[0].name} hosting identity provider for schema ${schema} loginpage ${loginPage} is not on a published website`);

    loginPage = joinURL(site.webRoot, targeted[2]);
  }
  return {
    loginPage,
    issuer: getIssuerForWebRoot(candidates[0].webRoot),
    metadataUrl: candidates[0].webRoot + ".well-known/openid-configuration",
    authServerMetadataUrl: candidates[0].webRoot + ".well-known/oauth-authorization-server",
    wrdauth: candidates[0].wrdauth,
    site: candidates[0].id
  };
}

/** Derive the OAuth2/OpenID issuer from the webroot of the identity provider site. RFC 8414 and OpenID Connect Discovery
 * require the issuer to match the location of the metadata, so this is not configurable */
export function getIssuerForWebRoot(webRoot: string) {
  return webRoot.endsWith("/") ? webRoot.slice(0, -1) : webRoot;
}

/** Get the OpenID/OAuth2 issuer for a WRD schema
 * @param schema - WRD schema tag
 * @returns The issuer, or null if no (single) site hosts an identity provider for this schema
 */
export async function getOpenIDIssuer(schema: string): Promise<string | null> {
  try {
    return (await findLoginPageForSchema(schema)).issuer;
  } catch (ignore) {
    return null;
  }
}

/** Check whether a schema has been enabled as an OpenID Connect provider (loginSettings.openIdServer) */
export async function isOpenIDServer(wrdschema: WRDSchemaType<WRDSchemaLike["wrd:idp"]>) {
  return (await getSchemaSettings(wrdschema, ["loginSettings"])).loginSettings?.openIdServer === true;
}

function getOpenIdBase(wrdschema: WRDSchemaType<WRDSchemaLike["wrd:idp"]> | string) {
  const schemaparts = (typeof wrdschema === "string" ? wrdschema : wrdschema.tag).split(":");
  return "/.wh/openid/" + encodeURIComponent(schemaparts[0]) + "/" + encodeURIComponent(schemaparts[1]) + "/";
}

/** Get the base URL of a WRD schema's OpenID/OAuth2 endpoints (/.wh/openid/<module>/<schema>/)
 * @param schema - WRD schema tag
 * @param baseURL - URL of the host to use
 */
export function getOpenIDBaseURL(schema: string, baseURL: string): string {
  return new URL(getOpenIdBase(schema), baseURL).toString();
}

/** Get the issuer that a WRD schema's MCP servers send their clients to. It's a separate authorization server sharing
 * the schema's authorize and token endpoints, but with its own registration endpoint. Only clients that discover it
 * through an MCP server's protected resource metadata register there, so the schema's own registration endpoint
 * doesn't have to guess which clients are MCP clients (eg. WebHare peers also use loopback redirect URIs)
 * @param schema - WRD schema tag
 * @param issuer - The schema's own issuer (getOpenIDIssuer)
 * @returns The MCP issuer: /.wh/openid/<module>/<schema>/mcp on the host of the schema's issuer
 */
export function getMCPIssuer(schema: string, issuer: string): string {
  return new URL(issuer).origin + getOpenIdBase(schema) + "mcp";
}

/** Get the location of the authorization server metadata (RFC 8414) of an MCP issuer. The issuer has a path, so the
 * well-known path is inserted between its host and its path
 * @param mcpIssuer - The MCP issuer (getMCPIssuer)
 */
export function getMCPAuthServerMetadataURL(mcpIssuer: string): string {
  const url = new URL(mcpIssuer);
  return url.origin + "/.well-known/oauth-authorization-server" + url.pathname;
}

export function createCodeChallenge(verifier: string, method: CodeChallengeMethod) {
  switch (method) {
    case "plain":
      return verifier;
    case "S256": {
      const hash = crypto.createHash("sha256");
      hash.update(verifier);
      return hash.digest("base64url");
    }
    default:
      throw new Error(`Invalid code challenge method '${method}', allowed are 'plain' or 'S256`);
  }
}

function verifyCodeChallenge(verifier: string, challenge: string, method: CodeChallengeMethod) {
  return createCodeChallenge(verifier, method) === challenge;
}

/** Wrap an OIDC error response into a redirect back to the original SP. */
function createOIDCErrorResponse(callerInfo: OIDCCallerInfo, errorCode: OAuth2EndpointErrorCodes | OIDCEndpointErrorCodes, errorDescription?: string): WebResponse {
  const params = new URLSearchParams({ error: errorCode });
  if (errorDescription)
    params.set("error_description", errorDescription);
  if (callerInfo.state !== null)
    params.set("state", callerInfo.state);

  const responseMode: ResponseModesScopes = callerInfo.response_mode || (callerInfo.response_type.includes("id_token" as const) || callerInfo.response_type.includes("token") ? "fragment" : "query");

  if (responseMode === "form_post") {
    return createRedirectResponse({
      type: "form",
      form: {
        action: callerInfo.cbURL,
        vars: [...params.entries()].map(([name, value]) => ({ name, value }))
      }
    });
  }

  const targetUrl = new URL(callerInfo.cbURL);
  if (responseMode === "fragment")
    targetUrl.hash = params.toString();
  else
    for (const [name, value] of params)
      targetUrl.searchParams.set(name, value);

  return createRedirectResponse(targetUrl.toString());
}


/** Start an oauth2/openid authorization flow */
export async function startAuthorizeFlow<T extends SchemaTypeDefinition>(provider: IdentityProvider<T>, url: string, loginPage: string, curuser: { user: number; claims: JWTPayload } | null, customizer?: AuthCustomizer): Promise<WebResponse> {
  if (debugFlags.openid)
    logDebug("platform:openid-server", { step: "startAuthorizeFlow", url });

  const searchParams = new URL(url).searchParams;
  const clientid = searchParams.get("client_id") || '';
  const scopes = (searchParams.get("scope")?.split(" ").filter(scope => scope) || []); //an empty scope= requests no scopes
  const redirect_uri = searchParams.get("redirect_uri") || '';
  const state = searchParams.get("state") || null;
  const nonce = searchParams.get("nonce") || null;
  const code_challenge = searchParams.get("code_challenge") || null;
  const code_challenge_method = searchParams.get("code_challenge_method") || null;
  const response_type = (searchParams.get("response_type")?.split(' ') || []) as Array<ResponseType>;
  const response_mode = searchParams.get("response_mode") as ResponseModesScopes | null;
  const prompt: OAuth2PromptFlag = (searchParams.get("prompt") || "") as OAuth2PromptFlag;
  const requestedResources = searchParams.getAll("resource");

  //Verify the client and callback URL first. If these are not okay, we're NOT allowed to use the provided callback URL (and thus cannot use createOIDCErrorResponse) as we haven't validated it
  const client = await provider.wrdschema.query("wrdauthApplication").where("wrdGuid", "=", decompressUUID(clientid)).select(["callbackUrls", "wrdId", "dynamicRegistration"]).execute();
  if (client.length !== 1)
    return createWebResponse(litty`<html><p>No such client: ${clientid}</p></html>`);

  if (!client[0].callbackUrls.find((cb) => cb.url === redirect_uri))
    return createWebResponse(litty`<html><p>Unauthorized callback URL: ${redirect_uri} for client '${clientid}'</p></html>`);

  if (!response_type.length)
    return createWebResponse(litty`<html><p>Missing response type for client '${clientid}'</p></html>`);

  const invalidResponseTypes = response_type.filter(rt => !["code", "token", "id_token"].includes(rt));
  if (invalidResponseTypes.length > 0)
    return createWebResponse(litty`<html><p>Unrecognized response type(s): ${invalidResponseTypes.join(", ")} for client '${clientid}'</p></html>`);

  //At this point it's safe to use the callback url
  const callerInfo: OIDCCallerInfo = {
    cbURL: redirect_uri,
    state,
    response_mode,
    response_type
  };

  if (response_mode && !["query", "fragment", "form_post"].includes(response_mode)) {
    return createOIDCErrorResponse(callerInfo, "invalid_request", `Invalid response_mode value '${response_mode}', allowed are 'query', 'fragment', or 'form_post'`);
  }

  if (!["", "none", "login", "consent", "select_account"].includes(prompt)) {
    return createOIDCErrorResponse(callerInfo, "invalid_request", `Invalid prompt value '${prompt}', allowed are 'none', 'login', 'consent', or 'select_account'`);
  }

  //If a code challenge was supplied, check the challenge method
  if (code_challenge) {
    if (!code_challenge_method)
      return createOIDCErrorResponse(callerInfo, "invalid_request", `Missing code_challenge_method for code_challenge`);
    if (!validCodeChallengeMethods.includes(code_challenge_method as CodeChallengeMethod))
      return createOIDCErrorResponse(callerInfo, "invalid_request", `Invalid code challenge method '${code_challenge_method}', allowed are 'plain' or 'S256`);
  }

  /* We require PKCE (S256) for all dynamically registered clients:
     - Clients that registered as public clients (token_endpoint_auth_method "none", eg. MCP clients) still receive a
       client_secret, as we register them as confidential clients. But these clients are usually native/desktop apps or
       CLIs that can't keep that secret confidential: it may be stored in plain text or shared by every installation. If we
       relied on the secret alone, anyone who intercepts an authorization code (eg. another local app listening on the
       loopback redirect URI, or a leaked redirect URL) and gets hold of the secret could redeem the code. RFC 9700
       section 2.1.1 requires PKCE for public clients.
     - For confidential clients (eg. WebHare peer connections) PKCE also protects against authorization code injection,
       where an attacker gets their own code accepted by the victim's callback and the victim ends up linked to the
       attacker's account. RFC 9700 section 2.1.1 recommends PKCE for confidential clients too.
     Anyone can register a dynamic client, so we don't rely on the client telling us what kind of client it is. The token
     endpoint verifies the code_verifier because the challenge is stored in the idpstate session.
     WebHare peer connections (platform/js/remote/connect.ts) always send PKCE, there are no older installations using
     dynamic registration that don't. */
  if (client[0].dynamicRegistration
    && (!code_challenge || code_challenge_method !== "S256"))
    return createOIDCErrorResponse(callerInfo, "invalid_request", `Dynamically registered clients must use PKCE with code_challenge_method 'S256'`);

  const openIdServer = await isOpenIDServer(provider.wrdschema as unknown as WRDSchemaType<WRDSchemaLike["wrd:idp"]>);
  if (!openIdServer && response_type.includes("id_token"))
    return createOIDCErrorResponse(callerInfo, "unsupported_response_type", `This server is not an OpenID Connect provider and cannot return an id_token`);

  const allowedScopes = [...(openIdServer ? builtinScopes : []), ...Object.keys(supportedAccessScopes)];
  const invalidScopes = scopes.filter(scope => !allowedScopes.includes(scope));
  if (invalidScopes.length > 0)
    return createOIDCErrorResponse(callerInfo, "invalid_scope", `Invalid scope requested: ${invalidScopes.join(", ")}`);

  //We issue tokens for at most one resource (RFC 8707). MCP clients request their MCP server
  let resource: string | null = null;
  if (requestedResources.length > 1)
    return createOIDCErrorResponse(callerInfo, "invalid_target", `Only one resource can be requested`);
  if (requestedResources.length === 1) {
    resource = normalizeResource(requestedResources[0]);
    if (!resource || !await isProtectedResource(provider.wrdschema.tag, resource))
      return createOIDCErrorResponse(callerInfo, "invalid_target", `Unknown resource '${requestedResources[0]}'`);
  }

  //Clients registered as MCP clients only get tokens for the schema's MCP servers, without any scopes
  if (client[0].dynamicRegistration?.mcpOnly) {
    if (!resource)
      return createOIDCErrorResponse(callerInfo, "invalid_target", `This client can only request tokens for an MCP server, which it must pass as 'resource'`);
    if (scopes.length)
      return createOIDCErrorResponse(callerInfo, "invalid_scope", `This client can't request scopes`);
  }

  if (prompt === "none" && !curuser) { //TODO can we also shortcircuit the wrdauth redirects below in case prompt===none but a user IS logged in?
    return createOIDCErrorResponse(callerInfo, "login_required", `Prompt is 'none' but no user is logged in`);
  }

  const returnInfo = await runInWork(() => createServerSession("wrd:openid.idpstate", {
    ...callerInfo,
    clientid: client[0].wrdId,
    scopes: scopes || [],
    nonce,
    code_challenge,
    code_challenge_method: code_challenge_method as CodeChallengeMethod,
    prompt,
    resource
  }));

  //Sets up a WRD Auth request that will return the user after logging in locally to the openid /return/ endpoint in openIdRouter
  const currentRedirectURI = `${getOpenIdBase(provider.wrdschema)}return?tok=${returnInfo}`;
  const loginControl = { //see __GenerateAccessRuleLoginControlToken. TODO merge into idpstate ?
    afterlogin: "siteredirect",
    logintypes: ["wrdauth"],
    ruleid: 0,
    returnto: currentRedirectURI,
    prompt,
    validuntil: new Date(Date.now() + logincontrolValidMsecs)
  };

  const loginToken = encryptForThisServer("wrd:authplugin.logincontroltoken", loginControl); //TODO merge into the idpstate session? but HS won't understand it without further changes
  const target = new URL(loginPage);
  target.searchParams.set("wrdauth_logincontrol", loginToken);

  if (debugFlags.openid)
    logDebug("platform:openid-server", { step: "startAuthorizeFlow-done", target: target.toString(), loginControl, returnInfo });

  return createRedirectResponse(target.toString());
}

/** Invoked by the /return/ endpoint after a user has completed logging in */
export async function returnAuthorizeFlow<T extends SchemaTypeDefinition>(provider: IdentityProvider<T>, req: WebRequest, user: number, site: number, customizer?: AuthCustomizer): Promise<WebResponse> {
  const searchParams = new URL(req.url).searchParams;
  const sessionid = searchParams.get("tok") || '';
  const returnInfo = await getServerSession("wrd:openid.idpstate", sessionid);
  if (!returnInfo)
    return createJSONResponse(400, { error: "Session has expired" }); //TODO redirect the user to an explanatory page.

  //TODO verify this schema actually owns the entity (but not sure what the risks are if you mess up endpoints?)
  if (customizer?.onOpenIdReturn) {
    const redirect = await customizer.onOpenIdReturn({
      wrdSchema: provider.wrdschema as unknown as WRDSchema<AnySchemaType>,
      client: returnInfo.clientid,
      scopes: returnInfo.scopes,
      user
    });

    if (redirect) {
      await runInWork(() => closeServerSession(sessionid));
      return createRedirectResponse(redirect);
    }
  }

  //Are any scopes requested which we wouldn't automatically honor?
  //TODO validate the requested scopes and block unknown ones/or block the flow entirely - instead of just adding them to the requested token?
  const finalRedirectURI = new URL(returnInfo.cbURL);

  const protectedScopes = returnInfo.scopes.filter(scope => Object.keys(supportedAccessScopes).includes(scope)) as Array<keyof typeof supportedAccessScopes>;
  const checkScopes: Array<keyof typeof supportedAccessScopes> = [];
  if (protectedScopes.length > 0) {
    //What are the user's current scopes?
    //TODO should we enforce a user having just one session?
    //TODO optimize query by directly requesting - and only if we need to add scopes. add a better identity.ts API to gather currently allowed scopes
    const currentTokens = new Set<string>;
    /* Only earlier approvals for the same resource count: approving access to an MCP server doesn't approve access to the
       schema's other APIs (a request without a resource), and vice versa */
    const requestedResource = returnInfo.resource ?? null;
    for (const activeRow of (await listTokens(provider.wrdschema, user)).filter(_ => _.type === "api" && _.client === returnInfo.clientid && _.resource === requestedResource))
      for (const scope of activeRow.scopes)
        currentTokens.add(scope);

    for (const scope of protectedScopes)
      if (!currentTokens.has(scope) || returnInfo.prompt === "consent") //prompt=consent asks for approval even if the scope was granted before
        checkScopes.push(scope);
  }

  /* A token for a resource (RFC 8707), ie an MCP server, lets the client act as the user there, eg by calling its tools.
     Always ask the user for that: we don't store earlier approvals yet, and without asking, any client could get such a token
     for a user who's already logged in just by sending them to the authorize URL */
  const resource = returnInfo.resource ?? null;

  if (checkScopes.length > 0 || resource) { //we need to explicitly ask the user for approval
    if (returnInfo.prompt === "none") //TODO look at scopes we already granted - if you didn't ask anything new, prompt=none should be fine?
      return createOIDCErrorResponse(returnInfo, "interaction_required", resource ? "Cannot request access to a resource in prompt=none request" : "Cannot request scopes in prompt=none request");

    if (req.method !== "POST") { //not POST-ing? render the permission page
      const permissionrequest = await createContentPageRequest(await openFileOrFolder(site), { webRequest: req }); //TODO pass the webRequest too?
      //TODO pass a true FormsAPI body. or delegate this fully to HareScript
      //TODO Make it clear which client is asking (for non-dynamic clients we could show a trusted, admin-configured name)
      const { dynamicStatus } = await provider.wrdschema.getFields("wrdauthApplication", returnInfo.clientid, ["dynamicStatus"]);
      return await permissionrequest.buildWebPage(permissionRequestPage({
        url: req.url,
        checkScopes,
        supportedAccessScopes,
        mcpServer: resource ? getMCPServerDisplay(resource) : null, //for now, an MCP server is the only resource we issue tokens for (see isProtectedResource)
        //We show where the user will be sent back to: unlike the client's self-reported name, that's verified (it must be one of the client's callback URLs)
        returnHost: new URL(returnInfo.cbURL).host,
        unverifiedClient: Boolean(dynamicStatus)
      }));
    } else {
      /* Only accept answers posted by our own permission page. Otherwise another site could start a flow of its own and make
         a logged in user's browser post approve=yes for it, which would grant the attacker's client access as that user.
         Browsers send an Origin header with cross-origin POSTs, so this also stops sibling (same-site) origins, which
         SameSite cookies wouldn't */
      const postedFrom = req.getOriginURL(""); //null if the browser sent an origin we can't use, eg "Origin: null"
      if (!postedFrom || URL.parse(postedFrom)?.origin !== new URL(req.url).origin)
        return createJSONResponse(HTTPErrorCode.Forbidden, { error: "The permission request must be answered from its own page" });

      const formData = await req.formData();
      const approve = formData.get("approve") === "yes";
      if (!approve)
        return createOIDCErrorResponse(returnInfo, "interaction_required", "User denied the permission request");
    }
  }

  //Update session with user info
  await runInWork(async () => {
    await updateServerSession("wrd:openid.idpstate", sessionid, { ...returnInfo, user });
    const application = await provider.wrdschema.getFields("wrdauthApplication", returnInfo.clientid, ["dynamicStatus"]);
    if (application.dynamicStatus === "created")
      await provider.wrdschema.update("wrdauthApplication", returnInfo.clientid, { dynamicStatus: "active" });
  });

  if (returnInfo.response_mode === "form_post") {
    return createRedirectResponse({
      type: "form",
      form: {
        action: finalRedirectURI.toString(),
        vars: [
          { name: "code", value: sessionid },
          ...returnInfo.state ? [{ name: "state", value: returnInfo.state }] : []
        ]
      }
    });
  }

  if (returnInfo.response_mode === "fragment") {
    finalRedirectURI.hash = `code=${encodeURIComponent(sessionid)}`;
    if (returnInfo.state !== null)
      finalRedirectURI.hash += `&state=${encodeURIComponent(returnInfo.state)}`;
  } else {  // default to query
    if (returnInfo.state !== null)
      finalRedirectURI.searchParams.set("state", returnInfo.state);
    finalRedirectURI.searchParams.set("code", sessionid);
  }
  return createRedirectResponse(finalRedirectURI.toString());
}

/** Get the token endpoint authentication method we actually grant for a requested method */
function getGrantedTokenEndpointAuthMethod(requested: unknown): TokenEndpointAuthMethodsSupported {
  return supportedTokenEndpointAuthMethods.find(method => method === requested) ?? "client_secret_basic";
}

/** Get the client metadata we actually registered for a dynamic registration request. We only return fields we honour, as
    RFC 7591 section 3.2.1 says the response describes the registered metadata (so echoing eg. a requested scope or jwks_uri
    would suggest we accepted it) */
function getRegisteredClientMetadata(request: Record<string, unknown>, redirectUris: string[]) {
  return {
    redirect_uris: redirectUris,
    ...typeof request.client_name === "string" ? { client_name: request.client_name } : {},
    grant_types: ["authorization_code"], //we only grant authorization_code, see the registration code
    response_types: ["code"], //the only response type we accept
    token_endpoint_auth_method: getGrantedTokenEndpointAuthMethod(request.token_endpoint_auth_method)
  };
}

///Implements the oauth2/openid endpoint
export async function retrieveTokens<T extends SchemaTypeDefinition>(provider: IdentityProvider<T>, form: URLSearchParams, headers: Headers, options?: AuthTokenOptions): Promise<{
  /** Error. A standard error code (eg invalid_target) if errorDescription is set, otherwise a description */
  error: string;
  /** Human readable explanation of a standard error code */
  errorDescription?: string;
} | { error: null; body: TokenResponse }> {
  let headerClientId = '', headerClientSecret = '';
  const authorization = headers.get("Authorization")?.match(/^Basic +(.+)$/i);
  if (authorization) {
    const decoded = atob(authorization[1]).split(/^([^:]+):(.*)$/);
    if (decoded)
      [, headerClientId, headerClientSecret] = decoded;

    /* TODO? if specified, we should probably validate the id/secret right away to provide a nicer UX rather than waiting for the token endpoint to be hit ?
        Or aren't we allowed to validate  .. RFC6749 4.1.2 doesn't mention checking confidential clients, 4.1.4 does
        */
  }
  const clientid = headerClientId || form.get("client_id");
  if (!clientid)
    return { error: "Missing parameter client_id" };

  const client = await provider.wrdschema.
    query("wrdauthApplication").
    where("wrdGuid", "=", decompressUUID(clientid)).
    select(["clientSecrets", "wrdId"]).
    execute();
  if (client.length !== 1)
    return { error: "No such client" };

  const granttype = form.get("grant_type");
  if (granttype !== "authorization_code")
    return { error: `Unexpected grant_type '${granttype}'` };

  const urlsecret = headerClientSecret || form.get("client_secret");
  if (!urlsecret)
    return { error: "Missing parameter client_secret" };

  const hashedsecret = hashClientSecret(urlsecret);
  const matchsecret = client[0].clientSecrets.find((secret) => secret.secretHash === hashedsecret);
  if (!matchsecret)
    return { error: "Invalid secret" };

  const sessionid = form.get("code");
  if (!sessionid)
    return { error: "Missing code" };

  //The code is the session id
  const returnInfo = await getServerSession("wrd:openid.idpstate", sessionid);
  if (!returnInfo || !returnInfo?.user || returnInfo.clientid !== client[0].wrdId)
    return { error: "Invalid or expired code" };

  if (returnInfo.code_challenge && returnInfo.code_challenge_method) {
    //The original request had a code challenge, so this request should have a verifier
    const code_verifier = form.get("code_verifier");
    if (!code_verifier)
      return { error: "Missing code_verifier" };
    if (!code_verifier.match(/^[A-Za-z0-9-._~]{43,128}$/))
      return { error: "Invalid code_verifier" };
    if (!verifyCodeChallenge(code_verifier, returnInfo.code_challenge, returnInfo.code_challenge_method))
      return { error: "Wrong code_verifier" };
  }

  /* RFC 8707 section 2.2: the token request may repeat the resource. We only issue tokens for the resource of the
     authorization request, so it must match that one */
  const tokenResources = form.getAll("resource");
  const tokenResource = tokenResources.length === 1 ? normalizeResource(tokenResources[0]) : null;
  if (tokenResources.length > 1 || (tokenResources.length === 1 && (!tokenResource || tokenResource !== (returnInfo.resource ?? null))))
    return {
      error: "invalid_target", //RFC 8707 section 2.2
      errorDescription: `The token request must ask for the resource of the authorization request (${returnInfo.resource ? `'${returnInfo.resource}'` : "none"})`
    };

  //Only look up the issuer if we need it, plain OAuth2 doesn't
  const issuer = returnInfo.scopes.includes("openid") ? options?.issuer ?? await getOpenIDIssuer(provider.wrdschema.tag) : undefined;
  if (returnInfo.scopes.includes("openid") && !issuer)
    return { error: "Unable to determine the OpenID issuer" };

  const tokens = await provider.createTokens("oidc", returnInfo.user, returnInfo.clientid, sessionid, returnInfo.nonce, {
    issuer: issuer ?? undefined,
    scopes: returnInfo.scopes,
    ...(returnInfo.resource ? { resource: returnInfo.resource } : {}),
    customizer: options?.customizer,
    expires: options?.expires, //if not set, createTokens falls back to loginSettings.apiTokenDuration and eventually defaultAccessTokenExpiry
    idTokenExpires: openIdTokenExpiry
  });

  return {
    error: null,
    body: {
      id_token: tokens.id_token,
      access_token: tokens.access_token,
      token_type: "Bearer",
      ...(tokens.expires ? { expires_in: Math.floor(tokens.expires - (Date.now() / 1000)) } : {})
    }
  };
}


/** Get the OpenID Connect Discovery metadata URL for a schema
 * @returns The metadata URL, or null if no (single) site hosts an identity provider for this schema or the schema is not an OpenID Connect provider
 */
export async function getOpenIDMetadataURL(schema: string) {
  if (!await isOpenIDServer(wrd<WRDSchemaLike["wrd:idp"]>(schema)))
    return null;
  return (await getAuthServerMetadataURLs(schema))?.metadataUrl ?? null;
}

/** Get the OAuth2 Authorization Server Metadata (RFC 8414) URL for a schema
 * @returns The metadata URL, or null if no (single) site hosts an identity provider for this schema
 */
export async function getAuthServerMetadataURL(schema: string) {
  return (await getAuthServerMetadataURLs(schema))?.authServerMetadataUrl ?? null;
}

async function getAuthServerMetadataURLs(schema: string) {
  try {
    return await findLoginPageForSchema(schema);
  } catch (ignore) {
    return null;
  }
}

export async function openIdRouter(req: WebRequest): Promise<WebResponse> {
  const pathname = new URL(req.url).pathname;

  const endpoint = pathname.match(/^\/.wh\/openid\/([^/]+)\/([^/]+)\/([^/?]+)/);
  if (!endpoint)
    return createJSONResponse(400, { error: "Invalid endpoint" });

  const wrdschemaTag = decodeURIComponent(endpoint[1] + ":" + endpoint[2]);
  const wrdschema = wrd<WRDSchemaLike["wrd:idp"]>(wrdschemaTag);
  if (!await wrdschema.exists() || !await wrdschema.hasType("wrdauthApplication"))
    return createJSONResponse(404, { error: "Provider not configured" });

  //MCP clients register at the registration endpoint of the schema's MCP issuer (getMCPIssuer), others at the schema's own
  const mcpRegistrationEndpoint = endpoint[3] === "mcp" && pathname === endpoint[0] + "/register";
  if (endpoint[3] === 'register' || mcpRegistrationEndpoint) {
    const registrationClientId = mcpRegistrationEndpoint ? undefined : pathname.match(/\/register\/([^/]+)\/?$/)?.[1];
    if (registrationClientId) {
      const registrationAccessToken = req.headers.get("Authorization")?.match(/^Bearer +(.+)$/i)?.[1];
      const unauthorized = () => createJSONResponse(401, { error: "invalid_token" }, { headers: { "www-authenticate": "Bearer" } });
      if (!registrationAccessToken)
        return unauthorized();

      if (!/^[A-Za-z0-9_-]{22}$/.test(registrationClientId))
        return unauthorized();

      const applications = await wrdschema.query("wrdauthApplication")
        .where("wrdGuid", "=", decompressUUID(registrationClientId))
        .select(["wrdId", "dynamicRegistration", "dynamicStatus", "callbackUrls"])
        .execute();
      const application = applications[0];
      const tokenHash = application?.dynamicRegistration?.registrationAccessTokenHash;
      const suppliedTokenHash = hashClientSecret(registrationAccessToken);
      if (!application?.dynamicStatus || !tokenHash || tokenHash.length !== suppliedTokenHash.length
        || !crypto.timingSafeEqual(Buffer.from(tokenHash), Buffer.from(suppliedTokenHash)))
        return unauthorized();
      if (req.method === "DELETE") { //RFC 7592 section 2.3: deprovision the client
        await runInWork(() => wrdschema.delete("wrdauthApplication", application.wrdId));
        return createWebResponse("", { status: 204, headers: { "cache-control": "no-store", pragma: "no-cache" } });
      }
      if (req.method !== "GET")
        return createJSONResponse(405, { error: "Client registration management requires GET or DELETE" }, { headers: { allow: "GET, DELETE" } });

      return createJSONResponse(200, {
        ...getRegisteredClientMetadata(application.dynamicRegistration!.request, application.callbackUrls.map(callback => callback.url)),
        client_id: registrationClientId,
        registration_access_token: registrationAccessToken,
        registration_client_uri: new URL(getOpenIdBase(wrdschema) + "register/" + encodeURIComponent(registrationClientId), req.url).toString()
      }, { headers: { "cache-control": "no-store", pragma: "no-cache" } });
    }

    /* Anyone can register at either endpoint once the admin has enabled dynamic registration for the schema. Otherwise
       only MCP clients can, at the MCP issuer's endpoint and if the schema has MCP servers: they must use a redirect URI
       listed for MCP clients, and only get tokens for those servers.
       The schema's own endpoint refuses everyone else with a 403, as it did before MCP registration existed. WebHare peers
       (registerDynamicClient) take that as 'dynamic registration unavailable' and fall back to legacy peering. We can't
       tell peers and MCP clients apart by their redirect URIs, as peers on a development server use loopback URIs too.
       Clients may retain an endpoint after it disappears from discovery */
    const settings = await getSchemaSettings(wrdschema, ["dynamicRegistration"]);
    const openRegistration = settings.dynamicRegistration?.enabled === true;
    const mcpRegistration = !openRegistration && mcpRegistrationEndpoint ? await getMCPRegistrationSettings(wrdschemaTag) : null;
    if (!openRegistration && !mcpRegistration?.acceptsMCPClients)
      return createJSONResponse(403, { error: "Dynamic registration is disabled" });
    if (req.method !== "POST")
      return createJSONResponse(405, { error: "Registration requires POST" }, { headers: { allow: "POST" } });
    if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      return createJSONResponse(415, { error: "Registration requires application/json" });

    let registration: unknown;
    try {
      registration = await req.json();
    } catch {
      return createJSONResponse(400, { error: "invalid_client_metadata", error_description: "Invalid JSON" });
    }
    if (!registration || typeof registration !== "object" || Array.isArray(registration))
      return createJSONResponse(400, { error: "invalid_client_metadata", error_description: "Expected a JSON object" });
    if (!("redirect_uris" in registration) || !Array.isArray(registration.redirect_uris) || !registration.redirect_uris.length
      || !registration.redirect_uris.every((url: unknown) => typeof url === "string" && URL.canParse(url)
        && ["http:", "https:"].includes(new URL(url).protocol) && !new URL(url).hash))
      return createJSONResponse(400, { error: "invalid_redirect_uri", error_description: "Expected nonempty HTTP(S) redirect_uris without fragments" });
    if (mcpRegistration)
      for (const redirectURI of registration.redirect_uris as string[])
        if (!await matchMCPRedirectURI(redirectURI, mcpRegistration.extraRedirectURIs))
          return createJSONResponse(403, { error: "invalid_redirect_uri", error_description: `Dynamic registration is disabled, and redirect URI '${redirectURI}' isn't allowed for MCP clients` });
    if ("client_name" in registration && typeof registration.client_name !== "string")
      return createJSONResponse(400, { error: "invalid_client_metadata", error_description: "client_name must be a string" });
    /* Clients (eg. MCP clients) often also request refresh_token. We don't support that (yet) so we only grant authorization_code
       (RFC 7591 section 3.2.1 allows us to replace requested metadata) and they'll have to go through the authorization flow again */
    if ("grant_types" in registration && (!Array.isArray(registration.grant_types) || !registration.grant_types.includes("authorization_code")))
      return createJSONResponse(400, { error: "invalid_client_metadata", error_description: "The authorization_code grant type is required" });
    if ("response_types" in registration && (!Array.isArray(registration.response_types) || registration.response_types.length !== 1 || registration.response_types[0] !== "code"))
      return createJSONResponse(400, { error: "invalid_client_metadata", error_description: "Only the code response type is supported" });
    if ("token_endpoint_auth_method" in registration && (typeof registration.token_endpoint_auth_method !== "string" || !requestableTokenEndpointAuthMethods.includes(registration.token_endpoint_auth_method as TokenEndpointAuthMethodsSupported)))
      return createJSONResponse(400, { error: "invalid_client_metadata", error_description: "Unsupported token_endpoint_auth_method" });

    const callbackUrls = registration.redirect_uris as string[];
    const clientName = "client_name" in registration ? registration.client_name as string : "Dynamic client";
    const registrationAccessToken = crypto.randomBytes(32).toString("base64url");
    const client = await runInWork(async () => {
      const relyingParty = await registerOAuthApplication(wrdschema, {
        // WRD titles must be unique, but submitted client names need not be.
        title: `${clientName} (${crypto.randomUUID()})`,
        callbackUrls
      });
      // Preserve the submitted metadata with the server-provided client IP.
      await wrdschema.update("wrdauthApplication", relyingParty.wrdId, {
        dynamicStatus: "created",
        dynamicRegistration: {
          request: registration as Record<string, unknown>,
          clientIp: req.clientIp,
          registrationAccessTokenHash: hashClientSecret(registrationAccessToken),
          ...mcpRegistration ? { mcpOnly: true } : {}
        }
      });
      return relyingParty;
    });

    return createJSONResponse(201, {
      ...getRegisteredClientMetadata(registration as Record<string, unknown>, callbackUrls),
      client_id: client.clientId,
      client_secret: client.clientSecret,
      client_secret_expires_at: 0,
      registration_access_token: registrationAccessToken,
      registration_client_uri: new URL(getOpenIdBase(wrdschema) + "register/" + encodeURIComponent(client.clientId), req.url).toString()
    }, { headers: { "cache-control": "no-store", pragma: "no-cache" } });
  }

  //Determine the login page for this schema.
  //FIXME this really needs caching and optimization
  const login = await findLoginPageForSchema(wrdschemaTag);

  const customizer = login.wrdauth.customizer ? await importJSObject(login.wrdauth.customizer) as AuthCustomizer : undefined;
  if (["userinfo", "jwks"].includes(endpoint[3]) && !await isOpenIDServer(wrdschema)) //these are only used by OpenID Connect
    return createJSONResponse(404, { error: `Schema '${wrdschemaTag}' is not an OpenID Connect provider` });

  if (endpoint[3] === 'userinfo') {
    const authorization = req.headers.get("Authorization")?.match(/^bearer +(.+)$/i);
    if (!authorization || !authorization[1])
      return createJSONResponse(401, { error: "Missing bearer token" });

    const provider = new IdentityProvider(wrdschema);
    const userinfo = await provider.getUserInfo(authorization[1], customizer);
    if ('error' in userinfo)
      return createJSONResponse(400, { error: userinfo.error });

    return createJSONResponse(200, userinfo);
  }

  if (endpoint[3] === 'jwks') {
    const provider = new IdentityProvider(wrdschema);
    return createJSONResponse(200, await provider.getPublicJWKS());
  }

  const provider = new IdentityProvider(wrdschema);
  if (endpoint[3] === 'authorize') {
    const curuser = await getCookieBasedUser(req, wrdschema, login.wrdauth);
    return await startAuthorizeFlow(provider, req.url, login.loginPage, curuser, customizer);
  }

  if (endpoint[3] === 'return') {
    const userinfo = await getCookieBasedUser(req, wrdschema, login.wrdauth);
    if (!userinfo)
      throw new Error('Invalid login');

    return await returnAuthorizeFlow(provider, req, userinfo.user, login.site, customizer);
  }

  if (endpoint[3] === 'token') {
    const body = await req.text();
    const form = new URLSearchParams(body);
    const response = await retrieveTokens(provider, form, req.headers, { customizer, issuer: login.issuer });
    if (response.error !== null)
      return createJSONResponse(400, { error: response.error, ...(response.errorDescription ? { error_description: response.errorDescription } : {}) });
    else {

      /* https://datatracker.ietf.org/doc/html/rfc6749#section-5.1
        The authorization server MUST include the HTTP "Cache-Control" response header field [RFC2616] with a value of "no-store" in any
        response containing tokens, credentials, or other sensitive information, as well as the "Pragma" response header field [RFC2616]
        with a value of "no-cache" */
      return createJSONResponse(200, response.body, {
        headers: {
          "cache-control": "no-store",
          "pragma": "no-cache",
        }
      });
    }
  }

  return createJSONResponse(404, { error: `Unrecognized openid endpoint '${endpoint[3]}'` });
}

// validate signatures
openIdRouter satisfies WebHareRouter;
