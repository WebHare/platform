/* Tests opening HareScript screens from a TypeScript Tollium application (mod::tollium/js/internal/tolliumapps/hsscreen.ts)
   without a browser. comm/testtshelloworld.ts tests it in the browser */

import { HSScreenHost, type HSScreenHostApp, type ToddInstruction } from "@mod-tollium/js/internal/tolliumapps/hsscreen";
import * as test from "@mod-webhare_testsuite/js/wts-backend";

const helloScreen = "mod::webhare_testsuite/screens/tests/tsbridge.xml#hello";

/** Stands in for TolliumTSApp */
class FakeApp implements HSScreenHostApp {
  windowCounter = 0;
  instructions: ToddInstruction[] = [];
  closed = false;
  failed = false;
  queue = Promise.resolve();

  queueInstruction(instr: ToddInstruction) {
    this.instructions.push(instr);
  }
  runInQueue(callback: () => Promise<void>) {
    this.queue = this.queue.then(callback);
  }
  hsScreenHostFailed() {
    this.failed = true;
  }
  close() {
    this.closed = true;
  }

  /** Get and clear the queued instructions */
  grab() {
    const instructions = this.instructions;
    this.instructions = [];
    return instructions;
  }
}

function getComponents(instructions: ToddInstruction[], windowName: string) {
  return instructions.filter(instr => instr.instr === "component" && instr.window === windowName);
}

/** Find the component with a name */
function getComponent(instructions: ToddInstruction[], windowName: string, name: string) {
  const comp = getComponents(instructions, windowName).find(instr => String(instr.target).endsWith(":" + name));
  test.assert(comp, `Component '${name}' not found in window '${windowName}'`);
  return comp;
}

function makeInvoke() {
  return {
    app: "webhare_testsuite:tshelloworld",
    frontendid: "frontend1",
    parameters: [],
    lang: "en",
    url: "https://webhare.example.com/",
    requestdata: { webserver: 0, remoteip: "127.0.0.1", browsertriplet: "" },
    launchuserinfo: { loggedin: -1, loggedin_name: "", openas: "" },
    target: null,
    message: null
  };
}

async function testHSScreenBridge() {
  const app = new FakeApp();
  const host = await HSScreenHost.create(app, makeInvoke());
  try {
    ////////////////////////////////////////////////////////////////
    // STORY: Opening a screen sends its components, in a window named after the last JavaScript window
    app.windowCounter = 1; //as if the application had opened a window of its own
    const opened = await host.openScreen(helloScreen, { greeting: "Hello from TypeScript" });
    const windowName = "todd0000000002";
    test.eq(2, app.windowCounter);
    test.assert(host.ownsWindow(windowName));
    test.assert(!host.ownsWindow("todd0000000001"));

    let instructions = app.grab();
    const frame = getComponent(instructions, windowName, "frame");
    test.eq("frame", frame.type);
    test.eq("Hello from HareScript", frame.title);
    test.eq("Hello from TypeScript", getComponent(instructions, windowName, "greeting").value);
    const nameTarget = String(getComponent(instructions, windowName, "name").target);
    const greetTarget = String(getComponent(instructions, windowName, "greetbutton").target);
    const okTarget = String(getComponents(instructions, windowName).find(instr => instr.type === "button" && instr.title === "OK")?.target);

    ////////////////////////////////////////////////////////////////
    // STORY: A click with the form state runs the action and returns the changed components
    const replydata = await host.deliverRequest({
      action: `${windowName}.${greetTarget}`,
      param: "click",
      forms: [{ name: windowName, fields: { [nameTarget]: { value: "Arnold", selection: "" } } }]
    });
    test.eq(null, replydata);
    instructions = app.grab();
    test.eq([{ instr: "update", type: "value", target: `${windowName}:greeting`, window: windowName, value: "Hello, Arnold!", ishtml: false }], instructions);

    ////////////////////////////////////////////////////////////////
    // STORY: The interval runs through the wake timer JavaScript schedules
    await test.wait(() => app.grab().some(instr => instr.target === `${windowName}:ticks` && Number(instr.value) > 0), "The interval should update the ticks");

    ////////////////////////////////////////////////////////////////
    // STORY: Pressing OK closes the window and resolves with the result of Submit
    await app.queue; //don't race the wake timer
    await host.deliverRequest({ action: `${windowName}.${okTarget}`, param: "click", forms: [{ name: windowName, fields: {} }] });
    test.eq("Arnold", await opened.result);
    instructions = app.grab();
    test.eqPartial([{ instr: "appupdate", type: "closescreen", screen: windowName }], instructions.filter(instr => instr.type === "closescreen"));
    test.assert(!host.ownsWindow(windowName));
    test.assert(!app.closed);

    ////////////////////////////////////////////////////////////////
    // STORY: A new screen gets a new window name. Closing it with the window's close button cancels it
    const opened2 = await host.openScreen(helloScreen, { greeting: "Again" });
    const windowName2 = "todd0000000003";
    test.assert(host.ownsWindow(windowName2));
    await test.throws(/one HareScript screen/, host.openScreen(helloScreen, { greeting: "Too many" }));
    const frameTarget2 = getComponent(app.grab(), windowName2, "frame").target;
    await host.deliverRequest({ action: "componentmessage", param: { window: windowName2, target: frameTarget2, type: "close", data: null }, forms: [] });
    test.eq("", await opened2.result, "Submit wasn't called, so RunScreen would return the default STRING");
    test.assert(!host.ownsWindow(windowName2));

    ////////////////////////////////////////////////////////////////
    // STORY: Disposing the host resolves an open screen with an empty string
    const opened3 = await host.openScreen(helloScreen, { greeting: "Last" });
    await host.dispose();
    test.eq("", await opened3.result);
  } finally {
    await host.dispose();
  }
}

async function testHSScreenFailure() {
  const app = new FakeApp();
  const host = await HSScreenHost.create(app, makeInvoke());
  try {
    ////////////////////////////////////////////////////////////////
    // STORY: An exception in a handler terminates the VM. The window closes, the screen and the request fail, and
    // the application is told to use a new host
    const opened = await host.openScreen(helloScreen, { greeting: "Hello" });
    const windowName = "todd0000000001";
    const instructions = app.grab();
    const nameTarget = String(getComponent(instructions, windowName, "name").target);
    const greetTarget = String(getComponent(instructions, windowName, "greetbutton").target);
    const result = test.throws(/failed on purpose/, opened.result);

    await test.throws(/failed on purpose/, host.deliverRequest({
      action: `${windowName}.${greetTarget}`,
      param: "click",
      forms: [{ name: windowName, fields: { [nameTarget]: { value: "fail", selection: "" } } }]
    }));
    await result;
    test.assert(app.failed);
    test.assert(!app.closed, "The application itself keeps running");
    test.assert(!host.ownsWindow(windowName));
    test.eqPartial([{ instr: "appupdate", type: "closescreen", screen: windowName }], app.grab());

    await test.throws(/already been closed/, host.openScreen(helloScreen, { greeting: "Again" }));
  } finally {
    await host.dispose();
  }
}

test.runTests([testHSScreenBridge, testHSScreenFailure]);
