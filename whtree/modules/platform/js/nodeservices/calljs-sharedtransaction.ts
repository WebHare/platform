/* Support for CallJS sharetransaction: running the queries of the invoked function in the primary transaction of the
   native HareScript caller.

   The function runs in a CallJS worker and uses a whdb connection that sends its PostgreSQL protocol messages to the
   CallJS service in the main thread over a MessagePort. The service forwards them as requests over the link to the
   HareScript VM, which is waiting for the call to complete. HareScript runs them on its own connection with
   __PGSQL_RUNSHAREDPROTOCOL and returns the server's responses.

   JavaScript finish handlers can't run in the caller's work, as the caller commits after the call has completed. The
   WHFS and WRD finish handlers pass their calls on to the caller's own WHFS and WRD commit handlers instead
   (finishHandlerFactory's forwardToHost), using 'finishhandler' requests over the same channel.
*/

import { WebHareBlob } from "@webhare/services";
import type { BackendEventData } from "@webhare/services/src/backendevents";
import { createSharedConnection } from "@webhare/whdb/src/connection-postgrease";
import { __useSharedTransaction } from "@webhare/whdb/src/impl";
import type { MessagePort } from "node:worker_threads";

export type SharedTransactionRequest = {
  type: "pgmessages";
  messages: Uint8Array;
} | {
  type: "broadcastoncommit";
  event: string;
  data: BackendEventData | null;
} | {
  type: "finishhandler";
  handler: string;
  method: string;
  args: unknown[];
};

/** Sends a request for the shared transaction to the HareScript caller and returns its result */
export type SharedTransactionRequester = (request: SharedTransactionRequest) => Promise<unknown>;

type PortRequest = { id: number; request: SharedTransactionRequest };
type PortResponse = { id: number; result: unknown } | { id: number; error: string };

/** Forward a request for the shared transaction to the HareScript caller
 * @param sendRequest - Sends a request over the link to the caller (BackendServiceConnection[requestFromClient])
 * @param token - Token identifying the call, so HareScript can reject requests for calls that already finished
 * @param request - The request
 */
export async function forwardSharedTransactionRequest(sendRequest: (message: object) => Promise<unknown>, token: string, request: SharedTransactionRequest): Promise<unknown> {
  if (request.type === "pgmessages") {
    const response = await sendRequest({
      type: "calljs-pgmessages",
      token,
      messages: WebHareBlob.from(Buffer.from(request.messages)),
    }) as { messages?: WebHareBlob };
    if (!response?.messages)
      throw new Error(`Invalid response from HareScript to a shared transaction request`);
    return new Uint8Array(await response.messages.arrayBuffer());
  }
  if (request.type === "broadcastoncommit") {
    //Don't name the cell 'event', HareScript would take the request for an event emitted by the service
    await sendRequest({ type: "calljs-broadcastoncommit", token, eventname: request.event, eventdata: request.data });
    return null;
  }
  if (request.type === "finishhandler") {
    const response = await sendRequest({ type: "calljs-finishhandler", token, handler: request.handler, method: request.method, args: request.args }) as { result?: unknown };
    return response?.result ?? null;
  }
  throw new Error(`Unknown shared transaction request type '${(request as { type: string }).type}'`);
}

/** Handle the requests for the shared transaction a worker sends over a port (runs in the main thread)
 * @returns Function to call when the call has completed. Requests received after that are rejected
 */
export function handleSharedTransactionPort(port: MessagePort, forward: SharedTransactionRequester): () => void {
  let closed = false;
  port.on("message", (message: PortRequest) => {
    void (async () => {
      let response: PortResponse;
      try {
        if (closed)
          throw new Error(`The CallJS call sharing this transaction has already finished`);
        response = { id: message.id, result: await forward(message.request) };
      } catch (e) {
        response = { id: message.id, error: (e as Error)?.message ?? String(e) };
      }
      if (!closed)
        port.postMessage(response, "result" in response && response.result instanceof Uint8Array ? [response.result.buffer as ArrayBuffer] : []);
    })();
  });
  return () => {
    closed = true;
    port.close();
  };
}

/** Get a requester that sends the requests over a port to the main thread (runs in the worker) */
export function getSharedTransactionPortRequester(port: MessagePort): SharedTransactionRequester {
  let nextId = 0;
  let closed = false;
  const pending = new Map<number, PromiseWithResolvers<unknown>>();

  port.on("message", (response: PortResponse) => {
    const defer = pending.get(response.id);
    pending.delete(response.id);
    if ("error" in response)
      defer?.reject(new Error(response.error));
    else
      defer?.resolve(response.result);
  });
  port.on("close", () => {
    closed = true;
    for (const defer of pending.values())
      defer.reject(new Error(`The CallJS call sharing this transaction has already finished`));
    pending.clear();
  });
  port.unref(); //pending requests keep the call (and thus the worker) busy anyway

  return (request: SharedTransactionRequest) => {
    if (closed)
      throw new Error(`The CallJS call sharing this transaction has already finished`);
    const id = ++nextId;
    const defer = Promise.withResolvers<unknown>();
    pending.set(id, defer);
    port.postMessage({ id, request } satisfies PortRequest);
    return defer.promise;
  };
}

/** Set up the current code context to run its queries in the shared transaction
 * @param requester - Sends requests to the HareScript caller
 * @param workOpen - Whether the caller has work open
 * @returns Function to call when the invoked function has completed. It waits for the requests that pass on broadcasts
 *   and finish handler calls, and closes the connection
 */
export async function setupSharedTransaction(callRequester: SharedTransactionRequester, workOpen: boolean): Promise<() => Promise<void>> {
  //Refuse requests after the call completed (eg. from promises the function didn't wait for): the caller has moved on
  let finished = false;
  const requester: SharedTransactionRequester = request => {
    if (finished)
      throw new Error(`The CallJS call sharing this transaction has already finished`);
    return callRequester(request);
  };

  const client = await createSharedConnection(async messages => {
    const response = await requester({ type: "pgmessages", messages });
    if (!(response instanceof Uint8Array))
      throw new Error(`No response from HareScript to a shared transaction request`);
    return Buffer.from(response.buffer, response.byteOffset, response.byteLength);
  });

  //Requests whose result the function doesn't need, but which must reach HareScript before the call completes
  const pendingRequests = new Set<Promise<unknown>>();
  let firstFailure: { error: unknown } | undefined;
  const trackRequest = (request: SharedTransactionRequest) => {
    const promise = requester(request);
    pendingRequests.add(promise);
    //we'll report the first error when the call completes
    promise.then(() => pendingRequests.delete(promise), error => {
      pendingRequests.delete(promise);
      firstFailure ??= { error };
    });
    return promise;
  };

  const conn = __useSharedTransaction(client, {
    name: "the HareScript caller",
    workOpen,
    broadcastOnCommit(event: string, data?: BackendEventData) {
      void trackRequest({ type: "broadcastoncommit", event, data: data ?? null });
    },
    callFinishHandler(handler: string, method: string, args: unknown[]) {
      return trackRequest({ type: "finishhandler", handler, method, args });
    },
  });

  return async () => {
    try {
      await Promise.allSettled(pendingRequests);
      if (firstFailure)
        throw firstFailure.error;
    } finally {
      finished = true;
      await conn.close(); //queries the function didn't wait for will fail from now on
    }
  };
}
