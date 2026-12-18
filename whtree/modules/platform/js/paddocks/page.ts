/* The paddock page (platform:filetypes.paddock) and the router serving the paddock's assets.

   The page serves the app's index.html to users with a right on the paddock, sandboxed (an opaque origin of its own),
   with the `paddock` script and a token injected. The app's other files are served from an unguessable path per
   version below /.wh/ea/paddock/, which the page sets as the document's <base>.

   Developers can also preview a paddock without a page, at /.wh/paddock/preview/<paddock>/ on the backend. */

import { createRedirectResponse, createWebResponse, HTTPErrorCode, type ContentPageRequest, type WebRequest, type WebResponse } from "@webhare/router";
import type { CPageRequest } from "@webhare/router/src/siterequest";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { getCookieBasedUser } from "@webhare/auth/src/authfrontend";
import { encodeString } from "@webhare/std";
import { backendConfig } from "@webhare/services";
import { getApplyTesterForURL, type WRDAuthPluginSettings } from "@webhare/whfs/src/applytester";
import { openPaddock, PaddockError, type Paddock, type VersionSelector } from "./paddocks";
import { createPaddockToken } from "./token";
import { getInjectedScript, insertIntoHead } from "./injected";
import { getContentType, isUnservedFile, isValidPaddockName } from "./support";
import { timingSafeEqual } from "node:crypto";

/** Path below which the assets of paddocks are served (on every host) */
export const paddockAssetsPath = "/.wh/ea/paddock/";
/** Path at which the paddock API is mounted (on every host) */
export const paddockAPIPath = "/.wh/paddock/api/";
/** Path below which developers can preview paddocks (on the backend only) */
export const paddockPreviewPath = "/.wh/paddock/preview/";

/** The sandbox the app runs in. No allow-same-origin: the app gets an opaque origin of its own */
const sandboxPolicy = "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox";

/** Get the URL path of a version's assets, ending in a slash */
export function getPaddockAssetsPath(paddockName: string, version: { number: number; assetSecret: string }): string {
  return `${paddockAssetsPath}${paddockName}/${version.number}-${version.assetSecret}/`;
}

/** Build the Content-Security-Policy for an app (and its assets)
 * @param origin - Origin of the site serving the app
 * @param assetsPath - Path of the version's assets
 */
export function getPaddockCSP(origin: string, assetsPath: string): string {
  const assets = origin + assetsPath;
  return [
    sandboxPolicy,
    `default-src ${assets} data: blob:`,
    `script-src ${assets} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:`, //the app's code is untrusted anyway; what matters is that it can't load code from elsewhere
    `style-src ${assets} 'unsafe-inline'`,
    `connect-src ${origin}${paddockAPIPath} ${assets} data: blob:`,
    `base-uri ${assets}`,
    `frame-ancestors ${origin}`, //pages on the site itself may embed the app. This also overrides X-Frame-Options
  ].join("; ");
}

function getSandboxHeaders(csp: string): Record<string, string> {
  return {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
  };
}

function errorPage(status: HTTPErrorCode, message: string, origin?: string): WebResponse {
  return createWebResponse(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${encodeString(message, "html")}</title></head><body><p>${encodeString(message, "html")}</p></body></html>`, {
    status,
    headers: { "Cache-Control": "no-store", ...getSandboxHeaders(origin ? `${sandboxPolicy}; frame-ancestors ${origin}` : sandboxPolicy) }
  });
}

function parseVersionParam(param: string | null): VersionSelector | null {
  if (param === null)
    return "published";
  if (param === "draft" || param === "published")
    return param;
  return /^[1-9][0-9]*$/.test(param) ? parseInt(param) : null;
}

/** Render the paddock page */
export async function renderPaddockPage(req: ContentPageRequest): Promise<WebResponse> {
  if (!req.webRequest)
    throw new Error(`The paddock page must be rendered dynamically`);

  const url = new URL(req.webRequest.url);
  const { paddock: paddockName } = await req.getInstance("platform:filetypes.paddock");
  if (!isValidPaddockName(paddockName))
    return errorPage(HTTPErrorCode.NotFound, "This page doesn't refer to a paddock", url.origin);

  const wrdauth = await (req as CPageRequest)._applyTester.getWRDAuth();
  return serveApp(req.webRequest, url, paddockName, wrdauth, { requireDeveloper: false });
}

/** Get the URL at which developers can preview a paddock on the backend (without a paddock page)
 * @param version - The version to preview: the published version if not set
 */
export function getPaddockPreviewURL(paddockName: string, version?: VersionSelector): string {
  const url = new URL(`${paddockPreviewPath}${paddockName}/`, backendConfig.backendURL);
  if (version !== undefined && version !== "published")
    url.searchParams.set("version", String(version));
  return url.toString();
}

/** Serve the previews of paddocks on the backend: /.wh/paddock/preview/<paddock>/. Only developers and publishers of a
    paddock may use it, logged in to the backend */
export async function paddockPreviewRouter(req: WebRequest): Promise<WebResponse> {
  const url = new URL(req.url);
  const backendURL = new URL(backendConfig.backendURL);
  const parts = /^\/\.wh\/paddock\/preview\/([^/]+)(\/?)$/.exec(url.pathname);
  if (url.origin !== backendURL.origin || !parts || !isValidPaddockName(parts[1]))
    return errorPage(HTTPErrorCode.NotFound, "Not found", url.origin);
  if (!parts[2]) //the app's relative URLs need the slash
    return createRedirectResponse(url.origin + url.pathname + "/" + url.search);

  const wrdauth = await (await getApplyTesterForURL(backendURL.toString()))?.getWRDAuth();
  return serveApp(req, url, parts[1], wrdauth ?? null, { requireDeveloper: true });
}

/** Serve a paddock app's index.html to the user logged in with the wrdauth settings, if the user may see the requested version */
async function serveApp(webRequest: WebRequest, url: URL, paddockName: string, wrdauth: WRDAuthPluginSettings | null, options: { requireDeveloper: boolean }): Promise<WebResponse> {
  if (!wrdauth?.wrdSchema || !wrdauth.cookieName)
    return errorPage(HTTPErrorCode.InternalServerError, "Paddocks require a site with wrdauth", url.origin);
  if (wrdauth.sameSite === "None") //the browser would send the login cookie along with the app's own requests
    return errorPage(HTTPErrorCode.InternalServerError, "Paddocks can't be used on sites with SameSite=None login cookies", url.origin);

  const session = await getCookieBasedUser(webRequest, wrd<WRDSchemaLike["wrd:idp"]>(wrdauth.wrdSchema), wrdauth);
  if (!session)
    return errorPage(HTTPErrorCode.Unauthorized, options.requireDeveloper ? "You need to log in to the WebHare backend to preview this application" : "You need to log in to use this application", url.origin);

  const versionParam = parseVersionParam(url.searchParams.get("version"));
  if (!versionParam)
    return errorPage(HTTPErrorCode.NotFound, "No such version", url.origin);

  let paddock: Paddock, version;
  try {
    const { wrdGuid } = await wrd<WRDSchemaLike["wrd:idp"]>(wrdauth.wrdSchema).getFields("wrdPerson", session.user, ["wrdGuid"], { allowMissing: true }) ?? { wrdGuid: "" };
    paddock = await openPaddock(paddockName, { actor: { userId: session.user, userGuid: wrdGuid } });
    if (options.requireDeveloper)
      paddock.requireRight("developer");
    version = await paddock.getVersion(versionParam);
  } catch (e) {
    if (e instanceof PaddockError && e.code === "access-denied")
      return errorPage(HTTPErrorCode.NotFound, options.requireDeveloper ? "No such paddock, or you may not preview it" : "No such version", url.origin); //users may not know whether a draft exists
    if (e instanceof PaddockError && e.code === "not-found")
      return errorPage(HTTPErrorCode.NotFound, versionParam === "published" ? "This application hasn't been published yet, or you don't have access to it" : "No such version", url.origin);
    throw e;
  }

  const index = await paddock.getFile("index.html", version.number);
  if (!index)
    return errorPage(HTTPErrorCode.NotFound, "This version of the application has no index.html", url.origin);

  const assetsPath = getPaddockAssetsPath(paddock.name, version);
  const token = createPaddockToken(paddock.id, version.number, session.user, session.tokenId);
  const injected = `<base href="${encodeString(url.origin + assetsPath, "attribute")}">` + getInjectedScript({ token, apiBase: url.origin + paddockAPIPath });
  const html = insertIntoHead(await index.resource.text(), injected);

  return createWebResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...getSandboxHeaders(getPaddockCSP(url.origin, assetsPath)),
    }
  });
}

function secretsMatch(expected: string, actual: string) {
  const lhs = Buffer.from(expected), rhs = Buffer.from(actual);
  return lhs.length === rhs.length && timingSafeEqual(lhs, rhs);
}

/** Serve the assets of paddocks: /.wh/ea/paddock/<paddock>/<version>-<secret>/<path> */
export async function paddockAssetsRouter(req: WebRequest): Promise<WebResponse> {
  const url = new URL(req.url);
  const parts = /^\/\.wh\/ea\/paddock\/([^/]+)\/([1-9][0-9]*)-([^/]+)\/(.+)$/.exec(url.pathname);
  if (!parts || !isValidPaddockName(parts[1]))
    return errorPage(HTTPErrorCode.NotFound, "Not found");

  const [, paddockName, versionNumber, secret, encodedPath] = parts;
  let path;
  try {
    path = decodeURIComponent(encodedPath);
  } catch {
    return errorPage(HTTPErrorCode.NotFound, "Not found");
  }
  const contentType = getContentType(path);
  if (!contentType || isUnservedFile(path))
    return errorPage(HTTPErrorCode.NotFound, "Not found");

  let paddock: Paddock, version;
  try {
    paddock = await openPaddock(paddockName);
    version = await paddock.getVersion(parseInt(versionNumber));
  } catch (e) {
    if (e instanceof PaddockError)
      return errorPage(HTTPErrorCode.NotFound, "Not found");
    throw e;
  }
  if (!secretsMatch(version.assetSecret, secret))
    return errorPage(HTTPErrorCode.NotFound, "Not found");

  const file = await paddock.getFile(path, version.number);
  if (!file)
    return errorPage(HTTPErrorCode.NotFound, "Not found");

  return createWebResponse(file.resource, {
    headers: {
      "Content-Type": contentType,
      //the files of a draft change, those of published and archived versions don't
      "Cache-Control": version.state === "draft" ? "no-store" : "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*", //module scripts and fonts are fetched in CORS mode from the app's opaque origin
      ...getSandboxHeaders(getPaddockCSP(url.origin, getPaddockAssetsPath(paddock.name, version))),
    }
  });
}
