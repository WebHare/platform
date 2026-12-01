import EventSource, { type EmitOptions } from "@mod-system/js/internal/eventsource";
import { ErrorCollector } from "@webhare/std";
import * as test from "@webhare/test";

class TestSource extends EventSource<{ ping: number; pong: string }> {
  trigger<K extends "ping" | "pong">(eventname: K, data: { ping: number; pong: string }[K], options?: EmitOptions) {
    this.emit(eventname, data, options);
  }
}

async function testEmit() {
  ////////////////////////////////////////////////////////////////
  // STORY: Handlers receive matching events, filters and onAll included
  const source = new TestSource;
  const received: string[] = [];
  source.on("ping", data => received.push(`ping ${data}`));
  source.on("ping", data => received.push(`odd ping ${data}`), { filter: data => data % 2 === 1 });
  source.onAll((data, eventname) => received.push(`all ${eventname} ${data}`));
  source.trigger("ping", 1);
  source.trigger("ping", 2);
  source.trigger("pong", "x");
  test.eq(["ping 1", "odd ping 1", "all ping 1", "ping 2", "all ping 2", "all pong x"], received);

  ////////////////////////////////////////////////////////////////
  // STORY: Without an error collector, a throwing handler stops the event
  const failing = new TestSource;
  const called: string[] = [];
  const handlerFailure = new Error("handler failure");
  failing.on("ping", () => { called.push("first"); throw handlerFailure; });
  failing.on("ping", () => { called.push("second"); });
  test.throws(error => error === handlerFailure, () => failing.trigger("ping", 1));
  test.eq(["first"], called);
}

async function testEmitErrorCollector() {
  ////////////////////////////////////////////////////////////////
  // STORY: With an error collector, all handlers run and their (and their filters') errors are collected
  const source = new TestSource;
  const called: string[] = [];
  const handlerFailure = new Error("handler failure");
  const filterFailure = new Error("filter failure");
  source.on("ping", () => { called.push("first"); throw handlerFailure; });
  source.on("ping", () => { called.push("filtered"); }, { filter: () => { throw filterFailure; } });
  source.on("ping", () => { called.push("last"); });

  const errors = new ErrorCollector;
  source.trigger("ping", 1, { errorCollector: errors });
  test.eq(["first", "last"], called);
  test.eq(2, errors.errors.length);
  test.assert(errors.errors[0] === handlerFailure, "The handler's error should be collected first");
  test.assert(errors.errors[1] === filterFailure, "The filter's error should be collected second");
}

test.runTests([
  testEmit,
  testEmitErrorCollector,
]);
