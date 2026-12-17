/* A minimal Tollium application written in TypeScript: a window saying "Hello, World!" with a Close button, a
   button that opens a HareScript screen (screens/tests/tsbridge.xml) and shows its result, and buttons that open the
   main screens of the Publisher, the Dashboard and User management as HareScript screens.
   Started as ?app=webhare_testsuite:tshelloworld, tested by tests/tollium/comm/testtshelloworld.ts

   The components are the ones a HareScript screen with a <text> in its body and footerbuttons="close" sends */

import type { TolliumTSApp, TolliumWindow } from "@mod-tollium/js/internal/tolliumapps/tsapp";
import { logError } from "@webhare/services";
import { getTypedArray, HareScriptType } from "@webhare/hscompat/src/hson";

type ScreenParams = Parameters<TolliumTSApp["runHareScriptScreen"]>[1];

const noBorders = { top: false, right: false, bottom: false, left: false, usedefault: true };
const allSpacers = { top: true, right: true, bottom: true, left: true, usedefault: false };

function panel(win: TolliumWindow, name: string, lines: Array<{ layout: string; items: string[]; height?: string }>, extra: Record<string, unknown> = {}) {
  win.sendComponent({
    type: "panel",
    target: win.ref(name),
    title: "",
    enabled: true,
    width: "1pr",
    height: "",
    minwidth: "",
    minheight: "",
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

function sendGreeting(win: TolliumWindow, value: string) {
  win.sendComponent({
    type: "text",
    target: win.ref("greeting"),
    title: "",
    enabled: true,
    value,
    ishtml: false,
    width: "",
    height: "",
    minwidth: "",
    minheight: "",
    linkactions: []
  });
}

function sendButton(win: TolliumWindow, name: string, title: string) {
  win.sendComponent({
    type: "button",
    target: win.ref(name),
    title,
    enabled: true,
    width: "",
    height: "",
    minwidth: "",
    minheight: "",
    unmasked_events: ["click"]
  });
}

/** The data the main screen of an application gets when the application is started (see FixupLaunchAppOptions) */
const appStartData: ScreenParams = {
  calltype: "direct",
  params: getTypedArray(HareScriptType.StringArray, []),
  target: null,
  message: null,
  webvars: getTypedArray(HareScriptType.RecordArray, []),
  context: null
};

/** HareScript screens opened by the buttons, by button name */
const hareScriptScreens: Record<string, { title: string; screen: string; params?: ScreenParams }> = {
  openhs: { title: "Open HareScript screen", screen: "mod::webhare_testsuite/screens/tests/tsbridge.xml#hello", params: { greeting: "Hello from TypeScript" } },
  openpublisher: { title: "Publisher", screen: "mod::publisher/tolliumapps/filemanager/main.xml#app", params: appStartData },
  opendashboard: { title: "Dashboard", screen: "mod::system/tolliumapps/dashboard/dashboard.xml#main", params: appStartData },
  openuserrights: { title: "User management", screen: "mod::system/screens/userrights/userrights.xml#main", params: appStartData },
};

async function openHareScriptScreen(app: TolliumTSApp, win: TolliumWindow, screen: string, params?: ScreenParams) {
  try {
    const result = await app.runHareScriptScreen(screen, params ?? {});
    sendGreeting(win, `The HareScript screen returned '${String(result)}'`);
  } catch (e) {
    sendGreeting(win, `Opening '${screen}' failed: ${(e as Error).message}`);
    throw e;
  }
}

export function startHelloWorld(app: TolliumTSApp) {
  const title = "Hello, World";
  app.setTitle(title);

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
    defaultbutton: win.ref("close"),
    width: "",
    height: "",
    minwidth: "",
    minheight: "",
    specials: [],
    toolbars: [],
    flags: {}
  });
  sendGreeting(win, "Hello, World!");
  for (const [name, { title: buttonTitle }] of Object.entries(hareScriptScreens))
    sendButton(win, name, buttonTitle);
  sendButton(win, "close", "Close");

  //The body holds the scrolling contents and the footer. The footer holds a panel with the buttons, aligned right
  panel(win, "body", [{ layout: "block", height: "1pr", items: ["contents"] }, { layout: "block", items: ["footer"] }]);
  panel(win, "footer", [{ layout: "block", items: ["buttons"] }], { isfooter: true, spacers: allSpacers });
  panel(win, "buttons", [{ layout: "right", items: [...Object.keys(hareScriptScreens), "close"] }]);
  panel(win, "contents", [{ layout: "form", items: ["greeting"] }], { height: "1pr", minheight: "3x", vscroll: true, spacers: allSpacers });

  win.onEvent = event => {
    if (event.target === win.ref("close") && event.event === "click")
      app.close();
    //Don't await the screen here: it opens after this handler finishes
    for (const [name, { screen, params }] of Object.entries(hareScriptScreens))
      if (event.target === win.ref(name) && event.event === "click")
        openHareScriptScreen(app, win, screen, params).catch(logError);
  };
}
