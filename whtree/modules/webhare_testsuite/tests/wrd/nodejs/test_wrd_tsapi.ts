import * as test from "@mod-webhare_testsuite/js/wts-backend";
import * as whdb from "@webhare/whdb";
import { createWRDTestSchema, getExtendedWRDSchema, getMetaWritableWRDSchema, testSchemaTag, type CustomExtensions, type CustomExtensionsModern } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import type { WRDAttributeTypeId, SelectionResultRow, IsRequired, WRDAttr, Combine, WRDTypeBaseSettingsModern, WRDBaseAttributeTypeId } from "@webhare/wrd/src/types";
import { AuthenticationSettings, describeEntity, listSchemas, openSchemaById, getSchemaSettings, updateSchemaSettings, type WRDInsertable, type WRDSchemaTypeOf, type WRDUpdatable, type WRDInsertType, type WRDUpdateType, wrd, type WRDSchemaLike, type AnySchemaType } from "@webhare/wrd";
import * as wrdsupport from "@webhare/wrd/src/wrdsupport";
import { buildRTD, ResourceDescriptor, toResourcePath, IntExtLink, type Instance } from "@webhare/services";
import { loadlib } from "@webhare/harescript/src/contextvm";
import { decodeWRDGuid, encodeWRDGuid } from "@webhare/wrd/src/wrdsupport";
import type { WRDSchemaType, WRDTypeMetadata } from "@webhare/wrd/src/schema";
import * as util from "node:util";
import type { AddressValue } from "@webhare/address";
import { generateRandomId, isValidUUID, compare, Money, pick, throwError, type ComparableType, isTemporalInstant } from "@webhare/std";
import type { PSPAddressFormat } from "@webhare/psp-base";
import { SettingsStorer } from "@webhare/wrd/src/entitysettings";
import { buildRTDFromHareScriptRTD, exportRTDToRawHTML, defaultDateTime, maxDateTime, type HareScriptRTD } from "@webhare/hscompat";
import { buildInstance } from "@webhare/services/src/richdocument";
import type { HSVMObject } from "@webhare/harescript";
import { whconstant_whfsid_webharebackend } from "@mod-system/js/internal/webhareconstants";
import { getDatabaseMonitorInfo } from "@webhare/whdb/src/management";

type TestschemaSchemaType = WRDSchemaLike["webhare_testsuite:testschema"];

function createTestTypeSyncWatchdog() {
  const startedAt = Date.now();
  let currentStage = "starting";
  const timeout = setTimeout(() => {
    const elapsedMs = Date.now() - startedAt;
    const stageAtTimeout = currentStage;
    console.error(`[testTypeSync] exceeded 15 seconds after ${elapsedMs}ms; stage: ${stageAtTimeout}`);
    console.dir({ stage: stageAtTimeout, elapsedMs, memoryUsage: process.memoryUsage() }, { depth: Infinity });
    void getDatabaseMonitorInfo()
      .then(info => console.dir(info, { depth: Infinity }))
      .catch(error => console.error("[testTypeSync] failed to collect database monitor info", error));
  }, 15_000);
  timeout.unref();

  return {
    setStage: (stage: string) => { currentStage = stage; },
    stop: () => clearTimeout(timeout)
  };
}

function cmp(a: unknown, condition: string, b: unknown) {
  if (condition === "in") {
    return (b as unknown[]).some(e => compare(a as ComparableType, e as ComparableType) === 0);
  }
  const cmpres = compare(a as ComparableType, b as ComparableType);
  switch (condition) {
    case "=": return cmpres === 0;
    case ">=": return cmpres >= 0;
    case "<=": return cmpres <= 0;
    case "<": return cmpres < 0;
    case ">": return cmpres > 0;
    case "!=": return cmpres !== 0;
  }
  return false;
}

function allPermutations<T>(arr: T[]): T[][] {
  if (arr.length === 0)
    return [[]];
  const result: T[][] = [];
  for (const perm of allPermutations(arr.slice(0, arr.length - 1))) {
    result.push(perm);
    result.push([arr[arr.length - 1], ...perm]);
  }
  return result;
}

async function testSupportAPI() {
  function testTag(hs: string, js: string) {
    test.eq(js, wrdsupport.tagToJS(hs));
    test.eq(hs, wrdsupport.tagToHS(js));
  }

  testTag("WRD_PERSON", "wrdPerson");
  testTag("TEST_DOMAIN_1", "testDomain_1"); //cannot safely convert _<nonalpha> so keep the snake
  test.throws(/may not start with an uppercase/, () => wrdsupport.tagToHS("Type"));
  test.throws(/Invalid JS WRD name/, () => wrdsupport.tagToHS("wrd_person")); //this looks likes a HS name passed where a JS name was expected

  //exceptions for standard wrd fields
  // testTag("WRD_CREATIONDATE", "wrdCreated");
  // testTag("WRD_LIMITDATE", "wrdClosed");
  // testTag("WRD_MODIFICATIONDATE", "wrdModified");
  testTag("WRD_DATEOFBIRTH", "wrdDateOfBirth");
  testTag("WRD_DATEOFDEATH", "wrdDateOfDeath");
  testTag("WRD_FIRSTNAME", "wrdFirstName");
  testTag("WRD_FIRSTNAMES", "wrdFirstNames");
  testTag("WRD_LASTNAME", "wrdLastName");
  testTag("WRD_FULLNAME", "wrdFullName");
  testTag("WRD_ORGNAME", "wrdOrgName");
  testTag("WRD_TITLES", "wrdTitles");
  testTag("WRD_TITLES_SUFFIX", "wrdTitlesSuffix");
  testTag("WRD_LEFTENTITY", "wrdLeftEntity");
  testTag("WRD_RIGHTENTITY", "wrdRightEntity");

  test.eq("0700400000004000a00000bea61ef00d", decodeWRDGuid("07004000-0000-4000-a000-00bea61ef00d").toString("hex"));
  test.eq("07004000-0000-4000-a000-00bea61ef00d", encodeWRDGuid(decodeWRDGuid("07004000-0000-4000-a000-00bea61ef00d")));

  test.eq(true, wrdsupport.isValidWRDTag("JUST_A_TAG"));
  test.eq(false, wrdsupport.isValidWRDTag("JUST-A-TAG"));
  test.eq(false, wrdsupport.isValidWRDTag("JUST A TAG"));
  test.eq(false, wrdsupport.isValidWRDTag("Just_a_tag"));
  test.eq(false, wrdsupport.isValidWRDTag("_"));
  test.eq(false, wrdsupport.isValidWRDTag("_ABC"));
  test.eq(false, wrdsupport.isValidWRDTag("ABC_"));
  test.eq(true, wrdsupport.isValidWRDTag("ABC1"));
  test.eq(false, wrdsupport.isValidWRDTag(" JUST_A_TAG "));
  test.eq(false, wrdsupport.isValidWRDTag("1"));
  test.eq(false, wrdsupport.isValidWRDTag("1A"));
  test.eq(true, wrdsupport.isValidWRDTag("A1"));
  test.eq(true, wrdsupport.isValidWRDTag("A"));
  test.eq(false, wrdsupport.isValidWRDTag("$A")); //explicitly reserve '$' for use for import cross-references

  test.assert(wrdsupport.isValidWRDTypeTag("wrdPerson"));
  test.assert(wrdsupport.isValidWRDTypeTag("wrdOrganization"));
  test.assert(!wrdsupport.isValidWRDTypeTag("$wrdOrganization"));
  test.assert(!wrdsupport.isValidWRDTypeTag("wrd.Person"));
  test.assert(!wrdsupport.isValidWRDTypeTag("WrdPerson"));
  test.assert(!wrdsupport.isValidWRDAttributeTag("$wrdOrganization"));
  test.assert(!wrdsupport.isValidWRDAttributeTag("should.not.have.dots"));
  test.assert(wrdsupport.isValidWRDAttributeTag("multilevel.may.have.dots", { allowMultiLevel: true }));

  test.assert(wrdsupport.isValidWRDTypeTag("maxlength0123456789012345678901234567890123456789012345678901234")); //exactly 64
  test.assert(!wrdsupport.isValidWRDTypeTag("maxlength01234567890123456789012345678901234567890123456789012345")); //exactly 65
  test.assert(!wrdsupport.isValidWRDTypeTag("maxLength01234567890123456789012345678901234567890123456789012345")); //exactly 64 but 65 in snakecase (Due to L in maxLength)

  test.assert(wrdsupport.isValidWRDAttributeTag("maxlength0123456789012345678901234567890123456789012345678901234")); //exactly 64
  test.assert(!wrdsupport.isValidWRDAttributeTag("maxlength01234567890123456789012345678901234567890123456789012345")); //exactly 65
  test.assert(!wrdsupport.isValidWRDAttributeTag("maxLength01234567890123456789012345678901234567890123456789012345")); //exactly 64 but 65 in snakecase (Due to L in maxLength)

  //address types should match not considering transitional nrDetail field (TODO which we can remove once all are WH5.6)
  test.typeAssert<test.Equals<AddressValue, Omit<PSPAddressFormat, "nrDetail">>>();
}

let nextId = 1;
async function generateIds(count: number) {
  const retval: number[] = [];
  while (count--)
    retval.push(nextId++);
  return retval;
}

async function testSettingsHelpers() {
  type MyTreeType = {
    title: string;
    attr: number;
    sub?: MyTreeType[];
    id?: number;
    parentsetting?: number | null;
  };
  const initialTree: MyTreeType[] = [
    {
      title: "Root",
      attr: 5,
      sub: [
        {
          title: "Sub1",
          attr: 8,
          sub: [
            {
              title: "Sub1.1",
              attr: 12,
              sub: []
            }
          ]
        }, {
          title: "Sub2",
          attr: 8,
        }
      ]
    }, {
      title: "Other",
      attr: 10
    }
  ];

  {
    const storer = new SettingsStorer(structuredClone(initialTree));
    test.eqPartial([
      { title: "Root" },
      { title: "Sub1" },
      { title: "Sub1.1" },
      { title: "Sub2" },
      { title: "Other" }
    ], storer.flattened);

    //Add ids and parents
    const alllocated = await storer.__addIdsAndParents(storer.flattened, generateIds);
    test.eq(5, alllocated.length);
    test.eqPartial([
      { id: 1, title: "Root", parentsetting: undefined },
      { id: 2, title: "Sub1", parentsetting: 1 },
      { id: 3, title: "Sub1.1", parentsetting: 2 },
      { id: 4, title: "Sub2", parentsetting: 1 },
      { id: 5, title: "Other", parentsetting: undefined }
    ], storer.flattened);
  }

  {
    const storer = new SettingsStorer(structuredClone(initialTree));

    //'Merge' with an earlier stored
    const earlierRows = [
      { id: 51, title: "Root", parentsetting: null, attr: 5 },
      { id: 55, title: "Else", parentsetting: null, attr: 10 },
    ];

    //Add ids and parents, reuse earlier IDs
    test.eq([51, 55], storer.reuseExistingSettings("parentsetting", "attr", earlierRows));
    test.eqPartial([
      { id: 51, title: "Root" },
      { id: undefined, title: "Sub1", parentsetting: 51 },
      { id: undefined, title: "Sub1.1", parentsetting: undefined },
      { id: undefined, title: "Sub2", parentsetting: 51 },
      { id: 55, title: "Other" },
    ], storer.flattened);

    test.eq([6, 7, 8], (await storer.__addIdsAndParents(storer.flattened, generateIds)));
    test.eqPartial([
      { id: 51, title: "Root" },
      { id: 6, title: "Sub1", parentsetting: 51 },
      { id: 7, title: "Sub1.1", parentsetting: 6 },
      { id: 8, title: "Sub2", parentsetting: 51 },
      { id: 55, title: "Other" },
    ], storer.flattened);
  }
}

interface TestRecordDataInterface {
  x: string;
}

type Extensions = {
  wrdPerson: {
    testJsonRequired: IsRequired<WRDAttr<typeof WRDAttributeTypeId.JSON, { type: { mixedCase: Array<number | string> } }>>;
  } & WRDTypeBaseSettingsModern;
};

async function testNewAPI() {
  //@ts-expect-error -- we want type to be explicit if you refer to an unknown schema:
  wrd("webhare_testsuite:unknownschema");

  //this should be fine:
  wrd<"*">("webhare_testsuite:unknownschema");

  //should be allowed to refer by name to a schemalike
  const x1 = wrd("wrd:testschema");
  void (x1);
  wrd<"wrd:testschema">("system:usermgmt") satisfies typeof x1;
  const x2 = wrd<"wrd:testschema">(testSchemaTag);
  void (x2);

  //wrd<"name"> should give the same schema type as wrd<WRDSchemaLike["name"]>
  test.typeAssert<test.Equals<typeof x1, typeof x2>>();

  //@ts-expect-error should not be able to select wrdOrdering from certificateProvider in modern API, only wrdOrder should work
  test.throws(/Cannot use legacy field.*wrdOrdering/, () => wrd("system:config").query("mailcorrection").select(["wrdOrdering"]));

  {
    await using work = await whdb.beginWork();
    const tempId = await wrd("system:config").insert("mailcorrection", { wrdTitle: "temo test", wrdOrder: 5 });
    test.eq(5, await wrd("system:config").getFields("mailcorrection", tempId, "wrdOrder"));

    await work.rollback();
  }

  const schema = wrd<Combine<[WRDSchemaLike["wrd:testschema"], CustomExtensionsModern, Extensions]>>(testSchemaTag, { writeMetadata: true });
  // FIXME: make this work:
  // wrd<Combine<["wrd:testschema", CustomExtensionsModern, Extensions]>>(testSchemaTag) satisfies typeof schema;

  const schemaById = await openSchemaById<AnySchemaType>(await schema.getId());

  //@ts-expect-error -- we want type to be explicit if you refer to an unknown schema:
  await openSchemaById(await schema.getId());

  test.assert(schemaById);
  test.eq(schema.tag, schemaById.tag);
  test.eq(null, await openSchemaById<AnySchemaType>(999999999));

  test.eqPartial([{ tag: "wrd:testschema", userManagement: false }], (await listSchemas()).filter(_ => _.tag === testSchemaTag));

  await whdb.beginWork();
  await schema.getType("wrdPerson").createAttribute("testDummy", { attributeType: "string" });
  test.assert(await schema.getType("wrdPerson").describeAttribute("testDummy"));
  await schema.getType("wrdPerson").deleteAttribute("testDummy");
  test.assert(!await schema.getType("wrdPerson").describeAttribute("testDummy"));

  // Renaming an attribute takes a JS (camelCase) tag
  await schema.getType("wrdPerson").createAttribute("testRenameMe", { attributeType: "string" });
  await test.throws(/Invalid attribute tag/, schema.getType("wrdPerson").updateAttribute("testRenameMe", { tag: "bad tag" }));
  await schema.getType("wrdPerson").updateAttribute("testRenameMe", { tag: "testRenamedAttr" });
  test.assert(!await schema.getType("wrdPerson").describeAttribute("testRenameMe"));
  test.eqPartial({ tag: "testRenamedAttr" }, await schema.getType("wrdPerson").describeAttribute("testRenamedAttr"));
  test.eqPartial({ tag: "testRenamedAttr" }, await wrd(testSchemaTag).getType("wrdPerson").describeAttribute("testRenamedAttr"));
  await schema.getType("wrdPerson").deleteAttribute("testRenamedAttr");
  test.eq(true, await schema.exists());
  test.eq(true, await schema.hasType("wrdPerson"));
  test.eq(false, await schema.hasType("WRDPERSON"));
  test.eq(false, await schema.hasType("WRD_PERSON"));
  test.eq(false, await schema.hasType("noSuchType"));

  // Ensure schemaById loads its schema data before testJsonRequired is added
  test.eq([], await schemaById.query("wrdPerson").select("wrdId").execute());

  await schema.getType("wrdPerson").createAttribute("testJsonRequired", { attributeType: "json", title: "JSON attribute", isRequired: true });

  //Verify WRD type helpers
  ({ wrdTitle: "Root unit", wrdTag: "TAG" }) satisfies WRDInsertable<WRDSchemaLike["wrd:testschema"]["whuserUnit"]>;
  ({ wrdTitle: "Root unit", wrdId: 15 }) satisfies WRDInsertable<WRDSchemaLike["wrd:testschema"]["whuserUnit"]>;
  ({ wrdTitle: "Root unit", wrdTag: "TAG" }) satisfies WRDUpdatable<WRDSchemaLike["wrd:testschema"]["whuserUnit"]>;

  //Verify there's a route from a schema object back to its type
  ({ wrdContactEmail: "pietje@beta.webhare.net" }) satisfies WRDUpdatable<WRDSchemaLike["wrd:testschema"]["wrdPerson"]>;
  ({ wrdContactEmail: "pietje@beta.webhare.net" }) satisfies WRDUpdatable<WRDSchemaTypeOf<typeof schema>["wrdPerson"]>;

  //@ts-expect-error Cannot update a wrdId
  ({ wrdTitle: "Root unit", wrdId: 15 }) satisfies WRDUpdatable<WRDSchemaLike["wrd:testschema"]["whuserUnit"]>;

  //Verify WRDInsertType/WRDUpdateType accept both a schema name and a schema object type
  test.typeAssert<test.Equals<WRDInsertType<"wrd:testschema", "whuserUnit">, WRDInsertable<WRDSchemaLike["wrd:testschema"]["whuserUnit"]>>>();
  test.typeAssert<test.Equals<WRDUpdateType<"wrd:testschema", "whuserUnit">, WRDUpdatable<WRDSchemaLike["wrd:testschema"]["whuserUnit"]>>>();
  test.typeAssert<test.Equals<WRDInsertType<WRDSchemaType<WRDSchemaLike["wrd:testschema"]>, "whuserUnit">, WRDInsertType<"wrd:testschema", "whuserUnit">>>();
  test.typeAssert<test.Equals<WRDUpdateType<WRDSchemaType<WRDSchemaLike["wrd:testschema"]>, "whuserUnit">, WRDUpdateType<"wrd:testschema", "whuserUnit">>>();
  ({ wrdTitle: "Root unit", wrdId: 15 }) satisfies WRDInsertType<"wrd:testschema", "whuserUnit">;
  ({ wrdContactEmail: "pietje@beta.webhare.net" }) satisfies WRDUpdateType<typeof schema, "wrdPerson">;
  //@ts-expect-error Cannot update a wrdId
  ({ wrdTitle: "Root unit", wrdId: 15 }) satisfies WRDUpdateType<"wrd:testschema", "whuserUnit">;
  //@ts-expect-error No such type
  ({}) satisfies WRDInsertType<"wrd:testschema", "noSuchType">;


  //Use WRD type helpers to verify enum generation
  ({ wrdTag: "TAG", enum1: "a" }) satisfies WRDInsertable<TestschemaSchemaType["testType"]>;
  ({ wrdTag: "TAG", enum2: "a" }) satisfies WRDInsertable<TestschemaSchemaType["testType"]>;
  ({ wrdTag: "TAG", enum2: "a:a" }) satisfies WRDInsertable<TestschemaSchemaType["testType"]>;
  ({ wrdTag: "TAG", enum2: "c:aaaaa" }) satisfies WRDInsertable<TestschemaSchemaType["testType"]>;

  //@ts-expect-error -- invalid value
  ({ wrdTag: "TAG", enum1: "d" }) satisfies WRDInsertable<TestschemaSchemaType["testType"]>;
  //@ts-expect-error -- invalid value
  ({ wrdTag: "TAG", enum1: "a:a" }) satisfies WRDInsertable<TestschemaSchemaType["testType"]>;

  //Ensure empty string wrdTags are fine:
  const unit_id = await schema.insert("whuserUnit", { wrdTitle: "Root unit", wrdTag: "" });
  const unit_guid = (await schema.getFields("whuserUnit", unit_id, ["wrdGuid"])).wrdGuid;
  await schema.update("whuserUnit", unit_id, { wrdTag: "TAG1" });
  await schema.update("whuserUnit", unit_id, { wrdTag: "" });
  await schema.update("whuserUnit", unit_id, { wrdTag: "TAG" });

  test.eq({
    schema: testSchemaTag,
    schemaId: await schema.getId(),
    type: "whuserUnit",
    typeId: (await schema.describeType("whuserUnit"))?.id ?? 0,
    wrdGuid: (await schema.getFields("whuserUnit", unit_id, ["wrdGuid"])).wrdGuid,
    wrdTag: "TAG"
  }, await describeEntity(unit_id));

  const sub_unit_id = await schema.insert("whuserUnit", { wrdTitle: "Sub unit", wrdTag: "SUBTAG", wrdLeftEntity: unit_id });
  const sub_unit_guid = (await schema.getFields("whuserUnit", sub_unit_id, ["wrdGuid"]))?.wrdGuid;

  test.eq(unit_id, await schema.search("whuserUnit", "wrdId", unit_id));
  test.eq(null, await schema.search("whuserUnit", "wrdId", -1));

  test.eq(unit_id, await schema.find("whuserUnit", { wrdId: unit_id }));
  test.eq(null, await schema.find("whuserUnit", { "wrdId": -1 }));

  // test searches for null in wrdLeftEntity
  test.eq([unit_id], await schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "=", null).execute());
  test.eq([sub_unit_id], await schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "!=", null).execute());
  test.eq([sub_unit_id], await schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "=", unit_guid).execute());
  test.eq([unit_id].sort(), (await schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "in", [null]).execute()).sort());
  test.eq([unit_id, sub_unit_id].sort(), (await schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "in", [null, unit_id]).execute()).sort());
  test.eq([sub_unit_id], (await schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "in", [unit_guid]).execute()).sort());

  // test executeRequireExactlyOne and executeRequireAtMostOne in simple queries
  test.eq(unit_id, await schema.query("whuserUnit").select("wrdId").where("wrdId", "=", unit_id).executeRequireExactlyOne());
  test.eq(sub_unit_id, await schema.query("whuserUnit").select("wrdId").where("wrdId", "=", sub_unit_guid).executeRequireExactlyOne());

  await test.throws(/exactly one/, schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "in", [null, unit_id]).executeRequireExactlyOne());
  await test.throws(/exactly one/, schema.query("whuserUnit").select("wrdId").match({ "wrdId": -1 }).executeRequireExactlyOne());
  test.eq(unit_id, await schema.query("whuserUnit").select("wrdId").where("wrdId", "=", unit_id).executeRequireAtMostOne());
  await test.throws(/at most one/, schema.query("whuserUnit").select("wrdId").where("wrdLeftEntity", "in", [null, unit_id]).executeRequireAtMostOne());
  test.eq(null, await schema.query("whuserUnit").select("wrdId").match({ "wrdId": -1 }).executeRequireAtMostOne());

  /* Verify that the Record type isn't constraining too much (it regressed no longer accepting interface types:
     'Type 'TestRecordDataInterface' is not assignable to type '{ [x: string]: IPCMarshallableData; }'.
      Index signature for type 'string' is missing in type 'TestRecordDataInterface'.'
  */
  const testrecorddata: TestRecordDataInterface = { x: "FourtyTwo" } as TestRecordDataInterface;

  const basePerson = { whuserUnit: unit_id, wrdauthAccountStatus: { status: "active" }, wrdCreated: Temporal.Instant.from("2026-01-01T00:00:00Z") } as const;

  const firstperson = await schema.insert("wrdPerson", { ...basePerson, wrdInitials: "F", wrdLastNamePrefix: "van de", wrdLastName: "lastname", wrdContactEmail: "first@beta.webhare.net", testJson: { mixedCase: [1, "yes!"], big: 4200420042n, date: new Date("2025-01-21T14:35:00Z") }, testJsonRequired: { mixedCase: [1, "yes!"] }, wrdGender: "male" });
  test.eq({ wrdLastNamePrefix: "van de" }, await schema.getFields("wrdPerson", firstperson, ["wrdLastNamePrefix"]));
  //@ts-expect-error -- TS should block wrdTitle
  test.eq({ wrdTitle: "F van de lastname" }, await schema.getFields("wrdPerson", firstperson, ["wrdTitle"]));
  test.eq({ wrdFullName: "F van de lastname" }, await schema.getFields("wrdPerson", firstperson, ["wrdFullName"]));

  await schema.update("wrdPerson", firstperson, { wrdInitials: "", wrdFirstNames: "Jan Pieter" });
  //@ts-expect-error -- TS should block wrdTitle
  test.eq({ wrdTitle: "Jan Pieter van de lastname" }, await schema.getFields("wrdPerson", firstperson, ["wrdTitle"]));
  test.eq({ wrdFullName: "Jan Pieter van de lastname" }, await schema.getFields("wrdPerson", firstperson, ["wrdFullName"]));

  await schema.update("wrdPerson", firstperson, { wrdFirstName: "first", wrdLastNamePrefix: "", wrdFirstNames: "" });
  //@ts-expect-error -- TS should block wrdTitle
  test.eq({ wrdTitle: "first lastname" }, await schema.getFields("wrdPerson", firstperson, ["wrdTitle"]));
  test.eq({ wrdFullName: "first lastname" }, await schema.getFields("wrdPerson", firstperson, ["wrdFullName"]));

  const randomData = generateRandomId("base64url", 4096);
  const secondPersonGuid = generateRandomId("uuidv4"); //verify we're allowed to set the guid
  const secondperson = await schema.insert("wrdPerson", { ...basePerson, wrdFirstName: "second", wrdLastName: "lastname2", wrdContactEmail: "second@beta.webhare.net", testRecord: testrecorddata as TestRecordDataInterface, testJsonRequired: { mixedCase: [randomData] }, wrdGuid: secondPersonGuid, wrdGender: "female" });

  const temporalNow = Temporal.Now.instant().round({ smallestUnit: "milliseconds" });
  const deletedperson = await schema.insert("wrdPerson", { ...basePerson, wrdFirstName: "deleted", wrdLastName: "lastname3", wrdContactEmail: "deleted@beta.webhare.net", testRecord: testrecorddata as TestRecordDataInterface, testJsonRequired: { mixedCase: [1, "yes!"] }, wrdClosed: temporalNow, wrdGender: "other" });
  test.eq({ wrdCreated: Temporal.Instant.from("2026-01-01T00:00:00Z"), wrdClosed: temporalNow }, await schema.getFields("wrdPerson", deletedperson, ["wrdCreated", "wrdClosed"], { historyMode: "all" }));

  //prevent creating WRD style guids
  await test.throws(/Invalid wrdGuid:/, schema.update("wrdPerson", secondperson, { wrdGuid: "badbadvalue" }));
  await test.throws(/Invalid wrdGuid:/, schema.update("wrdPerson", secondperson, { wrdGuid: "wrd:0123456789ABCDEF0123456789ABCDEF" }));
  const secondPersonGuid2 = generateRandomId("uuidv4"); //verify we're allowed to set the guid
  await schema.update("wrdPerson", secondperson, { wrdGuid: secondPersonGuid2 });
  test.eq(secondperson, await schema.find("wrdPerson", { wrdGuid: secondPersonGuid2 }));
  test.eq(null, await schema.find("wrdPerson", { wrdGuid: secondPersonGuid }));

  // find should throw when finding multiple matches
  await test.throws(/at most one/i, () => schema.find("wrdPerson", { whuserUnit: unit_id }));

  //Verify blocking of legacy field names
  for (const datefield of ["wrdCreationDate", "wrdLimitDate", "wrdModificationDate"] as const)
    //@ts-expect-error should prevent using legacy names too
    await test.throws(new RegExp(`Cannot use.*${datefield}.*use 'wrd.*'`), () => schema.query("wrdPerson").select(["wrdId", datefield]).execute());

  //Verify hscompat-protection of new TS API
  for (const datefield of ["wrdCreated", "wrdClosed", "wrdModified"] as const) {
    await test.throws(/Not allowed to use.*defaultDateTime /, () => schema.query("wrdPerson").select("wrdId").where(datefield, "=", defaultDateTime).execute());
    await test.throws(/Not allowed to use.*maxDateTime/, () => schema.query("wrdPerson").select("wrdId").where(datefield, "=", maxDateTime).execute());
  }

  //Verify whether moddate filtering actually works, it was broken pre WH5.8
  const personModDate = (await schema.getFields("wrdPerson", firstperson, "wrdModified"));
  test.eq([firstperson], await schema.query("wrdPerson").select("wrdId").
    where("wrdId", "=", firstperson).
    where("wrdModified", "=", personModDate).execute());
  test.eq([firstperson], await schema.query("wrdPerson").select("wrdId").
    where("wrdId", "=", firstperson).
    where("wrdModified", ">", new Date(personModDate.epochMilliseconds - 2)).
    where("wrdModified", "<", new Date(personModDate.epochMilliseconds + 2)).
    execute());

  await whdb.commitWork();

  const selectres = await schema
    .query("wrdPerson")
    .select(["wrdFirstName", "testJson", "testJsonRequired", "wrdGender"])
    .select({ lastname: "wrdLastName", id: "wrdId", guid: "wrdGuid" })
    .select({ name: { "first": "wrdFirstName", "last": "wrdLastName" } })
    .where("wrdFirstName", "=", "first")
    .execute();

  test.typeAssert<test.Equals<{ mixedCase: Array<number | string>; date?: Date; big?: bigint } | null, typeof selectres[number]["testJson"]>>();
  test.typeAssert<test.Equals<{ mixedCase: Array<number | string> }, typeof selectres[number]["testJsonRequired"]>>();

  test.eq([
    {
      wrdGender: "male",
      wrdFirstName: "first",
      lastname: "lastname",
      id: firstperson,
      testJson: { mixedCase: [1, "yes!"], big: 4200420042n, date: new Date("2025-01-21T14:35:00Z") },
      testJsonRequired: { mixedCase: [1, "yes!"] },
      name: { first: "first", last: "lastname" },
      guid: (guid: string) => isValidUUID(guid)
    }
  ], selectres);

  test.eq({ testJsonRequired: { mixedCase: [randomData] } }, await schema.getFields("wrdPerson", secondperson, ["testJsonRequired"]));

  //Test json field in HS
  await whdb.beginWork();
  await schema.update("wrdPerson", firstperson, { testJson: { mixedCase: [5], date: new Date("2025-11-04T12:03:01Z") } });
  const hsWrdSchema = await loadlib("mod::wrd/lib/api.whlib").OpenWRDSchema(testSchemaTag) as HSVMObject;
  const hsPersonType = await hsWrdSchema.GetType("WRD_PERSON") as HSVMObject;
  const hsPersonFields = await hsPersonType.GetEntityFields(firstperson, ["test_json", "test_json_required"]);
  test.eq({
    test_json: { mixed_case: [5], date: new Date("2025-11-04T12:03:01Z") },
    test_json_required: { mixed_case: [1, 'yes!'] }
  }, hsPersonFields);

  await hsPersonType.UpdateEntity(firstperson, { test_json: { mixed_case: ["AAA", 42] } });
  test.eq({ testJson: { mixedCase: ["AAA", 42] } }, await schema.getFields("wrdPerson", firstperson, ["testJson"]));
  await whdb.rollbackWork();

  // wait until schemaById also knows testJsonRequired
  await test.wait(async () => {
    try {
      await schemaById.query("wrdPerson").select(["testJsonRequired"]).where("wrdFirstName", "=", "first").execute();
      return true;
    } catch (e) { return false; }
  });

  test.eq(firstperson, await schema.search("wrdPerson", "wrdGuid", selectres[0].guid));
  test.eq(firstperson, await schema.search("wrdPerson", "wrdGuid", selectres[0].guid, { historyMode: "active" }));
  test.eq(firstperson, await schema.search("wrdPerson", "wrdGuid", selectres[0].guid, { historyMode: "unfiltered" }));
  test.eq(firstperson, await schema.search("wrdPerson", "wrdGender", "male"));
  test.eq(firstperson, await schema.search("wrdPerson", "wrdFirstName", "first"));
  //@ts-expect-error TS also detects incorrect enum spelling
  await test.throws(/Invalid.*MALE/, () => schema.search("wrdPerson", "wrdGender", "MALE"));
  //@ts-expect-error TS (currently?) doesn't know about ignoreAllowedValues
  test.eq(null, await schema.search("wrdPerson", "wrdGender", "MALE", { ignoreAllowedValues: true }));
  test.eq(null, await schema.search("wrdPerson", "wrdFirstName", "FIRST"));
  test.eq(secondperson, await schema.search("wrdPerson", "wrdGuid", secondPersonGuid2));
  test.eq(secondperson, await schema.search("wrdPerson", "wrdGender", "female"));
  test.eq(null, await schema.search("wrdPerson", "wrdGender", "other"));
  test.eq(deletedperson, await schema.search("wrdPerson", "wrdGender", "other", { historyMode: "all" }));
  test.eq(null, await schema.search("wrdPerson", "wrdGender", "other", { historyMode: "active" }));
  test.eq(deletedperson, await schema.search("wrdPerson", "wrdGender", "other", { historyMode: "unfiltered" }));

  test.eq(null, await schema.find("wrdPerson", { wrdGender: "other" }));
  test.eq(deletedperson, await schema.find("wrdPerson", { wrdGender: "other" }, { historyMode: "all" }));
  test.eq(null, await schema.find("wrdPerson", { wrdGender: "other" }, { historyMode: "active" }));
  test.eq(deletedperson, await schema.find("wrdPerson", { wrdGender: "other" }, { historyMode: "unfiltered" }));

  await whdb.beginWork();
  await schema.update("wrdPerson", secondperson, { wrdGender: null, testFree: "FrEE" });
  test.eq(secondperson, await schema.search("wrdPerson", "wrdGender", null));
  await whdb.commitWork();

  //Test search and matchcase
  test.eq(null, await schema.search("wrdPerson", "testFree", "free", { matchCase: true }));
  test.eq(secondperson, await schema.search("wrdPerson", "testFree", "free", { matchCase: false }));
  test.eq({ wrdId: secondperson }, await schema.query("wrdPerson").select(["wrdId"]).where("testFree", "=", "free", { matchCase: false }).executeRequireExactlyOne());

  // test a string longer than 264 chars (the max indexed length)
  await whdb.beginWork();
  await schema.update("wrdPerson", secondperson, { wrdGender: null, testFree: "FrEE".repeat(100) });
  await whdb.commitWork();
  test.eq(null, await schema.search("wrdPerson", "testFree", "free".repeat(100), { matchCase: true }));
  test.eq(secondperson, await schema.search("wrdPerson", "testFree", "free".repeat(100), { matchCase: false }));
  test.eq({ wrdId: secondperson }, await schema.query("wrdPerson").select(["wrdId"]).where("testFree", "=", "free".repeat(100), { matchCase: false }).executeRequireExactlyOne());

  //Test enrich and history modes
  test.eq([
    { wrdFirstName: "first", lastname: "lastname", id: firstperson, x1: 5 },
    { wrdFirstName: "first", lastname: "lastname", id: firstperson, x1: 15 },
  ],
    await schema.enrich(
      "wrdPerson", [
      { id: selectres[0].id, x1: 5 },
      { id: selectres[0].id, x1: 15 },
      { id: deletedperson, x1: 25 }
    ],
      "id",
      { wrdFirstName: "wrdFirstName", lastname: "wrdLastName" },
      { historyMode: "now" }));

  test.eq([
    { wrdFirstName: "first", lastname: "lastname", id: firstperson, x1: 5 },
    { wrdFirstName: "first", lastname: "lastname", id: firstperson, x1: 15 },
    { wrdFirstName: "", lastname: "", id: deletedperson, x1: 25 }
  ],
    await schema.enrich(
      "wrdPerson", [
      { id: selectres[0].id, x1: 5 },
      { id: selectres[0].id, x1: 15 },
      { id: deletedperson, x1: 25 }
    ],
      "id",
      { wrdFirstName: "wrdFirstName", lastname: "wrdLastName" },
      { allowMissing: true }));

  test.eq([
    { wrdFirstName: "first", lastname: "lastname", id: firstperson, x1: 5 },
    { wrdFirstName: "first", lastname: "lastname", id: firstperson, x1: 15 },
    { wrdFirstName: "deleted", lastname: "lastname3", id: deletedperson, x1: 25 }
  ],
    await schema.enrich(
      "wrdPerson", [
      { id: selectres[0].id, x1: 5 },
      { id: selectres[0].id, x1: 15 },
      { id: deletedperson, x1: 25 }
    ],
      "id",
      { wrdFirstName: "wrdFirstName", lastname: "wrdLastName" },
      { historyMode: "all" }));

  await test.throws(/No such wrdPerson #999999999/, schema.getFields("wrdPerson", 999_999_999, { wrdFirstName: "wrdFirstName", lastname: "wrdLastName" }));
  test.eq(null, await schema.getFields("wrdPerson", 999_999_999, { wrdFirstName: "wrdFirstName", lastname: "wrdLastName" }, { allowMissing: true }));
  test.eq({ wrdFirstName: "first", lastname: "lastname" }, await schema.getFields("wrdPerson", selectres[0].id, { wrdFirstName: "wrdFirstName", lastname: "wrdLastName" }));

  {
    const doubleEnrich = await schema
      .query("wrdPerson")
      .select(["wrdId"])
      .where("wrdId", "in", [firstperson, deletedperson])
      .historyMode("all") //allowd deletedperson to appear
      .enrich("wrdPerson", "wrdId", { wrdFirstName: "wrdFirstName" }) //but it'll be eliminated in this step
      .enrich("wrdPerson", "wrdId", { lastname: "wrdLastName", joinedId: "wrdId" })
      .execute();

    test.eq([{ wrdFirstName: "first", lastname: "lastname", wrdId: firstperson, joinedId: firstperson }], doubleEnrich);
    test.typeAssert<test.Equals<Array<{ wrdFirstName: string; lastname: string; wrdId: number; joinedId: number }>, typeof doubleEnrich>>();

    const doubleEnrichWithHistory = await schema
      .query("wrdPerson")
      .select(["wrdId"])
      .where("wrdId", "in", [firstperson, deletedperson])
      .historyMode("all")
      .enrich("wrdPerson", "wrdId", { wrdFirstName: "wrdFirstName" }, { historyMode: "all" })
      .enrich("wrdPerson", "wrdId", { lastname: "wrdLastName", joinedId: "wrdId" }, { allowMissing: true })
      .execute();

    test.eq([
      { wrdFirstName: "first", lastname: "lastname", wrdId: firstperson, joinedId: firstperson },
      { wrdFirstName: "deleted", lastname: "", wrdId: deletedperson, joinedId: null },
    ], doubleEnrichWithHistory.sort((a, b) => a.wrdId - b.wrdId));

    // TODO do we want this assert to work?  Rob thinks the union of the rightouterjoin types could be avoided
    //test.typeAssert<test.Equals<Array<{ wrdFirstName: string; lastname: string; wrdId: number; joinedId: number  }>, typeof doubleEnrichWithHistory>>();

    const doubleEnrichWithOuterJoin = await schema
      .query("wrdPerson")
      .select(["wrdId"])
      .where("wrdId", "=", firstperson)
      .enrich("wrdPerson", "wrdId", { wrdFirstName: "wrdFirstName" })
      .enrich("wrdPerson", "wrdId", { lastname: "wrdLastName", joinedId: "wrdId" }, { allowMissing: true })
      .execute();

    test.eq([{ wrdFirstName: "first", lastname: "lastname", wrdId: firstperson, joinedId: firstperson }], doubleEnrichWithOuterJoin);
    test.typeAssert<test.Equals<Array<
      { wrdFirstName: string; lastname: string; wrdId: number; joinedId: number } |
      { wrdFirstName: string; lastname: string; wrdId: number; joinedId: number | null }>, typeof doubleEnrichWithOuterJoin>>();
  }

  // test executeRequireExactlyOne and executeRequireAtMostOne in queries with enrichment
  {
    test.eq({ wrdId: firstperson, wrdFullName: "first lastname" }, await schema.query("wrdPerson").select(["wrdId"]).where("wrdId", "=", firstperson).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireExactlyOne());
    await test.throws(/exactly one/, schema.query("wrdPerson").select(["wrdId"]).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireExactlyOne());
    await test.throws(/exactly one/, schema.query("wrdPerson").select(["wrdId"]).where("wrdId", "=", null).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireExactlyOne());

    test.eq({ wrdId: firstperson, wrdFullName: "first lastname" }, await schema.query("wrdPerson").select(["wrdId"]).where("wrdId", "=", firstperson).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireAtMostOne());
    await test.throws(/exactly one/, schema.query("wrdPerson").select(["wrdId"]).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireExactlyOne());
    test.eq(null, await schema.query("wrdPerson").select(["wrdId"]).where("wrdId", "=", null).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireAtMostOne());
    test.eq(null, await schema.query("wrdPerson").select(["wrdId"]).where("wrdId", "in", [null]).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireAtMostOne());
    test.eq({ wrdId: firstperson, wrdFullName: "first lastname" }, await schema.query("wrdPerson").select(["wrdId"]).where("wrdId", "in", [null, firstperson]).enrich("wrdPerson", "wrdId", ["wrdFullName"]).executeRequireExactlyOne());
  }

  await whdb.beginWork();
  await test.throws(/cannot be deleted/, schema.close("whuserUnit", unit_id, { mode: "delete-denyreferred" }));
  await test.throws(/cannot be closed/, schema.close("whuserUnit", unit_id, { mode: "close-denyreferred" }));

  //Closing an already closed entity should not move its close date. Closing an entity that will be closed in the future should
  const pastClose = Temporal.Instant.from("2026-02-01T00:00:00Z"), futureClose = Temporal.Instant.from("2999-01-01T00:00:00Z");
  const closedUnitId = await schema.insert("whuserUnit", { wrdTitle: "Closed unit", wrdTag: "CLOSED_UNIT", wrdCreated: Temporal.Instant.from("2026-01-01T00:00:00Z"), wrdClosed: pastClose });
  const futureUnitId = await schema.insert("whuserUnit", { wrdTitle: "Future closed unit", wrdTag: "FUTURE_CLOSED_UNIT", wrdClosed: futureClose });
  await schema.close("whuserUnit", [closedUnitId, futureUnitId]);
  test.eq(pastClose, await schema.getFields("whuserUnit", closedUnitId, "wrdClosed", { historyMode: "all" }));
  test.assert(Temporal.Instant.compare(await schema.getFields("whuserUnit", futureUnitId, "wrdClosed", { historyMode: "all" }) ?? futureClose, futureClose) < 0);

  const unreferencedUnitId = await schema.insert("whuserUnit", { wrdTitle: "Unreferenced unit", wrdTag: "UNREFERENCED" });
  await schema.close("whuserUnit", [unit_id, unreferencedUnitId], { mode: "delete-closereferred" });
  test.assert((await schema.getFields("whuserUnit", unit_id, { wrdClosed: "wrdClosed" }, { historyMode: 'all' })).wrdClosed);
  await test.throws(/No such whuserUnit #[0-9]* in schema wrd:testschema/, schema.getFields("whuserUnit", unit_id, { wrdId: "wrdId" }, { historyMode: 'active' }));
  test.eqPartial({ wrdId: unit_id }, await schema.getFields("whuserUnit", unit_id, { wrdId: "wrdId" }, { historyMode: 'all' }));
  test.eq(null, await schema.getFields("whuserUnit", unreferencedUnitId, { wrdId: "wrdId" }, { historyMode: 'all', allowMissing: true }));
  await schema.close("whuserUnit", unit_id, { mode: "delete" });
  await test.throws(/No such whuserUnit #[0-9]* in schema wrd:testschema/, schema.getFields("whuserUnit", unit_id, { wrdClosed: "wrdClosed" }));
  test.eq(null, await schema.getFields("whuserUnit", unit_id, { wrdClosed: "wrdClosed" }, { allowMissing: true }));
  await test.throws(/No such whuserUnit #[0-9]* in schema wrd:testschema/, schema.getFields("whuserUnit", unit_id, { wrdId: "wrdId" }, { historyMode: 'all' }));

  await whdb.rollbackWork();

  await whdb.beginWork();
  await schema.delete("wrdPerson", firstperson);
  await whdb.commitWork();

  test.eq(null, await schema.search("wrdPerson", "wrdFirstName", "first"));

  const now = new Date();
  {
    const moddateBefore = (await schema.getFields("wrdPerson", secondperson, ["wrdModified"])).wrdModified;
    await whdb.beginWork();
    await schema.update("wrdPerson", secondperson, { wrdClosed: now });
    await whdb.commitWork();
    const moddateAfter = (await schema.getFields("wrdPerson", secondperson, ["wrdModified"], { historyMode: "all" })).wrdModified;
    test.assert(Temporal.Instant.compare(moddateBefore, moddateAfter) < 0, "Modification date should be updated after the change");
  }

  // wait 1 millisecond
  await new Promise(r => setTimeout(r, 1));
  test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").execute());
  test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode("all").execute());
  test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode("active").execute());
  test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode("unfiltered").execute());
  test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode("at", new Date(now.valueOf() - 1)).execute());
  test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode("at", now).execute());
  test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode({ mode: "at", when: now }).execute());
  test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode("range", now, new Date(now.valueOf() + 1)).execute());
  test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode("range", new Date(now.valueOf() - 1), now).execute());
  test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "second").historyMode({ mode: "range", start: new Date(now.valueOf() - 1), limit: now }).execute());

  // also test match, with multiple props
  test.eq([], await schema.query("wrdPerson").select("wrdId").match({ wrdFirstName: "second", wrdId: firstperson }).historyMode("all").execute());
  test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").match({ wrdFirstName: "second", wrdId: secondperson }).historyMode("all").execute());

  await whdb.beginWork();

  const domain1value1 = await schema.search("testDomain_1", "wrdTag", "TEST_DOMAINVALUE_1_1");
  const domain1value2 = await schema.find("testDomain_1", { wrdTag: "TEST_DOMAINVALUE_1_2" });

  test.assert(domain1value1);
  test.eq([domain1value1], await schema.query("testDomain_1").select("wrdId").where("wrdTag", "=", "TEST_DOMAINVALUE_1_1").execute());
  test.eq([{ wrdId: domain1value1, wrdOrder: 3 }], await schema.query("testDomain_1").select(["wrdId", "wrdOrder"]).where("wrdTag", "in", ["TEST_DOMAINVALUE_1_1"]).execute());
  await test.throws(/not.*0/, schema.insert("wrdPerson", { ...basePerson, testSingleDomain: 0, testJsonRequired: { mixedCase: [1, "yes!"] }, wrdContactEmail: "notzero@beta.webhare.net" }));
  const newperson = await schema.insert("wrdPerson", { ...basePerson, testSingleDomain: null, testEmail: "testWrdTsapi@beta.webhare.net", testJsonRequired: { mixedCase: [1, "yes!"] }, wrdContactEmail: "testWrdTsapi@beta.webhare.net", testInteger: 1 });

  test.eq([{ wrdId: newperson }], await schema.query("wrdPerson").select(["wrdId"]).where("testInteger", "=", 1).execute());
  test.eq([{ wrdId: newperson }], await schema.query("wrdPerson").select(["wrdId"]).where("testInteger", "!=", 0).execute());

  await test.throws(/Not.*0/, schema.query("wrdPerson").select("wrdId").where("testSingleDomain", "=", 0).execute());
  await test.throws(/Not.*0/, schema.query("wrdPerson").select("wrdId").where("testSingleDomain", "in", [0]).execute());
  test.eq([{ wrdId: newperson, testSingleDomain: null }], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "=", null).execute());
  test.eq([], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "!=", null).execute());
  test.eq([{ wrdId: newperson, testSingleDomain: null }], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "in", [null]).execute());
  test.eq([{ wrdId: newperson, testSingleDomain: null }], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "in", [1, null]).execute());
  test.eq(newperson, await schema.search("wrdPerson", "testSingleDomain", null));
  test.eq([{ wrdId: newperson, testSingleDomain: null }], await schema.enrich("wrdPerson", [{ wrdId: newperson }], "wrdId", ["testSingleDomain"]));

  const moddateBefore = (await schema.getFields("wrdPerson", newperson, ["wrdModified"])).wrdModified;
  await schema.update("wrdPerson", newperson, { whuserUnit: unit_id, testSingleDomain: domain1value1 });
  const moddateAfter = (await schema.getFields("wrdPerson", newperson, ["wrdModified"])).wrdModified;
  test.assert(Temporal.Instant.compare(moddateBefore, moddateAfter) < 0, "Modification date should be updated after the change");

  test.eq([], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "=", null).execute());
  test.eq([{ wrdId: newperson, testSingleDomain: domain1value1 }], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "=", domain1value1).execute());
  test.eq([{ wrdId: newperson, testSingleDomain: domain1value1 }], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "!=", null).execute());
  test.eq([{ wrdId: newperson, testSingleDomain: domain1value1 }], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "in", [null, domain1value1]).execute());
  test.eq(newperson, await schema.search("wrdPerson", "testSingleDomain", domain1value1));
  test.eq([{ wrdId: newperson, testSingleDomain: domain1value1 }], await schema.enrich("wrdPerson", [{ wrdId: newperson }], "wrdId", ["testSingleDomain"]));

  await schema.update("wrdPerson", newperson, { whuserUnit: unit_id, testSingleDomain: "TEST_DOMAINVALUE_1_2" }); //verify wrdTag is supported on input
  test.eq([{ wrdId: newperson, testSingleDomain: domain1value2 }], await schema.query("wrdPerson").select(["wrdId", "testSingleDomain"]).where("testSingleDomain", "=", domain1value2).execute());

  await schema.update("testDomain_1", domain1value1, { wrdOrder: 444 });
  test.eq({ wrdId: domain1value1, wrdOrder: 444 }, await schema.getFields("testDomain_1", domain1value1, ["wrdId", "wrdOrder"]));
  //@ts-expect-error TS knows there should be no wrdOrder
  await test.throws(/use 'wrdOrder' instead./, () => schema.getFields("testDomain_1", domain1value1, ["wrdOrdering"]));

  // verify File/Image fields (blob)
  //@ts-expect-error data:Buffer is no longer valid to avoid confusion between the 5.3 compat option and the 5.8 ExportedResource
  await test.throws(/use ResourceDescriptor instead of Buffer/, () => schema.update("wrdPerson", newperson, { testFile: { file: Buffer.from("Hey everybody") } }));
  await schema.update("wrdPerson", newperson, { testFile: await ResourceDescriptor.from("Hey everybody") });
  let file: ResourceDescriptor = (await schema.query("wrdPerson").select("testFile").where("wrdId", "=", newperson).execute())[0]!;
  test.eq("Hey everybody", await file.resource.text());

  test.eq('XwMO4BX9CoLbEUXw98kaTSw3Ut4S-HbEvWpHyBtJD1c', file.hash);
  test.eq('application/octet-stream', file.mediaType);
  test.eq(null, file.extension);
  test.eq(null, file.width);
  test.eq(null, file.height);
  test.eq(null, file.refPoint);
  test.eq(null, file.dominantColor); //FIXME not set?
  test.eq(null, file.fileName); //FIXME not set?

  // Set from a ResourceDescriptor
  await schema.update("wrdPerson", newperson, { testFile: await ResourceDescriptor.from(Buffer.from("Hey everybody")) });
  file = (await schema.query("wrdPerson").select("testFile").where("wrdId", "=", newperson).execute())[0]!;
  test.eq("Hey everybody", await file.resource.text());

  // Set from a ResourceDescriptor with an empty blob
  await schema.update("wrdPerson", newperson, { testFile: await ResourceDescriptor.from(Buffer.from("")) });
  file = (await schema.query("wrdPerson").select("testFile").where("wrdId", "=", newperson).execute())[0]!;
  test.eq("", await file.resource.text());

  await schema.update("wrdPerson", newperson, { testFile: await ResourceDescriptor.from("Hey everybody 2") });
  const filerec: ResourceDescriptor = (await schema.query("wrdPerson").select(["testFile"]).where("wrdId", "=", newperson).execute())[0].testFile!;
  test.eq('Hey everybody 2', await filerec.resource.text());
  test.eq('5q1Ql8lEa-yynDB7Gow5Oq4tj3aUhW_fUthcW-Fu0YM', filerec.hash);

  const goldfish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png");
  await schema.update("wrdPerson", newperson, { testFile: goldfish, testImage: goldfish }); //uploading non-image resource descriptor
  const { testFile: goldfishAsFile, testImage: goldfishAsImage } = (await schema.query("wrdPerson").select(["testFile", "testImage"]).where("wrdId", "=", newperson).execute())[0];
  test.eq('image/png', goldfishAsFile?.mediaType);
  test.eq('aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY', goldfishAsFile?.hash);
  test.eq('image/png', goldfishAsImage?.mediaType);
  test.eq('aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY', goldfishAsImage?.hash);
  test.eq(385, goldfishAsImage?.width);

  const goldfishImg = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getImageMetadata: true });
  await schema.update("wrdPerson", newperson, { testImage: goldfishImg });
  const { testImage: goldfishAsImage2 } = (await schema.query("wrdPerson").select(["testFile", "testImage"]).where("wrdId", "=", newperson).execute())[0];
  test.eq('image/png', goldfishAsImage2?.mediaType);
  test.eq('aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY', goldfishAsImage2?.hash);
  test.eq(385, goldfishAsImage2?.width);

  //if we give only partial metadata wrd should still add the rest
  const goldfishImg3 = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { mediaType: "image/png", fileName: "vis.png" });
  await schema.update("wrdPerson", newperson, { testImage: goldfishImg3 });
  const { testImage: goldfishAsImage3 } = (await schema.query("wrdPerson").select(["testFile", "testImage"]).where("wrdId", "=", newperson).execute())[0];
  test.eq('image/png', goldfishAsImage3?.mediaType);
  test.eq('aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY', goldfishAsImage3?.hash);
  test.eq(385, goldfishAsImage3?.width);

  {
    const snowbeagle = await (await test.getTestSiteJS()).openFile("photoalbum/snowbeagle.jpg");
    const snowbeagleImage = await snowbeagle.data?.clone({ sourceFile: snowbeagle.id });
    await schema.update("wrdPerson", newperson, { testFile: snowbeagle.data, testImage: snowbeagleImage });
    const { testFile: asFile, testImage: asImage } = (await schema.query("wrdPerson").select(["testFile", "testImage"]).where("wrdId", "=", newperson).execute())[0];
    test.eq('image/jpeg', asFile?.mediaType);
    test.eq(test.wellKnownHashes.snowbeagleJPG, asFile?.hash);
    test.eq(null, asFile?.sourceFile);
    test.eq('image/jpeg', asImage?.mediaType);
    test.eq(test.wellKnownHashes.snowbeagleJPG, asImage?.hash);
    test.eq(snowbeagle.id, asImage?.sourceFile);
  }

  const goldBlob = new ResourceDescriptor(goldfish.resource, { mediaType: "application/octet-stream" });
  const goldBlobImg = new ResourceDescriptor(goldfish.resource, { mediaType: "image/png" });
  await schema.update("wrdPerson", newperson, { testFile: goldBlob, testImage: goldBlobImg });
  const { testFile: goldBlobAsFile, testImage: goldBlobAsImage } = (await schema.query("wrdPerson").select(["testFile", "testImage"]).where("wrdId", "=", newperson).execute())[0];
  test.eq('image/png', goldBlobAsFile?.mediaType);
  test.eq('aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY', goldBlobAsFile?.hash);
  test.eq('image/png', goldBlobAsImage?.mediaType);
  test.eq('aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY', goldBlobAsImage?.hash);

  // Set the 'richie' rich document document through HareScript
  let testHTML = `<html><body><p class="normal">blabla</p></body></html>`;
  await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").SetTestRichDocumentField(testSchemaTag, newperson, testHTML);
  // Read the rich document in TypeScript
  let richdoc = (await schema.getFields("wrdPerson", newperson, ["richie"])).richie;
  test.eq(testHTML, await exportRTDToRawHTML(richdoc!));

  // Set the 'richie' rich document document through TypeScript
  testHTML = `<html><body><p class="normal">test</p></body></html>`;
  await schema.update("wrdPerson", newperson, { richie: await buildRTD([{ p: "test" }]) });
  // Read the rich document in HareScript
  richdoc = await buildRTDFromHareScriptRTD(await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").GetTestRichDocumentField(testSchemaTag, newperson) as HareScriptRTD);
  test.eq(testHTML, await exportRTDToRawHTML(richdoc!));
  // Read the rich document in TypeScript
  richdoc = (await schema.getFields("wrdPerson", newperson, ["richie"])).richie;
  test.eq(testHTML, await exportRTDToRawHTML(richdoc!));

  // Set the 'linkie' intextlink field through HareScript to an internal link
  await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").SetTestIntExtLinkField(testSchemaTag, newperson, { internallink: 1 });
  // Read the intextlink in TypeScript
  let linkInfo = (await schema.getFields("wrdPerson", newperson, ["linkie", "testlink"]));
  test.assert(linkInfo.linkie);
  test.eq(1, linkInfo.linkie.internalLink);
  test.eq(null, linkInfo.linkie.externalLink);
  test.eq("", linkInfo.linkie.append);
  test.eq(null, linkInfo.testlink);

  // Set the 'linkie' intextlink field through TypeScript to an internal link
  let testLink = new IntExtLink(whconstant_whfsid_webharebackend, { append: "?app=publisher" });
  await schema.update("wrdPerson", newperson, { linkie: testLink, testlink: whconstant_whfsid_webharebackend });
  // Read the intextlink in HareScript
  let hsLink = await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").GetTestIntExtLinkField(testSchemaTag, newperson) as { internallink: number; externallink: string; append: string } | null;
  test.assert(hsLink);
  test.eq(whconstant_whfsid_webharebackend, hsLink.internallink);
  test.eq("", hsLink.externallink);
  test.eq("?app=publisher", hsLink.append);
  // Read the intextlink in TypeScript
  linkInfo = (await schema.getFields("wrdPerson", newperson, ["linkie", "testlink"]));
  test.assert(linkInfo.linkie);
  test.eq(whconstant_whfsid_webharebackend, linkInfo.linkie.internalLink);
  test.eq(null, linkInfo.linkie.externalLink);
  test.eq("?app=publisher", linkInfo.linkie.append);
  test.eq(whconstant_whfsid_webharebackend, linkInfo.testlink);

  // Set the 'linkie' intextlink field through HareScript to an external link
  await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").SetTestIntExtLinkField(testSchemaTag, newperson, { externallink: "https://example.org/" });
  // Read the intextlink in TypeScript
  let tsLink = (await schema.getFields("wrdPerson", newperson, ["linkie"])).linkie;
  test.eq(null, tsLink!.internalLink);
  test.eq("https://example.org/", tsLink!.externalLink);
  test.eq(null, tsLink!.append);

  // Set the 'linkie' intextlink field through TypeScript to an external link
  testLink = new IntExtLink("https://webhare.dev/");
  await schema.update("wrdPerson", newperson, { linkie: testLink });
  // Read the intextlink in HareScript
  hsLink = await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").GetTestIntExtLinkField(testSchemaTag, newperson) as { internallink: number; externallink: string; append: string } | null;
  test.assert(hsLink);
  test.eq(0, hsLink.internallink);
  test.eq("https://webhare.dev/", hsLink.externallink);
  test.eq("", hsLink.append);
  // Read the intextlink in TypeScript
  tsLink = (await schema.getFields("wrdPerson", newperson, ["linkie"])).linkie;
  test.eq(null, tsLink!.internalLink);
  test.eq("https://webhare.dev/", tsLink!.externalLink);
  test.eq(null, tsLink!.append);

  // Set instance data through HS
  await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").SetTestInstanceField(testSchemaTag, newperson, {
    whfstype: "http://www.webhare.net/xmlns/beta/embedblock1",
    id: "TestInstance-1",
    fsref: 16
  });

  test.eq({
    testinstance: (instance: Instance | null) => instance?.whfsType === "http://www.webhare.net/xmlns/beta/embedblock1" && instance?.data.id === "TestInstance-1" && instance?.data.fsref === 16 && instance?.data.styletitle === "",
  }, (await schema.getFields("wrdPerson", newperson, ["testinstance"])));

  await schema.update("wrdPerson", newperson, {
    testinstance: await buildInstance({
      whfsType: "http://www.webhare.net/xmlns/beta/embedblock1",
      data: {
        fsref: 1,
        styletitle: "Test style",
        id: "TestInstance-2"
      }
    })
  });

  test.eq({
    testinstance: (instance: Instance | null) => instance?.whfsType === "http://www.webhare.net/xmlns/beta/embedblock1" && instance?.data.id === "TestInstance-2" && instance?.data.fsref === 1 && instance?.data.styletitle === "Test style",
  }, (await schema.getFields("wrdPerson", newperson, ["testinstance"])));

  test.eqPartial({ //need partial due to whfssettingid
    whfstype: "http://www.webhare.net/xmlns/beta/embedblock1",
    id: "TestInstance-2",
    fsref: 1,
    styletitle: "Test style"
  }, (await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").GetTestInstanceField(testSchemaTag, newperson)));

  // test array & nested record selectors
  {
    await schema.update("wrdPerson", newperson, {
      testArray: [
        {
          testArray2: [{ testInt2: 2 }],
        }
      ]
    });

    const arrayselectres = await schema
      .query("wrdPerson")
      .select({ a: ["wrdId", "testArray"], b: "wrdId", c: "testArray" })
      .where("wrdId", "=", newperson).execute();

    const expectArray = [
      {
        testArray2: [
          {
            testInt2: 2,
          }
        ],
        testEmail: "",
        testFree: "",
        testImage: null,
        testInt: 0,
        testMultiple: [],
        testSingle: null,
        testSingleOther: null,
        testRTD: null
      }
    ];

    test.eq([
      {
        a: {
          wrdId: newperson,
          testArray: expectArray
        },
        b: newperson,
        c: expectArray
      }
    ], arrayselectres);

    await schema.update("wrdPerson", newperson, {
      testArray: [
        {
          testArray2: [{ testInt2: 2 }],
          testRTD: await buildRTD([{ p: "test 2" }]),
        },
        {
          testImage: goldfishImg,
        }
      ]
    });

    const fields = await schema.getFields("wrdPerson", newperson, ["testArray"]);
    test.eqPartial({
      testArray: [
        {
          testArray2: [{ testInt2: 2 }],
          testRTD: (rtd: any) => rtd.blocks[0].items[0].text === "test 2",
          testImage: null,
        },
        {
          testImage: (img: any) => img.hash === "aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY",
          testRTD: null
        }
      ]
    }, fields);
  }

  const nottrue = false;
  if (nottrue) {
    // @ts-expect-error -- wrdLeftEntity and wrdRightEntity must be numbers
    await schema.insert("personorglink", { wrdLeftEntity: null, wrdRightEntity: null });
  }

  // STORY: test enum
  {
    await schema.update("wrdPerson", newperson, { testEnum: null, testEnumarray: [] });
    test.eq(null, await schema.getFields("wrdPerson", newperson, "testEnum"));
    test.eq([], await schema.getFields("wrdPerson", newperson, "testEnumarray"));
    test.eq([newperson], await schema.query("wrdPerson").select("wrdId").where("testEnum", "=", null).execute());
    test.eq([newperson], await schema.query("wrdPerson").select("wrdId").where("testEnum", "in", [null]).execute());
    await test.throws(/does not allow null /, schema.query("wrdPerson").select("wrdId").where("testEnum", "mentions", null).execute());
    await test.throws(/Value may not be empty /, schema.query("wrdPerson").select("wrdId").where("testEnum", "mentionsany", [null]).execute());

    await schema.update("wrdPerson", newperson, { testEnum: "enum1", testEnumarray: ["enumarray1", "enumarray2"] });
    test.eq("enum1", await schema.getFields("wrdPerson", newperson, "testEnum"));
    test.eq(["enumarray1", "enumarray2"], await schema.getFields("wrdPerson", newperson, "testEnumarray"));

    // @ts-expect-error -- TS detects the wrong value too
    await test.throws(/Invalid value.*wrong-enum-value/, () => schema.update("wrdPerson", newperson, { testEnum: "wrong-enum-value" }));
    // @ts-expect-error -- TS detects the wrong value too
    await test.throws(/Invalid value.*wrong-enum-value/, () => schema.update("wrdPerson", newperson, { testEnumarray: ["enumarray1", "wrong-enum-value"] }));
    // @ts-expect-error -- TS detects the wrong value too
    await test.throws(/Invalid value.*wrong-enum-value/, () => schema.query("wrdPerson").select("wrdId").where("testEnum", "=", "wrong-enum-value").execute());

    // @ts-expect-error -- TS detects the wrong value too
    await test.throws(/Invalid value.*wrong-enum-value/, () => schema.query("wrdPerson").select("wrdId").where("testEnumarray", "contains", "wrong-enum-value").execute());
    // @ts-expect-error -- TS detects the wrong value too
    await test.throws(/Invalid value.*wrong-enum-value/, () => schema.query("wrdPerson").select("wrdId").where("testEnumarray", "=", ["wrong-enum-value"]).execute());

    //update allowedvalues
    await (schema.getType("wrdPerson")).updateAttribute("testEnum", { allowedValues: ["enum1", "enum2", '*-????-?????'] });
    await (schema.getType("wrdPerson")).updateAttribute("testEnumarray", { allowedValues: ["enumarray1", "enumarray2", '*-????-?????'] });

    // @ts-expect-error -- TS cannot know about the type change (TODO this would be a good place to give an example on how to rebuild the schema type to match the new reality - we'd need a helper to build the Enum allowedValues?)
    await schema.update("wrdPerson", newperson, { testEnum: "wrong-enum-value", testEnumarray: ["enumarray2", "wrong-enum-value"] });

    const anyschema: WRDSchemaType<AnySchemaType> = schema as unknown as WRDSchemaType<AnySchemaType>; //Wonder why can't we cast directly anyway ?
    test.eq("wrong-enum-value", await anyschema.getFields("wrdPerson", newperson, "testEnum"));
    test.eq(["enumarray2", "wrong-enum-value"], await anyschema.getFields("wrdPerson", newperson, "testEnumarray"));

    await test.throws(/Invalid value.*wrong-enumX-value/, () => anyschema.update("wrdPerson", newperson, { testEnum: "wrong-enumX-value" }));
    await test.throws(/Invalid value.*wrong-enum-value!/, () => anyschema.update("wrdPerson", newperson, { testEnum: "wrong-enum-value!" }));
    await test.throws(/Invalid value.*wrong-enum-value!/, () => anyschema.update("wrdPerson", newperson, { testEnumarray: ["wrong-enum-value!"] }));
    await test.throws(/Invalid value.*wrong-\\tnum-value/, () => anyschema.update("wrdPerson", newperson, { testEnum: "wrong-\tnum-value" }), "No \ts even though a regex stricly allows it");
    await test.throws(/Invalid value.*"wrong-enum-valu "/, () => anyschema.update("wrdPerson", newperson, { testEnum: "wrong-enum-valu " }), "No spaces even though a regex stricly allows it");
  }

  // STORY: test statusrecord
  {
    await schema.update("wrdPerson", newperson, { testStatusrecord: null });
    test.eq(null, await schema.getFields("wrdPerson", newperson, "testStatusrecord"));
    await schema.update("wrdPerson", newperson, { testStatusrecord: { status: "ok", message: "message" } });
    test.eq({ status: "ok", message: "message" }, await schema.getFields("wrdPerson", newperson, "testStatusrecord"));

    //FIXME TS WRD should detect this error OR we should just deprecate and start to remove statusrecords
    // @ts-expect-error -- status must be in the list of allowed values
    await schema.update("wrdPerson", newperson, { testStatusrecord: { status: "wrong-enum-value" } });
    // @ts-expect-error -- type must conform to the specified type
    await schema.update("wrdPerson", newperson, { testStatusrecord: { status: "ok", misspelledMessage: "message" } });

    // @ts-expect-error -- TS detects the misspelling
    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("testStatusrecord", "!=", "misspelled", { ignoreAllowedValues: true }).executeRequireAtMostOne());
    test.eq(newperson, await schema.search("wrdPerson", "testStatusrecord", "ok"));
    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("testStatusrecord", "!=", "error").executeRequireAtMostOne());

    // Values of more than 4096 bytes can't be stored inline in rawdata and must roundtrip through a blob
    const bigMessage = "x".repeat(5000);
    await schema.update("wrdPerson", newperson, { testStatusrecord: { status: "ok", message: bigMessage } });
    test.eq({ status: "ok", message: bigMessage }, await schema.getFields("wrdPerson", newperson, "testStatusrecord"));
    await schema.update("wrdPerson", newperson, { testStatusrecord: { status: "ok", message: "message" } });
    test.eq({ status: "ok", message: "message" }, await schema.getFields("wrdPerson", newperson, "testStatusrecord"));
  }

  // STORY: wrdType exports as a tag, which must also work when used as a filter value
  {
    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("wrdType", "=", "wrdPerson").executeRequireAtMostOne());
    await test.throws(/No such type 'nosuchtype'/, () => schema.query("wrdPerson").select("wrdId").where("wrdType", "=", "nosuchtype").execute());
    test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("wrdType", "!=", "wrdPerson").execute(), "!= excludes the person's own type");
    // An unknown type exports as "#id", which must also be usable as a filter value (and matches nothing)
    test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdType", "=", "#999999").execute());
    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("wrdType", "in", ["wrdPerson", "#999999"]).executeRequireAtMostOne(), "in matches any of the listed types");
    test.eq([], await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("wrdType", "in", []).execute(), "an empty in matches nothing");
    await test.throws(/Invalid values \[0\] for filtering on wrdType/, () => schema.query("wrdPerson").select("wrdId").where("wrdType", "in", [0]).execute());

    // null, 0 and conditions other than =, != and in are rejected, by the types and at runtime
    // @ts-expect-error -- null is not a valid type
    await test.throws(/Invalid value null for filtering on wrdType/, () => schema.query("wrdPerson").select("wrdId").where("wrdType", "=", null).execute());
    await test.throws(/Invalid value 0 for filtering on wrdType/, () => schema.query("wrdPerson").select("wrdId").where("wrdType", "=", 0).execute());
    // @ts-expect-error -- only =, != and in are allowed
    await test.throws(/Condition "<" is not allowed for wrdType/, () => schema.query("wrdPerson").select("wrdId").where("wrdType", "<", "wrdPerson").execute());
  }

  // STORY: test url
  {
    const combinedSchema = wrd<Combine<[WRDSchemaLike["wrd:testschema"], CustomExtensionsModern, Extensions]>>(testSchemaTag);
    await test.throws(/Invalid URL/, () => combinedSchema.update("wrdPerson", newperson, { testUrl: ":https://beta.webhare.net" }));
    await combinedSchema.update("wrdPerson", newperson, { testUrl: "https://beta.webhare.net/met spatie" });
    test.eq("https://beta.webhare.net/met%20spatie", await combinedSchema.getFields("wrdPerson", newperson, "testUrl"));
  }

  // STORY: test address
  {
    await schema.update("wrdPerson", newperson, { testAddress: null });
    test.eq(null, await schema.getFields("wrdPerson", newperson, "testAddress"));
    await schema.update("wrdPerson", newperson, { testAddress: { street: "street", city: "city", houseNumber: "14", zip: "zip", country: "NL", state: "state" } });
    test.eq({ street: "street", city: "city", houseNumber: "14", zip: "zip", country: "NL", state: "state" }, await schema.getFields("wrdPerson", newperson, "testAddress"));
    // @ts-expect-error -- nr_detail is not allowed as key
    await test.throws(/nr_detail/, schema.update("wrdPerson", newperson, { testAddress: { street: "street", city: "city", nr_detail: "14", zip: "zip", country: "NL" } }));
    // @ts-expect-error -- housenumber (lowercase) is not allowed as key
    await test.throws(/housenumber/, schema.update("wrdPerson", newperson, { testAddress: { street: "street", city: "city", housenumber: "14", zip: "zip", country: "NL" } }));
    await test.throws(/2/, schema.update("wrdPerson", newperson, { testAddress: { street: "street", city: "city", houseNumber: "14", zip: "zip", country: "TOOLONG" } }));
    await test.throws(/uppercase/, schema.update("wrdPerson", newperson, { testAddress: { street: "street", city: "city", houseNumber: "14", zip: "zip", country: "nl" } }));

    test.eq({ test_address: { street: "street", city: "city", nr_detail: "14", zip: "zip", country: "NL", locationdetail: "", state: "state" } }, await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").GetWRDEntityFields(testSchemaTag, "WRD_PERSON", newperson, ["test_address"]));
    await await loadlib(toResourcePath(__dirname) + "/tsapi_support.whlib").UpdateWRDEntity(testSchemaTag, "WRD_PERSON", newperson, { test_address: { street: "street", city: "city", nr_detail: "15", zip: "zip", country: "NL", state: "state" } });
    test.eq({ street: "street", city: "city", houseNumber: "15", zip: "zip", country: "NL", state: "state" }, await schema.getFields("wrdPerson", newperson, "testAddress"));
  }

  // STORY: test huge arrays. these exceeded both parameter size (32K) and push(...) argument size limits
  {
    const bigArray = [];
    for (let i = 0; i < 99_999; ++i)
      bigArray.push({ testInt: i });
    await schema.update("wrdPerson", newperson, { testArray: bigArray });
    test.eqPartial(bigArray, (await schema.getFields("wrdPerson", newperson, ["testArray"])).testArray);
  }

  await whdb.commitWork();
}

async function testBaseTypes() {
  const schema = wrd<WRDSchemaLike["platform:basewrdschema"]>(testSchemaTag);//extendWith<SchemaUserAPIExtension>().extendWith<CustomExtensions>();
  const wrdSettingsEntity = await schema.search("wrdSettings", "wrdTag", "WRD_SETTINGS");
  test.assert(wrdSettingsEntity);
  test.eq({ "wrdGuid": "07004000-0000-4000-a000-00bea61ef00d" }, await schema.getFields("wrdSettings", wrdSettingsEntity, ["wrdGuid"]));

  const settings = await getSchemaSettings(schema, ["domainSecret"]);
  test.eq({ domainSecret: /^[-_0-9a-zA-Z]{44}$/ }, settings);

  await whdb.beginWork();
  await updateSchemaSettings(schema, { defaultSenderName: "Example sender" });
  await whdb.commitWork();

  test.eq({ domainSecret: settings.domainSecret, defaultSenderName: "Example sender" }, await getSchemaSettings(schema, ["domainSecret", "defaultSenderName"]));
}

async function testMetaData() {
  await whdb.beginWork();
  const sharedschema = wrd(testSchemaTag);
  test.assert(sharedschema === wrd(testSchemaTag), "wrd() should return a shared schema object");
  //@ts-expect-error -- metadata APIs are only available when opened with writeMetadata
  test.eq(undefined, sharedschema.createType);
  test.eq(false, await sharedschema.hasType("newType")); //loads the shared schema's cache

  const wrdschema = wrd(testSchemaTag, { writeMetadata: true });
  test.assert(wrdschema !== wrd(testSchemaTag, { writeMetadata: true }), "Writable schemas should not be shared");
  test.assert(wrdschema !== sharedschema);

  const newType = await wrdschema.createType("newType", { metaType: "object" });
  test.eq("newType", newType.tag);
  test.eq(true, await sharedschema.hasType("newType"), "Shared schema objects should see metadata changes immediately");
  await test.throws(/tag.*is not unique/, wrdschema.createType("newType", { metaType: "object" }));

  test.eqPartial({ metaType: "object" }, (await wrdschema.listTypes()).find(type => type.tag === "newType"));

  // Renaming a type takes a JS (camelCase) tag
  await test.throws(/Invalid type tag/, newType.updateMetadata({ tag: "bad tag" }));
  await newType.updateMetadata({ tag: "renamedType", title: "Renamed type", keepHistoryDays: 5 });
  test.eq(false, await sharedschema.hasType("newType"));
  test.eq(true, await sharedschema.hasType("renamedType"), "Shared schema objects should see type renames immediately");
  test.eqPartial({ tag: "renamedType", title: "Renamed type", keepHistoryDays: 5 }, await sharedschema.describeType("renamedType"));

  // Setting a parent type by tag
  const childType = await wrdschema.createType("childType", { metaType: "object" });
  await childType.updateMetadata({ parent: "renamedType" });
  test.eqPartial({ parent: "renamedType" }, await sharedschema.describeType("childType"));

  await whdb.rollbackWork();
}

async function testDates() {
  const schema = wrd<Combine<[WRDSchemaLike["wrd:testschema"], CustomExtensionsModern, Extensions]>>(testSchemaTag);

  //Verify Date/DateTime support
  await whdb.beginWork();
  const newperson = await schema.find("wrdPerson", { wrdContactEmail: "testWrdTsapi@beta.webhare.net" }) ?? throwError("Lost newperson");
  await test.throws(/Invalid value/, schema.update("wrdPerson", newperson, { testDatetime: "2024" }));
  await test.throws(/Invalid value/, schema.update("wrdPerson", newperson, { testDate: "2024" }));
  await schema.update("wrdPerson", newperson, { testDate: Temporal.PlainDate.from("2024-02-01"), testDatetime: Temporal.Instant.from("2024-02-01T12:12:12Z"), wrdDateOfBirth: Temporal.PlainDate.from("2024-02-06") });
  test.eq({ testDate: Temporal.PlainDate.from("2024-02-01"), testDatetime: Temporal.Instant.from("2024-02-01T12:12:12Z"), wrdDateOfBirth: Temporal.PlainDate.from("2024-02-06") }, await schema.getFields("wrdPerson", newperson, ["testDate", "testDatetime", "wrdDateOfBirth"]));
  test.eq({ testDate: "2024-02-01", testDatetime: "2024-02-01T12:12:12Z", wrdDateOfBirth: "2024-02-06" }, await schema.getFields("wrdPerson", newperson, ["testDate", "testDatetime", "wrdDateOfBirth"], { export: true }));

  await schema.update("wrdPerson", newperson, { testDate: Temporal.PlainDate.from("2024-03-01"), testDatetime: Temporal.Instant.from("2024-03-01T12:12:12.001Z"), wrdDateOfBirth: Temporal.PlainDate.from("2024-03-06") });
  test.eq({ testDate: "2024-03-01", testDatetime: "2024-03-01T12:12:12.001Z" }, await schema.getFields("wrdPerson", newperson, ["testDate", "testDatetime"], { export: true }));
  test.eq([{ wrdId: newperson }], await schema.query("wrdPerson").where("testDate", "in", [Temporal.PlainDate.from("2024-01-01"), Temporal.PlainDate.from("2024-03-01")]).select(["wrdId"]).execute());
  test.eq([{ wrdId: newperson }], await schema.query("wrdPerson").where("wrdDateOfBirth", "in", [Temporal.PlainDate.from("2024-03-04"), Temporal.PlainDate.from("2024-03-06")]).select(["wrdId"]).execute());

  await schema.update("wrdPerson", newperson, { testDate: null, testDatetime: null, wrdDateOfBirth: null });
  test.eq({ testDate: null, testDatetime: null, wrdDateOfBirth: null }, await schema.getFields("wrdPerson", newperson, ["testDate", "testDatetime", "wrdDateOfBirth"]));
  test.eq({ testDate: null, testDatetime: null, wrdDateOfBirth: null }, await schema.getFields("wrdPerson", newperson, ["testDate", "testDatetime", "wrdDateOfBirth"], { export: true }));

  await schema.update("wrdPerson", newperson, { testTime: Temporal.PlainTime.from("12:45:18") });
  test.eq({ testTime: Temporal.PlainTime.from("12:45:18") }, await schema.getFields("wrdPerson", newperson, ["testTime"]));
  test.eq([{ wrdId: newperson }], await schema.query("wrdPerson").where("testTime", "=", Temporal.PlainTime.from("12:45:18")).select(["wrdId"]).execute());
  test.eq([{ wrdId: newperson }], await schema.query("wrdPerson").where("testTime", "in", [Temporal.PlainTime.from("12:45:18"), Temporal.PlainTime.from("12:34:56")]).select(["wrdId"]).execute());
  test.eq([], await schema.query("wrdPerson").where("testTime", "in", [Temporal.PlainTime.from("12:34:56")]).select(["wrdId"]).execute());
  await schema.update("wrdPerson", newperson, { testTime: "12:34:56" });
  test.eq({ testTime: Temporal.PlainTime.from("12:34:56") }, await schema.getFields("wrdPerson", newperson, ["testTime"]));
  test.eq({ testTime: "12:34:56" }, await schema.getFields("wrdPerson", newperson, ["testTime"], { export: true }));
  await schema.update("wrdPerson", newperson, { testTime: null });
  test.eq({ testTime: null }, await schema.getFields("wrdPerson", newperson, ["testTime"]));
  test.eq({ testTime: null }, await schema.getFields("wrdPerson", newperson, ["testTime"], { export: true }));
  test.eq([{ wrdId: newperson }], await schema.query("wrdPerson").where("testTime", "in", [null]).select(["wrdId"]).execute());

  await whdb.commitWork();
}

async function testBadValues() {
  const schema = wrd<Combine<[WRDSchemaLike["wrd:testschema"], CustomExtensions, Extensions]>>(testSchemaTag);

  await whdb.beginWork();

  const unit_id = (await schema.find("whuserUnit", { wrdTag: "TAG" }))!;
  const testperson = await schema.insert("wrdPerson", { whuserUnit: unit_id, testJsonRequired: { mixedCase: [] }, wrdContactEmail: "testBadVals@beta.webhare.net", wrdauthAccountStatus: { status: "active" } });
  //NOTE: Prefer falsy values to detect too early elimination
  const testBads: Array<{
    field: string;
    badVals: unknown[];
  }> = [
      //FIXME test the full set of attributes
      { field: "wrdDateOfBirth", badVals: [false, 0, "", 0n, Symbol(), undefined, {}, new Date("")] },
      { field: "testDate", badVals: [false, 0, "", 0n, Symbol(), undefined, {}, new Date("")] },
      { field: "testDatetime", badVals: [false, 0, "", 0n, Symbol(), undefined, {}, new Date("")] },
    ];

  for (const step of testBads) {
    //we want to see at least the attribute name and the words 'invalid' and 'value' in an error:
    const failregex = new RegExp(`Invalid\\b.*\\bvalue\\b.*${step.field}`, "i");
    for (const badVal of step.badVals)
      await test.throws(failregex, schema.update("wrdPerson", testperson, { [step.field]: badVal }), `Expected ${step.field} to fail with ${badVal?.toString() ?? typeof badVal}`);
  }

  await whdb.rollbackWork();
}


async function testTSTypes() {
  const schema = await getExtendedWRDSchema();
  const testSchema = wrd("wrd:testschema");
  const unit_id = 0;
  const testrecorddata = null as any;

  const f = false;
  if (f) {
    // @ts-expect-error -- Should only allow string
    test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", ["a"]).execute());

    // @ts-expect-error -- Should only allow number array
    test.eq([secondperson], await schema.query("wrdPerson").select("wrdId").where("wrdId", "in", 6).execute());

    // @ts-expect-error -- Should give an error when inserting wrongly typed data
    await schema.insert("wrdPerson", { wrdFirstName: "second", wrdLastName: "lastname2", whuserUnit: unit_id, testRecord: testrecorddata as TestRecordDataInterface, testJsonRequired: { wrong: true } });

    // @ts-expect-error -- Not allowed to insert null into testJsonRequired
    await schema.insert("wrdPerson", { wrdFirstName: "second", wrdLastName: "lastname2", whuserUnit: unit_id, testRecord: testrecorddata as TestRecordDataInterface, testJsonRequired: null });

    // Test if wrdSettings.signingKeys[].privateKey has type `JSONWebKey`
    const settingid = await testSchema.search("wrdSettings", "wrdTag", "WRD_SETTINGS");
    if (settingid) {
      await testSchema.update("wrdSettings", settingid, {
        signingKeys: [{ availableSince: new Date, keyId: "key", privateKey: {} as JsonWebKey }]
      });
      await testSchema.insert("wrdSettings", {
        // @ts-expect-error -- Wrong type
        signingKeys: [{ availableSince: new Date, keyId: "key", privateKey: { wrong: true, x: 0 } }]
      });
      await testSchema.update("wrdSettings", settingid, {
        // @ts-expect-error -- Wrong type
        signingKeys: [{ availableSince: new Date, keyId: "key", privateKey: { wrong: true, x: 0 } }]
      });
      const signingKeys = await testSchema.getFields("wrdSettings", settingid, "signingKeys");
      void signingKeys;
      test.typeAssert<test.Equals<JsonWebKey, (typeof signingKeys & object)[0]["privateKey"]>>();
    }
  }
}

async function testOrgs() {
  const testSchema = wrd("wrd:testschema");
  await whdb.beginWork();
  const org1 = await testSchema.insert("wrdOrganization", { wrdOrgName: "org1" });
  test.eq(org1, await testSchema.search("wrdOrganization", "wrdOrgName", "org1"));
  test.eq(null, await testSchema.search("wrdOrganization", "wrdOrgName", "ORG1"));
  //@ts-expect-error -- wrdTitle is not an attribute of wrdOrganization
  test.eq(org1, await testSchema.search("wrdOrganization", "wrdTitle", "org1"));
  await whdb.commitWork();
}

async function testUpsert() {
  const testSchema = wrd("wrd:testschema");
  await whdb.beginWork();
  test.eq(2, (await testSchema.query("whuserUnit").select("wrdId").execute()).length);
  ///@ts-expect-error -- TS should also detect wrdTagXX being invalid
  await test.throws(/Cannot find attribute/, testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTagXX: "TAG" }, {}));

  const [firstUnitId, firstUnitIsNew] = await testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "FIRSTUNIT" }, {}, { ifNew: { wrdTitle: "Unit #1" } });
  test.assert(firstUnitIsNew);
  const [secondUnitId] = await testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "SECONDUNIT" }, {}, { ifNew: { wrdTitle: "Unit #2" } });
  test.eq(4, (await testSchema.query("whuserUnit").select("wrdId").execute()).length);
  test.assert(firstUnitId);
  test.assert(secondUnitId);
  test.eq("Unit #1", (await testSchema.getFields("whuserUnit", firstUnitId, ["wrdTitle"])).wrdTitle);

  let [firstUnitId2, firstUnitIsNew2] = await testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "FIRSTUNIT" }, {}, { ifNew: { wrdTitle: "Unit #1b" } });
  test.eq(firstUnitId, firstUnitId2);
  test.assert(!firstUnitIsNew2);
  test.eq("Unit #1", (await testSchema.getFields("whuserUnit", firstUnitId, ["wrdTitle"])).wrdTitle);

  // @ts-expect-error -- this is the old way of calling upsert, ensure compatibility for now
  [firstUnitId2, firstUnitIsNew2] = await testSchema.upsert("whuserUnit", ["wrdLeftEntity", "wrdTag"], { wrdLeftEntity: null, wrdTag: "FIRSTUNIT", wrdTitle: "Unit #1bx" }, { ifNew: { wrdTitle: "Unit #1b" } });
  test.eq("Unit #1bx", (await testSchema.getFields("whuserUnit", firstUnitId, ["wrdTitle"])).wrdTitle);

  await testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "FIRSTUNIT" }, { wrdTitle: "Unit #1b" });
  test.eq(4, (await testSchema.query("whuserUnit").select("wrdId").execute()).length);
  test.eq("Unit #1b", (await testSchema.getFields("whuserUnit", firstUnitId, ["wrdTitle"])).wrdTitle);

  await test.throws(/at most one is allowed/, testSchema.upsert("whuserUnit", {}, { wrdTitle: "Unit without key" }));

  await testSchema.update("whuserUnit", firstUnitId, { wrdClosed: new Date() });

  await test.throws(/requires.*historyMode/i, testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "FIRSTUNIT" }, { wrdClosed: null }, { ifNew: { wrdTitle: "Unit #1b" } }));

  let [recreateId, recreateIsNew] = await testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "FIRSTUNIT", }, { wrdClosed: null }, { ifNew: { wrdTitle: "Unit #1b" }, historyMode: "all" });
  test.eq(firstUnitId, recreateId);
  test.assert(!recreateIsNew);

  await testSchema.delete("whuserUnit", recreateId);
  ([recreateId, recreateIsNew] = await testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "FIRSTUNIT", }, { wrdClosed: null }, { ifNew: () => ({ wrdTitle: "Unit #1b" }), historyMode: "all" }));
  test.assert(recreateIsNew);
  test.eq("Unit #1b", await testSchema.getFields("whuserUnit", recreateId, "wrdTitle"));

  await testSchema.delete("whuserUnit", recreateId);
  ([recreateId, recreateIsNew] = await testSchema.upsert("whuserUnit", { wrdLeftEntity: null, wrdTag: "FIRSTUNIT", }, { wrdClosed: null }, { ifNew: async () => ({ wrdTitle: "Unit #1b" }), historyMode: "all" }));
  test.assert(recreateIsNew);
  test.eq("Unit #1b", await testSchema.getFields("whuserUnit", recreateId, "wrdTitle"));

  await whdb.commitWork();
}

async function testTypeSync() { //this is WRDType::ImportEntities
  const watchdog = createTestTypeSyncWatchdog();
  try {
    await testTypeSyncBody(watchdog.setStage);
  } finally {
    watchdog.stop();
  }
}

async function testTypeSyncBody(setStage: (stage: string) => void) { //this is WRDType::ImportEntities
  setStage("getExtendedWRDSchema");
  const schema = await getExtendedWRDSchema();

  async function getDomain1({ withClosed = false } = {}) {
    return (await schema.query("testDomain_1")
      .select(["wrdTag", "wrdTitle", "wrdCreated", "wrdModified", "wrdClosed"])
      .historyMode(withClosed ? "all" : "now")
      .execute())
      .sort((a, b) => a.wrdTag.localeCompare(b.wrdTag));
  }

  setStage("beginWork");
  await whdb.beginWork();

  setStage("read initial domain rows");
  test.eqPartial([
    { "wrdTag": "TEST_DOMAINVALUE_1_1", "wrdTitle": "Domain value 1.1" },
    { "wrdTag": "TEST_DOMAINVALUE_1_2", "wrdTitle": "Domain value 1.2" },
    { "wrdTag": "TEST_DOMAINVALUE_1_3", "wrdTitle": "Domain value 1.3" }
  ], await getDomain1({ withClosed: true }));

  setStage("read current domain entities");
  const oneinfo = await schema.getFields("testDomain_1", (await schema.search("testDomain_1", "wrdTag", "TEST_DOMAINVALUE_1_1"))!, ["wrdId", "wrdCreated"]);
  const twoinfo = await schema.getFields("testDomain_1", (await schema.search("testDomain_1", "wrdTag", "TEST_DOMAINVALUE_1_2"))!, ["wrdId", "wrdCreated"]);
  test.assert(isTemporalInstant(oneinfo.wrdCreated));

  const persons = (await schema.query("wrdPerson").select(["wrdId", "wrdContactEmail"]).historyMode("all").execute()).sort((a, b) => a.wrdContactEmail.localeCompare(b.wrdContactEmail));
  test.eq(3, persons.length);

  //Merge some new domain stuff!
  setStage("sync domain: create THREE");
  let result = await schema.modify("testDomain_1").sync("wrdTag", [{ wrdTag: "THREE" }]);
  test.eq(1, result.created.length);
  const threeId = result.created[0];

  //Should have been added, nothing should be gone
  test.eqPartial([
    { "wrdTag": "TEST_DOMAINVALUE_1_1", "wrdTitle": "Domain value 1.1" },
    { "wrdTag": "TEST_DOMAINVALUE_1_2", "wrdTitle": "Domain value 1.2" },
    { "wrdTag": "TEST_DOMAINVALUE_1_3", "wrdTitle": "Domain value 1.3" },
    { "wrdTag": "THREE", "wrdTitle": "" }
  ], await getDomain1());

  //A sync with dupe values should throw and *not* have any side effects!
  setStage("sync domain: reject duplicate input");
  await test.throws(/Duplicate/, schema.modify("testDomain_1").sync("wrdTag", [{ wrdTag: "FOUR" }, { wrdTag: "FIVE" }, { wrdTag: "FIVE" }], { unmatched: "delete" }));

  test.eqPartial([
    { "wrdTag": "TEST_DOMAINVALUE_1_1", "wrdTitle": "Domain value 1.1" },
    { "wrdTag": "TEST_DOMAINVALUE_1_2", "wrdTitle": "Domain value 1.2" },
    { "wrdTag": "TEST_DOMAINVALUE_1_3", "wrdTitle": "Domain value 1.3" },
    { "wrdTag": "THREE", "wrdTitle": "" }
  ], await getDomain1());

  //A sync with inconsistent row formats should still work
  setStage("sync domain: update partial rows");
  await schema.modify("testDomain_1").sync("wrdTag", [{ wrdTag: "TEST_DOMAINVALUE_1_1" }, { wrdTag: "TEST_DOMAINVALUE_1_2", wrdTitle: "Updated Domval" }]);

  test.eqPartial([
    { "wrdTag": "TEST_DOMAINVALUE_1_1", "wrdTitle": "Domain value 1.1" },
    { "wrdTag": "TEST_DOMAINVALUE_1_2", "wrdTitle": "Updated Domval" },
    { "wrdTag": "TEST_DOMAINVALUE_1_3", "wrdTitle": "Domain value 1.3" },
    { "wrdTag": "THREE", "wrdTitle": "" }
  ], await getDomain1());

  setStage("sync domain: reject invalid unmatched mode");
  //@ts-expect-error -- TS knows we can't do closeMode
  await test.throws(/Illegal delete mode 'typo'/, schema.modify("testDomain_1").sync("wrdTag", [{ wrdTag: "THREE", wrdTitle: "Third" }], { unmatched: "typo" }));

  //FIXME verify identical creation/mod/delete dates for all things happening in a single Import

  //Update the tag and close the rest
  setStage("sync domain: close unmatched rows");
  result = await schema.modify("testDomain_1").sync("wrdTag", [{ wrdTag: "THREE", wrdTitle: "Third" }], { unmatched: "close" });
  test.eq(3, result.unmatched.length);
  test.eq([threeId], result.updated);
  test.eq([], result.created);
  test.eq([], result.matched);

  test.eqPartial([{ "wrdTag": "THREE", "wrdTitle": "Third" }], await getDomain1());
  //Simply repeating the action shouldn't do anything
  setStage("sync domain: repeat close sync");
  result = await schema.modify("testDomain_1").sync("wrdTag", [{ wrdTag: "THREE", wrdTitle: "Third" }], { unmatched: "close" });
  test.eq([], result.unmatched);
  test.eq([], result.updated);
  test.eq([], result.created);
  test.eq([threeId], result.matched);

  //restore TWO to live
  setStage("sync domain: restore TWO");
  result = await schema.modify("testDomain_1").historyMode("all").sync("wrdTag", [{ wrdTag: "TEST_DOMAINVALUE_1_2", wrdTitle: "Zwei" }]);
  test.eq([twoinfo.wrdId], result.updated);
  test.eq([], result.created);
  test.eq([], result.matched);

  //should be same entity still
  test.eqPartial({ ...twoinfo, wrdTitle: "Zwei", wrdClosed: null }, await schema.getFields("testDomain_1", twoinfo.wrdId, ["wrdCreated", "wrdClosed", "wrdTitle", "wrdId"]));

  //restore ONE to live. don't do any other change to make sure a 'no change' optimization doesn't skip us
  setStage("sync domain: restore ONE");
  result = await schema.modify("testDomain_1").historyMode("all").sync("wrdTag", [{ wrdTag: "TEST_DOMAINVALUE_1_1" }]);
  test.eq([oneinfo.wrdId], result.updated);
  test.eqPartial({ ...oneinfo, wrdTitle: "Domain value 1.1", wrdClosed: null }, await schema.getFields("testDomain_1", oneinfo.wrdId, ["wrdCreated", "wrdClosed", "wrdTitle", "wrdId"]));

  //verify we still have three entries
  test.eqPartial([
    { "wrdTag": "TEST_DOMAINVALUE_1_1" },
    { "wrdTag": "TEST_DOMAINVALUE_1_2" },
    { "wrdTag": "THREE", "wrdTitle": "Third" },
  ], await getDomain1());

  //do another destructive delete, but apply a filter that will only apply to TWO and THREE
  setStage("sync domain: delete filtered unmatched rows");
  result = await schema.modify("testDomain_1").where("wrdTag", "like", "TEST_*").sync("wrdTag", [], { unmatched: "delete" });
  test.eqPartial([{ "wrdTag": "THREE", "wrdTitle": "Third" }], await getDomain1());

  //close three
  setStage("sync domain: close remaining row");
  result = await schema.modify("testDomain_1").sync("wrdTag", [], { unmatched: "close" });
  test.eq([threeId], result.unmatched);

  //without historyMode it would be invisible to deletion
  setStage("sync domain: delete-closereferred on live rows");
  result = await schema.modify("testDomain_1").sync("wrdTag", [], { unmatched: "delete-closereferred" });
  test.eq([], result.unmatched);
  test.eq([], result.matched);

  //with historyMode it is in scope for deletion
  setStage("sync domain: select all historical rows");
  result = await schema.modify("testDomain_1").historyMode({ mode: "all" }).sync("wrdTag", [], { unmatched: "keep" });
  test.eq(2, result.unmatched.length, "Deletes both threeid and the TEST_DOMAINVALUE_1_3 we had");

  setStage("sync domain: delete-closereferred on historical rows");
  result = await schema.modify("testDomain_1").historyMode("all").sync("wrdTag", [], { unmatched: "delete-closereferred" });
  test.eq(2, result.unmatched.length, "Deletes both threeid and the TEST_DOMAINVALUE_1_3 we had");
  test.assert(result.unmatched.includes(threeId));
  test.assert(! await schema.getFields("testDomain_1", threeId, ["wrdId"], { allowMissing: true }));

  // --- sync tests with wrdPerson ---

  setStage("find person unit");
  const firstUnitId = await schema.search("whuserUnit", "wrdTag", "FIRSTUNIT");
  test.assert(firstUnitId);
  const fixedFields = { testJsonRequired: { mixedCase: [1, "yes!"] }, whuserUnit: firstUnitId, wrdauthAccountStatus: { status: "active" } } as const;

  setStage("delete all historical WRD persons");
  await schema.delete("wrdPerson", await schema.query("wrdPerson").select("wrdId").historyMode("all").execute());

  setStage("sync first person row");
  result = await schema.modify("wrdPerson").sync("wrdContactEmail", [{ ...fixedFields, wrdContactEmail: "p.precies@example.net" }]);

  const pprecies = result.created[0];
  test.assert(pprecies);

  setStage("sync person array values");
  result = await schema.modify("wrdPerson").sync("wrdContactEmail", [
    {
      ...fixedFields,
      wrdContactEmail: "p.precies@example.net",
      testArray: [{ testEmail: "email1@example.net" }, { testEmail: "email2@example.net" }]
    }
  ]);
  test.eq([pprecies], result.updated);
  test.eqPartial([
    { testEmail: "email1@example.net" },
    { testEmail: "email2@example.net" }
  ], (await schema.getFields("wrdPerson", pprecies, ["testArray"])).testArray);

  // A no-op update shouldn't trigger an update
  setStage("sync unchanged person array values");
  result = await schema.modify("wrdPerson").sync("wrdContactEmail", [
    {
      ...fixedFields,
      wrdContactEmail: "p.precies@example.net",
      testArray: [{ testEmail: "email1@example.net", testFree: '' }, { testEmail: "email2@example.net" }]
    }
  ]);
  test.eq([pprecies], result.matched);

  // Test that arrays overwrite, unmentioned fields should go away
  setStage("sync replacement person array values");
  result = await schema.modify("wrdPerson").sync("wrdContactEmail", [
    {
      ...fixedFields,
      wrdContactEmail: "p.precies@example.net",
      testArray: [{ testEmail: "email2@example.net" }, { testFree: '' }]
    }
  ]);
  test.eq([pprecies], result.updated);
  test.eqPartial([
    { testEmail: "email2@example.net" },
    { testFree: '' }
  ], (await schema.getFields("wrdPerson", pprecies, ["testArray"])).testArray);

  setStage("sync person with empty input (keep unmatched)");
  result = await schema.modify("wrdPerson").sync("wrdContactEmail", []); //effectively a very inefficient way to count entities..
  test.eq(1, result.unmatched.length);

  setStage("close unmatched WRD persons");
  result = await schema.modify("wrdPerson").sync("wrdContactEmail", [], { unmatched: "close" });
  test.eq(1, result.unmatched.length);
  test.eq([], await schema.query("wrdPerson").select("wrdId").execute());

  setStage("rollback test transaction");
  await whdb.rollbackWork();
}

/** sync() compares the incoming values with the current ones per attribute type: only real changes are written */
async function testSyncCompareValues() {
  const schema = await getExtendedWRDSchema();
  await whdb.beginWork();
  await schema.delete("wrdPerson", await schema.query("wrdPerson").select("wrdId").historyMode("all").execute());

  const firstUnitId = await schema.search("whuserUnit", "wrdTag", "FIRSTUNIT") ?? throwError("FIRSTUNIT not found");
  const [domain1, domain2, domain3] = await Promise.all(["TEST_DOMAINVALUE_2_1", "TEST_DOMAINVALUE_2_2", "TEST_DOMAINVALUE_2_3"].map(async tag => await schema.search("testDomain_2", "wrdTag", tag) ?? throwError(`${tag} not found`)));
  const fixedFields = { testJsonRequired: { mixedCase: [1, "yes!"] }, whuserUnit: firstUnitId, wrdauthAccountStatus: { status: "active" }, wrdContactEmail: "compare@example.net" } as const;
  const sync = (row: object) => schema.modify("wrdPerson").sync("wrdContactEmail", [{ ...fixedFields, ...row }]);

  ////////////////////////////////////////////////////////////////
  // STORY: the same values in another form count as unchanged
  const initial = {
    testMultipleDomain: [domain2, domain3],
    testEnumarray: ["enumarray1" as const],
    testMoney: new Money("1.50"),
    testInteger64: 12345678901234n,
    testPassword: AuthenticationSettings.fromPasswordHash("PLAIN:secret"),
    testDate: Temporal.PlainDate.from("2024-01-02"),
    testDatetime: Temporal.Instant.from("2024-01-02T03:04:05Z"),
    testArray: [{ testEmail: "a@example.net" }]
  };
  const personId = (await sync(initial)).created[0];
  test.assert(personId);

  const sameValues = {
    testMultipleDomain: [domain3, domain2, domain3], //order and duplicates don't matter, they're stored sorted and deduplicated
    testEnumarray: ["enumarray1" as const],
    testMoney: "1.5",
    testInteger64: "12345678901234",
    testPassword: AuthenticationSettings.fromPasswordHash("PLAIN:secret"),
    testDate: "2024-01-02",
    testDatetime: "2024-01-02T03:04:05Z",
    testArray: [{ testEmail: "a@example.net", testFree: "", testInt: 0, testSingle: null }] //members left out equal their default
  };
  for (const [field, value] of Object.entries(sameValues))
    test.eq({ updated: [], matched: [personId] }, pick(await sync({ [field]: value }), ["updated", "matched"]), `${field} should be unchanged`);

  ////////////////////////////////////////////////////////////////
  // STORY: a changed value is detected and written, also when an array keeps its length
  const changes = {
    testMultipleDomain: [domain1, domain3],
    testEnumarray: ["enumarray2" as const],
    testMoney: new Money("2.50"),
    testInteger64: 12345678901235n,
    testPassword: AuthenticationSettings.fromPasswordHash("PLAIN:other"),
    testDate: Temporal.PlainDate.from("2024-01-03"),
    testDatetime: Temporal.Instant.from("2024-01-02T03:04:06Z"),
    testArray: [{ testEmail: "b@example.net" }]
  };
  for (const [field, value] of Object.entries(changes)) {
    test.eq({ updated: [personId], matched: [] }, pick(await sync({ [field]: value }), ["updated", "matched"]), `${field} should be changed`);
    test.eq({ updated: [], matched: [personId] }, pick(await sync({ [field]: value }), ["updated", "matched"]), `${field} should now be unchanged`);
  }
  test.eqPartial({
    testMultipleDomain: [domain1, domain3],
    testEnumarray: ["enumarray2"],
    testMoney: new Money("2.50"),
    testInteger64: 12345678901235n,
    testDate: Temporal.PlainDate.from("2024-01-03"),
    testDatetime: Temporal.Instant.from("2024-01-02T03:04:06Z"),
    testArray: [{ testEmail: "b@example.net" }]
  }, await schema.getFields("wrdPerson", personId, ["testMultipleDomain", "testEnumarray", "testMoney", "testInteger64", "testDate", "testDatetime", "testArray"]));
  test.eq(true, await (await schema.getFields("wrdPerson", personId, "testPassword"))?.verifyPassword("other"));

  await whdb.rollbackWork();
}

async function testComparisons() {
  const schema = await getExtendedWRDSchema();

  const newperson = await schema.search("wrdPerson", "testEmail", "testWrdTsapi@beta.webhare.net");
  test.assert(newperson);
  await whdb.beginWork();

  await schema.update("wrdPerson", newperson, { wrdCreated: null, wrdClosed: null }, { importMode: true });
  test.eq([], await schema.query("wrdPerson").select(["wrdCreated", "wrdClosed"]).where("wrdId", "=", newperson).execute());
  test.eq([{ wrdCreated: null, wrdClosed: null }], await schema.query("wrdPerson").select(["wrdCreated", "wrdClosed"]).where("wrdId", "=", newperson).historyMode("active").execute());
  test.eq([], await schema.query("wrdPerson").select(["wrdCreated", "wrdClosed"]).where("wrdId", "=", newperson).historyMode("all").execute());

  test.eq([{ wrdCreated: null, wrdClosed: null }], await schema
    .query("wrdPerson")
    .$call(qb => qb.select(["wrdCreated", "wrdClosed"]))
    .$call(qb => qb.where("wrdId", "=", newperson))
    .$call(qb => qb.historyMode("active"))
    .execute());

  test.eq({ email: "testWrdTsapi@beta.webhare.net" }, await schema.getFields("wrdPerson", newperson, { email: "testEmail" }, { historyMode: "active" }));
  test.eq({ email: "testWrdTsapi@beta.webhare.net" }, await schema.getFields("wrdPerson", newperson, { email: "testEmail" }));
  await test.throws(/No such wrdPerson/, schema.getFields("wrdPerson", newperson, { email: "testEmail" }, { historyMode: 'now' }));
  await test.throws(/No such wrdPerson/, schema.getFields("wrdPerson", newperson, { email: "testEmail" }, { historyMode: 'all' }));

  await schema.update("wrdPerson", newperson, {
    wrdCreated: null,
    wrdClosed: null,
    wrdDateOfBirth: null,
    wrdDateOfDeath: null
  }, { importMode: true });
  test.eq([
    {
      wrdCreated: null,
      wrdClosed: null,
      wrdDateOfBirth: null,
      wrdDateOfDeath: null
    }
  ], await schema.query("wrdPerson").select(["wrdCreated", "wrdClosed", "wrdDateOfBirth", "wrdDateOfDeath"]).where("wrdId", "=", newperson).historyMode("active").execute());


  const maxMoneyIntValue = (Number.MAX_SAFE_INTEGER / 100000).toString();

  const tests = {
    wrdCreated: { values: [null, new Date(1), new Date(0), new Date(-1)] }, //we need to end with creationdate at -1 otherwise one of the tests will set limit < creation
    wrdClosed: { values: [null, new Date(-1), new Date(0), new Date(1)] },
    wrdDateOfBirth: { values: [null, Temporal.PlainDate.from("2024-01-01"), null] }, // need to end with null otherwise one of the tests will set death <= birth
    testDate: { values: [null, Temporal.PlainDate.from("2024-01-01")] },
    testDatetime: { values: [null, new Date(-1), new Date(0), new Date(1)] },
    testEnum: { values: [null, "enum1", "enum2"] },
    testInteger64: { values: [-(2n ** 63n), -10n, 0n, 12n, 2n ** 63n - 1n] },
    testMoney: { values: [new Money(`-${maxMoneyIntValue}`), new Money("-0.01"), new Money("0.00"), new Money("0.01"), new Money(`${maxMoneyIntValue}`)] },
  };

  // Delete other persons to make sure search can only find newperson
  const otherPersons = await schema.query("wrdPerson").select("wrdId").where("wrdId", "!=", newperson).historyMode("all").execute();
  await schema.delete("wrdPerson", otherPersons);

  const comparetypes = ["=", "!=", "<", "<=", ">", ">=", "in"] as const;
  const currentPersonValue = await schema.getFields("wrdPerson", newperson, ["wrdCreated", "wrdClosed", "wrdDateOfBirth", "testDate", "testDatetime", "testEnum"]);

  // Test all comparisons
  for (const [attr, { values }] of Object.entries(tests)) {
    for (const value of values) {
      const entityval = { [attr]: value };
      await schema.update("wrdPerson", newperson, entityval, { importMode: true });
      //@ts-expect-error -- it should be okay as we've matched the keys in const 'tests'.
      currentPersonValue[attr] = value;
      for (let othervalue of values as any[])
        for (const comparetype of comparetypes) {
          if (/Enum/.test(attr) && [">", ">=", "<=", "<"].includes(comparetype))
            continue;
          if (comparetype === "in")
            othervalue = [othervalue];
          const usehistory = currentPersonValue.wrdCreated === null ? "active" : "all";
          const select = await schema.query("wrdPerson").select(attr as any).where(attr as any, comparetype, othervalue).where("wrdId", "=", newperson).historyMode(usehistory).execute();
          const selectUnfiltered = await schema.query("wrdPerson").select(attr as any).where(attr as any, comparetype, othervalue).where("wrdId", "=", newperson).historyMode("unfiltered").execute();
          const expect = cmp(value, comparetype, othervalue);

          try {
            test.eq(expect, select.length === 1, `Testing select ${util.inspect(value)} ${comparetype} ${othervalue}`);
            test.eq(expect, selectUnfiltered.length === 1, `Testing unfiltered select ${util.inspect(value)} ${comparetype} ${othervalue}`);
            if (comparetype === "=") {
              const searchRes = await schema.search("wrdPerson", attr as any, othervalue, { historyMode: { mode: usehistory } });
              test.eq(expect, searchRes === newperson, `Testing search ${util.inspect(value)} ${comparetype} ${othervalue}`);
            }
          } catch (e) {
            console.log(`Testing ${util.inspect(value)} ${comparetype} ${util.inspect(othervalue)}, expect: ${expect}, entityval: ${util.inspect(entityval)}, selectresult: ${util.inspect(select)}`);
            throw e;
          }
        }
    }
  }

  await whdb.commitWork();

  // STORY: Conditions mentions and mentionsany in arrays
  {
    await whdb.beginWork();

    const domValue1 = (await schema.upsert("testDomain_1", { wrdTag: "TEST_DOMAINVALUE_1_1" }, {}))[0];
    const domValue2 = (await schema.upsert("testDomain_1", { wrdTag: "TEST_DOMAINVALUE_1_2" }, {}))[0];

    await schema.update("wrdPerson", newperson, {
      wrdCreated: new Date,
      wrdClosed: null,
      testArray: [
        {
          testArray2: [{ testInt2: 2 }],
          testSingle: domValue1,
          testMultiple: [domValue1, domValue2],
        }
      ]
    });

    await whdb.commitWork();

    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("testArray.testSingle", "mentions", domValue1).executeRequireExactlyOne());
    test.eq(null, await schema.query("wrdPerson").select("wrdId").where("testArray.testSingle", "mentions", domValue2).executeRequireAtMostOne());
    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("testArray.testSingle", "mentionsany", [domValue1, domValue2]).executeRequireExactlyOne());
    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("testArray.testMultiple", "mentions", domValue2).executeRequireAtMostOne());
    test.eq(newperson, await schema.query("wrdPerson").select("wrdId").where("testArray.testMultiple", "mentionsany", [domValue1, domValue2]).executeRequireExactlyOne());

    if (false as boolean) {
      // @ts-expect-error -- testArray.testSingle is within an array field, so only conditions "mentions" and "mentionsany" are allowed
      schema.query("wrdPerson").select("wrdId").where("testArray.testSingle", "=", 10);
    }
  }

  // STORY: domain value comparisons
  {
    await whdb.beginWork();

    const domValueS1 = (await schema.upsert("testDomain_1", { wrdTag: "TEST_DOMAINVALUE_1_1" }, {}))[0];
    const domValueS2 = (await schema.upsert("testDomain_1", { wrdTag: "TEST_DOMAINVALUE_1_2" }, {}))[0];
    const domValueM1 = (await schema.upsert("testDomain_2", { wrdTag: "TEST_DOMAINVALUE_2_1" }, {}))[0];
    const domValueM2 = (await schema.upsert("testDomain_2", { wrdTag: "TEST_DOMAINVALUE_2_2" }, {}))[0];

    const domVals = [null, domValueS1, domValueS2];
    const domValsM = [domValueM1, domValueM2];

    for (const set of domVals) {
      await schema.update("wrdPerson", newperson, {
        testSingleDomain: set,
      });
      for (const testValue of domVals) {
        const res = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testSingleDomain", "=", testValue).executeRequireAtMostOne();
        test.eq(set === testValue ? newperson : null, res);
        const res2 = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testSingleDomain", "!=", testValue).executeRequireAtMostOne();
        test.eq(set !== testValue ? newperson : null, res2);
      }
      for (const testValue of allPermutations(domVals)) {
        const res = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testSingleDomain", "in", testValue).executeRequireAtMostOne();
        test.eq(testValue.includes(set) ? newperson : null, res);
      }
    }

    for (const set of allPermutations(domValsM)) {
      await schema.update("wrdPerson", newperson, {
        testMultipleDomain: set,
      });
      for (const testValue of domValsM) {
        const res = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testMultipleDomain", "mentions", testValue).executeRequireAtMostOne();
        test.eq(set.includes(testValue) ? newperson : null, res);
        const res2 = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testMultipleDomain", "contains", testValue).executeRequireAtMostOne();
        test.eq(set.includes(testValue) ? newperson : null, res2);
      }
      for (const testValue of allPermutations(domValsM)) {
        const res = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testMultipleDomain", "mentionsany", testValue).executeRequireAtMostOne();
        const mentionsany = testValue.some(v => set.includes(v));
        test.eq(mentionsany ? newperson : null, res);
        const res2 = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testMultipleDomain", "intersects", testValue).executeRequireAtMostOne();
        test.eq(mentionsany ? newperson : null, res2);
        const equal = set.join(",") === testValue.join(",");
        const res3 = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testMultipleDomain", "=", testValue).executeRequireAtMostOne();
        test.eq(equal ? newperson : null, res3);
        const res4 = await schema.query("wrdPerson").select("wrdId").where("wrdId", "=", newperson).where("testMultipleDomain", "!=", testValue).executeRequireAtMostOne();
        test.eq(!equal ? newperson : null, res4);
      }
    }

    await whdb.commitWork();
  }
}

type System_Usermgmt_WRDAuthdomainSamlIdp = WRDSchemaLike["system:usermgmt"]["wrdAuthdomainSamlIdp"];

function testGeneratedWebHareWRDAPI() {
  // System_Usermgmt_WRDAuthdomainSamlIdp should have organizationName, inherited from base type
  test.typeAssert<test.Assignable<{ organizationName: unknown }, System_Usermgmt_WRDAuthdomainSamlIdp>>();
  test.typeAssert<test.Equals<string, SelectionResultRow<System_Usermgmt_WRDAuthdomainSamlIdp, "organizationName", false>>>();
}

async function testImportMode() {
  await whdb.beginWork();
  type MySchema = {
    testImportModeLink: {
      wrdLeftEntity: IsRequired<typeof WRDBaseAttributeTypeId.Base_Domain>;
      wrdRightEntity: IsRequired<typeof WRDBaseAttributeTypeId.Base_Domain>;
      enum: IsRequired<WRDAttr<typeof WRDAttributeTypeId.Enum, { allowedValues: "a" | "b" }>>;
      enumArray: IsRequired<WRDAttr<typeof WRDAttributeTypeId.EnumArray, { allowedValues: "a" | "b" }>>;
      statusRecord: IsRequired<WRDAttr<typeof WRDAttributeTypeId.DeprecatedStatusRecord, { allowedValues: "a" | "b"; type: object }>>;
      string: IsRequired<typeof WRDAttributeTypeId.String>;
      email: IsRequired<typeof WRDAttributeTypeId.Email>;
      url: IsRequired<typeof WRDAttributeTypeId.URL>;
      // ADDME: can we get wrdInfix and gender to be required?
      boolean: IsRequired<typeof WRDAttributeTypeId.Boolean>;
      integer: IsRequired<typeof WRDAttributeTypeId.Integer>;
      domain: IsRequired<typeof WRDAttributeTypeId.Domain>;
      domainArray: IsRequired<typeof WRDAttributeTypeId.DomainArray>;
      date: IsRequired<typeof WRDAttributeTypeId.Date>;
      datetime: IsRequired<typeof WRDAttributeTypeId.DateTime>;
      time: IsRequired<typeof WRDAttributeTypeId.Time>;
      array: WRDAttr<typeof WRDAttributeTypeId.Array, {
        members: {
          integer: IsRequired<typeof WRDAttributeTypeId.Integer>;
        };
      }>;
      json: IsRequired<WRDAttr<typeof WRDAttributeTypeId.JSON, { type: object }>>;
      hson: IsRequired<typeof WRDAttributeTypeId.HSON>;
      file: IsRequired<typeof WRDAttributeTypeId.File>;
      image: IsRequired<typeof WRDAttributeTypeId.Image>;
      richTextDocument: IsRequired<typeof WRDAttributeTypeId.RichTextDocument>;
      integer64: IsRequired<typeof WRDAttributeTypeId.Integer64>;
      money: IsRequired<typeof WRDAttributeTypeId.Money>;
      address: IsRequired<typeof WRDAttributeTypeId.Address>;
    } & WRDTypeBaseSettingsModern;
    testImportModeDom: {
      wrdTitle: typeof WRDAttributeTypeId.String;
    } & WRDTypeBaseSettingsModern;
  };

  const wrdschema = await getMetaWritableWRDSchema<MySchema>();
  await wrdschema.createType("testImportModeDom", { metaType: "domain" });
  const link = await wrdschema.createType("testImportModeLink", { metaType: "link", left: "testImportModeDom", right: "testImportModeDom" } satisfies Partial<WRDTypeMetadata>);
  await link.createAttribute("enum", { attributeType: "enum", allowedValues: ["a", "b"], isRequired: true });
  await link.createAttribute("enumArray", { attributeType: "enumArray", allowedValues: ["a", "b"], isRequired: true });
  await link.createAttribute("statusRecord", { attributeType: "deprecatedStatusRecord", allowedValues: ["a", "b"], isRequired: true });
  await link.createAttribute("string", { attributeType: "string", isRequired: true });
  await link.createAttribute("email", { attributeType: "email", isRequired: true });
  await link.createAttribute("url", { attributeType: "url", isRequired: true });
  await link.createAttribute("boolean", { attributeType: "boolean", isRequired: true });
  await link.createAttribute("integer", { attributeType: "integer", isRequired: true });
  await link.createAttribute("domain", { attributeType: "domain", domain: "testImportModeDom", isRequired: true });
  await link.createAttribute("domainArray", { attributeType: "domainArray", domain: "testImportModeDom", isRequired: true });
  await link.createAttribute("date", { attributeType: "plainDate", isRequired: true });
  await link.createAttribute("datetime", { attributeType: "instant", isRequired: true });
  await link.createAttribute("time", { attributeType: "plainTime", isRequired: true });
  await link.createAttribute("array", { attributeType: "array", isRequired: true });
  await link.createAttribute("array.integer", { attributeType: "integer", isRequired: true });
  await link.createAttribute("json", { attributeType: "json", isRequired: true });
  await link.createAttribute("hson", { attributeType: "hson", isRequired: true });
  await link.createAttribute("file", { attributeType: "file", isRequired: true });
  await link.createAttribute("image", { attributeType: "image", isRequired: true });
  await link.createAttribute("richDocument", { attributeType: "richTextDocument", isRequired: true });
  await link.createAttribute("integer64", { attributeType: "integer64", isRequired: true });
  await link.createAttribute("money", { attributeType: "money", isRequired: true });
  await link.createAttribute("address", { attributeType: "address", isRequired: true });

  const temp = await wrdschema.insert("testImportModeLink", {}, { temp: true });
  const imp = await wrdschema.insert("testImportModeLink", {}, { importMode: true });

  test.eq(null, await wrdschema.getFields("testImportModeLink", temp, "wrdLeftEntity", { historyMode: "unfiltered" }) as number | null);
  test.eq(null, await wrdschema.getFields("testImportModeLink", imp, "wrdLeftEntity", { historyMode: "unfiltered" }) as number | null);

  // bringing a temp to live should fail as not all required fields are initialized
  await test.throws(/Required attribute "address" is missing/, wrdschema.update("testImportModeLink", temp, { wrdCreated: new Date, wrdClosed: null }));
  // Init a field, and make sure another field is mentioned as missing
  const temp2 = await wrdschema.insert("testImportModeLink", { address: { country: "NL" } }, { temp: true });
  await test.throws(/Required attribute "array" is missing/, wrdschema.update("testImportModeLink", temp2, { wrdCreated: new Date, wrdClosed: null }));

  await wrdschema.update("testImportModeLink", temp,
    {
      wrdCreated: null,
      wrdClosed: null,
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      enum: null,
      enumArray: [],
      // @ts-expect-error -- null not allowed for required status records, but allowed in importMode
      statusRecord: null,
      string: "",
      email: "",
      url: "",
      boolean: false,
      integer: 0,
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      domain: null,
      domainArray: [],
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      date: null,
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      datetime: null,
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      time: null,
      array: [],
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      json: null,
      hson: null,
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      file: null,
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      image: null,
      richDocument: null,
      integer64: 0,
      money: new Money("0"),
      // @ts-expect-error -- null not allowed for required fields, but allowed in importMode
      address: null,
    }, { importMode: true });

  const tempDom = await wrdschema.insert("testImportModeDom", {}, { temp: true });
  const tempLink = await wrdschema.insert("testImportModeLink", {}, { temp: true });
  await wrdschema.update("testImportModeLink", tempLink, { wrdLeftEntity: tempDom, wrdRightEntity: tempDom });

  await whdb.commitWork();
}

test.runTests([
  testSupportAPI,
  testSettingsHelpers,
  async () => { await createWRDTestSchema(); }, //test.runTests doesn't like tests returning values
  testTSTypes,
  testNewAPI,
  testBaseTypes,
  testMetaData,
  testDates,
  testBadValues,
  testOrgs,
  testUpsert,
  testTypeSync,
  testSyncCompareValues,
  testComparisons,
  testGeneratedWebHareWRDAPI,
  testImportMode,
]);
