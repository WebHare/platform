/* TypeScript implementation of the server end of the Tollium link protocol. It is the counterpart of
   ToddMessageLinkEndpoint, TransportLink and ToddLinkDispatcher in mod::tollium/lib/todd/internal/communication.whlib,
   so the comm.whsock websocket and RunToddComm can route browser links to a TypeScript service the same way they
   route them to the application starters: they connect to the IPC port 'tollium:link.<portid>' and send
   'linkmessages' with the messages for every link id starting with '<portid>/'.
*/

import bridge, { type IPCLinkType } from "@mod-system/js/internal/whmanager/bridge";
import { HareScriptType, setHareScriptType } from "@webhare/hscompat";
import type { IPCMarshallableData, IPCMarshallableRecord } from "@webhare/hscompat/src/hson";

/** Acknowledge received messages after at most this many milliseconds */
const ackTimeoutMs = 100;

/** A message as it travels over the wire, with its sequence number */
interface WireMessage {
  seqnr: number;
  data: IPCMarshallableRecord;
}

/** The messages for one link, from the browser */
interface IncomingLinkData {
  linkid: string;
  frontendid: string;
  messages: WireMessage[];
  ack: number;
  needack: boolean;
}

/** The messages for one link, to the browser */
interface OutgoingLinkData {
  linkid: string;
  messages: WireMessage[];
  ack: number;
  status: "response" | "gone";
  frontendid?: string;
}

/** A request of filetransfer.shtml, which connects to the same port (see ProcessLinkMessage in controllerbase.whlib) */
export interface FileTransferLinkRequest {
  type: "download" | "asyncdownload" | "asyncwindowopen" | "asynccallback";
  window: string;
  component: string;
  data: IPCMarshallableData;
  id?: string;
}

export type LinkProtocolIPC = IPCLinkType<{
  type: "linkmessages";
  data: IncomingLinkData[];
  ispersistentlink: boolean;
  frontendids: string[];
} | FileTransferLinkRequest, {
  type: "linkmessages" | "cancel";
  data: OutgoingLinkData[];
  forcesend: boolean;
} | { [key in string]: IPCMarshallableData }>;

type AcceptedLink = LinkProtocolIPC["AcceptEndPoint"];

function typedRecordArray<T>(arr: T[]): T[] {
  setHareScriptType(arr, HareScriptType.RecordArray);
  return arr;
}

/** One end of a reliable message link with a browser. Messages are queued until the browser acknowledges them,
    so they survive reconnects of the transport. */
export class LinkEndpoint {
  readonly linkId: string;
  readonly frontendId: string;

  /** Called for every message from the browser, in order, with its sequence number */
  onMessage: ((data: IPCMarshallableRecord, seqnr: number) => void) | null = null;
  /** Called when the endpoint had no transport for 'timeoutMs' */
  onTimeout: (() => void) | null = null;

  private msgCounter = 0;
  private lastSentSeqNr = 0;
  private lastReceivedSeqNr = 0;
  private queued: WireMessage[] = [];
  /** @internal */ transport: TransportLink | null = null;
  private timeoutTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly dispatcher: LinkDispatcher;
  private readonly timeoutMs: number;

  constructor(dispatcher: LinkDispatcher, linkId: string, frontendId: string, timeoutMs: number) {
    this.dispatcher = dispatcher;
    this.timeoutMs = timeoutMs;
    this.linkId = linkId;
    this.frontendId = frontendId;
    this.dispatcher.registerEndpoint(this);
    this.startTimeout();
  }

  private startTimeout() {
    this.stopTimeout();
    this.timeoutTimer = setTimeout(() => {
      this.timeoutTimer = null;
      try {
        this.onTimeout?.();
      } catch (e) {
        bridge.logError(e as Error); //don't let it take down the process hosting the service
      }
    }, this.timeoutMs);
  }

  private stopTimeout() {
    if (this.timeoutTimer)
      clearTimeout(this.timeoutTimer);
    this.timeoutTimer = null;
  }

  /** @internal Get the messages the transport hasn't sent yet */
  prepareWireMessage(): OutgoingLinkData {
    const messages = this.queued.filter(msg => msg.seqnr > this.lastSentSeqNr);
    this.lastSentSeqNr = this.msgCounter;
    return { linkid: this.linkId, messages: typedRecordArray(messages), ack: this.lastReceivedSeqNr, status: "response" };
  }

  /** @internal Process messages and the acknowledgement from the browser
      @returns Whether there are still unacknowledged messages to send */
  processWireMessage(data: IncomingLinkData): boolean {
    this.queued = this.queued.filter(msg => msg.seqnr > data.ack);
    for (const msg of data.messages ?? []) {
      if (msg.seqnr !== this.lastReceivedSeqNr + 1)
        continue; //already seen (resent after a reconnect)
      ++this.lastReceivedSeqNr;
      try {
        this.onMessage?.(msg.data, msg.seqnr);
      } catch (e) {
        bridge.logError(e as Error);
      }
    }
    return this.queued.length > 0;
  }

  /** @internal */
  setTransport(transport: TransportLink) {
    this.transport = transport;
    this.stopTimeout();
    this.lastSentSeqNr = 0; //resend everything over the new transport
  }

  /** @internal */
  resetTransport() {
    this.transport = null;
    if (!this.closed)
      this.startTimeout();
  }

  /** Queue a message for the browser */
  queueMessage(data: IPCMarshallableRecord) {
    if (this.closed)
      return;
    this.queued.push({ seqnr: ++this.msgCounter, data });
    this.transport?.sendResponse();
  }

  /** Whether there are messages the browser hasn't acknowledged yet */
  hasMessagesInQueue(): boolean {
    return this.queued.length > 0;
  }

  /** Take the messages queued so far out of the queue, to deliver them outside the link (eg. with the response that
      starts an application). The browser then registers them with registerManuallyReceivedMessage */
  getInitialMessage(): OutgoingLinkData {
    const result = this.prepareWireMessage();
    this.queued = [];
    return result;
  }

  /** Close the endpoint. A connected browser gets a 'gone' for this link */
  close() {
    if (this.closed)
      return;
    this.closed = true;
    this.stopTimeout();
    this.transport?.handleEndpointGone(this.linkId, this.frontendId);
    this.transport = null;
    this.dispatcher.unregisterEndpoint(this);
  }
}

/** A connection from comm.whsock (persistent) or RunToddComm (one request) */
class TransportLink {
  private subscribed = new Set<LinkEndpoint>();
  private goneMessages: OutgoingLinkData[] = [];
  private signalled = false;
  private waitSend = false;
  private noCancelAtClose = false;
  private ackTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly dispatcher: LinkDispatcher;
  private readonly link: AcceptedLink;
  readonly frontendIds: string[];
  private readonly persistent: boolean;

  constructor(dispatcher: LinkDispatcher, link: AcceptedLink, frontendIds: string[], persistent: boolean) {
    this.dispatcher = dispatcher;
    this.link = link;
    this.frontendIds = frontendIds;
    this.persistent = persistent;
  }

  private resetSubscriptions() {
    for (const endpoint of this.subscribed)
      endpoint.resetTransport();
    this.subscribed.clear();
    this.goneMessages = [];
  }

  private subscribeToEndpoint(endpoint: LinkEndpoint) {
    if (endpoint.transport === this)
      return;
    endpoint.transport?.subscribed.delete(endpoint);
    this.subscribed.add(endpoint);
    endpoint.setTransport(this);
  }

  handleEndpointGone(linkId: string, frontendId: string) {
    this.goneMessages.push({ status: "gone", linkid: linkId, frontendid: frontendId, messages: typedRecordArray([]), ack: 0 });
    for (const endpoint of this.subscribed)
      if (endpoint.linkId === linkId)
        this.subscribed.delete(endpoint);
    this.sendResponse();
  }

  processMessage(msg: LinkProtocolIPC["AcceptEndPointPacket"]["message"]) {
    if (msg.type !== "linkmessages")
      return;
    if (!this.persistent)
      this.resetSubscriptions();

    this.waitSend = true;
    for (const linkMsg of msg.data) {
      const endpoint = this.dispatcher.getEndpoint(linkMsg.linkid);
      if (!endpoint) {
        this.handleEndpointGone(linkMsg.linkid, linkMsg.frontendid);
        continue;
      }
      this.subscribeToEndpoint(endpoint);
      if (endpoint.processWireMessage(linkMsg))
        this.signalled = true;
      else if (linkMsg.needack && !this.ackTimer)
        this.ackTimer = setTimeout(() => this.gotAckTimeout(), ackTimeoutMs);
    }
    this.waitSend = false;

    if (this.signalled)
      this.sendResponse();
  }

  private gotAckTimeout() {
    this.ackTimer = null;
    this.signalled = true;
    if (!this.waitSend)
      this.sendResponse(true);
  }

  sendResponse(force = false) {
    if (this.closed)
      return;
    if (this.waitSend) {
      this.signalled = true;
      return;
    }

    if (this.ackTimer) { //we still need to acknowledge a message, so send now
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
      force = true;
    }

    let forceSend = this.goneMessages.length > 0 || force;
    const data: OutgoingLinkData[] = [];
    for (const endpoint of this.subscribed) {
      const msg = endpoint.prepareWireMessage();
      if (msg.messages.length)
        forceSend = true;
      data.push(msg);
    }
    data.push(...this.goneMessages);
    this.goneMessages = [];

    this.link.send({ type: "linkmessages", data: typedRecordArray(data), forcesend: forceSend });
    this.signalled = false;

    //A non-persistent transport (RunToddComm) handles one response
    if (!this.persistent && forceSend) {
      this.noCancelAtClose = true;
      this.close();
    }
  }

  close() {
    if (this.closed)
      return;
    if (!this.noCancelAtClose)
      this.link.send({ type: "cancel", forcesend: true, data: typedRecordArray([]) });
    this.closed = true;
    if (this.ackTimer)
      clearTimeout(this.ackTimer);
    this.ackTimer = null;
    this.resetSubscriptions();
    this.dispatcher.removeTransport(this);
    this.link.close();
  }

  /** The other side closed the link */
  gotClose() {
    this.noCancelAtClose = true;
    this.close();
  }
}

/** Hosts link endpoints on the IPC port 'tollium:link.<portId>' */
export class LinkDispatcher {
  private endpoints = new Map<string, LinkEndpoint>();
  private transports = new Set<TransportLink>();
  /** Accepted links that haven't sent their first message yet */
  private pendingLinks = new Set<AcceptedLink>();
  private port: LinkProtocolIPC["Port"] | null = null;

  readonly portId: string;
  /** Handles requests of filetransfer.shtml. Returns the response, or null to close the link without one (the
      transfer then fails) */
  onFileTransfer: ((request: FileTransferLinkRequest) => Promise<IPCMarshallableRecord | null>) | null = null;

  constructor(portId: string) {
    this.portId = portId;
  }

  /** Create the IPC port and start accepting links */
  async start() {
    this.port = bridge.createPort<LinkProtocolIPC>(`tollium:link.${this.portId}`, { global: true });
    this.port.on("accept", link => this.acceptLink(link));
    await this.port.activate();
  }

  private acceptLink(link: AcceptedLink) {
    let transport: TransportLink | null = null;
    this.pendingLinks.add(link);
    link.on("message", packet => {
      try {
        const msg = packet.message;
        if (msg.type !== "linkmessages") {
          //filetransfer.shtml sends a single request and waits for its reply
          if (!transport)
            void this.handleFileTransfer(link, packet.msgid, msg);
          return;
        }
        if (!transport) {
          //The first message sets up the transport. Only one transport per frontend, so close older ones
          for (const other of this.transports)
            if (other.frontendIds.some(id => msg.frontendids.includes(id)))
              other.close();
          transport = new TransportLink(this, link, msg.frontendids, msg.ispersistentlink);
          this.pendingLinks.delete(link);
          this.transports.add(transport);
        }
        transport.processMessage(msg);
      } catch (e) {
        bridge.logError(e as Error);
      }
    });
    link.on("close", () => {
      this.pendingLinks.delete(link);
      transport?.gotClose();
    });
    void link.activate().catch(e => {
      bridge.logError(e as Error);
      link.close();
    });
  }

  private async handleFileTransfer(link: AcceptedLink, msgid: bigint, request: FileTransferLinkRequest) {
    try {
      const response = await this.onFileTransfer?.(request) ?? null;
      if (response)
        link.send(response, msgid);
      else
        link.close();
    } catch (e) {
      bridge.logError(e as Error);
      link.close();
    }
  }

  /** Create a link endpoint. Its link id starts with this dispatcher's port id
      @param linkId - Link id, must start with portId + "/"
      @param frontendId - Frontend the link belongs to
      @param timeoutMs - Call the endpoint's onTimeout after this long without a transport
  */
  createEndpoint(linkId: string, frontendId: string, timeoutMs: number): LinkEndpoint {
    if (!linkId.startsWith(this.portId + "/"))
      throw new Error(`Link id '${linkId}' doesn't belong to port '${this.portId}'`);
    return new LinkEndpoint(this, linkId, frontendId, timeoutMs);
  }

  /** @internal */
  registerEndpoint(endpoint: LinkEndpoint) {
    if (this.endpoints.has(endpoint.linkId))
      throw new Error(`Endpoint '${endpoint.linkId}' already registered`);
    this.endpoints.set(endpoint.linkId, endpoint);
  }

  /** @internal */
  unregisterEndpoint(endpoint: LinkEndpoint) {
    this.endpoints.delete(endpoint.linkId);
  }

  /** @internal */
  getEndpoint(linkId: string) {
    return this.endpoints.get(linkId);
  }

  /** @internal */
  removeTransport(transport: TransportLink) {
    this.transports.delete(transport);
  }

  close() {
    for (const link of [...this.pendingLinks])
      link.close();
    this.pendingLinks.clear();
    for (const transport of [...this.transports])
      transport.close();
    for (const endpoint of [...this.endpoints.values()])
      endpoint.close();
    this.port?.close();
    this.port = null;
  }
}
