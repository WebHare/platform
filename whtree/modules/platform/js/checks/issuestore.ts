/* Storage of check issues in the system:config WRD schema. HareScript uses these functions through mod::system/lib/checks.whlib */

import { getTid } from "@webhare/gettid";
import { defaultDateTime } from "@webhare/hscompat";
import type { CheckResult } from "@webhare/services";
import { convertFlexibleInstantToDate, getUTF8Length, isDate, limitUTF8Length, stdTypeOf, stringify, type FlexibleInstant } from "@webhare/std";
import { runInWork } from "@webhare/whdb";
import { wrd } from "@webhare/wrd";

/** Maximum length (bytes) of a WRD free attribute */
const maxMessageLength = 4096;

/** An issue with all its properties set, as we store it */
export type NormalizedIssue = {
  type: string;
  metadata: object | null;
  messageText: string;
  messageTid: { tid: string; params: string[] } | null;
  isCritical: boolean;
  jumpTo: object | null;
  scopes: NonNullable<CheckResult["scopes"]>;
};

export type StoredIssue = Awaited<ReturnType<typeof listStoredIssues>>[number];

export function getConfigSchema() {
  return wrd("system:config");
}

/** Get the current time in the precision the database stores */
export function getStorableNow() {
  return Temporal.Instant.fromEpochMilliseconds(Date.now());
}

/** List the issues of a task, including closed ones
    @param task - Task managing the issues, empty for runtime issues
    @param type - Only list issues of this type
*/
export async function listStoredIssues(task: string, type?: string) {
  let query = getConfigSchema().query("serverCheck")
    .select(["wrdId", "type", "metadata", "messageText", "messageTid", "wrdClosed", "isCritical", "jumpTo"])
    .where("checkTask", "=", task)
    .historyMode("all");
  if (type !== undefined)
    query = query.where("type", "=", type);

  const issues = await query.execute();
  return issues.map(issue => ({ ...issue, metadata: normalizeJSON(issue.metadata), jumpTo: normalizeJSON(issue.jumpTo) }));
}

function limitMessage(text: string): string {
  return getUTF8Length(text) > maxMessageLength ? limitUTF8Length(text, maxMessageLength - getUTF8Length("…")) + "…" : text;
}

/** Convert values in issue metadata to what we'd get for issues stored by HareScript, so both have the same identity
    - INTEGER64s reach us as bigints, but are stored as plain numbers
    - HareScript stored DEFAULT DATETIME and MAX_DATETIME in a format we read as an invalid Date, which can't be encoded again. We
      can't tell them apart and assume DEFAULT DATETIME, so an issue HareScript stored with a MAX_DATETIME is replaced once */
function normalizeJSON<T>(value: T): T {
  function normalize(item: unknown): unknown {
    if (typeof item === "bigint")
      return Number.isSafeInteger(Number(item)) ? Number(item) : item;
    if (isDate(item))
      return isNaN(item.getTime()) ? defaultDateTime : item;
    if (Array.isArray(item))
      return item.map(normalize);
    if (stdTypeOf(item) === "object")
      return Object.fromEntries(Object.entries(item as object).map(([key, subvalue]) => [key, normalize(subvalue)]));
    return item;
  }
  return normalize(value) as T;
}

export function normalizeIssue(issue: CheckResult): NormalizedIssue {
  //HareScript always sets both messageText and messageTid
  const messageTid = "messageTid" in issue && issue.messageTid ? { tid: issue.messageTid.tid, params: issue.messageTid.params ?? [] } : null;
  const messageText = "messageText" in issue && issue.messageText || (messageTid ? getTid(messageTid.tid, messageTid.params, { langCode: "en" }) : "");
  return {
    type: issue.type,
    metadata: normalizeJSON(issue.metadata ?? null),
    messageText: limitMessage(messageText),
    messageTid,
    isCritical: issue.isCritical ?? false,
    jumpTo: normalizeJSON(issue.jumpTo ?? null),
    scopes: issue.scopes ?? []
  };
}

/** Compare values stored in JSON attributes, ignoring the order of their keys */
function isSameJSON(lhs: object | null, rhs: object | null): boolean {
  return stringify(lhs, { stable: true, typed: true }) === stringify(rhs, { stable: true, typed: true });
}

/** Get a key identifying an issue: its type and metadata */
export function getIssueKey(issue: Pick<NormalizedIssue, "type" | "metadata">): string {
  return stringify({ type: issue.type, metadata: issue.metadata }, { stable: true, typed: true });
}

/** Create, update or reopen an issue. Does nothing if it's already open and didn't change. Requires open work
    @param current - The stored version of this issue, if any
    @param issue - Issue to store
    @param task - Task managing the issue, empty for runtime issues
    @param now - Current time
    @param extraFields - Additional fields to store if the issue is created, updated or reopened
    @returns True if anything was stored
*/
export async function storeIssue(current: StoredIssue | undefined, issue: NormalizedIssue, task: string, now: Temporal.Instant, extraFields?: { lastSeen: Temporal.Instant; expires: Temporal.Instant }): Promise<boolean> {
  const isOpen = Boolean(current && !current.wrdClosed);

  //We assume something like scopes won't change without the message changing
  if (current && isOpen
    && current.messageText === issue.messageText
    && isSameJSON(current.messageTid, issue.messageTid)
    && isSameJSON(current.jumpTo, issue.jumpTo)
    && current.isCritical === issue.isCritical)
    return false;

  const configSchema = getConfigSchema();
  const fields = { ...issue, ...extraFields, checkTask: task, wrdClosed: null };

  let issueId = current?.wrdId;
  if (issueId)
    await configSchema.update("serverCheck", issueId, fields);
  else
    issueId = await configSchema.insert("serverCheck", { ...fields, wrdCreated: now });

  await configSchema.insert("serverCheckHistory", {
    wrdLeftEntity: issueId,
    event: isOpen ? "change" : "start",
    messageText: issue.messageText,
    messageTid: issue.messageTid,
    wrdCreated: now
  });
  return true;
}

/** Close an issue because it's no longer seen. Requires open work */
export async function stopIssue(issueId: number, now: Temporal.Instant): Promise<void> {
  const configSchema = getConfigSchema();
  await configSchema.update("serverCheck", issueId, { wrdClosed: now });
  await configSchema.insert("serverCheckHistory", { wrdLeftEntity: issueId, event: "stop", wrdCreated: now });
}

/** Replace the list of open issues of a task: issues that aren't in the new list are closed. Opens and commits its own work
    @param task - Task managing these issues
    @param issues - All current issues. If an issue (type and metadata) is listed more than once, only the first one is used
*/
export async function updateCheckStatus(task: string, issues: CheckResult[]): Promise<void> {
  if (!task) //an empty task identifies runtime issues
    throw new Error("UpdateCheckStatus requires a task name");

  const normalizedIssues = issues.map(normalizeIssue);
  const badIssue = normalizedIssues.findIndex(issue => !issue.messageText);
  if (badIssue >= 0)
    throw new Error(`Check #${badIssue} is missing a message_text`);

  await runInWork(async () => {
    const now = getStorableNow();
    const toClose = new Set<number>();
    const storedByKey = new Map<string, StoredIssue>();
    for (const stored of await listStoredIssues(task)) {
      const key = getIssueKey(stored);
      if (!storedByKey.has(key))
        storedByKey.set(key, stored);
      if (!stored.wrdClosed)
        toClose.add(stored.wrdId);
    }

    const seen = new Set<string>();
    for (const issue of normalizedIssues) {
      const key = getIssueKey(issue);
      if (seen.has(key))
        continue;
      seen.add(key);

      const stored = storedByKey.get(key);
      await storeIssue(stored, issue, task, now);
      if (stored)
        toClose.delete(stored.wrdId);
    }

    for (const issueId of toClose)
      await stopIssue(issueId, now);
  }, { mutex: `system:updatechecks.${task}`, __skipNameCheck: true }); //task is a module-qualified name itself, so this isn't a valid mutex name
}

/** Don't actively report an issue for a while. Requires open work
    @param issueId - Issue to snooze
    @param until - Snooze until this moment. Throws if the issue is already snoozed for longer
    @param options - comment: Comment to add to the history. whUser: User snoozing the issue, as returned by GetUserDataForLogging
*/
export async function snoozeIssue(issueId: number, until: FlexibleInstant, options?: { comment?: string; whUser?: object | null }): Promise<void> {
  const configSchema = getConfigSchema();
  const snoozedUntil = Temporal.Instant.fromEpochMilliseconds(convertFlexibleInstantToDate(until).getTime());
  const current = await configSchema.getFields("serverCheck", issueId, ["snoozedUntil"], { historyMode: "all" });
  if (current.snoozedUntil && Temporal.Instant.compare(current.snoozedUntil, snoozedUntil) > 0)
    throw new Error(`A longer snooze is already active for check issue #${issueId}`);

  await configSchema.update("serverCheck", issueId, { snoozedUntil });
  await configSchema.insert("serverCheckHistory", {
    wrdLeftEntity: issueId,
    event: "snooze",
    comment: options?.comment ?? "",
    snoozedUntil,
    whUser: options?.whUser ?? null
  });
}

/** Report a snoozed issue again. Requires open work */
export async function unsnoozeIssue(issueId: number): Promise<void> {
  //We don't really bother to log 'unsnoozing' as a history event
  const configSchema = getConfigSchema();
  const activeSnoozes = await configSchema.query("serverCheckHistory")
    .select("wrdId")
    .where("wrdLeftEntity", "=", issueId)
    .where("event", "=", "snooze")
    .where("snoozedUntil", ">=", getStorableNow())
    .execute();

  await configSchema.close("serverCheckHistory", activeSnoozes);
  await configSchema.update("serverCheck", issueId, { snoozedUntil: null });
}
