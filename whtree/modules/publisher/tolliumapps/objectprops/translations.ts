/* Support for the Translations tab of the object properties. objectprops doesn't run under WASM yet, so CallJS can't
   share its work with the JavaScript side: applyTranslationChanges manages the work and the mutex itself, and objectprops
   calls it after its own changes were committed.
   Someone else may change a group between the check and the update, so applyTranslationChanges checks again and
   refuses if the outcome changed.
   TODO once objectprops runs under WASM, update the translations in the dialog's own work (holding the mutex). That
   removes the state where the other changes were saved but the translations couldn't be updated */

import { runInSeparateWork } from "@webhare/whdb";
import { openFileOrFolder, openFolder, setTranslations, translationsMutex, whfsType } from "@webhare/whfs";
import { getApplyTesterForMockedObject } from "@webhare/whfs/src/applytester";
import { getType } from "@webhare/whfs/src/describe";
import { getParentChain, getTranslationGroup, planTranslations } from "@webhare/whfs/src/translations";
import { isValidLang, matchesSiteLang, toCanonicalLang } from "@webhare/whfs/src/langtags";

/** The translations as set on the Translations tab: the file or folder for a language */
export interface TranslationLink {
  lang: string;
  id: number;
}

/** A field on the Translations tab */
export interface TranslationField {
  lang: string;
  title: string;
  /** The current translation, 0 if none */
  id: number;
  /** The folder to pick the translation from (the member of the parent folder's group in this language), 0 if any */
  root: number;
}

/** Get the language of an object that is still being created, as it will be once it exists
 * @param name - The name it will get, if known: sitelanguage rules may match on it
 * @returns The language, or "" if unknown */
export async function getNewObjectLanguage(parent: number, isFolder: boolean, type: number, name?: string): Promise<string> {
  const typens = getType(type, isFolder ? "folderType" : "fileType")?.namespace ?? (isFolder ? "platform:foldertypes.default" as const : "platform:filetypes.unknown" as const);
  const applytester = await getApplyTesterForMockedObject(await openFolder(parent, { allowRoot: true }), isFolder, typens, name || undefined);
  const lang = await applytester.getSiteLanguage({ allowMissing: true });
  return lang && toCanonicalLang(lang) || "";
}

/** Find the highest parent folder that is a member of a translation group (the anchor of the Translations tab). The
 * highest one, so folders below it can be linked to each other without limiting where their files can pick their
 * translations from. A folder with a translation group that isn't a member (eg. it has no site language) doesn't count
 * @returns The folder, or 0 if none of the parent folders is a member of a translation group */
async function findAnchor(parent: number): Promise<number> {
  const chain = parent ? [parent, ...await getParentChain(parent)] : [];
  const groups = await whfsType("platform:web.config").enrich(chain.map(id => ({ id })), "id", ["translationGroup"]);
  for (const folder of chain.toReversed()) //highest first
    if (groups.find(row => row.id === folder)?.translationGroup && (await getTranslationGroup(folder)).members.some(member => member.id === folder))
      return folder;
  return 0;
}

function getLanguageNames(uiLang: string) {
  try {
    return new Intl.DisplayNames([uiLang], { type: "language" });
  } catch {
    return null; //invalid ui language, just show the codes
  }
}

/** Get what the Translations tab should show
 *
 * The languages come from the highest parent folder with a translation group (the anchor): a field for each language
 * of its group, picking from the member folder in that language. Without such a folder, a folder gets a field for each
 * language in `langs` (the alternateLanguages of the siteprofile), and a file can't change its translations (they're
 * only shown). There's no field for our own language, nor for a more general one that it already covers (an 'en-GB'
 * page gets no 'en' field). Languages of the current translations that have no field get one too.
 *
 * @param obj - The object being edited (objectid), or for a new object: where it's created (parent) and its type
 * @param langs - The languages for which the siteprofile offers translations
 * @param uiLang - Language for the language names
 * @returns The language of the object itself ("" if unknown: for an existing object the tab is then read-only, for a new
 *   object it may still be known once it has a name), whether the translations can be changed (noAnchor: a file
 *   without a parent folder with a translation group) and the fields
 */
export async function getTranslationsEditState(obj: { objectId: number; parent: number; isFolder: boolean; type: number }, langs: string[], uiLang: string) {
  const anchor = await findAnchor(obj.parent);
  const ownGroup = obj.objectId ? (await whfsType("platform:web.config").get(obj.objectId)).translationGroup : "";
  if (!anchor && !ownGroup && (!obj.isFolder || !langs.length)) //nothing to show (the common case: no translations)
    return { ownLang: "", noAnchor: !obj.isFolder, fields: [] };

  const group = obj.objectId ? await getTranslationGroup(obj.objectId) : null;
  const ownLang = group ? group.ownLang : await getNewObjectLanguage(obj.parent, obj.isFolder, obj.type);
  const names = getLanguageNames(uiLang);
  const fields: TranslationField[] = [];
  const addField = (lang: string, root: number) => fields.push({ lang, title: names?.of(lang) ?? lang, id: 0, root });
  //Our own language, or a more general one: an 'en-GB' object is already 'en'
  const isOwnLang = (lang: string) => Boolean(ownLang) && matchesSiteLang(lang, ownLang);

  if (anchor) {
    for (const member of (await getTranslationGroup(anchor)).members)
      if (!isOwnLang(member.lang))
        addField(member.lang, member.id);
  } else if (obj.isFolder) {
    //The siteprofile parser reports invalid language codes, skip them here so the dialog still opens
    for (const lang of new Set(langs))
      if (isValidLang(lang) && !isOwnLang(lang))
        addField(lang, 0);
  }

  if (ownLang) //Without a site language the object isn't a member of its group
    for (const member of group?.members ?? []) {
      if (member.id === obj.objectId || member.lang === ownLang) //an older member with our language: we're a duplicate
        continue;
      const field = fields.find(f => f.lang === member.lang) ?? fields.find(f => !f.id && matchesSiteLang(f.lang, member.lang));
      if (field)
        field.id = member.id;
      else
        fields.push({ lang: member.lang, title: names?.of(member.lang) ?? member.lang, id: member.id, root: 0 });
    }

  return { ownLang, noAnchor: !anchor && !obj.isFolder, fields };
}

/** Get the translation group of an object picked on the Translations tab, so the other fields can show its translations
 * @param id - The picked object
 * @param objectId - The object being edited, 0 for a new object
 * @param uiLang - Language for the language names
 * @returns The other members of its group (without the picked object and the object being edited), empty if it has no
 *   group (then only its own field changes)
 */
export async function getPickedTranslations(id: number, objectId: number, uiLang: string): Promise<Array<{ id: number; lang: string; path: string; title: string }>> {
  const group = await getTranslationGroup(id);
  const names = getLanguageNames(uiLang);
  return group.members.filter(member => member.id !== id && member.id !== objectId).map(member => ({ ...member, title: names?.of(member.lang) ?? member.lang }));
}

function toLinks(links: TranslationLink[]): Record<string, number> {
  return Object.fromEntries(links.filter(link => link.id > 0).map(link => [link.lang, link.id]));
}

/** Check the translations before saving
 * @param objectId - The object being edited, 0 for a new object
 * @param links - The fields of the Translations tab
 * @param options - ownLang: the language of a new object, as it will be once it's created. isFolder: whether a new
 *   object is a folder
 * @returns The problems (that make saving fail), the objects that join (joining) and the objects that leave the group
 *   (leaving, which requires full access to them)
 */
export async function checkTranslationChanges(objectId: number, links: TranslationLink[], options?: { ownLang?: string; isFolder?: boolean }) {
  const plan = await planTranslations(objectId, toLinks(links), options);
  const problems = [];
  for (const problem of plan.problems) //with all fields set, for HareScript
    problems.push({
      code: problem.code,
      lang: problem.lang ?? "",
      id: problem.id ?? 0,
      path: problem.id ? (await openFileOrFolder(problem.id, { allowMissing: true, allowHistoric: true }))?.whfsPath ?? "" : "",
      siteLang: problem.siteLang ?? "",
      message: problem.message
    });
  return { problems, joining: plan.join, leaving: plan.leave };
}

/** Apply the translations in a separate work holding the translations mutex
 * @param objectId - The object that was edited (or created)
 * @param links - The fields of the Translations tab
 * @param options - checked: the ids that join and leave the group, as checkTranslationChanges returned them (0 for the
 *   object itself if it was new). If that changed since, nothing is updated
 */
export async function applyTranslationChanges(objectId: number, links: TranslationLink[], options: { checked: { joining: number[]; leaving: number[] } }): Promise<void> {
  await runInSeparateWork(async () => {
    await setTranslations(objectId, toLinks(links), { expect: { join: options.checked.joining.map(id => id || objectId), leave: options.checked.leaving } });
  }, { mutex: translationsMutex });
}
