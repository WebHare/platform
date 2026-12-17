/* Opens HareScript screens from a TypeScript Tollium application (EXPERIMENTAL). The screens run in a HareScript VM in
   the application's worker, controlled by TolliumJSHostedController (mod::tollium/lib/internal/jshostedcontroller.whlib).
   JavaScript keeps the link with the browser and the event loop: TolliumTSApp passes the requests for HareScript windows
   to deliverRequest(), and sends the instructions HareScript returns. */

import { createVM, type HSVMObject, type HSVMWrapper } from "@webhare/harescript";
import type { IPCMarshallableData, IPCMarshallableRecord } from "@webhare/hscompat/src/hson";

const controllerLib = "mod::tollium/lib/internal/jshostedcontroller.whlib";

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

/** What TolliumJSHostedController's GetChanges returns */
interface HSScreenChanges {
  instructions: ToddInstruction[];
  replydata: IPCMarshallableRecord | null;
  windows: string[];
  closed: boolean;
  result: unknown;
  nextwake: number;
  screencounter: number;
  exitapplication: boolean;
}

/** What the screen host needs from the application */
export interface HSScreenHostApp {
  /** Number of the last window opened. JavaScript windows and HareScript screens share it, as the client orders windows by name */
  windowCounter: number;
  queueInstruction(instr: ToddInstruction): void;
  /** Run a callback after the requests being handled, then send the instructions it queued */
  runInQueue(callback: () => Promise<void>): void;
  /** Called when the host's VM failed. The host can't be used anymore */
  hsScreenHostFailed(host: HSScreenHost): void;
  close(): void;
}

/** The HareScript VM with the controller for an application's HareScript screens */
export class HSScreenHost {
  private readonly app: HSScreenHostApp;
  private vm: HSVMWrapper | null;
  private readonly controller: HSVMObject;
  /** Names of the windows of the HareScript screens */
  private windows = new Set<string>();
  /** Resolves when the open screen closes */
  private screenClosed: PromiseWithResolvers<unknown> | null = null;
  private wakeTimer: NodeJS.Timeout | null = null;

  private constructor(app: HSScreenHostApp, vm: HSVMWrapper, controller: HSVMObject) {
    this.app = app;
    this.vm = vm;
    this.controller = controller;
  }

  /** Create the VM and its controller
      @param invoke - The start parameters of the application, as BootApp got them from WCS_StartApp */
  static async create(app: HSScreenHostApp, invoke: IPCMarshallableRecord): Promise<HSScreenHost> {
    const vm = await createVM();
    try {
      const controller = await vm.loadlib(controllerLib).CreateJSHostedController(invoke) as HSVMObject;
      return new HSScreenHost(app, vm, controller);
    } catch (e) {
      await vm.dispose();
      throw e;
    }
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
      @returns The data for the reply */
  async deliverRequest(req: ToddRequest): Promise<IPCMarshallableRecord | null> {
    const changes = await this.callVM(() => this.controller.DeliverRequest(req, this.app.windowCounter)) as HSScreenChanges;
    this.applyChanges(changes);
    return changes.replydata;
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
    }
  }

  private applyChanges(changes: HSScreenChanges) {
    this.app.windowCounter = Math.max(this.app.windowCounter, changes.screencounter);
    this.windows = new Set(changes.windows);
    for (const instr of changes.instructions)
      this.app.queueInstruction(instr);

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
    const vm = this.vm;
    this.vm = null;
    await vm?.dispose();
  }
}
