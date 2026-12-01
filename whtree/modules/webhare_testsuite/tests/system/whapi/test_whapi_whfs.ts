import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { createFirstPartyToken } from "@webhare/auth";
import { getDirectOpenAPIFetch } from "@webhare/openapi-service";
import { OpenAPIApiClient } from "@mod-platform/generated/openapi/platform/api";
import type { ExportedResource } from "@webhare/services/src/descriptor";
import { readFileSync } from "node:fs";
import { toFSPath } from "@webhare/services";
import { loadlib, type HSVMObject } from "@webhare/harescript";
import { runInWork } from "@webhare/whdb";
import { getTranslations, translationsMutex, updateTranslations, whfsType } from "@webhare/whfs";
import { applyWHFSObjectUpdates, resolvePath } from "@mod-platform/openapi/api/whfs";

const jsAuthSchema = wrd<WRDSchemaLike["webhare_testsuite:jsschema"]>("webhare_testsuite:testschema");

let apiSysopToken = '';
let apiMargeToken = '';

async function setup() {
  await test.resetWTS({
    wrdSchema: "webhare_testsuite:testschema", // The testsuiteportal API uses this schema
    schemaDefinitionResource: "mod::webhare_testsuite/tests/wrd/data/js-auth.wrdschema.xml",
    users: {
      sysop: { grantRights: ["system:sysop", "platform:api"] },
      marge: { grantRights: ["platform:api"] },
      homer: { grantRights: ["platform:api"] }, //will receive WHFS rights on the testsite in testWHFSasHomer
    }
  });

  apiSysopToken = (await createFirstPartyToken(jsAuthSchema, "api", test.getUser("sysop").wrdId, { scopes: ["system:sysop"] })).accessToken;
  apiMargeToken = (await createFirstPartyToken(jsAuthSchema, "api", test.getUser("marge").wrdId, { scopes: [] })).accessToken;
}

async function testWHFSAPI() {
  const testSite = await test.getTestSiteJS();
  const testRoot = await testSite.openFolder("/");
  const apiurl = testSite.webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });

  { //test anonymous listing
    const api = new OpenAPIApiClient(directFetch);
    const result = await api.get("/whfs/object");
    test.assert(result.status === 401, `Expected 401 as we're not sending a token, got ${result.status}`);
  }

  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  { //test WHFS root listing
    const result = await api.get("/whfs/object");
    test.assert(result.status === 200, `Sysop can see root`);
    test.assert(!("children" in result.body));
    test.assert(!("instances" in result.body));
    test.eq({
      name: "",
      whfsPath: "/",
      isFolder: true,
      modified: /^2.*/,
      type: "platform:foldertypes.default"
    }, result.body);

    const result2 = await api.get("/whfs/object", { params: { children: true } });
    test.assert(result2.status === 200, `Sysop can see root`);
    test.eq({
      name: "webhare-private",
      whfsPath: "/webhare-private/",
      isFolder: true,
      modified: /^2.*/,
      type: "platform:foldertypes.system"
    }, result2.body.children?.find(_ => _.name === "webhare-private"));
  }

  //find our testsite
  const testSiteRootPath = (await (await test.getTestSiteJS()).openFolder("/")).whfsPath;
  const testSiteRoot = await api.get("/whfs/object", { params: { path: testSiteRootPath, children: true } });
  test.assert(testSiteRoot.status === 200, `Should be able to find our test site`);

  test.eqPartial({
    name: "TestPages",
    whfsPath: testSiteRootPath + "TestPages/",
    isFolder: true
  }, testSiteRoot.body.children?.find(_ => _.name === "TestPages"));

  //Read the simple testpage
  const simpleTestPage = testSiteRootPath + "TestPages/simpletest.rtd";
  test.eqPartial({
    name: "simpletest.rtd",
    whfsPath: simpleTestPage,
    type: "platform:filetypes.richdocument"
  }, (await api.get("/whfs/object", { params: { path: simpleTestPage } })).body);

  //Get its metadata
  const simpleTestPageMetadata = await api.get("/whfs/object", { params: { path: simpleTestPage, instances: "*" } });
  test.assert(simpleTestPageMetadata.status === 200, `Should be able to get metadata for simpletest.rtd`);
  const simpleTestDoc = simpleTestPageMetadata.body;

  test.eqPartial(
    {
      whfsType: 'platform:filetypes.richdocument',
      clone: 'onDraft',
      data: {
        data: [
          {
            tag: 'p',
            items: [{ text: 'simpletest.rtd - OneOfTheSimpleFiles' }]
          },
          {
            widget: {
              whfsType: 'platform:widgets.video',
              data: {
                network: 'youtube',
                videoid: 'BAf7lcYEXag',
                duration: 316,
                thumbnail: (thumb: ExportedResource) => {
                  test.eqPartial({
                    file: {
                      fetch: /^http/
                    },
                    extension: '.jpg',
                    mediaType: 'image/jpeg',
                    width: 1280,
                    height: 720
                  }, thumb);
                  test.assert(!("base64" in thumb.file));
                  return true;
                }
              }
            }
          }
        ]
      }
    }, simpleTestDoc.instances?.find(_ => _.whfsType === "platform:filetypes.richdocument"));

  test.eq(
    {
      whfsType: 'platform:virtual.objectdata',
      clone: 'onCopy',
      data: {
        title: "",
        description: "",
        keywords: "",
        publish: true,
        order: 0 //order is always specified so we ensure its reset for all existing files when importing
      }
    }, simpleTestDoc.instances?.find(_ => _.whfsType === "platform:virtual.objectdata"));

  // Create a new folder using simpledoc
  const tempPath = testSiteRootPath + "tmp";
  const newFolderCreated = await api.post("/whfs/object",
    {
      name: "newfolder",
      type: "platform:foldertypes.default"
    }, { params: { path: tempPath } },
  );
  test.assert(newFolderCreated.status === 201, `Expected 201 on folder creation, got ${newFolderCreated.status}`);

  // Send invalid metadata (replace 'file' with 'data', the 5.9 style to send a resource)
  const breakSimpleTestDoc = structuredClone(simpleTestDoc);
  const breakWidget = (breakSimpleTestDoc as any).instances.find((_: any) => _.whfsType === "platform:filetypes.richdocument")?.data.data[1].widget.data;
  test.assert("file" in breakWidget.thumbnail);
  breakWidget.thumbnail.data = breakWidget.thumbnail.file;
  delete breakWidget.thumbnail.file;
  const brokenFilePathCreated = await api.post("/whfs/object",
    {
      ...breakSimpleTestDoc,
      name: "newfile"
    }, { params: { path: tempPath + "/newfolder" } },
  );
  test.assert(brokenFilePathCreated.status === 400, `Expected 400 on badfile creation, got ${brokenFilePathCreated.status}`);

  // Create a new file using simpledoc
  const newFilePathCreated = await api.post("/whfs/object",
    {
      ...simpleTestDoc,
      name: "newfile"
    }, { params: { path: tempPath + "/newfolder" } },
  );
  test.assert(newFilePathCreated.status === 201, `Expected 201 on file creation, got ${newFilePathCreated.status}`);

  const newFilePath = tempPath + "/newfolder/newfile";

  for (const name of ["newfile", "NEWFILE"]) {
    const duplicateFileCreated = await api.post("/whfs/object", {
      ...simpleTestDoc,
      name
    }, { params: { path: tempPath + "/newfolder" } });
    test.eq(409, duplicateFileCreated.status);
    test.eq({
      status: 409,
      code: "object-exists",
      error: /already exists/
    }, duplicateFileCreated.body);
  }

  const duplicateFolderCreated = await api.post("/whfs/object", {
    name: "newfolder",
    type: "platform:foldertypes.default"
  }, { params: { path: tempPath } });
  test.eq(409, duplicateFolderCreated.status);
  test.eqPartial({
    status: 409,
    error: /already exists/
  }, duplicateFolderCreated.body);

  // Update file content
  const fish = readFileSync(toFSPath("mod::system/web/tests/goudvis.png"));
  const badUpdateResult = await api.patch("/whfs/object", {
    instances: [
      {
        whfsType: 'platform:virtual.objectdata',
        data: { title: "An updated title" }
      }, {
        whfsType: "webhare_testsuite:global.generic_test_type",
        data: {
          blubImg: { data: { base64: fish.toString('base64') }, fileName: "goudvis.png" } //'data' is incorrect here
        }
      }
    ]
  }, { params: { path: newFilePath } });
  test.assert(badUpdateResult.status === 400, `Expected 400 on enabling publish, got ${badUpdateResult.status}`);
  test.eq({
    status: 400,
    code: "invalid-argument",
    error: /must have a 'file' property.*at instances\[1\].data.blubImg/
  }, badUpdateResult.body);

  const publishNewFileResult = await api.patch("/whfs/object", {
    instances: [
      {
        whfsType: 'platform:virtual.objectdata',
        data: { publish: true, title: "An updated title", description: "An updated descr", keywords: "Updated keywords", isUnlisted: true }
      }, {
        whfsType: "webhare_testsuite:global.generic_test_type",
        data: {
          myWhfsRefArray: [`whfs::${tempPath}`],
          blubImg: { file: { base64: fish.toString('base64') }, fileName: "goudvis.png" }
        }
      }
    ]
  }, { params: { path: newFilePath } });
  test.assert(publishNewFileResult.status === 200, `Expected 200 on enabling publish, got ${publishNewFileResult.status}`);

  // Retrieve
  const newFilePathRetrieved = await api.get("/whfs/object", { params: { path: newFilePath, instances: "*" } });
  test.assert(newFilePathRetrieved.status === 200, `Expected 200 on file retrieval, got ${newFilePathRetrieved.status}`);
  test.eq("newfile", newFilePathRetrieved.body.name);
  test.eq("platform:filetypes.richdocument", newFilePathRetrieved.body.type);
  test.eq({
    publish: true,
    title: "An updated title",
    description: "An updated descr",
    keywords: "Updated keywords",
    isUnlisted: true,
    order: 0
  }, newFilePathRetrieved.body.instances?.find(_ => _.whfsType === "platform:virtual.objectdata")?.data);
  test.eq({
    myWhfsRefArray: ["site::webhare_testsuite.testsitejs/tmp/"],
    blubImg: (exp: ExportedResource) => {
      test.assert("fetch" in exp.file);
      test.eq("image/png", exp.mediaType);
      test.eq("aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY", exp.hash);
      test.eq(385, exp.width);
      return true;
    }
  }, newFilePathRetrieved.body.instances?.find(_ => _.whfsType === "webhare_testsuite:global.generic_test_type")?.data);
  test.assert(newFilePathRetrieved.body.link);

  // Wait for the file to come online
  const newFileFetched = await test.wait(() => fetch(newFilePathRetrieved.body.link!), { test: res => res.ok });
  test.eq(/simpletest.rtd - OneOfTheSimpleFiles/, await newFileFetched.text());

  // virtual.objectdata should be checking key validity
  test.eqPartial({
    status: 400,
    body: {
      error: /unknown property 'noSuchProp'/
    }
  }, await api.patch("/whfs/object", {
    instances: [
      {
        whfsType: 'platform:virtual.objectdata',
        data: { noSuchProp: false }
      }
    ]
  }, { params: { path: tempPath + "/newfolder" } }));

  // Make it the index
  test.eqPartial({
    status: 200,
  }, await api.patch("/whfs/object", {
    instances: [
      {
        whfsType: 'platform:virtual.objectdata',
        data: { indexDoc: "newfile" }
      }
    ]
  }, { params: { path: tempPath + "/newfolder" } }));

  { // Verify it
    const updatedFolder = await api.get("/whfs/object", { params: { path: tempPath + "/newfolder", instances: "*" } });
    test.assert(updatedFolder.status === 200);
    test.eq({
      title: "",
      description: "",
      indexDoc: "newfile",
      order: 0
    }, updatedFolder.body.instances?.find(_ => _.whfsType === "platform:virtual.objectdata")?.data);
  }

  // Unset it the index
  test.eqPartial({
    status: 200,
  }, await api.patch("/whfs/object", {
    instances: [
      {
        whfsType: 'platform:virtual.objectdata',
        data: { indexDoc: "" }
      }
    ]
  }, { params: { path: tempPath + "/newfolder" } }));

  { // Verify it
    const updatedFolder = await api.get("/whfs/object", { params: { path: tempPath + "/newfolder", instances: "*" } });
    test.assert(updatedFolder.status === 200);
    test.eq({
      title: "",
      description: "",
      order: 0
    }, updatedFolder.body.instances?.find(_ => _.whfsType === "platform:virtual.objectdata")?.data);
  }

  test.eqPartial({
    status: 200,
    body: { whfsPath: testRoot.whfsPath + "TestPages/formtest" }
  }, await api.get("/whfs/resolve", { params: { url: testSite.webRoot + "testpages/formtest/?array=1&prefill=1" } }));
}

async function testWHFSFileData() {
  const testSite = await test.getTestSiteJS();
  const folderPath = (await testSite.openFolder("tmp/newfolder")).whfsPath;
  const filePath = folderPath + "data.txt";
  const apiurl = testSite.webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });
  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  const text = Buffer.from("WHFS file data: café 🌍\n");
  const fish = readFileSync(toFSPath("mod::system/web/tests/goudvis.png"));

  async function getObjectData(path: string) {
    const result = await api.get("/whfs/object", { params: { path, instances: "*" } });
    test.assert(result.status === 200, `Expected 200 on retrieving '${path}', got ${result.status}`);
    const objectData = result.body.instances?.find(_ => _.whfsType === "platform:virtual.objectdata")?.data;
    test.assert(objectData);
    return objectData;
  }

  async function getFileData(path: string) {
    const exported = (await getObjectData(path)).data as ExportedResource | null;
    if (!exported)
      return null;
    test.assert(!("_resource" in exported) && !("dbLoc" in exported) && !("_dbLoc" in exported), "Internal descriptor fields must not be exported");
    test.assert("fetch" in exported.file, "File data should be exported as a link");
    const response = await fetch(exported.file.fetch);
    test.assert(response.ok);
    return { ...exported, base64: Buffer.from(await response.arrayBuffer()).toString("base64") };
  }

  async function patchObjectData(path: string, data: Record<string, unknown>) {
    return await api.patch("/whfs/object", { instances: [{ whfsType: "platform:virtual.objectdata", data }] }, { params: { path } });
  }

  // Create a file and set its data in a single request
  test.eq(201, (await api.post("/whfs/object", {
    name: "data.txt",
    type: "platform:filetypes.plaintext",
    instances: [{ whfsType: "platform:virtual.objectdata", data: { title: "Text file", data: { file: { base64: text.toString("base64") }, mediaType: "text/plain" } } }]
  }, { params: { path: folderPath } })).status);
  test.eqPartial({ title: "Text file" }, await getObjectData(filePath));
  test.eqPartial({ mediaType: "text/plain", base64: text.toString("base64") }, await getFileData(filePath));

  // Update the data and the title atomically
  test.eq(200, (await patchObjectData(filePath, { title: "Goudvis", data: { file: { base64: fish.toString("base64") } } })).status);
  test.eqPartial({ title: "Goudvis" }, await getObjectData(filePath));
  test.eqPartial({ mediaType: "image/png", width: 385, hash: "aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY", base64: fish.toString("base64") }, await getFileData(filePath));

  // The retrieved data can be sent back unchanged
  const roundTrip = await getObjectData(filePath);
  test.eq(200, (await patchObjectData(filePath, roundTrip)).status);
  test.eqPartial({ base64: fish.toString("base64") }, await getFileData(filePath));

  // Scan data from an earlier version of the file is recalculated
  const fishData = roundTrip.data as ExportedResource;
  test.eq(200, (await patchObjectData(filePath, { data: { ...fishData, file: { base64: text.toString("base64") }, mediaType: "text/plain" } })).status);
  const updatedData = await getFileData(filePath);
  test.eqPartial({ mediaType: "text/plain", base64: text.toString("base64") }, updatedData);
  test.assert(updatedData?.hash && updatedData.hash !== fishData.hash);
  test.assert(!updatedData.width);

  // The mediaType and refPoint are kept, unless the content no longer matches the submitted hash
  test.eq(200, (await patchObjectData(filePath, { data: { file: { base64: fish.toString("base64") }, refPoint: { x: 300, y: 300 } } })).status);
  const fishWithRefPoint = (await getObjectData(filePath)).data as ExportedResource;
  test.eqPartial({ mediaType: "image/png", refPoint: { x: 300, y: 300 } }, fishWithRefPoint);
  test.eq(200, (await patchObjectData(filePath, { data: { ...fishWithRefPoint, file: { base64: text.toString("base64") } } })).status);
  const textData = (await getObjectData(filePath)).data as ExportedResource;
  test.eqPartial({ mediaType: "text/plain" }, textData);
  test.assert(!textData.refPoint);
  test.eq(200, (await patchObjectData(filePath, { data: { ...textData, file: { base64: fish.toString("base64") } } })).status);
  test.eqPartial({ mediaType: "image/png", width: 385, base64: fish.toString("base64") }, await getFileData(filePath));

  // An empty file has null data, so it can be told apart from an object without data
  test.eq(200, (await patchObjectData(filePath, { data: null })).status);
  test.eq(null, (await getObjectData(filePath)).data);
  test.eq(200, (await patchObjectData(filePath, await getObjectData(filePath))).status);

  // Objects of types without data reject it
  test.eqPartial({ status: 400, body: { error: /'data' is only valid for files/ } }, await patchObjectData(folderPath, { data: null }));
  test.eqPartial({ status: 400, body: { error: /'data' is only valid for files/ } }, await patchObjectData(folderPath + "newfile", { data: null }));
  test.eqPartial({ status: 400, body: { error: /'data' is only valid for files/ } }, await api.post("/whfs/object", {
    name: "datafolder",
    type: "platform:foldertypes.default",
    instances: [{ whfsType: "platform:virtual.objectdata", data: { data: null } }]
  }, { params: { path: folderPath } }));

  // Invalid data is rejected
  test.eqPartial({ status: 400, body: { error: /'data' must be an object or null/ } }, await patchObjectData(filePath, { data: "text" }));
  test.eqPartial({ status: 400, body: { error: /'data' must have a 'file' object/ } }, await patchObjectData(filePath, { data: { base64: text.toString("base64") } }));
  test.eqPartial({ status: 400, body: { error: /'data' must have a 'file' object/ } }, await patchObjectData(filePath, { data: { file: "text" } }));
  test.eqPartial({ status: 400, body: { error: /'data': External fetching/ } }, await patchObjectData(filePath, { data: { file: { fetch: "https://www.example.net/goudvis.png", size: fish.length } } }));
  test.eqPartial({ status: 400, body: { error: /'data': .*allowResourceImports/ } }, await patchObjectData(filePath, { data: { file: { resource: "mod::system/web/tests/goudvis.png" } } }));
  test.assert("fetch" in fishWithRefPoint.file);
  test.eqPartial({ status: 400, body: { error: /'data': Invalid blob link/ } }, await patchObjectData(filePath, { data: { file: { fetch: fishWithRefPoint.file.fetch.replace(/ref=.*/, "ref=broken") } } }));
}

async function testWHFSasMarge() {
  const testSite = await test.getTestSiteJS();
  const apiurl = testSite.webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });
  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiMargeToken });

  const result = await api.get("/whfs/object");
  test.assert(result.status === 403, `No permission`);

}

async function testWHFSasHomer() {
  /* The API currently requires sysop rights and scopes for everyone (see verifyUser in meta.ts), so we can't reach the WHFS endpoints
     with limited WHFS rights yet. Verify resolvePath, which the endpoints use to check the rights they need, directly instead */
  const testSite = await test.getTestSiteJS();
  const testRoot = await testSite.openFolder("/");
  const tmpFolder = await testSite.openFolder("tmp");
  const homerReq = (path: string) => ({ params: { path }, authorization: { userId: test.getUser("homer").wrdId } });

  //Grant homer browse rights on the testsite (no TS API for granting yet)
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema("webhare_testsuite:testschema");
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  const sysop = await rightsApi.GetUser(test.getUser("sysop").wrdId) as HSVMObject;
  const homer = await rightsApi.GetUser(test.getUser("homer").wrdId) as HSVMObject;
  await runInWork(() => sysop.UpdateGrant("grant", "system:fs_browse", testRoot.id, homer, {}));

  //Homer can browse the site but not the WHFS root
  await test.throws(/Access denied/, resolvePath(homerReq("/")));
  test.eq(testRoot.id, (await resolvePath(homerReq(testRoot.whfsPath))).id);
  test.eq(tmpFolder.id, (await resolvePath(homerReq(tmpFolder.whfsPath))).id);

  //Browse rights do not grant write access (as required by POST and PATCH)
  await test.throws(/Access denied/, resolvePath(homerReq(tmpFolder.whfsPath), { right: "system:fs_fullaccess" }));

  //Full access on the tmp folder allows modifications inside it, but not outside it
  await runInWork(() => sysop.UpdateGrant("grant", "system:fs_fullaccess", tmpFolder.id, homer, {}));
  test.eq(tmpFolder.id, (await resolvePath(homerReq(tmpFolder.whfsPath), { right: "system:fs_fullaccess" })).id);
  await resolvePath(homerReq(tmpFolder.whfsPath + "newfolder/newfile"), { right: "system:fs_fullaccess" });
  await test.throws(/Access denied/, resolvePath(homerReq(testRoot.whfsPath), { right: "system:fs_fullaccess" }));
  await test.throws(/Access denied/, resolvePath(homerReq(testRoot.whfsPath + "TestPages/simpletest.rtd"), { right: "system:fs_fullaccess" }));
}

// Verifies that setting alternateLanguages through the API updates the whole translation group
async function testWHFSTranslations() {
  const testSite = await test.getTestSiteJS();
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: testSite.webRoot + "testsuiteportal/.wh/api/v1/" });
  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  //the testsite siteprofile gives '*-nl*' the site language 'nl'
  const [en, nl, otherNl, de, self, other] = await runInWork(async () => {
    const tmp = await test.getTestSiteJSTemp();
    return [
      await tmp.createFile("api-translations-en"), await tmp.createFile("api-translations-nl"), await tmp.createFile("api-translations-other-nl"),
      await tmp.createFile("api-translations-de"), await tmp.createFile("api-translations-self"), await tmp.createFile("api-translations-other")
    ];
  });
  const getRefs = async (id: number) => (await getTranslations(id)).map(({ lang, id: member }) => ({ lang, id: member }));
  const setTranslations = (path: string, alternateLanguages: Array<{ lang: string; link: string }>) =>
    api.patch("/whfs/object", { instances: [{ whfsType: "platform:web.config", data: { alternateLanguages } }] }, { params: { path } });

  ////////////////////////////////////////////////////////////////
  // STORY: Setting the translations of one page links the other page back
  test.eqPartial({ status: 200 }, await setTranslations(nl.whfsPath, [{ lang: "en", link: "api-translations-en" }]));
  test.eq([{ lang: "en", id: en.id }], await getRefs(nl.id));
  test.eq([{ lang: "nl", id: nl.id }], await getRefs(en.id), "The other page is updated too");

  ////////////////////////////////////////////////////////////////
  // STORY: A page that already has translations isn't taken from its group
  const conflictResult = await setTranslations(otherNl.whfsPath, [{ lang: "en", link: "api-translations-en" }]);
  test.eqPartial({ status: 409, body: { code: "in-other-group" } }, conflictResult);
  test.eq([{ lang: "nl", id: nl.id }], await getRefs(en.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Sending the same translations again doesn't touch the group, even if it needs a repair
  test.eqPartial({ status: 200 }, await setTranslations(nl.whfsPath, [{ lang: "en", link: "api-translations-en" }, { lang: "de", link: "api-translations-de" }]));
  test.eq([{ lang: "de", id: de.id }, { lang: "nl", id: nl.id }], await getRefs(en.id));
  await runInWork(() => whfsType("platform:web.config").set(de.id, { alternateLanguages: [{ lang: "fr", link: nl.id }, { lang: "en", link: en.id }] }));
  test.eqPartial({ status: 200 }, await setTranslations(nl.whfsPath, [{ lang: "de", link: "api-translations-de" }, { lang: "en", link: "api-translations-en" }]));
  test.eqPartial({ status: 409, body: { code: "inconsistent-translations" } }, await setTranslations(nl.whfsPath, [{ lang: "en", link: "api-translations-en" }]), "A real change still needs a consistent group");
  await runInWork(() => whfsType("platform:web.config").set(de.id, { alternateLanguages: [{ lang: "nl", link: nl.id }, { lang: "en", link: en.id }] }));

  ////////////////////////////////////////////////////////////////
  // STORY: Removing the translations removes the page from the group, the others stay together
  test.eqPartial({ status: 200 }, await setTranslations(nl.whfsPath, []));
  test.eq([], await getRefs(nl.id));
  test.eq([{ lang: "de", id: de.id }], await getRefs(en.id));
  test.eq([{ lang: "en", id: en.id }], await getRefs(de.id));

  ////////////////////////////////////////////////////////////////
  // STORY: An empty list only removes the page itself, also if its own language is unknown (nobody lists it and its
  //        site has no language)
  const [loner, a, b] = await runInWork(async () => {
    const tmp = await test.getTestSiteJSTemp();
    const pages = [await tmp.createFile("api-translations-loner"), await tmp.createFile("api-translations-a"), await tmp.createFile("api-translations-b")];
    await updateTranslations(pages[1].id, { en: pages[1].id, de: pages[2].id });
    await whfsType("platform:web.config").set(pages[0].id, { alternateLanguages: [{ lang: "en", link: pages[1].id }, { lang: "de", link: pages[2].id }] }); //one-way
    return pages;
  }, { mutex: translationsMutex });
  test.eqPartial({ status: 200 }, await setTranslations(loner.whfsPath, []));
  test.eq([], (await whfsType("platform:web.config").get(loner.id)).alternateLanguages);
  test.eq([{ lang: "de", id: b.id }], await getRefs(a.id), "The others stay together");
  test.eq([{ lang: "en", id: a.id }], await getRefs(b.id));

  ////////////////////////////////////////////////////////////////
  // STORY: A page can leave a group that needs a repair, the rest of the group is left as it was
  await runInWork(async () => {
    await updateTranslations(loner.id, { fy: loner.id, en: a.id }, { ifInOtherGroup: "join" });
    await whfsType("platform:web.config").set(b.id, { alternateLanguages: [{ lang: "fr", link: a.id }, { lang: "fy", link: loner.id }] }); //lists a under the wrong language
  }, { mutex: translationsMutex });
  test.eqPartial({ status: 409, body: { code: "inconsistent-translations" } }, await setTranslations(loner.whfsPath, [{ lang: "fy", link: "api-translations-loner" }, { lang: "en", link: "api-translations-a" }, { lang: "nl", link: "api-translations-nl" }]), "A real change needs a consistent group");
  test.eqPartial({ status: 200 }, await setTranslations(loner.whfsPath, []));
  test.eq([], (await whfsType("platform:web.config").get(loner.id)).alternateLanguages);
  test.eq([{ lang: "fr", id: a.id }], (await whfsType("platform:web.config").get(b.id)).alternateLanguages.map(entry => ({ lang: entry.lang, id: entry.link })), "Only the link to the page is removed");
  test.eq([{ lang: "de", id: b.id }], (await whfsType("platform:web.config").get(a.id)).alternateLanguages.map(entry => ({ lang: entry.lang, id: entry.link })));

  ////////////////////////////////////////////////////////////////
  // STORY: A language or page listed twice is rejected, not silently resolved
  test.eqPartial({ status: 400, body: { code: "invalid-argument", error: /'en' is listed more than once/ } }, await setTranslations(self.whfsPath, [{ lang: "en", link: "api-translations-a" }, { lang: "en", link: "api-translations-b" }]));
  test.eqPartial({ status: 400, body: { code: "invalid-argument", error: /is listed more than once/ } }, await setTranslations(self.whfsPath, [{ lang: "en", link: "api-translations-a" }, { lang: "de", link: "api-translations-a" }]));
  test.eq([], await getRefs(self.id));

  ////////////////////////////////////////////////////////////////
  // STORY: An entry for the page itself sets its own language
  test.eqPartial({ status: 200 }, await setTranslations(self.whfsPath, [{ lang: "fy", link: "api-translations-self" }, { lang: "fr", link: "api-translations-other" }]));
  test.eq([{ lang: "fy", id: self.id }], await getRefs(other.id));
}

// Verifies that setting alternateLanguages requires the same rights on the other members as the object properties
async function testWHFSTranslationRights() {
  /* As in testWHFSasHomer, we can't reach the endpoints with limited rights yet, so call applyWHFSObjectUpdates (which
     PATCH uses) directly. Homer has full access to the JS testsite's tmp folder only (granted by testWHFSasHomer) */
  const [nl, fy, other, unlinked] = await runInWork(async () => {
    const jsTemp = await test.getTestSiteJSTemp(), hsTemp = await test.getTestSiteHSTemp();
    return [
      await jsTemp.createFile("rights-nl"), await jsTemp.createFile("rights-fy"),
      await hsTemp.createFile("rights-other"), await hsTemp.createFile("rights-unlinked")
    ];
  });
  const getRefs = async (id: number) => (await getTranslations(id)).map(({ lang, id: member }) => ({ lang, id: member }));
  const setTranslations = (obj: typeof nl, alternateLanguages: Array<{ lang: string; link: string }>, userId?: number) =>
    runInWork(() => applyWHFSObjectUpdates(obj, { instances: [{ whfsType: "platform:web.config", data: { alternateLanguages } }] }, { userId: userId ?? null }), { mutex: translationsMutex });
  const homerId = test.getUser("homer").wrdId;
  const hsTempPath = "site::webhare_testsuite.testsite/tmp/";

  ////////////////////////////////////////////////////////////////
  // STORY: Homer can't link a page he can't see
  await test.throws(/Access denied to translation/, setTranslations(nl, [{ lang: "en", link: hsTempPath + "rights-other" }], homerId));
  test.eq([], await getRefs(other.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Read access is enough to link a page that isn't linked yet
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema("webhare_testsuite:testschema");
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  const sysop = await rightsApi.GetUser(test.getUser("sysop").wrdId) as HSVMObject;
  const homer = await rightsApi.GetUser(test.getUser("homer").wrdId) as HSVMObject;
  const hsTempId = (await test.getTestSiteHSTemp()).id;
  await runInWork(() => sysop.UpdateGrant("grant", "system:fs_browse", hsTempId, homer, {}));
  await setTranslations(nl, [{ lang: "en", link: hsTempPath + "rights-other" }], homerId);
  test.eq([{ lang: "nl", id: nl.id }], await getRefs(other.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Removing or replacing a linked page requires full access to it
  await test.throws(/Full access to '.*rights-other' is needed/, setTranslations(nl, [], homerId));
  await test.throws(/Full access to '.*rights-other' is needed/, setTranslations(nl, [{ lang: "en", link: hsTempPath + "rights-unlinked" }], homerId));
  test.eq([{ lang: "nl", id: nl.id }], await getRefs(other.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Joining a group requires full access to all its members
  await test.throws(/Full access to '.*rights-other' is needed/, setTranslations(fy, [{ lang: "fy", link: "rights-fy" }, { lang: "nl", link: "rights-nl" }], homerId));
  test.eq([{ lang: "en", id: other.id }], await getRefs(nl.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Changing the page's own language changes how the others list it, so that needs full access to them too
  await test.throws(/Full access to '.*rights-other' is needed/, setTranslations(nl, [{ lang: "fy", link: "rights-nl" }, { lang: "en", link: hsTempPath + "rights-other" }], homerId));
  test.eq([{ lang: "nl", id: nl.id }], await getRefs(other.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Leaving a group doesn't need rights on members in the recycle bin (rights on the site don't apply there)
  const recycled = await runInWork(async () => {
    const page = await (await test.getTestSiteJSTemp()).createFile("rights-recycled");
    await updateTranslations(fy.id, { fy: fy.id, de: page.id });
    await page.recycle();
    return page;
  }, { mutex: translationsMutex });
  await setTranslations(fy, [], homerId);
  test.eq([], (await whfsType("platform:web.config").get(recycled.id)).alternateLanguages, "The recycled member's list is updated too");

  ////////////////////////////////////////////////////////////////
  // STORY: Without a user (eg. the CLI) the rights aren't checked
  await setTranslations(nl, []);
  test.eq([], await getRefs(other.id));
  test.eq([], await getRefs(unlinked.id));
}

test.runTests([
  setup,
  testWHFSAPI,
  testWHFSFileData,
  testWHFSasMarge,
  testWHFSasHomer,
  testWHFSTranslations,
  testWHFSTranslationRights,
]);
