/* Runs a paddock app in the browser: it must be sandboxed, get a working `paddock` global and its assets, and must not
   be able to get the token of another paddock. The app can't be scripted from here (it has an opaque origin), so it
   reports back with postMessage to the top window */

import * as test from "@webhare/test-frontend";

interface TestAppResult {
  moduleLoaded?: boolean;
  origin?: string;
  meta?: { paddock: { name: string }; version: { number: number; state: string } };
  metaError?: string;
  wrd?: { types: string[]; found: boolean; fields: unknown; all: unknown[]; protectedType: string };
  wrdError?: string;
  localStorage?: string;
  cookies?: string;
  otherPage?: string;
}

const results: TestAppResult = {};
//The test script and the app run in sibling frames, so the app posts to the top window
window.top!.addEventListener("message", event => {
  if (event.data?.paddockTest)
    Object.assign(results, event.data.paddockTest);
});

/* Everything happens in one step: the test runner can't access the test frame while the app is in it, so we navigate
   it back before the step ends */
async function testPaddockApp() {
  ////////////////////////////////////////////////////////////////
  // STORY: Log in and open the paddock page. The app reports what it could do
  const { loginLink } = await test.invoke("@mod-webhare_testsuite/tests/system/paddocks/paddocktest-support.ts#setupPaddockFrontendTest");
  test.getWin().location.href = loginLink; //not test.load: it waits for a document we can't access
  await test.wait(() => results.moduleLoaded && "otherPage" in results, { timeout: 30000 });

  ////////////////////////////////////////////////////////////////
  // STORY: The app runs sandboxed, with the paddock API (including its data), and can't get the token of another paddock
  test.eq("null", results.origin, "The app must have an opaque origin");
  test.eq(undefined, results.metaError);
  test.eqPartial({ paddock: { name: "wts-frontend" }, version: { number: 1, state: "published" } }, results.meta);
  test.eq(undefined, results.wrdError);
  test.eqPartial({ types: ["utmLink"], found: true, fields: { baseUrl: "https://www.example.org/" }, all: [{ baseUrl: "https://www.example.org/" }] }, results.wrd);
  test.eq(/No such type 'paddockVersions'/, results.wrd?.protectedType);
  test.eq("value", results.localStorage, "The in-memory localStorage replaces the one that throws in a sandbox");
  test.eq("blocked", results.cookies);
  test.assert(!results.otherPage?.includes("const config"), "The app must not get the token of another paddock");

  //Return the test frame to a document the test runner can access
  test.getWin().location.href = "about:blank";
  await test.wait(() => {
    try {
      return test.getWin().location.href === "about:blank";
    } catch {
      return false;
    }
  });
}

test.runTests([testPaddockApp]);
