/* Verify that web services check their requirewhaccount and <accesscheck> themselves, and don't rely on the URL being written in a
   way that hits their access rules */
import * as test from "@webhare/test-backend";
import * as http from "node:http";
import { type HSVMObject, loadlib } from "@webhare/harescript";
import { createAPIToken } from "@mod-platform/js/auth/harescript";
import { installTestModule } from "@mod-webhare_testsuite/js/config/testhelpers";

const tempModule = "webhare_testsuite_temp";

const testService = "webhare_testsuite/test";
const jsService = `${tempModule}/jsauth`;
const checkOnlyService = `${tempModule}/checkonly`;

const users: Record<string, { login: string; password: string; authorization: string }> = {};
/** Access tokens of the sysop user, by scope */
const tokens: Record<string, string> = {};
let port = 0;

/** Send a request without any normalization of the path (fetch and URL would remove the '..' parts) */
async function rawRequest(path: string, method: string, { user, token, headers, websocket }: { user?: string; token?: string; headers?: Record<string, string>; websocket?: boolean } = {}) {
  return await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port, path, method: websocket ? "GET" : "POST",
      headers: {
        ...websocket
          ? { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" }
          : { "Content-Type": "application/json" },
        ...user ? { Authorization: users[user].authorization } : {},
        ...token ? { Authorization: `Bearer ${token}` } : {},
        ...headers
      }
    }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString() }));
      res.on("error", reject);
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode!, body: "" });
    });
    req.on("error", reject);
    req.end(websocket ? undefined : JSON.stringify({ id: 1, method, params: [] }));
  });
}

async function setup() {
  await test.reset({ wrdSchema: null });

  //The test users only work on the web interface port set up by the HareScript test framework
  const testfw = await loadlib("mod::system/lib/testframework.whlib").RunTestframework([], {
    testusers: [{ login: "sysop", grantrights: ["system:sysop"] }, { login: "lowpriv" }]
  }) as HSVMObject;
  //lowpriv's token also gets the system:sysop scope, so it's the missing right that should deny access and not the token
  const webserverLib = loadlib("mod::webhare_testsuite/lib/system/webserver.whlib");
  for (const name of ["sysop", "lowpriv"]) {
    users[name] = {
      login: await testfw.GetUserLogin(name) as string,
      password: await testfw.GetUserPassword(name) as string,
      authorization: await webserverLib.CreateTestUserAuthorization(name) as string
    };
  }
  const sysopId = await (await testfw.GetUserObject("sysop") as HSVMObject).$get("entityid") as number;
  const wrdSchemaTag = await (await testfw.GetWRDSchema() as HSVMObject).$get("tag") as string;
  for (const scope of ["system:sysop", "platform:sysop", "platform:wrd.export"])
    tokens[scope] = (await createAPIToken(wrdSchemaTag, sysopId, "CI test_service_access", [scope], 1)).token;
  tokens.unscoped = (await createAPIToken(wrdSchemaTag, sysopId, "CI test_service_access", [], 1)).token;
  port = (await testfw.GetLocalhostWebinterface() as { portnumber: number }).portnumber;

  await installTestModule(tempModule, {
    "moduledefinition.xml": `<?xml version="1.0"?>
<module xmlns="http://www.webhare.net/xmlns/system/moduledefinition">
  <meta>
    <version>0.0.1</version>
  </meta>
  <services>
    <webservice name="jsauth" service="js/service.ts#Service" requirewhaccount="true" transports="jsonrpc">
      <accesscheck />
    </webservice>
    <webservice name="checkonly" library="mod::webhare_testsuite/lib/webservicetest.whlib" prefix="RPC_" transports="jsonrpc">
      <accesscheck>
        <requireright right="system:sysop" />
      </accesscheck>
    </webservice>
  </services>
  <backend>
    <webrule path="root:/.${tempModule}/" match="initial" router="/js/router.ts#echoRouter" />
    <webrule path="root:/.${tempModule}/secret/" match="initial" requirewhaccount="true" />
  </backend>
</module>`,
    "js/service.ts": `export class Service { hello() { return "hello"; } }`,
    "js/router.ts": `import { createWebResponse, type WebRequest } from "@webhare/router";
export async function echoRouter(req: WebRequest) { return createWebResponse("path: " + new URL(req.url).pathname); }`
  });

  //Wait for the webserver to apply the access rules of the new module
  await test.wait(async () => (await rawRequest(`/wh_services/${jsService}`, "hello")).status === 401);
}

async function testNormalAccess() {
  for (const suffix of ["", "/", "/logintest", "?x=1", "/logintest?x=/../"]) {
    const url = `/wh_services/${testService}${suffix}`;
    const result = await rawRequest(url, "logintest", { user: "sysop" });
    test.eq(200, result.status, url);
    test.assert(JSON.parse(result.body).result.user > 0, "The service should run as the logged in user");
    test.eq(403, (await rawRequest(url, "logintest", { user: "lowpriv" })).status, url);
    test.eq(401, (await rawRequest(url, "logintest")).status, url);
  }

  test.eq(200, (await rawRequest("/wh_services/webhare%5Ftestsuite/te%73t", "logintest", { user: "sysop" })).status, "Escaping harmless characters is fine");
  test.eq(200, (await rawRequest("/wh_services/webhare_testsuite/testnoauth", "logintest")).status);

  const jsresult = await rawRequest(`/wh_services/${jsService}`, "hello", { user: "lowpriv" });
  test.eq(200, jsresult.status);
  test.eq("hello", JSON.parse(jsresult.body).result);
}

/** An account password by itself would bypass the second factor, so Basic authentication is refused even for a sysop */
async function testAccountPasswordRefused() {
  const headers = { Authorization: `Basic ${Buffer.from(`${users.sysop.login}:${users.sysop.password}`).toString("base64")}` };
  test.eq(401, (await rawRequest(`/wh_services/${testService}`, "logintest", { headers })).status);
  test.eq(401, (await rawRequest(`/wh_services/${jsService}`, "hello", { headers })).status);
  test.eq(401, (await rawRequest(`/wh_services.whsock/${testService}/logintest.whsock`, "", { headers, websocket: true })).status);
}

/** Paths that contain the name of a service but that the webserver matches to the rules of another service, or to no service at all */
function getConfusingPaths(service: string) {
  return [
    `/wh_services/${service}/..%2f..%2fwrd%2fsync`,
    `/wh_services/${service}/../../wrd/sync`,
    `/wh_services/${service}/%2e%2e/%2e%2e/publisher/forms`,
    `/wh_services/${service}/..%2f..%2fpublisher%2fforms`,
    `/wh_services/${service}/#/../../../publisher/forms`,
    `/wh_services//${service}`,
    `/wh_services/./${service}`,
    `/wh_services/${service};x`,
    `/wh_services/${service}.whsock`,
    `/wh_services/${service}%2f..%2f..%2fpublisher%2fforms`,
    `/wh_services/${service}/!x`,
    `/wh_services/!x/${service}`,
  ];
}

async function testConfusingPaths() {
  for (const service of [testService, jsService]) {
    for (const path of getConfusingPaths(service)) {
      for (const user of [undefined, "lowpriv"]) {
        if (service === jsService && user)
          continue; //lowpriv is allowed to use this service

        const result = await rawRequest(path, service === jsService ? "hello" : "logintest", { user });
        test.assert([400, 401, 403, 404].includes(result.status), `Got status ${result.status} for '${path}' as '${user ?? "anonymous"}': ${result.body.substring(0, 200)}`);
      }
    }
  }
}

async function testHostHeader() {
  //The Host header ends up in the request URL, so it shouldn't be able to add a path to it
  for (const suffix of [`/wh_services/${testService}?`, `/wh_services/${testService}#`, "/", "?", "#", "\\", "@localhost"])
    test.eq(400, (await rawRequest("/wh_services/wrd/sync", "logintest", { user: "lowpriv", headers: { Host: `localhost:${port}${suffix}` } })).status, suffix);
}

/** The webserver should refuse paths that a handler can read as another path than the one that access was checked for */
async function testAmbiguousPaths() {
  const base = `/.${tempModule}`;
  const publicResult = await rawRequest(`${base}/public/a%23b%5Cc//x`, "");
  test.eq({ status: 200, body: `path: ${base}/public/a%23b%5Cc//x` }, publicResult);
  test.eq(303, (await rawRequest(`${base}/secret/x`, "")).status, "Should redirect to the login page");

  for (const path of [
    "/secret/x#/../../public",
    "/public%2/../secret/x",
    "/secret%",
    "/secret/../public",
    "/secret/..%2fpublic",
    "/secret/%2e%2e/public",
    "/./public",
    "/public\\..\\secret/x",
  ])
    test.eq(400, (await rawRequest(base + path, "")).status, path);

  test.eq(400, (await rawRequest("/.webhare_testsuite/restapi/%3Fx", "")).status, "The REST API can't tell an escaped '?' from the start of the query");
}

async function testCheckWithoutAccount() {
  //No access rule logs in the user for this service, so they can't pass the check. This used to be ignored
  test.eq(403, (await rawRequest(`/wh_services/${checkOnlyService}`, "logintest")).status);
  test.eq(403, (await rawRequest(`/wh_services/${checkOnlyService}`, "logintest", { user: "lowpriv" })).status);
}

async function testWebsockets() {
  for (const suffix of ["", "/", "/logintest.whsock"]) {
    const url = `/wh_services.whsock/${testService}${suffix}`;
    test.eq(401, (await rawRequest(url, "", { websocket: true })).status, url);
    test.eq(403, (await rawRequest(url, "", { websocket: true, user: "lowpriv" })).status, url);
  }
  test.eq(101, (await rawRequest(`/wh_services.whsock/${testService}/logintest.whsock`, "", { websocket: true, user: "sysop" })).status);

  for (const path of getConfusingPaths(testService).map(p => p.replaceAll("/wh_services/", "/wh_services.whsock/")))
    for (const user of [undefined, "lowpriv"])
      test.assert([400, 401, 403, 404].includes((await rawRequest(path, "", { websocket: true, user })).status), path);
}

/** Most services only check the rights of the user, so they should refuse tokens that weren't meant for them. Even those of a sysop */
async function testTokenScopes() {
  async function getStatus(service: string, token: string, { viaUrl = false } = {}) {
    const method = service === jsService ? "hello" : "logintest";
    const result = await rawRequest(`/wh_services/${service}${viaUrl ? `?access_token=${encodeURIComponent(token)}` : ""}`, method, viaUrl ? {} : { token });
    //wrd/sync doesn't support JSON-RPC, but only says so after accepting the login
    return result.body.includes("transport jsonrpc is not accepted") ? 200 : result.status;
  }

  //Log in to WRD sync first: the webserver remembers that login and shouldn't reuse it for other services
  const exportToken = tokens["platform:wrd.export"];
  for (let i = 0; i < 2; ++i)
    test.eq(200, await getStatus("wrd/sync", exportToken), "WRD sync should accept export tokens");

  for (const service of [testService, jsService])
    for (const viaUrl of [false, true]) {
      test.eq(401, await getStatus(service, exportToken, { viaUrl }), service);
      test.eq(401, await getStatus(service, tokens.unscoped, { viaUrl }), service);
    }
  test.eq(401, await getStatus("wrd/sync", tokens.unscoped));

  for (const scope of ["system:sysop", "platform:sysop"])
    for (const service of [testService, jsService, "wrd/sync"])
      for (const viaUrl of [false, true])
        test.eq(200, await getStatus(service, tokens[scope], { viaUrl }), `${service} with scope '${scope}'`);

  //The access script only looks at the token in the URL, but all valid tokens in the request need an accepted scope
  const sysopTokenUrl = `/wh_services/${testService}?access_token=${encodeURIComponent(tokens["platform:sysop"])}`;
  for (const token of [exportToken, tokens.unscoped])
    test.eq(403, (await rawRequest(sysopTokenUrl, "logintest", { token })).status);
  test.eq(200, (await rawRequest(sysopTokenUrl, "logintest", { token: "invalid" })).status, "Invalid tokens have no scopes to check");

  const wsUrl = `/wh_services.whsock/${testService}/logintest.whsock`;
  test.eq(401, (await rawRequest(wsUrl, "", { websocket: true, token: exportToken })).status);
  test.eq(101, (await rawRequest(wsUrl, "", { websocket: true, token: tokens["platform:sysop"] })).status);

  for (const service of [testService, jsService])
    for (const path of getConfusingPaths(service)) {
      const result = await rawRequest(path, service === jsService ? "hello" : "logintest", { token: exportToken });
      test.assert([400, 401, 403, 404].includes(result.status), `Got status ${result.status} for '${path}'`);
    }
}

test.runTests([
  setup,
  testNormalAccess,
  testAccountPasswordRefused,
  testConfusingPaths,
  testHostHeader,
  testAmbiguousPaths,
  testCheckWithoutAccount,
  testWebsockets,
  testTokenScopes,
]);
