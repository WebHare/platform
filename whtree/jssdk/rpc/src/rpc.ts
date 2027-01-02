// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/rpc" {
  export interface KnownRPCServices {
    /* Filled by generated services.ts files */
  }
}

import { debugFlags, backendBase } from "@webhare/env";
import { type StackTrace, createRPCError, fetchRPC, logRPCConsoleItems, logRPCError, normalizeBaseURLOption, parseTrace, type PromisifyInterface, type RPCConsoleLogItem } from "@webhare/js-api-tools";
import { omit, parseTyped, stringify } from "@webhare/std";

//Preload interface definitions. To solve this cleaner we would have to do some sort of auto-inject but how to robustly do that accross IDEs/Tscs ?

//@ts-ignore Ignore if it doesn't exist. this line *must* remain a @ts-ignore
import type { } from "@mod-platform/generated/ts/services.ts";

function isAbsolute(url: string) {
  return url.startsWith("http:") || url.startsWith("https:");
}

function getBaseURL() {
  if (!backendBase)
    throw new Error(`You must set the baseURL option when using the RPC Client outside Webhare`);
  return isAbsolute(backendBase) ? backendBase : new URL(backendBase, location.origin);
}

export interface RPCClientOptions {
  /** Custom request update. Use to eg. set keepalive or add debug variables to the URL */
  onBeforeRequest?: (url: URL, requestInit: RequestInit & { headers: Headers }) => void;
  /** Response callback. Use this if you need to capture details on the incoming respones. May be invoked multiple times per request, eg due to 429 errors! */
  onResponse?: (response: Response) => void;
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
  /** Headers to submit (Eg Authorization) */
  headers?: Record<string, string>;
  /** Base URL for service paths */
  baseURL?: string;
  /** @deprecated Use baseURL */
  baseUrl?: string;
}

/** RPC Response format */
export type RPCResponse = ({
  /** Result. Not present if the function didn't return anything */
  result?: unknown;
} | {
  /** Error message */
  error: string;
  /** Captured stack trace (if 'etr' debugFlag is set) */
  trace?: StackTrace;
}) & {
  /** Captured console log entries (if 'etr' debugFlag is set) */
  consoleLog?: RPCConsoleLogItem[];
};

class RPCClient {
  readonly url: string;
  options: RPCClientOptions;

  constructor(url: string, options?: RPCClientOptions) {
    this.url = url;
    this.options = {
      timeout: 0,
      debug: false,
      ...normalizeBaseURLOption(options ?? {})
    };
  }

  get debug() {
    return this.options.debug || debugFlags.rpc;
  }

  invoke(method: string, params: unknown[]) {
    //build the URL, add profiling and function parameters where needed
    //We'll delay the baseurl calculation until the first call to allow for the backendBase to be set up
    const callurl = isAbsolute(this.url) ? new URL(this.url + method) : new URL(this.url + method, this.options.baseURL || getBaseURL());

    let requestStack: StackTrace | null = null;

    const fetchoptions: RequestInit & { headers: Headers } = {
      method: "POST",
      headers: new Headers({
        "Accept": "application/json",
        "Content-Type": "application/json; charset=utf-8",
        ...this.options.headers
      }),
      body: stringify(params, { typed: true }),
    };

    const pathName = typeof location !== "undefined" ? location.pathname : new URL(this.options.baseURL || getBaseURL()).pathname;
    if (pathName !== '/')
      callurl.searchParams.set("pathname", pathName);

    if (this.debug) {
      requestStack = parseTrace(new Error);
      console.log(`[rpc] Invoking '${method}'`, params);
    }

    this.options.onBeforeRequest?.(callurl, fetchoptions);
    return this.completeCall(method, requestStack, callurl.toString(), fetchoptions);
  }

  private async completeCall(method: string, requestStack: StackTrace | null, callurl: string, fetchoptions: RequestInit): Promise<unknown> {
    const response = await fetchRPC(callurl, fetchoptions, { ...this.options, method, debug: this.debug, logPrefix: "[rpc]" });

    let jsonresponse: RPCResponse;
    try {
      jsonresponse = parseTyped(await response.text());
      if (jsonresponse.consoleLog)
        logRPCConsoleItems(jsonresponse.consoleLog);

      if (this.debug)
        console.log(`[rpc] Received response to '${method}'`, omit(jsonresponse, ["consoleLog", "trace"]));
    } catch (exception) {
      if (this.debug)
        console.warn(`[rpc] Response was not valid JSON`, exception);
      throw new Error("RPC Failed: Invalid response received", { cause: exception });
    }

    if ("error" in jsonresponse) {
      const err = createRPCError(jsonresponse.error, jsonresponse.trace);
      if (this.options.debug)
        logRPCError(err, requestStack);
      throw err;
    }

    return jsonresponse.result;
  }
}

type ServiceBase<T> = {
  withOptions(options: RPCClientOptions): T & ServiceBase<T>;
};

class ServiceProxy<Service extends keyof KnownRPCServices | object> {
  client: RPCClient;

  constructor(client: RPCClient) {
    this.client = client;
  }

  get(target: object, prop: string, receiver: unknown) {
    if (["then", "catch", "finally"].includes(prop)) //do not appear like our object is a promise
      return undefined;

    if (prop === 'withOptions') { //create a withOptions function
      return (options: RPCClientOptions) => {
        const newoptions = {
          ...this.client.options,
          ...normalizeBaseURLOption(options),
          headers: { ...this.client.options.headers, ...options.headers }
        };
        return rpc(this.client.url as (Service extends keyof KnownRPCServices ? Service : string), newoptions);
      };
    }

    return (...args: unknown[]) => this.client.invoke(prop, args);
  }
}


// eslint-disable-next-line @typescript-eslint/no-explicit-any -- need any to not worry about the actual first arg
type OmitFirstArg<F> = F extends (x: any, ...args: infer P) => infer R ? (...args: P) => R : never;

export type OmitRPCContextArgs<ServiceType> = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- need any to not worry about the actual first arg
  [K in keyof ServiceType as ServiceType[K] extends (...a: any) => any ? K : never]: ServiceType[K] extends (...a: any[]) => void ? OmitFirstArg<ServiceType[K]> : never;
};


type ExtractInterface<Service extends object> = PromisifyInterface<Service> & ServiceBase<PromisifyInterface<Service>>;

/** Get the client interface type as would be returned by createClient
 * @typeParam Service - either the `module:service` name or the interface to implement. If you want to pass the implementation's type you should wrap it into `OmitRPCContextArgs`.
*/
export type GetRPCClientInterface<Service extends (keyof KnownRPCServices) | object> = Service extends keyof KnownRPCServices ? ExtractInterface<OmitRPCContextArgs<KnownRPCServices[Service]>> : Service extends object ? ExtractInterface<Service> : never;

/** Create a WebHare RPC client
  @param service - URL (https://<ORIGIN>/.wh/rpc/module/service/) or service name (module:service) to invoke
*/
export function rpc<Service extends keyof KnownRPCServices>(service: Service, options?: RPCClientOptions): GetRPCClientInterface<Service>;
export function rpc<Service extends keyof KnownRPCServices>(service: string, options?: RPCClientOptions): GetRPCClientInterface<Service>;
export function rpc<Service extends object>(service: Service extends keyof KnownRPCServices ? Service : string, options?: RPCClientOptions): GetRPCClientInterface<Service>;

export function rpc<Service extends keyof KnownRPCServices | object>(service: Service extends keyof KnownRPCServices ? Service : string, options?: RPCClientOptions): GetRPCClientInterface<Service> {
  //NOTE: needed the separate overloads to get Intellisense to list the known services for createRPClient's first argument

  if (!service)
    throw new Error(`You must specify either a WebHare rpcService name or a full URL`);

  const servicematch = service.match(/^([a-z0-9_]+):([a-z0-9_]+)$/);
  if (servicematch)
    service = `/.wh/rpc/${servicematch[1]}/${servicematch[2]}/` as (Service extends keyof KnownRPCServices ? Service : string);
  else if (!service.endsWith('/'))
    throw new Error(`Service URL must end in a slash`);

  const rpcclient = new RPCClient(service, options);
  return new Proxy({}, new ServiceProxy<GetRPCClientInterface<Service>>(rpcclient)) as GetRPCClientInterface<Service>;
}
