import { fetchPreviewAsDoc } from "@mod-webhare_testsuite/js/whfs";
import * as test from "@mod-webhare_testsuite/js/wts-backend.ts";
import { throwError } from "@webhare/std";
import { beginWork, commitWork } from "@webhare/whdb";
import { listInstances, lookupURL, openFile, whfsType, type HistoryEntry, type WHFSFolder, type WHFSTypeName } from "@webhare/whfs";
import { openWorkflowManager } from "@webhare/whfs/src/workflow";
import { generateForm } from "../data/whfs-testhelpers";

async function testVersionedForm() {
  const tmp = await test.getTestSiteJSTemp();

  await beginWork();
  //TODO we need a way to createFile with history (or it should do it implicit, TS is new anyway)
  const form = await tmp.createFile("form", { type: "platform:filetypes.form", publish: true });
  await whfsType("platform:filetypes.form").set(form.id, { data: await generateForm({ text: "This is test #1" }) });

  const workflowMgr = await openWorkflowManager(form.id, {
    useWorkflow: true,
    workflowTypes: ["platform:filetypes.form"],
    assumeWriteAccess: true
  });

  await workflowMgr.set("platform:filetypes.form", { data: await generateForm({ text: "This is test #2" }) });
  await workflowMgr.save({ finalize: true });

  await commitWork();

  //Preview the historic variant
  const history = await form.listHistory();
  test.eqPartial([{ type: "import", version: "1.0" }, { type: "final", version: "2.0" }], history);
  test.eq([
    {
      fsObject: form.id,
      namespace: "http://www.webhare.net/xmlns/publisher/formwebtool",
      scopedType: "platform:filetypes.form",
      clone: "onDraft",
      orphan: false,
      workflow: false
    }
  ], await listInstances([form.id]));


  const historicPreview = await fetchPreviewAsDoc(history[0].snapshot ?? throwError("No snapshot for original import?"));
  test.eq(/This is test #1/, historicPreview.contentDiv?.textContent);

  const currentPreview = await fetchPreviewAsDoc(form.id);
  test.eq(/This is test #2/, currentPreview.contentDiv?.textContent);
}

async function testVersionedStaticPage() {
  for (const tmp of [await test.getTestSiteJSTemp(), await test.getTestSiteHSTemp()]) {
    using p1 = test.scopedPrefix(tmp.whfsPath); void (p1);
    for (const type of ["webhare_testsuite:base_test.testsuite_rtd_hs", "webhare_testsuite:base_test.testsuite_rtd_ts"] as WHFSTypeName[]) {
      using p2 = test.scopedPrefix(type); void (p2);

      await using work = await beginWork();

      const file = await tmp.createFile(type.split('.')[1], { type, publish: true });
      await whfsType("platform:filetypes.richdocument").set(file.id, { data: [{ p: "This is version #1" }] });
      await whfsType("webhare_testsuite:base_test.base_test_props").set(file.id, { anyField: "V1" });

      const workflowMgr = await openWorkflowManager(file.id, {
        useWorkflow: true,
        workflowTypes: ["platform:filetypes.richdocument", "webhare_testsuite:base_test.base_test_props"],
        assumeWriteAccess: true
      });

      await workflowMgr.set("platform:filetypes.richdocument", { data: [{ p: "This is version #2" }] });
      await workflowMgr.set("webhare_testsuite:base_test.base_test_props", { anyField: "V2" });
      await workflowMgr.save();

      await work.commit();

      const livePreview = await fetchPreviewAsDoc(file.id);
      test.eq(/This is version #1/, livePreview.contentDiv?.textContent);
      test.eq("V1", livePreview.contentDiv?.attributes["data-betatestprops-anyfield"]);

      // Make sure lookupURL resolves back to the original file.
      const previewLookup = await lookupURL(new URL(livePreview.url));
      test.eq(file.id, previewLookup.file);

      const history = await file.listHistory();
      test.eqPartial([{ type: "import", version: "1.0" }, { type: "saved", version: "1.1" }], history);
      const draftPreview = await fetchPreviewAsDoc(history[1].snapshot ?? throwError("No snapshot for draft save?"));

      test.eq(/This is version #2/, draftPreview.contentDiv?.textContent);
      test.eq("V2", draftPreview.contentDiv?.attributes["data-betatestprops-anyfield"]);
    }
  }
}

// Verify which entries listHistory returns, and that they match the exported HistoryEntry type
async function testListHistory() {
  const tmp = await test.getTestSiteJSTemp();

  await using work = await beginWork();
  const file = await tmp.createFile("listhistory", { type: "webhare_testsuite:base_test.testsuite_rtd_ts", publish: true });
  await whfsType("platform:filetypes.richdocument").set(file.id, { data: [{ p: "This is version #1" }] });
  test.eq([], await file.listHistory(), "No history is recorded until a workflow manager touches the file");

  ////////////////////////////////////////////////////////////////
  // STORY: An unsaved edit is only recorded as an autosave, which listHistory leaves out by default
  const workflowMgr = await openWorkflowManager(file.id, {
    useWorkflow: true,
    workflowTypes: ["platform:filetypes.richdocument"],
    assumeWriteAccess: true
  });
  await workflowMgr.set("platform:filetypes.richdocument", { data: [{ p: "This is version #2" }] });

  test.eqPartial([{ type: "import", version: "1.0", isActive: false }], await file.listHistory());
  test.eqPartial([{ type: "import", version: "1.0" }], await file.listHistory({ includeAutosaves: false }));
  const withAutosaves: HistoryEntry[] = await file.listHistory({ includeAutosaves: true });
  test.eqPartial([{ type: "import", version: "1.0" }, { type: "autosave" }], withAutosaves);
  test.assert(withAutosaves[1].snapshot, "An autosave has a snapshot");

  ////////////////////////////////////////////////////////////////
  // STORY: Finalizing adds the new active version
  await workflowMgr.save({ finalize: true });
  await work.commit();

  const history = await file.listHistory();
  test.eqPartial([{ type: "import", version: "1.0", isActive: false }, { type: "final", version: "2.0", isActive: true }], history);
  test.eq(history, (await file.listHistory({ includeAutosaves: true })).filter(entry => entry.type !== "autosave" && entry.type !== "abandoned-autosave"));
}

// A file type with onRenderPreview renders the preview of its files and their drafts itself, using a page in a site design
async function testPreviewRenderer() {
  const previewType = "webhare_testsuite:base_test.previewrendered";

  async function createPreviewFile(folder: WHFSFolder, previewPage: string, text: string) {
    await using work = await beginWork();
    await (await folder.openFile("previewrendered", { allowMissing: true }))?.delete(); //left behind by an earlier run outside the temp folders
    const file = await folder.createFile("previewrendered", { type: previewType });
    await whfsType(previewType).set(file.id, { text, previewPage: (await openFile(previewPage)).id });
    await work.commit();
    return file;
  }

  ////////////////////////////////////////////////////////////////
  // STORY: An HS dynamic page in a TS design (preview.shtml, the TS renderer, then the HS page)
  const file = await createPreviewFile(await test.getTestSiteJSTemp(), "site::webhare_testsuite.testsitejs/TestPages/dynamicpage", "live text");
  let preview = await fetchPreviewAsDoc(file.id);
  test.eq("live text", preview.headers.get("X-WTS-Preview-Text"));
  test.eq("dynamic page", preview.doc.getElementsByTagName("title")[0]?.textContent);
  test.assert(preview.htmlClasses.includes("html--dynamicpage"));

  ////////////////////////////////////////////////////////////////
  // STORY: A draft previews its own data
  {
    await using work = await beginWork();
    const workflowMgr = await openWorkflowManager(file.id, { useWorkflow: true, workflowTypes: [previewType], assumeWriteAccess: true });
    await workflowMgr.set(previewType, { text: "draft text" });
    await workflowMgr.save();
    await work.commit();
  }

  const history = await file.listHistory();
  test.eqPartial([{ type: "import", version: "1.0" }, { type: "saved", version: "1.1" }], history);
  preview = await fetchPreviewAsDoc(history[1].snapshot ?? throwError("No snapshot for draft save?"));
  test.eq("draft text", preview.headers.get("X-WTS-Preview-Text"));
  test.eq("dynamic page", preview.doc.getElementsByTagName("title")[0]?.textContent);
  preview = await fetchPreviewAsDoc(history[0].snapshot ?? throwError("No snapshot for original import?"));
  test.eq("live text", preview.headers.get("X-WTS-Preview-Text"));

  ////////////////////////////////////////////////////////////////
  // STORY: Password protected preview links. browserPreview isn't used for these, so this only works through onRenderPreview
  //A file that isn't published (and data files never are) previews its most recent version, so the live file shows the draft too
  const draft = await openFile(history[1].snapshot!, { allowHistoric: true });
  const original = await openFile(history[0].snapshot!, { allowHistoric: true });
  for (const [what, toPreview, expectText] of [["live file", file, "draft text"], ["draft", draft, "draft text"], ["original", original, "live text"]] as const) {
    using p = test.scopedPrefix(what); void (p);
    const protectedLink = await toPreview.getPreviewLink({ validUntil: "P1D", password: "secret" });

    //Without (or with the wrong) password we get the password form, and the renderer doesn't run
    for (const tryLink of [protectedLink, protectedLink + "?password=wrong"]) {
      const response = await fetch(tryLink);
      const body = await response.text();
      test.eq(null, response.headers.get("X-WTS-Preview-Text"));
      test.eq(/This preview requires a password/, body);
      test.assert(!body.includes(expectText));
      test.eq(tryLink.includes("wrong"), body.includes("Incorrect password!"));
    }

    //With the password we get the rendered preview, in the page's design
    const response = await fetch(protectedLink + "?password=secret");
    test.eq(200, response.status);
    test.eq(expectText, response.headers.get("X-WTS-Preview-Text"));
    test.eq(/<title>dynamic page<\/title>/, await response.text());
  }

  //An expired link doesn't run the renderer, even with the right password
  const expiredLink = await draft.getPreviewLink({ validUntil: new Date(Date.now() - 60_000), password: "secret" });
  const expiredResponse = await fetch(expiredLink + "?password=secret");
  test.eq(null, expiredResponse.headers.get("X-WTS-Preview-Text"));
  test.assert(!(await expiredResponse.text()).includes("draft text"));

  ////////////////////////////////////////////////////////////////
  // STORY: A file outside any site, previewed with a TS page
  const noSiteFile = await createPreviewFile(await test.getWHFSTestRoot(), "site::webhare_testsuite.testsitejs/TestPages/dynamicpage-js", "no site text");
  preview = await fetchPreviewAsDoc(noSiteFile.id);
  test.eq("no site text", preview.headers.get("X-WTS-Preview-Text"));

  ////////////////////////////////////////////////////////////////
  // STORY: onRenderPreview takes precedence over browserPreview (which would redirect a preview link without a password)
  {
    await using work = await beginWork();
    const folder = await test.getTestSiteJSTemp();
    const uploadFile = await folder.createFile("previewrendered-upload.html", { type: "webhare_testsuite:base_test.previewrendered_upload" });
    await work.commit();

    const response = await fetch(await uploadFile.getPreviewLink(), { redirect: "manual" });
    test.eq(200, response.status);
    test.eq("upload preview", response.headers.get("X-WTS-Preview-Text"));
    test.eq(/upload preview of previewrendered-upload.html/, await response.text());
  }
}

test.runTests([
  test.reset,
  testVersionedForm,
  testVersionedStaticPage,
  testListHistory,
  testPreviewRenderer
]);
