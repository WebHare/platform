import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { loadlib, type HSVMObject } from "@webhare/harescript";
import { runInWork } from "@webhare/whdb";
import { wrd } from "@webhare/wrd";
import { createArchive } from "@webhare/zip";
import { createPaddock, deletePaddock, getPaddockRight, listPaddocks, openPaddock, PaddockError, type PaddockActor } from "@mod-platform/js/paddocks/paddocks";
import { checkPaddockVersion, checkTextFile } from "@mod-platform/js/paddocks/checks";
import { normalizeFilePath, getContentType, isUnservedFile } from "@mod-platform/js/paddocks/support";

const paddockName = "wts-versions";
const actors: Record<string, PaddockActor> = {};

async function getActor(login: string): Promise<PaddockActor> {
  const userId = test.getUser(login).wrdId;
  const { wrdGuid } = await wrd("wrd:testschema").getFields("wrdPerson", userId, ["wrdGuid"]);
  return { userId, userGuid: wrdGuid };
}

async function setup() {
  await test.resetWTS({
    users: {
      sysop: { grantRights: ["system:sysop"] },
      publisher: {},
      developer: {},
      user: {},
      nobody: {}
    }
  });

  await runInWork(async () => {
    for (const paddock of await listPaddocks())
      if (paddock.name.startsWith("wts-"))
        await deletePaddock(paddock.name);
  });

  for (const login of ["sysop", "publisher", "developer", "user", "nobody"])
    actors[login] = await getActor(login);
}

function testSupport() {
  test.eq("index.html", normalizeFilePath("/index.html"));
  test.eq("assets/app.js", normalizeFilePath("assets/app.js"));
  test.throws(/Invalid path/, () => normalizeFilePath("../secret"));
  test.throws(/Invalid path/, () => normalizeFilePath("assets//app.js"));
  test.throws(/Invalid path/, () => normalizeFilePath("assets/"));
  test.throws(/Invalid path/, () => normalizeFilePath("a\\b"));

  test.eq("text/html; charset=utf-8", getContentType("index.html"));
  test.eq("font/woff2", getContentType("fonts/Inter.WOFF2"));
  test.eq(null, getContentType("server.php"));
  test.eq(null, getContentType("Makefile"));

  test.assert(isUnservedFile("README.md"));
  test.assert(isUnservedFile("AGENTS.md"));
  test.assert(!isUnservedFile("docs/README.md"), "Only the files in the root are the building tool's");
}

async function testCreatePaddock() {
  await test.throws(/Invalid paddock name/, runInWork(() => createPaddock("Not Valid")));

  const info = await runInWork(() => createPaddock(paddockName, { title: "Versions test" }));
  test.eqPartial({ name: paddockName, title: "Versions test" }, info);
  test.eqPartial([{ name: paddockName, id: info.id }], (await listPaddocks()).filter(_ => _.name === paddockName));
  await test.throws(/already exists/, runInWork(() => createPaddock(paddockName)));

  const paddock = await openPaddock(paddockName);
  test.eq({ maxSize: 50 * 1024 * 1024, maxFiles: 2000 }, await paddock.getLimits());
  test.eq([], await paddock.listVersions());

  //Grant the rights
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema("wrd:testschema");
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  const sysop = await rightsApi.GetUser(test.getUser("sysop").wrdId) as HSVMObject;
  await runInWork(async () => {
    for (const [login, right] of [["publisher", "platform:paddockpublisher"], ["developer", "platform:paddockdeveloper"], ["user", "platform:paddockuser"]]) {
      const grantee = await rightsApi.GetUser(test.getUser(login).wrdId) as HSVMObject;
      await sysop.UpdateGrant("grant", right, info.id, grantee, {});
    }
  });
}

async function testRights() {
  const { id } = await openPaddock(paddockName);
  test.eq("publisher", await getPaddockRight(actors.sysop.userId, id));
  test.eq("publisher", await getPaddockRight(actors.publisher.userId, id));
  test.eq("developer", await getPaddockRight(actors.developer.userId, id));
  test.eq("user", await getPaddockRight(actors.user.userId, id));
  test.eq(null, await getPaddockRight(actors.nobody.userId, id));

  await test.throws(/No such paddock/, openPaddock(paddockName, { actor: actors.nobody }), "Users without a right don't even see the paddock");
  await test.throws(/No such paddock/, openPaddock("wts-nosuchpaddock"));

  const asUser = await openPaddock(paddockName, { actor: actors.user });
  await test.throws(/developer right/, asUser.createDraft());
}

async function testDraftsAndPublishing() {
  const asDeveloper = await openPaddock(paddockName, { actor: actors.developer });
  const asPublisher = await openPaddock(paddockName, { actor: actors.publisher });
  const asUser = await openPaddock(paddockName, { actor: actors.user });

  ////////////////////////////////////////////////////////////////
  // STORY: The first draft starts empty, and files can be written, read and deleted
  test.eq(1, await asDeveloper.createDraft());
  await test.throws(/already has a draft/, asDeveloper.createDraft());
  test.eq([], await asDeveloper.listFiles());

  await asDeveloper.writeFiles([
    { path: "index.html", data: `<!DOCTYPE html><html><head><script type="module" src="./assets/app.js"></script></head><body>v1</body></html>` },
    { path: "assets/app.js", data: `console.log("v1");` },
    { path: "assets/old.css", data: `body { color: red; }` },
    { path: "README.md", data: "# Test app" },
  ]);
  test.eqPartial([{ path: "assets/app.js", size: 18 }, { path: "assets/old.css" }, { path: "index.html" }, { path: "README.md" }], await asDeveloper.listFiles());
  test.eq(`console.log("v1");`, await (await asDeveloper.getFile("assets/app.js"))?.resource.text());
  test.eq(null, await asDeveloper.getFile("assets/nosuchfile.js"));
  test.eq(null, await asDeveloper.getFile("../escape"));

  await test.throws(/not allowed in a paddock/, asDeveloper.writeFiles([{ path: "api/handler.php", data: "<?php" }]));
  await test.throws(/Invalid path/, asDeveloper.writeFiles([{ path: "../index.html", data: "x" }]));

  test.eq(["assets/nosuchfile.css"], await asDeveloper.deleteFiles(["assets/old.css", "assets/nosuchfile.css"]));
  test.eq(["assets/app.js", "index.html", "README.md"], (await asDeveloper.listFiles()).map(_ => _.path));

  ////////////////////////////////////////////////////////////////
  // STORY: Only publishers publish, and users never see the draft
  await test.throws(/publisher right/, asDeveloper.publishDraft());
  test.eq([], await asUser.listVersions());
  await test.throws(/developer right/, asUser.listFiles("draft"));

  test.eq(1, await asPublisher.publishDraft({ note: "First version" }));
  const v1 = (await asPublisher.listVersions())[0];
  test.eqPartial({ number: 1, state: "published", author: actors.developer.userGuid, publishedBy: actors.publisher.userGuid, note: "First version", liveUntil: null, basedOn: null }, v1);
  test.assert(v1.liveFrom);
  test.eq([1], (await asUser.listVersions()).map(_ => _.number));
  test.eq(["assets/app.js", "index.html", "README.md"], (await asUser.listFiles("published")).map(_ => _.path));
  await test.throws(/no draft/, asDeveloper.writeFiles([{ path: "index.html", data: "x" }]));

  ////////////////////////////////////////////////////////////////
  // STORY: A new draft copies the published version, and publishing it archives the previous one
  test.eq(2, await asDeveloper.createDraft());
  test.eq(["assets/app.js", "index.html", "README.md"], (await asDeveloper.listFiles()).map(_ => _.path));
  await asDeveloper.writeFiles([{ path: "assets/app.js", data: `console.log("v2");` }]);
  test.eq(`console.log("v1");`, await (await asDeveloper.getFile("assets/app.js", 1))?.resource.text(), "Changing the draft doesn't change the version it came from");
  test.eq(`console.log("v2");`, await (await asDeveloper.getFile("assets/app.js"))?.resource.text());

  test.eq(2, await asPublisher.publishDraft());
  const [archived1, published2] = await asPublisher.listVersions();
  test.eqPartial({ number: 1, state: "archived" }, archived1);
  test.eqPartial({ number: 2, state: "published", basedOn: 1, liveUntil: null }, published2);
  test.eq(archived1.liveUntil, published2.liveFrom, "The live periods connect");
  test.eq([2], (await asUser.listVersions()).map(_ => _.number), "Users only see the published version");
  await test.throws(/developer right/, asUser.listFiles(1));

  ////////////////////////////////////////////////////////////////
  // STORY: Rolling back is creating the draft from an archived version and publishing it
  test.eq(3, await asDeveloper.createDraft({ fromVersion: 1 }));
  test.eq(`console.log("v1");`, await (await asDeveloper.getFile("assets/app.js"))?.resource.text());
  await asDeveloper.discardDraft();
  test.eq([1, 2], (await asDeveloper.listVersions()).map(_ => _.number));
  await test.throws(/no draft/, asDeveloper.discardDraft());
  await test.throws(/no version 7/, asDeveloper.createDraft({ fromVersion: 7 }));

  test.eq(3, await asDeveloper.createDraft({ fromVersion: 1 }), "The number of a discarded draft is reused");
  test.eq(3, await asPublisher.publishDraft({ note: "Rollback to 1" }));
  test.eq(["archived", "archived", "published"], (await asPublisher.listVersions()).map(_ => _.state));
}

async function testImportZip() {
  const asDeveloper = await openPaddock(paddockName, { actor: actors.developer });
  await asDeveloper.createDraft();

  ////////////////////////////////////////////////////////////////
  // STORY: A ZIP with the build in one folder replaces the draft, without that folder
  const zip = await new Response(createArchive({
    async build(controller) {
      await controller.addFile("dist/index.html", `<!DOCTYPE html><html><body>zipped</body></html>`, new Date);
      await controller.addFile("dist/assets/app.js", `console.log("zipped");`, new Date);
    }
  })).blob();
  test.eq(["index.html", "assets/app.js"], await asDeveloper.importZip(zip, "replace"));
  test.eq(["assets/app.js", "index.html"], (await asDeveloper.listFiles()).map(_ => _.path), "Replace removed README.md");

  ////////////////////////////////////////////////////////////////
  // STORY: Merging adds files and leaves the others alone
  const zip2 = await new Response(createArchive({
    async build(controller) {
      await controller.addFile("AGENTS.md", `# Notes for the AI`, new Date);
    }
  })).blob();
  await asDeveloper.importZip(zip2, "merge");
  test.eq(["AGENTS.md", "assets/app.js", "index.html"], (await asDeveloper.listFiles()).map(_ => _.path));
}

async function testLimitsAndChecks() {
  const asDeveloper = await openPaddock(paddockName, { actor: actors.developer });

  ////////////////////////////////////////////////////////////////
  // STORY: Writes that would exceed the limits are refused
  await (await openPaddock(paddockName)).setLimits({ maxFiles: 4, maxSize: 1000 });
  test.eq({ maxSize: 1000, maxFiles: 4 }, await asDeveloper.getLimits());
  await test.throws(/at most 4/, asDeveloper.writeFiles([{ path: "a.txt", data: "a" }, { path: "b.txt", data: "b" }]));
  await test.throws(/at most 1000/, asDeveloper.writeFiles([{ path: "big.txt", data: "x".repeat(1001) }]));
  test.eq(["AGENTS.md", "assets/app.js", "index.html"], (await asDeveloper.listFiles()).map(_ => _.path), "A refused write changes nothing");
  await (await openPaddock(paddockName)).setLimits({ maxFiles: 0, maxSize: 0 });
  test.eq({ maxSize: 50 * 1024 * 1024, maxFiles: 2000 }, await asDeveloper.getLimits());

  ////////////////////////////////////////////////////////////////
  // STORY: check_draft accepts a proper build and reports what breaks in the sandbox
  test.eqPartial({ ok: true, issues: [], fileCount: 3 }, await checkPaddockVersion(asDeveloper));

  await asDeveloper.writeFiles([{ path: "index.html", data: `<!DOCTYPE html><html><head><base href="/"><script src="https://cdn.example.net/lib.js"></script><link rel="stylesheet" href="/assets/app.css"></head></html>` }]);
  const result = await checkPaddockVersion(asDeveloper);
  test.eq(false, result.ok);
  test.eq([/External resource 'https:\/\/cdn/, /Absolute URL '\/assets\/app.css'/, /<base>/], result.issues.map(_ => _.message));

  await asDeveloper.deleteFiles(["index.html"]);
  test.eqPartial({ ok: false, issues: [{ severity: "error", message: /no 'index.html'/ }] }, await checkPaddockVersion(asDeveloper));

  test.eqPartial([{ severity: "warning", message: /Service workers/ }], checkTextFile("app.js", `navigator.serviceWorker.register("./sw.js")`));
  test.eqPartial([{ severity: "error", message: /External stylesheet/ }], checkTextFile("app.css", `@import url("https://fonts.example.net/inter.css");`));
  test.eqPartial([{ severity: "warning", message: /External resource/ }], checkTextFile("app.css", `@font-face { src: url(//fonts.example.net/inter.woff2) }`));
  test.eq([], checkTextFile("app.css", `body { background: url(./img/bg.png) }`));
}

async function testDeletePaddock() {
  const { id } = await openPaddock(paddockName);
  await runInWork(() => deletePaddock(paddockName));
  await test.throws(/No such paddock/, openPaddock(paddockName));
  test.eq([], (await listPaddocks()).filter(_ => _.id === id));
  const error = await openPaddock(paddockName).catch(e => e as unknown);
  test.assert(error instanceof PaddockError);
  test.eq("not-found", error.code);
}

test.runTests([
  setup,
  testSupport,
  testCreatePaddock,
  testRights,
  testDraftsAndPublishing,
  testImportZip,
  testLimitsAndChecks,
  testDeletePaddock,
]);
