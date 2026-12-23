import type { WebRequestInfo } from "@mod-system/js/internal/types";
import type { DebugFlags } from "@webhare/env/src/envbackend";
import { getDebugSettings } from "./debug";
import type { Transferable as TransferListItem } from "node:worker_threads";
import type { AnyWRDSchema } from "@webhare/wrd";
import Busboy from "@fastify/busboy";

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
};

export type RPCContext = {
  /** The RPC request */
  request: SupportedRequestSubset & { clientIp: string }; //reduced to SupportedRequestSubset so we can move towards Response without users expecting any WebResponse-unique fields
  /** The function/method invoked (unrelated to the request.method which is currently always POST for WebHare RPCs) */
  method: string;
  /** Get the URL of the caller */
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

/** Reconstruct the client's URL based on a pathname and unforgable headers (Origin or Referer) and on requesturl otherwise (if it's not a browser invoking us)
  @param req - Request object
  @param pathname - Local path as specified by app. Browsers should pass `location.pathname`. The URL may or may not start with a slash but may not be a full url.
  @returns The pathname rebased to the actual origin URL or null if we couldn't safely determine it */
export function getOriginURL(req: SupportedRequestSubset, pathname: string): string | null {
  if (pathname.match(/^[a-zA-Z-0-9]*:/) || pathname.startsWith("//"))
    return null; //looks like a full url, not good

  //Origin or Referer headers we can't parse (eg 'Origin: null', sent for opaque origins) mean we can't determine the origin
  let origin: string | null = null;
  const originHeader = req.headers.get("origin");
  const referrer = req.headers.get("referer");
  if (originHeader)
    origin = URL.parse(originHeader)?.origin ?? null;
  else if (referrer)
    origin = URL.parse(referrer)?.origin ?? null;
  else //neither header, so not sent cross-origin by a browser
    origin = new URL(req.url).origin;

  if (!origin || origin === "null") //'null' is the origin of eg file: and data: URLs
    return null;

  return origin + (pathname.startsWith('/') ? '' : '/') + pathname;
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

  /** Calculate origin of a request using unforgable headers (Origin or Referer)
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
  private readonly __body: ArrayBuffer | null;

  constructor(url: string, options?: { method?: HTTPMethod; headers?: Headers | Record<string, string>; body?: ArrayBuffer | null; clientWebServer?: number; clientIp?: string; clientBinding?: number }) {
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
        localPath: this.localPath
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
        const busboy = new Busboy({ headers: { "content-type": this.headers.get("content-type") || '' } });
        const formData = new FormData();
        busboy.on("field", (fieldname, val) => {
          formData.append(fieldname, val);
        });
        busboy.on("file", (fieldname, file, filename, encoding, mimetype): void =>
          void (async function () {
            const chunks: Uint8Array<ArrayBuffer>[] = [];
            for await (const chunk of file)
              chunks.push(chunk);
            formData.append(fieldname, new File(chunks, filename, { type: mimetype }));
          })());
        busboy.on("finish", () => {
          resolve(formData);
        });
        busboy.on("error", (err: string) => {
          throw new Error(err);
        });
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

export async function newWebRequestFromInfo(req: WebRequestInfo): Promise<WebRequest> {
  //'req' is from Harescript and thus uses HareScript Blobs, but that should not leak into the JS Router objects
  const body = req.body ? await req.body.arrayBuffer() : null;
  return new IncomingWebRequest(req.url, { method: req.method, headers: req.headers, body, clientIp: req.sourceip, clientWebServer: req.webserver, clientBinding: req.binding });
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
      clientWebServer: encoded.clientWebServer
    });
    this.__baseURL = encoded.baseURL;
    this.__localPath = encoded.localPath;
  }
}
