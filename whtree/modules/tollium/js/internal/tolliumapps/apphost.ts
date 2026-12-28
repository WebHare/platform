/* The TypeScript application host: the managed service tollium:tsapphost, which the service manager starts on demand
   when BootApp starts an application declared with <application onstart="...">. Every application runs in a worker of
   its own, so a crashing or hanging application can be terminated without affecting the others. */

import { BackendServiceConnection, runBackendService } from "@webhare/services";
import { AsyncWorker } from "@mod-system/js/internal/worker";
import { generateRandomId } from "@webhare/std";
import type { TSAppInvoke, TSAppStartResponse, TSAppWorkerHandle } from "./tsapp";

declare module "@webhare/services" {
  interface BackendServices {
    "tollium:tsapphost": TSAppHostConnection;
  }
}

/** Stop the host when it has had no applications and no connections for this long */
const idleShutdownMs = 5 * 60_000;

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

    const stopApp = () => {
      if (this.apps.get(appId) !== app)
        return;
      this.apps.delete(appId);
      worker.close();
      this.scheduleIdleShutdown();
    };
    worker.on("error", error => {
      console.error(`TypeScript application '${app.appName}' (${appId}) failed: ${error}`);
      stopApp();
    });

    try {
      const handle = await worker.callFactory<TSAppWorkerHandle>(require.resolve("./tsapp") + "#startAppInWorker", appId, onstart, invoke);
      const response = await handle.getStartResponse();
      //Close the worker when the application ends. The handle is gone when the worker crashes, the error handler stops the app then
      handle.waitForEnd().then(stopApp, stopApp);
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
