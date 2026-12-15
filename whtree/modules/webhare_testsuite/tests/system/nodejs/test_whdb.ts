import { WebHareBlob, ResourceDescriptor, lockMutex, hasMutex, subscribeToEventStream, writeRegistryKey } from "@webhare/services";
import * as test from "@webhare/test";
import { isError, isPromise, sleep } from "@webhare/std";
import { defaultDateTime, maxDateTime } from "@webhare/hscompat";
import { db, beginWork, commitWork, rollbackWork, onFinishWork, broadcastOnCommit, isWorkOpen, uploadBlob, query, nextVal, nextVals, isSameUploadedBlob, runInWork, runInSeparateWork } from "@webhare/whdb";
import type { WebHareTestsuiteDB } from "wh:db/webhare_testsuite";
import * as contexttests from "./data/context-tests";
import { createVM, loadlib } from "@webhare/harescript";
import { getCodeContextHSVM } from "@webhare/harescript/src/contextvm";
import { CodeContext } from "@webhare/services/src/codecontexts";
import { __getBlobDatabaseId } from "@webhare/whdb/src/blobs";
import { WebHareMemoryBlob, WebHareNativeBlob } from "@webhare/services/src/webhareblob";
import { AsyncWorker } from "@mod-system/js/internal/worker";
import { workHasMutex, isDatabaseError, overrideValueType, getConnection, type WHDBConnection, type WHDBConnectionImpl, type FinishHandler } from "@webhare/whdb/src/impl";
import { getCurrentPGVersion } from "@webhare/whdb/src/management";
import * as net from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

async function cleanup() {
  await beginWork();
  await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute();
  await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.consilio_index").execute();
  await commitWork();
}

async function getNumConnections() {
  return (await query<{ count: number }>("SELECT COUNT(*) FROM pg_stat_activity")).rows[0].count;
}

async function testWork() {
  let status: boolean | undefined;

  {
    await using work = await beginWork();
    onFinishWork({
      onCommit: () => status = true,
      onRollback: () => status = false
    });

    void (work);
    test.eq(true, isWorkOpen());
  }

  test.eq(false, isWorkOpen());
  test.eq(false, status, "must explicitily be marked as rolled back");
}


async function testQueries() {
  test.assert((await getCurrentPGVersion())?.major >= 17);

  await beginWork();
  await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute();

  const emptyblob = WebHareBlob.from("");
  await uploadBlob(WebHareBlob.from(""));
  test.eq(null, __getBlobDatabaseId(emptyblob), "empty blob should not be actually uploaded");

  const goudvis = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png");
  const thisisablob = WebHareBlob.from("This is a blob");
  const thisisastreamblob = new WebHareNativeBlob(new Blob(["This is a native blob"]));

  //Ensure we can read this multiple times
  test.eq("This is a native blob", await thisisastreamblob.text());
  test.eq("This is a native blob", await thisisastreamblob.text());

  test.eq(thisisablob, await uploadBlob(thisisablob), "uploadBlob should return the blob for easier chaining in an insert/update expression");
  await uploadBlob(goudvis.resource);
  await uploadBlob(thisisastreamblob);

  const thisisablob_id = (getConnection() as WHDBConnectionImpl).openwork!["getUploadedBlobId"](thisisablob);
  test.assert(thisisablob_id);
  await uploadBlob(thisisablob);
  test.eq(thisisablob_id, (getConnection() as WHDBConnectionImpl).openwork!["getUploadedBlobId"](thisisablob), "Reupload should have no effect - we verify that by ensuring the databaseid is unchanged");

  const blobFromStream = await uploadBlob(new ReadableStream({ start(controller) { controller.enqueue(Buffer.from("this is a blob uploaded from a stream")); controller.close(); } }));
  test.eq("this is a blob uploaded from a stream", await blobFromStream.text());

  const emptyBlobFromStream = await uploadBlob(new ReadableStream({ start(controller) { controller.close(); } }));
  test.eq(0, emptyBlobFromStream.size);
  test.assert(emptyBlobFromStream instanceof WebHareMemoryBlob);

  const nextid: number = await nextVal("webhare_testsuite.exporttest.id");
  const moreids: number[] = await nextVals("webhare_testsuite.exporttest.id", 5);
  test.eq(5, moreids.length);
  test.assert(!moreids.includes(nextid));
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: nextid, text: "This is a goldfish", datablob: goudvis.resource }).execute();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: moreids[0], text: "This is a text", datablob: thisisablob }).execute();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: moreids[1], text: "This is another text" }).execute();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: moreids[2], text: "This is an empty blob", datablob: emptyblob }).execute();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: moreids[3], text: "This is a native blob", datablob: thisisastreamblob }).execute();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: moreids[4], text: "This is a blob uploaded from a stream", datablob: blobFromStream }).execute();
  await commitWork();

  const tablecontents = await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").selectAll().orderBy("id").execute();
  test.eqPartial([
    { id: nextid, text: 'This is a goldfish' },
    { id: moreids[0], text: 'This is a text' },
    { id: moreids[1], text: 'This is another text' },
    { id: moreids[2], text: 'This is an empty blob' },
    { id: moreids[3], text: 'This is a native blob' },
    { id: moreids[4], text: 'This is a blob uploaded from a stream' },
  ], tablecontents);
  test.assert(tablecontents[1].datablob);
  test.eq(14, tablecontents[1].datablob.size);
  test.eq("This is a blob", await tablecontents[1].datablob.text());
  test.eq("This is a native blob", await tablecontents[4].datablob?.text());
  test.eq(null, tablecontents[2].datablob);
  test.eq(null, tablecontents[3].datablob);
  test.assert(isSameUploadedBlob(thisisablob, tablecontents[1].datablob));
  test.assert(isSameUploadedBlob(tablecontents[1].datablob, thisisablob));
  test.assert(isSameUploadedBlob(goudvis.resource, tablecontents[0].datablob!));
  test.assert(!isSameUploadedBlob(goudvis.resource, tablecontents[1].datablob!));
  test.eq(thisisablob_id, __getBlobDatabaseId(tablecontents[1].datablob));

  await beginWork();
  await uploadBlob(tablecontents[0].datablob!);
  test.eq(thisisablob_id, __getBlobDatabaseId(tablecontents[1].datablob), "No effect when uploading a downloaded WHDBBlob");
  await rollbackWork();

  const tablecontents2 = (await query("select * from webhare_testsuite.exporttest order by id")).rows;
  test.eq(tablecontents, tablecontents2);

  await beginWork();
  await test.throws(/already been opened/, () => beginWork());
  await rollbackWork();
  await test.throws(/already been closed/, () => commitWork());
  await test.throws(/already been closed/, () => rollbackWork());
  await beginWork();
  test.eq([{ numDeletedRows: 6n }], await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute()); //clean up for testContexts
  await commitWork();
  await test.throws(/already been closed/, () => commitWork());
  await test.throws(/already been closed/, () => rollbackWork());

  //Test rolling back and reuploading blob
  const myblob = WebHareBlob.from("My Test Blob"); //NOTE If we ever learn to inline small blobs ... this test will need a bigger blob

  await beginWork();
  await uploadBlob(myblob);
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ text: "myblob - rollback", datablob: myblob }).execute();
  await rollbackWork();

  await beginWork();
  await uploadBlob(myblob);
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ text: "myblob - commit", datablob: myblob }).execute();
  await commitWork();

  const committedblob = await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").where("text", "=", "myblob - commit").select("datablob").executeTakeFirstOrThrow();
  test.eq("My Test Blob", await committedblob.datablob?.text());
}

async function testPlugins() {
  // Test the `in x` to `= any(x)` transformation

  // prepare test data in
  await beginWork();
  await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values([{ id: 1, text: "Record 1" }, { id: 2, text: "Record 2" }]).execute();
  await commitWork();

  for (const testArray of [
    [1],
    [1, 2],
    [1, 3],
    [null],
    [null, null],
    [null, 1],
    [null, 1, null, 2],
    [1, null],
    [1, null, 2, null],
    []
  ]) {
    const expect = [1, 2].filter((id) => testArray.includes(id));
    test.eq(expect, (await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("id").where("id", "in", testArray).orderBy("id").execute()).map((r) => r.id));
  }
}

async function testTypes() {
  /* HareScript would store DEFAULT_DATETIME (a C++ Blex::DateTime::Invalid()) in a PG TIMESTAMP as std::numeric_limits< int64_t >::min()
     HareScript would store MAX_DATETIME in a PG TIMESTAMP as std::numeric_limits< int64_t >::max()

     In JS we want to get rid of MAX_DATETIME and recommend using a null (eg. in WRD Entity settings)
     But we have to deal with the assumptions above. Maybe we should migrate <d:datetime> to a custom OID with the businness rules
     and support `null` on true TIMESTAMPZ values? */

  // Test types using the consilio_index table
  await beginWork();
  await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.consilio_index").execute();
  const baserec = { groupid: "", objectid: "", grouprequiredindexdate: defaultDateTime, objectrequiredindexdate: maxDateTime, indexdate: new Date, extradata: "" };
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.consilio_index").values({ ...baserec, text: "row1", adate: new Date("2022-05-02T19:07:45Z") }).execute();
  test.eq({
    grouprequiredindexdate: '-infinity',
    objectrequiredindexdate: 'infinity'
  }, (await query(`select grouprequiredindexdate::text, objectrequiredindexdate::text from webhare_testsuite.consilio_index where text='row1'`)).rows[0]);
  await commitWork();

  const rows = await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.consilio_index").select(["id", "text", "adate", "objectrequiredindexdate", "indexdate", "grouprequiredindexdate"]).where("text", "=", "row1").execute();
  test.eq(new Date("2022-05-02T19:07:45Z"), rows[0].adate);
  test.eq(defaultDateTime, rows[0].grouprequiredindexdate);
  test.eq(maxDateTime, rows[0].objectrequiredindexdate);

  test.eq({ id: rows[0].id }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.consilio_index").select("id").where("text", "=", "row1").where("grouprequiredindexdate", "=", defaultDateTime).executeTakeFirst());
  test.eq({ id: rows[0].id }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.consilio_index").select("id").where("text", "=", "row1").where("objectrequiredindexdate", "=", maxDateTime).executeTakeFirst());

  //read directly through postgres, converting it serverside to a string (as node-postgres could 'lie' to us on both paths)
  //TODO perhaps we should have used timestamp-with-tz columns?
  const rawrows = (await query<{ adate: string }>("select adate::varchar(32) from webhare_testsuite.consilio_index where text='row1'")).rows;
  test.eq("2022-05-02 19:07:45", rawrows[0].adate);

  test.eq(undefined, getCodeContextHSVM(), "Ensure that the bare commitWorks above did not instiate a VM");

  /* Type determination in postgresql-client for arrays only tests the first array element. This is dangerous for arrays
     of multi-char strings when the 'char' type is tested first and the first element happens to be a single-char string.
  */

  await beginWork();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.consilio_index").values({ ...baserec, text: "a", adate: new Date("2022-05-02T19:07:45Z") }).execute();
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.consilio_index").values({ ...baserec, text: "bb", adate: new Date("2022-05-02T19:07:45Z") }).execute();
  await commitWork();

  test.eq(["a", "bb"], (await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.consilio_index").where("text", "in", ["a", "bb"]).select("text").execute()).map((r) => r.text).sort());
}

async function testHSWorkSync() {
  const primary = await loadlib("mod::system/lib/database.whlib").getPrimary();
  test.assert(primary);

  //verify work sync
  test.eq(false, await primary.isWorkOpen());
  test.eq(false, isWorkOpen());

  await primary.beginWork();
  test.eq(true, await primary.isWorkOpen());
  test.eq(true, isWorkOpen());
  await primary.commitWork();
  test.eq(false, await primary.isWorkOpen());
  test.eq(false, isWorkOpen());

  await primary.beginWork();
  test.eq(true, await primary.isWorkOpen());
  test.eq(false, await primary.isNestedWorkOpen());
  test.eq(true, isWorkOpen());
  await primary.pushWork();
  test.eq(true, await primary.isNestedWorkOpen());
  await primary.popWork();
  await primary.commitWork();

  test.eq(false, await primary.isWorkOpen());
  test.eq(false, isWorkOpen());

  await primary.beginWork();
  await commitWork();
  await primary.beginWork();
  await commitWork();

  await primary.pushWork();
  test.eq(true, await primary.isWorkOpen());
  test.eq(true, isWorkOpen());
  test.eq(false, await primary.isNestedWorkOpen());

  await primary.popWork();
  test.eq(false, await primary.isWorkOpen());
  test.eq(false, isWorkOpen());

  await beginWork();
  const context1 = new CodeContext("test_whdb: testWorkSync", { workSync: 1 });
  test.eq(false, await context1.run(async () => isWorkOpen()), "In the new context the transaction shouldn't exist");

  await context1.run(async () => {
    const contextPrimary = await loadlib("mod::system/lib/database.whlib").GetPrimaryWebhareTransactionObject();
    test.eq(false, isWorkOpen(), "sanity check - as we're in a context, we should not be seeing the above work");
    test.eq(false, await contextPrimary.IsWorkOpen(), "*and* the loadlib should match the context, and not see the transaction either");

    //let's open some work
    await beginWork();
    test.eq(true, isWorkOpen(), "should see work locally");
    test.eq(true, await contextPrimary.IsWorkOpen(), "*and* in HareScript");
  });

  //close root work
  test.eq(true, isWorkOpen());
  await commitWork();
  test.eq(false, isWorkOpen());

  await context1.run(async () => {
    const contextPrimary = await loadlib("mod::system/lib/database.whlib").GetPrimaryWebhareTransactionObject();
    test.eq(true, isWorkOpen(), "should still be open");
    test.eq(true, await contextPrimary.IsWorkOpen(), "*and* in HareScript");

    await loadlib("mod::webhare_testsuite/tests/system/nodejs/data/invoketarget.whlib").InsertImmediately();
    await commitWork();
    test.eq(false, isWorkOpen());
  });

  await runInWork(() => db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute());

  await context1.run(async () => await beginWork({ mutex: "webhare_testsuite:context1" }));
  test.assert(context1.run(isWorkOpen));
  test.eq(false, workHasMutex("webhare_testsuite:context1"));
  test.eq(true, context1.run(() => workHasMutex("webhare_testsuite:context1")));
  test.eq(false, await primary.hasMutex("webhare_testsuite:context1"));
  await context1.close();

  //ensure the mutex is released by locking it ourselves
  (await lockMutex("webhare_testsuite:context1")).release();

  await beginWork({ mutex: "webhare_testsuite:context1" });
  test.eq(true, await primary.hasMutex("webhare_testsuite:context1"));
  await rollbackWork();
}

async function testTypesWithHS() {
  const rows = await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.consilio_index").select(["id", "text", "adate", "objectrequiredindexdate", "indexdate", "grouprequiredindexdate"]).where("text", "=", "row1").execute();

  await beginWork();

  //testTypes will also isnert its own default/max rows for us to test
  const invoketarget = loadlib("mod::webhare_testsuite/tests/system/nodejs/data/invoketarget.whlib");
  const hsrowid = await invoketarget.testTypes(rows[0].id);
  test.eq({
    grouprequiredindexdate: '-infinity',
    objectrequiredindexdate: 'infinity'
  }, (await query(`select grouprequiredindexdate::text, objectrequiredindexdate::text from webhare_testsuite.consilio_index where text='hs-wasm-row1'`)).rows[0]);
  test.eq({ id: hsrowid }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.consilio_index").select("id").where("text", "=", "hs-wasm-row1").where("grouprequiredindexdate", "=", defaultDateTime).executeTakeFirst());
  test.eq({ id: hsrowid }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.consilio_index").select("id").where("text", "=", "hs-wasm-row1").where("objectrequiredindexdate", "=", maxDateTime).executeTakeFirst());
  await commitWork();
}

async function testHSCommitHandlers() {
  //We set up two VMs. One using the simple loadlib (getCodeContextHSVM) and one using a manually managed VM to ensure whdb manages ALL vms in the current codecontext
  const invoketarget = loadlib("mod::webhare_testsuite/tests/system/nodejs/data/invoketarget.whlib");
  const primary = await loadlib("mod::system/lib/database.whlib").getPrimary();
  await invoketarget.setGlobal(null); //cleanup

  await using manualvm = await createVM();
  //Manual VMs don't auto-open a transaction
  await manualvm.loadlib("mod::system/lib/database.whlib").openPrimary();

  const invoketarget_manualvm = manualvm.loadlib("mod::webhare_testsuite/tests/system/nodejs/data/invoketarget.whlib");
  const primary_manualvm = await manualvm.loadlib("mod::system/lib/database.whlib").getPrimary();

  test.assert(primary);
  test.assert(primary_manualvm);

  await beginWork();

  await invoketarget.SetGlobalOnFinish({ x: 121 });
  await invoketarget_manualvm.SetGlobalOnFinish({ x: 232 });

  test.eq(null, await invoketarget.getGlobal());
  test.eq(null, await invoketarget_manualvm.getGlobal());
  await commitWork();

  test.eq(false, await primary.isWorkOpen());
  test.eq(false, await primary_manualvm.isWorkOpen());
  test.eq({ x: 121, iscommit: true }, await invoketarget.getGlobal());
  test.eq({ x: 232, iscommit: true }, await invoketarget_manualvm.getGlobal());

  await invoketarget.setGlobal({ x: 222 });
  await invoketarget_manualvm.setGlobal({ x: 333 });

  await beginWork();
  await commitWork();
  test.eq({ x: 222 }, await invoketarget.getGlobal(), "Verifies the handler was cleared");
  test.eq({ x: 333 }, await invoketarget_manualvm.getGlobal(), "Verifies the handler was cleared");

  await beginWork();
  await invoketarget.SetGlobalOnFinish({ x: 343 });
  await invoketarget_manualvm.SetGlobalOnFinish({ x: 545 });
  await rollbackWork();

  test.eq({ x: 343, iscommit: false }, await invoketarget.getGlobal(), "Verify rollback works too");
  test.eq({ x: 545, iscommit: false }, await invoketarget_manualvm.getGlobal(), "Verify rollback works too");

  /// STORY: Install a rollback handler but CRASH the VM - shouldn't run finish handlers
  await beginWork();
  await invoketarget_manualvm.SetGlobalOnFinish({ x: 578 });
  await test.throws(/jscall aborted/, () => invoketarget_manualvm.Crash());
  await rollbackWork(); //this used to trigger: VM xxx-wasmmodule-0 has already shut down

  await test.throws(/jscall aborted/, manualvm.done);

}

async function testCodeContexts() {
  const context1 = new CodeContext("test_whdb: testCodeContexts: parallel", { context: 1 });
  const context2 = new CodeContext("test_whdb: testCodeContexts: parallel", { context: 2 });

  const c1 = context1.runGenerator(() => contexttests.inContextWHDB(40));
  const c2 = context2.runGenerator(() => contexttests.inContextWHDB(41));

  //prove the transactions are running in parallel:
  test.eq("inserted 40", (await c1.next()).value);
  test.eq("inserted 41", (await c2.next()).value);
  test.eqPartial([{ id: 41, harescript: false }], (await c2.next()).value, "context2 sees only 41");
  test.eqPartial([{ id: 40, harescript: false }], (await c1.next()).value, "context1 sees only 40");
  test.eqPartial([{ id: 40, harescript: true, text: `Inserting '40 from 'whcontext-2: test_whdb: testCodeContexts: parallel'` }], (await c1.next()).value, "context1 sees only 40");
  test.eqPartial([{ id: 41, harescript: true, text: `Inserting '41 from 'whcontext-3: test_whdb: testCodeContexts: parallel'` }], (await c2.next()).value, "context2 sees only 41");

  //Now HS will update it, then JS will return it
  test.eqPartial([{ id: 40, harescript: false, text: `Inserting '40 from 'whcontext-2: test_whdb: testCodeContexts: parallel' (updated)` }], (await c1.next()).value, "context1 sees only 40");
  test.eqPartial([{ id: 41, harescript: false, text: `Inserting '41 from 'whcontext-3: test_whdb: testCodeContexts: parallel' (updated)` }], (await c2.next()).value, "context2 sees only 41");

  //and that, once committed, they see each other's changes:
  test.eq("committed", (await c1.next()).value);
  test.eq("committed", (await c2.next()).value);
  test.eqPartial([{ id: 40 }, { id: 41 }], (await c1.next()).value, "context1 sees both now");
  test.eqPartial([{ id: 40 }, { id: 41 }], (await c2.next()).value, "context2 sees both now");
  await context1.close();
  await context2.close();
}

/* TODO: how useful is this test really?  codecontexts very easily get bound and I think their whole
   point is that we'll manually shut them down whenever their scoope/rquest ends - so garbage collection is irrelevant?

// Test that code contexts are kept when referencable and released when done
async function testCodeContexts2() {
  let weak: WeakRef<CodeContext> | undefined;

  // eslint-disable-next-line no-inner-declarations
  async function testContextGC(d: PromiseWithResolvers<void>) {
    const gccontext = new CodeContext("test_whdb: testCodeContexts: gc test", {});
    weak = new WeakRef(gccontext);

    await gccontext.run(async () => {
      const itr = contexttests.inContextWHDB(20);
      for await (const i of itr) {
        void (i); // ignore data
      }

      await d.promise;
    });

    gccontext.close();
  }

  await (async () => {
    const d = Promise.withResolvers<void>();
    const p = testContextGC(d);
    test.assert(Boolean(weak!.deref()), "Should exist while the async function is running");
    await test.triggerGarbageCollection();
    test.assert(Boolean(weak!.deref()), "Should exist while the async function is running");
    d.resolve();
    await p;
  })();

  console.log("Waiting for garbage collection. SmartBuffer's housekeepingtimer may delay this for 5 seconds");
  await test.wait(async () => {
    await test.triggerGarbageCollection();
    return !weak!.deref();
  }, "The context should have been collected after the function finished");
  console.log("Garbage collection verified");
}
*/

async function testMutex() {
  let workGotLock = false;

  //Test we're actually waiting for a lock
  const dblock1 = await lockMutex("webhare_testsuite:dblock1");
  const workpromise = beginWork({ mutex: ["webhare_testsuite:dblock1", "webhare_testsuite:dblock2"] }).then(() => workGotLock = true);
  await sleep(50);
  test.assert(!workGotLock);

  //Verify lock order is honored (ie beginWork doesn't try to lock dblock2 before dblock1 is obtained. strict lock ordering is required for preventing deadlocks)
  const dblock2 = await lockMutex("webhare_testsuite:dblock2");
  dblock2.release();
  test.assert(!workGotLock);

  //Now release dblock1..
  dblock1.release();
  //Wait for the DB to obtain the locks
  await test.wait(() => workGotLock === true);

  //Now verify that we can't obtain the locks
  test.eq(null, await lockMutex("webhare_testsuite:dblock2", { timeout: 0 }));
  test.eq(null, await lockMutex("webhare_testsuite:dblock1", { timeout: 0 }));

  //Commit the work
  await workpromise;
  await commitWork();

  //Verify we can get the locks
  (await lockMutex("webhare_testsuite:dblock1")).release();
  (await lockMutex("webhare_testsuite:dblock2")).release();
}

async function testFinishHandlers() {
  const handlerresult: string[] = [];

  const push_result_callback = {
    onBeforeCommit: async () => { await sleep(20); handlerresult.push("beforecommit"); },
    onBeforeRollback: async () => { await sleep(20); handlerresult.push("beforerollback"); },
    onAfterPrepare: async () => { await sleep(20); handlerresult.push("afterprepare"); },
    onCommitEvents: async () => { await sleep(20); handlerresult.push("commitevents"); },
    onCommit: async () => { await sleep(20); handlerresult.push("commit"); },
    onRollback: async () => { await sleep(20); handlerresult.push("rollback"); },
  } satisfies FinishHandler;

  const klaversymbol = Symbol("klaver");
  using eventStream = subscribeToEventStream("webhare_testsuite:worktest.*");

  test.throws(/work has already been closed/i, () => onFinishWork(push_result_callback));

  //Test that tag reuse properly ignores the second provided commithandler, test that callbacks are invoked to register handlers
  await beginWork();
  test.eq(push_result_callback, onFinishWork(push_result_callback, { uniqueTag: klaversymbol }));
  test.eq<any>(push_result_callback, onFinishWork({ onCommit: () => { throw new Error("should not be invoked!"); } }, { uniqueTag: klaversymbol }));
  //Register it twice, should dedupe
  broadcastOnCommit("webhare_testsuite:worktest.1");
  broadcastOnCommit("webhare_testsuite:worktest.1");
  broadcastOnCommit("webhare_testsuite:worktest.2");
  onFinishWork(() => ({
    onCommit: async () => {
      handlerresult.push('second');
      test.eq(false, isWorkOpen());
      await beginWork();
      await commitWork();
    }
  } satisfies FinishHandler)); // returns number
  onFinishWork(() => ({ onCommit: () => { /* empty */ } })); // test if returning void is accepted

  await commitWork();
  // Finish handlers are called serially (parallel executing allows opening parallel work in independent HSVMs)
  test.eq(["beforecommit", "afterprepare", "commitevents", "commit", "second"], handlerresult);
  const allevents = [(await eventStream.next()).value, (await eventStream.next()).value];

  //ensure both expected events are there
  test.assert(allevents.find(_ => _.name === "webhare_testsuite:worktest.1"));
  test.assert(allevents.find(_ => _.name === "webhare_testsuite:worktest.2"));

  //clear event logs and prepare to test explicit rollback
  handlerresult.splice(0, handlerresult.length);

  await beginWork();
  broadcastOnCommit("webhare_testsuite:worktest.3");
  onFinishWork(push_result_callback);
  await rollbackWork();

  await beginWork();
  broadcastOnCommit("webhare_testsuite:worktest.4"); //extra event so we can see if whether any broadcasts should have been processed
  await commitWork();

  test.eq(["beforerollback", "afterprepare", "rollback"], handlerresult);
  test.eq("webhare_testsuite:worktest.4", (await eventStream.next()).value.name);

  //clear event logs and prepare to test failed commit
  handlerresult.splice(0, handlerresult.length);

  await beginWork();
  broadcastOnCommit("webhare_testsuite:worktest.5");
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.rights_tree").values({ parent: -100, name: "test_whdb__dummyinsert" }).execute();
  onFinishWork(push_result_callback);
  await test.throws(/violates foreign key constraint/, () => commitWork());
  test.eq(false, isWorkOpen());

  await beginWork();
  broadcastOnCommit("webhare_testsuite:worktest.6"); //extra event so we can see if whether any broadcasts should have been processed
  await commitWork();

  test.eq(["beforecommit", "afterprepare", "rollback"], handlerresult);
  test.eq("webhare_testsuite:worktest.6", (await eventStream.next()).value.name);

  //clear event logs and prepare to test failed precommits. these still turn into a visible rollback
  handlerresult.splice(0, handlerresult.length);

  await beginWork();
  broadcastOnCommit("webhare_testsuite:worktest.7");
  onFinishWork({ ...push_result_callback, onBeforeCommit: () => { throw new Error("beforecommit failed"); } });
  await test.throws(/beforecommit failed/, () => commitWork());
  test.eq(false, isWorkOpen());

  await beginWork();
  broadcastOnCommit("webhare_testsuite:worktest.8"); //extra event so we can see if whether any broadcasts should have been processed
  await commitWork();

  test.eq(["beforerollback", "afterprepare", "rollback"], handlerresult);
  test.eq("webhare_testsuite:worktest.8", (await eventStream.next()).value.name);
}

async function testIsolation() {
  await beginWork({ isolationLevel: "repeatable read" });
  await query("select 1"); //we need to start querying to actually establish the starting point in PG

  const isolatedContext = new CodeContext("test_whdb: testIsolation");
  let nextid: number;
  await isolatedContext.run(async () => {
    await beginWork();
    nextid = await nextVal("webhare_testsuite.exporttest.id");
    await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: nextid, text: "Isolationtest" }).execute();
    test.eq({ text: "Isolationtest" }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());
    await commitWork();

    test.eq({ text: "Isolationtest" }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());
  });

  test.eq(undefined, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid!).executeTakeFirst());
  await commitWork();
}

async function testSeparatePrimary() {
  await beginWork();
  const nextid: number = await nextVal("webhare_testsuite.exporttest.id");
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: nextid, text: "Record 1" }).execute();
  test.eq({ text: "Record 1" }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());

  const isolatedContext1 = new CodeContext("test_whdb: testSeparatePrimary #1");
  let nextid2: number;
  await isolatedContext1.run(async () => {
    test.assert(!await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());
    test.eq(false, isWorkOpen());

    await beginWork();
    nextid2 = await nextVal("webhare_testsuite.exporttest.id");
    test.eq(true, isWorkOpen());
    await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: nextid2, text: "Record 2" }).execute();
  });

  const isolatedContext2 = new CodeContext("test_whdb: testSeparatePrimary #2");
  await isolatedContext2.run(async () => {
    test.eq(false, isWorkOpen());
    //both records are not in this stash!
    test.assert(!await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());
    test.assert(!await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid2).executeTakeFirst());
    await beginWork(); //let's open some work on this stash
  });

  //we're back in the first transaction where 'nextid' lives
  test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());
  test.assert(!await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid2!).executeTakeFirst());

  await isolatedContext1.run(async () => { //brings us back into the second transaction where 'nextid2' lives

    test.assert(!await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());
    test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid2).executeTakeFirst());

    await commitWork(); //commits the second transaction
    test.eq(false, isWorkOpen());
  });

  //back to the first transaction again
  test.eq(true, isWorkOpen());
  test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());
  await commitWork(); //commits the first transaction. only the third transaction (living in stashed3) is still out there

  await isolatedContext2.run(async () => {
    test.eq(true, isWorkOpen());
    await rollbackWork();
    test.eq(false, isWorkOpen());

    test.eq({ text: "Record 1" }, await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid).executeTakeFirst());

    //Now that the primitives work, test the stashing APIs
    const id3 = await runInWork(async () => {
      const nextid3: number = await nextVal("webhare_testsuite.exporttest.id");
      await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: nextid3, text: "Record 3" }).execute();
      return nextid3;
    });

    test.eq(false, isWorkOpen());
    test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", id3).executeTakeFirst());

    await beginWork();
    const nextid4: number = await nextVal("webhare_testsuite.exporttest.id");
    await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: nextid4, text: "Record 4" }).execute();
    const id5 = await runInSeparateWork(async () => {
      const nextid5: number = await nextVal("webhare_testsuite.exporttest.id");
      await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id: nextid5, text: "Record 5" }).execute();

      test.assert(!await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid4).executeTakeFirst());
      test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid5).executeTakeFirst());
      return nextid5;
    });
    test.eq(true, isWorkOpen());
    test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid4).executeTakeFirst());
    await rollbackWork();

    test.assert(!await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", nextid4).executeTakeFirst());
    test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", id5).executeTakeFirst());
  });
}

async function testHSRunInSeparatePrimary() {
  const invoketarget = loadlib("mod::webhare_testsuite/tests/system/nodejs/data/invoketarget.whlib");

  const id1 = await invoketarget.InsertUsingSeparateTrans();
  test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", id1).executeTakeFirst());

  await beginWork();
  const id2 = await invoketarget.InsertUsingSeparateTrans();
  await commitWork();
  test.assert(await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("text").where("id", "=", id2).executeTakeFirst());
}

async function testPreparedStatementsAcrossVMs() {
  const invoketargetlib = "mod::webhare_testsuite/tests/system/nodejs/data/invoketarget.whlib";
  await beginWork();
  await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute();
  const first = await nextVal("webhare_testsuite.exporttest.id"), second = await nextVal("webhare_testsuite.exporttest.id");
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values([{ id: first, text: "first" }, { id: second, text: "second" }]).execute();
  await commitWork();

  // The wasm driver prepares a query on its 16th use, so 20 uses run it as a prepared statement too
  const repeat = async (call: () => Promise<unknown>) => {
    let result;
    for (let i = 0; i < 20; ++i)
      result = await call();
    return result;
  };
  const countPrepared = async () => (await query<{ count: number }>("SELECT count(*)::integer AS count FROM pg_prepared_statements WHERE name LIKE 'prep\\_%'")).rows[0].count; //the HareScript driver's statements

  // A fresh code context has a fresh context VM, which prepares its statements on the primary connection
  const context = new CodeContext("testPreparedStatementsAcrossVMs");
  try {
    await context.run(async () => {
      const contextvm = loadlib(invoketargetlib);
      test.eq("first", await repeat(() => contextvm.GetExportText(first)));
      await beginWork();
      await repeat(() => contextvm.AddExportRow("second")); //every other row says 'second', so GetOtherExportText stays predictable
      await commitWork();
      const preparedOnPrimary = await countPrepared();

      await runInSeparateWork(async () => {
        // Another VM in this code context prepares its statements on the separate connection
        await using othervm = await createVM();
        await othervm.loadlib("mod::system/lib/database.whlib").openPrimary();
        const other = othervm.loadlib(invoketargetlib);
        test.eq("second", await repeat(() => other.GetOtherExportText(first)));

        // The context VM now runs on the separate connection too: it may not reuse statements it prepared elsewhere
        test.eq("first", await repeat(() => contextvm.GetExportText(first)));
        await repeat(() => contextvm.AddExportRow("second"));
        // Both VMs can prepare more statements on the connection they share
        test.eq("first", await repeat(() => other.GetExportText(first)));
        test.eq("second", await repeat(() => contextvm.GetOtherExportText(first)));
      });

      // Back on the primary connection, the context VM reuses what it prepared there
      test.eq("first", await repeat(() => contextvm.GetExportText(first)));
      test.eq(preparedOnPrimary, await countPrepared());
    });
  } finally {
    await context.close();
  }
}

async function testClosedConnectionHandling() {
  const worker = new AsyncWorker;
  await worker.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#runShortLivedContext", 0);
  await worker.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#runShortLivedContext", 1);
  await worker.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#testQueryInNewContext");

  //test with an external kill to the postgres process to see if we catch serverside disconnects to
  const worker2 = new AsyncWorker;
  await worker2.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#runAndKillTransaction");
  await worker2.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#testQueryInNewContext");
}

/** Runs a passthrough query, resolves with the response or the error reported to the callback */
function runPassthroughQuery(conn: WHDBConnection, packets: Buffer) {
  const result = Promise.withResolvers<Buffer | Error>();
  const buffers: Buffer[] = [];
  conn.passthroughQuery(packets, data => {
    if (isError(data))
      result.resolve(data);
    else if (data)
      buffers.push(data);
    else
      result.resolve(Buffer.concat(buffers));
  });
  return result.promise;
}

/** A connection accepted by PGProxy */
interface ProxiedConnection {
  /** Forward the data held so far and everything after it */
  release: () => void;
  /** Set when the client closed its side of the connection */
  clientClosed: boolean;
}

/** A unix socket proxy in front of our PostgreSQL server, to control when or whether connections get opened */
class PGProxy {
  /** What to do with the next connection: forward it, hold its data until released or refuse it */
  nextConnection: "forward" | "hold" | "refuse" = "forward";
  readonly connections: ProxiedConnection[] = [];

  readonly socketDir: string;
  private readonly server: net.Server;

  private constructor(socketDir: string, server: net.Server) {
    this.socketDir = socketDir;
    this.server = server;
  }

  static async create() {
    const port = parseInt(process.env.PGPORT!) || 5432;
    const upstream = path.join(process.env.WEBHARE_PGHOST ?? process.env.PGHOST ?? "", `.s.PGSQL.${port}`);
    const socketDir = await mkdtemp(path.join(tmpdir(), "whpg-"));
    const server = net.createServer();
    const proxy = new PGProxy(socketDir, server);
    server.on("connection", client => proxy.accept(client, upstream));
    await new Promise<void>(resolve => server.listen(path.join(socketDir, `.s.PGSQL.${port}`), resolve));
    return proxy;
  }

  private accept(client: net.Socket, upstream: string) {
    const mode = this.nextConnection;
    this.nextConnection = "forward";
    if (mode === "refuse") {
      client.destroy();
      return;
    }

    const server = net.connect(upstream);
    const held: Array<Buffer | string> = [];
    let released = false;
    const conn: ProxiedConnection = {
      release: () => {
        if (released)
          return;
        released = true;
        for (const data of held)
          server.write(data);
        client.pipe(server);
      },
      clientClosed: false
    };
    client.on("data", data => {
      if (!released)
        held.push(data);
    });
    client.on("close", () => {
      conn.clientClosed = true;
      server.destroy();
    });
    server.on("close", () => client.destroy());
    client.on("error", () => { });
    server.on("error", () => { });
    server.pipe(client);
    this.connections.push(conn);
    if (mode === "forward")
      conn.release();
  }

  /** Start a worker that connects to the database through this proxy */
  createWorker() {
    const savedPGHost = process.env.WEBHARE_PGHOST;
    process.env.WEBHARE_PGHOST = this.socketDir; //a worker gets a copy of our environment when it's created
    try {
      return new AsyncWorker;
    } finally {
      if (savedPGHost === undefined)
        delete process.env.WEBHARE_PGHOST;
      else
        process.env.WEBHARE_PGHOST = savedPGHost;
    }
  }

  async close() {
    for (const conn of this.connections)
      conn.release();
    await new Promise(resolve => this.server.close(resolve));
    await rm(this.socketDir, { recursive: true, force: true });
  }
}

/* Closing a code context whose database connection is still being opened. The connections of the worker go through a
   PGProxy, so we can delay or refuse them like a slow or unreachable PostgreSQL server would */
async function testConnectingConnectionClose() {
  const helpers = `${__dirname}/data/whdb-connect-tests.ts`;
  const proxy = await PGProxy.create();
  const worker = proxy.createWorker();
  try {
    await worker.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#testQueryInNewContext"); //lets the worker do its own setup

    ////////////////////////////////////////////////////////////////
    // STORY: Closing waits for a connection that is still being opened, and closes it
    {
      proxy.nextConnection = "hold";
      let closed = false;
      const before = proxy.connections.length;
      const closing = worker.callRemote(`${helpers}#closeWhileConnecting`).then(() => closed = true);
      const conn = await test.wait(() => proxy.connections[before]);
      await sleep(250);
      test.eq(false, closed, "close() returned while the connection was still being opened");
      conn.release();
      await closing;
      await test.wait(() => conn.clientClosed, "The connection should be closed after it has been opened");
    }

    ////////////////////////////////////////////////////////////////
    // STORY: Closing stops waiting for a connection that takes too long to open, but closes it once opened
    {
      proxy.nextConnection = "hold";
      await worker.callRemote(`${helpers}#closeWhileConnecting`); //takes 5 seconds, WHDBConnectionImpl's closeConnectWaitMs
      const conn = proxy.connections.at(-1)!;
      test.eq(false, conn.clientClosed);
      conn.release();
      await test.wait(() => conn.clientClosed, "The connection should be closed after it has been opened");
    }

    ////////////////////////////////////////////////////////////////
    // STORY: A failed connection attempt is reported to a passthrough query waiting for it, and doesn't break close()
    {
      proxy.nextConnection = "refuse";
      const error = await worker.callRemote<string>(`${helpers}#passthroughWhileConnecting`);
      test.assert(error !== "no error", "The passthrough query should report the failed connection attempt");
      // An unhandled rejection of the connection attempt would have crashed the worker
      await worker.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#testQueryInNewContext");
    }
  } finally {
    worker.close();
    await proxy.close();
  }
}

/* A rollback handler that fails while a code context closes doesn't keep the database connection open. The connections
   of the worker go through a PGProxy, so we can see whether the worker really closes them */
async function testCloseWithFailingRollbackHandler() {
  const helpers = `${__dirname}/data/whdb-connect-tests.ts`;
  const mutex = "webhare_testsuite:closefailingrollback";
  const stashedMutex = "webhare_testsuite:closefailingrollback_stashed";
  const proxy = await PGProxy.create();
  const worker = proxy.createWorker();
  try {
    await worker.callRemote("@mod-webhare_testsuite/tests/system/nodejs/data/context-tests.ts#testQueryInNewContext"); //lets the worker do its own setup

    for (const stage of ["onBeforeRollback", "onRollback"] as const) {
      ////////////////////////////////////////////////////////////////
      // STORY: A failing rollback handler is reported by close(), which still closes the connection and releases the mutex
      const before = proxy.connections.length;
      test.eq(`Simulated ${stage} failure`, await worker.callRemote<string>(`${helpers}#closeWithFailingRollbackHandler`, stage, mutex));
      const conns = proxy.connections.slice(before);
      test.eq(1, conns.length);
      // Before, the PostgreSQL session stayed alive, and with a failing onBeforeRollback even kept its transaction open
      await test.wait(() => conns[0].clientClosed, { timeout: 5000, annotation: `The connection should be closed after a failing ${stage}` });
      const lock = await lockMutex(mutex, { timeout: 0 });
      test.assert(lock, `The mutex should be released after a failing ${stage}`);
      lock.release();
    }

    ////////////////////////////////////////////////////////////////
    // STORY: Stashed work is closed too, and releases its mutex, when the current work fails to roll back
    {
      const before = proxy.connections.length;
      test.eq("Simulated onBeforeRollback failure", await worker.callRemote<string>(`${helpers}#closeWithFailingRollbackHandler`, "onBeforeRollback", mutex, stashedMutex));
      const conns = proxy.connections.slice(before);
      test.eq(2, conns.length);
      await test.wait(() => conns.every(conn => conn.clientClosed), { timeout: 5000, annotation: "Both connections should be closed" });
      for (const name of [mutex, stashedMutex]) {
        const lock = await lockMutex(name, { timeout: 0 });
        test.assert(lock, `Mutex '${name}' should be released`);
        lock.release();
      }
    }
  } finally {
    worker.close();
    await proxy.close();
  }
}

async function testDeferredConnectionHandling() {
  // Parse, Bind, Describe, Execute and Sync for 'select 1'
  const selectOne = Buffer.from("50000000100073656c6563742031000000420000000e0000000000000001000144000000065000450000000900000000005300000004", "hex");
  // Only the Parse message, this query is rejected because it doesn't end with a Sync
  const parseOnly = Buffer.from("50000000100073656c6563742031000000", "hex");

  // STORY: A deferred passthrough query that fails to dispatch reports that through its callback
  {
    await using context = new CodeContext("test_whdb: deferred dispatch failure");
    const conn = context.run(() => getConnection()) as WHDBConnectionImpl;
    // Dispatching only fails on a closed connection (eg. one the server terminated right after it was opened), which a
    // just-opened connection isn't. So fake the client to test that such a failure is reported through the callback,
    // as we can't throw to the caller anymore
    const failure = new Error("Simulated dispatch failure");
    conn.waitConnected = async () => ({ passthroughQuery() { throw failure; } }) as unknown as Awaited<ReturnType<WHDBConnectionImpl["waitConnected"]>>;
    test.eq(failure, await runPassthroughQuery(conn, selectOne));
  }

  // STORY: A deferred passthrough callback that throws isn't invoked again, and the connection keeps working
  {
    await using context = new CodeContext("test_whdb: throwing deferred callback");
    const conn = context.run(() => getConnection()) as WHDBConnectionImpl;
    const calls: Array<Buffer | Error | null> = [];
    const callbackFailure = new Error("Simulated callback failure");

    // postgrease reports the callback's exception as an unhandled rejection. Catch that one so it doesn't fail the test
    const rejections: unknown[] = [];
    const originalListeners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", (reason, promise) => {
      if (reason === callbackFailure)
        rejections.push(reason);
      else if (originalListeners.length) //not ours, leave it to the original handlers
        for (const listener of originalListeners)
          listener(reason, promise);
      else //no handlers, so crash like node would have done
        process.nextTick(() => { throw reason; });
    });
    try {
      test.assert(isPromise(context.run(() => conn.waitConnected())), "Connection should still be opening");
      conn.passthroughQuery(parseOnly, data => {
        calls.push(data);
        throw callbackFailure;
      });
      await test.wait(() => rejections.length > 0);
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const listener of originalListeners)
        process.on("unhandledRejection", listener);
    }
    test.eq(1, calls.length);
    test.eq(/must end with a Sync message/, (calls[0] as Error).message);
    test.eq([callbackFailure], rejections);

    test.assert(Buffer.isBuffer(await runPassthroughQuery(conn, selectOne)), "Connection should still work after the throwing callback");
  }
}

async function testSeparatePrimaryLeak() {
  //there was a bug with works not releaseing their connections
  const startConns = await getNumConnections();
  await beginWork();
  for (let i = 0; i < 100; ++i) {
    await runInSeparateWork(async () => {
      await runInSeparateWork(async () => {
        await writeRegistryKey("webhare_testsuite:tests.response", i + "y");
      });
    });
  }

  const endConns = await getNumConnections();
  //we'll tolerate up to 40 connections as things may happen in parallel, but if the # of added connections is too high the bug is still there
  test.assert((endConns - startConns) < 40, `${endConns - startConns} connections were added during the test!`);

  await rollbackWork();
}

async function testFailingCommitHandler() {
  // An onCommit handler that fails runs after the database acknowledged the commit, so it must not undo anything
  await beginWork();
  const id = await nextVal("webhare_testsuite.exporttest.id");
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id, text: "committed despite a failing handler" }).execute();
  let rolledBack = false, laterHandlerCommitted = false;
  onFinishWork({
    onCommit: () => { throw new Error("onCommit handler failed"); },
    onRollback: () => { rolledBack = true; }
  });
  onFinishWork({ onCommit: () => { laterHandlerCommitted = true; } });
  await test.throws(/onCommit handler failed/, commitWork());
  test.eq(false, rolledBack, "an acknowledged commit must not be reported as a rollback");
  test.eq(true, laterHandlerCommitted, "a failing handler doesn't keep the others from learning about the commit");
  test.eq([{ id }], await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("id").where("id", "=", id).execute());

  // The failing handler opened new work under the same mutex before failing. That work must stay attached, and
  // still own the mutex, when the commit cleans up after the failure.
  const mutex = "webhare_testsuite:failingcommithandler";
  await beginWork({ mutex });
  onFinishWork({
    onCommit: async () => {
      await beginWork({ mutex });
      throw new Error("handler failed after opening work");
    }
  });
  try {
    await test.throws(/handler failed after opening work/, commitWork());
    test.eq(true, isWorkOpen(), "the work opened by the handler must stay attached");
    test.eq(true, hasMutex(mutex), "the mutex taken by the new work must still be known to be held");
  } finally {
    if (isWorkOpen())
      await rollbackWork();
  }

  await runInWork(() => db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").where("id", "=", id).execute());
}

/* A failing rollback handler doesn't stop the rollback: the work is still rolled back, its mutex is released and the
   onRollback handlers run, and the failure is reported afterwards */
async function testFailingRollbackHandler() {
  const mutex = "webhare_testsuite:failingrollbackhandler";
  await beginWork({ mutex });
  const id = await nextVal("webhare_testsuite.exporttest.id");
  await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values({ id, text: "rolled back despite a failing handler" }).execute();
  const invoked: string[] = [];
  onFinishWork({ onBeforeRollback: () => { throw new Error("onBeforeRollback handler failed"); } });
  onFinishWork({
    onBeforeRollback: () => { invoked.push("onBeforeRollback"); },
    onAfterPrepare: () => { invoked.push("onAfterPrepare"); },
    onRollback: () => { invoked.push("onRollback"); }
  });

  await test.throws(/onBeforeRollback handler failed/, rollbackWork());
  test.eq(false, isWorkOpen());
  test.eq(["onBeforeRollback", "onAfterPrepare", "onRollback"], invoked, "The other handlers should still run");
  test.eq([], await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select("id").where("id", "=", id).execute());
  const lock = await lockMutex(mutex, { timeout: 0 });
  test.assert(lock, "The mutex of the work should be released");
  lock.release();

  // A throwing or rejecting onAfterPrepare handler doesn't skip the other onAfterPrepare handlers, and the rollback waits for them
  await beginWork({ mutex });
  invoked.length = 0;
  onFinishWork({ onAfterPrepare: () => { throw new Error("onAfterPrepare handler threw"); } });
  onFinishWork({ onAfterPrepare: () => Promise.reject(new Error("onAfterPrepare handler rejected")) });
  onFinishWork({
    onAfterPrepare: async () => { await sleep(50); invoked.push("onAfterPrepare"); },
    onRollback: () => { invoked.push("onRollback"); }
  });

  await test.throws(/Rolling back work failed/, rollbackWork());
  test.eq(false, isWorkOpen());
  test.eq(["onAfterPrepare", "onRollback"], invoked, "The other onAfterPrepare handler should finish before the rollback");
  const lock2 = await lockMutex(mutex, { timeout: 0 });
  test.assert(lock2, "The mutex of the work should be released");
  lock2.release();
}

async function testDeadlockDetection() {
  // See if deadlock detection is working and throws the appropriate DatabaseError with the 40P01 code
  {
    await beginWork();
    await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute();
    await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values([{ id: 1, text: "Record 1" }, { id: 2, text: "Record 2" }]).execute();
    await commitWork();

    const ctxt1 = new CodeContext("test_whdb: Context #1");
    const ctxt2 = new CodeContext("test_whdb: Context #1");

    const update1_1 = Promise.withResolvers<void>();
    const update2_2 = Promise.withResolvers<void>();

    const run1 = ctxt1.run(async () => {
      await beginWork();
      // update row 1. we're also getting numChangedRows: undefined which is a kysely thing and just means our driver doesn't support that field
      test.eqPartial([{ numUpdatedRows: 1n }], await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 1 - updated1" }).where("id", "=", 1).execute());
      // wait for the second context to update row 2
      update1_1.resolve();
      await update2_2.promise;
      // update row 2 - which will deadlock if the second context updated row 1 first
      await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 2 - updated1" }).where("id", "=", 2).execute();
      await commitWork();
    }).catch(e => e);

    const run2 = ctxt2.run(async () => {
      await beginWork();
      // update row 2 (not the one the first context is updated first)
      await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 2 - updated2" }).where("id", "=", 2).execute();
      // wait for the first context to update row 1
      update2_2.resolve();
      await update1_1.promise;
      // update row 1 - which will deadlock if the first context updated row 2 first
      await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 1 - updated2" }).where("id", "=", 1).execute();
      await commitWork();
    }).catch(e => e);

    const error = await run1 || await run2;

    test.assert(isDatabaseError(error), "At least one of the runs should have failed with a deadlock error");
    test.eq("40P01", error.code);
  }

  // See if deadlock detection is working and throws the appropriate DatabaseError with the 40P01 code
  {
    await beginWork();
    await db<WebHareTestsuiteDB>().deleteFrom("webhare_testsuite.exporttest").execute();
    await db<WebHareTestsuiteDB>().insertInto("webhare_testsuite.exporttest").values([{ id: 1, text: "Record 1" }, { id: 2, text: "Record 2" }]).execute();
    await commitWork();

    const ctxt1 = new CodeContext("test_whdb: Context #1");
    const ctxt2 = new CodeContext("test_whdb: Context #1");

    const update1_1 = Promise.withResolvers<void>();
    const update2_2 = Promise.withResolvers<void>();

    let run1_itr = 0, run2_itr = 0;
    const run1 = ctxt1.run(async () => {
      await runInWork(async () => {
        ++run1_itr;
        /* If run1 is the deadlock victim, its retry can start before run2 commits. Because run1 uses
           serializable isolation, its first UPDATE would then establish a snapshot that predates
           run2's commit. After waiting for run2's row lock, that UPDATE can fail with a serialization
           error (40001), requiring another retry: four attempts in total instead of the expected three.
           The retry backoff only makes this race less likely; it does not guarantee commit ordering.

           Wait for run2 to finish before a retry issues its first query and establishes its snapshot.
           runInWork has already opened the transaction here, but START TRANSACTION alone does not
           establish that snapshot. Only retries may wait: the first attempts must run concurrently
           to produce the deadlock this test is intended to exercise. */
        if (run1_itr > 1)
          await run2;
        // update row 1
        await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 1 - updated1" }).where("id", "=", 1).execute();
        // wait for the second context to update row 2
        update1_1.resolve();
        await update2_2.promise;
        // update row 2 - which will deadlock if the second context updated row 1 first
        await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 2 - updated1" }).where("id", "=", 2).execute();
      }, { autoRetry: true, isolationLevel: "serializable" });
    }).catch(e => e);

    const run2 = ctxt2.run(async () => {
      await runInWork(async () => {
        ++run2_itr;
        // update row 2 (not the one the first context is updated first)
        await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 2 - updated2" }).where("id", "=", 2).execute();
        // wait for the first context to update row 1
        update2_2.resolve();
        await update1_1.promise;
        // update row 1 - which will deadlock if the first context updated row 2 first
        await db<WebHareTestsuiteDB>().updateTable("webhare_testsuite.exporttest").set({ text: "Record 1 - updated2" }).where("id", "=", 1).execute();
      }, { autoRetry: true });
    }).catch(e => e);

    test.eq(undefined, await run1);
    test.eq(undefined, await run2);
    test.eq(3, run1_itr + run2_itr, "1 normal run, 1 deadlock, 1 retry");

    test.eq(run1_itr === 2 ? [
      { id: 1, text: "Record 1 - updated1" },
      { id: 2, text: "Record 2 - updated1" },
    ] : [
      { id: 1, text: "Record 1 - updated2" },
      { id: 2, text: "Record 2 - updated2" },
    ], await db<WebHareTestsuiteDB>().selectFrom("webhare_testsuite.exporttest").select(["id", "text"]).orderBy("id").execute());
  }
}

async function testOtherTypes() {
  /* Test some types that are not commonly used to ensure our type conversions are working correctly */

  await beginWork();
  await query(`DROP TABLE IF EXISTS webhare_testsuite.exotic_types_test CASCADE`);
  await query(`
    CREATE TABLE webhare_testsuite.exotic_types_test (
      id SERIAL PRIMARY KEY,
      uuid UUID,
      timestamp_tz TIMESTAMPTZ
  )`);

  const testuuid = `550e8400-e29b-41d4-a716-446655440000`;
  const testtimestamp = new Date("2023-01-02T15:04:05.678Z").toTemporalInstant();
  const testtimestamp2 = Temporal.Instant.from("2023-01-02T15:04:05.678902Z"); // Number can't represent 2023-01-02T15:04:05.678901Z exactly

  type ExoticTypesDB = {
    "webhare_testsuite.exotic_types_test": {
      id: number;
      uuid: string;
      timestamp_tz: Temporal.Instant | number; // +Infinity and -Infinity don't have literals
    };
  };

  await db<ExoticTypesDB>().insertInto("webhare_testsuite.exotic_types_test").values([
    {
      id: 1,
      uuid: overrideValueType(testuuid, "uuid"),
      timestamp_tz: testtimestamp,
    }, {
      id: 2,
      uuid: overrideValueType(testuuid, "uuid"),
      timestamp_tz: overrideValueType(Infinity, "timestamptz"),
    }, {
      id: 3,
      uuid: overrideValueType(testuuid, "uuid"),
      timestamp_tz: overrideValueType(-Infinity, "timestamptz"),
    }, {
      id: 4,
      uuid: overrideValueType(testuuid, "uuid"),
      timestamp_tz: testtimestamp2,
    }, {
      id: 5,
      uuid: overrideValueType(testuuid, "uuid"),
      timestamp_tz: overrideValueType(Number(testtimestamp2.epochNanoseconds) / 1000000, "timestamptz"),
    }
  ]).execute();

  await commitWork();

  const rows = await db<ExoticTypesDB>()
    .selectFrom("webhare_testsuite.exotic_types_test")
    .selectAll()
    .orderBy("id")
    .execute();
  test.eq([
    {
      id: 1,
      uuid: testuuid,
      timestamp_tz: testtimestamp,
    },
    {
      id: 2,
      uuid: testuuid,
      timestamp_tz: Infinity,
    }, {
      id: 3,
      uuid: testuuid,
      timestamp_tz: -Infinity,
    }, {
      id: 4,
      uuid: testuuid,
      timestamp_tz: testtimestamp2,
    }, {
      id: 5,
      uuid: testuuid,
      timestamp_tz: testtimestamp2,
    }
  ], rows);
}

test.runTests([
  cleanup,
  testWork,
  testQueries,
  testPlugins,
  testTypes,
  testHSWorkSync,
  testTypesWithHS,
  testMutex,
  testFinishHandlers,
  testCodeContexts,
  testIsolation,
  testSeparatePrimary,
  testHSRunInSeparatePrimary,
  testPreparedStatementsAcrossVMs,
  testHSCommitHandlers, //moving this higher triggers races around commit handlers and VM shutdowns
  testClosedConnectionHandling,
  testConnectingConnectionClose,
  testCloseWithFailingRollbackHandler,
  testDeferredConnectionHandling,
  testSeparatePrimaryLeak,
  testFailingCommitHandler,
  testFailingRollbackHandler,
  testDeadlockDetection,
  testOtherTypes,
]);
