/* Tests the event loop of Tollium applications written in TypeScript (mod::tollium/js/internal/tolliumapps/tsapp.ts),
   using tolliumapps/tseventloop.ts */

import * as test from "@webhare/test-frontend";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";
import { getCurrentScreen, getTolliumDebugVariables, getTolliumHost } from "@mod-tollium/js/testframework";

function getAppTabs() {
  return test.qSA(".t-apptab");
}

function getStatus() {
  return tt.comp("status").textContent;
}

async function startEventLoop() {
  await test.load(getTolliumHost() + "?app=webhare_testsuite:tseventloop&" + getTolliumDebugVariables());
  await test.waitForUI();
  test.eq("Event loop", getCurrentScreen().getFrameTitle());
}

/** Wait for the application to close. The browser closes it right away when both of its links are gone, and gives up
    waiting for them after 5 seconds. So a slower close means the application didn't close its links properly */
async function waitForAppClose() {
  await test.wait(() => getAppTabs().length === 1, { timeout: 3000, annotation: "The application should close" });
}

test.runTests(
  [
    "A handler waits for the user",
    async function () {
      await startEventLoop();
      tt.comp(":Ask").click();
      await test.waitForUI();
      //The handler is waiting for the answer, but the browser already got the window that asks for it
      test.eq("Question", getCurrentScreen().getFrameTitle());
      test.eq("Do you like event loops?", getStatus());

      tt.comp(":Yes").click();
      await test.waitForUI();
      //The handler continued within the message that closed the question, so its update came with the response to it
      test.eq("Event loop", getCurrentScreen().getFrameTitle());
      test.eq("Answer: yes", getStatus());
    },

    "Closing the window a handler waits for ends the wait",
    async function () {
      tt.comp(":Ask").click();
      await test.waitForUI();
      test.eq("Question", getCurrentScreen().getFrameTitle());

      getCurrentScreen().clickCloser();
      await test.waitForUI();
      test.eq("Event loop", getCurrentScreen().getFrameTitle());
      test.eq("Answer: no", getStatus());
    },

    "A task outside a message sends its updates",
    async function () {
      tt.comp(":Timer").click();
      await test.waitForUI();
      test.eq("Waiting for the timer", getStatus());
      await test.wait(() => getStatus() === "The timer fired");
    },

    "The application closes when its handler fails",
    async function () {
      tt.comp(":Fail").click();
      await waitForAppClose();
    },

    "The application closes when its last window closes",
    async function () {
      await startEventLoop();
      tt.comp(":Close").click();
      await waitForAppClose();
    }
  ]);
