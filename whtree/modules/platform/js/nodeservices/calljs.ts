/* The invoke service implements CallJS if invoked from native HareScript */

import { WorkerPool } from "@mod-system/js/internal/openapi/workerpool";
import bridge from "@mod-system/js/internal/whmanager/bridge";
import { debugFlags } from "@webhare/env";
import { toAuthAuditContext, type HarescriptJSCallContext } from "@webhare/hscompat/src/context";
import { BackendServiceConnection, importJSFunction } from "@webhare/services";
import { CodeContext } from "@webhare/services/src/codecontexts";
import { createReturnValueWithTransferList } from "@webhare/services/src/ipc/localservice";
import { omit, pick, toCamelCase, toSnakeCase, typedEntries, typedFromEntries, type ToCamelCase, type TypedEntries, type TypedFromEntries } from "@webhare/std";
import * as v8 from "node:v8";
import { decodeFromMessageTransfer, encodeforMessageTransfer } from "./nodeipchelper";
import { runInSeparateWork } from "@webhare/whdb";
import { requestFromClient } from "@webhare/services/src/symbols";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { forwardSharedTransactionRequest, getSharedTransactionPortRequester, handleSharedTransactionPort, setupSharedTransaction, type SharedTransactionRequester } from "./calljs-sharedtransaction";


const pickedV8HeapStats = [
  "used_heap_size",
  "peak_malloced_memory",
  "external_memory",
] as const;

export type CallJSOptions = {
  camelcase: boolean;
  runinline?: boolean;
  runinseparatework?: boolean;
  sharetransaction?: boolean;
};

/** Build the function that invokes the requested function, in the transaction shared by the caller if requested */
function buildCall(func: (...args: unknown[]) => unknown, args: unknown[], hscontext: HarescriptJSCallContext, options: CallJSOptions, sharedRequester: SharedTransactionRequester | undefined) {
  const invoke = options.runinseparatework ? () => runInSeparateWork(() => func(...args)) : () => func(...args);
  if (!hscontext.sharedtransaction)
    return invoke;
  if (!sharedRequester)
    throw new Error(`The caller shares its transaction but no connection to it has been set up`);

  const { workopen } = hscontext.sharedtransaction;
  return async () => {
    const finishSharedTransaction = await setupSharedTransaction(sharedRequester, workopen);
    let retval;
    try {
      retval = await invoke();
    } catch (e) {
      await finishSharedTransaction().catch(() => { }); //report the error of the function itself
      throw e;
    }
    await finishSharedTransaction();
    return retval;
  };
}

type SelectedHeapStats = ToCamelCase<Pick<ReturnType<typeof v8.getHeapStatistics>, typeof pickedV8HeapStats[number]>>;

let prevMemoryUsage: SelectedHeapStats | undefined = undefined;

/** Map the keys and values of an object into another object */
export function mapObject<T extends object, R extends [string, unknown]>(obj: T, mapFn: ([key, value]: TypedEntries<T>) => R): TypedFromEntries<R> {
  return typedFromEntries(typedEntries(obj).map(mapFn));
}

/** Filters the keys of an object based on a predicate function. When the predicate function is a type guard, exactly filters
 * the object, otherwise a Partial is applied on the object
 */
export function filterObject<T extends object, R extends keyof T & string>(obj: T, filterFunc: (data: TypedEntries<T>) => data is TypedEntries<T> & [R, unknown]): Pick<T, R>;
export function filterObject<T extends object>(obj: T, filterFunc: (data: TypedEntries<T>) => boolean): Partial<T>;

export function filterObject<T extends object>(obj: T, filterFunc: (data: TypedEntries<T>) => boolean): Partial<T> {
  return pick(obj, typedEntries(obj).filter(filterFunc).map(([key, value]) => key));
}

//NOTE: This function runs *INSIDE* the calljs worker
export async function workerHandleCall({ lib, name, stringifiedArgs, hscontext, options, sharedTransactionPort, sharedRequester }: { lib: string; name: string; stringifiedArgs: unknown; hscontext: HarescriptJSCallContext; options: CallJSOptions; sharedTransactionPort?: MessagePort; sharedRequester?: SharedTransactionRequester }) {
  if (sharedTransactionPort)
    sharedRequester = getSharedTransactionPortRequester(sharedTransactionPort);

  await using context = new CodeContext(`CallJSService ${lib}#${name}`, { lib, name });
  if (hscontext.auth)
    context.setScopedResource("platform:authcontext", toAuthAuditContext(hscontext.auth));

  const args = decodeFromMessageTransfer(stringifiedArgs) as unknown[];

  let retval;
  if (debugFlags.calljs) {
    // @threadCpuUsage does not exist in the type definitions for NodeJS 24.2 yet. Check again in WH 5.9.
    type MyProcess = typeof process extends { threadCpuUsage: unknown } ?
      typeof process :
      typeof process & { threadCpuUsage: (usage?: NodeJS.CpuUsage) => NodeJS.CpuUsage };

    const start = process.hrtime.bigint();
    const cpuUsageStart = (process as MyProcess).threadCpuUsage() as NodeJS.CpuUsage;

    const func = await importJSFunction<(...args: unknown[]) => unknown>(`${lib}#${name}`);

    const afterImport = process.hrtime.bigint();

    retval = await context.run(buildCall(func, args, hscontext, options, sharedRequester));

    const durationMs = Number(process.hrtime.bigint() - afterImport) / 1_000_000; // hrtime in in ns, convert to ms
    const importDurationMs = Number(afterImport - start) / 1_000_000; // hrtime in in ns, convert to ms
    const cpuUsage = (process as MyProcess).threadCpuUsage(cpuUsageStart) as NodeJS.CpuUsage;
    const memUsage: SelectedHeapStats = toCamelCase(pick(v8.getHeapStatistics(), pickedV8HeapStats));
    const memUsageDelta = prevMemoryUsage && filterObject(mapObject(prevMemoryUsage, ([key, value]) => [key, memUsage[key] - value]), ([key, value]) => value !== 0);
    prevMemoryUsage = memUsage;

    const encodedRetval = await encodeforMessageTransfer(retval);
    return createReturnValueWithTransferList({
      returnValue: encodedRetval.value,
      cpuUsage,
      memUsage,
      memUsageDelta,
      durationMs,
      importDurationMs,
      workerGroupId: bridge.getGroupId(),
    }, encodedRetval.transferList);
  } else {
    const func = await importJSFunction<(...args: unknown[]) => unknown>(`${lib}#${name}`);

    retval = await context.run(buildCall(func, args, hscontext, options, sharedRequester));

    const encodedRetval = await encodeforMessageTransfer(retval);
    return createReturnValueWithTransferList({
      returnValue: encodedRetval.value,
      workerGroupId: bridge.getGroupId(),
    }, encodedRetval.transferList);
  }
}

let workerPool: WorkerPool | undefined = undefined;
class CallJSService extends BackendServiceConnection {
  #runInline: boolean;

  constructor(alt: boolean) {
    super();
    this.#runInline = alt;
  }

  async invoke(lib: string, name: string, args: unknown[], hscontext: HarescriptJSCallContext, options: CallJSOptions) {
    const sharedToken = hscontext.sharedtransaction?.token;
    const forwardSharedRequest: SharedTransactionRequester | undefined = sharedToken !== undefined ?
      request => forwardSharedTransactionRequest(message => this[requestFromClient](message), sharedToken, request) :
      undefined;

    if (this.#runInline) {
      if (options.camelcase)
        args = toCamelCase(args);

      const retval = await workerHandleCall({ lib, name, stringifiedArgs: (await encodeforMessageTransfer(args)).value, hscontext, options, sharedRequester: forwardSharedRequest });
      const decodedRetval = decodeFromMessageTransfer(retval.value.returnValue);

      return options.camelcase && typeof decodedRetval === 'object' ? toSnakeCase(decodedRetval) : decodedRetval;
    }

    workerPool ??= new WorkerPool("CallJSService", 5, 1000);
    return await workerPool.runInWorker(async (worker) => {
      if (options.camelcase)
        args = toCamelCase(args);

      const encodedArgs = await encodeforMessageTransfer(args);

      // The worker sends the requests for a shared transaction over a port to us, so we can forward them to HareScript
      const sharedChannel = forwardSharedRequest ? new MessageChannel : null;
      const closeSharedChannel = sharedChannel && forwardSharedRequest ? handleSharedTransactionPort(sharedChannel.port1, forwardSharedRequest) : null;

      let retval: Awaited<ReturnType<typeof workerHandleCall>>["value"];
      try {
        retval = await worker.callRemote({
          ref: "@mod-platform/js/nodeservices/calljs.ts#workerHandleCall",
          transferList: [...encodedArgs.transferList, ...(sharedChannel ? [sharedChannel.port2] : [])],
        }, { lib, name, stringifiedArgs: encodedArgs.value, hscontext, options, sharedTransactionPort: sharedChannel?.port2 });
      } finally {
        closeSharedChannel?.();
      }
      if ("durationMs" in retval) {
        // If debugFlags.calljs is enabled, we log the call details
        bridge.logDebug("platform:calljsservice", {
          func: `${lib}#${name}`,
          ...omit(retval, ["returnValue"]),
        });
      }

      const decodedRetval = decodeFromMessageTransfer(retval.returnValue);
      return options.camelcase && typeof decodedRetval === 'object' ? toSnakeCase(decodedRetval) : decodedRetval;
    });
  }
}

export async function getCallJSService(options: { alt: boolean }) {
  return new CallJSService(options.alt);
}
