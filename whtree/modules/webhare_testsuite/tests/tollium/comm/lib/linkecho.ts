/* A backend service with Tollium links that echo the messages the browser sends, for testlinkprotocol.ts */

import { BackendServiceConnection, openBackendService, type BackendServiceController } from "@webhare/services";
import { LinkDispatcher, type LinkEndpoint } from "@mod-tollium/js/internal/tolliumapps/linkprotocol";
import type { IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { generateRandomId } from "@webhare/std";

declare module "@webhare/services" {
  interface BackendServices {
    "webhare_testsuite:linkecho": LinkEchoClient;
  }
}

class LinkEchoController implements BackendServiceController {
  readonly dispatcher: LinkDispatcher;
  endpoints = new Map<string, LinkEndpoint>();

  constructor(dispatcher: LinkDispatcher) {
    this.dispatcher = dispatcher;
  }

  async createClient() {
    return new LinkEchoClient(this);
  }

  /** Release the link port when the service stops or restarts, so the new instance can register it */
  close() {
    this.dispatcher.close();
  }
}

class LinkEchoClient extends BackendServiceConnection {
  private readonly controller: LinkEchoController;

  constructor(controller: LinkEchoController) {
    super();
    this.controller = controller;
  }

  /** Create a link that answers every message with { echo: message }. A message { close: true } closes the link */
  createLink(frontendId: string): { linkId: string } {
    const { dispatcher, endpoints } = this.controller;
    const endpoint = dispatcher.createEndpoint(`${dispatcher.portId}/${generateRandomId()}`, frontendId, 60_000);
    const close = () => {
      endpoint.close();
      endpoints.delete(endpoint.linkId);
    };
    endpoint.onMessage = (data: IPCMarshallableRecord) => {
      if ((data as { close?: boolean }).close)
        close();
      else
        endpoint.queueMessage({ echo: data });
    };
    endpoint.onTimeout = close;
    endpoints.set(endpoint.linkId, endpoint);
    return { linkId: endpoint.linkId };
  }

  /** Queue a message for the browser on a link */
  pushMessage(linkId: string, data: IPCMarshallableRecord) {
    const endpoint = this.controller.endpoints.get(linkId);
    if (!endpoint)
      throw new Error(`No such link '${linkId}'`);
    endpoint.queueMessage(data);
  }
}

export async function createLinkEchoService() {
  const dispatcher = new LinkDispatcher("wts-linkecho");
  await dispatcher.start();
  return new LinkEchoController(dispatcher);
}

/** Invoked by testlinkprotocol.ts through test.invoke */
export const testInvokeApi = {
  createEchoLink: async (frontendId: string): Promise<{ linkId: string }> => {
    using service = await openBackendService("webhare_testsuite:linkecho");
    return await service.createLink(frontendId);
  },

  pushEchoMessage: async (linkId: string, data: IPCMarshallableRecord): Promise<void> => {
    using service = await openBackendService("webhare_testsuite:linkecho");
    await service.pushMessage(linkId, data);
  }
};
