/* Opens HareScript screens from a TypeScript Tollium application (EXPERIMENTAL). The screens run in a HareScript VM in
   the application's worker, controlled by TolliumJSHostedController (mod::tollium/lib/internal/jshostedcontroller.whlib).
   JavaScript keeps the link with the browser and the event loop: TolliumTSApp passes the requests for HareScript windows
   to deliverRequest(), and sends the instructions HareScript returns.

   A modal screen (eg. RunModal or RunMessageBox in a handler) runs while the VM call that runs the handler is still
   busy. Its loop calls exchangeModalChanges with CallJS to send its changes and wait for the next request for its
   windows. While the VM is busy, the application hands requests for HareScript windows and file transfers to
   offerRequest() and fileTransfer() instead of its own message queue, so they reach that loop. */

import { createVM, type HSVMObject, type HSVMWrapper } from "@webhare/harescript";
import type { IPCMarshallableData, IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { randomUUID } from "node:crypto";
import type { FileTransferLinkRequest } from "./linkprotocol";

const controllerLib = "mod::tollium/lib/internal/jshostedcontroller.whlib";

/** Wait this long for a busy VM call to finish when disposing the host */
const disposeTimeoutMs = 5000;

/** An instruction for the browser, eg. { instr: "component", ... } */
export type ToddInstruction = { instr: string; window?: string } & { [key in string]: IPCMarshallableData };

/** A form in a request from the browser: the state of the fields of a window */
export interface ToddForm {
  name: string;
  fields: unknown;
}

/** A message from the browser on the application link (see _sendQueuedEvents in application.tsx) */
export interface ToddRequest {
  action: string;
  param: unknown;
  forms: ToddForm[];
  requirereply?: boolean;
}

/** A request of filetransfer.shtml for a component (see ProcessLinkMessage in controllerbase.whlib) */
export type FileTransferRequest = FileTransferLinkRequest;

/** Receives the data for the reply to a request. Calls after the first are ignored */
export type ReplyCallback = (replydata: IPCMarshallableRecord | null) => void;

/** What TolliumJSHostedController's GetChanges returns */
interface HSScreenChanges {
  instructions: ToddInstruction[];
  hasreply: boolean;
  replydata: IPCMarshallableRecord | null;
  windows: string[];
  closed: boolean;
  result: unknown;
  nextwake: number;
  screencounter: number;
  exitapplication: boolean;
  transfers: Array<{ transferid: number; response: IPCMarshallableRecord | null }>;
}

/** Work for the VM that arrived while it was busy */
type InboxItem = {
  type: "request";
  request: ToddRequest;
  reply: ReplyCallback;
  /** Pass the item to the application's message queue again, if no modal screen took it */
  requeue: () => void;
} | {
  type: "filetransfer";
  request: FileTransferRequest;
  transferid: number;
  requeue: () => void;
};

/** What exchangeModalChanges returns to RunModalScreen */
type ModalInput = { type: "request"; request: ToddRequest }
  | { type: "filetransfer"; request: FileTransferRequest; transferid: number }
  | { type: "timeout" }
  | { type: "terminate" };

/** What the screen host needs from the application */
export interface HSScreenHostApp {
  /** Number of the last window opened. JavaScript windows and HareScript screens share it, as the client orders windows by name */
  windowCounter: number;
  /** Id of the IPC port of the application's link dispatcher, which filetransfer.shtml connects to */
  readonly portId: string;
  queueInstruction(instr: ToddInstruction): void;
  /** Run a callback after the requests being handled, then send the instructions it queued */
  runInQueue(callback: () => Promise<void>): void;
  /** Send the queued instructions and replies now */
  flush(): void;
  /** Called when the host's VM failed. The host can't be used anymore */
  hsScreenHostFailed(host: HSScreenHost): void;
  close(): void;
}

/** The hosts by id, so exchangeModalChanges can find them. Kept on globalThis in case this file gets loaded twice */
function getHostRegistry(): Map<string, HSScreenHost> {
  const key = Symbol.for("webhare.tollium.hsscreenhosts");
  const global = globalThis as { [key]?: Map<string, HSScreenHost> };
  global[key] ??= new Map<string, HSScreenHost>();
  return global[key];
}

/** Get the window a request is for, if any */
export function getRequestWindow(req: ToddRequest): string | null {
  if (req.action === "componentmessage")
    return (req.param as { window: string }).window;
  const dotPos = req.action.indexOf(".");
  return dotPos > 0 ? req.action.substring(0, dotPos) : null;
}

/** The HareScript VM with the controller for an application's HareScript screens */
export class HSScreenHost {
  /** Id for the CallJS calls of RunModalScreen */
  readonly id: string;
  private readonly app: HSScreenHostApp;
  private vm: HSVMWrapper | null;
  private readonly controller: HSVMObject;
  /** Names of the windows of the HareScript screens */
  private windows = new Set<string>();
  /** Resolves when the open screen closes */
  private screenClosed: PromiseWithResolvers<unknown> | null = null;
  private wakeTimer: NodeJS.Timeout | null = null;
  /** Number of VM calls running (more than one if a modal screen's loop waits in a call) */
  private busy = 0;
  private idle: PromiseWithResolvers<void> | null = null;
  /** Work that arrived while the VM was busy */
  private inbox: InboxItem[] = [];
  /** Set while a modal screen waits for its next request */
  private modalWaiter: PromiseWithResolvers<ModalInput> | null = null;
  private modalTimer: NodeJS.Timeout | null = null;
  /** Receives the reply to the last request passed to the VM, once HareScript reports it */
  private outstandingReply: ReplyCallback | null = null;
  private transferCounter = 0;
  /** File transfers waiting for HareScript's response, by id */
  private pendingTransfers = new Map<number, (response: IPCMarshallableRecord | null) => void>();

  private constructor(app: HSScreenHostApp, vm: HSVMWrapper, controller: HSVMObject, id: string) {
    this.app = app;
    this.vm = vm;
    this.controller = controller;
    this.id = id;
  }

  /** Create the VM and its controller
      @param invoke - The start parameters of the application, as BootApp got them from WCS_StartApp */
  static async create(app: HSScreenHostApp, invoke: IPCMarshallableRecord): Promise<HSScreenHost> {
    const vm = await createVM();
    try {
      const id = randomUUID();
      const controller = await vm.loadlib(controllerLib).CreateJSHostedController(invoke, { hostid: id, portid: app.portId }) as HSVMObject;
      const host = new HSScreenHost(app, vm, controller, id);
      getHostRegistry().set(id, host);
      return host;
    } catch (e) {
      await vm.dispose();
      throw e;
    }
  }

  /** Whether a VM call is running, eg. a handler that waits for a modal screen */
  isBusy(): boolean {
    return this.busy > 0;
  }

  /** Whether a window belongs to a HareScript screen */
  ownsWindow(name: string): boolean {
    return this.windows.has(name);
  }

  /** Open a screen as a top-level window
      @param screenref - The screen, eg. "mod::webhare_testsuite/screens/tests/tsbridge.xml#hello"
      @param params - The parameters for the screen's Init
      @returns A promise for the result of the screen once it closes, as RunScreen returns it. An empty string if the
        application closes first. It rejects if the screen fails later, eg. when one of its handlers throws */
  async openScreen(screenref: string, params: IPCMarshallableRecord | null): Promise<{ result: Promise<unknown> }> {
    if (this.screenClosed)
      throw new Error(`Only one HareScript screen can be open at a time`);

    const changes = await this.callVM(() => this.controller.OpenScreen(screenref, params, this.app.windowCounter)) as HSScreenChanges;
    const screen = Promise.withResolvers<unknown>();
    this.screenClosed = screen;
    this.applyChanges(changes);
    return { result: screen.promise };
  }

  /** Execute a request from the browser for one of our windows
      @param req - The request. Its forms should only contain those of our windows
      @param reply - Receives the data for the reply. A modal screen opened by the request's handler gets it there
        before this call finishes */
  async deliverRequest(req: ToddRequest, reply: ReplyCallback): Promise<void> {
    this.outstandingReply = reply;
    const changes = await this.callVM(() => this.controller.DeliverRequest(req, this.app.windowCounter)) as HSScreenChanges;
    this.applyChanges(changes);
  }

  /** Take a request from the browser while the VM is busy, so a modal screen waiting for it gets it
      @param req - The request
      @param reply - Receives the data for the reply
      @param requeue - Passes the request to the application's message queue again, if no modal screen takes it
      @returns True if we took the request: it's for one of our windows (or carries their forms) and the VM is busy */
  offerRequest(req: ToddRequest, reply: ReplyCallback, requeue: () => void): boolean {
    if (!this.busy || !this.vm || req.action === "$terminate")
      return false;

    const forms = req.forms?.filter(form => this.ownsWindow(form.name)) ?? [];
    const reqWindow = getRequestWindow(req);
    if (reqWindow ? !this.ownsWindow(reqWindow) : !forms.length)
      return false;

    this.addToInbox({ type: "request", request: { action: req.action, param: req.param, forms }, reply, requeue });
    return true;
  }

  /** Handle a request of filetransfer.shtml for a component of one of our windows
      @param request - The request
      @returns The response for filetransfer.shtml, null if there's nothing to send */
  fileTransfer(request: FileTransferRequest): Promise<IPCMarshallableRecord | null> {
    const transferid = ++this.transferCounter;
    const response = new Promise<IPCMarshallableRecord | null>(resolve => this.pendingTransfers.set(transferid, resolve));
    const run = () => this.app.runInQueue(async () => {
      if (!this.vm) {
        this.resolveTransfer(transferid, null);
        return;
      }
      this.applyChanges(await this.callVM(() => this.controller.FileTransfer(request, transferid, this.app.windowCounter)) as HSScreenChanges);
    });

    if (this.busy) //a modal screen may be waiting for it
      this.addToInbox({ type: "filetransfer", request, transferid, requeue: run });
    else
      run();
    return response;
  }

  /** @internal Called by RunModalScreen through exchangeModalChanges: send its changes and wait for its next request */
  async exchangeModal(changes: HSScreenChanges): Promise<ModalInput> {
    this.applyChanges(changes, { modal: true });
    this.app.flush(); //the request that opened the screen may still be running, so we have to send them ourselves

    const item = this.inbox.shift();
    if (item)
      return this.takeInboxItem(item);
    if (!this.vm)
      return { type: "terminate" };

    this.modalWaiter = Promise.withResolvers<ModalInput>();
    if (changes.nextwake >= 0)
      this.modalTimer = setTimeout(() => this.resolveModalWaiter({ type: "timeout" }), changes.nextwake);
    return this.modalWaiter.promise;
  }

  private addToInbox(item: InboxItem) {
    if (this.modalWaiter)
      this.resolveModalWaiter(this.takeInboxItem(item));
    else
      this.inbox.push(item);
  }

  private takeInboxItem(item: InboxItem): ModalInput {
    if (item.type === "request") {
      this.outstandingReply = item.reply;
      return { type: "request", request: item.request };
    }
    return { type: "filetransfer", request: item.request, transferid: item.transferid };
  }

  private resolveModalWaiter(input: ModalInput) {
    if (this.modalTimer)
      clearTimeout(this.modalTimer);
    this.modalTimer = null;
    const waiter = this.modalWaiter;
    this.modalWaiter = null;
    waiter?.resolve(input);
  }

  private resolveTransfer(transferid: number, response: IPCMarshallableRecord | null) {
    const resolve = this.pendingTransfers.get(transferid);
    this.pendingTransfers.delete(transferid);
    resolve?.(response);
  }

  private async tick() {
    if (!this.vm)
      return;
    this.applyChanges(await this.callVM(() => this.controller.Tick(this.app.windowCounter)) as HSScreenChanges);
  }

  /** Call the controller. An exception the HareScript code doesn't catch terminates the VM, so then close our windows,
      fail the open screen and dispose of the VM */
  private async callVM(call: () => Promise<unknown>): Promise<unknown> {
    if (!this.vm)
      throw new Error(`The HareScript VM for the screens of this application has already been closed`);
    ++this.busy;
    try {
      return await call();
    } catch (e) {
      for (const screen of this.windows)
        this.app.queueInstruction({ instr: "appupdate", type: "closescreen", screen });
      this.windows.clear();
      this.screenClosed?.reject(e);
      this.screenClosed = null;
      this.app.hsScreenHostFailed(this);
      void this.dispose();
      throw e;
    } finally {
      if (--this.busy === 0) {
        this.idle?.resolve();
        this.idle = null;
        //Work no modal screen took goes through the application's queue
        const leftovers = this.inbox;
        this.inbox = [];
        for (const item of leftovers)
          item.requeue();
      }
    }
  }

  private applyChanges(changes: HSScreenChanges, { modal = false } = {}) {
    this.app.windowCounter = Math.max(this.app.windowCounter, changes.screencounter);
    this.windows = new Set(changes.windows);
    for (const instr of changes.instructions)
      this.app.queueInstruction(instr);

    if (changes.hasreply) {
      const reply = this.outstandingReply;
      this.outstandingReply = null;
      reply?.(changes.replydata);
    }
    for (const transfer of changes.transfers)
      this.resolveTransfer(transfer.transferid, transfer.response);

    if (modal) //the rest is about the screen opened by openScreen, which waits for the modal screen
      return;

    if (this.wakeTimer)
      clearTimeout(this.wakeTimer);
    this.wakeTimer = changes.nextwake >= 0 ? setTimeout(() => this.app.runInQueue(() => this.tick()), changes.nextwake) : null;

    if (changes.closed && this.screenClosed) {
      this.screenClosed.resolve(changes.result);
      this.screenClosed = null;
    }
    if (changes.exitapplication)
      this.app.close();
  }

  /** Close the screens and the VM */
  async dispose() {
    if (!this.vm)
      return;
    if (this.wakeTimer)
      clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
    this.screenClosed?.resolve(""); //like RunScreen when the user disconnects
    this.screenClosed = null;

    if (this.busy) { //let a waiting modal screen terminate, and its call finish
      this.idle ??= Promise.withResolvers<void>();
      this.resolveModalWaiter({ type: "terminate" });
      await Promise.race([this.idle.promise, new Promise(resolve => setTimeout(resolve, disposeTimeoutMs))]);
    }

    this.outstandingReply?.(null);
    this.outstandingReply = null;
    for (const transferid of [...this.pendingTransfers.keys()])
      this.resolveTransfer(transferid, null);
    getHostRegistry().delete(this.id);

    const vm = this.vm;
    this.vm = null;
    await vm?.dispose();
  }
}

/** Called by TolliumJSHostedController's RunModalScreen with CallJS: send the changes of a modal screen and wait for
    its next request, file transfer or wake up
    @param hostId - The id of the HSScreenHost
    @param changes - The changes, see GetChanges in jshostedcontroller.whlib */
export async function exchangeModalChanges(hostId: string, changes: HSScreenChanges): Promise<ModalInput> {
  const host = getHostRegistry().get(hostId);
  if (!host)
    return { type: "terminate" };
  return await host.exchangeModal(changes);
}
