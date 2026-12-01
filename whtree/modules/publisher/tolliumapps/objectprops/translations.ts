/* Support for the Translations tab of the object properties. objectprops doesn't run under WASM yet, so CallJS can't
   share its work with the JavaScript side: applyTranslationChanges manages the work and the mutex itself, and objectprops
   calls it after its own changes were committed.
   Someone else may change a group between the check and the update, so applyTranslationChanges checks again and
   refuses if the outcome changed.
   TODO once objectprops runs under WASM, update the translations in the dialog's own work (holding the mutex). That
   removes the state where the other changes were saved but the translations couldn't be updated */

import { runInSeparateWork } from "@webhare/whdb";
import { getTranslations, openFileOrFolder, openFolder, translationsMutex, updateTranslations } from "@webhare/whfs";
import { getApplyTesterForMockedObject } from "@webhare/whfs/src/applytester";
import { getType } from "@webhare/whfs/src/describe";
import { isRecycleBinWHFSPath } from "@webhare/whfs/src/support";
import { getTranslationGroup, isValidLangCode } from "@webhare/whfs/src/translations";

/** A change to a translation: the file or folder to use for a language, or 0 to remove that language */
export interface TranslationChange {
  lang: string;
  id: number;
}

/** Get the language of an object that is still being created */
async function getNewObjectLanguage(parent: number, isFolder: boolean, type: number): Promise<string | null> {
  const typens = getType(type, isFolder ? "folderType" : "fileType")?.namespace ?? (isFolder ? "platform:foldertypes.default" as const : "platform:filetypes.unknown" as const);
  const applytester = await getApplyTesterForMockedObject(await openFolder(parent, { allowRoot: true }), isFolder, typens);
  const lang = await applytester.getSiteLanguage({ allowMissing: true });
  return lang && isValidLangCode(lang) ? lang : null;
}

/** Get what the Translations tab should show
 * @param obj - The object being edited (objectid), or for a new object: where it's created (parent) and its type
 * @param languages - The languages for which the siteprofile offers translations
 * @param uiLang - Language for the language names
 * @returns The language of the object itself ("" if unknown, the tab is then read-only) and a field per other
 *   language with its current translation (0 if none)
 */
export async function getTranslationsEditState(obj: { objectId: number; parent: number; isFolder: boolean; type: number }, languages: string[], uiLang: string) {
  const translations = obj.objectId ? await getTranslations(obj.objectId) : [];
  //Determine our language the same way updateTranslations will
  const ownLang = obj.objectId ? (await getTranslationGroup(obj.objectId)).ownLang : await getNewObjectLanguage(obj.parent, obj.isFolder, obj.type) ?? "";

  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([uiLang], { type: "language" });
  } catch {
    //invalid ui language, just show the codes
  }

  return {
    ownLang,
    //The siteprofile parser reports invalid language codes, skip them here so the dialog still opens
    fields: [...new Set(languages)].filter(lang => lang !== ownLang && isValidLangCode(lang)).map(lang => ({
      lang,
      title: names?.of(lang) ?? lang,
      id: translations.find(translation => translation.lang === lang)?.id ?? 0
    }))
  };
}

/** Check translation changes before the object properties are saved
 * @param objectId - The object being edited, 0 for a new object
 * @param changes - The changed languages
 * @param options - ownLang: the language of a new object (objectId 0), as updateTranslations will see it once it's created
 * @returns needFullAccess: the objects (with their paths) whose existing links change, which requires full access to them.
 *   Objects in the recycle bin are left out: rights on the site don't apply there, and their lists are only kept up to
 *   date for a restore.
 *   inOtherGroup: the objects that are added but already belong to another translation group, with the paths of the
 *   other members of that group. Saving joins those groups (after the user confirmed that).
 *   joinConflicts: other members of those groups that can't join, because this group already has a page in their language.
 */
export async function checkTranslationChanges(objectId: number, changes: TranslationChange[], options?: { ownLang?: string }) {
  //Look at the whole groups, including members in the recycle bin, as updateTranslations does
  const ourGroup = objectId ? await getTranslationGroup(objectId) : { ownLang: options?.ownLang ?? "", members: [] };
  const current = ourGroup.members.filter(member => member.lang);
  const needFullAccess = new Set<number>();
  const inOtherGroup: Array<{ id: number; path: string; otherPaths: string[] }> = [];
  const joinConflicts: Array<{ path: string; lang: string }> = [];

  //Our group after the changes, by language
  const after = new Map<string, number>(current.map(member => [member.lang, member.id]));
  if (ourGroup.ownLang)
    after.set(ourGroup.ownLang, objectId);
  for (const change of changes)
    if (change.id)
      after.set(change.lang, change.id);
    else
      after.delete(change.lang);

  for (const change of changes) {
    const was = current.find(member => member.lang === change.lang)?.id ?? 0;
    if (was === change.id)
      continue;
    if (was) //replacing or removing a translation
      needFullAccess.add(was);
    if (!change.id)
      continue;

    const theirGroup = (await getTranslationGroup(change.id)).members;
    if (!theirGroup.length) //not linked yet, read access is enough
      continue;

    needFullAccess.add(change.id);
    if (theirGroup.some(member => member.id === objectId)) //already in our group, just a different language
      continue;

    //Joining their group changes the links of all its members
    for (const member of theirGroup) {
      needFullAccess.add(member.id);
      if (after.has(member.lang) && after.get(member.lang) !== member.id)
        joinConflicts.push({ path: (await openFileOrFolder(member.id, { allowHistoric: true })).whfsPath, lang: member.lang });
    }
    const others = await Promise.all(theirGroup.map(member => openFileOrFolder(member.id, { allowHistoric: true }))); //members may be in the recycle bin
    inOtherGroup.push({
      id: change.id,
      path: (await openFileOrFolder(change.id)).whfsPath,
      otherPaths: others.map(other => other.whfsPath)
    });
  }

  const fullAccessObjects = await Promise.all([...needFullAccess].toSorted((a, b) => a - b).map(async id => ({ id, path: (await openFileOrFolder(id, { allowHistoric: true })).whfsPath })));
  return {
    needFullAccess: fullAccessObjects.filter(obj => !isRecycleBinWHFSPath(obj.path)),
    inOtherGroup,
    joinConflicts
  };
}

/** Apply translation changes in a separate work holding the translations mutex
 * @param objectId - The object that was edited (or created)
 * @param changes - The changed languages
 * @param options - joinGroups: join the groups of objects that already have translations (the user confirmed that).
 *   checked: the ids in needFullAccess and inOtherGroup of the checkTranslationChanges result the user's rights were
 *   checked against (and that the user confirmed). If the groups changed since then, nothing is updated
 */
export async function applyTranslationChanges(objectId: number, changes: TranslationChange[], options: { joinGroups: boolean; checked: { needFullAccess: number[]; inOtherGroup: number[] } }): Promise<void> {
  if (!changes.length)
    return;

  await runInSeparateWork(async () => {
    const now = await checkTranslationChanges(objectId, changes);
    const toKey = (ids: number[]) => ids.toSorted((a, b) => a - b).join(",");
    if (toKey(now.needFullAccess.map(obj => obj.id)) !== toKey(options.checked.needFullAccess) || toKey(now.inOtherGroup.map(obj => obj.id)) !== toKey(options.checked.inOtherGroup))
      throw new Error("Someone else changed these translations in the meantime. Check them and save again");

    await updateTranslations(objectId, Object.fromEntries(changes.map(change => [change.lang, change.id || null])), { ifInOtherGroup: options.joinGroups ? "join" : "fail" });
  }, { mutex: translationsMutex });
}
