/* Tests the TypeScript implementation of the server end of the Tollium link protocol. We play the part of comm.whsock
   and RunToddComm by connecting to the dispatcher's IPC port ourselves. communication.whscr tests the HareScript
   implementation the same way. */

import bridge from "@mod-system/js/internal/whmanager/bridge";
import type { IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { LinkDispatcher, type LinkEndpoint, type LinkProtocolIPC } from "@mod-tollium/js/internal/tolliumapps/linkprotocol";
import type { TolliumToddService } from "@mod-tollium/web/ui/js/types";
import { createClient } from "@webhare/jsonrpc-client";
import { generateRandomId } from "@webhare/std";
import * as test from "@mod-webhare_testsuite/js/wts-backend";

type LinkRequest = LinkProtocolIPC["ConnectEndPoint"] extends { send(message: infer T): bigint } ? T : never;
type LinkResponse = LinkProtocolIPC["ConnectEndPointMessageType"];

/** Connect to a dispatcher the way comm.whsock (persistent) or RunToddComm (non-persistent) do */
async function connectTransport(portId: string, frontendIds: string[], persistent: boolean) {
  const link = bridge.connect<LinkProtocolIPC>(`tollium:link.${portId}`, { global: true });
  const responses: LinkResponse[] = [];
  let closed = false;
  link.on("message", packet => responses.push(packet.message));
  link.on("close", () => closed = true);
  await link.activate();
  return {
    link,
    responses,
    isClosed: () => closed,
    send(data: LinkRequest["data"]) {
      link.send({ type: "linkmessages", data, ispersistentlink: persistent, frontendids: frontendIds });
    },
    async nextResponse() {
      await test.wait(() => responses.length > 0);
      return responses.shift()!;
    }
  };
}

/** Create an endpoint that records the messages it receives */
function createEndpoint(dispatcher: LinkDispatcher, linkId: string, frontendId: string, timeoutMs = 60_000) {
  const endpoint = dispatcher.createEndpoint(`${dispatcher.portId}/${linkId}`, frontendId, timeoutMs);
  const received: IPCMarshallableRecord[] = [];
  const seqnrs: number[] = [];
  endpoint.onMessage = (data, seqnr) => {
    received.push(data);
    seqnrs.push(seqnr);
  };
  return { endpoint, received, seqnrs };
}

async function startDispatcher() {
  const dispatcher = new LinkDispatcher("wts-" + generateRandomId());
  await dispatcher.start();
  return dispatcher;
}

function linkData(endpoint: LinkEndpoint, messages: Array<{ seqnr: number; data: IPCMarshallableRecord }>, ack: number, needack = false) {
  return { linkid: endpoint.linkId, frontendid: endpoint.frontendId, messages, ack, needack };
}

async function testNonPersistentTransport() {
  const dispatcher = await startDispatcher();
  const { endpoint, received, seqnrs } = createEndpoint(dispatcher, "l1", "f1");

  test.throws(/doesn't belong to port/, () => dispatcher.createEndpoint("otherport/l1", "f1", 1000));
  test.throws(/already registered/, () => dispatcher.createEndpoint(endpoint.linkId, "f1", 1000));

  ////////////////////////////////////////////////////////////////
  // STORY: A request delivers the browser's messages, and the next message for the browser is its response
  const t1 = await connectTransport(dispatcher.portId, ["f1"], false);
  t1.send([linkData(endpoint, [{ seqnr: 1, data: { msg: "ma1" } }], 0)]);
  await test.wait(() => received.length === 1);
  test.eq([{ msg: "ma1" }], received);

  endpoint.queueMessage({ msg: "mb1" });
  test.eq({
    type: "linkmessages",
    forcesend: true,
    data: [{ linkid: endpoint.linkId, status: "response", ack: 1, messages: [{ seqnr: 1, data: { msg: "mb1" } }] }]
  }, await t1.nextResponse());
  await test.wait(() => t1.isClosed(), "A non-persistent transport closes after its response");

  ////////////////////////////////////////////////////////////////
  // STORY: Messages the browser didn't acknowledge are sent again over the next transport
  endpoint.queueMessage({ msg: "mb2" });
  test.eq(true, endpoint.hasMessagesInQueue());

  const t2 = await connectTransport(dispatcher.portId, ["f1"], false);
  t2.send([linkData(endpoint, [], 0)]);
  test.eq({
    type: "linkmessages",
    forcesend: true,
    data: [{
      linkid: endpoint.linkId, status: "response", ack: 1, messages: [
        { seqnr: 1, data: { msg: "mb1" } },
        { seqnr: 2, data: { msg: "mb2" } }
      ]
    }]
  }, await t2.nextResponse());
  await test.wait(() => t2.isClosed());

  ////////////////////////////////////////////////////////////////
  // STORY: Messages the browser sends again are delivered only once, and acknowledged messages are dropped
  const t3 = await connectTransport(dispatcher.portId, ["f1"], false);
  t3.send([linkData(endpoint, [{ seqnr: 1, data: { msg: "ma1" } }, { seqnr: 2, data: { msg: "ma2" } }], 2)]);
  await test.wait(() => received.length === 2);
  test.eq([{ msg: "ma1" }, { msg: "ma2" }], received);
  test.eq([1, 2], seqnrs, "onMessage gets each message's sequence number");
  test.eq(false, endpoint.hasMessagesInQueue());

  await test.sleep(200);
  test.eq([], t3.responses, "Nothing to send and no ack requested, so no response yet");
  t3.link.close();

  dispatcher.close();
}

async function testPersistentTransport() {
  const dispatcher = await startDispatcher();
  const { endpoint: e1 } = createEndpoint(dispatcher, "l1", "f1");
  const { endpoint: e3, received: received3 } = createEndpoint(dispatcher, "l3", "f2");

  ////////////////////////////////////////////////////////////////
  // STORY: A persistent transport stays open and sends each new message as it is queued
  const t1 = await connectTransport(dispatcher.portId, ["f1"], true);
  t1.send([linkData(e1, [], 0)]);
  await test.wait(() => e1.transport !== null);

  e1.queueMessage({ msg: "mb1" });
  test.eq([{ seqnr: 1, data: { msg: "mb1" } }], (await t1.nextResponse()).data[0].messages);
  e1.queueMessage({ msg: "mb2" });
  test.eq([{ seqnr: 2, data: { msg: "mb2" } }], (await t1.nextResponse()).data[0].messages, "Only the new message, the first one was already sent over this transport");
  test.eq(false, t1.isClosed());

  ////////////////////////////////////////////////////////////////
  // STORY: A new transport for the same frontend cancels the older one
  const t2 = await connectTransport(dispatcher.portId, ["f2", "f1"], true);
  t2.send([linkData(e3, [{ seqnr: 1, data: { msg: "mc1" } }], 0)]);
  await test.wait(() => received3.length === 1);
  test.eq({ type: "cancel", forcesend: true, data: [] }, await t1.nextResponse());
  await test.wait(() => t1.isClosed());

  ////////////////////////////////////////////////////////////////
  // STORY: A closed endpoint is reported gone
  e3.close();
  test.eq({
    type: "linkmessages",
    forcesend: true,
    data: [{ linkid: e3.linkId, frontendid: "f2", status: "gone", ack: 0, messages: [] }]
  }, await t2.nextResponse());
  t2.link.close();

  ////////////////////////////////////////////////////////////////
  // STORY: An unknown link is reported gone
  const t3 = await connectTransport(dispatcher.portId, ["f9"], true);
  t3.send([{ linkid: `${dispatcher.portId}/nosuchlink`, frontendid: "f9", messages: [], ack: 0, needack: false }]);
  test.eq([{ linkid: `${dispatcher.portId}/nosuchlink`, frontendid: "f9", status: "gone", ack: 0, messages: [] }], (await t3.nextResponse()).data);
  t3.link.close();

  ////////////////////////////////////////////////////////////////
  // STORY: Closing the dispatcher also closes links that haven't sent anything yet
  const t4 = await connectTransport(dispatcher.portId, ["f1"], true);
  dispatcher.close();
  await test.wait(() => t4.isClosed());
}

async function testTimeouts() {
  const dispatcher = await startDispatcher();

  ////////////////////////////////////////////////////////////////
  // STORY: An endpoint that never gets a transport times out
  let timeouts = 0;
  const { endpoint: e5 } = createEndpoint(dispatcher, "l5", "f1", 100);
  e5.onTimeout = () => ++timeouts;
  await test.wait(() => timeouts === 1);
  e5.close();

  ////////////////////////////////////////////////////////////////
  // STORY: While a transport is connected an endpoint doesn't time out, after it disconnects it does
  timeouts = 0;
  const { endpoint: e6 } = createEndpoint(dispatcher, "l6", "f1", 200);
  e6.onTimeout = () => ++timeouts;
  const t1 = await connectTransport(dispatcher.portId, ["f1"], true);
  t1.send([linkData(e6, [], 0)]);
  await test.wait(() => e6.transport !== null);
  await test.sleep(400);
  test.eq(0, timeouts);

  t1.link.close();
  await test.wait(() => timeouts === 1);
  e6.close();

  ////////////////////////////////////////////////////////////////
  // STORY: A message that needs an acknowledgement is acknowledged after about 100ms, even with nothing to send
  const { endpoint: e7, received: received7 } = createEndpoint(dispatcher, "l7", "f1");
  const t2 = await connectTransport(dispatcher.portId, ["f1"], false);
  const start = Date.now();
  t2.send([linkData(e7, [{ seqnr: 1, data: { msg: "m7_1" } }], 0, true)]);
  const response = await t2.nextResponse();
  const elapsed = Date.now() - start;
  test.eq([{ msg: "m7_1" }], received7);
  test.eq({ type: "linkmessages", forcesend: true, data: [{ linkid: e7.linkId, status: "response", ack: 1, messages: [] }] }, response);
  test.assert(elapsed >= 90, `Acknowledged after ${elapsed}ms, expected to wait about 100ms`);
  await test.wait(() => t2.isClosed());
  e7.close();

  dispatcher.close();
}

/** An application hands its first messages to the browser with the response that starts it */
async function testInitialMessage() {
  const dispatcher = await startDispatcher();
  const { endpoint } = createEndpoint(dispatcher, "app", "f1");

  ////////////////////////////////////////////////////////////////
  // STORY: getInitialMessage takes the queued messages out of the queue
  endpoint.queueMessage({ instr: "init" });
  test.eq(true, endpoint.hasMessagesInQueue());
  test.eq({ linkid: endpoint.linkId, status: "response", ack: 0, messages: [{ seqnr: 1, data: { instr: "init" } }] }, endpoint.getInitialMessage());
  test.eq(false, endpoint.hasMessagesInQueue());

  ////////////////////////////////////////////////////////////////
  // STORY: The link continues with the next message
  endpoint.queueMessage({ instr: "next" });
  const t1 = await connectTransport(dispatcher.portId, ["f1"], false);
  t1.send([linkData(endpoint, [], 1)]); //the browser registered the initial message as received
  test.eq([{ seqnr: 2, data: { instr: "next" } }], (await t1.nextResponse()).data[0].messages);

  dispatcher.close();
}

/** RunToddComm, used by the browser's JSON-RPC transport, finds a dispatcher on a global port */
async function testRunToddComm() {
  const dispatcher = await startDispatcher();
  const { endpoint, received } = createEndpoint(dispatcher, "l1", "f1");
  const todd = createClient<TolliumToddService>("tollium:todd", { baseURL: (await test.getTestSiteJS()).webRoot });

  ////////////////////////////////////////////////////////////////
  // STORY: A request delivers our message and returns the queued message
  endpoint.queueMessage({ msg: "fromserver" });
  const result = await todd.runToddComm({
    links: [{ linkid: endpoint.linkId, frontendid: "f1", messages: [{ seqnr: 1, data: { msg: "frombrowser" } }], ack: 0, needack: false }],
    frontendids: ["f1"],
    unloading: false
  });
  test.eq([{ msg: "frombrowser" }], received);
  //TolliumToddService types the result as the browser's LinkWireMessage, but RunToddComm only returns these cells
  const links: unknown = result.links;
  test.eq([{ linkid: endpoint.linkId, status: "response", ack: 1, messages: [{ seqnr: 1, data: { msg: "fromserver" } }] }], links);

  ////////////////////////////////////////////////////////////////
  // STORY: A link on a port that doesn't exist is reported gone
  const gone = await todd.runToddComm({
    links: [{ linkid: `wts-nosuchport-${generateRandomId()}/l1`, frontendid: "f1", messages: [], ack: 0, needack: false }],
    frontendids: ["f1"],
    unloading: false
  });
  test.eq("gone", gone.links[0].status);

  dispatcher.close();
}

test.runTests([
  test.resetWTS,

  testNonPersistentTransport,
  testPersistentTransport,
  testTimeouts,
  testInitialMessage,
  testRunToddComm
]);
