import { type WaitPeriod, convertWaitPeriodToDate } from "./datetime.ts";
import { isPromise } from "./quacks.ts";

//TODO Deprecate once everyone is WH5.5+
export type DeferredPromise<T> = PromiseWithResolvers<T>;

/** A promise that sleeps for the specified number of milliseconds
 *  @param duration - Relative (milliseconds, but not Infinity) or absolute (Date) wait duration. May not be Infinity
 *  @param options - Options - `signal` to set an AbortSignal which will cancel this sleep
*/
export function sleep(duration: WaitPeriod, options?: { signal?: AbortSignal }): Promise<void> {
  if (duration === Infinity)
    throw new Error(`A sleep may not be infinite`);

  const until = convertWaitPeriodToDate(duration);
  return new Promise(resolve => {
    const timeoutid = setTimeout(resolve, Math.max(0, until.getTime() - Date.now()));
    if (options?.signal)
      options.signal.addEventListener("abort", () => clearTimeout(timeoutid));
  });
}

/** @deprecated Use Promise.withResolvers instead */
export function createDeferred<T>(): PromiseWithResolvers<T> {
  return Promise.withResolvers<T>();
}

/** Wrap a promise in a timeout
 * @param promise - Promise to wrap
 * @param timeout - Timeout in milliseconds or as a Date
 * @param rejectWith - Error to reject with if the timeout expires (string, Error, or a callback returning one)
*/
export function wrapInTimeout<T>(promise: Promise<T>, timeout: WaitPeriod, rejectWith: string | Error | (() => string | Error)): Promise<T> {
  if (timeout === Infinity)
    return promise;

  const until = convertWaitPeriodToDate(timeout);
  const timeoutpromise = new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      //this approach allows to delay actual Error object construction
      const error: string | Error = typeof rejectWith === "function" ? rejectWith() : rejectWith;
      reject(typeof error === "object" ? error : new Error(error));
    }, until.getTime() - Date.now());

    //ensure timer cancellation. No need to wait on this promise
    promise = promise.finally(() => clearTimeout(timer));
  });

  return Promise.race([promise, timeoutpromise]);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- we need to accept any callback.
type CallbackFunctionVariadic<RetType> = (...args: any[]) => Promise<RetType>;

export interface SerializeOptions {
  ///Coalescing will ignore intermediate calls if the original call has not completed yet. Eg when invoking functions 1,2,3 in succession, only 3 will run, calls 1 and 2 will be merged into that call
  coalesce?: boolean;
}

class Coalescer<RetVal> {
  private queue: Array<PromiseWithResolvers<RetVal>> = [];
  private call: CallbackFunctionVariadic<RetVal> | null = null;
  private readonly fn: CallbackFunctionVariadic<RetVal>;

  //invoke is the actual entry point for incoming calls (ie C++'s operator() )
  readonly invoke: CallbackFunctionVariadic<RetVal>;

  constructor(fn: CallbackFunctionVariadic<RetVal>) {
    this.invoke = this.onInvoke.bind(this);
    this.fn = fn;
  }
  private onInvoke(...args: unknown[]): Promise<RetVal> {
    //overwrite the call to execute
    this.call = () => this.fn(...args); //TODO just queueing the parameters might do?

    if (!this.queue.length) //schedule a flush of the queue
      setTimeout(() => void this.flush(), 0);

    this.queue.push(Promise.withResolvers<RetVal>());
    return this.queue[this.queue.length - 1].promise;
  }

  private async flush() {
    for (let startpos = 0; this.queue && startpos < this.queue?.length;) {
      const currentpos = this.queue?.length;

      try {
        //invoke the last known call. *NOTE* new calls may be added to the queue now
        const result = await this.call!();
        for (let i = startpos; i < currentpos; i++)
          this.queue[i].resolve(result);
      } catch (e) {
        for (let i = startpos; i < currentpos; i++)
          this.queue[i].reject(e as Error);
      }
      startpos = currentpos;
    }
    //empty the queue
    this.queue.splice(0, this.queue.length);
  }
}

// export function<Fn extends (...args: any[]) => Promise<any>>(fn: Fn, options?: SerializeOptions): Fn {
// type RetVal = ReturnType<Fn>;

/** Wrap a function in a serializer */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- we need to accept any callback.
export function wrapSerialized<Fn extends (...args: any[]) => Promise<any>>(fn: Fn, options?: SerializeOptions): Fn {
  type RetVal = ReturnType<Fn>;
  if (options?.coalesce)
    return (new Coalescer<RetVal>(fn)).invoke as Fn;

  let queue = Promise.resolve() as Promise<unknown>;
  return ((...args: unknown[]): Promise<RetVal> => {
    const res = queue.then(() => fn(...args));
    queue = res.catch(() => { /* ignore errors */ });
    return res;
  }) as Fn;
}

export type ConcurrencyLimiterFunction = <T>(callback: () => Promise<T>) => Promise<T>;

/** Create a concurrency limiter that runs at most `jobs` callbacks at the same time. Callbacks are started in the order they are passed to the returned function
 * @param jobs - Maximum number of callbacks to run in parallel (at least 1)
 * @returns A function that runs a callback when a job slot is available, and resolves (or rejects) with that callback's result
 * @example
 * ```
 * const run = createConcurrencyLimiter(4);
 * const results = await Promise.all(urls.map(url => run(() => fetch(url))));
 * ```
*/
export function createConcurrencyLimiter(jobs: number): ConcurrencyLimiterFunction {
  if (!Number.isInteger(jobs) || jobs < 1)
    throw new Error(`The number of parallel jobs must be a positive integer, got ${jobs}`);

  let running = 0;
  const waiting: Array<() => void> = [];

  return async <T>(callback: () => Promise<T>): Promise<T> => {
    if (running >= jobs) {
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.push(resolve);
      await promise; //the job slot is handed over to us by the finishing job, so 'running' is already counting us
    } else
      ++running;

    try {
      return await callback();
    } finally {
      const next = waiting.shift();
      if (next)
        next(); //pass our job slot on to the next waiting callback
      else
        --running;
    }
  };
}

/** Wait for all promises to settle and return their values, like `Promise.all()`. Unlike `Promise.all()`, this doesn't
 * reject as soon as one of the promises rejects but waits for the others too, so nothing is still running when it throws.
 * A single rejection is rethrown as-is, multiple rejections are thrown as an AggregateError (in the order of the promises)
 * @param values - Promises (or plain values) to wait for
 * @param message - Message for the AggregateError. Not used if only one promise rejects
 * @returns The resolved values, in the same order as the promises
 * @example
 * ```
 * const [user, settings] = await allSettledOrThrow([getUser(), getSettings()]);
 * ```
 */
export async function allSettledOrThrow<T extends readonly unknown[] | []>(values: T, message = "Multiple errors occurred"): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const settled: Array<PromiseSettledResult<unknown>> = await Promise.allSettled(values as readonly unknown[]);
  const errors: unknown[] = [];
  for (const result of settled)
    if (result.status === "rejected")
      errors.push(result.reason);
  if (errors.length === 1)
    throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, message);
  return settled.map(result => (result as PromiseFulfilledResult<unknown>).value) as { -readonly [K in keyof T]: Awaited<T[K]> };
}

//TODO abandon the name 'serialize' for now so it's free and safe to use once JS Decorators land (so we can use @serialize there)
/** @deprecated Use wrapSerialized instead */
export function serialize<RetVal>(fn: (...args: unknown[]) => Promise<RetVal>, context: unknown) {
  return wrapSerialized(fn, undefined);
}

/** Return type of {@link attempt} and {@link ErrorCollector.attempt} for T, a promise or a callback, and F, the type of
 * the fallback (undefined if no fallback is passed).
 * - A promise gives a promise that resolves to the fallback if it rejects.
 * - A callback gives its return value, or the fallback if it throws. If it returns a promise, that promise resolves to
 *   the fallback if it rejects. As a callback that returns a promise can still throw before returning it (only async
 *   functions can't, but the types can't tell them apart), the result can then be the fallback itself too.
 * - Unions (eg. a callback returning either a promise or a plain value) give the union of their results. */
export type AttemptReturn<T, F = undefined> =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an argument of type any could be a promise or a callback returning anything, so its result is any too
  0 extends (1 & T) ? any :
  (T extends Promise<infer U> ?
    Promise<U | F> :
    (T extends () => infer R ?
      F | (R extends Promise<infer U> ? Promise<U | F> : R) :
      // Eg. an overloaded function whose last signature takes arguments: we can't tell what it returns
      unknown));

/** Attempt to run code that may throw. If it throws anything, the fallback is returned

   This allows you to replace:
   ```
   let url;
     try {
    url = new URL(inurl);
  } catch (e) {
    url = null;
  }```

  with

  ```
  const url = attempt(() => new URL(inurl), null);
  ```

  A promise, or a callback that returns one, gives a promise that resolves to the fallback if it rejects. A callback that
  isn't async can still throw before returning its promise, and then gives the fallback directly, so `await` the result
  instead of calling `.then()` on it. See {@link AttemptReturn}
*/
export function attempt<T extends Promise<unknown> | (() => unknown)>(toTry: T): AttemptReturn<T>;
export function attempt<T extends Promise<unknown> | (() => unknown), F>(toTry: T, fallback: F): AttemptReturn<T, F>;

export function attempt(toTry: Promise<unknown> | (() => unknown), fallback?: unknown): unknown {
  // Share the implementation with ErrorCollector, discarding the error it records
  return new ErrorCollector().attempt(toTry, fallback);
}

/** Collects errors from callbacks so they can all run before the errors are reported. Useful in cleanup code where
 * one failure shouldn't prevent the remaining cleanup steps from running.
 *
 * @example
 * ```
 * const errors = new ErrorCollector;
 * for (const resource of resources)
 *   await errors.attempt(() => resource.close());
 * errors.throwIfAny("Failed to close resources");
 * ```
 */
export class ErrorCollector {
  private readonly collected: unknown[] = [];

  /** The errors collected so far, in the order they were thrown */
  get errors(): readonly unknown[] {
    return this.collected;
  }

  /** Invoke a callback or handle a promise, recording an error instead of throwing it. This doesn't wait for a promise:
   * await the result before calling {@link throwIfAny}, or the promise's rejection isn't recorded yet. Returns undefined
   * if the callback throws or the promise rejects. Pass a fallback to return something else
   * @param toTry - Promise to handle, or callback to invoke. If the callback returns a promise, a rejection of that promise is recorded too
   * @returns The callback's return value or the promise's result, or undefined if it threw or rejected. For async callbacks,
   *   `await` the result (instead of calling `.then()` on it) to handle both. See {@link AttemptReturn}
   */
  attempt<T extends Promise<unknown> | (() => unknown)>(toTry: T): AttemptReturn<T>;
  /** Invoke a callback or handle a promise, recording an error instead of throwing it. This doesn't wait for a promise:
   * await the result before calling {@link throwIfAny}, or the promise's rejection isn't recorded yet
   * @param toTry - Promise to handle, or callback to invoke. If the callback returns a promise, a rejection of that promise is recorded too
   * @param fallback - Value to return if the callback throws or the promise rejects
   * @returns The callback's return value or the promise's result, or the fallback if it threw or rejected. A promise result
   *   resolves to the fallback on rejection, but a callback that throws before returning its promise gives the fallback directly.
   *   For async callbacks, `await` the result (instead of calling `.then()` on it) to handle both. See {@link AttemptReturn}
   */
  attempt<T extends Promise<unknown> | (() => unknown), F>(toTry: T, fallback: F): AttemptReturn<T, F>;

  attempt(toTry: Promise<unknown> | (() => unknown), fallback?: unknown): unknown {
    try {
      const retval = typeof toTry === "function" ? toTry() : toTry;
      if (isPromise(retval))
        return retval.catch(e => { this.collected.push(e); return fallback; });
      return retval;
    } catch (e) {
      this.collected.push(e);
      return fallback;
    }
  }

  /** Throw the collected errors, if any. A single error is rethrown as-is, multiple errors are thrown as an AggregateError.
   * The errors stay collected, so calling this again (eg. after more attempts) throws them again
   * @param message - Message for the AggregateError. Not used if there's only one error
   */
  throwIfAny(message = "Multiple errors occurred"): void {
    if (this.collected.length === 1)
      throw this.collected[0];
    if (this.collected.length > 1)
      throw new AggregateError(this.collected, message);
  }
}
