/* Storage of runtime issues: check issues reported by reportRuntimeIssue/ReportRuntimeIssue when a problem occurs, instead of by
   a check that runs periodically. They're stored without a checkTask as no check can tell whether they're resolved. They close
   when they haven't been seen for a while or are dismissed in the dashboard.

   The platform:runtimeissues backend service (runtimeissueservice.ts) receives the reports */

import type { CheckResult } from "@webhare/services";
import { addDuration } from "@webhare/std";
import { broadcastOnCommit, runInWork } from "@webhare/whdb";
import { getConfigSchema, getIssueKey, getStorableNow, listStoredIssues, normalizeIssue, stopIssue, storeIssue, type NormalizedIssue } from "./issuestore";

/** A reported issue */
export type StorableRuntimeIssue = CheckResult & {
  /** Close the issue if it's not seen for this many days. Defaults to 30 */
  expireAfterDays?: number;
  /** When the issue was last seen. Defaults to now */
  lastSeen?: Temporal.Instant;
};

/** updateCheckStatus uses the same prefix, followed by its (nonempty) task name */
const storeLock = { mutex: "system:updatechecks.", __skipNameCheck: true };

/** Close issues that weren't seen for this many days, unless the report specifies expireAfterDays */
const defaultExpireDays = 30;

/** Accept at most this many open issues per type, in case eg. metadata contains a value that's different for every report */
const maxOpenPerType = 25;

/** Reported when there are too many open issues of a type */
const overflowType = "platform:runtimeissues.overflow";

/** An open issue that's seen again and didn't change is updated at most once per this interval (ms) */
const updateInterval = 60 * 60_000;

async function storeRuntimeIssue(issue: NormalizedIssue, expireAfterDays: number, lastSeen: Temporal.Instant, now: Temporal.Instant): Promise<void> {
  const known = await listStoredIssues("", issue.type);
  const key = getIssueKey(issue);
  const current = known.find(stored => getIssueKey(stored) === key);

  if (!current || current.wrdClosed) {
    if (current?.wrdClosed && Temporal.Instant.compare(lastSeen, current.wrdClosed) <= 0)
      return; //It was dismissed after this report

    if (issue.type !== overflowType && known.filter(stored => !stored.wrdClosed).length >= maxOpenPerType) {
      const overflow = normalizeIssue({
        type: overflowType,
        metadata: { type: issue.type },
        messageText: `There are more than ${maxOpenPerType} different open issues of type '${issue.type}', ignoring any others`
      });
      await storeRuntimeIssue(overflow, defaultExpireDays, lastSeen, now);
      return;
    }
  }

  const dates = { lastSeen, expires: addDuration(lastSeen, { days: expireAfterDays }) };
  if (await storeIssue(current, issue, "", now, dates) || !current)
    return;

  const stored = await getConfigSchema().getFields("serverCheck", current.wrdId, ["lastSeen", "expires"]);
  const needsUpdate = (from: Temporal.Instant | null, to: Temporal.Instant) => !from || to.epochMilliseconds - from.epochMilliseconds >= updateInterval;
  if (needsUpdate(stored.lastSeen, dates.lastSeen) || needsUpdate(stored.expires, dates.expires))
    await getConfigSchema().update("serverCheck", current.wrdId, dates);
}

/** Store reported runtime issues. Opens and commits its own work
    @param reports - Reported issues
*/
export async function storeRuntimeIssues(reports: StorableRuntimeIssue[]): Promise<void> {
  const issues = reports.map(report => ({ issue: normalizeIssue(report), report }));
  for (const { issue } of issues)
    if (!issue.messageText)
      throw new Error(`Runtime issue '${issue.type}' is missing a message text`);

  await runInWork(async () => {
    const now = getStorableNow();
    for (const { issue, report } of issues) {
      const expireAfterDays = report.expireAfterDays && report.expireAfterDays > 0 ? report.expireAfterDays : defaultExpireDays;
      await storeRuntimeIssue(issue, expireAfterDays, report.lastSeen ?? now, now);
    }
  }, storeLock);
}

/** Close the runtime issues that haven't been seen for too long. Opens and commits its own work */
export async function closeExpiredRuntimeIssues(): Promise<void> {
  await runInWork(async () => {
    const now = getStorableNow();
    const expired = await getConfigSchema().query("serverCheck")
      .select("wrdId")
      .where("checkTask", "=", "")
      .where("expires", "!=", null)
      .where("expires", "<=", now)
      .execute();

    for (const issueId of expired)
      await stopIssue(issueId, now);
    if (expired.length)
      broadcastOnCommit("platform:runtimeissueclosed");
  }, storeLock);
}

/** Dismiss a runtime issue: close it until it's reported again. Requires open work
    @param issueId - Issue to dismiss. Throws if the issue is managed by a check, as that would immediately reopen it
    @param options - comment: Comment to add to the history. whUser: User dismissing the issue, as returned by GetUserDataForLogging
    @returns False if the issue was already closed
*/
export async function dismissIssue(issueId: number, options?: { comment?: string; whUser?: object | null }): Promise<boolean> {
  const configSchema = getConfigSchema();
  const issue = await configSchema.getFields("serverCheck", issueId, ["checkTask", "wrdClosed"], { historyMode: "all", allowMissing: true });
  if (!issue)
    throw new Error(`No such issue #${issueId}`);
  if (issue.checkTask)
    throw new Error(`Issue #${issueId} is managed by check '${issue.checkTask}' and can't be dismissed`);
  if (issue.wrdClosed)
    return false;

  const now = getStorableNow();
  await configSchema.update("serverCheck", issueId, { wrdClosed: now, snoozedUntil: null });
  await configSchema.insert("serverCheckHistory", {
    wrdLeftEntity: issueId,
    event: "dismiss",
    comment: options?.comment ?? "",
    whUser: options?.whUser ?? null,
    wrdCreated: now
  });

  broadcastOnCommit("platform:runtimeissueclosed");
  return true;
}
