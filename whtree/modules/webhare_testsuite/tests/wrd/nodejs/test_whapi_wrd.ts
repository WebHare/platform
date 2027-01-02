import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { createFirstPartyToken } from "@webhare/auth";
import { getDirectOpenAPIFetch } from "@webhare/openapi-service";
import { OpenAPIApiClient } from "@mod-platform/generated/openapi/platform/api";
import { compareProperties, omit } from "@webhare/std";
import { beginWork, commitWork } from "@webhare/whdb";
import { listWRDTypes } from "@mod-platform/openapi/shared/wrd";
// import { beginWork, commitWork } from "@webhare/whdb";

let apiSysopToken = '';
const jsAuthSchema = wrd<WRDSchemaLike["webhare_testsuite:jsschema"]>("webhare_testsuite:testschema");

async function setup() {
  await test.reset({
    wrdSchema: "webhare_testsuite:testschema",
    schemaDefinitionResource: "mod::webhare_testsuite/tests/wrd/data/js-auth.wrdschema.xml",
    users: {
      sysop: { grantRights: ["system:sysop", "platform:api"] },
    }
  });

  apiSysopToken = (await createFirstPartyToken(jsAuthSchema, "api", test.getUser("sysop").wrdId, { scopes: ["system:sysop"] })).accessToken;
}

async function testWRDAPI() {
  const apiurl = (await test.getTestSiteJS()).webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });

  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  { //test schema listing
    const result = (await api.get("/wrd"));
    test.assert(result.status === 200, `Expected 200 got ${result.status}`);
    const testschema = result.body.find(_ => _.tag === "webhare_testsuite:testschema");
    test.assert(testschema, "Expected to find webhare_testsuite:testschema in WRD API response");
  }

  //TODO Ensure field violations are properly reported - eg a missing unique field should be reported, but not every internal Error!

  { //create and manipulate a test user
    const createResult = await api.post("/wrd/{schema}/type/{type}/entity", {
      fields: {
        wrdContactEmail: "apicreated@beta.webhare.net",
        whuserUnit: "TESTFW_TESTUNIT",
        wrdauthAccountStatus: { status: "active" }
      }
    }, {
      params: {
        schema: "webhare_testsuite:testschema",
        type: "wrdPerson"
      },
    });

    test.assert(createResult.status === 201, "Expected to create a new wrdPerson via API");
    test.assert(createResult.body.wrdGuid, "Expected to get a wrdGuid back from API");

    const queryResult = await api.post("/wrd/{schema}/type/{type}/query", {
      filters: [{ field: "wrdContactEmail", matchType: "=", value: "apicreated@beta.webhare.net" }],
      fields: ["wrdGuid", "wrdContactEmail", "whuserUnit"]
    }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });

    test.eq(200, queryResult.status);
    test.eq({
      results: [
        {
          wrdGuid: createResult.body.wrdGuid,
          wrdContactEmail: "apicreated@beta.webhare.net",
          whuserUnit: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/ //uuid v4
        }
      ]
    }, queryResult.body);

    const updateResult = await api.patch("/wrd/{schema}/type/{type}/entity/{entity}", {
      fields: {
        wrdFirstName: "ApiCreated",
        wrdLastNamePrefix: "van",
      }
    }, {
      params: {
        schema: "webhare_testsuite:testschema",
        type: "wrdPerson",
        entity: createResult.body.wrdGuid
      }
    });

    test.eq(204, updateResult.status);

    //The API uses the modern field names (wrdCreated, wrdLastNamePrefix) rather than the legacy ones (wrdCreationDate, wrdInfix)
    const modernResult = await api.post("/wrd/{schema}/type/{type}/query", {
      filters: [{ field: "wrdGuid", matchType: "=", value: createResult.body.wrdGuid }],
      fields: ["wrdFirstName", "wrdLastNamePrefix", "wrdCreated", "wrdModified", "wrdClosed"]
    }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });

    test.assert(modernResult.status === 200, `Expected 200 got ${modernResult.status}`);
    test.eq([
      {
        wrdFirstName: "ApiCreated",
        wrdLastNamePrefix: "van",
        wrdCreated: /^\d{4}-\d{2}-\d{2}T/,
        wrdModified: /^\d{4}-\d{2}-\d{2}T/,
        wrdClosed: null
      }
    ], modernResult.body.results);

    //Legacy names are rejected
    const legacyResult = await api.post("/wrd/{schema}/type/{type}/query", {
      filters: [{ field: "wrdGuid", matchType: "=", value: createResult.body.wrdGuid }],
      fields: ["wrdInfix"]
    }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });
    test.assert(legacyResult.status >= 400, `Expected legacy field 'wrdInfix' to be rejected, got ${legacyResult.status}`);
  }

  { //list types
    const listResult = await api.get("/wrd/{schema}/type", { params: { schema: "webhare_testsuite:testschema" } });
    test.assert(listResult.status === 200, `Expected 200 got ${listResult.status}`);
    test.eq({ metaType: "domain" }, listResult.body.whuserUnit);
  }

  { //test API key setup
    const testunit = await api.post("/wrd/{schema}/type/{type}/query", {
      filters: [{ field: "wrdTag", matchType: "=", value: "TESTFW_TESTUNIT" }],
      fields: ["wrdGuid"]
    }, { params: { schema: "webhare_testsuite:testschema", type: "whuserUnit" } });
    test.assert(testunit.status === 200 && testunit.body.results.length === 1);

    const unitguid = (testunit.body.results[0] as { wrdGuid: string }).wrdGuid;

    const apiKey1 = await api.post("/wrd/{schema}/type/{type}/entity/{entity}/apitoken", {}, {
      params: {
        schema: "webhare_testsuite:testschema",
        type: "whuserUnit",
        entity: unitguid
      }
    });

    test.assert(apiKey1.status === 201);
    test.eqPartial({ token: /^secret-token:/, expires: /^2.*/ }, apiKey1.body);

    const apiKey2 = await api.post("/wrd/{schema}/type/{type}/entity/{entity}/apitoken", { title: "second api key", expires: null, scopes: ["system:sysop"] }, {
      params: {
        schema: "webhare_testsuite:testschema",
        type: "whuserUnit",
        entity: unitguid
      }
    });
    test.assert(apiKey2.status === 201);
    test.eqPartial({ token: /^secret-token:/, expires: undefined }, apiKey2.body);

    // List current API keys
    const keys = await api.get("/wrd/{schema}/type/{type}/entity/{entity}/apitoken", {
      params: { schema: "webhare_testsuite:testschema", type: "whuserUnit", entity: unitguid }
    });

    test.assert(keys.status === 200);
    test.eq(omit([apiKey1.body, apiKey2.body], ["token"]), keys.body);
  }
}

async function testWRDAPIPagination() {
  const apiurl = (await test.getTestSiteJS()).webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });
  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  const testunit = await api.post("/wrd/{schema}/type/{type}/query", {
    filters: [{ field: "wrdTag", matchType: "=", value: "TESTFW_TESTUNIT" }],
    fields: ["wrdGuid"]
  }, { params: { schema: "webhare_testsuite:testschema", type: "whuserUnit" } });
  test.assert(testunit.status === 200 && testunit.body.results.length === 1);
  const unitguid = (testunit.body.results[0] as { wrdGuid: string }).wrdGuid;

  //Verify query by guid works
  const byUnitQueryResult = await api.post("/wrd/{schema}/type/{type}/query", {
    filters: [{ field: "whuserUnit", matchType: "=", value: unitguid }],
    fields: ["wrdGuid", "wrdContactEmail"]
  }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });
  test.assert(byUnitQueryResult.status === 200);
  test.eq(["apicreated@beta.webhare.net", "sysop@beta.webhare.net"], byUnitQueryResult.body.results.map((r: any) => r.wrdContactEmail).sort());

  await beginWork();
  for (let i = 0; i < 250; i++) {
    await jsAuthSchema.insert("wrdPerson", {
      wrdContactEmail: `user${i.toString().padStart(3, "0")}@beta.webhare.net`, whuserUnit: "TESTFW_TESTUNIT", wrdauthAccountStatus: { status: "active" }
    });
  }
  await commitWork();

  // Test actual pagination
  const queryResultPage1 = await api.post("/wrd/{schema}/type/{type}/query", {
    filters: [{ field: "whuserUnit", matchType: "=", value: unitguid }],
    fields: ["wrdGuid", "wrdContactEmail"],
    pageSize: 100
  }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });

  test.assert(queryResultPage1.status === 200);
  test.eq(100, queryResultPage1.body.results.length);
  test.assert(queryResultPage1.body.nextToken, "Expected nextToken for paginated result");

  const queryResultPage2 = await api.post("/wrd/{schema}/type/{type}/query", {
    filters: [{ field: "whuserUnit", matchType: "=", value: unitguid }],
    fields: ["wrdGuid", "wrdContactEmail"],
    pageSize: 100,
    nextToken: queryResultPage1.body.nextToken
  }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });

  test.assert(queryResultPage2.status === 200);
  test.eq(100, queryResultPage2.body.results.length);
  test.assert(queryResultPage2.body.nextToken, "Expected nextToken for paginated result");

  const queryResultPage3 = await api.post("/wrd/{schema}/type/{type}/query", {
    filters: [{ field: "whuserUnit", matchType: "=", value: unitguid }],
    fields: ["wrdGuid", "wrdContactEmail"],
    pageSize: 100,
    nextToken: queryResultPage2.body.nextToken
  }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });

  test.assert(queryResultPage3.status === 200);
  test.eq(52, queryResultPage3.body.results.length);
  test.assert(!queryResultPage3.body.nextToken, "Expected no nextToken for the last page");

  //A nextToken only works for the schema and type it came from
  const otherTypeQuery = await api.post("/wrd/{schema}/type/{type}/query", {
    pageSize: 100,
    nextToken: queryResultPage1.body.nextToken
  }, { params: { schema: "webhare_testsuite:testschema", type: "whuserUnit" } });
  test.eqPartial({ status: 400, body: { error: "Invalid nextToken" } }, otherTypeQuery);

  const allResults = [...queryResultPage1.body.results, ...queryResultPage2.body.results, ...queryResultPage3.body.results] as Array<{ wrdContactEmail: string }>;
  allResults.sort(compareProperties("wrdContactEmail"));
  test.eq(252, allResults.length);
  test.eq(allResults.length, new Set(allResults.map(r => r.wrdContactEmail)).size, "Expected all results to be unique");
}

async function testWRDAPIHistoryMode() {
  const apiurl = (await test.getTestSiteJS()).webRoot + "testsuiteportal/.wh/api/v1/";
  using directFetch = await getDirectOpenAPIFetch("platform:api", { baseURL: apiurl });
  const api = new OpenAPIApiClient(directFetch, { bearerToken: apiSysopToken });

  //Create a current, a temporary, a closed and a future person, all sharing the same last name so we can query just them
  const lastName = "HistoryModeTest";
  const pastDate = Temporal.Now.instant().subtract({ hours: 24 }), futureDate = Temporal.Now.instant().add({ hours: 24 });
  const baseFields = { wrdLastName: lastName, whuserUnit: "TESTFW_TESTUNIT", wrdauthAccountStatus: { status: "active" } } as const;
  await beginWork();
  await jsAuthSchema.insert("wrdPerson", { ...baseFields, wrdContactEmail: "history-current@beta.webhare.net" });
  await jsAuthSchema.insert("wrdPerson", { ...baseFields, wrdContactEmail: "history-temp@beta.webhare.net" }, { temp: true });
  await jsAuthSchema.insert("wrdPerson", { ...baseFields, wrdContactEmail: "history-closed@beta.webhare.net", wrdClosed: pastDate });
  await jsAuthSchema.insert("wrdPerson", { ...baseFields, wrdContactEmail: "history-future@beta.webhare.net", wrdCreated: futureDate });
  await commitWork();

  const queryEmails = async (historyMode?: "now" | "active" | "all" | "unfiltered") => {
    const result = await api.post("/wrd/{schema}/type/{type}/query", {
      filters: [{ field: "wrdLastName", matchType: "=", value: lastName }],
      fields: ["wrdContactEmail"],
      ...(historyMode ? { historyMode } : {})
    }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });
    test.assert(result.status === 200, `Expected 200 got ${result.status}`);
    return (result.body.results as Array<{ wrdContactEmail: string }>).map(r => r.wrdContactEmail).sort();
  };

  //Without historyMode only entities that are live right now are returned
  test.eq(["history-current@beta.webhare.net"], await queryEmails());
  test.eq(["history-current@beta.webhare.net"], await queryEmails("now"));
  //'active' adds temporary entities
  test.eq(["history-current@beta.webhare.net", "history-temp@beta.webhare.net"], await queryEmails("active"));
  //'all' adds closed and future entities, but not temporary ones
  test.eq(["history-closed@beta.webhare.net", "history-current@beta.webhare.net", "history-future@beta.webhare.net"], await queryEmails("all"));
  //'unfiltered' returns everything
  test.eq(["history-closed@beta.webhare.net", "history-current@beta.webhare.net", "history-future@beta.webhare.net", "history-temp@beta.webhare.net"], await queryEmails("unfiltered"));

  //Unknown history modes are rejected
  const invalidMode = await api.post("/wrd/{schema}/type/{type}/query", {
    filters: [{ field: "wrdLastName", matchType: "=", value: lastName }],
    fields: ["wrdContactEmail"],
    //@ts-expect-error -- not a valid historyMode
    historyMode: "nosuchmode"
  }, { params: { schema: "webhare_testsuite:testschema", type: "wrdPerson" } });
  test.eq(400, invalidMode.status);
}

async function testListWRDTypesFields() {
  await beginWork();
  const metaSchema = wrd<"*">("webhare_testsuite:testschema", { writeMetadata: true });
  const arrayType = await metaSchema.createType("testWhapiArrays", { metaType: "domain" });
  await arrayType.createAttribute("myArray", { attributeType: "array" });
  await arrayType.createAttribute("myArray.subField", { attributeType: "string" });
  await arrayType.createAttribute("myArray.innerArray", { attributeType: "array" });
  await arrayType.createAttribute("myArray.innerArray.inner", { attributeType: "integer" });
  await commitWork();

  const types = await listWRDTypes("webhare_testsuite:testschema", { filterType: tag => tag === "testWhapiArrays", includeFields: true });
  test.eq(["testWhapiArrays"], Object.keys(types));
  const myArray = types.testWhapiArrays.fields?.find(_ => _.tag === "myArray");
  test.eq(["innerArray", "subField"], myArray?.fields?.map(_ => _.tag).sort());
  test.eqPartial({ attributeType: "string" }, myArray?.fields?.find(_ => _.tag === "subField"));
  //an array in an array: its fields have their own tags, not 'myArray.innerArray.inner'
  test.eqPartial({ attributeType: "array", fields: [{ tag: "inner", attributeType: "integer" }] }, myArray?.fields?.find(_ => _.tag === "innerArray"));
}

test.runTests([
  setup,
  testWRDAPI,
  testWRDAPIPagination,
  testWRDAPIHistoryMode,
  testListWRDTypesFields,
]);
