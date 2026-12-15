/* The TypeScript application host: the managed service tollium:tsapphost, which the service manager starts on demand
   when BootApp starts an application declared with <application onstart="...">. Every application runs in a worker of
   its own, so a crashing or hanging application can be terminated without affecting the others.

   TODO: report the applications to tollium:apps like the application starters do, so they show up in
   wh tollium:activeapps and the Applications and Users dashboard panels, and can be aborted there */

import { BackendServiceConnection, logError, openBackendService, runBackendService } from "@webhare/services";
import { AsyncWorker } from "@mod-system/js/internal/worker";
import { generateRandomId } from "@webhare/std";
import type { TSAppInvoke, TSAppStartResponse, TSAppWorkerHandle } from "./tsapp";
import type { } from "./service"; //for the tollium:apps entry in BackendServices

declare module "@webhare/services" {
  interface BackendServices {
    "tollium:tsapphost": TSAppHostConnection;
  }
}

/** Stop the host when it has had no applications and no connections for this long */
const idleShutdownMs = 5 * 60_000;

/** Tell the browser that an application ended, over the frontend's shell link, like the application starters do for
    HareScript applications. The browser closes the application once it has this message and the application's link is
    gone. Without it, the browser waits 5 seconds after the link is gone
    @param frontendid - The frontend the application runs in
    @param appId - The id of the application, which the browser got as 'appid' in the start response
    @param error - The error the application crashed with, if any. The browser shows it */
async function reportAppEnded(frontendid: string, appId: string, error?: unknown) {
  try {
    await using apps = await openBackendService("tollium:apps", [], { timeout: 5000 });
    await apps.registerAppStarter("tollium:tsapphost");
    const errors = error ? [{ message: String(error), filename: "", line: 0, col: 0, func: "" }] : [];
    await apps.sendToFrontend(frontendid, { type: "error", appid: "A:" + appId, errors });
  } catch (e) {
    logError(e as Error);
  }
}

interface RunningApp {
  appId: string;
  appName: string;
  worker: AsyncWorker;
}

class TSAppHost {
  apps = new Map<string, RunningApp>();
  /** Number of open connections. BootApp connects before it starts an application, so the host mustn't stop in between */
  connections = 0;
  idleTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.scheduleIdleShutdown();
  }

  scheduleIdleShutdown() {
    if (this.idleTimer)
      clearTimeout(this.idleTimer);
    this.idleTimer = this.isIdle() ? setTimeout(() => this.shutdownIfIdle(), idleShutdownMs) : null;
  }

  isIdle() {
    return !this.apps.size && !this.connections;
  }

  shutdownIfIdle() {
    this.idleTimer = null;
    //Check again: a connection or application may have arrived without rescheduling the timer (eg. in the same tick)
    if (this.isIdle())
      process.exit(0);
    else
      this.scheduleIdleShutdown();
  }

  async startApp(onstart: string, invoke: TSAppInvoke): Promise<TSAppStartResponse> {
    const appId = generateRandomId();
    const worker = new AsyncWorker();
    const app: RunningApp = { appId, appName: invoke.app, worker };
    this.apps.set(appId, app);
    this.scheduleIdleShutdown();

    /** Set once the application has started: the browser knows about it then */
    let started = false;
    const stopApp = (error?: unknown) => {
      if (this.apps.get(appId) !== app)
        return;
      this.apps.delete(appId);
      worker.close();
      this.scheduleIdleShutdown();
      if (started)
        void reportAppEnded(invoke.frontendid, appId, error);
    };
    worker.on("error", error => {
      console.error(`TypeScript application '${app.appName}' (${appId}) failed: ${error}`);
      stopApp(error);
    });

    try {
      const handle = await worker.callFactory<TSAppWorkerHandle>(require.resolve("./tsapp") + "#startAppInWorker", appId, onstart, invoke);
      const response = await handle.getStartResponse();
      started = true;
      //Close the worker when the application ends. The handle is gone when the worker crashes, the error handler stops the app then
      handle.waitForEnd().then(() => stopApp(), error => stopApp(error));
      return response;
    } catch (e) {
      stopApp();
      throw e;
    }
  }
}

export class TSAppHostConnection extends BackendServiceConnection {
  private readonly host: TSAppHost;

  constructor(host: TSAppHost) {
    super();
    this.host = host;
    ++this.host.connections;
    this.host.scheduleIdleShutdown();
  }

  onClose() {
    --this.host.connections;
    this.host.scheduleIdleShutdown();
  }

  /** Start an application. Invoked by BootApp in mod::tollium/lib/internal/appmgmt.whlib
      @param onstart - The function that starts the application, from its onstart attribute
      @param invoke - The start parameters BootApp got from WCS_StartApp
      @returns The response for the browser's StartApp call */
  async startApp(onstart: string, invoke: TSAppInvoke): Promise<TSAppStartResponse> {
    return await this.host.startApp(onstart, invoke);
  }

  /** List the running applications */
  getRunningApps(): Array<{ appId: string; appName: string }> {
    return [...this.host.apps.values()].map(app => ({ appId: app.appId, appName: app.appName }));
  }
}

async function main() {
  const host = new TSAppHost();
  await runBackendService("tollium:tsapphost", () => new TSAppHostConnection(host));
}

void main();
