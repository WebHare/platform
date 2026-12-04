import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { beginWork, db } from "@webhare/whdb";
import { selectFSWHFSPath } from "@webhare/whdb/src/functions";
import { translationsMutex } from "@webhare/whfs";
import { checkTranslations, type TranslationIssue } from "@webhare/whfs/src/translations";

async function getPaths(ids: Iterable<number>): Promise<Map<number, string>> {
  const idList = [...new Set(ids)];
  if (!idList.length)
    return new Map;
  const rows = await db<PlatformDB>().selectFrom("system.fs_objects").select(["id", selectFSWHFSPath().as("whfsPath")]).where("id", "in", idList).execute();
  return new Map(rows.map(row => [row.id, row.whfsPath]));
}

/** Run checkTranslations and report the result: groups that need a decision (members with the same language) or a fix
 * (both folders and files) on stderr, the rest on stdout
 * @param options - fix: split the groups with both folders and files, and clear the translation groups that don't do
 *   anything
 * @returns true if no translation group has members with the same language or (after fixing) both folders and files
 */
export async function runCheckTranslations(options: { fix?: boolean; json?: boolean }): Promise<boolean> {
  let issues: TranslationIssue[];
  if (options.fix) {
    await using work = await beginWork({ mutex: translationsMutex });
    issues = await checkTranslations({ fix: true });
    await work.commit();
  } else
    issues = await checkTranslations();

  if (options.json) {
    console.log(JSON.stringify(issues, null, 2));
  } else {
    const paths = await getPaths(issues.flatMap(issue => [...issue.ids, ...issue.kept ? [issue.kept] : []]));
    const describe = (id: number) => `#${id} '${paths.get(id) ?? "(deleted)"}'`;
    for (const issue of issues) {
      if (issue.type === "mixedKinds") {
        if (issue.fixed)
          console.log(`Split translation group '${issue.group}': ${issue.newGroup ? `the files got translation group '${issue.newGroup}'` : "cleared the translation group of the file"} ${issue.ids.map(describe).join(", ")}`);
        else
          console.error(`Translation group '${issue.group}' has both folders and files, the files can't be translations of the folders: ${issue.ids.map(describe).join(", ")}. Run 'wh whfs check-translations --fix' to split it`);
      } else if (issue.type === "duplicateLang")
        console.error(`Translation group '${issue.group}' has more than one member with language '${issue.lang}': ${describe(issue.kept!)} is used, ignored: ${issue.ids.map(describe).join(", ")}`);
      else
        console.log(`${issue.fixed ? "Cleared" : "Unused"} translation group '${issue.group}' of ${issue.ids.map(describe).join(", ")}: ${issue.type === "alone" ? "no other object has it" : "no site language"}`);
    }
  }

  const duplicates = issues.filter(issue => issue.type === "duplicateLang");
  if (duplicates.length && !options.json)
    console.error(`${duplicates.length} translation group${duplicates.length > 1 ? "s have" : " has"} more than one member with the same language. Choose the translation for that language in the object properties of one of the members`);
  return duplicates.length === 0 && !issues.some(issue => issue.type === "mixedKinds" && !issue.fixed);
}
