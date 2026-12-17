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

    "Open a HareScript screen",
    async function () {
      test.clickTolliumButton("Open HareScript screen");
      await test.wait(() => test.getCurrentScreen().getFrameTitle() === "Hello from HareScript", "The HareScript screen should open");
      test.eq("Hello from TypeScript", test.compByName("greeting").textContent);

      //Form state and events reach the screen, and its changes come back
      test.fill(test.compByName("name").querySelector("input")!, "Arnold");
      test.clickTolliumButton("Greet");
      await test.wait(() => test.compByName("greeting").textContent === "Hello, Arnold!", "The greeting should update");

      //The interval runs, scheduled by JavaScript
      await test.wait(() => Number(test.compByName("ticks").textContent) > 0, "The interval should run");

      //A handler can open a modal screen, and continues with its answer
      test.clickTolliumButton("Ask");
      await test.wait(() => test.qSA(".t-screen").length === 3, "The confirmation dialog should open");
      test.clickTolliumButton("Yes");
      await test.wait(() => test.qSA(".t-screen").length === 2, "The confirmation dialog should close");
      test.eq("Hello from HareScript", test.getCurrentScreen().getFrameTitle());
      await test.wait(() => test.compByName("greeting").textContent === "You answered 'yes'", "The handler should get the answer");

      //Pressing OK closes the screen and gives its result to the TypeScript application
      test.clickTolliumButton("OK");
      await test.wait(() => test.getCurrentScreen().getFrameTitle() === "Hello, World", "The HareScript screen should close");
      await test.wait(() => test.compByName("greeting").textContent === "The HareScript screen returned 'Arnold'", "The application should show the result");
      test.eq(1, test.qSA(".t-screen").length);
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
