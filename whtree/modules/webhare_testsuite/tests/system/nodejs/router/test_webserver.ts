import { createTrustedPortDispatcher, fetch } from "@webhare/test-backend";
import { backendConfig, broadcast } from "@webhare/services";
import { loadlib } from "@webhare/harescript";
import { createClient } from "@webhare/jsonrpc-client";
import { generateRandomId } from "@webhare/std";
import * as test from "@webhare/test";
import { isIP } from "node:net";

interface GetRequestDataResponse {
  localport: number;
  localip: string;
  remoteport: number;
  remoteip: string;
  clienturl: string;
  serverurl: string;
  method: string;
}

async function testRemoteIP() {
  const url = new URL("tollium_todd.res/webhare_testsuite/tests/getrequestdata.shtml", backendConfig.backendURL);
  const response = await fetch(url, { headers: { accept: "application/json" } });

  test.eq(200, response.status);
  test.eq("application/json", response.headers.get("content-type"));

  const grd = await response.json() as GetRequestDataResponse;
  test.eq("GET", grd.method);
  test.eq(url.href, grd.clienturl);

  //the IP we're connecting from - depends on the interface used to reach the backend, so we can only verify it's a valid IP
  test.assert(isIP(grd.remoteip) !== 0, `remoteip '${grd.remoteip}' is not a valid IP address`);
  test.assert(isIP(grd.localip) !== 0, `localip '${grd.localip}' is not a valid IP address`);
  test.eq(parseInt(url.port || (url.protocol === "https:" ? "443" : "80")), grd.localport);
}

async function testTrustedPort() {
  const url = new URL("tollium_todd.res/webhare_testsuite/tests/getrequestdata.shtml", backendConfig.backendURL);
  const dispatcher = createTrustedPortDispatcher({ sourceIP: "10.11.12.13" });

  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, dispatcher });
    test.eq(200, response.status);

    const grd = await response.json() as GetRequestDataResponse;
    test.eq("GET", grd.method);
    //the trusted port should rewrite the request to look like it came in on the original url from our mocked source IP
    test.eq(url.href, grd.clienturl);
    test.eq("10.11.12.13", grd.remoteip);
  } finally {
    await dispatcher.close();
  }
}

async function testEventServer() {
  const eventsurl = new URL("wh_events/", backendConfig.backendURL);

  //Listening still works, and messages sent through the 'wh:eventserver' broadcast arrive
  const groupid = "wts-" + generateRandomId();
  broadcast("wh:eventserver", { groupid, data: JSON.stringify({ hello: "world" }) });
  const listenurl = new URL(`?groups=${groupid}/0&timeout=10`, eventsurl);
  const listenresponse = await fetch(listenurl);
  test.eq(200, listenresponse.status);
  const received = await listenresponse.json() as { msgs: Array<{ gid: string; msg: string }> };
  test.eq([{ gid: groupid, msg: JSON.stringify({ hello: "world" }) }], received.msgs.map(m => ({ gid: m.gid, msg: m.msg })));

  //Posting over HTTP is refused, even with the token the old eventserver accepted ("WRIT5245" xored with the group name)
  const token = Buffer.from("WRIT5245");
  for (const [idx, char] of Buffer.from(groupid).entries())
    token[idx % 8] ^= char;
  const posturl = new URL(`?postgroup=${groupid}&token=${token.toString("hex")}`, eventsurl);
  test.eq(405, (await fetch(posturl, { method: "POST", body: "{}" })).status);
  test.eq(405, (await fetch(new URL(posturl.search + "&method=post&data=%7B%7D", eventsurl))).status);

  //The group all backend shells listen to can't be derived from a public constant anymore
  const broadcastall = await loadlib("mod::tollium/lib/internal/support.whlib").GetBroadcastAllTarget() as string;
  test.assert(broadcastall.length >= 20);
  test.assert(broadcastall !== "nYiNg5FT0YnfZtd-0W2I5DRCGVw", "GetBroadcastAllTarget still returns the hash of a fixed string");

  //The shell no longer gets any eventserver groups, and the portal doesn't register a frontend before you've logged in
  const testportal = await loadlib("mod::tollium/lib/internal/headlesscontroller.whlib").GetTestTolliumPortalURL() as string;
  const portal = createClient<{
    startPortal(options: object): Promise<{ isloggedin: boolean; settings: Record<string, unknown> }>;
    getCurrentShellSettings(options: object): Promise<Record<string, unknown>>;
  }>(testportal);
  const frontendid = generateRandomId();
  const startresult = await portal.startPortal({ frontendid });
  test.eq(false, startresult.isloggedin);
  test.assert(!("eventgroups" in startresult.settings));
  test.eq(null, startresult.settings.frontendlink);
  test.eq(null, (await portal.getCurrentShellSettings({ frontendid })).frontendlink);
}

test.runTests([testRemoteIP, testTrustedPort, testEventServer]);
