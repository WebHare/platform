import { runInWork } from "@webhare/whdb";
import { sleep } from "@webhare/std";
import { republishFiles } from "@webhare/whfs/src/publication";

/** Schedule the republishes found by the output analyzer. Never waits for a lock held by another transaction (eg. a
    WHFS import updating the same files in a different order), so it can't deadlock with it: files that are locked are
    retried after the other transaction had some time to commit
    @param fileIds Ids of the files to republish */
export async function scheduleAnalyzerRepublishes(fileIds: number[]): Promise<void> {
  let pending = fileIds;
  for (let attempt = 0; pending.length; ++attempt) {
    if (attempt)
      await sleep(Math.min(1000, 25 * 2 ** attempt));
    const toSchedule = pending;
    pending = await runInWork(() => republishFiles(toSchedule, { skipLocked: true, alwaysNotify: true }));
  }
}
