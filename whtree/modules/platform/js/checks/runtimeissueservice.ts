/* Receives the issues reported by reportRuntimeIssue (TypeScript) and ReportRuntimeIssue (HareScript) in any process and stores them */

import { debugFlags } from "@webhare/env";
import { BackendServiceConnection, broadcast, logError, subscribe, type BackendEventSubscription, type BackendServiceController, type ServiceControllerFactoryFunction } from "@webhare/services";
import { fenceEvents } from "@webhare/services/src/backendevents";
import { CodeContext } from "@webhare/services/src/codecontexts";
import { getRuntimeIssueKey, type RuntimeIssueReport } from "@webhare/services/src/runtimeissues";
import { toCamelCase } from "@webhare/std";
import { storeRuntimeIssues, type StorableRuntimeIssue } from "./runtimeissuestore";

/** Wait this long (ms) after the first report so reports are stored together */
const groupInterval = 2_000;
/** Keep at most this many issues in memory */
const maxPending = 1000;
/** Delay (ms) before retrying if the database is readonly or storing failed, doubled after every attempt */
const minRetryInterval = 30_000;
const maxRetryInterval = 5 * 60_000;
/** Drop an issue if storing it failed this many times */
const maxAttempts = 5;

type PendingIssue = {
  report: StorableRuntimeIssue;
  failures: number;
};

async function storeReports(reports: Array<PendingIssue["report"]>) {
  await using context = new CodeContext("platform:runtimeissues.store");
  await context.run(() => storeRuntimeIssues(reports));
}

class RuntimeIssuesController implements BackendServiceController {
  private readonly pending = new Map<string, PendingIssue>();
  private subscription?: BackendEventSubscription;
  private timer?: NodeJS.Timeout;
  private retryInterval = minRetryInterval;
  private storing = Promise.resolve();

  async start() {
    this.subscription = await subscribe("platform:runtimeissue", events => {
      for (const event of events)
        this.gotReport(event.data);
    });
    //Reports sent while we weren't running are lost. Let the reporters forget about them so the next ones get through
    broadcast("platform:runtimeissueclosed");
  }

  private gotReport(report: RuntimeIssueReport) {
    const key = getRuntimeIssueKey(report);
    if (!this.pending.has(key) && this.pending.size >= maxPending)
      return;

    //Both languages broadcast their reports in snake_case, but we store camelCase
    const issue = { ...toCamelCase(report) as StorableRuntimeIssue, lastSeen: Temporal.Instant.fromEpochMilliseconds(Date.now()) };
    this.pending.set(key, { report: issue, failures: this.pending.get(key)?.failures ?? 0 });
    this.schedule(groupInterval);
  }

  private schedule(delay: number) {
    this.timer ??= setTimeout(() => void this.flush(), delay);
  }

  /** Store everything we've received so far */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    return this.storing = this.storing.then(() => this.storePending());
  }

  private async storePending() {
    if (!this.pending.size)
      return;

    if (debugFlags["db-readonly"]) { //keep the issues until we can write again
      this.scheduleRetry();
      return;
    }

    const issues = new Map(this.pending);
    this.pending.clear();
    try {
      await storeReports([...issues.values()].map(issue => issue.report));
    } catch {
      //Store them one by one, so an invalid report doesn't affect the others
      let failed = false;
      for (const [key, issue] of issues)
        try {
          await storeReports([issue.report]);
        } catch (e) {
          if (++issue.failures >= maxAttempts) {
            logError(e as Error);
            continue;
          }
          failed = true;
          if (!this.pending.has(key)) //otherwise it was reported again in the meantime
            this.pending.set(key, issue);
        }

      if (failed) {
        this.scheduleRetry();
        return;
      }
    }
    this.retryInterval = minRetryInterval;
  }

  private scheduleRetry() {
    clearTimeout(this.timer); //it may have been set by a report received while we were storing
    this.timer = undefined;
    this.schedule(this.retryInterval);
    this.retryInterval = Math.min(this.retryInterval * 2, maxRetryInterval);
  }

  async createClient() {
    return new RuntimeIssuesClient(this);
  }

  close() {
    this.subscription?.[Symbol.dispose]();
    void this.flush();
  }
}

class RuntimeIssuesClient extends BackendServiceConnection {
  readonly #controller: RuntimeIssuesController;

  constructor(controller: RuntimeIssuesController) {
    super();
    this.#controller = controller;
  }

  /** Store everything that was reported before this call. The caller must use fenceEvents first if it reported the issues itself */
  async flush(): Promise<void> {
    await fenceEvents(); //the reports may take another route than this call, so wait for them
    await this.#controller.flush();
  }
}

export async function createRuntimeIssuesManager() {
  const controller = new RuntimeIssuesController;
  await controller.start();
  return controller;
}

createRuntimeIssuesManager satisfies ServiceControllerFactoryFunction;
export type { RuntimeIssuesClient };
