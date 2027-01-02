/* Run in an AsyncWorker whose database connections go through a PGProxy (see test_whdb.ts), so the test controls
   when (or whether) a connection gets opened */

import { beginWork, onFinishWork, query } from "@webhare/whdb";
import { getConnection, stashWork } from "@webhare/whdb/src/impl";
import { CodeContext } from "@webhare/services/src/codecontexts";
import { isError, sleep } from "@webhare/std";

/** Start opening a connection in a new code context and close the context right away */
export async function closeWhileConnecting() {
  const context = new CodeContext("whdb-connect-tests: close while connecting");
  context.run(() => {
    void query("SELECT 1").catch(() => 0); //starts opening the connection
  });
  await context.close();
}

/** Run a passthrough query on a connection that is still being opened and close the context afterwards
    @returns The error the query reported through its callback */
export async function passthroughWhileConnecting(): Promise<string> {
  const context = new CodeContext("whdb-connect-tests: passthrough while connecting");
  // Parse, Bind, Describe, Execute and Sync for 'select 1'
  const selectOne = Buffer.from("50000000100073656c6563742031000000420000000e0000000000000001000144000000065000450000000900000000005300000004", "hex");
  const result = await context.run(() => new Promise<Buffer | Error | null>(resolve => getConnection().passthroughQuery(selectOne, resolve)));
  await context.close();
  await sleep(1); //give an unhandled rejection of the connection attempt the chance to crash this worker
  return isError(result) ? result.message : "no error";
}


/** Open work holding a mutex with a finish handler that fails on rollback, then close the context without committing
    @param stage - The handler that fails
    @param mutex - Mutex to lock for the work
    @param stashedMutex - If set, first open work holding this mutex and stash it, so the context closes with stashed work too
    @returns The error close() threw */
export async function closeWithFailingRollbackHandler(stage: "onBeforeRollback" | "onRollback", mutex: string, stashedMutex?: string): Promise<string> {
  const context = new CodeContext("whdb-connect-tests: failing rollback handler");
  await context.run(async () => {
    if (stashedMutex) {
      await beginWork({ mutex: stashedMutex });
      await query("SELECT 1");
      stashWork();
    }
    await beginWork({ mutex });
    await query("SELECT 1");
    onFinishWork({ [stage]: () => { throw new Error(`Simulated ${stage} failure`); } });
  });
  try {
    await context.close();
    return "no error";
  } catch (e) {
    return isError(e) ? e.message : String(e);
  }
}
