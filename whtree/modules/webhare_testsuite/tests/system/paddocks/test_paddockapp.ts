import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { runInWork } from "@webhare/whdb";
import { WebHareBlob } from "@webhare/services";
import { createArchive } from "@webhare/zip";
import { createTestUser } from "@webhare/auth/src/testusers";
import { deletePaddock, listPaddocks } from "@mod-platform/js/paddocks/paddocks";
import { createDraftForHS, createPaddockForHS, deletePaddockForHS, getFilesForHS, getPaddockForHS, getPaddocksForHS, publishDraftForHS, setPaddockLimitsForHS, uploadFilesForHS } from "@mod-platform/js/paddocks/tollium";

/* Tests the TypeScript side of the Paddocks backend app (tolliumapps/paddocks/) */

let sysopId = 0, otherId = 0;

async function setup() {
  await runInWork(async () => {
    for (const paddock of await listPaddocks())
      if (paddock.name.startsWith("wts-"))
        await deletePaddock(paddock.name);
  });
  sysopId = (await createTestUser({ rights: ["system:sysop"] })).wrdId;
  otherId = (await createTestUser()).wrdId;
}

async function testManaging() {
  ////////////////////////////////////////////////////////////////
  // STORY: Only sysops create, configure and delete paddocks
  test.eq({ error: /Only sysops/, result: null }, await createPaddockForHS({ userId: otherId, name: "wts-app", title: "App" }));
  test.eqPartial({ error: "", result: { name: "wts-app" } }, await createPaddockForHS({ userId: sysopId, name: "wts-app", title: "App" }));
  test.eqPartial({ error: /Invalid paddock name/ }, await createPaddockForHS({ userId: sysopId, name: "Bad Name", title: "" }));
  test.eqPartial({ error: /Only sysops/ }, await setPaddockLimitsForHS({ userId: otherId, name: "wts-app", maxSize: 1, maxFiles: 1 }));
  test.eqPartial({ error: "" }, await setPaddockLimitsForHS({ userId: sysopId, name: "wts-app", maxSize: 2 * 1024 * 1024, maxFiles: 10 }));

  test.eqPartial({ isSysop: true, paddocks: [{ name: "wts-app", paddockRight: "publisher", draft: 0, published: 0 }] }, { ...await getPaddocksForHS({ userId: sysopId }), paddocks: (await getPaddocksForHS({ userId: sysopId })).paddocks.filter(_ => _.name.startsWith("wts-")) });
  test.eq([], (await getPaddocksForHS({ userId: otherId })).paddocks.filter(_ => _.name.startsWith("wts-")), "Users without a right don't see the paddock");
}

async function testDraftAndUpload() {
  test.eqPartial({ error: "", result: 1 }, await createDraftForHS({ userId: sysopId, name: "wts-app", fromVersion: 0 }));

  ////////////////////////////////////////////////////////////////
  // STORY: Uploaded ZIPs are imported, other files are written to the root of the draft
  const zip = await new Response(createArchive({
    async build(controller) {
      await controller.addFile("dist/index.html", `<!DOCTYPE html><html><body>app</body></html>`, new Date);
      await controller.addFile("dist/app.js", `console.log(1);`, new Date);
    }
  })).arrayBuffer();
  test.eqPartial({ error: "", result: 3 }, await uploadFilesForHS({
    userId: sysopId,
    name: "wts-app",
    files: [{ filename: "build.zip", data: WebHareBlob.from(Buffer.from(zip)) }, { filename: "README.md", data: WebHareBlob.from("# App") }],
    replace: true
  }));
  test.eq(["app.js", "index.html", "README.md"], (await getFilesForHS({ userId: sysopId, name: "wts-app", version: 1 })).map(_ => _.path));
  test.eqPartial({ error: /not allowed in a paddock/ }, await uploadFilesForHS({ userId: sysopId, name: "wts-app", files: [{ filename: "x.php", data: WebHareBlob.from("<?php") }], replace: false }));

  ////////////////////////////////////////////////////////////////
  // STORY: Publishing shows up in the version list, with the publisher's name
  test.eqPartial({ error: "", result: 1 }, await publishDraftForHS({ userId: sysopId, name: "wts-app", note: "Hello" }));
  const details = await getPaddockForHS({ userId: sysopId, name: "wts-app" });
  test.eqPartial({ limits: { maxSize: 2 * 1024 * 1024, maxFiles: 10 }, versions: [{ number: 1, state: "published", note: "Hello" }] }, details);
  test.assert(details.versions[0].publishedBy, "The publisher's name should be resolved");
  await test.throws(/No such paddock/, getPaddockForHS({ userId: otherId, name: "wts-app" }));

  test.eqPartial({ error: "" }, await deletePaddockForHS({ userId: sysopId, name: "wts-app" }));
}

test.runTests([
  setup,
  testManaging,
  testDraftAndUpload,
]);
