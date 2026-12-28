/* Work owned by JavaScript for native HareScript: GetPrimary()->BeginWork([ js := TRUE ])

   The CallJS service keeps one worker reserved for the HareScript VM while its work is open. This file runs *INSIDE*
   that worker: it holds a code context per HareScript work, opens the work there and runs the HareScript VM's queries
   (as PostgreSQL protocol messages) and CallJS calls in that context, so they share the transaction.
*/

import { toAuthAuditContext, type HarescriptJSCallContext } from "@webhare/hscompat/src/context";
import { CodeContext } from "@webhare/services/src/codecontexts";
import { getConnection, type WHDBConnectionImpl } from "@webhare/whdb/src/impl";
import type { WorkOptions } from "@webhare/whdb";
import { isError } from "@webhare/std";

type JSWorkSession = {
  context: CodeContext;
};

const sessions = new Map<string, JSWorkSession>();

export function getJSWorkSession(sessionId: string): JSWorkSession {
  const session = sessions.get(sessionId);
  if (!session)
    throw new Error(`No JavaScript work with id '${sessionId}'`);
  return session;
}

export async function workerBeginJSWork({ sessionId, isolationLevel, mutexes, hscontext }: { sessionId: string; isolationLevel: WorkOptions["isolationLevel"]; mutexes: string[]; hscontext: HarescriptJSCallContext }): Promise<void> {
  if (sessions.has(sessionId))
    throw new Error(`JavaScript work with id '${sessionId}' already exists`);

  const context = new CodeContext(`CallJS work for HareScript ${sessionId}`, { sessionId });
  if (hscontext.auth)
    context.setScopedResource("platform:authcontext", toAuthAuditContext(hscontext.auth));

  sessions.set(sessionId, { context });
  try {
    //HareScript mutex names don't have to be module-qualified
    await context.run(async () => {
      const conn = getConnection() as WHDBConnectionImpl;
      await conn.beginWork({ isolationLevel, mutex: mutexes, __skipNameCheck: true });
      //Only HareScript can end the work. JavaScript functions it calls must not commit or roll it back
      conn.__workOwnedByHareScript = true;
    });
  } catch (e) {
    sessions.delete(sessionId);
    await context.close();
    throw e;
  }
}

/** Run PostgreSQL protocol messages (Parse/Bind/Describe/Execute/Sync, built by the HareScript PG driver) on the
    connection of the work
    @param messages - The messages, base64 encoded
    @returns The backend's responses, base64 encoded
*/
export async function workerRunPGMessages({ sessionId, messages }: { sessionId: string; messages: string }): Promise<string> {
  const session = getJSWorkSession(sessionId);
  const query = Buffer.from(messages, "base64");
  const result = await session.context.run(() => new Promise<Buffer>((resolve, reject) => {
    const buffers: Buffer[] = [];
    getConnection().passthroughQuery(query, data => {
      if (isError(data))
        reject(data);
      else if (data)
        buffers.push(data);
      else
        resolve(Buffer.concat(buffers));
    });
  }));
  return result.toString("base64");
}

export type JSWorkCommitResult = {
  /** Errors that made the commit fail (the work was rolled back), in the format HareScript's DoCommitWork() returns */
  errors: Array<{ message: string; tablename: string; columnname: string }>;
  /** Error of a finish handler (or broadcast) that failed after the database committed */
  finisherror: string;
};

function getErrorMessage(e: unknown) {
  return isError(e) ? e.message : String(e);
}

/** Commit the work */
export async function workerCommitJSWork({ sessionId }: { sessionId: string }): Promise<JSWorkCommitResult> {
  const session = getJSWorkSession(sessionId);
  return await session.context.run(async () => {
    const conn = getConnection() as WHDBConnectionImpl;
    //Registered last, so it runs after the other onCommit handlers. They also run when one of them fails
    let committed = false;
    conn.onFinishWork({ onCommit: () => { committed = true; } });
    conn.__workOwnedByHareScript = false;
    try {
      await conn.commitWork();
      return { errors: [], finisherror: "" };
    } catch (e) {
      //whdb also throws when broadcasting or an onCommit handler failed after the database committed
      if (committed)
        return { errors: [], finisherror: getErrorMessage(e) };
      //The work is closed after a failed commit, the HareScript side handles it as a rollback
      return { errors: [{ message: getErrorMessage(e), tablename: "", columnname: "" }], finisherror: "" };
    }
  });
}

/** Roll back the work
    @returns finisherror: Error of a failing onRollback handler, if any
*/
export async function workerRollbackJSWork({ sessionId }: { sessionId: string }): Promise<{ finisherror: string }> {
  const session = getJSWorkSession(sessionId);
  return await session.context.run(async () => {
    const conn = getConnection() as WHDBConnectionImpl;
    conn.__workOwnedByHareScript = false;
    if (!conn.isWorkOpen())
      return { finisherror: "" };
    try {
      await conn.rollbackWork();
      return { finisherror: "" };
    } catch (e) {
      if (conn.isWorkOpen()) //the rollback itself failed
        throw e;
      return { finisherror: getErrorMessage(e) }; //an onRollback handler failed
    }
  });
}

export async function workerHasJSWorkMutex({ sessionId, mutex }: { sessionId: string; mutex: string }): Promise<boolean> {
  const session = getJSWorkSession(sessionId);
  return session.context.run(() => getConnection().hasMutex(mutex));
}

export async function workerTryLockJSWorkMutex({ sessionId, mutex, waitUntil }: { sessionId: string; mutex: string; waitUntil: Date }): Promise<boolean> {
  const session = getJSWorkSession(sessionId);
  return await session.context.run(() => getConnection().tryLockMutex(mutex, waitUntil, { __skipNameCheck: true }));
}

/** End the session. Rolls back the work if it's still open (eg. the HareScript VM went away) */
export async function workerEndJSWork({ sessionId }: { sessionId: string }): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session)
    return;
  sessions.delete(sessionId);
  //Closing the context rolls back open work (see getConnection)
  session.context.run(() => { (getConnection() as WHDBConnectionImpl).__workOwnedByHareScript = false; });
  await session.context.close();
}
