/* A minimal Tollium application written in TypeScript: a window saying "Hello, World!" with a Close button.
   Started as ?app=webhare_testsuite:tshelloworld, tested by tests/tollium/comm/testtshelloworld.ts

   The components are the ones a HareScript screen with a <text> in its body and footerbuttons="close" sends */

import type { TolliumTSApp, TolliumWindow } from "@mod-tollium/js/internal/tolliumapps/tsapp";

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
  win.sendComponent({
    type: "text",
    target: win.ref("greeting"),
    title: "",
    enabled: true,
    value: "Hello, World!",
    ishtml: false,
    width: "",
    height: "",
    minwidth: "",
    minheight: "",
    linkactions: []
  });
  win.sendComponent({
    type: "button",
    target: win.ref("close"),
    title: "Close",
    enabled: true,
    width: "",
    height: "",
    minwidth: "",
    minheight: "",
    unmasked_events: ["click"]
  });

  //The body holds the scrolling contents and the footer. The footer holds a panel with the buttons, aligned right
  panel(win, "body", [{ layout: "block", height: "1pr", items: ["contents"] }, { layout: "block", items: ["footer"] }]);
  panel(win, "footer", [{ layout: "block", items: ["buttons"] }], { isfooter: true, spacers: allSpacers });
  panel(win, "buttons", [{ layout: "right", items: ["close"] }]);
  panel(win, "contents", [{ layout: "form", items: ["greeting"] }], { height: "1pr", minheight: "3x", vscroll: true, spacers: allSpacers });

  win.onEvent = event => {
    if (event.target === win.ref("close") && event.event === "click")
      app.close();
  };
}
