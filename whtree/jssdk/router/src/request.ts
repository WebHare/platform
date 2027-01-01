import type { WebRequestInfo } from "@mod-system/js/internal/types";
import type { DebugFlags } from "@webhare/env/src/envbackend";
import { getDebugSettings } from "./debug";
import type { Transferable as TransferListItem } from "node:worker_threads";
import type { AnyWRDSchema } from "@webhare/wrd";
import Busboy from "@fastify/busboy";
import { getCachedHostedSites, isExplicitlyHostedURL } from "@mod-platform/js/webserver/config";

const validmethods = ["GET", "PUT", "POST", "DELETE", "OPTIONS", "HEAD", "PATCH", "TRACE"] as const;

export type HTTPMethod = typeof validmethods[number];

export type WebRequestTransferData = {
  method: HTTPMethod;
  url: string;
  headers: Array<[string, string]>;
  clientWebServer: number;
  clientIp: string;
  body: ArrayBuffer | null;
  baseURL: string;
  localPath: string;
  hasHostedOrigin?: boolean;
};

export type RPCContext = {
  /** The RPC request */
  request: SupportedRequestSubset & { clientIp: string }; //reduced to SupportedRequestSubset so we can move towards Response without users expecting any WebResponse-unique fields
  /** The function/method invoked (unrelated to the request.method which is currently always POST for WebHare RPCs) */
  method: string;
  /** Get the URL of the caller. Returns null if the caller's Origin or Referer isn't the host of the request or another URL configured for this WebHare */
  getOriginURL: () => string | null;
  /** Get the WRDAuth verified user that made the call (based on either login cookie or authorization header ) */
  getRequestUser: (wrdSchema: AnyWRDSchema) => Promise<number | null>;
  /** Response headers */
  responseHeaders: Headers;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- no RPC matches unknown, we need to accept any argument
export type RPCAPI = Record<string, (context: RPCContext, ...args: any[]) => unknown | Promise<unknown>>;

export type RPCFilter = (context: RPCContext, args: unknown[]) => Promise<{ result?: unknown } | void> | { result?: unknown } | void;

//TODO ideally we'll support the full Request interface so that some calls can rely on a public interface https://developer.mozilla.org/en-US/docs/Web/API/Request instead of WebRequest
export type SupportedRequestSubset = Pick<Request, "method" | "headers" | "url" | "blob" | "json" | "text" | "formData">;

/** Get the URL whose origin the client claims to be on: the Origin or Referer header if present, and otherwise the request URL (if it's not a browser invoking us)
  @returns The URL or null if the header isn't a http(s) URL (eg 'Origin: null', sent for opaque origins) */
function getClaimedOrigin(headers: Headers, requestURL: string): URL | null {
  const url = URL.parse(headers.get("origin") || headers.get("referer") || requestURL);
  return url && ["http:", "https:"].includes(url.protocol) ? url : null;
}

/** Check whether the Origin or Referer header refers to another host than the request, but one that's explicitly configured for one of our webservers.
    Determined when creating a request, as getOriginURL isn't async
    @param clientHost - Host (and optional port) the visitor used, if requestURL has the host from the webserver's base URL instead. Also accepted as origin */
export async function checkHostedOrigin(headers: Headers, requestURL: string, clientHost?: string): Promise<boolean> {
  const origin = getClaimedOrigin(headers, requestURL);
  if (!origin || origin.hostname === URL.parse(requestURL)?.hostname)
    return false; //no need to look up the hosts
  if (clientHost && origin.hostname === URL.parse(`http://${clientHost}/`)?.hostname)
    return true;
  return isExplicitlyHostedURL(await getCachedHostedSites(), origin);
}

/** Reconstruct the client's URL based on a pathname and the Origin or Referer header, and on requesturl otherwise (if it's not a browser invoking us).
    Clients can send any Origin or Referer, so these are only used if they refer to the host of the request or to a hostname explicitly configured
    for one of our webservers (hostnames that only match a wildcard alias aren't accepted)
  @param req - Request object. Other hosts than that of the request are only accepted for a WebRequest: we can't look them up for a plain Request
  @param pathname - Local path as specified by app. Browsers should pass `location.pathname`. The URL may or may not start with a slash but may not be a full url.
  @returns The pathname rebased to the actual origin URL or null if we couldn't safely determine it */
export function getOriginURL(req: SupportedRequestSubset & { hasHostedOrigin?: boolean }, pathname: string): string | null {
  if (pathname.match(/^[a-zA-Z-0-9]*:/) || pathname.startsWith("//"))
    return null; //looks like a full url, not good

  /* Don't fall back to the request URL if we don't accept the header: callers may use us to verify that a request came from our own pages */
  const origin = getClaimedOrigin(req.headers, req.url);
  if (!origin || (origin.hostname !== new URL(req.url).hostname && !req.hasHostedOrigin))
    return null;

  return origin.origin + (pathname.startsWith('/') ? '' : '/') + pathname;
}

export function expandCookies(cookieHeader: string | null): Record<string, string> {
  const retval: Record<string, string> = {};
  if (!cookieHeader)
    return retval;

  const cookies = cookieHeader.split(';');
  for (let cookietok of cookies) {
    cookietok = cookietok.trim();
    const eqIdx = cookietok.indexOf('=');
    if (eqIdx < 0)
      continue;
    const cookiename = cookietok.substring(0, eqIdx);
    const cookievalue = cookietok.substring(eqIdx + 1);
    retval[cookiename] = decodeURIComponent(cookievalue);
  }
  return retval;
}

export interface WebRequest extends SupportedRequestSubset {
  ///HTTP Method, eg "get", "post"
  readonly method: HTTPMethod;
  ///Full original request URL
  readonly url: string;
  ///Request headers
  readonly headers: Headers;
  ///Client webserver ID
  readonly clientWebServer: number;
  ///Client remote IP address
  readonly clientIp: string;
  ///Whether the Origin or Referer refers to another hostname than that of the url, but one we accept (see checkHostedOrigin). Used by getOriginURL
  readonly hasHostedOrigin?: boolean;

  ///Request body as text
  text(): Promise<string>;
  ///Request body as JSON
  json(): Promise<unknown>;
  ///Request body as Blob
  blob(): Promise<Blob>;

  //Base URL for this route. Usually https://example.net/ but when forwarding to a deeper router this will get updated
  readonly baseURL: string;
  //Local path inside this route (URL decoded, lowercase, no variables, does not start with a slash)
  readonly localPath: string;


  /** This returns all the cookies originally sent by the client. They are not decrypted.
      @returns - The cookies
  */
  getAllCookies(): Record<string, string>;

  /** This returns a single cookie originally sent by the client. It is not decrypted.
      @param name - The name of the cookie
      @returns - The cookie value or null if not found
  */
  getCookie(name: string): string | null;

  /** The return value only contains the trusted flags set in this request (from both cookies and URL - either signed or part of the subset of flags that do not need a signature)
      You should normally use debugFlags from \@webhare/env - request specific flags will be merged into this set for the current code context.
  */
  getDebugSettings(): { flags: DebugFlags };

  /** Calculate origin of a request using the Origin or Referer header, if these refer to the host of the request or a hostname configured for this WebHare
      @param pathname - Local path as specified by app. Browsers should pass `location.pathname`. The URL may or may not start with a slash but may not be a full url. Leave empty to get just a URL to the root
      @returns The pathname rebased to the actual origin URL or null if we couldn't safely determine it */
  getOriginURL(pathname: string): string | null;

  encodeForTransfer(): { value: WebRequestTransferData; transferList: TransferListItem[] };
}

export class IncomingWebRequest implements WebRequest {
  readonly method: HTTPMethod;
  readonly headers: Headers;
  readonly url: string;
  readonly clientWebServer: number;
  readonly clientIp: string;
  /** Result of checkHostedOrigin. If not set, getOriginURL only accepts the host of the request itself */
  hasHostedOrigin: boolean;
  private readonly __body: ArrayBuffer | null;

  constructor(url: string, options?: { method?: HTTPMethod; headers?: Headers | Record<string, string>; body?: ArrayBuffer | null; clientWebServer?: number; clientIp?: string; clientBinding?: number; hasHostedOrigin?: boolean }) {
    this.url = url;
    if (options?.method !== undefined) {
      if (!validmethods.includes(options.method)) {
        //Migration code
        if (validmethods.includes(options.method!.toUpperCase() as HTTPMethod))
          throw new Error(`Invalid method '${options.method}' - convert to uppercase!`);

        throw new Error(`Invalid method '${options.method}', must be one of: ${validmethods.join(", ")}`);
      }

      this.method = options.method;
    } else {
      this.method = "GET";
    }

    //TODO record binding or deprecate that?
    this.clientWebServer = options?.clientWebServer || 0;
    this.clientIp = options?.clientIp || "";
    this.hasHostedOrigin = options?.hasHostedOrigin || false;
    this.method = options?.method || "GET";
    this.headers = options?.headers ? (options.headers instanceof Headers ? options.headers : new Headers(options.headers)) : new Headers;
    this.__body = options?.body || null;
  }

  async text() {
    return this.__body ? new TextDecoder().decode(this.__body) : "";
  }
  async json() {
    return JSON.parse(this.__body ? new TextDecoder().decode(this.__body) : "");
  }
  async blob() {
    return new Blob([this.__body || new ArrayBuffer(0)]);
  }

  get baseURL() {
    return new URL("/", this.url).toString();
  }

  get localPath() {
    return decodeURIComponent(new URL(this.url).pathname).toLowerCase().substring(1);
  }

  getAllCookies(): Record<string, string> {
    return expandCookies(this.headers.get("cookie"));
  }

  getCookie(name: string): string | null {
    const allCookies = this.getAllCookies();
    return allCookies[name] ?? null;
  }

  getDebugSettings(): { flags: DebugFlags } {
    return getDebugSettings(this);
  }

  getOriginURL(pathname: string): string | null {
    return getOriginURL(this, pathname);
  }

  encodeForTransfer(): { value: WebRequestTransferData; transferList: TransferListItem[] } {
    return {
      value: {
        method: this.method,
        url: this.url.toString(),
        headers: Array.from(this.headers.entries()),
        clientWebServer: this.clientWebServer,
        clientIp: this.clientIp,
        body: this.__body,
        baseURL: this.baseURL,
        localPath: this.localPath,
        hasHostedOrigin: this.hasHostedOrigin
      },
      transferList: this.__body ? [this.__body] : []
    };
  }

  async formData(): Promise<FormData> {
    const ctype = this.headers.get("content-type");
    if (ctype?.includes("application/x-www-form-urlencoded")) {
      const txt = await this.text();
      const formData = new FormData();
      const params = new URLSearchParams(txt);
      for (const [key, value] of params) {
        formData.append(key, value);
      }
      return formData;
    }

    if (ctype?.includes("multipart/form-data"))
      return new Promise<FormData>((resolve, reject) => {
        const busboy = new Busboy({
          headers: { "content-type": this.headers.get("content-type") || '' },
          limits: { fieldSize: Infinity } //by default fields are silently truncated at 1 MiB
        });
        const entries: Array<Promise<{ name: string; value: string | File }>> = []; //in the order of the request body
        busboy.on("field", (name, value) => {
          entries.push(Promise.resolve({ name, value }));
        });
        busboy.on("file", (name, file, filename, encoding, mimetype) => {
          const entry = (async () => {
            const chunks: Uint8Array<ArrayBuffer>[] = [];
            for await (const chunk of file)
              chunks.push(chunk);
            return { name, value: new File(chunks, filename || "", { type: mimetype }) }; //filename is undefined if no file was selected
          })();
          entry.catch(reject); //'finish' may never follow if reading a file fails
          entries.push(entry);
        });
        busboy.on("finish", () => { //we may still be reading the files at this point
          Promise.all(entries).then(list => {
            const formData = new FormData();
            for (const { name, value } of list)
              formData.append(name, value);
            resolve(formData);
          }).catch(reject);
        });
        busboy.on("error", reject);
        busboy.end(this.__body ? Buffer.from(this.__body) : undefined);
      });

    throw new Error(`Unsupported content-type '${ctype}' for formData`);
  }
}

class ForwardedWebRequest implements WebRequest {
  readonly baseURL: string;
  readonly localPath: string;
  private readonly original: WebRequest;

  constructor(original: WebRequest, newbaseurl: string) {
    this.baseURL = newbaseurl;
    this.localPath = decodeURIComponent(original.url.toString().substring(newbaseurl.length).replace(/\?.*$/, "")).toLowerCase(); //remove the query before decoding, as the path may contain an escaped '?'
    this.original = original;
  }

  get method() { return this.original.method; }
  get url() { return this.original.url; }
  get headers() { return this.original.headers; }
  get clientWebServer() { return this.original.clientWebServer; } //FIXME is this corrrect or should it be updated for the new URL ?
  get clientIp() { return this.original.clientIp; }
  get hasHostedOrigin() { return this.original.hasHostedOrigin; }
  async text() { return this.original.text(); }
  async json() { return this.original.json(); }
  async blob() { return this.original.blob(); }
  async formData() { return this.original.formData(); }

  getAllCookies(): Record<string, string> { return this.original.getAllCookies(); }
  getCookie(name: string): string | null { return this.original.getCookie(name); }

  getDebugSettings(): { flags: DebugFlags } { return this.original.getDebugSettings(); }
  getOriginURL(pathname: string) { return this.original.getOriginURL(pathname); }

  encodeForTransfer() {
    const encoded = this.original.encodeForTransfer();
    encoded.value.baseURL = this.baseURL;
    encoded.value.localPath = this.localPath;
    return encoded;
  }
}

/** Create a request without looking up whether its origin is hosted by us. Only throws if the request itself is invalid (eg. an unsupported method)
    @returns Request. The caller must still set hasHostedOrigin */
export async function newUncheckedWebRequestFromInfo(req: WebRequestInfo): Promise<IncomingWebRequest> {
  //'req' is from Harescript and thus uses HareScript Blobs, but that should not leak into the JS Router objects
  const body = req.body ? await req.body.arrayBuffer() : null;
  return new IncomingWebRequest(req.url, { method: req.method, headers: req.headers, body, clientIp: req.sourceip, clientWebServer: req.webserver, clientBinding: req.binding });
}

export async function newWebRequestFromInfo(req: WebRequestInfo): Promise<WebRequest> {
  const webreq = await newUncheckedWebRequestFromInfo(req);
  webreq.hasHostedOrigin = await checkHostedOrigin(webreq.headers, webreq.url);
  return webreq;
}

export function newForwardedWebRequest(req: WebRequest, suburl: string): WebRequest {
  const newbaseurl = req.baseURL + suburl;
  if (!req.url.toString().startsWith(newbaseurl))
    throw new Error(`The suburl added must be a part of the original base url`);
  if (newbaseurl.includes("?"))
    throw new Error(`The suburl added may not add search/query parameters to the URL`);

  return new ForwardedWebRequest(req, newbaseurl);
}

export function createWebRequestFromTransferData(encoded: WebRequestTransferData): WebRequest {
  return new TransferredWebRequest(encoded);
}

class TransferredWebRequest extends IncomingWebRequest {
  readonly __baseURL: string;
  readonly __localPath: string;

  get baseURL() {
    return this.__baseURL;
  }

  get localPath() {
    return this.__localPath;
  }

  constructor(encoded: WebRequestTransferData) {
    super(encoded.url, {
      method: encoded.method,
      headers: new Headers(encoded.headers),
      body: encoded.body,
      clientIp: encoded.clientIp,
      clientWebServer: encoded.clientWebServer,
      hasHostedOrigin: encoded.hasHostedOrigin
    });
    this.__baseURL = encoded.baseURL;
    this.__localPath = encoded.localPath;
  }
}
