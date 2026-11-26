import { getCodeContext, CodeContext, isRootCodeContext, ensureScopedResource } from "@webhare/services/src/codecontexts";
import * as test from "@webhare/test";
import * as contexttests from "./data/context-tests";
import { loadlib } from "@webhare/harescript";
import { debugFlags, setAssetBase, type DebugRegistry } from "@webhare/env";
import { getModulePublicAssetBase, registerDebugConfigChangedCallback, updateDebugConfig, type DebugFlags } from "@webhare/env/src/envbackend";
import { getAssetBase } from "@webhare/env";
import noAuthJSService from '@mod-webhare_testsuite/js/jsonrpc/client';
import { spawnSync } from "child_process";
import { getConnection } from "@webhare/whdb/src/impl";

const nonExistingDebugFlag = `nonexisting-flag-${crypto.randomUUID()}`;
const nonExistingGlobalFlag = `nonexisting-global-${crypto.randomUUID()}`;

async function testContextSetup() {
  const callbacks = new Array<DebugFlags>;
  registerDebugConfigChangedCallback(() => callbacks.push({ ...debugFlags }));

  test.eq('root', getCodeContext().title);
  test.eq(true, isRootCodeContext());

  test.eq(undefined, debugFlags[nonExistingDebugFlag]);
  debugFlags[nonExistingDebugFlag] = true;

  test.eq(true, Object.keys(debugFlags).includes(nonExistingDebugFlag));

  updateDebugConfig({ tags: [`${nonExistingDebugFlag}-flag1`], outputsession: "testsession", context: "testcontext" });
  test.eq(true, debugFlags[`${nonExistingDebugFlag}-flag1`]);
  test.eq(true, Object.keys(debugFlags).includes(`${nonExistingDebugFlag}-flag1`));

  updateDebugConfig({ tags: [`${nonExistingDebugFlag}-flag2`], outputsession: "testsession", context: "testcontext" });
  test.eq(undefined, debugFlags[`${nonExistingDebugFlag}-flag1`]);
  test.eq(true, debugFlags[`${nonExistingDebugFlag}-flag2`]);
  test.eq(false, Object.keys(debugFlags).includes(`${nonExistingDebugFlag}-flag1`));
  test.eq(true, Object.keys(debugFlags).includes(`${nonExistingDebugFlag}-flag2`));

  test.eq(true, debugFlags[nonExistingDebugFlag]);
  delete debugFlags[nonExistingDebugFlag];
  //@ts-expect-error TS 5.5 incorrectly infers debugFlags[nonExistingDebugFlag] to be true. 5.4 shows it as undefined | boolean
  test.eq(undefined, debugFlags[nonExistingDebugFlag]);
  test.eq(false, Object.keys(debugFlags).includes(nonExistingDebugFlag));

  callbacks.splice(0, callbacks.length); //clear callbacks
  debugFlags[nonExistingDebugFlag] = true;
  test.eq(true, Object.keys(debugFlags).includes(nonExistingDebugFlag));
  test.eqPartial([{ [nonExistingDebugFlag]: true }], callbacks);

  const context1 = new CodeContext("test_codecontext:context setup", { context: 1 });
  const context2 = new CodeContext("test_codecontext:context setup", { context: 2 });
  test.eq(/^whcontext-.*/, context1.id);
  test.eq(/^whcontext-.*/, context2.id);
  test.assert(context1.id !== context2.id, "Assert we have two different contexts");

  test.eq(false, context1.run(() => isRootCodeContext()));
  test.eq(context1.id, context1.run(contexttests.returnContextId));
  test.eq(context2.id, context2.run(contexttests.returnContextId));
  test.eq(context1.id, await context1.run(contexttests.returnContextIdAsync));
  test.eq(context2.id, await context2.run(contexttests.returnContextIdAsync));

  // new contexts should inherit flags live from the root context
  test.eq(true, context1.run(() => debugFlags[nonExistingDebugFlag]));
  delete debugFlags[nonExistingDebugFlag];
  test.eq(undefined, context1.run(() => debugFlags[nonExistingDebugFlag]));

  // settings flags in context1 should not affect the root context or context2
  context1.run(() => debugFlags[nonExistingDebugFlag] = true);
  test.eq(true, context1.run(() => debugFlags[nonExistingDebugFlag]));
  //@ts-expect-error TS 5.5 incorrectly infers debugFlags[nonExistingDebugFlag] to be true. 5.4 shows it as undefined | boolean
  test.eq(undefined, debugFlags[nonExistingDebugFlag]);
  test.eq(undefined, context2.run(() => debugFlags[nonExistingDebugFlag]));

  const contextgetter = context1.run(contexttests.getWrappedReturnContextId);
  test.eq(context1.id, contextgetter());

  const asynccontextgetter = context2.run(contexttests.getWrappedReturnContextIdAsync);
  test.eq(context2.id, await asynccontextgetter());

  const contextidgenerator = context1.runGenerator(contexttests.generateContextId);
  test.eq(["1:" + context1.id, "2:" + context1.id], [...contextidgenerator]);

  const contextidgenerator2 = context2.runGenerator(contexttests.generateContextId);
  test.eq({ value: "1:" + context2.id, done: false }, contextidgenerator2.next());
  test.eq({ value: "2:" + context2.id, done: false }, contextidgenerator2.next());
  test.eq({ value: undefined, done: true }, contextidgenerator2.next());

  const contextidgeneratorasync = context2.runGenerator(contexttests.generateContextIdAsync);
  test.eq({ value: "1:" + context2.id, done: false }, await contextidgeneratorasync.next());
  test.eq({ value: "2:" + context2.id, done: false }, await contextidgeneratorasync.next());
  test.eq({ value: undefined, done: true }, await contextidgeneratorasync.next());
}

async function testContextStorage() {
  const context1 = new CodeContext("test_codecontext:context storage", { context: 1 });
  const context2 = new CodeContext("test_codecontext:context storage", { context: 2 });

  ensureScopedResource("webhare_testsuite:mykey", () => 77);
  context1.ensureScopedResource("webhare_testsuite:mykey", () => 88);
  context2.run(() => ensureScopedResource("webhare_testsuite:mykey", () => 99));

  test.eq(77, ensureScopedResource("webhare_testsuite:mykey", (): number => { throw new Error("should not happen"); }));
  test.eq(88, context1.ensureScopedResource("webhare_testsuite:mykey", (): number => { throw new Error("should not happen"); }));
  test.eq(99, context2.ensureScopedResource("webhare_testsuite:mykey", (): number => { throw new Error("should not happen"); }));
}

async function testAssetBase() {
  test.eq(null, getAssetBase());
  test.eq("/.wh/mod/webhare_testsuite/public/", getModulePublicAssetBase("webhare_testsuite"));
  const c1 = new CodeContext("test_codecontext:assetbase", { context: 1 });
  test.eq(null, c1.run(() => getAssetBase()));
  c1.run(() => setAssetBase("https://beta.webhare.net/"));
  test.eq("https://beta.webhare.net/", c1.run(() => getAssetBase()));
  test.eq("https://beta.webhare.net/.wh/mod/webhare_testsuite/public/", c1.run(() => getModulePublicAssetBase("webhare_testsuite")));
  test.eq(null, getAssetBase(), "Doesn't affect root");
  setAssetBase("https://alpha.webhare.net/");
  test.eq("https://alpha.webhare.net/", getAssetBase(), "Doesn't affect root");
  test.eq("https://beta.webhare.net/", c1.run(() => getAssetBase()));
}

async function testContextHSVM() {
  const context1 = new CodeContext("test_codecontext:context storage", { context: 1 });
  const context2 = new CodeContext("test_codecontext:context storage", { context: 2 });
  const invoketarget = "mod::webhare_testsuite/tests/system/nodejs/data/invoketarget.whlib";

  await loadlib(invoketarget).setGlobal({ x: 42 });
  test.eq({ x: 42 }, await loadlib(invoketarget).getGlobal());

  await context1.run(() => loadlib(invoketarget).setGlobal({ x: 77 }));
  test.eq({ x: 77 }, await context1.run(() => loadlib(invoketarget).getGlobal()));

  await context2.run(() => loadlib(invoketarget).setGlobal({ x: 99 }));
  test.eq({ x: 99 }, await context2.run(() => loadlib(invoketarget).getGlobal()));
  test.eq({ x: 77 }, await context1.run(() => loadlib(invoketarget).getGlobal()));
  test.eq({ x: 42 }, await loadlib(invoketarget).getGlobal());

  //verify that loadlib itself doesn't bind
  const myloadlib = loadlib(invoketarget);
  test.eq({ x: 99 }, await context2.run(() => myloadlib.getGlobal()));
  test.eq({ x: 77 }, await context1.run(() => myloadlib.getGlobal()));
  test.eq({ x: 42 }, await myloadlib.getGlobal());

  await context1.close();
  await context2.close();
}

async function testDebugRegistry() {
  const debugRegistry = globalThis.$wh as unknown as DebugRegistry;
  async function buildTempContext() { //separate function so GC will do its work
    const cc = new CodeContext("test_codecontext:debug registry");
    test.eq(cc, debugRegistry!.codeContexts![cc.id]!.deref());
    await cc.close();
    return cc.id;
  }

  test.assert(getCodeContext() === debugRegistry?.codeContexts?.["root"]?.deref());

  const contextid = await buildTempContext();
  await test.triggerGarbageCollection();
  test.eq(undefined, debugRegistry?.codeContexts?.[contextid]?.deref());
  await test.wait(() => !(contextid in debugRegistry!.codeContexts!), "Debug registry entry should eventually go away completely");
}

async function testGlobalDebugFlags() {
  //test global flag updates
  test.eq(false, (await noAuthJSService.describeMyRequest()).debugFlags.includes(nonExistingGlobalFlag));
  spawnSync("wh", ["debug", "enable", "--force", nonExistingGlobalFlag], { stdio: "inherit", env: { ...process.env, WEBHARE_DEBUG: "" } });
  await test.wait(async () => (await noAuthJSService.describeMyRequest()).debugFlags.includes(nonExistingGlobalFlag));
  spawnSync("wh", ["debug", "disable", "--force", nonExistingGlobalFlag], { stdio: "inherit", env: { ...process.env, WEBHARE_DEBUG: "" } });
  await test.wait(async () => !(await noAuthJSService.describeMyRequest()).debugFlags.includes(nonExistingGlobalFlag));
}

// Closing a context must run all close listeners and disposers, even if some of them fail
async function testContextCloseFailures() {
  ////////////////////////////////////////////////////////////////
  // STORY: A failing disposer doesn't prevent later disposers from running inside the context
  {
    const context = new CodeContext("test_codecontext:failing disposer");
    const failure = new Error("first disposer failure");
    const disposed: string[] = [];
    context.setScopedResource("actor", "actor-A");
    context.ensureScopedResource("first", () => true, () => { disposed.push("first"); throw failure; });
    context.ensureScopedResource("second", () => true, async () => {
      await Promise.resolve();
      test.eq(context, getCodeContext(), "Disposers run inside the context being closed");
      test.eq("actor-A", context.getScopedResource("actor"), "Disposers can still access the other resources");
      disposed.push("second");
    });

    await test.throws(error => error === failure, context.close());
    test.eq(["first", "second"], disposed);
    test.eq(0, context.storage.size);
    test.throws(/closed CodeContext/, () => context.getScopedResource("actor"));
    test.throws(/closed CodeContext/, () => context.ensureScopedResource("late", () => true));
    await test.throws(error => error === failure, context.close(), "Closing again reports the same failure");
  }

  ////////////////////////////////////////////////////////////////
  // STORY: A failing close listener doesn't prevent the other close listeners or resource disposal
  {
    const context = new CodeContext("test_codecontext:failing close listener");
    const failure = new Error("close listener failure");
    let notified = false, disposed = false;
    context.on("close", () => { throw failure; });
    context.on("close", () => { notified = true; });
    context.ensureScopedResource("owned", () => true, () => { disposed = true; });

    await test.throws(error => error === failure, context.close());
    test.eq(true, notified);
    test.eq(true, disposed);
    test.throws(/closed CodeContext/, () => context.setScopedResource("late", true));
  }

  ////////////////////////////////////////////////////////////////
  // STORY: Multiple failures are reported as an AggregateError, in the order they happened
  {
    const context = new CodeContext("test_codecontext:multiple failures");
    const failures = [new Error("cleanup A"), new Error("cleanup B")];
    context.ensureScopedResource("first", () => true, () => { throw failures[0]; });
    context.ensureScopedResource("second", () => true, async () => { throw failures[1]; });

    await test.throws(error => error instanceof AggregateError && error.errors.length === 2
      && error.errors[0] === failures[0] && error.errors[1] === failures[1], context.close());
  }

  ////////////////////////////////////////////////////////////////
  // STORY: Resources a disposer adds with ensureScopedResource while the context closes are disposed too
  {
    const context = new CodeContext("test_codecontext:resource added while closing");
    let lateDisposed = false;
    context.ensureScopedResource("first", () => true, async () => {
      await Promise.resolve();
      context.ensureScopedResource("late", () => true, () => { lateDisposed = true; });
    });

    await context.close();
    test.eq(true, lateDisposed);
  }

  ////////////////////////////////////////////////////////////////
  // STORY: A disposer that needs an already disposed resource gets a fresh one, which is disposed too
  {
    const context = new CodeContext("test_codecontext:disposed resource needed again");
    const disposed: string[] = [];
    let version = 0;
    const ensureShared = () => context.ensureScopedResource("shared", () => `shared v${++version}`, value => { disposed.push(value); });
    ensureShared();
    let sharedInUserDisposer: string | undefined;
    context.ensureScopedResource("user", () => true, () => {
      sharedInUserDisposer = ensureShared();
      disposed.push("user");
    });

    await context.close();
    test.eq("shared v2", sharedInUserDisposer);
    test.eq(["shared v1", "user", "shared v2"], disposed);
  }

  ////////////////////////////////////////////////////////////////
  // STORY: Disposers that need each other's resources can re-create them only once, so the close still ends
  {
    const context = new CodeContext("test_codecontext:disposers needing each other");
    const disposed: string[] = [];
    const versions = { a: 0, b: 0 };
    const ensure = (name: "a" | "b"): string => context.ensureScopedResource(name, () => `${name} v${++versions[name]}`, value => {
      disposed.push(value);
      ensure(name === "a" ? "b" : "a");
    });
    ensure("a");
    ensure("b");

    await test.throws(/Cannot re-create scoped resource 'a' again/, context.close());
    test.eq(["a v1", "b v1", "a v2", "b v2"], disposed);
    test.eq(0, context.storage.size);
  }

  ////////////////////////////////////////////////////////////////
  // STORY: A context that failed to close is still marked closed, so code still running in it can't open a database connection
  {
    const context = new CodeContext("test_codecontext:late database use");
    const failure = new Error("disposer failure before late database use");
    context.ensureScopedResource("fails", () => true, () => { throw failure; });
    const release = Promise.withResolvers<void>();
    const late = context.run(async () => {
      await release.promise;
      return getConnection();
    });

    await test.throws(error => error === failure, context.close());
    release.resolve();
    await test.throws(/closed CodeContext/, late);
  }
}

// A failing disposer must not leave a database transaction open
async function testContextCloseRollsBackWork() {
  ////////////////////////////////////////////////////////////////
  // STORY: The database connection's disposer still rolls back after an earlier disposer failed
  // (resources are disposed in the order they were added, so 'fails' is disposed first)
  const context = new CodeContext("test_codecontext:rollback after failure");
  const failure = new Error("disposer failure before database cleanup");
  context.ensureScopedResource("fails", () => true, () => { throw failure; });
  const connection = context.run(() => getConnection());
  await context.run(() => connection.beginWork());
  test.eq(true, connection.isWorkOpen());

  await test.throws(error => error === failure, context.close());
  test.eq(false, connection.isWorkOpen());
}

// Concurrent close() calls share a single close, and all wait for it to finish
async function testConcurrentContextClose() {
  ////////////////////////////////////////////////////////////////
  // STORY: A second close() while the first is disposing joins it, and a close listener can't start another one
  const context = new CodeContext("test_codecontext:concurrent close");
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let notifications = 0, disposals = 0;
  context.on("close", () => {
    ++notifications;
    void context.close(); //a close listener closing its own context must not start a second close
  });
  context.ensureScopedResource("held", () => true, async () => {
    ++disposals;
    entered.resolve();
    await gate.promise;
  });

  const first = context.close();
  await entered.promise;
  const second = context.close();
  test.assert(first === second, "All close() calls should share the same promise");
  test.eq(false, await Promise.race([second.then(() => true), test.sleep(10).then(() => false)]), "close() must wait for the running disposal");

  ////////////////////////////////////////////////////////////////
  // STORY: After the close finished, close() doesn't notify or dispose again
  gate.resolve();
  await second;
  await context.close();
  test.eq(1, notifications);
  test.eq(1, disposals);
}

test.runTests([
  testContextSetup,
  testContextStorage,
  testAssetBase,
  testContextHSVM,
  testDebugRegistry,
  testGlobalDebugFlags,
  testContextCloseFailures,
  testContextCloseRollsBackWork,
  testConcurrentContextClose,
]);
