import bridge, { type IPCMessagePacket } from "@mod-system/js/internal/whmanager/bridge";
import type { IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { loadlib } from "@webhare/harescript";
import { broadcast, openBackendService } from "@webhare/services";
import type { } from "@mod-tollium/js/internal/tolliumapps/service"; //to ensure openBackendService knows the tollium:apps service
import { debugFlags } from "@webhare/env";
import { generateRandomId } from "@webhare/std";
import { createClient } from "@webhare/jsonrpc-client";
import * as test from "@webhare/test";
import { getTestSiteHS } from "@mod-webhare_testsuite/js/wts-backend";

type LinkResponse = {
  type: string;
  forcesend: boolean;
  data: Array<{ linkid: string; status: string; ack: number; messages: Array<{ seqnr: number; data: IPCMarshallableRecord }> }>;
};

/** Connect to the frontend links of the tollium:apps service the way comm.whsock does */
async function connectFrontendLink(linkid: string, frontendid: string) {
  const link = bridge.connect("tollium:link.F", { global: true });
  const responses: LinkResponse[] = [];
  link.on("message", (packet: IPCMessagePacket) => responses.push(packet.message as unknown as LinkResponse));
  await link.activate();
  link.send({ type: "linkmessages", data: [{ linkid, frontendid, messages: [], ack: 0, needack: false }], ispersistentlink: true, frontendids: [frontendid] });
  return {
    link,
    async nextResponse() {
      await test.wait(() => responses.length > 0);
      return responses.shift()!;
    }
  };
}

async function testFrontends() {
  using service = await openBackendService("tollium:apps");
  const frontendid = generateRandomId();
  const userkey = "wts-user-" + generateRandomId();
  const group = "wts-group-" + generateRandomId();

  //Registering gives a link id on the service's port, registering again gives the same link
  const { linkid } = await service.registerFrontend(frontendid, userkey, [group]);
  test.assert(linkid.startsWith(`F/${frontendid}/`));
  test.eq({ linkid }, await service.registerFrontend(frontendid, userkey, [group]));
  //but a frontend can't be taken over by another user
  await test.throws(/belongs to another user/, service.registerFrontend(frontendid, "wts-otheruser", [group]));

  test.eq([{ frontendid, userkey, groups: [group], connected: false }], (await service.listFrontends()).filter(f => f.frontendid === frontendid).map(f => ({ frontendid: f.frontendid, userkey: f.userkey, groups: f.groups, connected: f.connected })));

  //Connect like the browser does, through comm.whsock
  const conn = await connectFrontendLink(linkid, frontendid);
  await test.wait(async () => (await service.listFrontends()).find(f => f.frontendid === frontendid)?.connected === true);

  //Messages pushed to other groups don't arrive, messages to our group do
  broadcast("tollium:shell.push", { groupid: "wts-othergroup", message: { type: "wts:other" } });
  broadcast("tollium:shell.push", { groupid: group, message: { type: "wts:test", value: 42 } });
  let response = await conn.nextResponse();
  test.eq("linkmessages", response.type);
  test.eq([{ seqnr: 1, data: { type: "broadcast", message: { type: "wts:test", value: 42 } } }], response.data.find(d => d.linkid === linkid)?.messages);

  //BroadcastToAllSessions reaches frontends that registered for the broadcast-all group
  const broadcastall = await loadlib("mod::tollium/lib/internal/support.whlib").GetBroadcastAllTarget() as string;
  await service.registerFrontend(frontendid, userkey, [broadcastall, group]);
  await loadlib("mod::tollium/lib/internal/support.whlib").BroadcastToAllSessions({ type: "wts:all" });
  response = await conn.nextResponse();
  test.eq([{ seqnr: 2, data: { type: "broadcast", message: { type: "wts:all" } } }], response.data.find(d => d.linkid === linkid)?.messages);

  //Unregistering closes the link
  await service.unregisterFrontend(frontendid, userkey);
  response = await conn.nextResponse();
  test.eq("gone", response.data.find(d => d.linkid === linkid)?.status);
  test.eq(undefined, (await service.listFrontends()).find(f => f.frontendid === frontendid));
  conn.link.close();

  //Unknown links are reported gone
  const unknownid = generateRandomId();
  const unknown = await connectFrontendLink(`F/${unknownid}/x`, unknownid);
  test.eq("gone", (await unknown.nextResponse()).data.find(d => d.linkid === `F/${unknownid}/x`)?.status);
  unknown.link.close();
}

const appDetails = { user: { login: "wts-login", realname: "WTS User", wrdentityid: 0, authobjectid: 0 }, browser: "wts-browser", remoteip: "127.0.0.1", started: new Date, expires: null };

async function testAppStarters() {
  using service = await openBackendService("tollium:apps");
  const frontendid = generateRandomId();
  const userkey = "wts-user-" + generateRandomId();
  const appid = "wts-app-" + generateRandomId();

  //Only application starters can report applications
  await test.throws(/Only an application starter/, service.appStarted(appid, frontendid, "wts:app", appDetails));

  //A starter can send a message to a frontend before it registered (eg. after the service restarted), it's delivered later
  const starter = await openBackendService("tollium:apps");
  await starter.registerAppStarter("wts-starter");
  await starter.appStarted(appid, frontendid, "wts:app", appDetails);
  test.eq([{ appid, frontendid, app: "wts:app", starterid: "wts-starter" }], (await service.listApps()).filter(a => a.appid === appid).map(a => ({ appid: a.appid, frontendid: a.frontendid, app: a.app, starterid: a.starterid })));
  await starter.sendToFrontend(frontendid, { type: "debugstatus", appid: "A:" + appid, attached: true, paused: false });

  const { linkid } = await service.registerFrontend(frontendid, userkey, []);
  const conn = await connectFrontendLink(linkid, frontendid);
  let response = await conn.nextResponse();
  test.eq([{ seqnr: 1, data: { type: "debugstatus", appid: "A:" + appid, attached: true, paused: false } }], response.data.find(d => d.linkid === linkid)?.messages);

  //When the starter's connection closes (eg. it crashed), its applications are reported gone
  starter.close();
  response = await conn.nextResponse();
  test.eq([{ seqnr: 2, data: { type: "startergone", appid: "A:" + appid } }], response.data.find(d => d.linkid === linkid)?.messages);
  test.eq([], (await service.listApps()).filter(a => a.appid === appid));

  //A stopped application isn't reported gone
  const starter2 = await openBackendService("tollium:apps");
  await starter2.registerAppStarter("wts-starter2");
  await starter2.appStarted(appid + "-2", frontendid, "wts:app", appDetails);
  await starter2.appStopped(appid + "-2");
  test.eq([], (await service.listApps()).filter(a => a.appid === appid + "-2"));
  starter2.close();

  //A frontend without a user (portal without login) can log in, but not the other way around
  const anonid = generateRandomId();
  const anonlink = await service.registerFrontend(anonid, "", []);
  const loggedin = await service.registerFrontend(anonid, userkey, []);
  test.assert(anonlink.linkid !== loggedin.linkid);
  await test.throws(/belongs to another user/, service.registerFrontend(anonid, "", []));

  await service.unregisterFrontend(frontendid, userkey);
  await service.unregisterFrontend(anonid, userkey);
  conn.link.close();
}

async function testRunningApps() {
  //Start an application through the testsuite's portal (which has no login, so the frontend is registered without a user)
  const testportal = (await getTestSiteHS()).webRoot + "testsuiteportal/";
  const portal = createClient<{
    startApp(appname: string, options: object): Promise<{ status: string; appid: string; linkid: string; frontendid: string }>;
  }>(testportal);
  const frontendid = generateRandomId();
  const started = await portal.startApp("webhare_testsuite:appstarttest", { frontendid, protocolversion: 1, browser: "wts-browser", params: { debug: false } });
  test.eq("ok", started.status, `startApp failed: ${JSON.stringify(started)}`);
  test.assert(started.linkid.startsWith(`F/${frontendid}/`), "startApp returns the frontend's shell link");

  //The application starter reported it, with its details
  using service = await openBackendService("tollium:apps");
  await test.wait(async () => (await service.listApps()).some(a => a.appid === started.appid));
  const app = (await service.listApps()).find(a => a.appid === started.appid)!;
  test.eqPartial({ app: "webhare_testsuite:appstarttest", frontendid, browser: "wts-browser" }, app);
  test.assert(app.started instanceof Date);

  //Statistics come from the application starter, but only for native applications
  const statistics = await service.getAppStatistics(started.appid) as { heap?: unknown } | null;
  if (debugFlags["tollium:usewasm"])
    test.eq(null, statistics);
  else
    test.assert(statistics && "heap" in statistics, "Expected statistics for a native application");
  test.eq(null, await service.getAppStatistics("wts-no-such-app"));

  //Abort it, then it's gone
  test.eq(true, await service.abortApp(started.appid));
  await test.wait(async () => !(await service.listApps()).some(a => a.appid === started.appid));
  test.eq(false, await service.abortApp(started.appid));
}

test.runTests([testFrontends, testAppStarters, testRunningApps]);
