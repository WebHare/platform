import * as test from "@webhare/test";
import * as services from "@webhare/services";
import { loadlib } from "@webhare/harescript";
import { beginWork, commitWork, runInWork } from "@webhare/whdb";
import { generateRandomId, Money } from "@webhare/std";
import { getDataURLAsFile, SingleFileUploader, UploadError, type UploadInstructions, type UploadManifest } from "@webhare/upload";
import { createUploadSession, getUploadedFile, UploadRefusedError } from "@webhare/services";
import { existsSync } from "fs";
import { isDeepStrictEqual } from "node:util";
import { getStorageFolderForSession, getUploadedFileDetails } from "@webhare/services/src/sessions";
import { calculateUploadDiskStatus, defaultUploadLimits, getUploadDiskStatus, getUploadLimits, getUploadStoreRefusal, type UploadLimits } from "@webhare/services/src/uploadlimits";
import { checkUploadDiskSpace, getUploadDiskIssues } from "@mod-platform/js/checks/uploadchecks";


declare module "@webhare/services" {
  interface SessionScopes {
    "webhare_testsuite:testscope": {
      test: number;
      longdata?: string;
      amount?: Money;
    };
  }
}

async function testSessionStorage() {
  const f = false;
  if (f) {
    //@ts-expect-error -- bla is not acceptable:
    await services.createServerSession("webhare_testsuite:testscope", { bla: 42 });
  }

  const sessid = await loadlib("mod::system/lib/webserver.whlib").CreateWebSession("testscope", { test: 42 });
  test.eq({ test: 42 }, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessid, "testscope"));
  await test.throws(/json:/, services.getServerSession("testscope", sessid), "Trying to not to have to include HSON encoders just for sessions");

  test.eq(sessid, await loadlib("mod::system/lib/webserver.whlib").CreateWebSession("testscope", { test: 42, amount: new Money("3.333") }, { sessionid: sessid, json: true }));
  test.eq({ test: 42, amount: new Money("3.333") }, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessid, "testscope"));
  test.eq({ test: 42, amount: new Money("3.333") }, await services.getServerSession("testscope", sessid));

  await beginWork();
  const sessidany = await services.createServerSession("webhare_testsuite:undeclaredscope", { test: "Unchecked" });
  const sessidscoped = await services.createServerSession("webhare_testsuite:testscope", { test: 43, amount: new Money("2.33") });
  const sessidexpired = await services.createServerSession("webhare_testsuite:testscope", { test: 43 }, { expires: 1 });

  test.eq(sessidany, await services.createServerSession("webhare_testsuite:undeclaredscope", { test: "Reused" }, { sessionId: sessidany }));
  test.eq({ test: "Reused" }, await services.getServerSession("webhare_testsuite:undeclaredscope", sessidany));
  await commitWork();

  await test.sleep(1); //or at least until a tick has passed and Date.now actually increas
  test.eq(null, await services.getServerSession("webhare_testsuite:testscope", sessidexpired));
  test.eq(null, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessidexpired, "webhare_testsuite:undeclaredscope"));

  await test.throws(/Incorrect scope/, services.getServerSession("webhare_testsuite:wrongscope", sessidany));
  test.eq({ test: "Reused" }, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessidany, "webhare_testsuite:undeclaredscope"));

  test.eq({ test: 43, amount: new Money("2.33") }, await services.getServerSession("webhare_testsuite:testscope", sessidscoped));
  test.eq({ test: 43, amount: new Money("2.33") }, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessidscoped, "webhare_testsuite:testscope"));

  await beginWork();
  await services.updateServerSession("webhare_testsuite:testscope", sessidscoped, { test: 44 });
  await commitWork();

  test.eq({ test: 44 }, await services.getServerSession("webhare_testsuite:testscope", sessidscoped));
  test.eq({ test: 44 }, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessidscoped, "webhare_testsuite:testscope"));

  await loadlib("mod::system/lib/webserver.whlib").StoreWebSessionData(sessidscoped, "webhare_testsuite:testscope", { test: 45 });

  test.eq({ test: 45 }, await services.getServerSession("webhare_testsuite:testscope", sessidscoped));
  test.eq({ test: 45 }, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessidscoped, "webhare_testsuite:testscope"));

  //Test overlong data. Ensure it won't be compressed
  const longdata = generateRandomId("base64url", 4096);
  await beginWork();
  await services.updateServerSession("webhare_testsuite:testscope", sessidscoped, { test: 46, longdata });
  test.eq({ test: 46, longdata }, await services.getServerSession("webhare_testsuite:testscope", sessidscoped));
  await commitWork();

  test.eq({ test: 46, longdata }, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessidscoped, "webhare_testsuite:testscope"));
  await loadlib("mod::system/lib/webserver.whlib").StoreWebSessionData(sessidscoped, "webhare_testsuite:testscope", { test: 47, longdata });
  test.eq({ test: 47, longdata }, await services.getServerSession("webhare_testsuite:testscope", sessidscoped));

  await runInWork(() => services.closeServerSession(sessidscoped));
  test.eq(null, await services.getServerSession("webhare_testsuite:testscope", sessidscoped));
  test.eq(null, await loadlib("mod::system/lib/webserver.whlib").GetWebSessionData(sessidscoped, "webhare_testsuite:testscope"));
}

async function testUpload() {
  //The WebHare upload flow in a nutshell:
  //The client has a file to upload. It creates a manifest and sends it to the server. The client's not allowed to actually upload anything yet!
  const uploadText = "This is a test!".repeat(4096);
  const uploader = new SingleFileUploader(new File([uploadText], "text.txt", { type: "text/plain" }));

  //The server should have an API accepting a manifest, calling createUploadSession and then returning the instructions to the client
  await beginWork();
  const howToUpload = await createUploadSession(uploader.manifest, { chunkSize: 555 }) satisfies UploadInstructions;
  await commitWork();

  //We get a relative URL that will work in browsers but not in the backend. Resolve relative to our WebHare install so we have an absolute URL for the client
  howToUpload.baseURL = new URL(howToUpload.baseURL, services.backendConfig.backendURL).href;

  //The client receives the (updated) UploadInstructions and can now start uploading the file. It will receive a token to identify the upload
  const uploadResult = await uploader.upload(howToUpload);

  //The server receives the token from the client and passes it to getUploadedFile to get the actual file
  const fileInJS = await getUploadedFile(uploadResult.token);
  test.eq("text.txt", fileInJS.name);
  test.eq(uploadText.length, fileInJS.size);
  test.eq("text/plain", fileInJS.type);
  test.assert("File has a stream", await fileInJS.text());

  //Note that we can find the storage on disk
  test.eq(true, existsSync(getStorageFolderForSession(howToUpload.sessionId)));

  //Cleanup the session to free up upload storage. After this getUploadedFile will fail
  await runInWork(() => services.closeServerSession(howToUpload.sessionId));

  //Storage should be gone eventually (the cleanup is async in JS)
  await test.wait(() => !existsSync(getStorageFolderForSession(howToUpload.sessionId)));

  //Ensure constructing as blob assigns the name 'upload' and correctly determines type and size
  const uploaderBlob = new SingleFileUploader(new Blob([uploadText], { type: "text/plain" }));
  test.eq(uploadText.length, uploaderBlob.manifest.files[0].size);
  test.eq("upload", uploaderBlob.manifest.files[0].name);
  test.eq("text/plain", uploaderBlob.manifest.files[0].type);
}

async function testUploadHSCompat() {
  const uploadText = "This is another test!".repeat(4096);
  const uploader = new SingleFileUploader(new File([uploadText], "text.txt", { type: "text/plain" }));

  await beginWork();
  const howToUpload = await createUploadSession(uploader.manifest, { chunkSize: 555 }) satisfies UploadInstructions;
  await commitWork();

  //We get a relative URL that will work in browsers but not in the backend. Resolve relative to our WebHare install
  howToUpload.baseURL = new URL(howToUpload.baseURL, services.backendConfig.backendURL).href;
  const uploadResult = await uploader.upload(howToUpload);

  //Retrieve the file using HS
  const fileInHS = await loadlib("mod::system/lib/webserver.whlib").GetUploadedFile(uploadResult.token);
  test.eqPartial({ filename: "text.txt", mimetype: "text/plain" }, fileInHS);
  test.eq(uploadText, (await loadlib("wh::files.whlib").BlobToString(fileInHS.data)).toString());

  //Note that we can find the storage on disk
  test.eq(true, existsSync(getStorageFolderForSession(howToUpload.sessionId)));

  //Cleanup the session using HS
  await loadlib("mod::system/lib/webserver.whlib").CloseWebSession(howToUpload.sessionId, "platform:uploadsession");

  //Storage should be gone immediately (the cleanup is sync in HS)
  test.assert(!existsSync(getStorageFolderForSession(howToUpload.sessionId)));
}

const uploadLimitKeys = ["warnfreepercent", "warnfreegb", "reservepercent", "reservegb"] as const;

/** Limits that never warn or refuse all uploads, however full the disk of the machine running the tests is */
const noUploadLimits = { warnfreepercent: 0, warnfreegb: 0, reservepercent: 0, reservegb: 0 };

/** Set the disk space limits for uploads. Limits that aren't mentioned get their default */
async function setUploadLimits(limits: Partial<Record<typeof uploadLimitKeys[number], number>>) {
  await runInWork(async () => {
    for (const key of uploadLimitKeys)
      await services.writeRegistryKey(`platform:uploads.${key}`, limits[key] ?? -1);
  });
  //The limits are cached and invalidated by an event, so it takes a moment for them to apply
  const expect: UploadLimits = {
    warnFreePercent: limits.warnfreepercent ?? defaultUploadLimits.warnFreePercent,
    warnFreeGB: limits.warnfreegb ?? defaultUploadLimits.warnFreeGB,
    reservePercent: limits.reservepercent ?? defaultUploadLimits.reservePercent,
    reserveGB: limits.reservegb ?? defaultUploadLimits.reserveGB
  };
  await test.wait(async () => isDeepStrictEqual(await getUploadLimits(), expect));
}

async function createTestUploadSession(manifest: UploadManifest, options?: services.UploadSessionOptions): Promise<UploadInstructions> {
  const instructions = await runInWork(() => createUploadSession(manifest, options));
  instructions.baseURL = new URL(instructions.baseURL, services.backendConfig.backendURL).href;
  return instructions;
}

async function testUploadManifestValidation() {
  for (const size of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "5" as unknown as number])
    await test.throws(/Invalid file #0 in upload manifest/, runInWork(() => createUploadSession({ files: [{ name: "x.txt", size, type: "text/plain" }] })));
  await test.throws(/Invalid upload manifest/, runInWork(() => createUploadSession({} as UploadManifest)));
}

async function testUploadDiskLimits() {
  /* We can't fill the disk, so we require more free space than any disk has. If this test fails halfway the limits stay
     in place and refuse the uploads of other tests, so we always restore the defaults */
  const impossibleGB = 1_000_000;
  const newUploader = () => new SingleFileUploader(new File(["A small file"], "small.txt", { type: "text/plain" }));
  const getManifest = (...sizes: number[]): UploadManifest => ({ files: sizes.map((size, idx) => ({ name: `file${idx}.bin`, size, type: "application/octet-stream" })) });

  await setUploadLimits(noUploadLimits);
  try {
    test.eq([], await checkUploadDiskSpace());
    //The size of an upload is limited by the space that is left, also when there is no warning yet
    const { freeBytes } = await getUploadDiskStatus();
    const tooLargeError = await test.throws(/Uploads larger than .* are currently not accepted/, runInWork(() => createUploadSession(getManifest(freeBytes))));
    test.assert(tooLargeError instanceof UploadRefusedError);
    test.eq("upload-too-large", tooLargeError.code);
    await runInWork(() => createUploadSession(getManifest(freeBytes), { ignoreDiskLimits: true }));

    //It's the total that counts: a fifth of the maximum is fine, but not ten times. (Not the exact maximum, the free space changes during the test)
    const { maxUploadBytes } = await getUploadDiskStatus();
    const part = Math.floor(maxUploadBytes / 5);
    await runInWork(() => createUploadSession(getManifest(part)));
    await test.throws(/Uploads larger than/, runInWork(() => createUploadSession(getManifest(...Array<number>(10).fill(part)))));

    //Files may be stored if they fit in the space above the reserve, even if they're too large to start uploading now
    test.eq(null, await getUploadStoreRefusal(maxUploadBytes * 2));
    test.eqPartial({ code: "disk-space" }, await getUploadStoreRefusal(freeBytes * 2));

    /* It's the total that counts here too: two files that would each fit, but not together. createUploadSession would refuse
       them now, so create the sessions as if they were accepted when there was more space */
    const mostOfTheDisk = Math.floor(freeBytes * 0.6);
    const createAcceptedSession = (...sizes: number[]) => runInWork(() => services.createServerSession("platform:uploadsession", { manifest: getManifest(...sizes), chunkSize: 1024 * 1024 }));
    test.eqPartial({ size: mostOfTheDisk }, await getUploadedFileDetails(`${await createAcceptedSession(mostOfTheDisk)}#0`));
    const twoFilesSession = await createAcceptedSession(mostOfTheDisk, mostOfTheDisk);
    for (const idx of [0, 1])
      test.eqPartial({ refused: { code: "disk-space" } }, await getUploadedFileDetails(`${twoFilesSession}#${idx}`));

    //Sessions that were opened before the disk filled up. One of them is allowed to ignore that
    const warningUploader = newUploader();
    const sessionBeforeWarning = await createTestUploadSession(warningUploader.manifest);
    const exemptUploader = newUploader();
    const earlierSession = await createTestUploadSession(newUploader().manifest);
    const exemptSession = await createTestUploadSession(exemptUploader.manifest, { ignoreDiskLimits: true });

    //Below the warning level: the dashboard warns, but uploads continue and new ones are accepted
    await setUploadLimits({ ...noUploadLimits, warnfreegb: impossibleGB });
    test.eqPartial([{ type: "platform:uploads.diskspace.warning", isCritical: false }], await checkUploadDiskSpace());
    const continued = await warningUploader.upload(sessionBeforeWarning);
    test.eq("A small file", await (await getUploadedFile(continued.token)).text());
    const duringWarningUploader = newUploader();
    const duringWarning = await duringWarningUploader.upload(await createTestUploadSession(duringWarningUploader.manifest));
    test.eq("A small file", await (await getUploadedFile(duringWarning.token)).text());

    //Only the reserve is left: nothing is accepted
    await setUploadLimits({ reservegb: impossibleGB });
    const blockedError = await test.throws(/Uploads are temporarily not accepted/, runInWork(() => createUploadSession(newUploader().manifest)));
    test.assert(blockedError instanceof UploadRefusedError);
    test.eq("disk-space", blockedError.code);
    test.eqPartial([{ type: "platform:uploads.diskspace.blocked", isCritical: true }], await checkUploadDiskSpace());

    /* Neither are chunks for a session that already existed. The webserver has its own cache of the limits, so it may accept
       a few uploads first. A new uploader every time, as an uploader doesn't send a chunk twice */
    await test.wait(async () => {
      try {
        await newUploader().upload(earlierSession);
        return false;
      } catch (e) {
        if (!(e instanceof UploadError))
          throw e;
        test.eq(507, e.status);
        test.eq(false, e.retryable, "Retrying doesn't free up disk space");
        return true;
      }
    });

    //Files that were already uploaded can't be stored either, as that writes a second copy
    const storeError = await test.throws(/Uploads are temporarily not accepted/, getUploadedFile(continued.token));
    test.assert(storeError instanceof UploadRefusedError);
    test.eq("disk-space", storeError.code);
    await test.throws(/Uploads are temporarily not accepted/, loadlib("mod::system/lib/webserver.whlib").GetUploadedFile(continued.token));

    //Unless the session may ignore the limits
    const exempt = await exemptUploader.upload(exemptSession);
    test.eq("A small file", await (await getUploadedFile(exempt.token)).text());

    //The refused file wasn't lost, it can be retrieved once there is space again
    await setUploadLimits(noUploadLimits);
    test.eq("A small file", await (await getUploadedFile(continued.token)).text());
  } finally {
    await setUploadLimits({});
  }
}

function testUploadDiskStatus() {
  const mb = 1024 * 1024, gb = 1024 * mb;
  const getStatus = (freeGB: number, totalGB: number, limits = {}) => calculateUploadDiskStatus(freeGB * gb, totalGB * gb, { ...defaultUploadLimits, ...limits });

  //An upload may take a quarter of the space above the reserve
  test.eqPartial({ state: "ok", availableBytes: 48 * gb, maxUploadBytes: 12 * gb }, getStatus(50, 100));
  test.eqPartial({ state: "ok", maxUploadBytes: 2 * gb }, getStatus(10, 100));
  test.eqPartial({ state: "warning", maxUploadBytes: 768 * mb }, getStatus(5, 100));
  test.eqPartial({ state: "warning", maxUploadBytes: 256 * mb }, getStatus(3, 100));
  test.eqPartial({ state: "blocked", maxUploadBytes: 0 }, getStatus(2, 100));
  test.eqPartial({ state: "blocked", availableBytes: 0, maxUploadBytes: 0 }, getStatus(1, 100));

  //The percentages take over on a large disk
  test.eqPartial({ state: "ok", maxUploadBytes: 20 * gb }, getStatus(100, 1000));
  test.eqPartial({ state: "warning" }, getStatus(99, 1000));
  test.eqPartial({ state: "blocked" }, getStatus(20, 1000));

  //Limits of 0 are switched off
  test.eqPartial({ state: "ok", maxUploadBytes: 256 * mb }, getStatus(1, 100, { warnFreePercent: 0, warnFreeGB: 0, reservePercent: 0, reserveGB: 0 }));
}

function testUploadDiskIssues() {
  const gb = 1024 * 1024 * 1024;
  const getIssues = (freeGB: number, totalGB: number, limits = {}) => getUploadDiskIssues(calculateUploadDiskStatus(freeGB * gb, totalGB * gb, { ...defaultUploadLimits, ...limits }));

  test.eq([], getIssues(500, 1000));
  test.eqPartial([{ type: "platform:uploads.diskspace.warning", isCritical: false, messageText: /^Only 5.0 GB \(5.0%\) .*larger than 768 MB are refused.*less than 2 GB or 2% is free$/ }], getIssues(5, 100));
  test.eqPartial([{ type: "platform:uploads.diskspace.blocked", isCritical: true, messageText: /All uploads are refused.*until more than 2 GB and 2% is free$/ }], getIssues(1, 1000));

  //The free space is rounded down, so it never seems to reach a limit it is below. Limits of 0 are not mentioned
  test.eqPartial([{ messageText: /^Only 1.9 GB \(9.9%\) .*until more than 2 GB is free$/ }], getIssues(1.99, 20, { reservePercent: 0 }));
  test.eqPartial([{ messageText: /by sysops\.$/ }], getIssues(5, 100, { reservePercent: 0, reserveGB: 0 }));
}

async function testDataURLAsFile() {
  const base64file = getDataURLAsFile("data:Text/Plain;charset=utf-8;base64,SGVsbG8gd29ybGQ=");
  test.eq("file", base64file.name);
  test.eq("text/plain", base64file.type);
  test.eq("Hello world", await base64file.text());

  //Percent-encoded data isn't necessarily valid UTF-8
  const percentfile = getDataURLAsFile("data:image/x-test,%80%FFA%20b", { fileName: "image" });
  test.eq("image", percentfile.name);
  test.eq("image/x-test", percentfile.type);
  test.eq([0x80, 0xFF, 0x41, 0x20, 0x62], [...new Uint8Array(await percentfile.arrayBuffer())]);

  test.eq("", getDataURLAsFile("data:,").type);
  test.eq(0, getDataURLAsFile("data:,").size);

  test.throws(/Invalid data: URL/, () => getDataURLAsFile("https://example.net/"));
  test.throws(/Invalid data: URL/, () => getDataURLAsFile("data:text/plain"));

  test.eq(11, getDataURLAsFile("data:text/plain;base64,SGVsbG8gd29ybGQ=", { maxSize: 11 }).size);
  test.throws(/too large/, () => getDataURLAsFile("data:text/plain;base64,SGVsbG8gd29ybGQ=", { maxSize: 10 }));
  test.eq(3, getDataURLAsFile("data:text/plain,%41%42%43", { maxSize: 3 }).size);
  test.throws(/too large/, () => getDataURLAsFile("data:text/plain,%41%42%43", { maxSize: 2 }));

  //Percent-escaped base64 is longer than plain base64, but the decoded size is what counts
  const escapedbase64 = "data:text/plain;base64," + btoa("Hello world!").replace(/./g, c => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"));
  test.eq("Hello world!", await getDataURLAsFile(escapedbase64, { maxSize: 12 }).text());
  test.throws(/too large/, () => getDataURLAsFile(escapedbase64, { maxSize: 11 }));
  test.eq("Hello world", await getDataURLAsFile("data:text/plain;base64,SGVsbG8gd29ybGQ%3D", { maxSize: 11 }).text());
}

test.runTests(
  [
    testDataURLAsFile,
    testSessionStorage,
    testUpload,
    testUploadHSCompat,
    testUploadManifestValidation,
    testUploadDiskStatus,
    testUploadDiskLimits,
    testUploadDiskIssues
  ]);
