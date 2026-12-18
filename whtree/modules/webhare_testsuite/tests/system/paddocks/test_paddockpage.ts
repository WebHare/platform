import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { loadlib, type HSVMObject } from "@webhare/harescript";
import { db, runInWork } from "@webhare/whdb";
import { whfsType } from "@webhare/whfs";
import { prepareLogin } from "@webhare/auth/src/identity";
import { getPrimaryUserSchemaTag, prepAuthForURL } from "@webhare/auth/src/support";
import { throwError } from "@webhare/std";
import { describeEntity, wrd } from "@webhare/wrd";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { createPaddock, deletePaddock, listPaddocks, openPaddock, type PaddockSchemaType } from "@mod-platform/js/paddocks/paddocks";
import { insertIntoHead } from "@mod-platform/js/paddocks/injected";
import { handleCrossOriginResourceSharing } from "@mod-platform/js/webserver/cors";
import { IncomingWebRequest } from "@webhare/router/src/request";
import { getPaddockPreviewURL } from "@mod-platform/js/paddocks/page";
import { createTestUser } from "@webhare/auth/src/testusers";

/* Tests the paddock page, the assets router and the paddock API, as a browser would use them: the page with the
   login cookie, the API and the assets without cookies and with 'Origin: null' */

const wrdSchemaTag = "webhare_testsuite:testschema";
let pageURL = "", otherPageURL = "";

/** Log in a user on the JS test site
 * @returns The cookie header to send
 */
async function login(user: string): Promise<string> {
  const prepped = await prepAuthForURL(pageURL, null);
  const setAuth = await prepareLogin(prepped, test.getUser(user).wrdId);
  return `${setAuth.idCookie}=${encodeURIComponent(setAuth.value)}`;
}

/** Get the page as a user, and extract the injected configuration */
async function getPage(cookie: string | null, query = "", url = pageURL) {
  const response = await fetch(url + query, { headers: cookie ? { Cookie: cookie } : {}, redirect: "manual" });
  const html = await response.text();
  const config = html.match(/const config = ({.*?});/)?.[1];
  return {
    response,
    html,
    base: html.match(/<base href="([^"]+)">/)?.[1] ?? null,
    config: config ? JSON.parse(config) as { token: string; apiBase: string } : null,
  };
}

async function getMeta(apiBase: string, token: string) {
  return await fetch(apiBase + "meta", { headers: { Authorization: "Bearer " + token, Origin: "null" } });
}

async function setup() {
  await test.resetWTS({
    users: {
      sysop: { grantRights: ["system:sysop"] },
      publisher: {},
      developer: {},
      user: {},
      nobody: {}
    },
    wrdSchema: wrdSchemaTag, //the schema the JS test site logs in to
    schemaDefinitionResource: "mod::webhare_testsuite/tests/wrd/data/js-auth.wrdschema.xml"
  });

  await runInWork(async () => {
    for (const paddock of await listPaddocks())
      if (paddock.name.startsWith("wts-"))
        await deletePaddock(paddock.name);
  });

  const { id } = await runInWork(() => createPaddock("wts-page", { title: "Page test" }));
  //The app's data model, set up by hand (or in the WRD browser) as a sysop would
  await runInWork(async () => {
    const schema = wrd<PaddockSchemaType>("platform:paddock.wts-page", { writeMetadata: true });
    const links = await schema.createType("utmLink", { metaType: "object" });
    await links.createAttribute("baseUrl", { attributeType: "string" });
    await links.createAttribute("campaign", { attributeType: "string" });
    await (await schema.createType("utmSettings", { metaType: "object" })).createAttribute("presets", { attributeType: "string" });
  });
  const { id: otherId } = await runInWork(() => createPaddock("wts-other"));

  //Grant the rights on wts-page. Only the publisher may use wts-other
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema(wrdSchemaTag);
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  const sysop = await rightsApi.GetUser(test.getUser("sysop").wrdId) as HSVMObject;
  await runInWork(async () => {
    for (const [username, right] of [["publisher", "platform:paddockpublisher"], ["developer", "platform:paddockdeveloper"], ["user", "platform:paddockuser"]]) {
      const grantee = await rightsApi.GetUser(test.getUser(username).wrdId) as HSVMObject;
      await sysop.UpdateGrant("grant", right, id, grantee, {});
    }
    await sysop.UpdateGrant("grant", "platform:paddockuser", otherId, await rightsApi.GetUser(test.getUser("publisher").wrdId) as HSVMObject, {});
  });

  //Publish a version of each paddock, and create a draft of wts-page
  const paddock = await openPaddock("wts-page");
  await paddock.createDraft();
  await paddock.writeFiles([
    { path: "index.html", data: `<!DOCTYPE html><html><head><title>v1</title><script type="module" src="./assets/app.js"></script></head><body>published</body></html>` },
    { path: "assets/app.js", data: `console.log("v1");` },
    { path: "README.md", data: "# Not served" },
  ]);
  await paddock.publishDraft();
  await paddock.createDraft();
  await paddock.writeFiles([{ path: "index.html", data: `<!DOCTYPE html><html><head><title>v2</title></head><body>draft</body></html>` }]);

  const other = await openPaddock("wts-other");
  await other.createDraft();
  await other.writeFiles([{ path: "index.html", data: `<!DOCTYPE html><html><body>other</body></html>` }]);
  await other.publishDraft();

  //Create the pages
  const tmp = await test.getTestSiteJSTemp();
  const pages = await runInWork(async () => {
    const created = [
      await tmp.createFile("paddock-page", { type: "platform:filetypes.paddock", publish: true }),
      await tmp.createFile("paddock-other", { type: "platform:filetypes.paddock", publish: true })
    ];
    await whfsType("platform:filetypes.paddock").set(created[0].id, { paddock: "wts-page" });
    await whfsType("platform:filetypes.paddock").set(created[1].id, { paddock: "wts-other" });
    return created;
  });
  await test.waitForPublishCompletion(tmp.id);
  pageURL = (await pages[0].refresh(), pages[0].link) ?? throwError("No URL for the paddock page");
  otherPageURL = (await pages[1].refresh(), pages[1].link) ?? throwError("No URL for the other paddock page");
}

function testInsertIntoHead() {
  test.eq(`<!DOCTYPE html><html><head lang="en">X<title>t</title></head></html>`, insertIntoHead(`<!DOCTYPE html><html><head lang="en"><title>t</title></head></html>`, "X"));
  test.eq(`<html><head>X</head><body><header>h</header></body></html>`, insertIntoHead(`<html><body><header>h</header></body></html>`, "X"));
  test.eq(`<!doctype html><head>X</head><p>hi`, insertIntoHead(`<!doctype html><p>hi`, "X"));
}

function testCORS() {
  const url = "https://www.example.net/.wh/paddock/api/meta";
  const preflight = (origin: string) => new IncomingWebRequest(url, { method: "OPTIONS", headers: { "Origin": origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" } });

  ////////////////////////////////////////////////////////////////
  // STORY: An opaque origin is only accepted where explicitly allowed, and never with credentials
  test.eqPartial({ success: true, origin: "null", headers: { "Access-Control-Allow-Origin": "null" } }, handleCrossOriginResourceSharing(preflight("null"), { crossdomainOrigins: ["null"] }));
  test.eq(undefined, handleCrossOriginResourceSharing(preflight("null"), { crossdomainOrigins: ["null"] })?.headers["Access-Control-Allow-Credentials"]);
  test.eqPartial({ success: false }, handleCrossOriginResourceSharing(preflight("null"), { crossdomainOrigins: [] }));
  test.eqPartial({ success: false }, handleCrossOriginResourceSharing(preflight("null"), { crossdomainOrigins: ["*"] }), "A wildcard doesn't include opaque origins");

  ////////////////////////////////////////////////////////////////
  // STORY: Apps update data with PATCH and a JSON body
  const patchPreflight = new IncomingWebRequest(url, { method: "OPTIONS", headers: { "Origin": "null", "Access-Control-Request-Method": "PATCH", "Access-Control-Request-Headers": "authorization, content-type" } });
  test.eqPartial({ success: true, headers: { "Access-Control-Allow-Methods": /PATCH/ } }, handleCrossOriginResourceSharing(patchPreflight, { crossdomainOrigins: ["null"] }));

  ////////////////////////////////////////////////////////////////
  // STORY: Normal origins work as before, and invalid ones are refused instead of throwing
  test.eqPartial({ success: true, headers: { "Access-Control-Allow-Credentials": "true" } }, handleCrossOriginResourceSharing(preflight("https://app.example.org"), { crossdomainOrigins: ["*.example.org"] }));
  test.eqPartial({ success: false }, handleCrossOriginResourceSharing(preflight("not a url"), { crossdomainOrigins: ["*"] }));
}

async function testPage() {
  ////////////////////////////////////////////////////////////////
  // STORY: Without a login, or without a right on the paddock, there's no app (and no token)
  const anonymous = await getPage(null);
  test.eq(401, anonymous.response.status);
  test.eq(null, anonymous.config);
  const nobody = await getPage(await login("nobody"));
  test.eq(404, nobody.response.status);
  test.eq(null, nobody.config);

  ////////////////////////////////////////////////////////////////
  // STORY: A user gets the published version, sandboxed, with a token and the assets path as <base>
  const userCookie = await login("user");
  const page = await getPage(userCookie);
  test.eq(200, page.response.status);
  test.eq("no-store", page.response.headers.get("cache-control"));
  const csp = page.response.headers.get("content-security-policy") ?? "";
  test.eq(/^sandbox allow-scripts allow-forms /, csp);
  test.assert(!csp.includes("allow-same-origin"), "The app must get an opaque origin");
  test.eq(/<title>v1<\/title>/, page.html);
  test.eq(/^https?:\/\/[^/]+\/\.wh\/ea\/paddock\/wts-page\/1-[^/]+\/$/, page.base);
  test.assert(page.config);
  test.eq(new URL(pageURL).origin + "/.wh/paddock/api/", page.config.apiBase);
  test.assert(page.html.indexOf("<base") < page.html.indexOf("<title>"), "The injected code must come before the app's own head");
  test.eq(/connect-src [^;]*\/\.wh\/paddock\/api\//, csp);

  ////////////////////////////////////////////////////////////////
  // STORY: Users don't get the draft, developers do
  test.eq(404, (await getPage(userCookie, "?version=draft")).response.status);
  test.eq(404, (await getPage(userCookie, "?version=2")).response.status);
  test.eq(404, (await getPage(userCookie, "?version=bad")).response.status);

  const developerCookie = await login("developer");
  const draft = await getPage(developerCookie, "?version=draft");
  test.eq(200, draft.response.status);
  test.eq(/<title>v2<\/title>/, draft.html);
  test.eq(/\/wts-page\/2-[^/]+\/$/, draft.base);
  test.eq(/<title>v1<\/title>/, (await getPage(developerCookie, "?version=1")).html);

  ////////////////////////////////////////////////////////////////
  // STORY: A right on one paddock gives no access to another
  test.eq(404, (await getPage(userCookie, "", otherPageURL)).response.status);
  test.eq(200, (await getPage(await login("publisher"), "", otherPageURL)).response.status);
}

async function testAssets() {
  const page = await getPage(await login("user"));
  test.assert(page.base);

  ////////////////////////////////////////////////////////////////
  // STORY: Assets load without cookies, readable from the app's opaque origin, and sandboxed themselves
  const asset = await fetch(page.base + "assets/app.js", { headers: { Origin: "null" } });
  test.eq(200, asset.status);
  test.eq(`console.log("v1");`, await asset.text());
  test.eq("text/javascript; charset=utf-8", asset.headers.get("content-type"));
  test.eq("*", asset.headers.get("access-control-allow-origin"));
  test.eq(/^sandbox /, asset.headers.get("content-security-policy"));
  test.eq(/immutable/, asset.headers.get("cache-control"), "Published versions don't change");

  ////////////////////////////////////////////////////////////////
  // STORY: Files for the building tool, unknown files and wrong secrets give a 404
  test.eq(404, (await fetch(page.base + "README.md")).status);
  test.eq(404, (await fetch(page.base + "assets/nosuchfile.js")).status);
  test.eq(404, (await fetch(page.base.replace(/\/1-[^/]+\/$/, "/1-wrongsecret/") + "assets/app.js")).status);
  test.eq(404, (await fetch(page.base.replace(/\/1-/, "/2-") + "assets/app.js")).status, "The secret is per version");

  ////////////////////////////////////////////////////////////////
  // STORY: The draft's assets aren't cached
  const draft = await getPage(await login("developer"), "?version=draft");
  const draftAsset = await fetch(draft.base + "assets/app.js");
  test.eq(200, draftAsset.status);
  test.eq("no-store", draftAsset.headers.get("cache-control"));
}

async function testAPI() {
  const page = await getPage(await login("user"));
  test.assert(page.config);
  const { apiBase, token } = page.config;

  ////////////////////////////////////////////////////////////////
  // STORY: The app's preflight from its opaque origin is accepted, without credentials
  const preflight = await fetch(apiBase + "meta", {
    method: "OPTIONS",
    headers: { "Origin": "null", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" }
  });
  test.eq(200, preflight.status);
  test.eq("null", preflight.headers.get("access-control-allow-origin"));
  test.eq(/authorization/, preflight.headers.get("access-control-allow-headers"));
  test.eq(null, preflight.headers.get("access-control-allow-credentials"));

  ////////////////////////////////////////////////////////////////
  // STORY: /meta describes the user, paddock and version
  const meta = await getMeta(apiBase, token);
  test.eq(200, meta.status);
  test.eq("null", meta.headers.get("access-control-allow-origin"));
  const { wrdGuid } = await describeEntity(test.getUser("user").wrdId) ?? throwError("User not found");
  test.eqPartial({
    user: { guid: wrdGuid },
    paddock: { name: "wts-page", title: "Page test" },
    version: { number: 1, state: "published" }
  }, await meta.json());

  const draft = await getPage(await login("developer"), "?version=draft");
  test.eqPartial({ version: { number: 2, state: "draft" } }, await (await getMeta(draft.config!.apiBase, draft.config!.token)).json());

  ////////////////////////////////////////////////////////////////
  // STORY: Without a valid token there's no access
  test.eq(401, (await fetch(apiBase + "meta")).status);
  test.eq(401, (await getMeta(apiBase, token + "x")).status);

  ////////////////////////////////////////////////////////////////
  // STORY: Logging out (ending the session) ends the token
  await runInWork(() => db<PlatformDB>().deleteFrom("wrd.tokens").where("entity", "=", test.getUser("user").wrdId).where("type", "=", "id").execute());
  test.eq(401, (await getMeta(apiBase, token)).status);
}

/** Call the paddock API with a token, as the injected script does */
async function callAPI(apiBase: string, token: string, method: string, path: string, body?: unknown) {
  const response = await fetch(apiBase + path, {
    method,
    headers: { "Authorization": "Bearer " + token, "Origin": "null", ...body !== undefined ? { "Content-Type": "application/json" } : {} },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: response.status, body: response.status === 204 ? null : await response.json() as Record<string, unknown> };
}

async function testWRD() {
  const page = await getPage(await login("user"));
  const { apiBase, token } = page.config ?? throwError("No config");
  const call = (method: string, path: string, body?: unknown) => callAPI(apiBase, token, method, path, body);

  ////////////////////////////////////////////////////////////////
  // STORY: The app sees its own types with their fields, but not the paddock's configuration
  const types = await call("GET", "type");
  test.eq(200, types.status, JSON.stringify(types.body));
  test.eq(["utmLink", "utmSettings"], Object.keys(types.body!).sort());
  const utmLink = types.body!.utmLink as { metaType: string; fields: Array<{ tag: string; attributeType: string; isRequired: boolean; isReadOnly: boolean }> };
  test.eqPartial({ metaType: "object", fields: [{ tag: "baseUrl", attributeType: "string", isRequired: false, isReadOnly: false }] }, { ...utmLink, fields: utmLink.fields.filter(_ => _.tag === "baseUrl") });

  ////////////////////////////////////////////////////////////////
  // STORY: Users of the app create, query and update its data. WRD sets the creation date
  const before = new Date;
  const created = await call("POST", "type/utmLink/entity", { fields: { baseUrl: "https://www.example.net/", campaign: "spring" } });
  test.eq(201, created.status);
  const wrdGuid = created.body!.wrdGuid as string;
  test.eq(201, (await call("POST", "type/utmLink/entity", { fields: { baseUrl: "https://www.example.org/", campaign: "summer" } })).status);

  const queried = await call("POST", "type/utmLink/query", { fields: ["wrdGuid", "baseUrl", "wrdCreated"], filters: [{ field: "campaign", matchType: "=", value: "spring" }] });
  test.eq(200, queried.status);
  test.eqPartial([{ wrdGuid, baseUrl: "https://www.example.net/" }], queried.body!.results);
  test.assert(new Date((queried.body!.results as Array<{ wrdCreated: string }>)[0].wrdCreated) >= new Date(before.getTime() - 1000));

  test.eq(204, (await call("PATCH", `type/utmLink/entity/${wrdGuid}`, { fields: { campaign: "autumn" } })).status);
  test.eqPartial({ results: [{ campaign: "autumn" }] }, (await call("POST", "type/utmLink/query", { fields: ["campaign"], filters: [{ field: "wrdGuid", matchType: "=", value: wrdGuid }] })).body);

  ////////////////////////////////////////////////////////////////
  // STORY: Settings live in their own type, in one entity with a fixed wrdTag
  test.eq(201, (await call("POST", "type/utmSettings/entity", { fields: { wrdTag: "SETTINGS", presets: "{}" } })).status);
  test.eqPartial({ results: [{ presets: "{}" }] }, (await call("POST", "type/utmSettings/query", { fields: ["presets"], filters: [{ field: "wrdTag", matchType: "=", value: "SETTINGS" }] })).body);

  ////////////////////////////////////////////////////////////////
  // STORY: Results come in pages, and a page token only works for the query it came from
  const firstPage = await call("POST", "type/utmLink/query", { fields: ["wrdGuid"], pageSize: 1 });
  test.eq(1, (firstPage.body!.results as unknown[]).length);
  test.assert(firstPage.body!.nextToken);
  test.eq(1, ((await call("POST", "type/utmLink/query", { fields: ["wrdGuid"], pageSize: 1, nextToken: firstPage.body!.nextToken })).body!.results as unknown[]).length);
  test.eq(400, (await call("POST", "type/utmSettings/query", { fields: ["wrdGuid"], nextToken: firstPage.body!.nextToken })).status);

  ////////////////////////////////////////////////////////////////
  // STORY: The app can't reach the paddock's configuration, nor set the fields WRD maintains
  test.eq(404, (await call("POST", "type/wrdSettings/query", { fields: ["paddockMaxSize"] })).status);
  test.eq(404, (await call("POST", "type/paddockVersions/query", { fields: ["wrdGuid"] })).status);
  test.eq(404, (await call("POST", "type/paddockVersions/entity", { fields: {} })).status);
  test.eq(404, (await call("PATCH", "type/wrdSettings/entity/" + wrdGuid, { fields: {} })).status);
  test.eq(404, (await call("POST", "type/noSuchType/query", { fields: [] })).status);
  test.eq(400, (await call("POST", "type/utmLink/entity", { fields: { baseUrl: "x", wrdCreated: "2020-01-01T00:00:00Z" } })).status);
  test.eq(400, (await call("POST", "type/utmLink/entity", { fields: { baseUrl: "x", wrdCreationDate: "2020-01-01T00:00:00Z" } })).status);
  test.eq(404, (await call("POST", "type/wrdPerson/query", { fields: ["wrdGuid"] })).status);
  test.eq(400, (await call("PATCH", `type/utmLink/entity/${wrdGuid}`, { fields: { wrdCreated: "2020-01-01T00:00:00Z" } })).status);
  test.eq(400, (await call("POST", "type/utmLink/entity", { fields: { noSuchField: "x" } })).status);
  test.eq(404, (await call("PATCH", "type/utmLink/entity/" + crypto.randomUUID(), { fields: { campaign: "x" } })).status);
  test.eq(401, (await callAPI(apiBase, token + "x", "GET", "type")).status);
}

async function testPreview() {
  //Backend users: a developer of wts-page and a user without rights. Test users grant the paddock right to themselves
  const developer = await createTestUser();
  const nobody = await createTestUser();
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema(await getPrimaryUserSchemaTag());
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  const { id } = await openPaddock("wts-page");
  await runInWork(async () => {
    const user = await rightsApi.GetUser(developer.wrdId) as HSVMObject;
    await user.UpdateGrant("grant", "platform:paddockdeveloper", id, user, { allowselfassignment: true });
  });

  const previewURL = getPaddockPreviewURL("wts-page");
  const backendLogin = async (userId: number) => {
    const setAuth = await prepareLogin(await prepAuthForURL(previewURL, null), userId);
    return `${setAuth.idCookie}=${encodeURIComponent(setAuth.value)}`;
  };

  ////////////////////////////////////////////////////////////////
  // STORY: Developers logged in to the backend preview a paddock without a paddock page
  const developerCookie = await backendLogin(developer.wrdId);
  const published = await getPage(developerCookie, "", previewURL);
  test.eq(200, published.response.status);
  test.eq(/<title>v1<\/title>/, published.html);
  test.eq(/sandbox allow-scripts/, published.response.headers.get("Content-Security-Policy"));
  test.eq(new URL(previewURL).origin + "/.wh/ea/paddock/wts-page/", published.base!.replace(/1-[^/]+\/$/, ""));

  const draft = await getPage(developerCookie, "", getPaddockPreviewURL("wts-page", "draft"));
  test.eq(/<body>draft<\/body>/, draft.html);
  test.eqPartial({ version: { number: 2, state: "draft" } }, await (await getMeta(draft.config!.apiBase, draft.config!.token)).json());

  ////////////////////////////////////////////////////////////////
  // STORY: Others get nothing: without a login, without the developer right, or with a site login only
  test.eq(401, (await getPage(null, "", previewURL)).response.status);
  test.eq(404, (await getPage(await backendLogin(nobody.wrdId), "", previewURL)).response.status);
  test.eq(401, (await getPage(await login("developer"), "", previewURL)).response.status, "A login on the site isn't a backend login");
  test.eq(404, (await getPage(developerCookie, "", getPaddockPreviewURL("wts-other"))).response.status);

  ////////////////////////////////////////////////////////////////
  // STORY: The URL needs its slash, as the app's relative URLs depend on it
  const noSlash = await fetch(previewURL.replace(/\/$/, "") + "?version=draft", { headers: { Cookie: developerCookie }, redirect: "manual" });
  test.eq(previewURL + "?version=draft", noSlash.headers.get("Location"));
}

test.runTests([
  setup,
  testInsertIntoHead,
  testCORS,
  testPage,
  testAssets,
  testAPI,
  testWRD,
  testPreview,
]);
