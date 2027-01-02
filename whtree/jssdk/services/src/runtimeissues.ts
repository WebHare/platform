import { stringify, toSnakeCase } from "@webhare/std";
import type { CheckResult } from "@mod-platform/js/checks/checkapi";
import type { BridgeEventData } from "@mod-system/js/internal/whmanager/bridge";
import { broadcast, subscribe } from "./backendevents";
import { logError } from "./logging";

export type RuntimeIssue = CheckResult & {
  /** Close the issue if it hasn't been seen for this many days. Defaults to 30 */
  expireAfterDays?: number;
};

/** An issue as broadcasted to the platform:runtimeissues service by both TypeScript and HareScript */
export type RuntimeIssueReport = {
  type: string;
  metadata: BridgeEventData;
  message_text: string;
  message_tid: { tid: string; params: string[] } | null;
  jump_to: BridgeEventData;
  scopes: string[];
  is_critical: boolean;
  /** 0 to use the default */
  expire_after_days: number;
};

/* Limits on the reports sent by this process. Keep in sync with mod::system/lib/internal/checks/runtimeissues.whlib */

/** Send the same issue at most once per this interval (ms) */
const repeatInterval = 10 * 60_000;
/** Send at most this many reports per minute, for all issues together */
const maxPerMinute = 60;
/** Remember at most this many issues */
const maxTracked = 1000;

const lastSent = new Map<string, number>();
let windowStart = 0, sentInWindow = 0;
let subscribed = false;

/** Returns the identity of an issue */
export function getRuntimeIssueKey(issue: { type: string; metadata?: object | null }): string {
  return stringify({ type: issue.type, metadata: issue.metadata ?? null }, { stable: true, typed: true });
}

function maySend(key: string): boolean {
  if (!subscribed) {
    subscribed = true;
    //An issue was dismissed or expired: let the next report through immediately so it's reopened
    subscribe("platform:runtimeissueclosed", () => lastSent.clear()).catch(() => { subscribed = false; });
  }

  const now = Date.now();
  const last = lastSent.get(key);
  if (last !== undefined && now - last < repeatInterval)
    return false; //repeats don't count towards the shared limit

  if (now - windowStart >= 60_000) {
    windowStart = now;
    sentInWindow = 0;
  }
  if (sentInWindow >= maxPerMinute)
    return false; //not remembered, so it can still be sent in the next minute

  ++sentInWindow;
  lastSent.delete(key); //re-adding moves it to the end, so the first key is always the oldest
  lastSent.set(key, now);
  if (lastSent.size > maxTracked)
    lastSent.delete(lastSent.keys().next().value!);
  return true;
}

/** Report a problem discovered at runtime, for problems that periodic checks can't find. It's shown in the dashboard and by
 * `wh check` until it's dismissed or hasn't been seen for a while.
 *
 * Returns immediately, never throws and ignores any open work: the report survives a rollback. It's cheap enough to call every
 * time the problem occurs, repeated reports are dropped.
 * @param issue - The issue. `type` and `metadata` identify it: never put anything in there that's unique to a request or can be
 * chosen by a visitor, such as URLs, IP addresses or timestamps.
 */
export function reportRuntimeIssue(issue: RuntimeIssue): void {
  try {
    if (!maySend(getRuntimeIssueKey(issue)))
      return;

    //Checked after the limits, so this error is limited too
    const messageText = "messageText" in issue ? issue.messageText : "";
    const messageTid = "messageTid" in issue ? { tid: issue.messageTid.tid, params: issue.messageTid.params ?? [] } : null;
    if (!/^[^:]+:./.test(issue.type) || (!messageText && !messageTid?.tid))
      throw new Error(`Runtime issue '${issue.type}' needs a module scoped type and a message`);

    broadcast("platform:runtimeissue", {
      type: issue.type,
      metadata: issue.metadata ? toSnakeCase(issue.metadata) as BridgeEventData : null,
      message_text: messageText,
      message_tid: messageTid,
      jump_to: issue.jumpTo ? toSnakeCase(issue.jumpTo) as BridgeEventData : null,
      scopes: issue.scopes ?? [],
      is_critical: issue.isCritical ?? false,
      expire_after_days: issue.expireAfterDays ?? 0
    });
  } catch (e) {
    try {
      logError(e as Error);
    } catch { //there's nothing left to report it to
    }
  }
}
