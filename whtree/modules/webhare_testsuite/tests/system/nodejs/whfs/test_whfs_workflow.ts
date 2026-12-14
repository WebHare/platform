import * as test from "@mod-webhare_testsuite/js/wts-backend.ts";
import { beginWork, commitWork, rollbackWork } from "@webhare/whdb";
import { openFile, whfsType } from "@webhare/whfs";
import { openWorkflowManager } from "@webhare/whfs/src/workflow";

const workflowType = "webhare_testsuite:global.type_clone_ondraft";

async function testDraftsAndAutosaves() {
  await beginWork();
  const tmpfolder = await test.getTestSiteJSTemp();
  const file = await tmpfolder.createFile("workflow.html", { type: "platform:filetypes.richdocument", title: "Original title" });
  await whfsType(workflowType).set(file.id, { onDraftString: "Live" });

  test.eq(true, (await (await openWorkflowManager(file.id, { workflowTypes: [workflowType] })).getCurrentStatus()).readOnly, "no user and no assumeWriteAccess means read only");
  await test.throws(/read-only mode/, async () => (await openWorkflowManager(file.id, { readOnly: true })).save());
  await test.throws(/not a known content type/, () => openWorkflowManager(file.id, { workflowTypes: ["webhare_testsuite:global.no_such_type"] }));

  const mgr = await openWorkflowManager(file.id, { workflowTypes: [workflowType], assumeWriteAccess: true });
  test.eqPartial({ autosaveMine: false, hasDraft: false, readOnly: false, editable: true, publish: false }, await mgr.getCurrentStatus());
  test.eq(file.id, await mgr.getContentObject("autosave"));
  test.eq(null, await mgr.getObjectIdForInspect("draft"));

  //Edit: creates an import of the current state and an autosave
  await mgr.set(workflowType, { onDraftString: "Autosaved" });
  await mgr.updateMetadata({ title: "Autosaved title" });
  test.eqPartial({ autosaveMine: true, hasDraft: false }, await mgr.getCurrentStatus());
  const autosaveId = await mgr.getObjectIdForInspect("autosave");
  test.assert(autosaveId && autosaveId !== file.id);
  test.eq({ onDraftString: "Autosaved" }, await mgr.get(workflowType));
  test.eqPartial({ title: "Autosaved title" }, await mgr.getMetadata());
  test.eq({ onDraftString: "Live" }, await whfsType(workflowType).get(file.id), "live object must not change yet");
  test.eq("Original title", (await openFile(file.id)).title);

  //Save as draft. The unpublished file's title follows the draft (its name was taken over by the autosave)
  await mgr.save();
  test.eqPartial({ autosaveMine: false, hasDraft: true }, await mgr.getCurrentStatus());
  test.eq(autosaveId, await mgr.getObjectIdForInspect("draft"));
  const afterDraft = await openFile(file.id);
  test.eq({ title: "Autosaved title", name: "workflow.html" }, { title: afterDraft.title, name: afterDraft.name });
  test.eq({ onDraftString: "Live" }, await whfsType(workflowType).get(file.id));

  //Edit the draft and discard that autosave again
  await mgr.set(workflowType, { onDraftString: "Discarded" });
  test.eq({ onDraftString: "Discarded" }, await mgr.get(workflowType));
  await mgr.discardAutosavedChanges();
  test.eqPartial({ autosaveMine: false, hasDraft: true }, await mgr.getCurrentStatus());
  test.eq({ onDraftString: "Autosaved" }, await mgr.get(workflowType));

  //Finalize the draft and publish
  await mgr.save({ finalize: true, publish: true });
  test.eqPartial({ autosaveMine: false, hasDraft: false, publish: true }, await mgr.getCurrentStatus());
  test.eq({ onDraftString: "Autosaved" }, await whfsType(workflowType).get(file.id));
  const afterFinal = await openFile(file.id);
  test.eq({ title: "Autosaved title", publish: true }, { title: afterFinal.title, publish: afterFinal.publish });
  test.eq(true, await mgr.isNameExplicit());

  test.eqPartial([
    { type: "import", version: "1.0" },
    { type: "saved", version: "1.1" },
    { type: "final", version: "2.0" }
  ], await file.listHistory());

  //A final snapshot holds the state of the final version
  const finalSnapshot = (await file.listHistory()).at(-1)?.snapshot;
  test.assert(finalSnapshot);
  test.eq({ onDraftString: "Autosaved" }, await whfsType(workflowType).get(finalSnapshot));

  await commitWork();
}

async function testScheduling() {
  await beginWork();
  const tmpfolder = await test.getTestSiteJSTemp();
  const file = await tmpfolder.createFile("scheduled.html", { type: "platform:filetypes.richdocument" });
  const mgr = await openWorkflowManager(file.id, { assumeWriteAccess: true });

  await test.throws(/requires finalizing/, () => mgr.save({ publish: true }));
  await test.throws(/both publish and publishAt/, () => mgr.save({ finalize: true, publish: true, publishAt: new Date }));

  const publishAt = Temporal.Now.instant().add({ hours: 24 });
  await mgr.save({ finalize: true, publishAt });
  test.eqPartial({ publish: false, editable: false, publishAt: new Date(publishAt.epochMilliseconds) }, await mgr.getCurrentStatus());

  //Cancel the scheduled publication
  await mgr.save({ finalize: true, publish: false });
  test.eqPartial({ publish: false, editable: true, publishAt: null }, await mgr.getCurrentStatus());
  await rollbackWork();
}

test.runTests([
  test.reset,
  testDraftsAndAutosaves,
  testScheduling
]);
