import bridge, { type IPCMessagePacket } from "@mod-system/js/internal/whmanager/bridge";
import type { IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { loadlib } from "@webhare/harescript";
import { broadcast, openBackendService } from "@webhare/services";
import type { } from "@mod-tollium/js/internal/tolliumapps/service"; //to ensure openBackendService knows the tollium:apps service
import { generateRandomId } from "@webhare/std";
import * as test from "@webhare/test";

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

test.runTests([testFrontends]);
