/* Tests the TypeScript application host (mod::tollium/js/internal/tolliumapps/apphost.ts) the way BootApp uses it.
   testtshelloworld.ts tests a TypeScript application in the browser */

import bridge from "@mod-system/js/internal/whmanager/bridge";
import type { LinkProtocolIPC } from "@mod-tollium/js/internal/tolliumapps/linkprotocol";
import type { TSAppInvoke } from "@mod-tollium/js/internal/tolliumapps/tsapp";
import type { TSAppHostConnection } from "@mod-tollium/js/internal/tolliumapps/apphost";
import type { IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { openBackendService } from "@webhare/services";
import * as test from "@mod-webhare_testsuite/js/wts-backend";

const helloWorld = "mod::webhare_testsuite/tolliumapps/tshelloworld.ts#startHelloWorld";

function makeInvoke(frontendId: string): TSAppInvoke {
  return {
    app: "webhare_testsuite:tshelloworld",
    frontendid: frontendId,
    parameters: [],
    lang: "en",
    launchuserinfo: { loggedin: 0, loggedin_name: "" }
  };
}

/** Send messages to an application's link, the way RunToddComm does for the browser */
async function sendToApp(linkId: string, frontendId: string, messages: Array<{ seqnr: number; data: IPCMarshallableRecord }>, ack: number) {
  const portId = linkId.substring(0, linkId.indexOf("/"));
  const link = bridge.connect<LinkProtocolIPC>(`tollium:link.${portId}`, { global: true });
  await link.activate();
  link.send({ type: "linkmessages", data: [{ linkid: linkId, frontendid: frontendId, messages, ack, needack: false }], ispersistentlink: false, frontendids: [frontendId] });
  link.close();
}

async function testAppHost() {
  //Opening the service starts the host if it isn't running yet
  await using host = await openBackendService<TSAppHostConnection>("tollium:tsapphost");

  ////////////////////////////////////////////////////////////////
  // STORY: Starting an application gives the response for the browser's StartApp call
  const response = await host.startApp(helloWorld, makeInvoke("frontend1"));
  test.eqPartial({
    status: "ok",
    frontendid: "frontend1",
    linkid: /^tsapp-.*\/meta$/,
    appid: /.+/,
    appdata: { type: "appstart", data: { linkid: /^tsapp-.*\/app$/, ack: 0, status: "response" } }
  }, response);

  //The first instruction tells the browser to which link it should send the application's messages
  const startData = response.appdata.data;
  test.assert(startData);
  const appLinkId = startData.linkid as string;
  const messages = startData.messages as Array<{ seqnr: number; data: { type: string; response: { instructions: object[]; screens: Array<{ name: string }> } } }>;
  test.eq([1], messages.map(msg => msg.seqnr));
  test.eq("response", messages[0].data.type);
  const firstMessage = messages[0].data.response;
  test.eq({ instr: "init", whsid: appLinkId, lang: "en" }, firstMessage.instructions[0]);
  test.eq(["todd0000000001"], firstMessage.screens.map(screen => screen.name));
  test.eq([{ appId: response.appid, appName: "webhare_testsuite:tshelloworld" }], (await host.getRunningApps()).filter(app => app.appId === response.appid));

  ////////////////////////////////////////////////////////////////
  // STORY: The host stops the application's worker when the application closes
  await sendToApp(appLinkId, "frontend1", [{ seqnr: 1, data: { action: "$terminate", param: "", forms: [], requirereply: true } }], 1);
  await test.wait(async () => !(await host.getRunningApps()).some(app => app.appId === response.appid), "The application should be gone");

  ////////////////////////////////////////////////////////////////
  // STORY: An application that fails to start reports the error, and doesn't keep a worker
  const appsBefore = await host.getRunningApps();
  await test.throws(/This application fails to start/, host.startApp("mod::webhare_testsuite/tests/tollium/comm/lib/failingtsapp.ts#startFailingApp", makeInvoke("frontend2")));
  await test.throws(/startNonExistingApp/, host.startApp("mod::webhare_testsuite/tests/tollium/comm/lib/failingtsapp.ts#startNonExistingApp", makeInvoke("frontend2")));
  test.eq(appsBefore, await host.getRunningApps());
}

test.runTests([testAppHost]);
