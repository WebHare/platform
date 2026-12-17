/* Tests opening HareScript screens from a TypeScript Tollium application (mod::tollium/js/internal/tolliumapps/hsscreen.ts)
   without a browser. comm/testtshelloworld.ts tests it in the browser */

import { HSScreenHost, type HSScreenHostApp, type ToddInstruction } from "@mod-tollium/js/internal/tolliumapps/hsscreen";
import type { WebHareBlob } from "@webhare/services";
import * as test from "@mod-webhare_testsuite/js/wts-backend";

const helloScreen = "mod::webhare_testsuite/screens/tests/tsbridge.xml#hello";

/** Stands in for TolliumTSApp */
class FakeApp implements HSScreenHostApp {
  windowCounter = 0;
  readonly portId = "tsapp-hsscreenbridge";
  instructions: ToddInstruction[] = [];
  closed = false;
  failed = false;
  flushes = 0;
  queue = Promise.resolve();

  queueInstruction(instr: ToddInstruction) {
    this.instructions.push(instr);
  }
  flush() {
    ++this.flushes;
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

/** For requests whose reply we don't check */
function noReply() {
}

/** Find the value an update instruction sets for a component */
function getUpdatedValue(instructions: ToddInstruction[], windowName: string, name: string) {
  return instructions.find(instr => instr.instr === "update" && instr.target === `${windowName}:${name}` && instr.type === "value")?.value;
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
    const replies: unknown[] = [];
    await host.deliverRequest({
      action: `${windowName}.${greetTarget}`,
      param: "click",
      forms: [{ name: windowName, fields: { [nameTarget]: { value: "Arnold", selection: "" } } }]
    }, replydata => replies.push(replydata));
    test.eq([null], replies);
    instructions = app.grab();
    test.eq([{ instr: "update", type: "value", target: `${windowName}:greeting`, window: windowName, value: "Hello, Arnold!", ishtml: false }], instructions);

    ////////////////////////////////////////////////////////////////
    // STORY: The interval runs through the wake timer JavaScript schedules
    await test.wait(() => app.grab().some(instr => instr.target === `${windowName}:ticks` && Number(instr.value) > 0), "The interval should update the ticks");

    ////////////////////////////////////////////////////////////////
    // STORY: Pressing OK closes the window and resolves with the result of Submit
    await app.queue; //don't race the wake timer
    await host.deliverRequest({ action: `${windowName}.${okTarget}`, param: "click", forms: [{ name: windowName, fields: {} }] }, noReply);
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
    await host.deliverRequest({ action: "componentmessage", param: { window: windowName2, target: frameTarget2, type: "close", data: null }, forms: [] }, noReply);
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
    }, noReply));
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

async function testHSScreenModal() {
  const app = new FakeApp();
  const host = await HSScreenHost.create(app, makeInvoke());
  try {
    const opened = await host.openScreen(helloScreen, { greeting: "Hello" });
    const windowName = "todd0000000001";
    let instructions = app.grab();
    const nameTarget = String(getComponent(instructions, windowName, "name").target);
    const askTarget = String(getComponent(instructions, windowName, "askbutton").target);

    ////////////////////////////////////////////////////////////////
    // STORY: A handler opens a modal screen. Its window opens and the click is answered while the handler still runs
    const replies: unknown[] = [];
    const asking = host.deliverRequest({
      action: `${windowName}.${askTarget}`,
      param: "click",
      forms: [{ name: windowName, fields: { [nameTarget]: { value: "Arnold", selection: "" } } }]
    }, replydata => replies.push(replydata ?? "ask"));
    const dialogName = "todd0000000002";
    await test.wait(() => host.ownsWindow(dialogName), "The modal screen should open");
    test.eq(["ask"], replies);
    test.assert(host.isBusy());
    test.assert(app.flushes > 0, "The host should send the dialog itself, the request that opened it is still running");
    instructions = app.grab();
    const yesTarget = String(getComponents(instructions, dialogName).find(instr => instr.type === "button" && instr.title === "Yes")?.target ?? "");
    test.assert(yesTarget, "The confirm dialog should have a Yes button");

    ////////////////////////////////////////////////////////////////
    // STORY: While the VM is busy, the host takes requests for its windows, but not for others
    test.assert(!host.offerRequest({ action: "todd0000000099.button", param: "click", forms: [] }, noReply, noReply));
    test.assert(!host.offerRequest({ action: "$terminate", param: "", forms: [] }, noReply, noReply));

    let requeued = false;
    test.assert(host.offerRequest({ action: `${dialogName}.${yesTarget}`, param: "click", forms: [{ name: dialogName, fields: {} }] },
      replydata => replies.push(replydata ?? "yes"), () => requeued = true));

    ////////////////////////////////////////////////////////////////
    // STORY: Clicking Yes closes the dialog, and the handler continues with its answer
    await asking;
    test.assert(!requeued, "The modal screen should have taken the request");
    test.eq(["ask", "yes"], replies);
    test.assert(!host.ownsWindow(dialogName));
    test.assert(host.ownsWindow(windowName));
    test.assert(!host.isBusy());
    instructions = app.grab();
    test.eqPartial([{ instr: "appupdate", type: "closescreen", screen: dialogName }], instructions.filter(instr => instr.type === "closescreen"));
    test.eq("You answered 'yes'", getUpdatedValue(instructions, windowName, "greeting"));

    ////////////////////////////////////////////////////////////////
    // STORY: Requests that arrive while the VM is busy but no modal screen waits go through the application's queue
    const askingAgain = host.deliverRequest({ action: `${windowName}.${askTarget}`, param: "click", forms: [] }, noReply);
    await test.wait(() => host.ownsWindow("todd0000000003"));
    const dialog2Frame = getComponent(app.grab(), "todd0000000003", "frame").target;
    test.assert(host.offerRequest({ action: "componentmessage", param: { window: "todd0000000003", target: dialog2Frame, type: "close", data: null }, forms: [] }, noReply, noReply));
    await askingAgain;
    test.eq("You answered 'cancel'", getUpdatedValue(app.grab(), windowName, "greeting"), "Closing the dialog cancels it");

    ////////////////////////////////////////////////////////////////
    // STORY: Disposing the host while a modal screen waits ends the handler and the screen
    const askingLast = host.deliverRequest({ action: `${windowName}.${askTarget}`, param: "click", forms: [] }, noReply);
    await test.wait(() => host.ownsWindow("todd0000000004"));
    await host.dispose();
    await askingLast;
    test.eq("", await opened.result);
  } finally {
    await host.dispose();
  }
}

async function testHSScreenFileTransfer() {
  const app = new FakeApp();
  const host = await HSScreenHost.create(app, makeInvoke());
  try {
    await host.openScreen(helloScreen, { greeting: "Hello" });
    const windowName = "todd0000000001";
    const instructions = app.grab();
    const nameTarget = String(getComponent(instructions, windowName, "name").target);
    const downloadTarget = String(getComponent(instructions, windowName, "download").target);

    ////////////////////////////////////////////////////////////////
    // STORY: A download action. The browser tells the action to start the download, filetransfer.shtml then asks for the file
    await host.deliverRequest({
      action: "componentmessage",
      param: { window: windowName, target: downloadTarget, type: "download", data: { ftid: "FT:c1" } },
      forms: [{ name: windowName, fields: { [nameTarget]: { value: "Arnold", selection: "" } } }]
    }, noReply);
    const response = await host.fileTransfer({ type: "asyncdownload", window: windowName, component: downloadTarget, data: null, id: "FT:c1" });
    test.eqPartial({ type: "file", mimetype: "text/plain", filename: "hello.txt" }, response);
    test.eq("Hello, Arnold!", await (response?.data as WebHareBlob).text());

    ////////////////////////////////////////////////////////////////
    // STORY: filetransfer.shtml may ask before the action got the browser's message. The response then follows the message
    const early = host.fileTransfer({ type: "asyncdownload", window: windowName, component: downloadTarget, data: null, id: "FT:c2" });
    await app.queue;
    await host.deliverRequest({ action: "componentmessage", param: { window: windowName, target: downloadTarget, type: "download", data: { ftid: "FT:c2" } }, forms: [] }, noReply);
    test.eqPartial({ type: "file", filename: "hello.txt" }, await early);

    ////////////////////////////////////////////////////////////////
    // STORY: Requests for unknown components get no response
    test.eq(null, await host.fileTransfer({ type: "download", window: windowName, component: `${windowName}:nosuchcomponent`, data: null }));
  } finally {
    await host.dispose();
  }
}

test.runTests([testHSScreenBridge, testHSScreenFailure, testHSScreenModal, testHSScreenFileTransfer]);
