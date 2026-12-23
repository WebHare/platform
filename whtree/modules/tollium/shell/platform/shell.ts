import { type BaseWireMessage, LinkEndpoint } from "@mod-tollium/web/ui/js/comm/linkendpoint";
import type TransportManager from "@mod-tollium/web/ui/js/comm/transportmanager";
import { createClient, type GetClientInterface } from "@webhare/jsonrpc-client";
import * as $todd from '@mod-tollium/web/ui/js/support.ts';
import type { BackendApplication } from "@mod-tollium/web/ui/js/application";

export type AppSuccessfulStartResponse = {
  status: "ok";
  appdata: {
    /** Initial message */
    data: BaseWireMessage & { status: "appstart" };
    type: "appstart";
  };
  frontendid: string;
  linkid: string;
  appid: string;
};

export type AppStartResponse = AppSuccessfulStartResponse | {
  error: "unexpectedprotocolversion" | "launcherror" | "notloggedin";
  errormessage?: string;
} | {
  type: "expired";
} | {
  errors?: Array<{
    message?: string;
    filename: string;
    line: number;
    col: number;
  }>;
};

/** The link to the tollium:apps service, which pushes shell messages (eg. towl notifications and menu refreshes) and
    the status of our backend applications to this frontend. See mod::tollium/js/internal/tolliumapps/service.ts */
class ShellLink extends LinkEndpoint {
  constructor(shell: TolliumShell, linkid: string, commhost: string, frontendid: string) {
    super({ linkid, commhost, frontendid });
    this.onmessage = (msg: unknown) => shell.gotShellLinkMessage(msg as ShellLinkMessage);
    this.onclosed = () => shell.gotShellLinkClosed(this);
    this.register(shell.transportmgr);
  }
}

export type ShellLinkMessage = {
  type: "broadcast";
  message: { type: string };
} | {
  /** The application starter hosting the application is gone (eg. it crashed) */
  type: "startergone";
  appid: string;
} | {
  /** Status of an application, see BackendApplication.handleMetaMessage */
  type: "error" | "expired" | "debugstatus";
  appid: string;
};

export interface ApplicationPortalService {
  //TODO: this is just a dummy to get started, we'll write up the rest of the service during the transfer from IndyShell to TolliumShell
  startApp(appname: string, options: unknown): Promise<AppStartResponse>;

  executeAction(options: unknown): Promise<unknown>;
}

export type ApplicationPortalRPCService = GetClientInterface<ApplicationPortalService>;

export default class TolliumShell {
  tolliumservice: ApplicationPortalRPCService;
  /** Our backend applications, by appid */
  backendapps = new Map<string, WeakRef<BackendApplication>>;
  /** Messages for applications we didn't get the startApp response for yet, by appid */
  pendingappmessages = new Map<string, ShellLinkMessage[]>;
  transportmgr!: TransportManager; //to be further initialized by IndyShell for now (TODO)
  shelllink: ShellLink | null = null;

  constructor(setup: {
    applicationportal: string;
  }) {
    this.tolliumservice = createClient<ApplicationPortalService>(setup.applicationportal);
  }

  getApplicationById(id: string) {
    for (let i = 0; i < $todd.applications.length; ++i)
      if ($todd.applications[i].whsid === id)
        return $todd.applications[i];
    return null;
  }

  /** Called when backend applications were lost because their application starter went away
      @param openapps - Whether any of them were still open */
  gotAppsLost(openapps: boolean) {
  }

  /** Connect to the shell link the application portal registered for this frontend
      @param linkid - Link id from the shell settings, null when not logged in
      @param frontendid - This page's frontend id
  */
  setShellLink(linkid: string | null, frontendid: string) {
    if (this.shelllink?.options.linkid === linkid)
      return;

    if (this.shelllink) {
      const oldlink = this.shelllink;
      this.shelllink = null;
      oldlink.onclosed = null;
      oldlink.close();
    }
    if (linkid)
      this.shelllink = new ShellLink(this, linkid, location.origin, frontendid);
  }

  gotShellLinkMessage(msg: ShellLinkMessage) {
    $todd.DebugTypedLog("communication", "Received a shell link message", msg);
    if (msg.type === "broadcast") {
      document.documentElement.dispatchEvent(new CustomEvent("tollium-shell:broadcast", { bubbles: true, cancelable: false, detail: msg.message }));
      return;
    }

    const appid = msg.appid.substring(2); //these IDs start with "A:"
    const app = this.backendapps.get(appid)?.deref();
    if (!app) {
      //The shell link may be faster than the startApp response. Keep the message for a while
      const pending = this.pendingappmessages.get(appid);
      if (pending)
        pending.push(msg);
      else {
        this.pendingappmessages.set(appid, [msg]);
        setTimeout(() => {
          if (this.pendingappmessages.delete(appid))
            console.warn(`Received a message for app '${msg.appid}' but cannot find it`, msg);
        }, 30_000);
      }
      return;
    }
    if (msg.type === "startergone") {
      this.backendapps.delete(appid);
      this.gotAppsLost(app.handleMetaClose());
      return;
    }
    if (msg.type === "error" || msg.type === "expired")
      this.backendapps.delete(appid);
    app.handleMetaMessage(msg);
  }

  /** The shell link was closed, eg. because the tollium:apps service restarted or forgot us after we were offline */
  gotShellLinkClosed(link: ShellLink) {
    if (this.shelllink !== link)
      return;
    this.shelllink = null;
    this.onShellLinkLost();
  }

  /** Called when the shell link is lost. Override to register the frontend again */
  onShellLinkLost() {
  }

  registerApplicationFrontendLink(app: BackendApplication, data: AppSuccessfulStartResponse, commhost: string) {
    if (!data.appid)
      throw new Error("No appid in appstart response");

    //The status of the application comes over our shell link. We may not have one yet, eg. in a portal without login
    if (data.linkid)
      this.setShellLink(data.linkid, data.frontendid);

    app.whsid = data.appid; //NOTE also set a bit later when processing appstart ?
    this.backendapps.set(data.appid, new WeakRef(app));

    const pending = this.pendingappmessages.get(data.appid);
    this.pendingappmessages.delete(data.appid);
    for (const msg of pending ?? [])
      this.gotShellLinkMessage(msg);
  }
}
