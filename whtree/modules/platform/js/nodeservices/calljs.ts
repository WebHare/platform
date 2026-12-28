/* The invoke service implements CallJS if invoked from native HareScript */

import { WorkerPool, type WorkerReservation } from "@mod-system/js/internal/openapi/workerpool";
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
import type { AsyncWorker } from "@mod-system/js/internal/worker";
import * as jswork from "./calljs-jswork";


const pickedV8HeapStats = [
  "used_heap_size",
  "peak_malloced_memory",
  "external_memory",
] as const;

export type CallJSOptions = {
  camelcase: boolean;
  runinline?: boolean;
  runinseparatework?: boolean;
};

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
export async function workerHandleCall({ lib, name, stringifiedArgs, hscontext, options, jsWorkId }: { lib: string; name: string; stringifiedArgs: unknown; hscontext: HarescriptJSCallContext; options: CallJSOptions; jsWorkId?: string }) {
  //Calls made while HareScript has JavaScript work open run in the context of that work
  await using ownContext = jsWorkId ? null : new CodeContext(`CallJSService ${lib}#${name}`, { lib, name });
  const context = ownContext ?? jswork.getJSWorkSession(jsWorkId!).context;
  if (hscontext.auth)
    context.setScopedResource("platform:authcontext", toAuthAuditContext(hscontext.auth));
  else if (!ownContext) //the context of JavaScript work is shared by all calls (they run one at a time), so clear the auth context of an earlier call
    context.setScopedResource("platform:authcontext", undefined);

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

    const call = options.runinseparatework ? () => runInSeparateWork(() => func(...args)) : () => func(...args);
    retval = await context.run(call);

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

    const call = options.runinseparatework ? () => runInSeparateWork(() => func(...args)) : () => func(...args);
    retval = await context.run(call);

    const encodedRetval = await encodeforMessageTransfer(retval);
    return createReturnValueWithTransferList({
      returnValue: encodedRetval.value,
      workerGroupId: bridge.getGroupId(),
    }, encodedRetval.transferList);
  }
}

let workerPool: WorkerPool | undefined = undefined;

function getWorkerPool() {
  return workerPool ??= new WorkerPool("CallJSService", 5, 1000);
}

/** JavaScript work opened by HareScript with GetPrimary()->BeginWork([ js := TRUE ]). The worker stays reserved for
    the connection until the HareScript side ends the work (after running its finish handlers) or disconnects */
type JSWork = {
  id: string;
  /** Worker running the work, null when running inline */
  worker: AsyncWorker | null;
  /** Reservation of the worker, null when running inline */
  reservation: WorkerReservation | null;
};

type JSWorkFunctions = typeof jswork;

class CallJSService extends BackendServiceConnection {
  #runInline: boolean;
  #jsWork: JSWork | null = null;

  constructor(alt: boolean) {
    super();
    this.#runInline = alt;
  }

  async #callInWorker<T>(worker: AsyncWorker | null, func: keyof JSWorkFunctions & string, param: unknown): Promise<T> {
    if (!worker)
      return await (jswork[func] as (param: unknown) => Promise<T>)(param);
    return await worker.callRemote<T>(`@mod-platform/js/nodeservices/calljs-jswork.ts#${func}`, param);
  }

  #getJSWork(): JSWork {
    if (!this.#jsWork)
      throw new Error(`No JavaScript work is open on this connection`);
    return this.#jsWork;
  }

  async beginJSWork(options: { isolationlevel: string; mutexes: string[] }, hscontext: HarescriptJSCallContext): Promise<void> {
    if (this.#jsWork)
      throw new Error(`JavaScript work is already open on this connection`);

    const id = `jswork-${bridge.getGroupId()}-${globalThis.$wh.nextId++}`;
    //Keep the worker from being recycled until the work ends
    const reservation = this.#runInline ? null : getWorkerPool().reserveWorker();
    const worker = reservation?.worker ?? null;
    this.#jsWork = { id, worker, reservation };
    try {
      await this.#callInWorker(worker, "workerBeginJSWork", {
        sessionId: id,
        isolationLevel: options.isolationlevel,
        mutexes: options.mutexes,
        hscontext
      });
    } catch (e) {
      this.#jsWork = null;
      reservation?.release();
      throw e;
    }
  }

  async runPGMessages(messages: string): Promise<string> {
    const work = this.#getJSWork();
    return await this.#callInWorker<string>(work.worker, "workerRunPGMessages", { sessionId: work.id, messages });
  }

  async commitJSWork() {
    const work = this.#getJSWork();
    return await this.#callInWorker<Awaited<ReturnType<JSWorkFunctions["workerCommitJSWork"]>>>(work.worker, "workerCommitJSWork", { sessionId: work.id });
  }

  async rollbackJSWork() {
    const work = this.#getJSWork();
    return await this.#callInWorker<Awaited<ReturnType<JSWorkFunctions["workerRollbackJSWork"]>>>(work.worker, "workerRollbackJSWork", { sessionId: work.id });
  }

  async hasJSWorkMutex(mutex: string): Promise<boolean> {
    const work = this.#getJSWork();
    return await this.#callInWorker<boolean>(work.worker, "workerHasJSWorkMutex", { sessionId: work.id, mutex });
  }

  async tryLockJSWorkMutex(mutex: string, waitUntil: Date): Promise<boolean> {
    const work = this.#getJSWork();
    return await this.#callInWorker<boolean>(work.worker, "workerTryLockJSWorkMutex", { sessionId: work.id, mutex, waitUntil });
  }

  /** End the JavaScript work (rolling it back if it's still open) and release the worker */
  async endJSWork(): Promise<void> {
    const work = this.#jsWork;
    if (!work)
      return;
    this.#jsWork = null;
    try {
      await this.#callInWorker(work.worker, "workerEndJSWork", { sessionId: work.id });
    } finally {
      work.reservation?.release();
    }
  }

  onClose() {
    //The HareScript VM went away. Roll back its work
    this.endJSWork().catch(e => bridge.logError(e as Error));
  }

  async invoke(lib: string, name: string, args: unknown[], hscontext: HarescriptJSCallContext, options: CallJSOptions) {
    const jsWorkId = this.#jsWork?.id;
    if (this.#runInline) {
      if (options.camelcase)
        args = toCamelCase(args);

      const retval = await workerHandleCall({ lib, name, stringifiedArgs: (await encodeforMessageTransfer(args)).value, hscontext, options, jsWorkId });
      const decodedRetval = decodeFromMessageTransfer(retval.value.returnValue);

      return options.camelcase && typeof decodedRetval === 'object' ? toSnakeCase(decodedRetval) : decodedRetval;
    }

    const callInWorker = async (worker: AsyncWorker) => {
      if (options.camelcase)
        args = toCamelCase(args);

      const encodedArgs = await encodeforMessageTransfer(args);

      const retval: Awaited<ReturnType<typeof workerHandleCall>>["value"] = await worker.callRemote({
        ref: "@mod-platform/js/nodeservices/calljs.ts#workerHandleCall",
        transferList: encodedArgs.transferList,
      }, { lib, name, stringifiedArgs: encodedArgs.value, hscontext, options, jsWorkId });
      if ("durationMs" in retval) {
        // If debugFlags.calljs is enabled, we log the call details
        bridge.logDebug("platform:calljsservice", {
          func: `${lib}#${name}`,
          ...omit(retval, ["returnValue"]),
        });
      }

      const decodedRetval = decodeFromMessageTransfer(retval.returnValue);
      return options.camelcase && typeof decodedRetval === 'object' ? toSnakeCase(decodedRetval) : decodedRetval;
    };

    //Calls made while JavaScript work is open run in the worker holding that work
    if (this.#jsWork?.worker)
      return await callInWorker(this.#jsWork.worker);

    return await getWorkerPool().runInWorker(callInWorker);
  }
}

export async function getCallJSService(options: { alt: boolean }) {
  return new CallJSService(options.alt);
}
