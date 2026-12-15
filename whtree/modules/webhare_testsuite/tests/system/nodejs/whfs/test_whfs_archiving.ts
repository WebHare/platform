import { YAML } from "@webhare/deps";
import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { buildRTD, ResourceDescriptor, toFSPath } from "@webhare/services";
import { beginWork, commitWork, rollbackWork } from "@webhare/whdb";
import { importIntoWHFS, openFolder, pruneWHFSImport, storeWHFSExport, whfsType, type ImportWHFSAction, type ImportWHFSOptions, type ImportWHFSProgress, type PruneWHFSImportOptions, type WHFSFolder } from "@webhare/whfs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync } from 'node:fs';
import { listDirectory } from "@webhare/system-tools";
import { applyExportedObject } from "@webhare/whfs/src/import";
import { getType } from "@webhare/whfs/src/describe";

const importTreeSource = toFSPath("mod::webhare_testsuite/tests/system/nodejs/data/whfs/");

/** Sort actions by path so tests don't depend on processing order */
function sortActions(actions: ImportWHFSAction[]) {
  return actions.toSorted((a, b) => a.subPath.localeCompare(b.subPath));
}

/** Import and then prune what isn't in the source, like a caller that doesn't expect errors would. Returns the actions of both */
async function importAndPrune(source: string, targetFolder: WHFSFolder, options: ImportWHFSOptions & Pick<PruneWHFSImportOptions, "keep">) {
  const result = await importIntoWHFS(source, targetFolder, options);
  const pruned = await pruneWHFSImport(targetFolder, result.pruneScope, { dryRun: options.dryRun, keep: options.keep });
  return { messages: result.messages, actions: [...result.actions, ...pruned.actions] };
}

/** Read all files in an export as a path => content map */
async function readExport(dir: string) {
  const files = (await listDirectory(dir, { recursive: true })).filter(entry => entry.type === "file");
  return Object.fromEntries(files.map(entry => [entry.subPath, readFileSync(entry.fullPath, "utf-8")]));
}

function onImportProgress(progress: ImportWHFSProgress) {
  console.log(`- import: ${progress.subPath}`);
}

async function verifyImportTree(importTree: WHFSFolder, flags?: { isOverwrite?: boolean }) {
  test.eq("The Tree To Import", importTree.title);

  //FIXME verify file types, but TS WebHare should do type detection of files without metadata!
  const snowBeagle = await importTree.openFile("no-meta-dir/no-meta-subdir/snowbeagle.webp");
  test.eq(22060, snowBeagle.data?.resource.size);

  //Verify the root folder instance data appeared
  const beta1data = await whfsType("http://www.webhare.net/xmlns/beta/test").get(importTree.id);
  test.eq(10362, beta1data.arraytest[0].blobcell?.file.size);
  test.eq(test.wellKnownHashes.kikkerJPG, beta1data.arraytest[0].blobcell?.hash);

  //Verify the RTD in the root appeared
  const rootfile = await importTree.openFile("rootfile");
  test.eq("Root file", rootfile.title);
  test.eq(true, rootfile.publish);
  if (!flags?.isOverwrite)
    test.eq(rootfile.created, rootfile.modified, "created === modified as we're building a new tree");

  const rootfileRTD = (await whfsType("platform:filetypes.richdocument").get(rootfile.id)).data;
  test.assert(rootfileRTD);
  test.eq({ tag: "p", items: [{ text: "This is a file in the root" }] }, rootfileRTD.blocks[0]);

  const rootfileRTDWidget1 = rootfileRTD.blocks[1];
  test.assert("widget" in rootfileRTDWidget1);
  test.eq("platform:widgets.video", rootfileRTDWidget1.widget.whfsType);
  test.eq(45081, rootfileRTDWidget1.widget.as("platform:widgets.video").data.thumbnail?.resource.size);
  test.eq(test.wellKnownHashes.snowbeagleJPG, rootfileRTDWidget1.widget.as("platform:widgets.video").data.thumbnail?.hash);
  test.eq("preview-baf7lcyexag.jpg", rootfileRTDWidget1.widget.as("platform:widgets.video").data.thumbnail?.fileName);

  //Verify directory with metadata
  const subdir = await importTree.openFolder("subdir");
  test.eq("My subfolder", subdir.title);
  if (!flags?.isOverwrite)
    test.eq(subdir.created, subdir.modified, "created === modified as we're building a new tree");
  test.eq(subdir.created, rootfile.created, "All items touched by a single import should have matching creationdates (if new)");
  test.eq(subdir.modified, rootfile.modified, "All items touched by a single import should have matching modificationdates");
  test.eq("platform:foldertypes.system", subdir.type);

  const subdirIndex = await subdir.openFile("index");
  test.eq(subdirIndex.id, subdir.indexDoc);
  test.eq(subdirIndex.modified, rootfile.modified, "All items touched by a single import should have matching modificationdates");

  const subdirIndexRTD = (await whfsType("platform:filetypes.richdocument").get(subdirIndex.id)).data;
  test.assert(subdirIndexRTD);
  test.eq({ tag: "p", items: [{ text: "This is a file in the subdir" }] }, subdirIndexRTD.blocks[0]);
  const subdirIndexRTDWidget1 = subdirIndexRTD.blocks[1];
  test.assert("widget" in subdirIndexRTDWidget1);
  test.eq("webhare_testsuite:global.generic_test_type", subdirIndexRTDWidget1.widget.whfsType);
  test.eq(snowBeagle.id, subdirIndexRTDWidget1.widget.as("webhare_testsuite:global.generic_test_type").data.myLink?.internalLink);

  //Verify the goudvis
  //FIXME export/import goudvis with changed dominantColor/fileName setting and ensure we see that in the resource descriptor (as scanData currently seems to be ignored in the export)
  const goudvis = await subdir.openFile("goudvis.png");
  test.eq("Een goudvis", goudvis.title);
  test.eq(true, goudvis.publish);
  test.eq(75125, goudvis.data?.resource.size);
  test.eq(1, goudvis.order);
  test.eq(subdirIndex.modified, rootfile.modified, "All items touched by a single import should have matching modificationdates");

  //Verify the goudvis link
  const goudvisCLink = await subdir.openFile("goudvis-contentlink");
  test.eq(goudvis.id, goudvisCLink.target?.internalLink);
  test.eq(2, goudvisCLink.order);
}

async function testWHFSImportArchive() {
  await beginWork();
  const target = await test.getTestSiteJSTemp();
  await commitWork();

  {
    await beginWork();
    const importTree = await target.createFolder("dest1");
    console.log(`Importing tree into ${importTree.whfsPath}... https://my.webhare.dev/?app=publisher(${encodeURIComponent(importTree.whfsPath)}`);
    const importResult = await importIntoWHFS(toFSPath("mod::webhare_testsuite/tests/system/nodejs/data/whfs/"), importTree, { onProgress: onImportProgress, allowResourceImports: true });
    test.eq([], importResult.messages);
    await commitWork();

    await verifyImportTree(await importTree.openFolder("import-tree"));

    { //Reimport, should report existence errors
      await beginWork();
      console.log(`Re-importing tree into ${importTree.whfsPath}...`);
      const reimportResult = await importIntoWHFS(toFSPath("mod::webhare_testsuite/tests/system/nodejs/data/whfs/"), importTree, { onProgress: onImportProgress, allowResourceImports: true });
      test.assert(reimportResult.messages.find(msg => msg.type === "error" && /already exists/.test(msg.message)));
      await rollbackWork();
    }
  }

  { //Reimport and overwrite
    await beginWork();
    const importTree = await target.openFolder("dest1");
    console.log(`Overwriting tree into ${importTree.whfsPath}...`);
    const reimportResult = await importIntoWHFS(toFSPath("mod::webhare_testsuite/tests/system/nodejs/data/whfs/"), importTree, { onProgress: onImportProgress, ifExists: "overwrite", allowResourceImports: true });
    test.eq([], reimportResult.messages);
    await commitWork();

    await verifyImportTree(await importTree.openFolder("import-tree"), { isOverwrite: true });
  }
}

async function testWHFSExportArchive() {
  const workdir = await mkdtemp(join(tmpdir(), "whfs-export-archive."));
  console.log(`Export work dir: ${workdir}`);

  const target = await test.getTestSiteJSTemp();
  const source = await target.openFolder("dest1/import-tree");
  await storeWHFSExport(join(workdir, "dest1"), [source]);

  const rootFileMeta = YAML.parse(readFileSync(join(workdir, "dest1", "import-tree/rootfile.whfs.yml"), "utf-8"));
  test.eq({ asset: "rootfile^1.jpg" }, rootFileMeta.instances[1].data.data[1].widget.data.thumbnail.file);

  //verify the root metadata was created
  const rootMetadata = YAML.parse(readFileSync(join(workdir, "dest1", "import-tree/^folder.whfs.yml"), "utf-8"));
  test.eq("The Tree To Import", rootMetadata.instances[0].data.title);

  //verify proper relative link
  const goldFishContentLinkMetadata = YAML.parse(readFileSync(join(workdir, "dest1", "import-tree", "subdir/goudvis-contentlink.whfs.yml"), "utf-8"));
  test.eq({ internalLink: "goudvis.png" }, goldFishContentLinkMetadata.instances[0].data.target);

  //Reimport it
  {
    await beginWork();
    const importTree = await target.createFolder("re-import-1");
    console.log(`Importing exported tree into ${importTree.whfsPath}... https://my.webhare.dev/?app=publisher(${encodeURIComponent(importTree.whfsPath)}`);
    const importResult = await importIntoWHFS(join(workdir, "dest1"), importTree, { onProgress: onImportProgress, allowResourceImports: true });
    test.eq([], importResult.messages);
    await commitWork();

    await verifyImportTree(await importTree.openFolder("import-tree"));

    //Rename during import
    await beginWork();

    console.log(`Importing exported tree into ${importTree.whfsPath} as import-tree-3... https://my.webhare.dev/?app=publisher(${encodeURIComponent(importTree.whfsPath)}`);
    const importResult2 = await importIntoWHFS(join(workdir, "dest1"), importTree, {
      onProgress: onImportProgress,
      allowResourceImports: true,
      rename: [{ from: "import-tree/", to: "import-tree-3/" }]
    });
    test.eq([], importResult2.messages);
    await commitWork();

    await verifyImportTree(await importTree.openFolder("import-tree-3"));
  }
}

async function testWHFSExportWithResourceLinks() {
  const workdir = await mkdtemp(join(tmpdir(), "whfs-export-archive."));
  console.log(`Export work dir: ${workdir}`);

  const target = await test.getTestSiteJSTemp();
  const source = await target.openFolder("dest1/import-tree");
  await storeWHFSExport(join(workdir, "dest2"), [source], { linkResourcesFrom: ["mod::system/web/tests/"] });

  const rootFileMeta = YAML.parse(readFileSync(join(workdir, "dest2", "import-tree/rootfile.whfs.yml"), "utf-8"));
  test.eq({ resource: "mod::system/web/tests/snowbeagle.jpg" }, rootFileMeta.instances[1].data.data[1].widget.data.thumbnail.file);
}

async function testRTDImageRoundTrip() {
  const workdir = await mkdtemp(join(tmpdir(), "whfs-export-archive."));
  const target = await test.getTestSiteJSTemp();

  await beginWork();
  const sourceFolder = await target.createFolder("rtd-images");
  const sourceFile = await sourceFolder.createFile("images", { type: "platform:filetypes.richdocument", title: "Images" });
  await whfsType("platform:filetypes.richdocument").set(sourceFile.id, {
    data: await buildRTD([
      {
        p: [
          { image: await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { fileName: "kikker.png" }) },
          { image: await ResourceDescriptor.fromResource("mod::system/web/tests/snowbeagle.jpg", { fileName: undefined }) }
        ]
      }
    ])
  });
  await commitWork();

  // export -> import -> export should give the same images, with their file names but without their content ids
  const getExportedRTD = (dir: string) => YAML.parse(readFileSync(join(workdir, dir, "rtd-images/images.whfs.yml"), "utf-8")).instances.find((instance: { whfsType: string }) => instance.whfsType === "platform:filetypes.richdocument");

  await storeWHFSExport(join(workdir, "export1"), [sourceFolder]);
  const export1 = getExportedRTD("export1");
  test.eq(["kikker.png", undefined], export1.data.data[0].items.map((item: { image: { fileName?: string } }) => item.image.fileName));

  await beginWork();
  const importFolder = await target.createFolder("rtd-images-reimport");
  const importResult = await importIntoWHFS(join(workdir, "export1"), importFolder, { onProgress: onImportProgress });
  test.eq([], importResult.messages);
  await commitWork();

  await storeWHFSExport(join(workdir, "export2"), [await importFolder.openFolder("rtd-images")]);
  test.eq(export1, getExportedRTD("export2"));

  //the metadata files themselves still differ, as they contain the export time and the source path
  for (const item of export1.data.data[0].items as Array<{ image: { file: { asset: string } } }>)
    test.assert(readFileSync(join(workdir, "export1", "rtd-images", item.image.file.asset)).equals(readFileSync(join(workdir, "export2", "rtd-images", item.image.file.asset))), `Exported image '${item.image.file.asset}' should be identical`);
}

// Verifies that folder names keep their case in an export/import round trip
async function testWHFSImportFolderCase() {
  const workdir = await mkdtemp(join(tmpdir(), "whfs-import-case."));
  const target = await test.getTestSiteJSTemp();

  await beginWork();
  const caseSource = await target.createFolder("Case-Source");
  await (await caseSource.createFolder("Mixed-Case")).createFile("index", { type: "platform:filetypes.richdocument" });
  await commitWork();

  await storeWHFSExport(join(workdir, "case"), [caseSource]);
  test.assert(existsSync(join(workdir, "case", "Case-Source/Mixed-Case/^folder.whfs.yml")));

  await beginWork();
  const caseTarget = await target.createFolder("case-target");
  const caseResult = await importIntoWHFS(join(workdir, "case"), caseTarget);
  test.eq([], caseResult.messages);
  test.eq(["Case-Source", "Case-Source/Mixed-Case", "Case-Source/Mixed-Case/index"], caseResult.actions.map(action => action.subPath));
  await commitWork();
  test.eq(["Case-Source/Mixed-Case", "Case-Source/Mixed-Case/index", "Case-Source"].sort(), (await caseTarget.listRecursive()).map(entry => entry.path).sort());
}

async function testWHFSImportDataInMetadata() {
  const workdir = await mkdtemp(join(tmpdir(), "whfs-import-data."));
  const metadata = (title: string, file: Record<string, unknown>) => YAML.stringify({
    type: "platform:filetypes.plaintext",
    instances: [{ whfsType: "platform:virtual.objectdata", data: { title, data: { file } } }]
  });
  const fromMetadata = { base64: Buffer.from("From metadata\n").toString("base64") };
  await writeFile(join(workdir, "inline.txt.whfs.yml"), metadata("Inline", fromMetadata));
  await writeFile(join(workdir, "both.txt.whfs.yml"), metadata("Both", fromMetadata));
  await writeFile(join(workdir, "both.txt"), "From data file\n");
  //The data in the metadata isn't even resolved if there's a data file, so it can't fail the import
  await writeFile(join(workdir, "unresolvable.txt.whfs.yml"), metadata("Unresolvable", { fetch: "https://www.example.net/unresolvable.txt" }));
  await writeFile(join(workdir, "unresolvable.txt"), "From data file\n");

  await beginWork();
  const importTarget = await (await test.getTestSiteJSTemp()).createFolder("data-in-metadata");
  const result = await importIntoWHFS(workdir, importTarget);
  test.eq([], result.messages);
  await commitWork();

  const inline = await importTarget.openFile("inline.txt");
  test.eq("Inline", inline.title);
  test.eq("From metadata\n", await inline.data?.resource.text());
  test.eq("text/plain", inline.data?.mediaType);

  //A separate data file takes precedence
  test.eq("From data file\n", await (await importTarget.openFile("both.txt")).data?.resource.text());
  test.eq("From data file\n", await (await importTarget.openFile("unresolvable.txt")).data?.resource.text());
}

// Verifies dry runs, the reported actions, the 'modified' option, pruning, importing onto a folder, the 'subPath' option and instance filters of importIntoWHFS
async function testWHFSImportActionsAndPrune() {
  const target = await test.getTestSiteJSTemp();
  const expectCreated: ImportWHFSAction[] = [
    "import-tree",
    "import-tree/no-meta-dir",
    "import-tree/no-meta-dir/no-meta-subdir",
    "import-tree/no-meta-dir/no-meta-subdir/README.md",
    "import-tree/no-meta-dir/no-meta-subdir/snowbeagle.webp",
    "import-tree/rootfile",
    "import-tree/subdir",
    "import-tree/subdir/goudvis-contentlink",
    "import-tree/subdir/goudvis.png",
    "import-tree/subdir/index",
  ].map(subPath => ({ subPath, action: "create" }));

  ////////////////////////////////////////////////////////////////
  // STORY: A dry run into an empty folder reports everything as created, but creates nothing
  await beginWork();
  const importTree = await target.createFolder("dest-actions");
  await commitWork();

  const dryRun = await importIntoWHFS(importTreeSource, importTree, { dryRun: true, allowResourceImports: true });
  test.eq([], dryRun.messages);
  test.eq(expectCreated, sortActions(dryRun.actions));
  test.eq([], await importTree.list());

  ////////////////////////////////////////////////////////////////
  // STORY: The real import reports the same actions, and gives every object the requested modification date
  const modified = Temporal.Instant.from("2026-01-02T03:04:05Z");
  await beginWork();
  const importResult = await importIntoWHFS(importTreeSource, importTree, { modified, allowResourceImports: true });
  test.eq([], importResult.messages);
  test.eq(expectCreated, sortActions(importResult.actions));
  await commitWork();

  for (const entry of await importTree.listRecursive(["modified", "created"])) {
    test.eq(modified, entry.modified, `modified of '${entry.path}'`);
    test.eq(modified, entry.created, `created of '${entry.path}'`);
  }

  ////////////////////////////////////////////////////////////////
  // STORY: Overwriting reports updates, and leaves objects that aren't in the source alone: that takes a prune
  await beginWork();
  const tree = await importTree.openFolder("import-tree");
  await tree.createFile("extra-file", { type: "platform:filetypes.richdocument" });
  const keepFolder = await tree.createFolder("keep-folder");
  await keepFolder.createFile("inside-keep-folder", { type: "platform:filetypes.richdocument" });
  await (await tree.createFolder("extra-folder")).createFile("inside-extra-folder", { type: "platform:filetypes.richdocument" });
  await commitWork();

  const overwriteDryRun = await importIntoWHFS(importTreeSource, importTree, { dryRun: true, ifExists: "overwrite", allowResourceImports: true });
  //Folders without metadata (no-meta-dir) aren't touched once they exist, so they don't appear as updated
  test.eq(expectCreated.filter(action => !action.subPath.endsWith("-dir") && !action.subPath.endsWith("-subdir")).map(action => ({ ...action, action: "update" as const })), sortActions(overwriteDryRun.actions));

  ////////////////////////////////////////////////////////////////
  // STORY: A dry run of a prune reports what would be removed. 'keep' protects a folder and its contents
  const keep = (subPath: string) => subPath === "import-tree/keep-folder";
  const pruneDryRun = await importAndPrune(importTreeSource, importTree, { dryRun: true, ifExists: "overwrite", keep, allowResourceImports: true });
  test.eq([
    { subPath: "import-tree/extra-file", action: "delete" },
    { subPath: "import-tree/extra-folder", action: "delete" }, //not its contents: they go with the folder
  ], sortActions(pruneDryRun.actions.filter(action => action.action === "delete")));
  test.assert(await tree.openFile("extra-file", { allowMissing: true }), "A dry run must not remove anything");

  ////////////////////////////////////////////////////////////////
  // STORY: Pruning recycles what isn't in the source, except what 'keep' protects
  await beginWork();
  const pruneResult = await importAndPrune(importTreeSource, importTree, { ifExists: "overwrite", keep, allowResourceImports: true });
  test.eq([], pruneResult.messages);
  test.eq(pruneDryRun.actions, pruneResult.actions);
  await commitWork();

  test.eq(null, await tree.openFile("extra-file", { allowMissing: true }));
  test.eq(null, await tree.openFolder("extra-folder", { allowMissing: true }));
  test.assert(await tree.openFile("keep-folder/inside-keep-folder", { allowMissing: true }));
  await verifyImportTree(tree, { isOverwrite: true });

  ////////////////////////////////////////////////////////////////
  // STORY: Without 'keep' the prune also removes the folder it protected before
  await beginWork();
  const pruneAllResult = await importAndPrune(importTreeSource, importTree, { ifExists: "overwrite", allowResourceImports: true });
  test.eq([{ subPath: "import-tree/keep-folder", action: "delete" }], pruneAllResult.actions.filter(action => action.action === "delete"));
  await commitWork();
  test.eq(null, await tree.openFolder("keep-folder", { allowMissing: true }));

  ////////////////////////////////////////////////////////////////
  // STORY: 'keep' also protects objects inside a folder that isn't in the source. The folder stays, the rest of its contents goes
  await beginWork();
  const nestedFolder = await tree.createFolder("nested-folder");
  await nestedFolder.createFile("kept-file", { type: "platform:filetypes.richdocument" });
  await nestedFolder.createFile("other-file", { type: "platform:filetypes.richdocument" });
  const nestedSub = await nestedFolder.createFolder("nested-sub");
  await nestedSub.createFile("deep-kept", { type: "platform:filetypes.richdocument" });
  await nestedSub.createFile("deep-other", { type: "platform:filetypes.richdocument" });
  await (await nestedFolder.createFolder("unkept-sub")).createFile("inside-unkept-sub", { type: "platform:filetypes.richdocument" });

  const keepNested = (subPath: string) => ["import-tree/nested-folder/kept-file", "import-tree/nested-folder/nested-sub/deep-kept"].includes(subPath);
  const pruneNestedResult = await importAndPrune(importTreeSource, importTree, { ifExists: "overwrite", keep: keepNested, allowResourceImports: true });
  test.eq([
    { subPath: "import-tree/nested-folder/nested-sub/deep-other", action: "delete" },
    { subPath: "import-tree/nested-folder/other-file", action: "delete" },
    { subPath: "import-tree/nested-folder/unkept-sub", action: "delete" },
  ], sortActions(pruneNestedResult.actions.filter(action => action.action === "delete")));
  await commitWork();
  test.eq(["kept-file", "nested-sub", "nested-sub/deep-kept"], (await nestedFolder.listRecursive()).map(entry => entry.path).sort());

  ////////////////////////////////////////////////////////////////
  // STORY: A failed import doesn't prune, but still says what to prune: it's up to the caller whether to do that
  await beginWork();
  const failedResult = await importIntoWHFS(importTreeSource, importTree, { allowResourceImports: true }); //fails: we don't allow overwriting
  test.assert(failedResult.messages.some(message => message.type === "error"));
  test.eq([], failedResult.actions);
  test.assert(await nestedFolder.openFile("kept-file", { allowMissing: true }));

  //The scope doesn't depend on whether the import succeeded: objects that failed to import are in the source and stay
  const succeededDryRun = await importIntoWHFS(importTreeSource, importTree, { dryRun: true, ifExists: "overwrite", allowResourceImports: true });
  test.eq([], succeededDryRun.messages);
  test.eq(succeededDryRun.pruneScope, failedResult.pruneScope);
  test.eq([{ subPath: "import-tree/nested-folder", action: "delete" }], (await pruneWHFSImport(importTree, failedResult.pruneScope, { dryRun: true })).actions);
  await rollbackWork();

  ////////////////////////////////////////////////////////////////
  // STORY: Pruning leaves whatever is next to the imported folder alone: the target is its parent, which the source doesn't describe
  await beginWork();
  await importTree.createFile("sibling-file", { type: "platform:filetypes.richdocument" });
  await (await importTree.createFolder("sibling-folder")).createFile("inside-sibling-folder", { type: "platform:filetypes.richdocument" });
  const pruneSiblingResult = await importAndPrune(importTreeSource, importTree, { ifExists: "overwrite", allowResourceImports: true });
  test.eq([], pruneSiblingResult.messages);
  test.eq([{ subPath: "import-tree/nested-folder", action: "delete" }], pruneSiblingResult.actions.filter(action => action.action === "delete"));
  await commitWork();
  test.eq(["import-tree", "sibling-file", "sibling-folder"], (await importTree.list()).map(entry => entry.name).sort());

  ////////////////////////////////////////////////////////////////
  // STORY: A source that is an exported folder itself is imported onto the target folder, which keeps its name
  const folderSource = join(importTreeSource, "import-tree");
  const expectOnto: ImportWHFSAction[] = [
    { subPath: "", action: "update" }, //the target folder itself
    ...expectCreated.filter(action => action.subPath !== "import-tree").map(action => ({ ...action, subPath: action.subPath.slice("import-tree/".length) }))
  ];

  await beginWork();
  await target.createFolder("dest-onto");
  await commitWork();

  const ontoDryRun = await importIntoWHFS(folderSource, await target.openFolder("dest-onto"), { dryRun: true, allowResourceImports: true });
  test.eq([], ontoDryRun.messages);
  test.eq(expectOnto, sortActions(ontoDryRun.actions));
  test.eq("", (await target.openFolder("dest-onto")).title);

  await beginWork();
  const ontoResult = await importIntoWHFS(folderSource, await target.openFolder("dest-onto"), { allowResourceImports: true });
  test.eq([], ontoResult.messages);
  test.eq(expectOnto, sortActions(ontoResult.actions));
  await commitWork();

  const ontoFolder = await target.openFolder("dest-onto");
  test.eq(["no-meta-dir", "rootfile", "subdir"], (await ontoFolder.list()).map(entry => entry.name).sort());
  await verifyImportTree(ontoFolder);

  await test.throws(/can't be imported onto the WHFS root folder/, importIntoWHFS(folderSource, await openFolder(null, { allowRoot: true }), { dryRun: true }));

  ////////////////////////////////////////////////////////////////
  // STORY: 'subPath' imports and prunes only that part of the source, and still resolves links to the rest of the target
  await beginWork();
  await ontoFolder.createFile("extra-file", { type: "platform:filetypes.richdocument" });
  await (await ontoFolder.openFolder("subdir")).createFile("extra-in-subdir", { type: "platform:filetypes.richdocument" });
  const subPathResult = await importAndPrune(folderSource, ontoFolder, { subPath: "subdir", ifExists: "overwrite", allowResourceImports: true });
  test.eq([], subPathResult.messages); //subdir/index links to no-meta-dir, which isn't in this import
  test.eq([
    { subPath: "subdir", action: "update" },
    { subPath: "subdir/extra-in-subdir", action: "delete" },
    { subPath: "subdir/goudvis-contentlink", action: "update" },
    { subPath: "subdir/goudvis.png", action: "update" },
    { subPath: "subdir/index", action: "update" },
  ], sortActions(subPathResult.actions));
  await commitWork();
  test.assert(await ontoFolder.openFile("extra-file", { allowMissing: true }));

  //It works for a single file, and for a source that contains the exported folder
  const subPathFileResult = await importAndPrune(importTreeSource, importTree, { subPath: "/import-tree/subdir/goudvis.png", dryRun: true, ifExists: "overwrite" });
  test.eq([{ subPath: "import-tree/subdir/goudvis.png", action: "update" }], subPathFileResult.actions);

  //Folders above the subPath that don't exist yet are created as plain folders. Importing them later completes them
  await beginWork();
  const subPathNew = await target.createFolder("dest-subpath");
  const subPathNewResult = await importIntoWHFS(folderSource, subPathNew, { subPath: "subdir/goudvis.png", allowResourceImports: true });
  test.eq([], subPathNewResult.messages);
  test.eq([{ subPath: "subdir", action: "create" }, { subPath: "subdir/goudvis.png", action: "create" }], sortActions(subPathNewResult.actions));
  test.eq("platform:foldertypes.default", (await subPathNew.openFolder("subdir")).type);
  test.eq("", (await subPathNew.openFolder("subdir")).title);
  test.eq("", (await target.openFolder("dest-subpath")).title, "The target folder is outside the subPath too");

  const subPathCompleteResult = await importIntoWHFS(folderSource, subPathNew, { ifExists: "overwrite", allowResourceImports: true });
  test.eq([], subPathCompleteResult.messages);
  test.eq("platform:foldertypes.system", (await subPathNew.openFolder("subdir")).type);
  test.eq("My subfolder", (await subPathNew.openFolder("subdir")).title);
  await commitWork();

  await test.throws(/was not found in/, importIntoWHFS(folderSource, ontoFolder, { subPath: "nosuchdir", dryRun: true }));
  await test.throws(/Invalid subPath/, importIntoWHFS(folderSource, ontoFolder, { subPath: "../subdir", dryRun: true }));

  ////////////////////////////////////////////////////////////////
  // STORY: Pruning with an exported folder as source covers the whole target folder
  await beginWork();
  const pruneOntoResult = await importAndPrune(folderSource, ontoFolder, { ifExists: "overwrite", allowResourceImports: true });
  test.eq([], pruneOntoResult.messages);
  test.eq([{ subPath: "extra-file", action: "delete" }], pruneOntoResult.actions.filter(action => action.action === "delete"));
  await commitWork();
  await verifyImportTree(await target.openFolder("dest-onto"), { isOverwrite: true });

  ////////////////////////////////////////////////////////////////
  // STORY: Pruning the WHFS root is refused
  await test.throws(/Pruning the WHFS root folder is not supported/, pruneWHFSImport(await openFolder(null, { allowRoot: true }), succeededDryRun.pruneScope, { dryRun: true }));

  ////////////////////////////////////////////////////////////////
  // STORY: filterInstance can drop instances on import
  await beginWork();
  const filteredTree = await target.createFolder("dest-filtered");
  const seen: string[] = [];
  const filteredResult = await importIntoWHFS(importTreeSource, filteredTree, {
    allowResourceImports: true,
    filterInstance: ({ subPath, whfsType: type, data }) => {
      seen.push(`${subPath}:${type}`);
      return subPath === "import-tree" && type === "http://www.webhare.net/xmlns/beta/test" ? null : data;
    }
  });
  test.eq([], filteredResult.messages);
  await commitWork();

  test.assert(seen.includes("import-tree:http://www.webhare.net/xmlns/beta/test"));
  test.assert(!seen.some(entry => entry.endsWith(":platform:virtual.objectdata")), "objectdata isn't an instance and shouldn't be filtered");
  const filteredRoot = await filteredTree.openFolder("import-tree");
  test.eq([], (await whfsType("http://www.webhare.net/xmlns/beta/test").get(filteredRoot.id)).arraytest);
  test.eq("The Tree To Import", filteredRoot.title);
}

// Verifies that exports are deterministic by default, includeInfo, exporting a subpath and filtering instances on export
async function testWHFSExportOptions() {
  const workdir = await mkdtemp(join(tmpdir(), "whfs-export-options."));
  console.log(`Export work dir: ${workdir}`);

  const target = await test.getTestSiteJSTemp();
  const source = await target.openFolder("dest1/import-tree");

  ////////////////////////////////////////////////////////////////
  // STORY: An export has no header or dates by default, and is identical when repeated
  await storeWHFSExport(join(workdir, "det1"), [source]);
  await storeWHFSExport(join(workdir, "det2"), [source]);
  const det1 = await readExport(join(workdir, "det1"));
  test.eq(det1, await readExport(join(workdir, "det2")));

  const rootMetaText = det1["import-tree/^folder.whfs.yml"];
  test.assert(!rootMetaText.startsWith("#"), "No header comment by default");
  const rootMeta = YAML.parse(rootMetaText);
  test.eq(undefined, rootMeta.created);
  test.eq(undefined, rootMeta.modified);

  ////////////////////////////////////////////////////////////////
  // STORY: includeInfo adds the header and the dates
  await storeWHFSExport(join(workdir, "info"), [source], { includeInfo: true });
  const infoRootMetaText = readFileSync(join(workdir, "info", "import-tree/^folder.whfs.yml"), "utf-8");
  test.eq(/^# Export of folder/, infoRootMetaText);
  test.assert(YAML.parse(infoRootMetaText).modified);

  ////////////////////////////////////////////////////////////////
  // STORY: Exporting a subpath only writes that part, at the same location and with the same content as a full export
  await storeWHFSExport(join(workdir, "sub"), [source], { subPath: "subdir" });
  const subExport = await readExport(join(workdir, "sub"));
  test.eq(Object.keys(det1).filter(path => path.startsWith("import-tree/subdir/")).sort(), Object.keys(subExport).sort());
  for (const [path, content] of Object.entries(subExport))
    test.eq(det1[path], content, `Content of '${path}' should match the full export`);

  //A single file works too
  await storeWHFSExport(join(workdir, "subfile"), [source], { subPath: "subdir/goudvis-contentlink" });
  test.eq({ "import-tree/subdir/goudvis-contentlink.whfs.yml": det1["import-tree/subdir/goudvis-contentlink.whfs.yml"] }, await readExport(join(workdir, "subfile")));

  //Importing it with 'prune' only prunes inside that subpath: the export doesn't describe the folders above it
  await beginWork();
  await source.createFile("extra-file", { type: "platform:filetypes.richdocument" });
  await (await source.openFolder("subdir")).createFile("extra-in-subdir", { type: "platform:filetypes.richdocument" });
  const subImport = await importAndPrune(join(workdir, "sub"), await target.openFolder("dest1"), { dryRun: true, ifExists: "overwrite" });
  test.eq([], subImport.messages);
  test.eq([{ subPath: "import-tree/subdir/extra-in-subdir", action: "delete" }], subImport.actions.filter(action => action.action === "delete"));
  await rollbackWork();

  await test.throws(/single folder/, storeWHFSExport(join(workdir, "subfail"), [source, source], { subPath: "subdir" }));
  await test.throws(/must refer to an object inside/, storeWHFSExport(join(workdir, "subfail"), [source], { subPath: "../" }), "A subPath can't leave the source folder");
  await test.throws(/must refer to an object inside/, storeWHFSExport(join(workdir, "subfail"), [source], { subPath: "." }), "A subPath can't be the source folder itself");
  test.assert(!existsSync(join(workdir, "subfail")));

  ////////////////////////////////////////////////////////////////
  // STORY: filterInstance can change or drop instances on export
  await storeWHFSExport(join(workdir, "filtered"), [source], {
    filterInstance: ({ subPath, whfsType: type, data }) => subPath === "import-tree" && type === "http://www.webhare.net/xmlns/beta/test" ? null : data
  });
  const filteredRootMeta = YAML.parse(readFileSync(join(workdir, "filtered", "import-tree/^folder.whfs.yml"), "utf-8"));
  const filteredTypes = filteredRootMeta.instances.map((instance: { whfsType: string }) => instance.whfsType);
  test.assert(filteredTypes.includes("platform:virtual.objectdata"));
  test.assert(!filteredTypes.includes("http://www.webhare.net/xmlns/beta/test"));
  test.assert(existsSync(join(workdir, "filtered", "import-tree/subdir/index.whfs.yml")));

  ////////////////////////////////////////////////////////////////
  // STORY: A folder that gets a new index document through the import still gets the import's modification date
  await beginWork();
  const indexSource = await target.createFolder("index-source");
  await (await indexSource.createFolder("with-index")).createFile("index.html", { type: "platform:filetypes.richdocument" });
  await commitWork();

  await storeWHFSExport(join(workdir, "index"), [indexSource]);

  const modified = Temporal.Instant.from("2026-01-02T03:04:05Z");
  await beginWork();
  const indexTarget = await target.createFolder("index-target");
  const indexResult = await importIntoWHFS(join(workdir, "index"), indexTarget, { modified });
  test.eq([], indexResult.messages);
  await commitWork();

  const importedFolder = await indexTarget.openFolder("index-source/with-index");
  test.eq((await importedFolder.openFile("index.html")).id, importedFolder.indexDoc);
  for (const entry of await indexTarget.listRecursive(["modified"]))
    test.eq(modified, entry.modified, `modified of '${entry.path}'`);
}

async function testApplyExportedObject() {
  //applyExportedObject updates an object from its exported instances, eg. as returned by the WHFS API
  await beginWork();
  const tmpFolder = await test.getTestSiteJSTemp();
  const file = await tmpFolder.createFile("apply-exported-object.txt", { title: "Before" });
  await whfsType("webhare_testsuite:global.generic_test_type").set(file.id, { str: "not in the source" });
  await whfsType("webhare_testsuite:global.type_clone_oncopy").set(file.id, { onCopyString: "old" });
  await whfsType("webhare_testsuite:global.type_clone_never").set(file.id, { neverString: "local only" });
  await commitWork();

  const typeinfo = getType(file.type);
  test.assert(typeinfo);
  const instances = [
    { whfsType: "platform:virtual.objectdata", data: { title: "After" } },
    { whfsType: "webhare_testsuite:global.type_clone_oncopy", data: { onCopyString: "new" } }
  ];
  const apply = async (options: { removeOtherInstances?: boolean }) => {
    const modified = Temporal.Instant.from("2026-01-02T03:04:05.678Z");
    await beginWork();
    await applyExportedObject(tmpFolder, file.name, file, typeinfo, instances, {
      subPath: file.name,
      importOptions: {},
      modified,
      onMessage: msg => { throw new Error(`Unexpected ${msg.type}: ${msg.message}`); },
      ...options
    });
    await commitWork();
    await file.refresh();
    test.eq(modified.epochMilliseconds, file.modified.epochMilliseconds, "the modification date is the one we passed, also when removing instances");
  };

  //By default, instances the source doesn't have stay
  await apply({});
  test.eq("After", file.title);
  test.eq({ onCopyString: "new" }, await whfsType("webhare_testsuite:global.type_clone_oncopy").get(file.id));
  test.assert((await whfsType("webhare_testsuite:global.generic_test_type").listInstances()).has(file.id));

  //removeOtherInstances removes them, except for instances of types that are never cloned
  await apply({ removeOtherInstances: true });
  test.assert(!(await whfsType("webhare_testsuite:global.generic_test_type").listInstances()).has(file.id));
  test.eq({ onCopyString: "new" }, await whfsType("webhare_testsuite:global.type_clone_oncopy").get(file.id));
  test.eq({ neverString: "local only" }, await whfsType("webhare_testsuite:global.type_clone_never").get(file.id));
}

test.runTests([
  test.resetWTS,
  testWHFSImportArchive,
  testWHFSExportArchive,
  testWHFSExportWithResourceLinks,
  testRTDImageRoundTrip,
  testWHFSImportFolderCase,
  testWHFSImportDataInMetadata,
  testWHFSImportActionsAndPrune,
  testWHFSExportOptions,
  testApplyExportedObject,
]);
