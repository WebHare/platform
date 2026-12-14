/* Functions invoked by test_calljs_sharetransaction.whscr using CallJS([ sharetransaction := TRUE ]) */

import { beginWork, broadcastOnCommit, canRegisterFinishHandlers, commitWork, db, isWorkOpen, nextVal, onFinishWork, query, rollbackWork, runInSeparateWork, runInWork, tryLockMutex, uploadBlob } from "@webhare/whdb";
import type { WebHareTestsuiteDB } from "wh:db/webhare_testsuite";
import { ResourceDescriptor, WebHareBlob } from "@webhare/services";
import { flushTasks } from "@webhare/tasks";
import { openFile } from "@webhare/whfs";
import { wrd, type AnySchemaType } from "@webhare/wrd";
import { getTestSiteJSTemp } from "@mod-webhare_testsuite/js/wts-backend";
import { testSchemaTag } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import { wrdFinishHandler } from "@webhare/wrd/src/finishhandler";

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

const testFolderNames = ["calljs-sharetransaction-rollback", "calljs-sharetransaction-1", "calljs-sharetransaction-2"];
const testPDFName = "calljs-sharetransaction.pdf";

/** Get the ids that the WHFS and WRD events we expect refer to. The WRD test schema is recreated by every test run */
export async function getEventTargets() {
  const schema = wrd(testSchemaTag);
  return {
    folder: (await getTestSiteJSTemp()).id,
    schemaId: await schema.getId(),
    personType: (await schema.describeType("wrdPerson"))!.id,
  };
}

/** Remove the folders an earlier run of the test created (runs in its own work, not in a shared transaction) */
export async function cleanupTestData() {
  await runInWork(async () => {
    const tmp = await getTestSiteJSTemp();
    for (const name of testFolderNames)
      await (await tmp.openFolder(name, { allowMissing: true }))?.delete();
    await (await tmp.openFile(testPDFName, { allowMissing: true }))?.delete();
  });
}

/** Create a PDF without a title in the JS test site's tmp folder. Its title is set by a platform:analyzefiles task
 *  scheduled by the WHFS finish handler when the work commits */
export async function createTestPDF(): Promise<number> {
  const data = await ResourceDescriptor.fromResource("mod::webhare_testsuite/tests/publisher/testdata/pdf-with-title.pdf");
  return (await (await getTestSiteJSTemp()).createFile(testPDFName, { data })).id;
}

/** Get the title of a file after running the pending platform:analyzefiles tasks */
export async function getAnalyzedTitle(fileId: number): Promise<string> {
  await flushTasks(["platform:analyzefiles"]); //throws if the task failed
  return (await openFile(fileId)).title;
}

/** Create a folder in the JS test site's tmp folder. This registers WHFS finish handler calls */
export async function createTestFolder(name: string): Promise<number> {
  return (await (await getTestSiteJSTemp()).createFolder(name)).id;
}

/** Insert a person in the WRD test schema. This registers WRD finish handler calls */
export async function insertTestPerson(): Promise<number> {
  //The schema RunTestframework creates doesn't use WRD auth, so it lacks attributes its generated types require
  return await wrd<AnySchemaType>(testSchemaTag).insert("wrdPerson", { wrdLastName: "CallJS sharetransaction", wrdContactEmail: "calljs-sharetransaction@beta.webhare.net" });
}

/** Store an automatic WRD changeset and read it back, which passes both calls on to HareScript in shared work */
export async function roundtripAutoChangeSet(schemaId: number, changeSetId: number): Promise<number | null> {
  wrdFinishHandler().setAutoChangeSet(schemaId, changeSetId);
  return await wrdFinishHandler().getAutoChangeSet(schemaId);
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
