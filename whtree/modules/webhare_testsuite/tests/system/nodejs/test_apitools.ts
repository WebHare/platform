import * as test from "@webhare/test";
import * as apitools from "@webhare/js-api-tools";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

function reallyThrowIt(addtrace?: apitools.StackTrace) {
  const err = new Error("We're throwing it");
  if (addtrace)
    apitools.prependStackTrace(err, addtrace);

  throw err;
}

function throwIt(addtrace?: apitools.StackTrace) {
  return reallyThrowIt(addtrace);
}

function reallyGetTrace() {
  return apitools.getStackTrace();
}

function getTrace() {
  return reallyGetTrace();
}

async function testApiTools() {
  const err = await test.throws(/We're throwing it/, throwIt);
  test.eqPartial([
    { filename: /test_apitools.ts$/, func: "reallyThrowIt" },
    { filename: /test_apitools.ts$/, func: "throwIt" },
  ], apitools.parseTrace(err).slice(0, 2));

  const mytrace = getTrace().slice(0, 2);
  test.eqPartial([
    { filename: /test_apitools.ts$/, func: "reallyGetTrace" },
    { filename: /test_apitools.ts$/, func: "getTrace" },
  ], mytrace);

  const err2 = await test.throws(/We're throwing it/, () => throwIt(mytrace));
  test.eqPartial([
    { filename: /test_apitools.ts$/, func: "reallyGetTrace" },
    { filename: /test_apitools.ts$/, func: "getTrace" },
    { filename: /test_apitools.ts$/, func: "reallyThrowIt" },
    { filename: /test_apitools.ts$/, func: "throwIt" },
  ], apitools.parseTrace(err2).slice(0, 4));

}

async function testDidYouMean() {
  //Test from https://github.com/gustf/js-levenshtein/blob/master/test.js
  test.eq("a", apitools.getBestMatch("a", ["a"]));
  test.eq("b", apitools.getBestMatch("a", ["b"]));
  test.eq("testa", apitools.getBestMatch("test", ["testa", "texta"]));
  test.eq("TestA", apitools.getBestMatch("TEST", ["TestA", "TextA"]));
  test.eq("TestA", apitools.getBestMatch("TEST", ["TestA", "TESTAA", "TextA"]));
  test.eq("TESTaa", apitools.getBestMatch("TEST", ["TestA", "TESTaa", "TextA"], { matchCase: true }));

  test.eq("123", apitools.getBestMatch("12", ["123"]));
  test.eq(null, apitools.getBestMatch("12", ["1234"]));
  test.eq("12345", apitools.getBestMatch("123", ["12345"]));
  test.eq(null, apitools.getBestMatch("123", ["123456"]));

  test.eq(", did you mean '12345'?", apitools.addBestMatch("123", ["12345"]));
  test.eq("", apitools.addBestMatch("123", ["123456"]));

  test.typeAssert<test.Equals<apitools.PromisifyFunctionReturnType<() => number>, () => Promise<number>>>();
  test.typeAssert<test.Equals<apitools.PromisifyFunctionReturnType<() => Promise<number>>, () => Promise<number>>>();
}

//Verify fetchRPC against a server that throttles the first request to every path
async function testFetchRPC() {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const throttle = !requests.includes(req.url!);
    requests.push(req.url!);
    res.writeHead(throttle ? 429 : 200, throttle ? { "Retry-After": req.url === "/retry" ? "1" : "30" } : {});
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const options = { method: "test", logPrefix: "[test]" };

    ////////////////////////////////////////////////////////////////
    // STORY: A throttled request is retried, unless disabled
    test.eq(429, (await apitools.fetchRPC(baseURL + "/noretry", {}, { ...options, retry429: false })).status);
    test.eq(["/noretry"], requests);

    const statuses: number[] = [];
    test.eq(200, (await apitools.fetchRPC(baseURL + "/retry", {}, { ...options, onResponse: response => statuses.push(response.status) })).status);
    test.eq([429, 200], statuses);

    ////////////////////////////////////////////////////////////////
    // STORY: A signal that's already aborted prevents the request
    requests.splice(0);
    await test.throws(/^RPC Aborted$/, apitools.fetchRPC(baseURL + "/aborted", {}, { ...options, signal: AbortSignal.abort() }));
    test.eq([], requests);

    ////////////////////////////////////////////////////////////////
    // STORY: A timeout or abort ends the wait for Retry-After
    const start = Date.now();
    await test.throws(/^RPC Timeout:/, apitools.fetchRPC(baseURL + "/timeout", {}, { ...options, timeout: 200 }));

    const waitController = new AbortController;
    await test.throws(/^RPC Aborted$/, apitools.fetchRPC(baseURL + "/abortwait", {}, { ...options, signal: waitController.signal, onResponse: () => setTimeout(() => waitController.abort(), 50) }));

    //aborting before the wait has even started
    const responseController = new AbortController;
    await test.throws(/^RPC Aborted$/, apitools.fetchRPC(baseURL + "/abortresponse", {}, { ...options, signal: responseController.signal, onResponse: () => responseController.abort() }));

    test.assert(Date.now() - start < 20_000, "We shouldn't have waited for the 30 seconds in Retry-After");
    test.eq(["/timeout", "/abortwait", "/abortresponse"], requests, "None of these should have been retried");
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test.runTests([
  testDidYouMean,
  testApiTools,
  testFetchRPC
]);
