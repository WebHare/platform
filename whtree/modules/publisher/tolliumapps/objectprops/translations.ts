/* Support for the Translations tab of the object properties. objectprops doesn't run under WASM yet, so CallJS can't
   share its work with the JavaScript side: applyTranslationChanges manages the work and the mutex itself, and objectprops
   calls it after its own changes were committed.
   Someone else may change a group between the check and the update, so applyTranslationChanges checks again and
   refuses if the outcome changed.
   TODO once objectprops runs under WASM, update the translations in the dialog's own work (holding the mutex). That
   removes the state where the other changes were saved but the translations couldn't be updated */

import { runInSeparateWork } from "@webhare/whdb";
import { getTranslations, openFolder, translationsMutex, updateTranslations } from "@webhare/whfs";
import { getApplyTesterForMockedObject } from "@webhare/whfs/src/applytester";
import { getType } from "@webhare/whfs/src/describe";
import { checkTranslationChanges, getTranslationGroup, isValidLangCode } from "@webhare/whfs/src/translations";

export { checkTranslationChanges };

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
