import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { createFirstPartyToken } from "@webhare/auth";
import { getDirectOpenAPIFetch } from "@webhare/openapi-service";
import { OpenAPIApiClient } from "@mod-platform/generated/openapi/platform/api";
import type { ExportedResource } from "@webhare/services/src/descriptor";
import { readFileSync } from "node:fs";
import { toFSPath } from "@webhare/services";
import { loadlib, type HSVMObject } from "@webhare/harescript";
import { db, query, runInWork } from "@webhare/whdb";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { resolvePath } from "@mod-platform/openapi/api/whfs";
import { escapeRegExp } from "@webhare/std";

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

    //Children of a folder outside a site can be the roots of sites (the folder containing a site root can't be in a site itself)
    const siteRootParent = await api.get("/whfs/object", { params: { path: testRoot.whfsPath.replace(/[^/]+\/$/, ""), children: true } });
    test.assert(siteRootParent.status === 200);
    test.assert(!("siteName" in siteRootParent.body));
    test.eqPartial({ siteName: testSite.name, sitePath: "/" }, siteRootParent.body.children?.find(_ => _.whfsPath === testRoot.whfsPath));
  }

  //find our testsite
  const testSiteRootPath = (await (await test.getTestSiteJS()).openFolder("/")).whfsPath;
  const testSiteRoot = await api.get("/whfs/object", { params: { path: testSiteRootPath, children: true } });
  test.assert(testSiteRoot.status === 200, `Should be able to find our test site`);
  test.eqPartial({ siteName: testSite.name, sitePath: "/" }, testSiteRoot.body);

  test.eqPartial({
    name: "TestPages",
    whfsPath: testSiteRootPath + "TestPages/",
    isFolder: true,
    siteName: testSite.name,
    sitePath: "/TestPages/"
  }, testSiteRoot.body.children?.find(_ => _.name === "TestPages"));

  //Read the simple testpage
  const simpleTestPage = testSiteRootPath + "TestPages/simpletest.rtd";
  test.eqPartial({
    name: "simpletest.rtd",
    whfsPath: simpleTestPage,
    type: "platform:filetypes.richdocument",
    siteName: testSite.name,
    sitePath: "/TestPages/simpletest.rtd"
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

async function testWHFSChildrenPaging() {
  const testSite = await test.getTestSiteJS();
  const apiurl = testSite.webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });
  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  const pagingFolder = await runInWork(async () => {
    const folder = await (await testSite.openFolder("tmp")).createFolder("paging");
    for (const name of ["e", "a", "d", "b", "c"])
      await folder.createFile(name, { type: "platform:filetypes.plaintext" });
    return folder;
  });

  //Without a pageSize everything fits on one page
  const fullList = await api.get("/whfs/object", { params: { path: pagingFolder.whfsPath, children: true } });
  test.assert(fullList.status === 200);
  test.eq(["a", "b", "c", "d", "e"], fullList.body.children?.map(_ => _.name).sort());
  test.assert(!("nextToken" in fullList.body));

  //Page through it two at a time
  const seen: string[] = [];
  let nextToken: string | undefined;
  let pages = 0;
  do {
    const page = await api.get("/whfs/object", { params: { path: pagingFolder.whfsPath, children: true, pageSize: 2, ...nextToken ? { nextToken } : {} } });
    test.assert(page.status === 200);
    test.assert(page.body.children!.length <= 2);
    test.eq(pagingFolder.whfsPath, page.body.whfsPath, "Every page also returns the folder itself");
    seen.push(...page.body.children!.map(_ => _.name));
    nextToken = page.body.nextToken;
    ++pages;
  } while (nextToken);
  test.eq(3, pages);
  test.eq(["a", "b", "c", "d", "e"], seen.toSorted(), "Every child is returned exactly once");

  //A page that ends exactly at the last child has no nextToken
  const exactPage = await api.get("/whfs/object", { params: { path: pagingFolder.whfsPath, children: true, pageSize: 5 } });
  test.assert(exactPage.status === 200);
  test.eq(5, exactPage.body.children?.length);
  test.assert(!("nextToken" in exactPage.body));

  //A nextToken only works for the folder it was given for, and nextToken and pageSize only together with children
  const firstPage = await api.get("/whfs/object", { params: { path: pagingFolder.whfsPath, children: true, pageSize: 2 } });
  test.assert(firstPage.status === 200 && firstPage.body.nextToken);
  test.eqPartial({ status: 400, body: { code: "invalid-argument", error: "Invalid nextToken" } },
    await api.get("/whfs/object", { params: { path: (await testSite.openFolder("tmp")).whfsPath, children: true, nextToken: firstPage.body.nextToken } }));
  test.eqPartial({ status: 400, body: { code: "invalid-argument", error: "Invalid nextToken" } },
    await api.get("/whfs/object", { params: { path: pagingFolder.whfsPath, children: true, nextToken: "garbage" } }));
  test.eqPartial({ status: 400, body: { code: "invalid-argument", error: /require children/ } },
    await api.get("/whfs/object", { params: { path: pagingFolder.whfsPath, nextToken: firstPage.body.nextToken } }));
  test.eqPartial({ status: 400, body: { code: "invalid-argument", error: /require children/ } },
    await api.get("/whfs/object", { params: { path: pagingFolder.whfsPath, pageSize: 2 } }));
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

async function testWHFSUnknownTypes() {
  const testSite = await test.getTestSiteJS();
  const tmpFolder = await testSite.openFolder("tmp");
  const apiurl = testSite.webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });
  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  //Simulate a type that's still in the database but no longer defined by any siteprofile (eg. its module was removed)
  const vanishedType = "http://www.webhare.net/xmlns/webhare_testsuite/vanished-type";
  const { file, typeId, plainTextTypeId } = await runInWork(async () => {
    //Clean up an earlier run: its file still uses the type
    await (await tmpFolder.openFile("vanished.txt", { allowMissing: true }))?.delete();
    await db<PlatformDB>().deleteFrom("system.fs_types").where("namespace", "=", vanishedType).execute();
    //Raw insert so we can rely on the column defaults
    const typeRow = (await query<{ id: number }>("INSERT INTO system.fs_types(namespace, isfiletype) VALUES($1, true) RETURNING id", [vanishedType])).rows[0];
    const newFile = await tmpFolder.createFile("vanished.txt", { type: "platform:filetypes.plaintext" });
    const { type: originalType } = await db<PlatformDB>().selectFrom("system.fs_objects").select("type").where("id", "=", newFile.id).executeTakeFirstOrThrow();
    await db<PlatformDB>().updateTable("system.fs_objects").set({ type: typeRow.id }).where("id", "=", newFile.id).execute();
    return { file: newFile, typeId: typeRow.id, plainTextTypeId: originalType };
  });

  //Reading an object whose own type is unknown is a conflict, and the error names the type
  const objectResult = await api.get("/whfs/object", { params: { path: file.whfsPath, instances: "*" } });
  test.eq({
    status: 409,
    code: "unknown-type",
    error: `No such type: '#${typeId}' (type '${vanishedType}' is not defined by any siteprofile) (unknown-type)`
  }, objectResult.body);

  //Updating its file data needs its type, so that's a conflict, as the request itself is fine
  const conflictingPatch = await api.patch("/whfs/object", { instances: [{ whfsType: "platform:virtual.objectdata", data: { title: "Vanished", data: null } }] }, { params: { path: file.whfsPath } });
  test.assert(conflictingPatch.status === 409 && "code" in conflictingPatch.body);
  test.eqPartial({ code: "unknown-type", error: new RegExp(`type '${escapeRegExp(vanishedType)}' is not defined`) }, conflictingPatch.body);

  //Other updates still work, so such objects can be repaired through the API
  const repairPatch = await api.patch("/whfs/object", {
    instances: [
      { whfsType: "platform:virtual.objectdata", data: { title: "Vanished" } },
      { whfsType: "webhare_testsuite:global.generic_test_type", data: {} }
    ]
  }, { params: { path: file.whfsPath } });
  test.assert(repairPatch.status === 200, `Expected 200 when updating an object with an unknown type, got ${repairPatch.status}`);
  test.eq("Vanished", (await db<PlatformDB>().selectFrom("system.fs_objects").select("title").where("id", "=", file.id).executeTakeFirstOrThrow()).title);

  //Asking for an unknown instance type is a bad request, even if the object's own type is unknown too
  const badInstancePatch = await api.patch("/whfs/object", { instances: [{ whfsType: "webhare_testsuite:no-such-type", data: {} }] }, { params: { path: file.whfsPath } });
  test.assert(badInstancePatch.status === 400 && "code" in badInstancePatch.body);
  test.eqPartial({ code: "unknown-type", error: /No such type: 'webhare_testsuite:no-such-type'/ }, badInstancePatch.body);

  //An instance with an unknown type is skipped by listInstances
  await runInWork(async () => {
    await db<PlatformDB>().updateTable("system.fs_objects").set({ type: plainTextTypeId }).where("id", "=", file.id).execute();
    await db<PlatformDB>().insertInto("system.fs_instances").values({ fs_object: file.id, fs_type: typeId, workflow: false }).execute();
  });
  const instanceResult = await api.get("/whfs/object", { params: { path: file.whfsPath, instances: "*" } });
  test.assert(instanceResult.status === 200);
  test.eq(["platform:virtual.objectdata"], instanceResult.body.instances?.map(_ => _.whfsType)); //the generic_test_type set above only had defaults, so it isn't stored

  //Updating an object that has an instance of an unknown type just leaves that instance alone
  const otherInstancePatch = await api.patch("/whfs/object", { instances: [{ whfsType: "webhare_testsuite:global.generic_test_type", data: {} }] }, { params: { path: file.whfsPath } });
  test.assert(otherInstancePatch.status === 200, `Expected 200 when updating an object with an unknown instance, got ${otherInstancePatch.status}`);

  //Writing an unknown type is a bad request
  const patchResult = await api.patch("/whfs/object", { instances: [{ whfsType: vanishedType, data: {} }] }, { params: { path: file.whfsPath } });
  test.assert(patchResult.status === 400 && "code" in patchResult.body);
  test.eqPartial({ status: 400, code: "unknown-type", error: new RegExp(`No such type: '${escapeRegExp(vanishedType)}'`) }, patchResult.body);

  const postResult = await api.post("/whfs/object", { name: "vanished2.txt", type: vanishedType }, { params: { path: tmpFolder.whfsPath } });
  test.eqPartial({ status: 400, code: "unknown-type", error: `No such type: '${vanishedType}' (unknown-type)` }, postResult.body);
}

test.runTests([
  setup,
  testWHFSAPI,
  testWHFSFileData,
  testWHFSChildrenPaging,
  testWHFSUnknownTypes,
  testWHFSasMarge,
  testWHFSasHomer
]);
