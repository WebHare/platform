import * as test from "@webhare/test-frontend";
import * as tt from "@webhare/tollium-test";

function getResult() {
  return JSON.parse(tt.comp("result", { allowMissing: true })?.getTextValue() || "null");
}

/** Offsets of the upload chunks sent since the last clearResourceTimings */
function getSentOffsets() {
  return test.getWin().performance.getEntriesByType("resource")
    .map(entry => new URL(entry.name)).filter(url => url.pathname === "/.wh/common/upload/").map(url => url.searchParams.get("offset"));
}

function isErrorShown() {
  return /connection to the server was lost/.test(test.getDoc().body.textContent || "");
}

async function setDebugFlags(flags: string[]) {
  const cookie = flags.length ? await test.invoke("@mod-webhare_testsuite/tests/wh/jscomponents/compat/testupload2-lib.ts#getDebugCookie", flags) : "";
  test.getDoc().cookie = `wh-debug=${cookie}; path=/` + (cookie ? "" : "; max-age=0");
}

test.runTests([
  "Upload and drag files",
  async function () {
    await test.load(test.getTestSiteRoot() + 'testsuiteportal/?app=webhare_testsuite:uploadtest');
    await setDebugFlags([]); //remove flags left behind by an earlier failed run
    test.prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']);
    test.click(await test.waitForElement(['button', /Upload single/]));

    await test.waitForUI();
    test.eqPartial({
      datasize: 132543,
      filename: "portrait_8.jpg",
      mimetype: "image/jpeg"
    }, await test.wait(() => getResult()));

    tt.comp("opendialog").setValue(true);
    test.prepareUpload([await test.fetchAsFile('/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg', { overrideContentType: "application/octet-stream" })]);
    test.click(await test.waitForElement(['button', /Upload single/]));
    await test.waitForUI();

    test.click(await test.waitForElement(['button', /OK/]));
    await test.waitForUI();

    tt.comp("opendialog").setValue(false);

    test.click(await test.waitForElement(['button', /Reset/]));
    await test.waitForUI();

    test.prepareUpload([await test.fetchAsFile('/tollium_todd.res/webhare_testsuite/tollium/contact.wharchive', { overrideContentType: "application/octet-stream" })]);
    test.click(await test.waitForElement(['button', /Upload single/]));

    await test.waitForUI();
    test.eqPartial({
      datasize: 3137,
      filename: "contact.wharchive",
      mimetype: "application/x-webhare-archive"
    }, await test.wait(() => getResult()));

    const droptarget = tt.comp("uploadlist");
    test.startExternalFileDrag(await test.fetchAsFile('/tollium_todd.res/webhare_testsuite/tollium/landscape_4.jpg', { overrideContentType: "application/octet-stream" }));

    // drop it
    await test.sendMouseGesture([{ el: droptarget.node, up: 0 }]);
    await test.waitForUI();
    test.eqPartial([
      {
        datasize: 140588,
        filename: "landscape_4.jpg",
        mimetype: "image/jpeg"
      }
    ], await test.wait(() => getResult()));

    test.startExternalFileDrag(await test.fetchAsFile('/tollium_todd.res/webhare_testsuite/tollium/contact.wharchive'));
    // drop the archive
    await test.sendMouseGesture([{ el: droptarget.node, up: 0 }]);
    await test.waitForUI();
    test.eqPartial([
      {
        datasize: 3137,
        filename: "contact.wharchive",
        mimetype: "application/x-webhare-archive"
      }
    ], await test.wait(() => getResult()));
  },

  "Upload failures",
  async function () {
    await test.load(test.getTestSiteRoot() + 'testsuiteportal/?app=webhare_testsuite:uploadtest');
    await setDebugFlags([]); //remove flags left behind by an earlier failed run

    //every chunk fails once: the retry hides that from the user
    await setDebugFlags(["upload-flaky"]);
    test.getWin().performance.clearResourceTimings();
    test.prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']);
    test.click(await test.waitForElement(['button', /Upload single/]));
    await test.waitForUI();
    test.eqPartial({ datasize: 132543, filename: "portrait_8.jpg" }, await test.wait(() => getResult()));
    test.eq(["0", "0"], getSentOffsets(), "the only chunk should have been sent twice");

    test.click(await test.waitForElement(['button', /Reset/]));
    await test.waitForUI();
    test.eq(null, getResult());

    //every chunk keeps failing: the user gets an error after the retries, and can cancel
    await setDebugFlags(["upload-flaky", "upload-fail"]);
    test.prepareUpload([new File([new Uint8Array(6 * 1024 * 1024)], "big.dat")]); //more than one 5MB chunk, upload-fail fails the second chunk
    test.click(await test.waitForElement(['button', /Upload single/]));
    await test.wait(() => isErrorShown(), { timeout: 60_000 });
    //the progress dialog behind it has a Cancel button too, but that one is disabled
    test.click([...test.qSA<HTMLButtonElement>("button")].filter(button => button.textContent?.trim() === "Cancel" && !button.disabled).at(-1)!);
    await test.waitForUI();
    test.assert(!isErrorShown(), "error dialog should be gone");
    test.assert(!/Uploading/.test(test.getDoc().body.textContent || ""), "progress dialog should be gone");
    test.eq(null, getResult());

    //the same, but now the user fixes their internet connection and clicks Retry: the upload resumes
    test.prepareUpload([new File([new Uint8Array(6 * 1024 * 1024)], "big.dat")]);
    test.click(await test.waitForElement(['button', /Upload single/]));
    await test.wait(() => isErrorShown(), { timeout: 60_000 });
    await setDebugFlags([]);
    test.getWin().performance.clearResourceTimings();
    test.click(await test.waitForElement(['button', /Retry/]));
    await test.waitForUI();
    test.eqPartial({ datasize: 6 * 1024 * 1024, filename: "big.dat" }, await test.wait(() => getResult()));
    test.assert(!isErrorShown(), "error dialog should be gone");
    test.eq([String(5 * 1024 * 1024)], getSentOffsets(), "only the failed chunk should be sent again");

    await setDebugFlags([]);
  }
]);
