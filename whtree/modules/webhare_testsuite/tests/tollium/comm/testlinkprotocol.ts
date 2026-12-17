/* Tests the TypeScript link protocol end to end: the browser's LinkEndpoint talks to links held by a TypeScript backend
   service (tests/tollium/comm/lib/linkecho.ts) through comm.whsock or RunToddComm, depending on the test argument */

import * as test from "@webhare/test-frontend";
import { LinkEndpoint } from "@mod-tollium/web/ui/js/comm/linkendpoint";
import TransportManager from "@mod-tollium/web/ui/js/comm/transportmanager";
import { generateRandomId } from "@webhare/std";
import { getTestArgument } from "@mod-system/js/wh/testframework";

const transport = getTestArgument(0);
const echolib = "@mod-webhare_testsuite/tests/tollium/comm/lib/linkecho.ts";

class TestTransportManager extends TransportManager {
  suggestTransportType() {
    return transport === "jsonrpc" ? "jsonrpc" : "websocket";
  }
}

async function testEchoLink() {
  const transmgr = new TestTransportManager();
  const frontendId = generateRandomId();
  const { linkId } = await test.invoke(`${echolib}#createEchoLink`, frontendId) as { linkId: string };

  const endpoint = new LinkEndpoint({ linkid: linkId, commhost: location.origin, frontendid: frontendId });
  const received: unknown[] = [];
  let closed = false;
  endpoint.onmessage = msg => received.push(msg);
  endpoint.onclosed = () => closed = true;
  endpoint.register(transmgr);

  ////////////////////////////////////////////////////////////////
  // STORY: The service receives our messages in order and answers each of them
  endpoint.queueMessageWithSeqnr(endpoint.allocMessageNr(), { text: "hello" });
  endpoint.queueMessageWithSeqnr(endpoint.allocMessageNr(), { text: "world" });
  await test.wait(() => received.length === 2);
  test.eq([{ echo: { text: "hello" } }, { echo: { text: "world" } }], received);

  ////////////////////////////////////////////////////////////////
  // STORY: A message the service sends on its own arrives too
  await test.invoke(`${echolib}#pushEchoMessage`, linkId, { pushed: 1 });
  await test.wait(() => received.length === 3);
  test.eq({ pushed: 1 }, received[2]);

  ////////////////////////////////////////////////////////////////
  // STORY: Cell names are lowercased in both directions, as messages pass through HareScript
  endpoint.queueMessageWithSeqnr(endpoint.allocMessageNr(), { fileName: "x" });
  await test.wait(() => received.length === 4);
  test.eq({ echo: { filename: "x" } }, received[3]);
  await test.invoke(`${echolib}#pushEchoMessage`, linkId, { pushedValue: 2 });
  await test.wait(() => received.length === 5);
  test.eq({ pushedvalue: 2 }, received[4]);

  ////////////////////////////////////////////////////////////////
  // STORY: When the service closes the link, the endpoint is told so
  endpoint.queueMessageWithSeqnr(endpoint.allocMessageNr(), { close: true });
  await test.wait(() => closed);
  test.eq(5, received.length);

  transmgr.destroy();
}

test.runTests([testEchoLink]);
