import * as test from "@webhare/test-frontend";
import { getTestArgument } from "@mod-system/js/wh/testframework";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";
import { generateRandomId } from "@webhare/std";

const transport = getTestArgument(0);
const rejectBatch = getTestArgument(1) === "rejectbatch";

async function isScreenLocked(lockId: string): Promise<boolean> {
  return await test.invoke("mod::webhare_testsuite/lib/screens/tests/exclusive.whlib#IsExclusiveTabLocked", lockId);
}

test.runTests(
  [
    "Leaving the page terminates its apps",
    async function () {
      // Start one app in the background without ever activating it. Use fresh ids so a failed run can't block the next one.
      const lockIds = [generateRandomId(), generateRandomId()];
      const url = new URL(await tt.getTestPortal());
      url.searchParams.set("transport", transport);
      for (const lockId of lockIds)
        url.searchParams.append("app", `webhare_testsuite:runscreen(tests/exclusive.exclusivetab,${lockId})`);

      await test.load(url);
      const [messages] = await test.wait(() => test.qSA("t-textarea[data-name$=':messages'] textarea"), { test: fields => fields.length === lockIds.length });
      for (const lockId of lockIds)
        await test.wait(() => isScreenLocked(lockId), "Waiting for the screen to acquire exclusive access");

      // One exclusive screen fails to submit its pending value. Both apps must still release their locks.
      messages.dispatchEvent(new Event("input"));
      let readOnUnload = false;
      Object.defineProperty(messages, "value", {
        get() {
          readOnUnload = true;
          throw new Error("Cannot read the message field");
        }
      });

      // Drop socket traffic in the frame about to be unloaded, so only the beacon can release the lock.
      const frame = test.getDoc().defaultView!;
      if (transport === "websocket")
        frame.WebSocket.prototype.send = () => { };

      // A synchronous error sending the batch must still allow the individual links to be sent.
      let rejectedBatch = false;
      if (rejectBatch) {
        const sendBeacon = frame.navigator.sendBeacon.bind(frame.navigator);
        frame.navigator.sendBeacon = (beaconUrl, data) => {
          if (beaconUrl === "/wh_services/tollium/todd/RunToddComm") {
            rejectedBatch = true;
            frame.navigator.sendBeacon = sendBeacon;
            throw new TypeError("Cannot send the batch");
          }
          return sendBeacon(beaconUrl, data);
        };
      }

      // Navigate away like a reload or a closed tab would. The app must be terminated right away, not by the link timeout 5 minutes later
      await test.load(test.getTestSiteRoot());
      test.assert(readOnUnload, "The failing field should be read during unload");
      if (rejectBatch)
        test.assert(rejectedBatch, "The first beacon should have failed");
      for (const lockId of lockIds)
        await test.wait(() => isScreenLocked(lockId), { test: locked => !locked, timeout: 30000, annotation: `Waiting for lock ${lockId} to be released` });
    }
  ]);
