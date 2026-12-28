/* Functions invoked by test_calljs_jswork.whscr through CallJS, while HareScript has JavaScript work open */

import { broadcastOnCommit, commitWork, rollbackWork, db, isWorkOpen, nextVal, onFinishWork, uploadBlob, workHasMutex } from "@webhare/whdb";
import type { WebHareTestsuiteDB } from "wh:db/webhare_testsuite";
import { broadcast, WebHareBlob } from "@webhare/services";
import { openFolder } from "@webhare/whfs";

export { isWorkOpen, workHasMutex };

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

/** Broadcast an event on commit, and an event from a finish handler with the stage it ran in */
export async function registerFinishHandlers(prefix: string): Promise<void> {
  broadcastOnCommit(`${prefix}.broadcast`, { value: 42 });
  onFinishWork({
    onCommit: () => broadcast(`${prefix}.finished`, { stage: "commit" }),
    onRollback: () => broadcast(`${prefix}.finished`, { stage: "rollback" }),
  });
}

export async function tryCommit(): Promise<void> {
  await commitWork();
}

export async function tryRollback(): Promise<void> {
  await rollbackWork();
}

export async function registerFailingCommitHandler(): Promise<void> {
  onFinishWork({
    onCommit: () => { throw new Error("onCommit failure"); }
  });
}

export async function registerFailingRollbackHandler(): Promise<void> {
  onFinishWork({
    onRollback: () => { throw new Error("onRollback failure"); }
  });
}

export async function createTestFolder(parentId: number, name: string): Promise<number> {
  return (await (await openFolder(parentId)).createFolder(name)).id;
}
