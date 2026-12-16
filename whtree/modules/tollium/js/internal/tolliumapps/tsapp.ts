/* TypeScript Tollium applications (EXPERIMENTAL). An application declared with <application onstart="..."> runs in a worker
   of the TypeScript application host (apphost.ts). This file runs in that worker: it implements the server side of the
   Tollium application protocol on top of the link protocol (the counterpart of TolliumWebController in
   mod::tollium/lib/todd/internal/controller.whlib), and calls the application's onstart function.

   Screens are sent as raw Todd component JSON for now: there's no TypeScript screen API yet. */

import { LinkDispatcher, type LinkEndpoint } from "./linkprotocol";
import { importJSFunction, logError } from "@webhare/services";
import type { IPCMarshallableData, IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { HareScriptType, setHareScriptType } from "@webhare/hscompat";

/** Close a link if the browser hasn't connected to it for this long. Same as ToddMessageLinkEndpoint */
const linkTimeoutMs = 5 * 60_000;

/** The start parameters BootApp got from WCS_StartApp in applicationportal.whlib (only the cells we use) */
export interface TSAppInvoke {
  app: string;
  frontendid: string;
  parameters: string[];
  lang: string;
  launchuserinfo: {
    loggedin: number;
    loggedin_name: string;
  };
}

/** The response for the browser's StartApp call, as gotApplication in application.tsx expects it */
export interface TSAppStartResponse {
  status: "ok";
  linkid: string;
  frontendid: string;
  appid: string;
  appdata: {
    type: "appstart";
    data: IPCMarshallableRecord;
  };
}

/** An instruction for the browser, eg. { instr: "component", ... } */
type ToddInstruction = { instr: string; window?: string } & { [key in string]: IPCMarshallableData };

/** A message from the browser on the application link (see _sendQueuedEvents in application.tsx) */
interface ToddRequest {
  action: string;
  param: unknown;
  forms: unknown[];
  requirereply?: boolean;
}

/** A Todd component as sent to the browser, without the 'instr' and 'window' cells the window adds */
export interface ToddComponent {
  type: string;
  /** Name of the component, prefixed with its window name (use TolliumWindow.ref) */
  target: string;
  [key: string]: unknown;
}

/** An event for a component, eg. a click on a button */
export interface TolliumComponentEvent {
  /** The component's target */
  target: string;
  /** The event, eg. "click" */
  event: string;
}

/** A Tollium window (screen) in the browser */
export class TolliumWindow {
  readonly name: string;
  /** Called for events on components in this window */
  onEvent: ((event: TolliumComponentEvent) => void | Promise<void>) | null = null;
  /** Called when the user closes the window (eg. with the close button in its title bar) */
  onClose: (() => void | Promise<void>) | null = null;

  private readonly app: TolliumTSApp;

  constructor(app: TolliumTSApp, name: string) {
    this.app = app;
    this.name = name;
  }

  /** Get the target of a component in this window */
  ref(name: string): string {
    return `${this.name}:${name}`;
  }

  /** Send a component (new or updated) to the browser. A window opens once its 'frame' component has been sent */
  sendComponent(component: ToddComponent) {
    this.app.queueInstruction({ ...component as { [key in string]: IPCMarshallableData }, instr: "component", window: this.name });
  }
}

/** A running TypeScript Tollium application. Passed to the application's onstart function */
export class TolliumTSApp {
  readonly appId: string;
  /** Name of the application, eg. "webhare_testsuite:tshelloworld" */
  readonly appName: string;
  /** Parameters from the application's URL, eg. ?app=module:app(param1,param2) */
  readonly parameters: string[];
  readonly lang: string;

  private readonly dispatcher: LinkDispatcher;
  private readonly appLink: LinkEndpoint;
  private readonly metaLink: LinkEndpoint;
  private readonly windows = new Map<string, TolliumWindow>();
  private instructions: ToddInstruction[] = [];
  private replies: number[] = [];
  private windowCounter = 0;
  private messageQueue = Promise.resolve();
  private readonly ended = Promise.withResolvers<void>();
  private closed = false;

  constructor(appId: string, dispatcher: LinkDispatcher, invoke: TSAppInvoke) {
    this.appId = appId;
    this.appName = invoke.app;
    this.parameters = invoke.parameters;
    this.lang = invoke.lang;
    this.dispatcher = dispatcher;

    //The meta link carries status messages about the application. We don't send any yet, but the browser closes the
    //application when both links are gone
    this.metaLink = dispatcher.createEndpoint(`${dispatcher.portId}/meta`, invoke.frontendid, linkTimeoutMs);
    this.appLink = dispatcher.createEndpoint(`${dispatcher.portId}/app`, invoke.frontendid, linkTimeoutMs);
    this.appLink.onMessage = (data, seqnr) => {
      //Handle messages one at a time, in order, even if the application's handlers are asynchronous
      this.messageQueue = this.messageQueue.then(() => this.handleMessage(data as unknown as ToddRequest, seqnr));
    };
    this.appLink.onTimeout = () => this.close();
    this.metaLink.onTimeout = () => this.close();

    this.queueInstruction({ instr: "init", whsid: this.appLink.linkId, lang: this.lang });
  }

  /** Create a new window. It opens once its frame has been sent */
  createWindow(): TolliumWindow {
    const win = new TolliumWindow(this, `todd${String(++this.windowCounter).padStart(10, "0")}`);
    this.windows.set(win.name, win);
    return win;
  }

  /** Set the title of the application's tab */
  setTitle(title: string) {
    this.queueInstruction({ instr: "appupdate", type: "apptab", title, icon: "tollium:tollium/tollium", hasissues: false, appmenu: typedRecordArray([]) });
  }

  /** Close the application */
  close() {
    if (this.closed)
      return;
    this.closed = true;
    this.appLink.close();
    this.metaLink.close();
    this.dispatcher.close();
    this.ended.resolve();
  }

  /** @internal Resolves when the application has closed */
  waitForEnd(): Promise<void> {
    return this.ended.promise;
  }

  /** @internal Queue an instruction for the browser. Sent by flush() */
  queueInstruction(instr: ToddInstruction) {
    this.instructions.push(instr);
  }

  /** @internal Send the queued instructions and replies to the browser, in a 'response' like TransmitDirtyComponents */
  flush() {
    if (this.closed)
      return;
    //Replies go last, so the browser doesn't become idle before it has processed the rest
    const instructions: ToddInstruction[] = [...this.instructions, ...this.replies.map(seqnr => ({ instr: "reply", seqnr, replydata: null }))];
    this.instructions = [];
    this.replies = [];
    if (!instructions.length)
      return;

    //Group the component instructions by window, as TransmitDirtyComponents does
    const screens = new Map<string, ToddInstruction[]>();
    const other: ToddInstruction[] = [];
    for (const instr of instructions) {
      if ((instr.instr === "component" || instr.instr === "update") && instr.window) {
        const windowName = instr.window;
        if (!screens.has(windowName))
          screens.set(windowName, []);
        screens.get(windowName)!.push(instr);
      } else
        other.push(instr);
    }

    this.appLink.queueMessage({
      type: "response",
      response: {
        instructions: typedRecordArray(other),
        screens: typedRecordArray([...screens].map(([name, messages]) => ({ name, messages: typedRecordArray(messages) })))
      }
    });
  }

  /** @internal Get the response for the browser's StartApp call, with the messages queued so far */
  getStartResponse(): TSAppStartResponse {
    this.flush();
    return {
      status: "ok",
      linkid: this.metaLink.linkId,
      frontendid: this.appLink.frontendId,
      appid: this.appId,
      appdata: { type: "appstart", data: this.appLink.getInitialMessage() as unknown as IPCMarshallableRecord }
    };
  }

  private async handleMessage(req: ToddRequest, seqnr: number) {
    try {
      await this.executeMessage(req);
    } catch (e) {
      logError(e as Error);
    } finally {
      if (req.requirereply)
        this.replies.push(seqnr);
      this.flush();
    }
  }

  private async executeMessage(req: ToddRequest) {
    switch (req.action) {
      case "$nop": //sent to transfer form state, which we don't use yet
      case "$formstate":
        return;
      case "$terminate": //the browser closes the application
        this.close();
        return;
      case "componentmessage": {
        const param = req.param as { window: string; target: string; type: string };
        const win = this.windows.get(param.window);
        if (win && param.type === "close" && param.target === win.ref("frame")) {
          if (win.onClose)
            await win.onClose();
          else
            this.close(); //no handler, so closing the window closes the application
        }
        return;
      }
    }

    //Other actions are events for components: "<window>.<target>"
    const dotPos = req.action.indexOf(".");
    const win = dotPos > 0 ? this.windows.get(req.action.substring(0, dotPos)) : undefined;
    if (!win) {
      console.warn(`Application '${this.appName}' got an unexpected action '${req.action}'`);
      return;
    }
    await win.onEvent?.({ target: req.action.substring(dotPos + 1), event: String(req.param) });
  }
}

/** The signature of a function in an <application onstart="..."> attribute */
export type TSAppStartFunction = (app: TolliumTSApp) => void | Promise<void>;

/** The handle the application host gets for an application running in its worker */
export interface TSAppWorkerHandle {
  getStartResponse(): TSAppStartResponse;
  waitForEnd(): Promise<void>;
}

function typedRecordArray<T>(arr: T[]): T[] {
  setHareScriptType(arr, HareScriptType.RecordArray);
  return arr;
}

/** Start an application in this worker. Invoked by the application host with AsyncWorker.callFactory */
export async function startAppInWorker(appId: string, onstart: string, invoke: TSAppInvoke): Promise<TSAppWorkerHandle> {
  const dispatcher = new LinkDispatcher(`tsapp-${appId}`);
  await dispatcher.start();
  const app = new TolliumTSApp(appId, dispatcher, invoke);
  try {
    const startFunction = await importJSFunction<TSAppStartFunction>(onstart);
    await startFunction(app);
    const response = app.getStartResponse();
    return {
      getStartResponse: () => response,
      waitForEnd: () => app.waitForEnd()
    };
  } catch (e) {
    app.close();
    throw e;
  }
}

