import { logError } from "@webhare/services";
import { AsyncWorker } from "../worker";
import { addToDebugRegistry } from "@webhare/env/src/whglobal";

declare module "@webhare/env" {
  interface DebugRegistry {
    workerPools?: { [key in string]: WeakRef<WorkerPool> };
  }
}

type WorkerList = Array<{
  id: string;
  worker: AsyncWorker;
  activeCalls: number;
  totalCalls: number;
  /** Number of open reservations. A reserved worker isn't recycled until all of them are released */
  reservations: number;
}>;

type WorkerEntry = WorkerList[number];

/** A worker reserved with WorkerPool.reserveWorker() */
export interface WorkerReservation {
  readonly worker: AsyncWorker;
  /** Release the reservation, after which the pool may recycle the worker. Calling it again has no effect */
  release(): void;
}

function onWorkerError(poolRef: WeakRef<WorkerPool>, worker: AsyncWorker, id: string, error: Error) {
  console.error(`Worker ${id} failed: ${error}`);
  logError(new Error(`Worker ${id} failed: ${error}`, { cause: error }));
  const pool = poolRef.deref();
  if (!pool)
    return; //already deallocated

  const pos = pool.workers.findIndex(w => w.worker === worker);
  if (pos >= 0)
    pool.workers.splice(pos, 1);
  worker.close();
}

const cleanAfterCollection = new FinalizationRegistry((workers: WorkerList) => {
  for (const worker of workers)
    worker.worker.close();
  workers.splice(0);
});

export class WorkerPool {
  workers: WorkerList = [];
  counter = 0;
  id: string;
  maxWorkers: number;
  maxCallsPerWorker: number;
  start = Date.now(); //useful to have when inspecting

  constructor(id: string, maxWorkers: number, maxCallsPerWorker: number) {
    this.id = `workerpool-${globalThis.$wh.nextId++}: ${id}`;
    this.maxWorkers = maxWorkers;
    this.maxCallsPerWorker = maxCallsPerWorker;

    // Ensure that workers are closed when the pool is collected
    cleanAfterCollection.register(this, this.workers);

    addToDebugRegistry("workerPools", this.id, this);
  }

  /** Pick the worker for a new call or reservation, starting a new one if needed */
  #allocate(): WorkerEntry {
    let bestEntry: WorkerEntry | null = null;
    // Find the worker with the least load. FIXME: this can cause unbounded growth of workers when calls don't finish
    for (const entry of this.workers)
      if (entry.totalCalls < this.maxCallsPerWorker && (!bestEntry || entry.activeCalls + entry.reservations < bestEntry.activeCalls + bestEntry.reservations))
        bestEntry = entry;
    // Allocate a new worker if all current workers are busy and we have less than maxWorkers workers
    if (bestEntry && bestEntry.activeCalls + bestEntry.reservations && this.workers.length < this.maxWorkers)
      bestEntry = null;
    if (bestEntry) {
      ++bestEntry.totalCalls;
      return bestEntry;
    }

    const worker = new AsyncWorker();
    const id = `worker-${this.id}-${++this.counter}-${worker.id}`;
    const entry: WorkerEntry = { worker, activeCalls: 0, totalCalls: 1, reservations: 0, id };
    this.workers.push(entry);

    //Make sure the errorhandler can't keep the workerpool alive
    const poolRef = new WeakRef(this);
    worker.on("error", function (error) { onWorkerError(poolRef, worker, id, error); });
    return entry;
  }

  /** Close and remove a worker that has handled maxCallsPerWorker calls, once it's no longer in use */
  #recycleIfDone(entry: WorkerEntry) {
    if (entry.activeCalls || entry.reservations || entry.totalCalls < this.maxCallsPerWorker)
      return;
    entry.worker.close();
    const pos = this.workers.indexOf(entry);
    if (pos >= 0)
      this.workers.splice(pos, 1);
  }

  async runInWorker<T>(fn: (worker: AsyncWorker) => Promise<T>): Promise<T> {
    const entry = this.#allocate();
    ++entry.activeCalls;
    try {
      return await fn(entry.worker);
    } finally {
      --entry.activeCalls;
      this.#recycleIfDone(entry);
    }
  }

  /** Reserve a worker for a session that outlives a single call, eg. JavaScript work opened by HareScript. The pool
      won't recycle the worker until the reservation is released, and calls made directly on it don't count towards
      maxCallsPerWorker. The reservation isn't exclusive: the pool may still run other calls on the worker. A worker
      that crashes is still removed from the pool.
  */
  reserveWorker(): WorkerReservation {
    const entry = this.#allocate();
    ++entry.reservations;
    let released = false;
    return {
      worker: entry.worker,
      release: () => {
        if (released)
          return;
        released = true;
        --entry.reservations;
        this.#recycleIfDone(entry);
      }
    };
  }

  close() {
    for (const worker of this.workers)
      worker.worker.close();
    this.workers.splice(0);
  }
}
