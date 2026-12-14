/* Functions invoked by test_calljs_sharetransaction.whscr using CallJS([ sharetransaction := TRUE ]) */

import { beginWork, broadcastOnCommit, canRegisterFinishHandlers, commitWork, db, isWorkOpen, nextVal, onFinishWork, query, rollbackWork, runInSeparateWork, tryLockMutex, uploadBlob } from "@webhare/whdb";
import type { WebHareTestsuiteDB } from "wh:db/webhare_testsuite";
import { WebHareBlob } from "@webhare/services";

export { canRegisterFinishHandlers, isWorkOpen };

export async function getText(id: number): Promise<string | null> {
  const row = await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", id).executeTakeFirst();
  return row?.text ?? null;
}

export async function insertRow(text: string): Promise<number> {
  const id = await nextVal("webhare_testsuite.exporttest.id");
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id, text }).execute();
  return id;
}

export async function updateRows(text: string): Promise<number> {
  const result = await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text }).executeTakeFirst();
  return Number(result.numUpdatedRows);
}

export async function insertRowWithBlob(text: string, content: string): Promise<number> {
  const id = await nextVal("webhare_testsuite.exporttest.id");
  const datablob = await uploadBlob(WebHareBlob.from(content));
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id, text, datablob }).execute();
  return id;
}

export async function getBlobText(id: number): Promise<string | null> {
  const row = await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("datablob").where("id", "=", id).executeTakeFirst();
  return row?.datablob ? await row.datablob.text() : null;
}

/** Runs a query with a parameter without a known type (a plain object), so postgrease needs to describe the statement
 *  first to find its type */
export async function queryUntypedParameter(): Promise<string> {
  return (await query<{ value: string }>("SELECT ($1::jsonb)->>'value' AS value", [{ value: "described" }])).rows[0].value;
}

/** Returns a result that is larger than a single IPC message is likely to be in one piece */
export async function sumSeries(count: number): Promise<{ rows: number; sum: number }> {
  const rows = (await query<{ value: number }>("SELECT value::integer FROM generate_series(1, $1::integer) AS value", [count])).rows;
  return { rows: rows.length, sum: rows.reduce((sum, row) => sum + row.value, 0) };
}

/** Runs a query with more parameters than fit in a signed 16 bit count */
export async function countParameters(count: number): Promise<number> {
  const placeholders = Array.from({ length: count }, (_, idx) => `$${idx + 1}::integer`);
  const values = Array.from({ length: count }, (_, idx) => idx);
  return (await query<{ count: number }>(`SELECT array_length(ARRAY[${placeholders.join(",")}], 1) AS count`, values)).rows[0].count;
}

export async function runStatement(statement: string): Promise<void> {
  await query(statement);
}

/** Runs a statement and ignores its error */
export async function runStatementIgnoringErrors(statement: string): Promise<void> {
  try {
    await query(statement);
  } catch {
    //ignore, CallJS should throw anyway
  }
}

export async function runInvalidQuery(): Promise<void> {
  await query("SELECT * FROM webhare_testsuite.nosuchtable");
}

export async function broadcast(event: string): Promise<void> {
  broadcastOnCommit(event, { value: 42 });
}

export async function insertInSeparateWork(text: string): Promise<number> {
  return await runInSeparateWork(() => insertRow(text));
}

/** Try all the work operations that only the owner of the shared transaction can do, return their errors */
export async function tryOwnerOperations(): Promise<Record<string, string>> {
  const errors: Record<string, string> = {};
  const attempts: Record<string, () => unknown> = {
    begin: () => beginWork(),
    commit: () => commitWork(),
    rollback: () => rollbackWork(),
    finish: () => onFinishWork({ onCommit: () => { } }),
    mutex: () => tryLockMutex("webhare_testsuite:sharedtransaction", new Date),
  };
  for (const [name, attempt] of Object.entries(attempts)) {
    try {
      await attempt();
      errors[name] = "";
    } catch (e) {
      errors[name] = (e as Error).message;
    }
  }
  return errors;
}
