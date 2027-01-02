import { loadlib } from "@webhare/harescript";
import { broadcast, openBackendService, reportRuntimeIssue } from "@webhare/services";
import { dismissIssue, storeRuntimeIssues } from "@mod-platform/js/checks/runtimeissuestore";
import { snoozeIssue, updateCheckStatus } from "@mod-platform/js/checks/issuestore";
import { fenceEvents } from "@webhare/services/src/backendevents";
import { scheduleTimedTask } from "@webhare/tasks";
import * as test from "@webhare/test";
import { beginWork, commitWork, rollbackWork, runInWork } from "@webhare/whdb";
import { wrd } from "@webhare/wrd";

const checksLib = loadlib("mod::system/lib/checks.whlib");
const day = 86400_000;

type Issue = Awaited<ReturnType<typeof listIssues>>[number];

/** List the runtime issues whose type matches the filter, oldest first */
async function listIssues(filter: (type: string) => boolean = type => type.startsWith("webhare_testsuite:")) {
  const rows = (await wrd("system:config").query("serverCheck").historyMode("all").select(
    ["type", "wrdId", "messageText", "metadata", "wrdClosed", "snoozedUntil", "lastSeen", "expires", "checkTask"]).
    where("checkTask", "=", "").execute()).filter(row => filter(row.type));
  const history = await wrd("system:config").query("serverCheckHistory").select(["wrdLeftEntity", "wrdId", "event", "comment", "messageText"]).
    where("wrdLeftEntity", "in", rows.map(row => row.wrdId)).execute();

  return rows.toSorted((lhs, rhs) => lhs.wrdId - rhs.wrdId).map(row => ({
    ...row,
    history: history.filter(item => item.wrdLeftEntity === row.wrdId).toSorted((lhs, rhs) => lhs.wrdId - rhs.wrdId)
  }));
}

/** List the issues the platform reported about something of this testsuite */
async function listPlatformIssues(type: string) {
  return (await listIssues(_ => _ === type)).filter(issue => Object.values(issue.metadata as object).some(value => String(value).startsWith("webhare_testsuite:")));
}

function getEvents(issue: Issue) {
  return issue.history.map(item => item.event);
}

/** Wait until everything that's been reported is stored */
async function flushReports() {
  using service = await openBackendService("platform:runtimeissues");
  await fenceEvents();
  await service.flush();
}

/** Make the reporters forget what they've sent, as if their repeat interval has passed */
async function resetLimits() {
  broadcast("platform:runtimeissueclosed");
  await fenceEvents();
}

async function cleanup() {
  await flushReports();
  await runInWork(async () => {
    for (const row of [
      ...await listIssues(),
      ...await listPlatformIssues("platform:runtimeissues.overflow"),
      ...await listPlatformIssues("platform:crypto.legacydecrypt"),
      ...await listPlatformIssues("platform:captcha.configuration")
    ])
      await wrd("system:config").delete("serverCheck", row.wrdId);
  });
  await resetLimits();
}

function makeStoredReport(type: string, lastSeen: Date, more?: { metadata?: object; expireAfterDays?: number; messageText?: string }) {
  return { type, metadata: null, messageText: "Test issue", lastSeen: Temporal.Instant.fromEpochMilliseconds(lastSeen.getTime()), ...more };
}

async function testReporting() {
  const start = Date.now();
  for (let i = 0; i < 5; ++i) {
    reportRuntimeIssue({ type: "webhare_testsuite:ts", metadata: { subKey: "a" }, messageText: "From TypeScript" });
    await checksLib.ReportRuntimeIssue({ type: "webhare_testsuite:hs", message_text: "From HareScript", is_critical: true, expire_after_days: 90 });
  }
  //The same issue from the other language must be recognized as such
  await checksLib.ReportRuntimeIssue({ type: "webhare_testsuite:ts", metadata: { sub_key: "a" }, message_text: "From TypeScript" });
  reportRuntimeIssue({ type: "webhare_testsuite:ts", metadata: { subKey: "b" }, messageText: "From TypeScript" });
  await flushReports();

  const issues = await listIssues();
  test.eqPartial([
    { type: "webhare_testsuite:ts", metadata: { subKey: "a" }, messageText: "From TypeScript", wrdClosed: null },
    { type: "webhare_testsuite:hs", metadata: null, messageText: "From HareScript", wrdClosed: null },
    { type: "webhare_testsuite:ts", metadata: { subKey: "b" }, messageText: "From TypeScript", wrdClosed: null },
  ], issues);

  for (const issue of issues) {
    test.eq(["start"], getEvents(issue));
    test.assert(issue.lastSeen!.epochMilliseconds >= start && issue.lastSeen!.epochMilliseconds <= Date.now());
    const expireDays = (issue.expires!.epochMilliseconds - issue.lastSeen!.epochMilliseconds) / day;
    test.eq(issue.type === "webhare_testsuite:hs" ? 90 : 30, expireDays);
  }

  //They're listed with the issues found by checks, which is what the dashboard and `wh check` show
  const current = await checksLib.GetCurrentCheckIssues() as Array<{ type?: string; is_critical: boolean }>;
  test.eq([true], current.filter(issue => issue.type === "webhare_testsuite:hs").map(issue => issue.is_critical));

  //A repeated report that says something else updates the issue
  await resetLimits();
  reportRuntimeIssue({ type: "webhare_testsuite:ts", metadata: { subKey: "a" }, messageText: "Something changed" });
  await flushReports();
  const changed = (await listIssues())[0];
  test.eqPartial({ messageText: "Something changed", wrdClosed: null }, changed);
  test.eq(["start", "change"], getEvents(changed));
}

async function testRollback() {
  await beginWork();
  reportRuntimeIssue({ type: "webhare_testsuite:rollback_ts", messageText: "Reported during work" });
  await checksLib.ReportRuntimeIssue({ type: "webhare_testsuite:rollback_hs", message_text: "Reported during work" });
  await rollbackWork();
  await flushReports();
  test.eq(["webhare_testsuite:rollback_hs", "webhare_testsuite:rollback_ts"], (await listIssues(type => type.startsWith("webhare_testsuite:rollback_"))).map(issue => issue.type).sort());
}

async function testDismiss() {
  const type = "webhare_testsuite:dismiss";
  const getIssue = async () => {
    await flushReports();
    const issues = await listIssues(_ => _ === type);
    test.eq(1, issues.length);
    return issues[0];
  };

  reportRuntimeIssue({ type, messageText: "Dismiss me" });
  const issue = await getIssue();

  await beginWork();
  await snoozeIssue(issue.wrdId, new Date(Date.now() + day), { comment: "Not now" });
  test.eq(true, await dismissIssue(issue.wrdId, { comment: "Solved it" }));
  await commitWork();

  const dismissed = await getIssue();
  test.assert(dismissed.wrdClosed);
  test.eq(null, dismissed.snoozedUntil);
  test.eq(["start", "snooze", "dismiss"], getEvents(dismissed));
  test.eq("Solved it", dismissed.history[2].comment);

  //A report from before the dismissal that's processed late doesn't reopen the issue
  await storeRuntimeIssues([makeStoredReport(type, new Date(dismissed.wrdClosed.epochMilliseconds - 1000))]);
  test.assert((await getIssue()).wrdClosed);
  test.eq(false, await runInWork(() => dismissIssue(issue.wrdId)));

  //The next report reopens it immediately, even though we've just reported it
  await fenceEvents();
  reportRuntimeIssue({ type, messageText: "Dismiss me" });
  const reopened = await getIssue();
  test.eq(null, reopened.wrdClosed);
  test.eq(issue.wrdId, reopened.wrdId);
  test.eq(["start", "snooze", "dismiss", "start"], getEvents(reopened));

  //Same when reported by HareScript
  await checksLib.ReportRuntimeIssue({ type, message_text: "Dismiss me" });
  await runInWork(() => checksLib.DismissIssue(issue.wrdId)); //HareScript version
  await fenceEvents();
  await checksLib.ReportRuntimeIssue({ type, message_text: "Dismiss me" });
  test.eq(["start", "snooze", "dismiss", "start", "dismiss", "start"], getEvents(await getIssue()));

  //Issues managed by a check can't be dismissed
  await updateCheckStatus("webhare_testsuite:runtimeissues", [{ type: "webhare_testsuite:managed", messageText: "Managed by a check" }]);
  const [managed] = await wrd("system:config").query("serverCheck").select(["wrdId"]).where("checkTask", "=", "webhare_testsuite:runtimeissues").execute();
  await beginWork();
  await test.throws(/managed by check 'webhare_testsuite:runtimeissues'/, () => dismissIssue(managed.wrdId));
  await test.throws(/No such issue #/, () => dismissIssue(999999999));
  await rollbackWork();
  await updateCheckStatus("webhare_testsuite:runtimeissues", []);
}

async function testExpiry() {
  const now = Date.now();
  await storeRuntimeIssues([
    makeStoredReport("webhare_testsuite:expiry_old", new Date(now - 31 * day)),
    makeStoredReport("webhare_testsuite:expiry_recent", new Date(now - 29 * day)),
    makeStoredReport("webhare_testsuite:expiry_long", new Date(now - 31 * day), { expireAfterDays: 90 }),
    makeStoredReport("webhare_testsuite:expiry_invalid", new Date(now), { expireAfterDays: -5 }), //uses the default
  ]);

  //The interval checks close expired issues, but leave other runtime issues alone
  const task = await runInWork(() => scheduleTimedTask("system:intervalchecks"));
  await task.taskDone;
  test.eqPartial([
    { type: "webhare_testsuite:expiry_old", wrdClosed: (_: unknown) => _ !== null },
    { type: "webhare_testsuite:expiry_recent", wrdClosed: null },
    { type: "webhare_testsuite:expiry_long", wrdClosed: null },
    { type: "webhare_testsuite:expiry_invalid", wrdClosed: null },
  ], await listIssues(type => type.startsWith("webhare_testsuite:expiry_")));

  //Seeing an open issue again postpones its expiry without adding to its history
  await storeRuntimeIssues([makeStoredReport("webhare_testsuite:expiry_recent", new Date(now))]);
  const [recent] = await listIssues(type => type === "webhare_testsuite:expiry_recent");
  test.eq(now, recent.lastSeen!.epochMilliseconds);
  test.eq(now + 30 * day, recent.expires!.epochMilliseconds);
  test.eq(["start"], getEvents(recent));

  //..but not for every report
  await storeRuntimeIssues([makeStoredReport("webhare_testsuite:expiry_recent", new Date(now + 1000))]);
  test.eq(now, (await listIssues(type => type === "webhare_testsuite:expiry_recent"))[0].lastSeen!.epochMilliseconds);

  const [old] = await listIssues(type => type === "webhare_testsuite:expiry_old");
  test.eq(["start", "stop"], getEvents(old));
}

async function testMessages() {
  //Repeating a translated message isn't a change, with or without parameters
  const tid = "system:tolliumapps.dashboard.platform.noerrors";
  for (let i = 0; i < 2; ++i) {
    await resetLimits();
    reportRuntimeIssue({ type: "webhare_testsuite:message_tid", messageTid: { tid }, jumpTo: { app: "system:dashboard", params: [] } });
    reportRuntimeIssue({ type: "webhare_testsuite:message_params", messageTid: { tid, params: ["x"] } });
    await flushReports();
  }
  for (const type of ["webhare_testsuite:message_tid", "webhare_testsuite:message_params"]) {
    const [issue] = await listIssues(_ => _ === type);
    test.eq("There are no known issues", issue.messageText);
    test.eq(["start"], getEvents(issue));
  }

  //Long messages (eg. an error from another system) are truncated
  for (let i = 0; i < 2; ++i) {
    await resetLimits();
    reportRuntimeIssue({ type: "webhare_testsuite:message_long", messageText: "€".repeat(4000) });
    await flushReports();
  }
  const [long] = await listIssues(type => type === "webhare_testsuite:message_long");
  test.eq(/^€+…$/, long.messageText);
  test.eq(["start"], getEvents(long));
}

async function testTypeLimit() {
  const type = "webhare_testsuite:limit";
  await storeRuntimeIssues(Array.from({ length: 30 }, (_, idx) => makeStoredReport(type, new Date, { metadata: { idx } })));
  test.eq(25, (await listIssues(_ => _ === type)).length);

  const overflow = await listPlatformIssues("platform:runtimeissues.overflow");
  test.eqPartial([{ metadata: { type }, wrdClosed: null }], overflow);
  test.eq(["start"], getEvents(overflow[0]));

  //Issues that were already open can still be updated
  await storeRuntimeIssues([makeStoredReport(type, new Date, { metadata: { idx: 3 }, messageText: "Changed" })]);
  test.eq(1, (await listIssues(_ => _ === type)).filter(issue => issue.messageText === "Changed").length);
}

async function testLegacyDecrypt() {
  const services = loadlib("mod::system/lib/services.whlib");
  const algorithm = "SHA-1,BLOWFISH+CBC,8";
  const scope = "webhare_testsuite:legacydecrypt";

  //Invalid data and data using the current algorithm shouldn't be reported
  test.eq("", await services.DecryptForThisServer(scope, "invalid", { fallback: "" }));
  test.eq("modern", await services.DecryptForThisServer(scope, await services.EncryptForThisServer(scope, "modern")));
  await flushReports();
  test.eq([], await listPlatformIssues("platform:crypto.legacydecrypt"));

  test.eq("legacy", await services.DecryptForThisServer(scope, await services.EncryptForThisServer(scope, "legacy", { algorithm })));
  await flushReports();
  const issues = await listPlatformIssues("platform:crypto.legacydecrypt");
  test.eqPartial([{ metadata: { scope }, wrdClosed: null }], issues);
  test.eq(90 * day, issues[0].expires!.epochMilliseconds - issues[0].lastSeen!.epochMilliseconds);
}

async function testCaptchaErrors() {
  const type = "platform:captcha.configuration";
  const friendly = loadlib("mod::platform/lib/captcha/friendly-captcha.whlib");
  const google = loadlib("mod::platform/lib/captcha/google-recaptcha.whlib");
  const friendlyProvider = { name: "friendly-captcha", apikey: "webhare_testsuite:friendly", privatekey: "secret" };
  const googleProvider = { name: "google-recaptcha", apikey: "webhare_testsuite:google", privatekey: "secret" };

  //Errors caused by visitors, and responses we don't understand
  await friendly.__CheckFriendlyCaptchaError(friendlyProvider, { success: false, error: { error_code: "response_duplicate", detail: "Used" } });
  for (const response of [null, "Bad gateway", 502, [], [{}, {}]])
    await friendly.__CheckFriendlyCaptchaError(friendlyProvider, response);
  await google.__CheckGoogleReCaptchaError(googleProvider, { success: false, "error-codes": ["timeout-or-duplicate"] });
  await google.__CheckGoogleReCaptchaError(googleProvider, { success: false });
  await flushReports();
  test.eq([], await listPlatformIssues(type));

  //Errors caused by our configuration
  await friendly.__CheckFriendlyCaptchaError(friendlyProvider, { success: false, error: { error_code: "auth_invalid", detail: "Bad key" } });
  await google.__CheckGoogleReCaptchaError(googleProvider, { success: false, "error-codes": ["invalid-input-response", "invalid-input-secret"] });
  await flushReports();
  const issues = await listPlatformIssues(type);
  test.eqPartial([
    { metadata: { provider: "friendly-captcha", siteKey: "webhare_testsuite:friendly" }, messageText: /'auth_invalid'/ },
    { metadata: { provider: "google-recaptcha", siteKey: "webhare_testsuite:google" }, messageText: /'invalid-input-secret'/ },
  ], issues);
}

test.runTests([
  cleanup,
  testReporting,
  testRollback,
  testDismiss,
  testExpiry,
  testMessages,
  testTypeLimit,
  testLegacyDecrypt,
  testCaptchaErrors
]);
