/* A TypeScript Tollium application that exercises the event loop of TypeScript applications. Started as
   ?app=webhare_testsuite:tseventloop, tested by tests/tollium/comm/testtseventloop.ts

   The main window has a status text and a button per scenario:
   - Ask: opens a second window and waits (with waitForUser) until one of its buttons is clicked
   - Timer: updates the status text from a task that runs outside a message
   - Fail: throws from the event handler, which closes the application
   - Close: closes the window, which closes the application as it has no windows left */

import { getTolliumTSApp, type TolliumTSApp, type TolliumWindow } from "@mod-tollium/js/internal/tolliumapps/tsapp";

const noBorders = { top: false, right: false, bottom: false, left: false, usedefault: true };
const allSpacers = { top: true, right: true, bottom: true, left: true, usedefault: false };
const sizes = { width: "", height: "", minwidth: "", minheight: "" };

function panel(win: TolliumWindow, name: string, lines: Array<{ layout: string; items: string[]; height?: string }>, extra: Record<string, unknown> = {}) {
  win.sendComponent({
    type: "panel",
    target: win.ref(name),
    title: "",
    enabled: true,
    ...sizes,
    width: "1pr",
    borders: noBorders,
    spacers: noBorders,
    isfooter: false,
    vscroll: false,
    visibleons: [],
    lines: lines.map(line => ({
      layout: line.layout,
      height: line.height ?? "",
      title: "",
      labelfor: "",
      items: line.items.map(item => ({ item: win.ref(item) }))
    })),
    ...extra
  });
}

function sendText(win: TolliumWindow, value: string) {
  win.sendComponent({ type: "text", target: win.ref("status"), title: "", enabled: true, value, ishtml: false, ...sizes, linkactions: [] });
}

/** Open a window with a status text and a row of buttons */
function openWindow(app: TolliumTSApp, title: string, text: string, buttons: string[]): TolliumWindow {
  const win = app.createWindow();
  win.sendComponent({
    type: "frame",
    target: win.ref("frame"),
    title,
    enabled: true,
    visible: true,
    allowclose: true,
    allowresize: false,
    bodynode: win.ref("body"),
    defaultbutton: "",
    ...sizes,
    specials: [],
    toolbars: [],
    flags: {}
  });
  sendText(win, text);
  for (const button of buttons)
    win.sendComponent({ type: "button", target: win.ref(button.toLowerCase()), title: button, enabled: true, ...sizes, unmasked_events: ["click"] });

  panel(win, "body", [{ layout: "block", height: "1pr", items: ["contents"] }, { layout: "block", items: ["footer"] }]);
  panel(win, "footer", [{ layout: "block", items: ["buttons"] }], { isfooter: true, spacers: allSpacers });
  panel(win, "buttons", [{ layout: "right", items: buttons.map(button => button.toLowerCase()) }]);
  panel(win, "contents", [{ layout: "form", items: ["status"] }], { height: "1pr", minheight: "3x", vscroll: true, spacers: allSpacers });
  return win;
}

/** Ask a question in a window of its own, and wait for the answer */
async function ask(question: string): Promise<string> {
  //Find the application through the CodeContext, as code deeper in an application would
  const app = getTolliumTSApp();
  const win = openWindow(app, "Question", question, ["Yes", "No"]);
  return await app.waitForUser<string>(resolve => {
    win.onEvent = event => {
      win.close();
      resolve(event.target === win.ref("yes") ? "yes" : "no");
    };
    //Closing the window with its close button answers 'no', or the handler that asked would wait forever
    win.onClose = () => {
      win.close();
      resolve("no");
    };
  });
}

export function startEventLoop(app: TolliumTSApp) {
  app.setTitle("Event loop");
  const win = openWindow(app, "Event loop", "Ready", ["Ask", "Timer", "Fail", "Close"]);

  win.onEvent = async event => {
    switch (event.target.substring(event.target.indexOf(":") + 1)) { //strip the window name from the target
      case "ask": {
        const answer = await ask("Do you like event loops?");
        sendText(win, `Answer: ${answer}`);
        return;
      }
      case "timer": {
        sendText(win, "Waiting for the timer");
        setTimeout(() => void app.runTask(() => sendText(win, "The timer fired")), 100);
        return;
      }
      case "fail":
        throw new Error("Failing on request");
      case "close":
        win.close();
        return;
    }
  };
}
