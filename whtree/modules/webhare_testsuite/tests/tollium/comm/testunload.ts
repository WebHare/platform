import * as test from "@webhare/test-frontend";
import { getTestArgument } from "@mod-system/js/wh/testframework";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";
import { generateRandomId } from "@webhare/std";

const transport = getTestArgument(0);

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
      url.searchParams.append("app", "webhare_testsuite:appstarttest");
      for (const lockId of lockIds)
        url.searchParams.append("app", `webhare_testsuite:runscreen(tests/exclusive.exclusivetab,${lockId})`);

      await test.load(url);
      await test.wait(() => test.qSA(".t-screen").filter(screen => screen.textContent?.includes("This screen holds exclusive access")).length === lockIds.length);
      for (const lockId of lockIds)
        await test.wait(() => isScreenLocked(lockId), "Waiting for the screen to acquire exclusive access");

      // Simulate an editor that throws when Tollium reads its pending value during unload.
      const messages = await test.wait(() => test.qS("t-textarea[data-name$=':messages'] textarea"));
      messages.dispatchEvent(new Event("input"));
      let readOnUnload = false;
      Object.defineProperty(messages, "value", {
        get() {
          readOnUnload = true;
          throw new Error("Cannot read the message field");
        }
      });

      // Drop socket traffic in the frame about to be unloaded, so only the beacon can release the lock.
      if (transport === "websocket")
        test.getDoc().defaultView!.WebSocket.prototype.send = () => { };

      // Navigate away like a reload or a closed tab would. The app must be terminated right away, not by the link timeout 5 minutes later
      await test.load(test.getTestSiteRoot());
      test.assert(readOnUnload, "The failing field should be read during unload");
      for (const lockId of lockIds)
        await test.wait(() => isScreenLocked(lockId), { test: locked => !locked, timeout: 30000, annotation: `Waiting for lock ${lockId} to be released` });
    }
  ]);
