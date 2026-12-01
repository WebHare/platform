import { AuthenticationSettings, importIntoWRDSchema, wrd, type WRDSchemaLike } from "@webhare/wrd";
import * as test from "@mod-webhare_testsuite/js/wts-backend";
import * as whdb from "@webhare/whdb";
import { createWRDTestSchema, testSchemaTag, type CustomExtensions } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import type { Combine, WRDInsertable } from "@webhare/wrd/src/types";
import { buildRTD, IntExtLink, ResourceDescriptor } from "@webhare/services";
import { throwError } from "@webhare/std";
import type { ExportedResource } from "@webhare/services/src/descriptor";
import { buildInstance } from "@webhare/services/src/richdocument";
import { whconstant_whfsid_webharebackend } from "@mod-system/js/internal/webhareconstants";

type TestSchemaType = Combine<[WRDSchemaLike["wrd:testschema"], CustomExtensions]>;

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

test.runTests([
  //prep
  async () => void await createWRDTestSchema(),
  //basic exports to get typings right
  testExport,
  //YAML imports, useful for inline code and tests
  testYAMLImport,
]);
