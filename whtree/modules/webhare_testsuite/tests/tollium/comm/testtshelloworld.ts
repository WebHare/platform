/* Tests a Tollium application written in TypeScript (tolliumapps/tshelloworld.ts), started through the TypeScript
   application host (mod::tollium/js/internal/tolliumapps/apphost.ts) */

import * as test from "@webhare/test-frontend";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";
import { getCurrentScreen, getTolliumDebugVariables, getTolliumHost } from "@mod-tollium/js/testframework";
import * as testwrd from "@mod-wrd/js/testframework";

function getAppTabs() {
  return test.qSA(".t-apptab");
}

/** Wait for the application to close. The browser closes it right away when both of its links are gone, and gives up
    waiting for them after 5 seconds. So a slower close means the application didn't close its links properly */
async function waitForAppClose() {
  await test.wait(() => getAppTabs().length === 1, { timeout: 3000, annotation: "The application should close" });
}

async function startHelloWorld() {
  await test.load(getTolliumHost() + "?app=webhare_testsuite:tshelloworld&" + getTolliumDebugVariables());
  await test.waitForUI();
}

test.runTests(
  [
    "Start the application",
    async function () {
      await startHelloWorld();
      test.eq(2, getAppTabs().length, "Expected the dashboard and our application");
      test.eq(/Hello, World/, test.qR(".t-apptab--activeapp").textContent ?? "");

      test.eq("Hello, World", getCurrentScreen().getFrameTitle());
      test.eq("Hello, World!", tt.comp("greeting").textContent);
    },

    "Close the application with its Close button",
    async function () {
      tt.comp(":Close").click();
      await waitForAppClose();
      test.eq(0, test.qSA(".t-screen.active").length);
    },

    "Close the application with the window's close button",
    async function () {
      await startHelloWorld();
      test.eq(2, getAppTabs().length);
      getCurrentScreen().clickCloser();
      await waitForAppClose();
    },

    "Refuse users without access to the application",
    async function () {
      //The TypeScript application host doesn't check rights itself, so the portal must check them before it starts the application
      const setupdata = await test.invoke("mod::webhare_testsuite/tests/tollium/comm/lib/testappstartsupport.whlib#SetupUserWithoutRights");
      await test.load(test.getTestSiteRoot() + "portal1/?app=webhare_testsuite:tshelloworld_sysop");
      await test.waitForUI();
      await testwrd.runLogin(setupdata.login, setupdata.password);
      await test.waitForUI();

      test.eq(/don't have access to this application/, getCurrentScreen().getNode()?.textContent ?? "");
      //The shell shows the error in an application tab of its own
      test.eq([], getAppTabs().filter(tab => tab.textContent?.includes("Hello, World")), "The application shouldn't have started");
      tt.comp(":OK").click();
      await test.waitForUI();
    },

    "Refuse URL parameters from users who aren't trusted to debug",
    async function () {
      await test.load(test.getTestSiteRoot() + "portal1/?app=webhare_testsuite:tshelloworld(param)");
      await test.waitForUI();

      test.eq(/not allowed to open this application with additional URL parameters/, getCurrentScreen().getNode()?.textContent ?? "");
      test.eq([], getAppTabs().filter(tab => tab.textContent?.includes("Hello, World")), "The application shouldn't have started");
    }
  ]);
