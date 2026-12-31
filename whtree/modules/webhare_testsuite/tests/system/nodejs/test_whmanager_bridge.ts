import * as test from "@webhare/test";

import { WebHareBlob } from "@webhare/services";
import bridge, { type IPCMarshallableRecord } from "@mod-system/js/internal/whmanager/bridge";
import type { IPCEndPoint } from "@mod-system/js/internal/whmanager/ipc";
import { WHMRequestOpcode, type WHMRequest } from "@mod-system/js/internal/whmanager/whmanager_rpcdefs";

class FIFO<T> {
  queue: T[] = [];
  closed = false;
  defer = Promise.withResolvers<void>();

  push(t: T) {
    if (this.closed) {
      throw new Error(`FIFO already closed`);
      return;
    }
    this.queue.push(t);
    this.defer.resolve();
  }

  close() {
    this.closed = true;
    this.defer.resolve();
  }

  async asyncShift() {
    for (; ;) {
      await this.defer.promise;
      if (this.queue.length) {
        const retval = this.queue.shift();
        if (!this.queue.length && !this.closed)
          this.defer = Promise.withResolvers<void>();
        return retval;
      } else if (this.closed)
        return null;
    }
  }
}

async function testBridge() {

  // Logging
  {
    bridge.log("system:debug", { text: "js bridge test" });
    await bridge.flushLog("system:debug");
    // FIXME: test if log item was correctly delivered
  }

  // Story: connect to local port
  {
    const port = bridge.createPort("a");
    const clink = bridge.connect("a");
    clink.send({ a: 1 });

    const newLocal = async (alink: IPCEndPoint<IPCMarshallableRecord, IPCMarshallableRecord>): Promise<void> => {
      alink.on("message", (evt) => {
        alink.send({ b: 1 }, evt.msgid);
        alink.close();
      });
      await alink.activate();
    };
    port.on("accept", (alink) => void newLocal(alink));
    await port.activate();
    const defer = Promise.withResolvers<void>();
    clink.on("message", (evt) => {
      clink.close();
      defer.resolve();
    });
    await clink.activate();
    await defer.promise;
    port.close();
  }

  // STORY: connect to port in harescript process
  {
    const globallink = bridge.connect("webhare_testsuite:globalport", { global: true });

    const gl_fifo = new FIFO<unknown>();
    globallink.on("message", (evt) => gl_fifo.push(evt));
    globallink.on("close", () => gl_fifo.close());
    const sendres = globallink.send({ type: "sendreply" });
    await globallink.activate();
    test.eqPartial({
      message: { type: "reply" },
      replyto: sendres
    }, await gl_fifo.asyncShift());
    test.eq(null, await gl_fifo.asyncShift());
    globallink.close();
  }

  // STORY: sending and receiving fragmented messages to/from harescript
  {
    const globallink = bridge.connect("webhare_testsuite:globalport", { global: true });
    const buffer = Buffer.alloc(1000000);
    for (let i = 0; i < buffer.byteLength / 4; ++i) {
      buffer.writeInt32BE(i * 4, i * 4);
    }
    await globallink.activate();
    const reply = await globallink.doRequest({ type: "reflect", buffer: WebHareBlob.from(buffer) }) as { type: string; buffer: WebHareBlob };
    test.eq(0, Buffer.compare(buffer, Buffer.from(await reply.buffer.arrayBuffer())), "Buffer compare should return 0 (==equal)");
    globallink.close();
  }

  // STORY: connect to nonexisting port
  {
    await test.throws(/Could not connect to local port "a"/, bridge.connect("a").activate());
    await test.throws(/Could not connect to global port "a:a"/, bridge.connect("a:a", { global: true }).activate());
  }

  // STORY: global IPC port registration test, close while waiting for deregistration
  {
    const portName = "webhare_testsuite:ipcportregistrationtest";

    // close with activation
    const port = bridge.createPort(portName, { global: true });
    await port.activate();
    test.assert((await bridge.getPortList()).find(p => p.name === portName));

    await port.close({ wait: true });
    test.assert(!(await bridge.getPortList()).find(p => p.name === portName));

    // close without activation
    const port2 = bridge.createPort(portName, { global: true });
    await port2.close({ wait: true });
    test.assert(!(await bridge.getPortList()).find(p => p.name === portName));

    // close without wait, should eventually close port on whmanager
    const port3 = bridge.createPort(portName, { global: true });
    await port3.activate();
    port3.close({ wait: false });
    await test.wait(async () => !(await bridge.getPortList()).find(p => p.name === portName));
  }

  bridge.log("system:debug", { text: "js bridge final message" });
}

async function testFenceEventsConnectionLoss() {
  await bridge.fenceEvents();

  // Drop the whmanager connection right after sending the fence request, so its result never arrives
  const { conn } = (globalThis as any).whDebug.mainBridge;
  const originalSend = conn.send;
  let dropped = false;
  conn.send = function (data: WHMRequest) {
    originalSend.call(this, data);
    if (!dropped && data.opcode === WHMRequestOpcode.FenceEvents) {
      dropped = true;
      this.socket.destroy();
    }
  };

  try {
    await test.wait(bridge.fenceEvents(), { timeout: 15000, annotation: "fenceEvents must not wait for a result that will never arrive" });
    test.assert(dropped);
  } finally {
    conn.send = originalSend;
  }

  // Fencing works again after the reconnect (it waits for the connection)
  await bridge.fenceEvents();
  test.assert((await bridge.getPortList()).length > 0);
}

test.runTests([
  testBridge,
  testFenceEventsConnectionLoss,
]);
