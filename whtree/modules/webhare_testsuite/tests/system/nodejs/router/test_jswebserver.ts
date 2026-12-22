import * as test from "@mod-webhare_testsuite/js/wts-backend";
import * as whfs from "@webhare/whfs";
import * as webserver from "@mod-platform/js/webserver/webserver";
import * as undici from "undici";
import type { WebRequest } from "@webhare/router";

interface GetRequestDataResponse {
  method: string;
  webvars: Array<{ ispost: boolean; name: string; value: string }>;
}

async function testOurWebserver() {
  const { config, port_http, port_https } = await test.createTestWebserverConfig();
  const ws = new webserver.WebServer("webhare_testsuite:testwebserver", { forceConfig: config });
  ws.unref();

  const markdowndoc = await whfs.openFile("site::webhare_testsuite.testsite/testpages/markdownpage");
  const markdowndocurl = new URL(markdowndoc.link!);
  const testorigin = markdowndocurl.protocol + "//127.0.0.1:" + (markdowndocurl.protocol === "https:" ? port_https : port_http);

  //CI publishes the testsite on http, but development servers often use https with a self-signed cert
  const insecureagent = new undici.Agent({
    connect: {
      rejectUnauthorized: false
    }
  });

  const response = await (await undici.request(testorigin + markdowndocurl.pathname, {
    headers: { host: markdowndocurl.host },
    dispatcher: insecureagent
  })).body.text();
  test.eq(/<html.*>.*<h2.*>Markdown file<\/h2>/, response);

  const testsuiteresources = testorigin + "/tollium_todd.res/webhare_testsuite/tests/";
  let fetcher = await undici.request(testsuiteresources + "getrequestdata.shtml", {
    headers: { host: markdowndocurl.host, accept: "application/json" },
    dispatcher: insecureagent
  });

  test.eq(200, fetcher.statusCode);
  test.eq("application/json", fetcher.headers["content-type"]);
  let grd = await fetcher.body.json() as GetRequestDataResponse;
  test.eq("GET", grd.method);

  grd = await (await undici.request(testsuiteresources + "getrequestdata.shtml", {
    headers: {
      host: markdowndocurl.host,
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded"
    },
    body: "a=1&b=2",
    method: "POST",
    dispatcher: insecureagent
  })).body.json() as GetRequestDataResponse;
  test.eq("POST", grd.method);


  { //Verify redirect
    const res = await (await undici.request(testsuiteresources + "webserver.shtml?type=redirect&status=301", {
      headers: {
        host: markdowndocurl.host,
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded"
      },
      body: "a=1&b=2",
      method: "POST",
      dispatcher: insecureagent
    }));

    test.eq(301, res.statusCode);
    test.eq("http://www.test.invalid/301", res.headers.location);
  }

  //Verify cookie processing
  fetcher = await undici.request(testsuiteresources + "cookies.shtml?type=setcookie3", {
    headers: { host: markdowndocurl.host, accept: "application/json" },
    dispatcher: insecureagent
  });
  test.eq(7, fetcher.headers["set-cookie"]?.length);
  test.eq("sc3-test2=val2-overwrite;Path=/;HttpOnly", fetcher.headers["set-cookie"]?.[1]);

  //TODO without explicitly closing the servers we linger for 4 seconds if we did a request ... but not sure why. and now ws.close isn't enough either so we're missing something...
  console.log("jswebserver test done");
  ws.close();
}

async function testOriginOnOwnPort() {
  //On a port without virtual hosting the request URL has the hostname from the base URL, but we should also accept the one the visitor used as origin
  const { config, port_http } = await test.createTestWebserverConfig();
  config.ports = [{ ...config.ports[0], virtualhost: false }];
  config.hosts = [{ ...config.hosts[0], baseurl: `http://127.0.0.1:${port_http}/`, port: config.ports[0].id }];

  const requests = new Array<WebRequest>;
  const ws = new webserver.WebServer("webhare_testsuite:testwebserver_ownport", { forceConfig: config, logger: { logRequest: req => void requests.push(req) } });
  ws.unref();
  await test.wait(() => [...ws.ports].every(_ => _.server.listening));

  for (const [origin, expect] of [
    [`http://localhost:${port_http}`, `http://localhost:${port_http}/page`],
    [`http://127.0.0.1:${port_http}`, `http://127.0.0.1:${port_http}/page`],
    ["https://www.example.org", null]
  ] as const) {
    const response = await undici.request(`http://127.0.0.1:${port_http}/.webhare_testsuite/tests/js/?type=debug`, { headers: { host: `localhost:${port_http}`, origin } });
    await response.body.dump();
    const req = requests.pop();
    test.assert(req);
    test.eq(`http://127.0.0.1:${port_http}/.webhare_testsuite/tests/js/?type=debug`, req.url);
    test.eq(expect, req.getOriginURL("/page"), `Origin: ${origin}`);
  }
  ws.close();
}

test.runTests([
  testOurWebserver,
  testOriginOnOwnPort
]);
