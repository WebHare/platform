/* The tolliumapps service keeps track of the Tollium frontends (backend shell pages) that are open and the
   applications running for them, and holds a link to each frontend. Over that link it sends:
   - messages pushed to the shell (eg. towl notifications and menu refreshes), instead of through the /wh_events/
     eventserver which anyone who knows a group name can listen to
   - the status of the frontend's applications (crashed, expired, debugger attached), which the application starters
     send through this service
*/

import { BackendServiceConnection, type BackendServiceController, subscribe } from "@webhare/services";
import { generateRandomId } from "@webhare/std";
import { HareScriptType, setHareScriptType } from "@webhare/hscompat";
import type { IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { LinkDispatcher, type LinkEndpoint } from "./linkprotocol";

/** Port id for the frontend links. Link ids are 'F/<frontendid>/<random>' */
const portid = "F";
/** Forget a frontend after this long without a connection from its browser */
const frontendTimeoutMs = 5 * 60 * 1000;
/** Keep messages for a frontend that isn't registered (yet) for this long, eg. after this service restarted */
const pendingTimeoutMs = 60 * 1000;
/** Keep at most this many messages for a frontend that isn't registered */
const maxPendingMessages = 100;
/** Wait this long for an application starter to report an application's statistics */
const statisticsTimeoutMs = 5000;

/** Event to push a message to the shells listening to a group. Sent by BroadcastToAllSessions and
    BroadcastToClient. Only sent and received on the server: the group ids never reach the browser */
export const shellPushEvent = "tollium:shell.push";

export interface ShellPushEventData {
  groupid: string;
  message: IPCMarshallableRecord;
}

export interface FrontendInfo {
  frontendid: string;
  /** Key identifying the user this frontend belongs to, empty for a frontend of a portal without login */
  userkey: string;
  /** Groups this frontend receives pushed messages for */
  groups: string[];
  /** When the frontend registered */
  registered: Date;
  /** Whether the browser is connected right now */
  connected: boolean;
}

/** The user running an application, from the application's authentication record */
export interface AppUser {
  login: string;
  realname: string;
  wrdentityid: number;
  authobjectid: number;
}

/** What an application starter reports about an application when it starts */
export interface AppDetails {
  user: AppUser | null;
  /** Browser triplet, eg. 'chrome-linux-120' */
  browser: string;
  remoteip: string;
  started: Date;
  /** When the user's session expires */
  expires: Date | null;
}

/** Activity of an application, pushed by the application starters at most every few seconds */
export interface AppActivity {
  appid: string;
  lastactivity: Date;
  expires: Date | null;
}

export interface AppInfo extends AppDetails {
  appid: string;
  frontendid: string;
  /** Name of the application */
  app: string;
  /** Application starter hosting the application */
  starterid: string;
  lastactivity: Date | null;
}

interface Frontend {
  frontendid: string;
  userkey: string;
  groups: string[];
  registered: Date;
  endpoint: LinkEndpoint;
}

interface App extends AppInfo {
  starter: TolliumAppsConnection;
}

let nextStatisticsRequest = 0;

class TolliumAppsController implements BackendServiceController {
  /** Outstanding requests for application statistics, by request id */
  private statisticsRequests = new Map<number, (statistics: IPCMarshallableRecord) => void>();
  private dispatcher = new LinkDispatcher(portid);
  private frontends = new Map<string, Frontend>();
  private apps = new Map<string, App>();
  /** Messages for frontends that haven't registered (again) yet */
  private pending = new Map<string, { messages: IPCMarshallableRecord[]; expires: number }>();
  private pendingTimer: NodeJS.Timeout | null = null;
  private connections = new Set<TolliumAppsConnection>();
  private closing = false;
  private pushSubscription: Disposable | null = null;

  async init() {
    await this.dispatcher.start();
    this.pushSubscription = await subscribe(shellPushEvent, events => {
      for (const event of events)
        this.push(event.data as unknown as ShellPushEventData);
    });
  }

  private push({ groupid, message }: ShellPushEventData) {
    if (!groupid)
      return;
    for (const frontend of this.frontends.values())
      if (frontend.groups.includes(groupid))
        frontend.endpoint.queueMessage({ type: "broadcast", message });
  }

  registerFrontend(frontendid: string, userkey: string, groups: string[]): { linkid: string } {
    if (!frontendid)
      throw new Error("A frontend needs a frontendid");

    const existing = this.frontends.get(frontendid);
    if (existing) {
      if (existing.userkey === userkey) {
        existing.groups = groups; //eg. after the server's secrets were rotated
        return { linkid: existing.endpoint.linkId };
      }
      //frontendids are random and secret, but don't let a frontend change users. It may log in, though
      if (existing.userkey)
        throw new Error(`Frontend '${frontendid}' belongs to another user`);
      this.removeFrontend(existing);
    }

    const linkid = `${portid}/${frontendid}/${generateRandomId()}`;
    const endpoint = this.dispatcher.createEndpoint(linkid, frontendid, frontendTimeoutMs);
    const frontend: Frontend = { frontendid, userkey, groups, registered: new Date, endpoint };
    endpoint.onTimeout = () => this.removeFrontend(frontend);
    endpoint.onMessage = () => { }; //the shell doesn't send messages over this link yet
    this.frontends.set(frontendid, frontend);

    //Deliver what we kept for this frontend while it wasn't registered
    for (const message of this.pending.get(frontendid)?.messages ?? [])
      endpoint.queueMessage(message);
    this.pending.delete(frontendid);

    return { linkid };
  }

  private removeFrontend(frontend: Frontend) {
    if (this.frontends.get(frontend.frontendid) === frontend)
      this.frontends.delete(frontend.frontendid);
    frontend.endpoint.close();
  }

  unregisterFrontend(frontendid: string, userkey: string) {
    const frontend = this.frontends.get(frontendid);
    if (frontend && frontend.userkey === userkey)
      this.removeFrontend(frontend);
  }

  sendToFrontend(frontendid: string, message: IPCMarshallableRecord) {
    const frontend = this.frontends.get(frontendid);
    if (frontend) {
      frontend.endpoint.queueMessage(message);
      return;
    }

    //Not registered (yet). Keep the message for a while, the shell registers again after eg. a restart of this service
    let pending = this.pending.get(frontendid);
    if (!pending) {
      pending = { messages: [], expires: 0 };
      this.pending.set(frontendid, pending);
    }
    pending.expires = Date.now() + pendingTimeoutMs;
    if (pending.messages.length < maxPendingMessages)
      pending.messages.push(message);
    this.pendingTimer ??= setTimeout(() => this.expirePending(), pendingTimeoutMs);
  }

  private expirePending() {
    this.pendingTimer = null;
    const now = Date.now();
    for (const [frontendid, pending] of this.pending)
      if (pending.expires <= now)
        this.pending.delete(frontendid);
    if (this.pending.size)
      this.pendingTimer = setTimeout(() => this.expirePending(), pendingTimeoutMs);
  }

  appStarted(starter: TolliumAppsConnection, appid: string, frontendid: string, app: string, details: AppDetails) {
    this.apps.set(appid, {
      appid,
      frontendid,
      app,
      starterid: starter.starterid,
      user: details.user,
      browser: details.browser,
      remoteip: details.remoteip,
      started: details.started,
      expires: details.expires,
      lastactivity: null,
      starter
    });
  }

  appActivity(starter: TolliumAppsConnection, activity: AppActivity[]) {
    for (const update of activity) {
      const app = this.apps.get(update.appid);
      if (app?.starter === starter) {
        app.lastactivity = update.lastactivity;
        app.expires = update.expires;
      }
    }
  }

  abortApp(appid: string): boolean {
    const app = this.apps.get(appid);
    if (!app)
      return false;
    app.starter.emit("abortapp", { appid });
    return true;
  }

  /** Ask the application starter for the statistics of an application (memory use, instructions, etc.)
      @returns The statistics, or null if the application or its statistics aren't available (eg. on WASM) */
  async getAppStatistics(appid: string): Promise<IPCMarshallableRecord> {
    const app = this.apps.get(appid);
    if (!app)
      return null;

    const requestid = ++nextStatisticsRequest;
    const { promise, resolve } = Promise.withResolvers<IPCMarshallableRecord>();
    this.statisticsRequests.set(requestid, resolve);
    const timeout = setTimeout(() => resolve(null), statisticsTimeoutMs);
    try {
      app.starter.emit("getstatistics", { requestid, appid });
      return await promise;
    } finally {
      clearTimeout(timeout);
      this.statisticsRequests.delete(requestid);
    }
  }

  reportStatistics(requestid: number, statistics: IPCMarshallableRecord) {
    this.statisticsRequests.get(requestid)?.(statistics);
  }

  appStopped(starter: TolliumAppsConnection, appid: string) {
    if (this.apps.get(appid)?.starter === starter)
      this.apps.delete(appid);
  }

  /** An application starter disconnected. Unless it said otherwise, its applications are gone */
  starterGone(starter: TolliumAppsConnection) {
    for (const app of [...this.apps.values()])
      if (app.starter === starter) {
        this.apps.delete(app.appid);
        this.sendToFrontend(app.frontendid, { type: "startergone", appid: "A:" + app.appid });
      }
  }

  listFrontends(): FrontendInfo[] {
    return [...this.frontends.values()].map(frontend => ({
      frontendid: frontend.frontendid,
      userkey: frontend.userkey,
      groups: frontend.groups,
      registered: frontend.registered,
      connected: Boolean(frontend.endpoint.transport)
    }));
  }

  listApps(): AppInfo[] {
    const apps = [...this.apps.values()].map(({ starter, ...info }) => info);
    setHareScriptType(apps, HareScriptType.RecordArray); //so HareScript gets a RECORD ARRAY when it's empty
    return apps;
  }

  async createClient() {
    const conn = new TolliumAppsConnection(this);
    this.connections.add(conn);
    return conn;
  }

  connectionClosed(conn: TolliumAppsConnection) {
    this.connections.delete(conn);
    if (conn.starterid && !this.closing) //when we're closing, the applications are still running
      this.starterGone(conn);
  }

  close() {
    this.closing = true;
    this.pushSubscription?.[Symbol.dispose]();
    this.pushSubscription = null;
    if (this.pendingTimer)
      clearTimeout(this.pendingTimer);
    this.dispatcher.close();
    this.frontends.clear();
    this.pending.clear();
    for (const resolve of this.statisticsRequests.values())
      resolve(null);
    //Close the connections too, the service runner leaves them open when the service restarts. The application
    //starters then connect to the new instance and report their applications again
    for (const conn of [...this.connections])
      conn[Symbol.dispose]();
    this.connections.clear();
    this.apps.clear();
  }
}

class TolliumAppsConnection extends BackendServiceConnection {
  private readonly controller: TolliumAppsController;
  /** Set when an application starter registered on this connection */
  starterid = "";

  constructor(controller: TolliumAppsController) {
    super();
    this.controller = controller;
  }

  /** Register a frontend (a shell page), or update its groups
      @param frontendid - Frontend id, generated by the application portal for the page
      @param userkey - Key identifying the user, empty for a portal without login. A registered frontend can't switch
             to another user, but a frontend without a user can log in
      @param groups - Groups whose pushed messages should go to this frontend
      @returns The link id the shell should connect to
  */
  registerFrontend(frontendid: string, userkey: string, groups: string[]): { linkid: string } {
    return this.controller.registerFrontend(frontendid, userkey, groups);
  }

  /** Forget a frontend. Not needed for a frontend that's gone: it's forgotten when its browser stays away for 5 minutes */
  unregisterFrontend(frontendid: string, userkey: string): void {
    this.controller.unregisterFrontend(frontendid, userkey);
  }

  /** List the registered frontends */
  listFrontends(): FrontendInfo[] {
    return this.controller.listFrontends();
  }

  /** List the applications the application starters reported */
  listApps(): AppInfo[] {
    return this.controller.listApps();
  }

  /** Abort (kill) an application
      @returns Whether the application was found */
  abortApp(appid: string): boolean {
    return this.controller.abortApp(appid);
  }

  /** Get the statistics of an application (memory use, instructions, etc.) from its application starter
      @returns The statistics, or null if not available (eg. the application is gone, or runs on WASM) */
  async getAppStatistics(appid: string): Promise<IPCMarshallableRecord> {
    return await this.controller.getAppStatistics(appid);
  }

  /** Register this connection as an application starter's. When it closes, the starter's applications are reported
      gone to their frontends */
  registerAppStarter(starterid: string): void {
    if (!starterid)
      throw new Error("An application starter needs an id");
    this.starterid = starterid;
  }

  private requireStarter() {
    if (!this.starterid)
      throw new Error("Only an application starter can report applications");
  }

  /** Report an application that started for a frontend */
  appStarted(appid: string, frontendid: string, app: string, details: AppDetails): void {
    this.requireStarter();
    if (!details)
      throw new Error("Application details are required");
    this.controller.appStarted(this, appid, frontendid, app, details);
  }

  /** Report the activity of applications. Application starters send this at most every few seconds */
  appActivity(activity: AppActivity[]): void {
    this.requireStarter();
    this.controller.appActivity(this, activity);
  }

  /** Answer a 'getstatistics' event */
  reportStatistics(requestid: number, statistics: IPCMarshallableRecord): void {
    this.requireStarter();
    this.controller.reportStatistics(requestid, statistics);
  }

  /** Report an application that stopped */
  appStopped(appid: string): void {
    this.requireStarter();
    this.controller.appStopped(this, appid);
  }

  /** Send a message about an application (eg. that it crashed) to its frontend */
  sendToFrontend(frontendid: string, message: IPCMarshallableRecord): void {
    this.requireStarter();
    this.controller.sendToFrontend(frontendid, message);
  }

  onClose() {
    this.controller.connectionClosed(this);
  }
}

export type { TolliumAppsConnection };

declare module "@webhare/services" {
  interface BackendServices {
    "tollium:apps": TolliumAppsConnection;
  }
}

export async function createTolliumAppsService() {
  const controller = new TolliumAppsController;
  await controller.init();
  return controller;
}
