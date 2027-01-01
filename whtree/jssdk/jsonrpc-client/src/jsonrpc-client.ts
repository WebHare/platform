// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/jsonrpc-client" {
}

import { debugFlags, backendBase } from "@webhare/env";
import { type StackTrace, createRPCError, fetchRPC, logRPCConsoleItems, logRPCError, normalizeBaseURLOption, parseTrace, type PromisifyInterface, type RPCConsoleLogItem } from "@webhare/js-api-tools";

//just number RPCs globally instead of per server, makes debug ouput more useful
let globalseqnr = 0;

export interface RPCCallOptions {
  /** Append function name to URLs. Purely for better logging/visibility as the WebHare JSONRPC server will ignore it */
  addfunctionname?: boolean;
  /** Custom URL marker */
  urlappend?: string;
  /** Call timeout */
  timeout?: number;
  /** Abort signal to cancel the RPC */
  signal?: AbortSignal;
  /** Retry on 429 */
  retry429?: boolean;
  /** Silent - do not log errors */
  silent?: boolean;
  /** Debug (Follows 'rpc' debugflag if not explicity specified) */
  debug?: boolean;
  /** Wrap result with response info */
  wrapresult?: boolean;
  keepalive?: boolean;
  /** Headers to submit (Eg Authorization) */
  headers?: Record<string, string>;
  /** Base URL for service paths */
  baseURL?: string;
  /** @deprecated Use baseURL */
  baseUrl?: string;
  /** Overide fetch credentials option (defaults to same-origin) */
  credentials?: RequestCredentials;
}

export type RequestID = number | string | null;

export interface JSONRPCBaseResponse {
  id: RequestID;
  debug?: {
    consoleLog: RPCConsoleLogItem[];
  };
}

export interface JSONRPCSuccesfulResponse extends JSONRPCBaseResponse {
  error: null;
  result: unknown;
}

export interface JSONRPCErrorResponse extends JSONRPCBaseResponse {
  result: null;
  error: {
    code: number;
    message: string;
    data?: {
      trace?: StackTrace;
    };
  };
}

export type JSONRPCResponse = JSONRPCSuccesfulResponse | JSONRPCErrorResponse;

function getDebugAppend() {
  if (typeof window !== "undefined" && typeof window.location !== "undefined") {
    const urldebugvar = new URL(window.location.href).searchParams.get("wh-debug");
    if (urldebugvar)
      return '?wh-debug=' + encodeURIComponent(urldebugvar);
  }
  return '';
}

/** Invokes (WebHare) JSON/RPC
    @param url - URL to invoke (leave empty or pass no parameters at all to callback to the current page)
    */
class RPCClient {
  url: string;
  addfunctionname: boolean;
  urlappend: string;
  options: RPCCallOptions;
  whservicematch: RegExpMatchArray | null;

  constructor(url: string, options?: RPCCallOptions) {
    this.options = {
      timeout: 0,
      debug: false,
      ...normalizeBaseURLOption(options ?? {})
    };

    if (!url)
      throw new Error(`You must specify either a WebHare service name or a full URL`);

    this.url = url;
    this.whservicematch = this.url.match(/^([a-z0-9_]+):([a-z0-9_]+)$/);
    //if shorthand syntax is used, we know we're talking to our local webhare. add function names and the profiling flag if needed
    this.addfunctionname = this.options.addfunctionname !== undefined ? this.options.addfunctionname : Boolean(this.whservicematch);
    this.urlappend = this.options.urlappend !== undefined ? this.options.urlappend : this.whservicematch ? getDebugAppend() : "";
  }

  get debug() {
    return this.options.debug || debugFlags.rpc;
  }

  //calculate the final URL. delayed here so services can be created on import (getDefaultRPCBase may require waiting for service.ready)
  private getURL() {
    //wh_services are always in the root (and soon inside /.wh)
    const url = this.whservicematch ? `/wh_services/${this.whservicematch[1]}/${this.whservicematch[2]}` : this.url;
    if (url.match(/^https?:\/\//))
      return url;

    if (this.options.baseURL)
      return new URL(url, this.options.baseURL).toString();
    else if (backendBase)
      return backendBase + (backendBase.endsWith('/') && url.startsWith('/') ? url.substring(1) : url);
    else
      throw new Error(`You must set the baseURL option when using the JSONRPC Client without a full URL outside Webhare`);
  }

  invoke(method: string, params: unknown[]) {
    //build the URL, add profiling and function parameters where needed
    let callurl = this.getURL();
    if (this.addfunctionname) //simplifies log analysis, ignored by the server
      callurl += `/${method}`;
    callurl += this.urlappend;

    const id = ++globalseqnr;
    let requestStack: StackTrace | null = null;

    if (this.debug) {
      requestStack = parseTrace(new Error);
      console.log(`[rpc] #${id} Invoking '${method}'`, params, callurl);
    }

    const fetchoptions: RequestInit = {
      method: "POST",
      credentials: this.options.credentials || 'same-origin', //this is the default since 2017-08-25, but Edge pre-18 is still around and will fail here
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json; charset=utf-8",
        ...this.options.headers
      },
      body: JSON.stringify(
        {
          id: id,
          method: method,
          params: params || []
        }),
      keepalive: Boolean(this.options.keepalive)
    };

    return this.completeCall(method, requestStack, id, callurl, fetchoptions);
  }

  private async completeCall(method: string, requestStack: StackTrace | null, id: number, callurl: string, fetchoptions: RequestInit): Promise<unknown> {
    const response = await fetchRPC(callurl, fetchoptions, { ...this.options, method, debug: this.debug, logPrefix: `[rpc] #${id}` });

    let jsonresponse;
    try {
      jsonresponse = await response.json() as JSONRPCResponse;
      if (jsonresponse?.debug) {
        if (jsonresponse.debug.consoleLog)
          logRPCConsoleItems(jsonresponse.debug.consoleLog);

        delete jsonresponse.debug; //reduce noise in later logs
      }

      if (this.debug)
        console.log(`[rpc] #${id} Received response to '${method}'`, jsonresponse);
    } catch (exception) {
      if (this.debug)
        console.warn(`[rpc] #${id} Response was not valid JSON`, exception);
    }

    if (!jsonresponse)
      throw new Error("RPC Failed: Invalid JSON/RPC response received");

    if (jsonresponse?.error) {
      const err = createRPCError(jsonresponse.error.message || "Unknown error", jsonresponse.error.data?.trace);
      if (!this.options.silent)
        logRPCError(err, requestStack);
      throw err;
    }

    if (response.status === 200 && jsonresponse && jsonresponse.id !== id)
      throw new Error("RPC Failed: Invalid JSON/RPC response received");

    if (this.options.wrapresult) {
      return {
        status: response.status,
        result: jsonresponse.result || null,
        error: jsonresponse.error || null,
        retryafter: response.headers.get("Retry-After") ? parseInt(response.headers.get("Retry-After") || "") : null
      };
    }

    return jsonresponse.result;
  }
}

type ServiceBase<T> = {
  withOptions(options: RPCCallOptions): T & ServiceBase<T>;
};

class ServiceProxy<T> {
  client: RPCClient;

  constructor(client: RPCClient) {
    this.client = client;
  }

  get(target: object, prop: string, receiver: unknown) {
    if (prop === 'withOptions') { //create a withOptions function
      return (options: RPCCallOptions) => {
        const newoptions = {
          ...this.client.options,
          ...normalizeBaseURLOption(options),
          headers: { ...this.client.options.headers, ...options.headers }
        };
        return createClient<T>(this.client.url, newoptions);
      };
    }

    return (...args: unknown[]) => this.client.invoke(prop, args);
  }
}


/** Creates an async version of the functions in a class
 * @typeParam ServiceType - Type definition of the service class that implements this service.
*/
type ConvertToRPCInterface<ServiceType> = PromisifyInterface<ServiceType, `_${string}` | "close" | "emit">;

/** Get the client interface type as would be returned by createClient */
export type GetClientInterface<Client> = ConvertToRPCInterface<Client> & ServiceBase<ConvertToRPCInterface<Client>>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- If you don't care to type the service, just assume it can do anything
export function createClient<Client = any>(servicename: string, options?: RPCCallOptions): GetClientInterface<Client> {
  const rpcclient = new RPCClient(servicename, options);
  return new Proxy({}, new ServiceProxy<Client>(rpcclient)) as GetClientInterface<Client>;
}
