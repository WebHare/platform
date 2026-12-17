/* TypeScript Tollium applications (EXPERIMENTAL). An application declared with <application onstart="..."> runs in a worker
   of the TypeScript application host (apphost.ts). This file runs in that worker: it implements the server side of the
   Tollium application protocol on top of the link protocol (the counterpart of TolliumWebController in
   mod::tollium/lib/todd/internal/controller.whlib), and calls the application's onstart function.

   Screens are sent as raw Todd component JSON for now: there's no TypeScript screen API yet. An application can also open
   HareScript screens with runHareScriptScreen, see hsscreen.ts */

import { LinkDispatcher, type LinkEndpoint } from "./linkprotocol";
import { getRequestWindow, HSScreenHost, type FileTransferRequest, type HSScreenHostApp, type ReplyCallback, type ToddInstruction, type ToddRequest } from "./hsscreen";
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
export class TolliumTSApp implements HSScreenHostApp {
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
  private readonly invoke: TSAppInvoke;
  private instructions: ToddInstruction[] = [];
  private replies: Array<{ seqnr: number; replydata: IPCMarshallableRecord | null }> = [];
  /** @internal Number of the last window opened, by us or by a HareScript screen */
  windowCounter = 0;
  private messageQueue = Promise.resolve();
  /** Whether we're handling a message. Its handler sends the instructions queued meanwhile */
  private handlingMessage = false;
  /** Whether instructions queued outside a message handler are sent automatically. Not until the StartApp response is sent */
  private autoFlush = false;
  private flushScheduled = false;
  private hsScreenHost: Promise<HSScreenHost> | null = null;
  /** The screen host once it's created */
  private hsScreenHostReady: HSScreenHost | null = null;
  private readonly ended = Promise.withResolvers<void>();
  private closed = false;

  constructor(appId: string, dispatcher: LinkDispatcher, invoke: TSAppInvoke) {
    this.appId = appId;
    this.appName = invoke.app;
    this.parameters = invoke.parameters;
    this.lang = invoke.lang;
    this.invoke = invoke;
    this.dispatcher = dispatcher;

    //The meta link carries status messages about the application. We don't send any yet, but the browser closes the
    //application when both links are gone
    this.metaLink = dispatcher.createEndpoint(`${dispatcher.portId}/meta`, invoke.frontendid, linkTimeoutMs);
    this.appLink = dispatcher.createEndpoint(`${dispatcher.portId}/app`, invoke.frontendid, linkTimeoutMs);
    this.appLink.onMessage = (data, seqnr) => {
      const req = data as unknown as ToddRequest;
      const reply = this.createReply(req, seqnr);
      //Handle messages one at a time, in order, even if the application's handlers are asynchronous
      const queue = () => this.runInQueue(() => this.handleMessage(req, reply));
      //While the HareScript VM is busy, a modal HareScript screen may be waiting for this request: our queue is still
      //busy with the request that opened it
      if (this.hsScreenHostReady?.offerRequest(req, reply, queue))
        return;
      if (req.action === "$terminate" && this.hsScreenHostReady?.isBusy()) { //don't wait for a modal screen to close
        this.close();
        return;
      }
      queue();
    };
    dispatcher.onFileTransfer = request => this.handleFileTransfer(request);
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

  /** Open a HareScript screen in a window of its own. The screen runs in a HareScript VM in this application's worker.
      Its handlers can open modal screens (eg. RunMessageBox) and transfer files as usual. Only one HareScript screen
      (with its modal screens) can be open at a time.

      Don't await the result in an event handler: the screen opens after the handler finishes, so that would wait
      forever. Start the screen from the handler and handle its result asynchronously instead.
      @param screenref - The screen, eg. "mod::webhare_testsuite/screens/tests/tsbridge.xml#hello"
      @param params - The parameters for the screen's Init
      @returns The result of the screen once it closes, as RunScreen in HareScript returns it: the result of the screen's
        Submit function, or the tolliumresult (eg. "ok" or "cancel") if Submit returns a BOOLEAN. An empty string if
        the application closes first.
      @throws If the screen fails, eg. when its Init or one of its handlers throws. Its window is closed then */
  async runHareScriptScreen(screenref: string, params?: IPCMarshallableRecord): Promise<unknown> {
    if (this.closed)
      throw new Error(`Application '${this.appName}' has already closed`);

    //Open the screen between the handling of other messages, so the HareScript VM handles one call at a time
    const opened = Promise.withResolvers<{ result: Promise<unknown> }>();
    this.runInQueue(async () => {
      try {
        const host = await this.getHSScreenHost();
        opened.resolve(await host.openScreen(screenref, params ?? null));
      } catch (e) {
        opened.reject(e);
      }
    });
    return await (await opened.promise).result;
  }

  private getHSScreenHost(): Promise<HSScreenHost> {
    if (!this.hsScreenHost) {
      const created = HSScreenHost.create(this, this.invoke as unknown as IPCMarshallableRecord);
      this.hsScreenHost = created;
      created.then(host => {
        if (this.hsScreenHost === created)
          this.hsScreenHostReady = host;
      }, () => {
        if (this.hsScreenHost === created)
          this.hsScreenHost = null; //try again next time
      });
    }
    return this.hsScreenHost;
  }

  /** @internal Id of the IPC port of our link dispatcher */
  get portId(): string {
    return this.dispatcher.portId;
  }

  /** @internal The VM of a screen host failed, so the next HareScript screen needs a new one */
  hsScreenHostFailed(host: HSScreenHost) {
    if (this.hsScreenHostReady === host) {
      this.hsScreenHostReady = null;
      this.hsScreenHost = null;
    }
  }

  /** Close the application */
  close() {
    if (this.closed)
      return;
    this.closed = true;
    this.hsScreenHost?.then(host => host.dispose(), () => { });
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
    //Instructions queued outside a message handler (eg. after an asynchronous operation) are sent once the current code is done
    if (this.autoFlush && !this.handlingMessage && !this.flushScheduled) {
      this.flushScheduled = true;
      setImmediate(() => {
        this.flushScheduled = false;
        if (!this.handlingMessage)
          this.flush();
      });
    }
  }

  /** @internal Run a callback after the messages being handled, then send the instructions it queued */
  runInQueue(callback: () => Promise<void>) {
    this.messageQueue = this.messageQueue.then(async () => {
      this.handlingMessage = true;
      try {
        await callback();
      } catch (e) {
        logError(e as Error);
      } finally {
        this.handlingMessage = false;
        this.flush();
      }
    });
  }

  /** @internal Send the queued instructions and replies to the browser, in a 'response' like TransmitDirtyComponents */
  flush() {
    if (this.closed)
      return;
    //Replies go last, so the browser doesn't become idle before it has processed the rest
    const instructions: ToddInstruction[] = [...this.instructions, ...this.replies.map(reply => ({ instr: "reply", ...reply }))];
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
    this.autoFlush = true;
    return {
      status: "ok",
      linkid: this.metaLink.linkId,
      frontendid: this.appLink.frontendId,
      appid: this.appId,
      appdata: { type: "appstart", data: this.appLink.getInitialMessage() as unknown as IPCMarshallableRecord }
    };
  }

  /** Create the callback that queues the reply to a request, if it requires one. Only its first call counts */
  private createReply(req: ToddRequest, seqnr: number): ReplyCallback {
    let replied = false;
    return replydata => {
      if (replied)
        return;
      replied = true;
      if (req.requirereply)
        this.replies.push({ seqnr, replydata }); //flush() sends it
    };
  }

  private async handleMessage(req: ToddRequest, reply: ReplyCallback) {
    try {
      await this.executeMessage(req, reply);
    } finally {
      reply(null); //runInQueue logs any error. The reply must go out anyway
    }
  }

  private async executeMessage(req: ToddRequest, reply: ReplyCallback): Promise<void> {
    //Requests for HareScript windows go to their VM, with the forms of HareScript windows. Pass those forms on with any
    //other request too, so the HareScript screens always see the current state of their fields
    const hsHost = this.hsScreenHost ? await this.hsScreenHost.catch(() => null) : null;
    if (hsHost) {
      const hsForms = req.forms?.filter(form => hsHost.ownsWindow(form.name)) ?? [];
      const reqWindow = getRequestWindow(req);
      if (reqWindow && hsHost.ownsWindow(reqWindow))
        return await hsHost.deliverRequest({ action: req.action, param: req.param, forms: hsForms }, reply);
      if (hsForms.length)
        await hsHost.deliverRequest({ action: "$nop", param: "", forms: hsForms }, () => { });
    }

    await this.executeTSMessage(req);
  }

  /** Handle a request of filetransfer.shtml. Only HareScript screens have components that transfer files */
  private async handleFileTransfer(request: FileTransferRequest): Promise<IPCMarshallableRecord | null> {
    const hsHost = this.hsScreenHostReady;
    return hsHost && !this.closed ? await hsHost.fileTransfer(request) : null;
  }

  private async executeTSMessage(req: ToddRequest) {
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

