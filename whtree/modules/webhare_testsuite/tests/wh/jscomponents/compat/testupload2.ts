import * as test from '@webhare/test-frontend';

async function runUploadTest(button: "#upload" | "#uploadmultiple", files: Array<File | string>) {
  test.qR("#files").textContent = "";
  test.prepareUpload(files);
  test.click(button);

  return JSON.parse(await test.wait(() => test.qR("#files").textContent));
}

async function testBasicUpload() {
  await test.load('/.webhare_testsuite/tests/pages/upload/');
  test.eqPartial({
    "fileName": "file1.txt",
    "size": 4,
    "mediaType": "text/plain",
    "data": "1234",
    "hash": "A6xnQhbz4Vx2HuGl4lXwZ5U2I8iziLRFnhP5eNfIRvQ"
  }, await runUploadTest("#upload", [new File(['1234'], "file1.txt", { type: "text/plain" })]));


  //upload an image, quickly
  test.qR("#chunksize").value = "32768"; //ie about 5 chunks
  test.eqPartial({
    "fileName": "portrait_8.jpg",
    "size": 132543,
    "mediaType": "image/jpeg",
    "hash": "JpFmbGS2jVY_UCJsLfkhye3ugnq_QC6SK-S-LpkvsGE"
  }, await runUploadTest("#upload", ['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']));

  //multiple upload
  test.eqPartial([
    {
      "fileName": "file1.txt",
      "hash": "A6xnQhbz4Vx2HuGl4lXwZ5U2I8iziLRFnhP5eNfIRvQ"
    }, {
      "fileName": "portrait_8.jpg",
      "hash": "JpFmbGS2jVY_UCJsLfkhye3ugnq_QC6SK-S-LpkvsGE"
    }
  ], await runUploadTest("#uploadmultiple", [new File(['1234'], "file1.txt", { type: "text/plain" }), '/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']));

  //upload an image, slowly
  test.qR("#chunksize").value = "256";
  test.qR("#bytesprogresstext").textContent = "";
  const uploader = runUploadTest("#upload", ['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']);
  await test.waitForElement(["#bytesprogresstext", /^[1-9]/]); //wait for bytesprogresstext to be set and not start with 0 / ...
  test.click("#abort");

  test.eqPartial({ message: "Upload has been aborted" }, await uploader);
}

function setupFailures(debugFailures: object[] | null, retryDelay = 10) {
  test.qR("#debugfailures").value = debugFailures ? JSON.stringify(debugFailures) : "";
  test.qR("#retrydelay").value = debugFailures ? String(retryDelay) : "";
}

function getRetries() {
  return JSON.parse(test.qR("#retries").textContent || "[]");
}

async function testFailingUploads() {
  await test.load('/.webhare_testsuite/tests/pages/upload/');
  test.qR("#chunksize").value = "32768"; //5 chunks for portrait_8.jpg: 0, 32768, 65536, 98304, 131072
  const portrait = '/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg';
  const portraitHash = "JpFmbGS2jVY_UCJsLfkhye3ugnq_QC6SK-S-LpkvsGE";

  //One chunk failing once is retried and the upload succeeds
  setupFailures([{ offset: 65536, times: 1 }]);
  test.eqPartial({ "size": 132543, "hash": portraitHash }, await runUploadTest("#upload", [portrait]));
  test.eq([{ file: 0, offset: 65536, attempt: 1, status: 503 }], getRetries());

  //Every chunk failing twice, with different errors, still works
  setupFailures([{ times: 1, status: 502 }, { times: 1, status: 429 }]);
  test.eqPartial({ "size": 132543, "hash": portraitHash }, await runUploadTest("#upload", [portrait]));
  test.eq(10, getRetries().length);
  test.eq([502, 429], getRetries().filter((r: { offset: number }) => r.offset === 98304).map((r: { status: number }) => r.status));

  //Only the second file failing (multiple upload)
  setupFailures([{ file: 1, offset: 0, times: 2 }]);
  test.eqPartial([{ "fileName": "file1.txt" }, { "fileName": "portrait_8.jpg", "hash": portraitHash }],
    await runUploadTest("#uploadmultiple", [new File(['1234'], "file1.txt", { type: "text/plain" }), portrait]));
  test.eq([{ file: 1, offset: 0, attempt: 1, status: 503 }, { file: 1, offset: 0, attempt: 2, status: 503 }], getRetries());

  //A chunk that keeps failing gives up after 5 attempts
  setupFailures([{ offset: 32768 }]);
  test.eqPartial({ message: /^Uploading 'portrait_8.jpg' failed at offset 32768 after 5 attempts/, status: 503, retryable: true }, await runUploadTest("#upload", [portrait]));
  test.eq([1, 2, 3, 4], getRetries().map((r: { attempt: number }) => r.attempt));

  //A non-retryable error fails immediately
  setupFailures([{ offset: 32768, status: 400 }]);
  test.eqPartial({ message: /^Uploading 'portrait_8.jpg' failed at offset 32768: .*status 400/, status: 400, retryable: false }, await runUploadTest("#upload", [portrait]));
  test.eq([], getRetries());

  //An HTTP error is no longer mistaken for success
  setupFailures([{ offset: 0, status: 500 }]);
  test.eqPartial({ status: 500 }, await runUploadTest("#upload", [portrait]));

  //Resuming a failed upload doesn't send the chunks the server already accepted again
  setupFailures([{ offset: 65536, times: 5 }]); //fails all 5 attempts of the first upload() and then works
  test.getWin().performance.clearResourceTimings();
  test.eqPartial({ message: /failed at offset 65536 after 5 attempts/ }, await runUploadTest("#upload", [portrait]));
  test.click("#resume");
  test.eqPartial({ "size": 132543, "hash": portraitHash }, JSON.parse(await test.wait(() => test.qR("#files").textContent)));
  const sentOffsets = test.getWin().performance.getEntriesByType("resource")
    .map(entry => new URL(entry.name)).filter(url => url.pathname === "/.wh/common/upload/").map(url => url.searchParams.get("offset"));
  test.eq(["0", "32768", "65536", "65536", "65536", "65536", "65536", "65536", "98304", "131072"], sentOffsets);

  //Aborting while waiting for a retry stops immediately
  setupFailures([{ offset: 32768 }], 60_000);
  const uploader = runUploadTest("#upload", [portrait]);
  await test.wait(() => getRetries().length === 1);
  const abortStart = Date.now();
  test.click("#abort");
  test.eqPartial({ message: "Upload has been aborted" }, await uploader);
  test.assert(Date.now() - abortStart < 5000, "Abort should not wait for the retry delay");

  setupFailures(null);
}

test.runTests([ //
  testBasicUpload,
  testFailingUploads
]);
