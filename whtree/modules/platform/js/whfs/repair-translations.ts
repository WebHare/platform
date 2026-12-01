import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { beginWork, db } from "@webhare/whdb";
import { selectFSWHFSPath } from "@webhare/whdb/src/functions";
import { repairTranslations, translationsMutex, type RepairTranslationsResult } from "@webhare/whfs";
import { findTranslationsToRepair } from "@webhare/whfs/src/translations";

async function getPaths(ids: Iterable<number>): Promise<Map<number, string>> {
  const idList = [...new Set(ids)];
  if (!idList.length)
    return new Map;
  const rows = await db<PlatformDB>().selectFrom("system.fs_objects").select(["id", selectFSWHFSPath().as("whfsPath")]).where("id", "in", idList).execute();
  return new Map(rows.map(row => [row.id, row.whfsPath]));
}

/** Run repairTranslations and report the result: updated objects on stdout, issues on stderr
 * @returns true if no unresolved conflicts remain
*/
export async function runRepairTranslations(options: { force?: boolean; dryRun?: boolean; ids?: number[]; json?: boolean }): Promise<boolean> {
  //A full scan reads every object with translations. Do that outside a transaction, and only repair what needs it
  const ids = options.ids ?? await findTranslationsToRepair();
  let result: RepairTranslationsResult = { updated: [], conflicts: [] };
  if (ids.length) {
    await using work = await beginWork({ mutex: translationsMutex });
    result = await repairTranslations({ force: options.force, ids });
    if (!options.dryRun)
      await work.commit();
    //otherwise disposing the work rolls it back
  }

  const unresolved = result.conflicts.filter(conflict => !conflict.resolution);
  const paths = await getPaths([
    ...result.updated.flatMap(update => [update.id, ...update.before.map(ref => ref.id ?? 0), ...update.after.map(ref => ref.id)]),
    ...result.conflicts.flatMap(conflict => conflict.group)
  ]);
  const describe = (id: number) => `#${id} '${paths.get(id) ?? "(deleted)"}'`;
  const formatRefs = (refs: Array<{ lang: string; id: number | null }>) => refs.length ? refs.map(ref => `${ref.lang}: ${ref.id ? describe(ref.id) : "(deleted)"}`).join(", ") : "(none)";

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const update of result.updated)
      console.log(`${options.dryRun ? "Would update" : "Updated"} ${describe(update.id)}: ${formatRefs(update.before)} -> ${formatRefs(update.after)}`);
  }

  for (const conflict of result.conflicts) {
    console.error(`${conflict.resolution ? "Resolved" : "Conflict"}: ${conflict.message}`);
    if (conflict.resolution)
      console.error(`  ${conflict.resolution}`);
    console.error(`  Group: ${conflict.group.map(describe).join(", ")}`);
  }
  if (unresolved.length)
    console.error(`${unresolved.length} conflict${unresolved.length > 1 ? "s need" : " needs"} manual intervention, or rerun with --force to resolve them using fixed rules`);

  return unresolved.length === 0;
}
