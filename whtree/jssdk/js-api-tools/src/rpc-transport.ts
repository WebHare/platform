/* The HTTP side of the WebHare RPC clients (@webhare/rpc and @webhare/jsonrpc-client). It lives here and not in one of
   these packages because published packages can only use each other's main entrypoint. The clients differ in how they
   encode requests and responses, so that stays with the clients */

import { prependStackTrace, type StackTrace } from "./stacktracing";

/** A console log entry captured by the server while it handled an RPC
 * @internal
 */
export interface RPCConsoleLogItem {
  //TODO this is Serialized<ConsoleLogItem[]> - should probably rename it to SerializedToJSON and move to std or env ?
  /** Date when console function was called */
  when: string;
  /** `console` method that was called (eg 'log') */
  method: string;
  /** Logged data */
  data: string;
  /** Location of caller */
  location?: {
    filename: string;
    line: number;
    col: number;
    func: string;
  };
  /** Codecontext */
  codeContextId?: string;
}

/** Options for fetchRPC
 * @internal
 */
export interface RPCFetchOptions {
  /** Name of the invoked method, for logging */
  method: string;
  /** Log retries and failures */
  debug?: boolean;
  /** Prefix for log messages */
  logPrefix: string;
  /** Response callback. Invoked for every response, so also for those we retry. Errors it throws are not wrapped */
  onResponse?: (response: Response) => void;
  /** Call timeout */
  timeout?: number;
  /** Abort signal to cancel the RPC */
  signal?: AbortSignal;
  /** Retry on 429. Defaults to true if not present */
  retry429?: boolean;
}

/** Map the deprecated baseUrl option to baseURL. Checks presence rather than value so an explicit `undefined` or `""` still resets an inherited base URL
 * @internal
 */
export function normalizeBaseURLOption<O extends { baseURL?: string; baseUrl?: string }>(options: O): Omit<O, "baseUrl"> {
  if (!("baseUrl" in options))
    return options;
  const { baseUrl, ...rest } = options;
  return { ...rest, baseURL: rest.baseURL ?? baseUrl } as Omit<O, "baseUrl">;
}

/** Wait for the specified time, or until the signal is aborted */
async function waitOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted)
    return;

  await new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

/** Send a RPC request. Handles timeouts, aborts and throttling
 * @internal
 * @param url - URL to invoke
 * @param init - Options for fetch
 * @param options - How to handle the request
 * @returns The response. A timeout or abort still applies while you read its body
 * @throws If no response was received
 */
export async function fetchRPC(url: string, init: RequestInit, options: RPCFetchOptions): Promise<Response> {
  let timedOut = false, aborted = false;
  let abortController: AbortController | undefined;
  if (options.timeout || options.signal) {
    abortController = new AbortController;
    init = { ...init, signal: abortController.signal };

    if (options.timeout && options.timeout > 0)
      setTimeout(() => {
        timedOut = true;
        abortController?.abort();
      }, options.timeout);

    const onAbort = () => {
      aborted = true;
      abortController?.abort();
    };
    if (options.signal?.aborted) //its abort event has already fired
      onAbort();
    else
      options.signal?.addEventListener("abort", onAbort);
  }

  for (; ;) { //loop to handle "429 Too Many Requests"
    let response;
    try { //we should only guard the fetch call and specifically *not* the onResponse callback
      response = await fetch(url, init);
    } catch (exception) {
      if (options.debug)
        console.log(`${options.logPrefix} Exception invoking '${options.method}'`, exception);

      if (aborted)
        throw new Error(`RPC Aborted`);
      else if (timedOut)
        throw new Error(`RPC Timeout: timeout was set to ${options.timeout} milliseconds`);
      else
        throw new Error(`RPC Failed: exception: ${String(exception)}`, { cause: exception });
    }

    options.onResponse?.(response); //allow hooks to capture headers

    const retryAfterHeader = response.headers.get("Retry-After");
    if (response.status !== 429 || !retryAfterHeader || ("retry429" in options && !options.retry429))
      return response;

    const retryAfter = parseInt(retryAfterHeader);
    if (options.debug)
      console.warn(`${options.logPrefix} We are being throttled (429 Too Many Requests) - retrying after ${retryAfter} seconds`);

    await waitOrAbort(retryAfter * 1000, abortController?.signal); //if aborted, the next fetch fails immediately and reports it
  }
}

/** Show the console log entries captured by the server in our own console
 * @internal
 */
export function logRPCConsoleItems(items: RPCConsoleLogItem[]): void {
  for (const logitem of items) {
    //should we log 'when'? it's getting more and more noisy then though....
    //TODO should we match the remote's method (after validating) or just keep everything at 'log' ?
    console.log(`[remote:${logitem.method}] ${logitem.location ? `${logitem.location.filename.split("/").at(-1)}:${logitem.location.line}: ` : ''}${logitem.data}`);
  }
}

/** Create the error to throw when the server reports that an RPC failed
 * @internal
 * @param message - Error message from the server
 * @param trace - Stack trace from the server, if it sent one
 */
export function createRPCError(message: string, trace?: StackTrace): Error {
  const err = new Error(`RPC Error: ${message}`);
  if (trace) {
    try {
      prependStackTrace(err, trace);
    } catch (err2) {
      //ignore stacktrace manipulation error
    }
  }
  return err;
}

/** Log a failed RPC
 * @internal
 * @param error - The error that will be thrown
 * @param requestStack - Location of the call, if known
 */
export function logRPCError(error: Error, requestStack: StackTrace | null): void {
  console.group();
  console.warn("RPC failed:", error);
  if (requestStack) {
    console.warn("Stack at calling point");
    console.log(requestStack);
  }
  console.groupEnd();
}
