import { AuthenticationSettings, importIntoWRDSchema, wrd, type WRDImportOptions, type WRDSchemaLike } from "@webhare/wrd";
import * as test from "@mod-webhare_testsuite/js/wts-backend";
import * as whdb from "@webhare/whdb";
import { createWRDTestSchema, testSchemaTag, type CustomExtensions } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import type { Combine, WRDInsertable, WRDUpdatable } from "@webhare/wrd/src/types";
import { buildRTD, IntExtLink, ResourceDescriptor } from "@webhare/services";
import { throwError } from "@webhare/std";
import type { WebHareBlob } from "@webhare/services";
import type { ExportedResource, ExportOptions } from "@webhare/services/src/descriptor";
import { buildInstance } from "@webhare/services/src/richdocument";
import { whconstant_whfsid_private, whconstant_whfsid_webharebackend } from "@mod-system/js/internal/webhareconstants";

type TestSchemaType = Combine<[WRDSchemaLike["wrd:testschema"], CustomExtensions]>;

const linkPrefix = "x-test-link::";
const filePrefix = "x-test://";

/** Export options that keep files outside the export and map WHFS links to `x-test-link::<id>`, and the import options
 * that reverse them. Both record what they were called for, so tests can check that every value went through them. */
function createExImportOptions() {
  const blobs = new Map<string, WebHareBlob>();
  const exported = { files: new Array<string>, links: new Array<number> };
  const imported = { files: new Array<string>, links: new Array<string> };

  const exportOptions: ExportOptions & { export: true } = {
    export: true,
    exportFile(file, info) {
      const hash = info.hash ?? throwError("Expected a hash");
      blobs.set(hash, file);
      exported.files.push(hash);
      return { fetch: `${filePrefix}${hash}`, size: file.size };
    },
    mapWhfsLink({ id }) {
      exported.links.push(id);
      return `${linkPrefix}${id}`;
    }
  };

  const importOptions: WRDImportOptions = {
    importFile(file) {
      const hash = "fetch" in file && file.fetch.startsWith(filePrefix) ? file.fetch.substring(filePrefix.length) : null;
      if (!hash)
        return undefined;
      imported.files.push(hash);
      return blobs.get(hash) ?? throwError(`Unknown blob ${hash}`);
    },
    unmapWhfsLink(path) {
      if (!path.startsWith(linkPrefix))
        return undefined;
      imported.links.push(path);
      return parseInt(path.substring(linkPrefix.length));
    }
  };

  return {
    exportOptions,
    importOptions,
    /** Returns (sorted) and clears the files and links the export options were called for */
    takeExported() {
      return { files: exported.files.splice(0).toSorted(), links: exported.links.splice(0).toSorted((a, b) => a - b).map(id => `${linkPrefix}${id}`) };
    },
    /** Returns (sorted) and clears the files and links the import options were called for */
    takeImported() {
      return { files: imported.files.splice(0).toSorted(), links: imported.links.splice(0).toSorted((a, b) => parseInt(a.substring(linkPrefix.length)) - parseInt(b.substring(linkPrefix.length))) };
    }
  };
}

/** Builds a rich text document and an instance that both link to the given WHFS object */
async function buildLinkingContent(target: number) {
  const unmapBuild = { unmapWhfsLink: () => target };
  return {
    rtd: await buildRTD([{ p: [{ text: "Linking RTD", link: { internalLink: "x-custom::rtdlink" } }] }], unmapBuild),
    instance: await buildInstance({ whfsType: "webhare_testsuite:global.generic_test_type", data: { myWhfsRef: "x-custom::instancelink" } }, unmapBuild)
  };
}

async function testExport() { //  tests
  const wrdschema = wrd<TestSchemaType>(testSchemaTag);

  await whdb.beginWork(); //change 0 - initial insert

  // TODO testframework should manage the beta test unit
  const testunitGuid = wrdschema.getNextGuid("whuserUnit");
  const testunit = await wrdschema.insert("whuserUnit", { wrdTitle: "Root unit", wrdTag: "TAG", wrdGuid: testunitGuid });

  const domain1value1 = await wrdschema.find("testDomain_1", { wrdTag: "TEST_DOMAINVALUE_1_1" }) ?? throwError("Domain value not found");
  const domain2value2 = await wrdschema.find("testDomain_2", { wrdTag: "TEST_DOMAINVALUE_2_2" }) ?? throwError("Domain value not found");
  const domain3value3 = await wrdschema.find("testDomain_2", { wrdTag: "TEST_DOMAINVALUE_2_3" }) ?? throwError("Domain value not found");
  const domain1value1guid = await wrdschema.getFields("testDomain_1", domain1value1, "wrdGuid");
  const domain2value2guid = await wrdschema.getFields("testDomain_2", domain2value2, "wrdGuid");
  const domain3value3guid = await wrdschema.getFields("testDomain_2", domain3value3, "wrdGuid");

  // Create a person with some testdata
  const testsitejs = await test.getTestSiteJS();
  const imgEditFile = await testsitejs.openFile("/testpages/imgeditfile.jpeg");
  const goldfishImg = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getImageMetadata: true, sourceFile: imgEditFile.id }); //TODO WRD API should not require us to getImageMetadata ourselves
  const testFileDoc = await ResourceDescriptor.from("EenDoc", { mediaType: "application/msword", fileName: "testfile.doc" });
  const nextWrdId = await wrdschema.getNextId("wrdPerson");
  const nextWrdGuid = wrdschema.getNextGuid("wrdPerson");
  const initialPersonData: WRDInsertable<TestSchemaType["wrdPerson"]> = {
    wrdGuid: nextWrdGuid,
    wrdFirstName: "John",
    wrdLastName: "Doe",
    wrdContactEmail: "other@example.com",
    whuserUnit: testunit,
    testSingleDomain: domain1value1,
    testMultipleDomain: [domain3value3, domain2value2],
    testArray: [{ testSingle: domain1value1 }],
    testFree: "Free field",
    testAddress: { country: "NL", street: "Teststreet", houseNumber: "15", zip: "1234 AB", city: "Testcity" },
    testEmail: "email@example.com",
    testFile: testFileDoc,
    testImage: goldfishImg,
    testEnumarray: ["enumarray1" as const, "enumarray2" as const],
    wrdauthAccountStatus: { status: "active" } as const,
    whuserPassword: AuthenticationSettings.fromPasswordHash("PLAIN:secret"),
    testPassword: AuthenticationSettings.import({
      version: 1,
      passwords: [{ hash: "PLAIN:old", validFrom: "2024-01-01T00:00:00.000Z" }, { hash: "PLAIN:new", validFrom: "2024-06-01T00:00:00.000Z" }],
      totp: {
        url: "otpauth://totp/test?secret=JBSWY3DPEHPK3PXP",
        backupCodes: [{ code: "USED0001", used: "2024-07-01T00:00:00.000Z" }, { code: "FREE0002", used: null }],
        locked: null
      }
    }),
    testlink: whconstant_whfsid_webharebackend,
    linkie: new IntExtLink(whconstant_whfsid_webharebackend, { append: "#suburl" }),
    richie: await buildRTD([
      { "h2": ["The Heading"] },
      {
        "widget": await buildInstance({
          whfsType: "http://www.webhare.net/xmlns/publisher/widgets/twocolumns",
          data: {
            rtdleft: await buildRTD([{ "p": ["Left column"] }]),
            rtdright: null
          }
        })
      }
    ]),
    testinstance: await buildInstance({
      whfsType: "http://www.webhare.net/xmlns/publisher/widgets/twocolumns",
      data: {
        rtdleft: [
          {
            widget: {
              whfsType: "http://www.webhare.net/xmlns/beta/embedblock1",
              data: {
                fsref: 10,
                styletitle: "Test style",
                id: "TestInstance-2"
              }
            }
          }
        ],
        rtdright: [{ items: [{ text: "Right column" }], tag: "p" }],
      }
    })
  };

  const testPersonId = await wrdschema.insert("wrdPerson", { ...initialPersonData, wrdId: nextWrdId });
  test.eq(nextWrdId, testPersonId);

  //try to reinsert, should throw
  await test.throws(/wrdId.*already exists/, () => wrdschema.insert("wrdPerson", { ...initialPersonData, wrdId: nextWrdId }));

  test.eq({
    wrdId: nextWrdId,
    wrdGuid: nextWrdGuid,
    whuserUnit: testunitGuid,
    testSingleDomain: domain1value1guid,
    testMultipleDomain: [domain3value3guid, domain2value2guid].toSorted(),
    testArray: [
      {
        testSingle: domain1value1guid, testArray2: [], testEmail: "", testImage: null, testInt: 0, testMultiple: [], testRTD: null, testFree: "", testSingleOther: null
      },
    ],
    testlink: "site::WebHare backend/",
    linkie: { internalLink: "site::WebHare backend/", append: "#suburl" },
    wrdType: "wrdPerson"
  }, await wrdschema.getFields("wrdPerson", testPersonId, ["wrdId", "wrdGuid", "whuserUnit", "testSingleDomain", "testMultipleDomain", "testArray", "testlink", "linkie", "wrdType"], { export: true }));

  test.eq({
    whuserPassword: { version: 1, passwords: [{ hash: "PLAIN:secret", validFrom: null }], totp: null },
    testPassword: {
      version: 1,
      passwords: [{ hash: "PLAIN:old", validFrom: "2024-01-01T00:00:00.000Z" }, { hash: "PLAIN:new", validFrom: "2024-06-01T00:00:00.000Z" }],
      totp: {
        url: "otpauth://totp/test?secret=JBSWY3DPEHPK3PXP",
        backupCodes: [{ code: "USED0001", used: "2024-07-01T00:00:00.000Z" }, { code: "FREE0002", used: null }],
        locked: null
      }
    }
  }, await wrdschema.getFields("wrdPerson", testPersonId, ["whuserPassword", "testPassword"], { export: true }));

  { //updating with an exported value should work, a non-AuthenticationSettings value should be rejected with a clear error
    const exportedPwd = await wrdschema.getFields("wrdPerson", testPersonId, "testPassword", { export: true });
    test.assert(exportedPwd);
    await wrdschema.update("wrdPerson", testPersonId, { testPassword: { ...exportedPwd, passwords: [{ hash: "PLAIN:changed", validFrom: null }] } as any });
    test.eq(true, await (await wrdschema.getFields("wrdPerson", testPersonId, "testPassword"))?.verifyPassword("changed"));
    await wrdschema.update("wrdPerson", testPersonId, { testPassword: exportedPwd as any });
    test.eq(true, await (await wrdschema.getFields("wrdPerson", testPersonId, "testPassword"))?.verifyPassword("new"));

    await test.throws(/Unsupported authentication settings version/, () => wrdschema.update("wrdPerson", testPersonId, { testPassword: {} as any }));
  }

  test.eq({
    testFile: {
      file: {
        base64: "RWVuRG9j" //base64 of EenDoc
      },
      fileName: "testfile.doc",
      mediaType: "application/msword",
      extension: '.doc',
      hash: "BhcncANlYsAInWd-DRO8_w94hPCpUzmgfKCwqOSBoAY",
    } satisfies ExportedResource,
    testImage: {
      file: {
        base64: /^iVBO/ //base64 of goudvis
      },
      fileName: "goudvis.png",
      mediaType: "image/png",
      extension: '.png',
      hash: "aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY",
      width: 385,
      height: 236,
      dominantColor: /^#.*/,
      sourceFile: `site::${testsitejs.name}/TestPages/imgeditfile.jpeg`
    }
  }, await wrdschema.getFields("wrdPerson", testPersonId, ["testFile", "testImage"], { export: true }));

  test.eq({
    richie: [
      { tag: 'h2', items: [{ text: 'The Heading' }] },
      {
        widget: {
          whfsType: 'http://www.webhare.net/xmlns/publisher/widgets/twocolumns',
          data: {
            rtdleft: [{ items: [{ text: "Left column" }], tag: "p" }],
          }
        }
      }
    ],
  }, await wrdschema.getFields("wrdPerson", testPersonId, ["richie"], { export: true }));

  test.eq({
    testinstance: test.expectInstanceExport("http://www.webhare.net/xmlns/publisher/widgets/twocolumns", {
      rtdleft: [
        {
          widget: test.expectInstanceExport("http://www.webhare.net/xmlns/beta/embedblock1", {
            fsref: "whfs::/webhare-private/",
            styletitle: "Test style",
            id: "TestInstance-2"
          })
        }
      ],
      rtdright: [{ items: [{ text: "Right column" }], tag: "p" }],
    })
  }, await wrdschema.getFields("wrdPerson", testPersonId, ["testinstance"], { export: true }));

  // Export options must reach the instances and RTDs nested inside an instance: the whfs link in the embedded widget must be mapped
  test.eq({
    testinstance: test.expectInstanceExport("http://www.webhare.net/xmlns/publisher/widgets/twocolumns", {
      rtdleft: [
        {
          widget: test.expectInstanceExport("http://www.webhare.net/xmlns/beta/embedblock1", {
            fsref: "x-custom::xmap",
            styletitle: "Test style",
            id: "TestInstance-2"
          })
        }
      ],
      rtdright: [{ items: [{ text: "Right column" }], tag: "p" }],
    })
  }, await wrdschema.getFields("wrdPerson", testPersonId, ["testinstance"], {
    export: true,
    mapWhfsLink({ whfsPath }) {
      test.eq("/webhare-private/", whfsPath);
      return "x-custom::xmap";
    }
  }));

  const attached = await wrdschema.insert("personattachment", {
    wrdLeftEntity: nextWrdId, attachfree: "text"
  });

  test.eq({
    wrdLeftEntity: nextWrdGuid
  }, await wrdschema.getFields("personattachment", attached, ["wrdLeftEntity"], { export: true }));

  const clonableAttributes = (await wrdschema.getType("wrdPerson").listAttributes()).
    filter(attr => !["wrdId", "wrdGuid", "wrdType", "wrdTitle", "wrdFullName"].includes(attr.tag)). //these are never clonable (TODO more metadata in listattributes to determine this)
    map(_ => _.tag);

  // const x:WRDInsertable<TestSchemaType["wrdPerson"]>;
  // x.whuserHiddenannouncements
  type ExportPersonType = Omit<WRDInsertable<TestSchemaType["wrdPerson"]>, "wrdId">;
  const exported: ExportPersonType = await wrdschema.getFields("wrdPerson", testPersonId, clonableAttributes as Array<keyof WRDInsertable<TestSchemaType["wrdPerson"]>>, { export: true });
  // console.dir(exported, { depth: s10, colors: true });
  exported.wrdContactEmail = "eximport@beta.webhare.net"; //change to satisfy unique constraint

  // ensure the export structure survives a JSON roundtrip, which ensures easier use in specified APIs. We shouldn't need Typed as we have sufficient attribute metadata
  const exportCleaned = JSON.parse(JSON.stringify(exported));
  test.eq(exportCleaned, exported);

  const importedId = await wrdschema.insert("wrdPerson", exportCleaned);
  const imported: ExportPersonType = await wrdschema.getFields("wrdPerson", importedId, clonableAttributes as Array<keyof WRDInsertable<TestSchemaType["wrdPerson"]>>, { export: true });
  test.eq(exported, imported);

  await whdb.commitWork();
}

async function testYAMLImport() {
  const wrdschema = wrd<TestSchemaType>(testSchemaTag);
  await whdb.beginWork();

  {
    const importRes = await importIntoWRDSchema(wrdschema, `
types:
  wrdPerson:
    entities:
    - wrdFirstName: "Jane"
      wrdLastName: "Smith"
      wrdContactEmail: "janesmith@beta.webhare.net"
      wrdauthAccountStatus: { status: "active" }
  `);

    test.eq(1, importRes.byType.wrdPerson.length);
    test.eq("Jane", await wrdschema.getFields("wrdPerson", importRes.byType.wrdPerson[0], "wrdFirstName"));
  }

  {
    const importRes = await importIntoWRDSchema(wrdschema, `
types:
  wrdPerson:
    defaults:
      wrdauthAccountStatus: { status: "active" }
      wrdLastName: "Smith"
    entities:
      jan:
        wrdTag: JANTJE
        wrdFirstName: "Jantje"
        wrdContactEmail: "jantjesmith@beta.webhare.net"
      pete:
        wrdGuid: 5fb962da-f620-43f9-85b7-5c8f8a115297
        wrdFirstName: "Pete"
        wrdContactEmail: "petesmith@beta.webhare.net"
  `);

    test.eq(2, importRes.byType.wrdPerson.length);
    test.eq("Pete", await wrdschema.getFields("wrdPerson", importRes.byType.wrdPerson[1], "wrdFirstName"));
    test.eq("Pete", await wrdschema.getFields("wrdPerson", importRes.byName.pete, "wrdFirstName"));
  }

  { //implied updates
    const importRes = await importIntoWRDSchema(wrdschema, `
types:
  wrdPerson:
    entities:
      - wrdGuid: 5fb962da-f620-43f9-85b7-5c8f8a115297 # pete
        wrdTag: PETE
        wrdLastName: "Peterson"
      - wrdTag: JANTJE
        wrdLastName: "Janssen"
  `);

    test.eq(2, importRes.byType.wrdPerson.length);
    test.eq({
      wrdGuid: "5fb962da-f620-43f9-85b7-5c8f8a115297",
      wrdTag: "PETE",
      wrdFirstName: "Pete",
      wrdLastName: "Peterson"
    }, await wrdschema.getFields("wrdPerson", importRes.byType.wrdPerson[0], ["wrdGuid", "wrdTag", "wrdFirstName", "wrdLastName"]));
    test.eq({
      wrdTag: "JANTJE",
      wrdFirstName: "Jantje",
      wrdLastName: "Janssen"
    }, await wrdschema.getFields("wrdPerson", importRes.byType.wrdPerson[1], ["wrdTag", "wrdFirstName", "wrdLastName"]));
  }

  //explicit upsert keys
  {
    const importRes = await importIntoWRDSchema(wrdschema, `
types:
  wrdPerson:
    keys: ["wrdLastName"]
    ifNew: ["whuserComment"]
    defaults:
      wrdauthAccountStatus: { status: "blocked", reason: "test" }
    entities:
    - wrdLastName: "Peterson"
      whuserComment: "this should not be set, as the entity already exists"
      wrdContactEmail: "pete2@beta.webhare.net"
    - wrdLastName: "Klaassen"
      whuserComment: "this should now be created!"
      wrdContactEmail: "klaas2@beta.webhare.net"
      `);

    test.eq(2, importRes.byType.wrdPerson.length);
    test.eq({
      wrdFirstName: "Pete",
      wrdLastName: "Peterson",
      wrdContactEmail: "pete2@beta.webhare.net",
      whuserComment: "",
      wrdauthAccountStatus: { status: "blocked", reason: "test" }
    }, await wrdschema.getFields("wrdPerson", importRes.byType.wrdPerson[0], ["wrdFirstName", "wrdLastName", "wrdContactEmail", "whuserComment", "wrdauthAccountStatus"]));
    test.eq({
      wrdFirstName: "",
      wrdLastName: "Klaassen",
      wrdContactEmail: "klaas2@beta.webhare.net",
      whuserComment: "this should now be created!"
    }, await wrdschema.getFields("wrdPerson", importRes.byType.wrdPerson[1], ["wrdFirstName", "wrdLastName", "wrdContactEmail", "whuserComment"]));
  }
  await whdb.commitWork();
}

async function testImportOptions() {
  const wrdschema = wrd<TestSchemaType>(testSchemaTag);
  const { exportOptions, importOptions, takeExported, takeImported } = createExImportOptions();

  ////////////////////////////////////////////////////////////////
  // STORY: a person with a value of every type that uses the export and import options is exported with them
  const testsitejs = await test.getTestSiteJS();
  const imgEditFile = await testsitejs.openFile("/testpages/imgeditfile.jpeg");
  const image = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getImageMetadata: true, getHash: true, sourceFile: imgEditFile.id });
  const doc = await ResourceDescriptor.from("EenDoc", { mediaType: "application/msword", fileName: "options.doc", getHash: true });
  const [docHash, imageHash] = [doc.hash ?? throwError("doc has no hash"), image.hash ?? throwError("image has no hash")];
  const { rtd, instance } = await buildLinkingContent(whconstant_whfsid_private);
  const optionFields = ["testFile", "testImage", "richie", "testinstance", "testlink", "linkie", "testDatetime"] as const;

  await whdb.beginWork();
  const unitGuid = wrdschema.getNextGuid("whuserUnit");
  const unit = await wrdschema.insert("whuserUnit", { wrdTitle: "Import options unit", wrdTag: "IMPORTOPTIONSUNIT", wrdGuid: unitGuid });
  const otherUnit = await wrdschema.insert("whuserUnit", { wrdTitle: "Other import options unit", wrdTag: "IMPORTOPTIONSOTHERUNIT" });
  const sourceId = await wrdschema.insert("wrdPerson", {
    whuserUnit: unit,
    wrdauthAccountStatus: { status: "active" },
    wrdLastName: "Source",
    wrdContactEmail: "options-source@beta.webhare.net",
    testFile: doc,
    testImage: image,
    richie: rtd,
    testinstance: instance,
    testlink: whconstant_whfsid_private,
    linkie: new IntExtLink(whconstant_whfsid_private, { append: "#options" }),
    testDatetime: Temporal.Instant.from("2024-05-06T07:08:09.123Z")
  });
  await whdb.commitWork();

  const exported = await wrdschema.getFields("wrdPerson", sourceId, optionFields, exportOptions);
  const exportedJSON = JSON.parse(JSON.stringify(exported));
  test.eq(exportedJSON, exported, "the export should be JSON safe");
  const privateLink = `${linkPrefix}${whconstant_whfsid_private}`;
  const sourceFileLink = `${linkPrefix}${imgEditFile.id}`;
  const expectExported = takeExported();
  test.eq([docHash, imageHash].toSorted(), expectExported.files);
  // the image's source file, the RTD link, the instance link, testlink and linkie
  test.eq([sourceFileLink, privateLink, privateLink, privateLink, privateLink].toSorted(), expectExported.links);

  const newPerson = (lastName: string) => ({ whuserUnit: unitGuid, wrdauthAccountStatus: { status: "active" } as const, wrdLastName: lastName, wrdContactEmail: `options-${lastName.toLowerCase()}@beta.webhare.net` });
  const getExported = async (id: number) => await wrdschema.getFields("wrdPerson", id, optionFields, exportOptions);
  const clearedFields = { testFile: null, testImage: null, richie: null, testinstance: null, testlink: null, linkie: null };

  await whdb.beginWork();

  ////////////////////////////////////////////////////////////////
  // STORY: without the import options, the exported files and mapped links can't be imported
  await test.throws(/External fetching of resources is not enabled/, () => wrdschema.insert("wrdPerson", { ...newPerson("NoFile"), testFile: exportedJSON.testFile }));
  await test.throws(/WHFS link unmapper is required/, () => wrdschema.insert("wrdPerson", { ...newPerson("NoLink"), testlink: exportedJSON.testlink }));

  ////////////////////////////////////////////////////////////////
  // STORY: insert with the import options restores every value
  const insertedId = await wrdschema.insert("wrdPerson", { ...newPerson("Inserted"), ...exportedJSON }, importOptions);
  test.eq(expectExported, takeImported(), "every exported file and link should have gone through the import options");
  test.eq(exported, await getExported(insertedId));
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: update with the import options
  await wrdschema.update("wrdPerson", insertedId, clearedFields);
  test.eq({ testFile: null, testlink: null }, await wrdschema.getFields("wrdPerson", insertedId, ["testFile", "testlink"]));
  await wrdschema.update("wrdPerson", insertedId, exportedJSON, importOptions);
  test.eq(expectExported, takeImported());
  test.eq(exported, await getExported(insertedId));
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: upsert with the import options, both when it creates and when it updates the entity
  const [upsertedId, upsertCreated] = await wrdschema.upsert("wrdPerson", { wrdContactEmail: "options-upserted@beta.webhare.net" }, exportedJSON, { ...importOptions, ifNew: newPerson("Upserted") });
  test.eq(true, upsertCreated);
  test.eq(expectExported, takeImported());
  test.eq(exported, await getExported(upsertedId));
  takeExported();

  await wrdschema.update("wrdPerson", upsertedId, clearedFields);
  const [upsertedAgainId, upsertCreatedAgain] = await wrdschema.upsert("wrdPerson", { wrdContactEmail: "options-upserted@beta.webhare.net" }, exportedJSON, { ...importOptions, ifNew: newPerson("Upserted") });
  test.eq([upsertedId, false], [upsertedAgainId, upsertCreatedAgain]);
  test.eq(expectExported, takeImported());
  test.eq(exported, await getExported(upsertedId));
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: sync with the import options creates the entities
  const syncRows = ["SyncedA", "SyncedB"].map(lastName => ({ ...newPerson(lastName), ...exportedJSON }));
  const firstSync = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", syncRows, importOptions);
  test.eq(2, firstSync.created.length);
  takeImported();
  for (const id of firstSync.created)
    test.eq(exported, await getExported(id));
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: a second sync of the same export sees no changes, and imports every row again
  const unchangedSync = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", syncRows, importOptions);
  test.eq({ created: [], updated: [], matched: firstSync.created }, { created: unchangedSync.created, updated: unchangedSync.updated, matched: unchangedSync.matched });
  const importedForSync = takeImported();
  test.eq({ files: [...expectExported.files, ...expectExported.files].toSorted(), links: [...expectExported.links, ...expectExported.links].toSorted() },
    { files: importedForSync.files.toSorted(), links: importedForSync.links.toSorted() });

  ////////////////////////////////////////////////////////////////
  // STORY: sync treats a member that is undefined as not set, instead of as a change or an error
  const undefinedSync = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", syncRows.map(row => ({ ...row, wrdFirstName: undefined, testArray: undefined })), importOptions);
  test.eq({ created: [], updated: [], matched: firstSync.created }, { created: undefinedSync.created, updated: undefinedSync.updated, matched: undefinedSync.matched });
  takeImported();

  //also for a row that creates a new entity
  const newUndefinedSync = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", [{ ...newPerson("UndefinedNew"), wrdFirstName: undefined, testArray: undefined }], importOptions);
  test.eq(1, newUndefinedSync.created.length);
  takeImported();

  ////////////////////////////////////////////////////////////////
  // STORY: sync calculates the hash of a file that doesn't have one, to see it's unchanged
  const unhashedFile = await ResourceDescriptor.from("EenDoc", { mediaType: "application/msword", fileName: "options.doc" });
  test.eq(null, unhashedFile.hash);
  const unhashedSync = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", syncRows.map(row => ({ ...row, testFile: unhashedFile })), importOptions);
  test.eq({ created: [], updated: [], matched: firstSync.created }, { created: unhashedSync.created, updated: unhashedSync.updated, matched: unhashedSync.matched });
  takeImported();

  ////////////////////////////////////////////////////////////////
  // STORY: sync compares an image without hash and image metadata as it would be stored
  const unscannedImage = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { sourceFile: imgEditFile.id });
  test.eq({ hash: null, width: null, height: null, dominantColor: null }, { hash: unscannedImage.hash, width: unscannedImage.width, height: unscannedImage.height, dominantColor: unscannedImage.dominantColor });
  const unscannedSync = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", syncRows.map(row => ({ ...row, testImage: unscannedImage })), importOptions);
  test.eq({ created: [], updated: [], matched: firstSync.created }, { created: unscannedSync.created, updated: unscannedSync.updated, matched: unscannedSync.matched });
  takeImported();

  ////////////////////////////////////////////////////////////////
  // STORY: sync sees a change to each type of value, and restores it
  const syncedId = firstSync.created[0];
  const changes: Array<WRDUpdatable<TestSchemaType["wrdPerson"]>> = [
    { testFile: await ResourceDescriptor.from("AnderDoc", { mediaType: "application/msword", fileName: "options.doc", getHash: true }) },
    { testImage: await ResourceDescriptor.fromResource("mod::system/web/tests/webhare.png", { getImageMetadata: true, getHash: true }) },
    { richie: await buildRTD([{ p: ["Changed text"] }]) },
    { testinstance: (await buildLinkingContent(whconstant_whfsid_webharebackend)).instance },
    { testlink: whconstant_whfsid_webharebackend },
    { linkie: new IntExtLink("https://www.example.net/") },
    { testDatetime: Temporal.Instant.from("2020-01-01T00:00:00Z") },
    { whuserUnit: otherUnit } //the sync rows refer to the unit by its GUID
  ];
  for (const change of changes) {
    const field = Object.keys(change)[0];
    await wrdschema.update("wrdPerson", syncedId, change);
    const changedSync = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", syncRows, importOptions);
    test.eq({ updated: [syncedId], matched: [firstSync.created[1]] }, { updated: changedSync.updated, matched: changedSync.matched }, `a changed ${field} should be seen as a change`);
    test.eq(exported, await getExported(syncedId), `sync should have restored ${field}`);
  }
  test.eq(unit, await wrdschema.getFields("wrdPerson", syncedId, "whuserUnit"));
  takeImported();
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: importIntoWRDSchema passes the import options on to its inserts and upserts
  const yamlRes = await importIntoWRDSchema(wrdschema, `
types:
  wrdPerson:
    defaults:
      whuserUnit: ${unitGuid}
      wrdauthAccountStatus: { status: "active" }
      testFile: ${JSON.stringify(exportedJSON.testFile)}
      testlink: ${JSON.stringify(exportedJSON.testlink)}
    entities:
      inserted:
        wrdLastName: "YAMLInserted"
        wrdContactEmail: "options-yamlinserted@beta.webhare.net"
      upserted:
        wrdTag: OPTIONSYAMLUPSERTED
        wrdLastName: "YAMLUpserted"
        wrdContactEmail: "options-yamlupserted@beta.webhare.net"
`, importOptions);
  test.eq({ files: [docHash, docHash], links: [privateLink, privateLink] }, takeImported());
  for (const id of [yamlRes.byName.inserted, yamlRes.byName.upserted])
    test.eq({ testFile: exported.testFile, testlink: exported.testlink }, await wrdschema.getFields("wrdPerson", id, ["testFile", "testlink"], exportOptions));

  await whdb.commitWork();
}

async function testArrayExportImport() {
  const wrdschema = wrd<TestSchemaType>(testSchemaTag);
  const { exportOptions, importOptions, takeExported, takeImported } = createExImportOptions();

  ////////////////////////////////////////////////////////////////
  // STORY: an array (with a nested array) holding every type that uses the export and import options
  const testsitejs = await test.getTestSiteJS();
  const imgEditFile = await testsitejs.openFile("/testpages/imgeditfile.jpeg");
  const image = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getImageMetadata: true, getHash: true, sourceFile: imgEditFile.id });
  const doc = await ResourceDescriptor.from("EenDoc", { mediaType: "application/msword", fileName: "arraytest.doc", getHash: true });
  const [docHash, imageHash] = [doc.hash ?? throwError("doc has no hash"), image.hash ?? throwError("image has no hash")];
  const { rtd, instance } = await buildLinkingContent(whconstant_whfsid_private);

  await whdb.beginWork();
  const unit = await wrdschema.insert("whuserUnit", { wrdTitle: "Array test unit", wrdTag: "ARRAYTESTUNIT", wrdGuid: wrdschema.getNextGuid("whuserUnit") });
  const newPerson = (lastName: string) => ({ whuserUnit: unit, wrdauthAccountStatus: { status: "active" } as const, wrdLastName: lastName, wrdContactEmail: `arrayoptions-${lastName.toLowerCase()}@beta.webhare.net` });
  const personId = await wrdschema.insert("wrdPerson", {
    ...newPerson("Source"),
    testExtArray: [{
      testFile: doc,
      testImage: image,
      testRTD: rtd,
      testLink: whconstant_whfsid_private,
      testIntExtLink: new IntExtLink(whconstant_whfsid_private, { append: "#arr" }),
      testInstance: instance,
      testInner: [{ testFile: doc, testLink: whconstant_whfsid_private }]
    }]
  });
  await whdb.commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: export: files go through exportFile, whfs links through mapWhfsLink, also inside the array and the nested array
  const exported = await wrdschema.getFields("wrdPerson", personId, ["testExtArray"], exportOptions);
  const privateLink = `${linkPrefix}${whconstant_whfsid_private}`;
  const row = exported.testExtArray[0];
  test.eq(privateLink, row.testLink);
  test.eq({ append: "#arr", internalLink: privateLink }, row.testIntExtLink);
  test.eq(privateLink, row.testInner?.[0]?.testLink);
  const expectExported = takeExported();
  // the array's file and image and the nested array's file
  test.eq([docHash, docHash, imageHash].toSorted(), expectExported.files);
  // the image's source file, the array's link, intextlink, RTD link and instance link, and the nested array's link
  test.eq([`${linkPrefix}${imgEditFile.id}`, privateLink, privateLink, privateLink, privateLink, privateLink].toSorted(), expectExported.links);

  const exportedArray: typeof exported.testExtArray = JSON.parse(JSON.stringify(exported.testExtArray));
  test.eq(exportedArray, exported.testExtArray, "the export should be JSON safe");

  await whdb.beginWork();
  ////////////////////////////////////////////////////////////////
  // STORY: without the import options, the exported files and mapped links in the array can't be imported
  await test.throws(/External fetching of resources is not enabled/, () => wrdschema.insert("wrdPerson", { ...newPerson("NoFile"), testExtArray: [{ testFile: exportedArray[0].testFile }] }));
  await test.throws(/WHFS link unmapper is required/, () => wrdschema.insert("wrdPerson", { ...newPerson("NoLink"), testExtArray: [{ testLink: exportedArray[0].testLink }] }));

  ////////////////////////////////////////////////////////////////
  // STORY: insert with the import options restores the array, including the nested array
  const copyId = await wrdschema.insert("wrdPerson", { ...newPerson("Copy"), testExtArray: exportedArray }, importOptions);
  test.eq(expectExported, takeImported(), "every exported file and link in the array should have gone through the import options");
  await whdb.commitWork();
  test.eq(exported.testExtArray, (await wrdschema.getFields("wrdPerson", copyId, ["testExtArray"], exportOptions)).testExtArray);
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: update with the import options
  await whdb.beginWork();
  await wrdschema.update("wrdPerson", copyId, { testExtArray: [] });
  test.eq([], (await wrdschema.getFields("wrdPerson", copyId, ["testExtArray"])).testExtArray);
  await wrdschema.update("wrdPerson", copyId, { testExtArray: exportedArray }, importOptions);
  test.eq(expectExported, takeImported());
  await whdb.commitWork();
  test.eq(exported.testExtArray, (await wrdschema.getFields("wrdPerson", copyId, ["testExtArray"], exportOptions)).testExtArray);
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: upsert with the import options
  await whdb.beginWork();
  await wrdschema.update("wrdPerson", copyId, { testExtArray: [] });
  const [upsertedId, upsertCreated] = await wrdschema.upsert("wrdPerson", { wrdContactEmail: "arrayoptions-copy@beta.webhare.net" }, { testExtArray: exportedArray }, { ...importOptions, ifNew: newPerson("Copy") });
  test.eq([copyId, false], [upsertedId, upsertCreated]);
  test.eq(expectExported, takeImported());
  await whdb.commitWork();
  test.eq(exported.testExtArray, (await wrdschema.getFields("wrdPerson", copyId, ["testExtArray"], exportOptions)).testExtArray);
  takeExported();

  ////////////////////////////////////////////////////////////////
  // STORY: sync with the import options
  await whdb.beginWork();
  const synced = await wrdschema.modify("wrdPerson").sync("wrdContactEmail", [{ ...newPerson("Synced"), testExtArray: exportedArray }], importOptions);
  test.eq(1, synced.created.length);
  test.eq(expectExported, takeImported());
  await whdb.commitWork();
  test.eq(exported.testExtArray, (await wrdschema.getFields("wrdPerson", synced.created[0], ["testExtArray"], exportOptions)).testExtArray);
}

test.runTests([
  //prep
  async () => void await createWRDTestSchema(),
  //basic exports to get typings right
  testExport,
  //exports and imports using export and import options, with every write API that accepts them
  testImportOptions,
  //exports and imports of options-aware attributes inside arrays
  testArrayExportImport,
  //YAML imports, useful for inline code and tests
  testYAMLImport,
]);
