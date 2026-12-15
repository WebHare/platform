import { type BaseWireMessage, LinkEndpoint } from "@mod-tollium/web/ui/js/comm/linkendpoint";
import type TransportManager from "@mod-tollium/web/ui/js/comm/transportmanager";
import { createClient, type GetClientInterface } from "@webhare/jsonrpc-client";
import * as $todd from '@mod-tollium/web/ui/js/support.ts';
import type { BackendApplication } from "@mod-tollium/web/ui/js/application";
import { emplace } from "@webhare/std";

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

class FrontendLink extends LinkEndpoint {
  apps = new Map<string, WeakRef<BackendApplication>>;
  shell: TolliumShell;

  constructor(shell: TolliumShell, linkid: string, commhost: string, frontendid: string) {
    super({ linkid, commhost, frontendid });
    this.shell = shell;
    this.onmessage = this._gotMetaMessage.bind(this) as (msg: unknown) => void;
    this.onclosed = this._gotMetaClose.bind(this, frontendid);
    this.register(this.shell.transportmgr);
  }

  _gotMetaMessage(data: { appid: string } & unknown) { //TODO figure out the rest of metamessage
    const app = this.apps.get(data.appid.substring(2))?.deref(); //these IDs start with "A:"
    if (!app) {
      console.warn("Received error message for app " + data.appid + " but cannot find it", data);
      return;
    }
    app.handleMetaMessage(data);
  }

  _gotMetaClose(linkid: string) {
    $todd.DebugTypedLog('communication', linkid, 'connection closed');

    let openapps = false;
    for (const app of this.apps.values()) {
      if (app.deref()?.handleMetaClose())
        openapps = true;

    }
    this.shell.gotMetaClose(linkid, openapps);
  }
}

/** The link to the tollium:apps service, which pushes shell messages (eg. towl notifications and menu refreshes) to
    this frontend. See mod::tollium/js/internal/tolliumapps/service.ts */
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
};

export interface ApplicationPortalService {
  //TODO: this is just a dummy to get started, we'll write up the rest of the service during the transfer from IndyShell to TolliumShell
  startApp(appname: string, options: unknown): Promise<AppStartResponse>;

  executeAction(options: unknown): Promise<unknown>;
}

export type ApplicationPortalRPCService = GetClientInterface<ApplicationPortalService>;

export default class TolliumShell {
  tolliumservice: ApplicationPortalRPCService;
  frontendlinks = new Map<string, FrontendLink>();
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

  gotMetaClose(linkid: string, openapps: boolean) {
    this.frontendlinks.delete(linkid);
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
    if (msg.type === "broadcast")
      document.documentElement.dispatchEvent(new CustomEvent("tollium-shell:broadcast", { bubbles: true, cancelable: false, detail: msg.message }));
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
    const link = emplace(this.frontendlinks, data.linkid, { insert: () => new FrontendLink(this, data.linkid, commhost, data.frontendid) });
    if (!data.appid)
      throw new Error("No appid in appstart response");

    app.whsid = data.appid; //NOTE also set a bit later when processing appstart ?
    link.apps.set(data.appid, new WeakRef(app));
  }
}
