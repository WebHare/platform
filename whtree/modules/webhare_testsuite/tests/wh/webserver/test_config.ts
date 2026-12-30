import * as test from "@mod-webhare_testsuite/js/wts-backend";

import { getCachedHostedSites, getHostedSites, isExplicitlyHostedURL } from "@mod-platform/js/webserver/config";
import { compareHSandTSConfig } from "@mod-platform/js/webserver/config-compat";
import { whwebserverconfig_trustedportid } from "@mod-system/js/internal/webhareconstants";
import { loadlib } from "@webhare/harescript";
import { CodeContext } from "@webhare/services/src/codecontexts";

async function testCachedHostedSites() {
  //The lookup shouldn't open a database connection in its caller's context, as that may be a long-lived one. Nothing has filled this process's cache yet
  await using context = new CodeContext("testCachedHostedSites");
  const sites = await context.run(() => getCachedHostedSites());
  test.assert(sites.hosts.length > 0);
  test.eq(0, context.storage.size);
}

async function testExplicitlyHostedURL() {
  await test.createWebServer({ virtualHosts: ["hostedurl.example.net"], aliases: ["hostedurl-alias.example.net", "*.hostedurl-wildcard.example.net", "2001:db8::5"], port: 0 });

  const base = await getHostedSites();
  //add some setups we can't actually listen on
  const extra = [
    { id: 1000001, baseurl: "https://secure.example.net/", port: 0, hostname: "secure.example.net", listenhosts: ["SECURE.EXAMPLE.NET"], isinterface: false },
    { id: 1000002, baseurl: "http://ownport.example.net:8000/", port: 1000003, hostname: "ownport.example.net", listenhosts: ["OWNPORT.EXAMPLE.NET:8000", "*:8000"], isinterface: false },
    { id: 1000003, baseurl: "http://[::1]:8001/", port: 1000004, hostname: "[::1]", listenhosts: ["[::1]:8001", "*:8001"], isinterface: false }
  ];
  const info = { hosts: [...base.hosts, ...extra], ports: [...base.ports, { id: 1000005, virtualhost: true, port: 8443 }] };
  const trustedPort = info.ports.find(_ => _.id === whwebserverconfig_trustedportid)!.port;

  const confighelpers = loadlib("mod::system/lib/internal/webserver/confighelpers.whlib");
  for (const [url, expect] of [
    ["http://hostedurl.example.net/page?a=b", true],
    ["https://hostedurl-alias.example.net/", true],
    ["http://hostedurl-alias.example.net:8443/", true],
    ["https://secure.example.net/", true],
    ["https://secure.example.net:8443/", true],
    ["http://ownport.example.net:8000/", true],
    ["http://[::1]:8001/", true],
    ["http://[2001:db8::5]/", true],
    ["http://[2001:db8::5]:8443/", true],
    ["http://site1.hostedurl-wildcard.example.net/", false],
    ["http://*.hostedurl-wildcard.example.net/", false],
    ["http://secure.example.net/", false], //the webserver has a https: base URL
    ["https://secure.example.net:80/", false],
    ["https://secure.example.net:8444/", false],
    [`https://secure.example.net:${trustedPort}/`, false],
    ["https://secure.example.net@www.example.org/", false],
    ["http://ownport.example.net/", false],
    ["http://www.example.org:8000/", false],
    ["http://[::2]:8001/", false],
    ["http://[2001:db8::6]/", false],
    ["http://[2001:db8::5]:8444/", false],
    ["ftp://secure.example.net/", false]
  ] as const) {
    test.eq(expect, isExplicitlyHostedURL(info, new URL(url)), url);
    test.eq(expect, await confighelpers.IsExplicitlyHostedURL(info, url), `HareScript: ${url}`);
  }
}

test.runTests([
  // this API is split off so we can use it in different reconfiguration tests too
  testCachedHostedSites, //must be first, it needs an empty cache
  compareHSandTSConfig,
  testExplicitlyHostedURL
]);
