/* Backend support for the paddock frontend test (invoked by testpaddock-frontend.ts) */

import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { loadlib, type HSVMObject } from "@webhare/harescript";
import { runInWork } from "@webhare/whdb";
import { wrd } from "@webhare/wrd";
import { whfsType } from "@webhare/whfs";
import { throwError } from "@webhare/std";
import { createTestUser, createTestUserLoginLink } from "@webhare/auth/src/testusers";
import { createPaddock, deletePaddock, listPaddocks, openPaddock, type PaddockSchemaType } from "@mod-platform/js/paddocks/paddocks";

const wrdSchemaTag = "webhare_testsuite:testschema";

/** The test app. It reports what it could do back to the test runner (its parent) */
function getTestApp(otherPageURL: string) {
  return `<!DOCTYPE html>
<html>
  <head>
    <title>Paddock test app</title>
    <script type="module" src="./app.js"></script>
    <script>
      (async () => {
        const result = { origin: String(window.origin) };
        try {
          result.meta = await paddock.getMeta();
        } catch (e) {
          result.metaError = String(e);
        }
        try { //the paddock's data, through paddock.wrd
          const guid = await paddock.wrd.insert("utmLink", { baseUrl: "https://www.example.net/" });
          await paddock.wrd.update("utmLink", guid, { baseUrl: "https://www.example.org/" });
          result.wrd = {
            types: Object.keys(await paddock.wrd.listTypes()),
            found: (await paddock.wrd.find("utmLink", { baseUrl: "https://www.example.org/" })) === guid,
            fields: await paddock.wrd.getFields("utmLink", guid, ["baseUrl"]),
            all: await paddock.wrd.query("utmLink").select(["baseUrl"]).execute()
          };
          try {
            await paddock.wrd.query("paddockVersions").select(["wrdGuid"]).execute();
            result.wrd.protectedType = "readable";
          } catch (e) {
            result.wrd.protectedType = String(e);
          }
        } catch (e) {
          result.wrdError = String(e);
        }
        try {
          localStorage.setItem("key", "value");
          result.localStorage = localStorage.getItem("key");
        } catch (e) {
          result.localStorage = "failed: " + e;
        }
        try {
          void document.cookie;
          result.cookies = "readable";
        } catch {
          result.cookies = "blocked";
        }
        try { //try to steal the token of a paddock we have no access to
          const response = await fetch(${JSON.stringify(otherPageURL)}, { credentials: "include" });
          result.otherPage = await response.text();
        } catch (e) {
          result.otherPage = "failed: " + e;
        }
        top.postMessage({ paddockTest: result }, "*");
      })();
    </script>
  </head>
  <body>Paddock test app</body>
</html>`;
}

/** Set up two paddocks with a page each, and a user with access to only the first one
 * @returns A link that logs the user in and opens the first paddock's page
 */
async function setupPaddockFrontendTest(): Promise<{ loginLink: string; pageURL: string }> {
  await test.resetWTS({
    users: { sysop: { grantRights: ["system:sysop"] } },
    wrdSchema: wrdSchemaTag,
    schemaDefinitionResource: "mod::webhare_testsuite/tests/wrd/data/js-auth.wrdschema.xml"
  });

  await runInWork(async () => {
    for (const paddock of await listPaddocks())
      if (paddock.name.startsWith("wts-"))
        await deletePaddock(paddock.name);
  });
  const { id } = await runInWork(() => createPaddock("wts-frontend"));
  await runInWork(async () => { //the app's data model
    const schema = wrd<PaddockSchemaType>("platform:paddock.wts-frontend", { writeMetadata: true });
    await (await schema.createType("utmLink", { metaType: "object" })).createAttribute("baseUrl", { attributeType: "string" });
  });
  await runInWork(() => createPaddock("wts-frontend-other"));

  const tmp = await test.getTestSiteJSTemp();
  const pages = await runInWork(async () => {
    const created = [
      await tmp.createFile("paddock-frontend", { type: "platform:filetypes.paddock", publish: true }),
      await tmp.createFile("paddock-frontend-other", { type: "platform:filetypes.paddock", publish: true })
    ];
    await whfsType("platform:filetypes.paddock").set(created[0].id, { paddock: "wts-frontend" });
    await whfsType("platform:filetypes.paddock").set(created[1].id, { paddock: "wts-frontend-other" });
    return created;
  });
  await test.waitForPublishCompletion(tmp.id);
  await pages[0].refresh();
  await pages[1].refresh();
  const pageURL = pages[0].link ?? throwError("No URL for the paddock page");
  const otherPageURL = pages[1].link ?? throwError("No URL for the other paddock page");

  for (const [name, files] of [
    ["wts-frontend", [
      { path: "index.html", data: getTestApp(otherPageURL) },
      { path: "app.js", data: `top.postMessage({ paddockTest: { moduleLoaded: true } }, "*");` }
    ]],
    ["wts-frontend-other", [{ path: "index.html", data: `<!DOCTYPE html><html><body>other</body></html>` }]]
  ] as const) {
    const paddock = await openPaddock(name);
    await paddock.createDraft();
    await paddock.writeFiles([...files]);
    await paddock.publishDraft();
  }

  //A user with the paddock user right on wts-frontend only
  const user = await createTestUser({ schema: wrdSchemaTag });
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema(wrdSchemaTag);
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  const sysop = await rightsApi.GetUser(test.getUser("sysop").wrdId) as HSVMObject;
  await runInWork(async () => sysop.UpdateGrant("grant", "platform:paddockuser", id, await rightsApi.GetUser(user.wrdId) as HSVMObject, {}));

  const { loginLink } = await createTestUserLoginLink(user.username, pageURL, { schema: wrdSchemaTag });
  return { loginLink, pageURL };
}

export const testInvokeApi = {
  setupPaddockFrontendTest
};
