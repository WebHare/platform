/* Tests a Tollium application written in TypeScript (tolliumapps/tshelloworld.ts), started through the TypeScript
   application host (mod::tollium/js/internal/tolliumapps/apphost.ts) */

import * as test from "@mod-tollium/js/testframework";

function getAppTabs() {
  return test.qSA(".t-apptab");
}

/** Wait for the application to close. The browser closes it right away when both of its links are gone, and gives up
    waiting for them after 5 seconds. So a slower close means the application didn't close its links properly */
async function waitForAppClose() {
  await test.wait(() => getAppTabs().length === 1, { timeout: 3000, annotation: "The application should close" });
}

async function startHelloWorld() {
  await test.load(test.getTolliumHost() + "?app=webhare_testsuite:tshelloworld&" + test.getTolliumDebugVariables());
  await test.waitForUI();
}

test.runTests(
  [
    "Start the application",
    async function () {
      await startHelloWorld();
      test.eq(2, getAppTabs().length, "Expected the dashboard and our application");
      test.assert(test.qR(".t-apptab--activeapp").textContent?.includes("Hello, World"));

      test.eq("Hello, World", test.getCurrentScreen().getFrameTitle());
      test.eq("Hello, World!", test.compByName("greeting").textContent);
    },

    "Close the application with its Close button",
    async function () {
      test.clickTolliumButton("Close");
      await waitForAppClose();
      test.eq(0, test.qSA(".t-screen.active").length);
    },

    "Close the application with the window's close button",
    async function () {
      await startHelloWorld();
      test.eq(2, getAppTabs().length);
      test.getCurrentScreen().clickCloser();
      await waitForAppClose();
    }
  ]);
