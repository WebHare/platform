/* TypeScript Tollium applications (EXPERIMENTAL). An application declared with <application onstart="..."> runs in a worker
   of the TypeScript application host (apphost.ts). This file runs in that worker: it implements the server side of the
   Tollium application protocol on top of the link protocol (the counterpart of TolliumWebController in
   mod::tollium/lib/todd/internal/controller.whlib), and calls the application's onstart function.

   Screens are sent as raw Todd component JSON for now: there's no TypeScript screen API yet.

   The application and all its event handlers run in a CodeContext of their own, so code anywhere in the application can
   find its application with getTolliumTSApp().

   Event loop: the start function and every event handler run as a 'task'. A task that waits for the user (eg. for a
   modal screen to close) calls waitForUser, and doesn't count as running while it waits. The browser gets the response
   to a message (or to StartApp) once no task is running anymore. So when a handler opens a modal screen, the browser
   gets that screen, and when the screen closes, the handler continues within the message that closed it. Updates from
   a task that runs outside a message (eg. started from a timer) are sent once no task is running anymore. The
   application closes when it has no windows left and no task is running.

   When the start function or an event handler throws, the error is logged and the application closes. */

import { AsyncLocalStorage } from "node:async_hooks";
import { LinkDispatcher, type LinkEndpoint } from "./linkprotocol";
import { importJSFunction, logError } from "@webhare/services";
import { CodeContext, getScopedResource } from "@webhare/services/src/codecontexts";
import { throwError } from "@webhare/std";
import type { IPCMarshallableData, IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { HareScriptType, setHareScriptType } from "@webhare/hscompat";

/** The key of the running application in its CodeContext */
const appResourceKey = "tollium:tsapp";

/** Close a link if the browser hasn't connected to it for this long. Same as ToddMessageLinkEndpoint */
const linkTimeoutMs = 5 * 60_000;

/** How long close() waits for the disposers of the application's CodeContext before the host closes its worker anyway */
const closeTimeoutMs = 5_000;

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

/** The values of a window's components that changed in the browser, by component name (see getSubmitVariables in frame.tsx) */
export type TolliumFormValues = Record<string, unknown>;

/** The state of a task started with runTask */
interface TaskState {
  /** Number of waitForUser calls in this task that are still waiting. The task doesn't count as running while it's > 0 */
  waits: number;
  /** Whether the task's function has returned or thrown */
  finished: boolean;
}

/** A message from the browser on the application link (see _sendQueuedEvents in application.tsx) */
interface ToddRequest {
  action: string;
  param: unknown;
  forms: Array<{ name: string; fields: TolliumFormValues }>;
  requirereply?: boolean;
}

/** A message from a component in the browser, sent with queueMessage */
export interface TolliumComponentMessage {
  /** The component's target */
  target: string;
  /** The message type, eg. "execute" for an action or "close" for a frame */
  type: string;
  data: unknown;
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
  /** Called when the user closes the window (eg. with the close button in its title bar). Without a handler, the window closes */
  onClose: (() => void | Promise<void>) | null = null;
  /** Called with the values of the window's components that changed in the browser, before the message they came with is handled */
  onFormValues: ((values: TolliumFormValues) => void) | null = null;
  /** Called for messages from the window's components. Without a handler, onClose handles a close of the frame */
  onComponentMessage: ((message: TolliumComponentMessage) => void | Promise<void>) | null = null;

  /** @internal Whether the browser has received any of this window's components */
  sent = false;

  private readonly app: TolliumTSApp;

  constructor(app: TolliumTSApp, name: string) {
    this.app = app;
    this.name = name;
  }

  /** Get the target of a component in this window */
  ref(name: string): string {
    return `${this.name}:${name}`;
  }

  /** Whether the window is still open */
  get isOpen(): boolean {
    return this.app.hasWindow(this);
  }

  /** Send a component (new or updated) to the browser. A window opens once its 'frame' component has been sent.
      Ignored after the window has closed, as the browser would recreate the window (eg. when an asynchronous update
      finishes after the user closed it) */
  sendComponent(component: ToddComponent) {
    if (!this.isOpen)
      return;
    this.app.queueInstruction({ ...component as { [key in string]: IPCMarshallableData }, instr: "component", window: this.name });
  }

  /** Close the window. The application closes when its last window has closed and it isn't running anything */
  close() {
    this.app.closeWindow(this);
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
  /** The CodeContext in which the application and its event handlers run */
  readonly context: CodeContext;

  private readonly dispatcher: LinkDispatcher;
  private readonly appLink: LinkEndpoint;
  private readonly metaLink: LinkEndpoint;
  private readonly windows = new Map<string, TolliumWindow>();
  private instructions: ToddInstruction[] = [];
  private replies: number[] = [];
  private windowCounter = 0;
  private messageQueue = Promise.resolve();
  /** Number of tasks that are running (and not waiting for the user) */
  private activeTasks = 0;
  /** The task the current code runs in */
  private readonly currentTask = new AsyncLocalStorage<TaskState>();
  private idleWaiters: Array<() => void> = [];
  /** Whether a response is being prepared (for StartApp or a message), which will send the queued instructions */
  private responsePending = true;
  private readonly ended = Promise.withResolvers<void>();
  private closed = false;

  constructor(appId: string, dispatcher: LinkDispatcher, invoke: TSAppInvoke) {
    this.appId = appId;
    this.appName = invoke.app;
    this.parameters = invoke.parameters;
    this.lang = invoke.lang;
    this.dispatcher = dispatcher;
    this.context = new CodeContext("tollium:tsapp", { app: invoke.app, appId });
    this.context.setScopedResource(appResourceKey, this);

    //The meta link carries status messages about the application. We don't send any yet, but the browser closes the
    //application when both links are gone
    this.metaLink = dispatcher.createEndpoint(`${dispatcher.portId}/meta`, invoke.frontendid, linkTimeoutMs);
    this.appLink = dispatcher.createEndpoint(`${dispatcher.portId}/app`, invoke.frontendid, linkTimeoutMs);
    this.appLink.onMessage = (data, seqnr) => {
      //Handle messages one at a time, in order, even if the application's handlers are asynchronous
      this.messageQueue = this.messageQueue.then(() => this.context.run(() => this.handleMessage(data as unknown as ToddRequest, seqnr))).catch(e => this.fail(e));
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

  /** @internal Whether the window is open, use TolliumWindow.isOpen */
  hasWindow(win: TolliumWindow): boolean {
    return this.windows.get(win.name) === win;
  }

  /** @internal Close a window, use TolliumWindow.close */
  closeWindow(win: TolliumWindow) {
    if (this.windows.get(win.name) !== win)
      return;
    this.windows.delete(win.name);
    //Drop the window's unsent updates: the browser would recreate the window if it got them after it closed
    this.instructions = this.instructions.filter(instr => instr.window !== win.name);
    if (win.sent)
      this.queueInstruction({ instr: "appupdate", type: "closescreen", screen: win.name });
  }

  /** Set the title of the application's tab */
  setTitle(title: string) {
    this.queueInstruction({ instr: "appupdate", type: "apptab", title, icon: "tollium:tollium/tollium", hasissues: false, appmenu: typedRecordArray([]) });
  }

  /** Run a task (eg. an event handler) in the application's CodeContext. The browser gets the response to the current
      message once all tasks have finished or are waiting for the user
      @returns The task's result */
  runTask<T>(task: () => T | Promise<T>): Promise<T> {
    const state: TaskState = { waits: 0, finished: false };
    ++this.activeTasks;
    return this.context.run(() => this.currentTask.run(state, async () => {
      try {
        return await task();
      } finally {
        state.finished = true;
        if (!state.waits) //a task that's still waiting for the user has already stopped counting as running
          this.taskDone();
      }
    }));
  }

  /** Wait for the user, eg. for a modal screen to close. The current task doesn't count as running while it waits
      Call it from the task itself, not from code that merely inherited the task's context while the task still runs
      (eg. a setTimeout callback set up by a task that's awaiting something else): the browser could then get the
      response to the current message before the task has finished. Start such code with runTask instead.
      @param setup - Called with the function that ends the wait. Call it from an event handler (eg. when the screen closes)
      @returns The value passed to the function that ended the wait */
  waitForUser<T>(setup: (resolve: (value: T) => void) => void): Promise<T> {
    /* Only the task itself may stop counting itself as running. Code outside a task (or in a task that has already
       finished, eg. a timer it set up) would otherwise end the count for another task, and the browser would get the
       response to a message too early */
    const task = this.currentTask.getStore();
    if (!task || task.finished)
      throw new Error("waitForUser must be called from a running task, eg. the start function or an event handler");
    const defer = Promise.withResolvers<T>();
    let waiting = false;
    let done = false;
    const resolve = (value: T) => {
      if (done)
        return;
      done = true;
      //Count the task as running again right away, so the message that ended the wait isn't answered before the task has continued
      if (waiting && --task.waits === 0 && !task.finished)
        ++this.activeTasks;
      defer.resolve(value);
    };
    setup(resolve);
    if (!done) { //not resolved during setup, so wait
      waiting = true;
      if (task.waits++ === 0)
        this.taskDone();
    }
    return defer.promise;
  }

  /** Resolves when no task is running anymore */
  whenIdle(): Promise<void> {
    if (!this.activeTasks)
      return Promise.resolve();
    const defer = Promise.withResolvers<void>();
    this.idleWaiters.push(defer.resolve);
    return defer.promise;
  }

  private taskDone() {
    if (--this.activeTasks > 0)
      return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const waiter of waiters)
      waiter();

    //A task that ran outside a message (eg. from a timer) has no response to send its updates with
    if (!this.responsePending) {
      this.flush();
      this.closeIfDone();
    }
  }

  /** @internal Log an error from the application and close it */
  fail(error: unknown) {
    logError(error as Error);
    this.close();
  }

  /** @internal Close the application if its start function opened no windows */
  closeIfDoneAfterStart() {
    this.closeIfDone();
  }

  /** Close the application if it has no windows left and isn't running anything */
  private closeIfDone() {
    if (!this.windows.size && !this.activeTasks)
      this.close();
  }

  /** Close the application */
  close() {
    if (this.closed)
      return;
    this.closed = true;
    this.appLink.close();
    this.metaLink.close();
    this.dispatcher.close();
    //Only report the end once the context's disposers are done: the host closes the worker then. Don't wait forever for
    //a disposer that never settles, or the worker would never be closed
    const timeout = setTimeout(() => {
      logError(new Error(`TypeScript application '${this.appName}' (${this.appId}) didn't finish closing within ${closeTimeoutMs} ms`));
      this.ended.resolve();
    }, closeTimeoutMs);
    void this.context.close().catch(e => logError(e as Error)).finally(() => {
      clearTimeout(timeout);
      this.ended.resolve();
    });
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
        const win = this.windows.get(windowName);
        if (win)
          win.sent = true;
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
    this.responsePending = false;
    return {
      status: "ok",
      linkid: this.metaLink.linkId,
      frontendid: this.appLink.frontendId,
      appid: this.appId,
      appdata: { type: "appstart", data: this.appLink.getInitialMessage() as unknown as IPCMarshallableRecord }
    };
  }

  private async handleMessage(req: ToddRequest, seqnr: number) {
    if (this.closed) //eg. a message the browser sent along with $terminate
      return;

    this.responsePending = true;
    try {
      this.runTask(async () => {
        for (const form of req.forms ?? []) {
          const win = this.windows.get(form.name);
          if (win?.onFormValues && form.fields && Object.keys(form.fields).length)
            win.onFormValues(form.fields);
        }
        await this.executeMessage(req);
      }).catch(e => this.fail(e));
      await this.whenIdle();
    } finally {
      this.responsePending = false;
      if (req.requirereply)
        this.replies.push(seqnr);
      this.flush();
      this.closeIfDone();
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
        const param = req.param as { window: string; target: string; type: string; data: unknown };
        const win = this.windows.get(param.window);
        if (!win)
          return; //the window has already closed
        if (win.onComponentMessage)
          await win.onComponentMessage({ target: param.target, type: param.type, data: param.data });
        else if (param.type === "close" && param.target === win.ref("frame")) {
          if (win.onClose)
            await win.onClose();
          else
            win.close();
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

/** Get the TypeScript Tollium application the current code runs in
    @throws If the current code doesn't run in a TypeScript Tollium application */
export function getTolliumTSApp(): TolliumTSApp {
  return getScopedResource<TolliumTSApp>(appResourceKey) ?? throwError("Not running inside a TypeScript Tollium application");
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
    const startFunction = await app.context.run(() => importJSFunction<TSAppStartFunction>(onstart));

    //The start function may keep running (eg. waiting for its screen to close) after we've sent the start response
    let started = false;
    let startError: { error: unknown } | undefined;
    void app.runTask(async () => {
      try {
        await startFunction(app);
      } catch (error) {
        if (started)
          app.fail(error);
        else
          startError = { error }; //startAppInWorker will throw it
      }
    });
    await app.whenIdle();
    started = true;
    if (startError)
      throw startError.error;

    const response = app.getStartResponse();
    app.closeIfDoneAfterStart();
    return {
      getStartResponse: () => response,
      waitForEnd: () => app.waitForEnd()
    };
  } catch (e) {
    app.close();
    throw e;
  }
}

