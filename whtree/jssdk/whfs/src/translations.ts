import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { db, sql, workHasMutex } from "@webhare/whdb";
import { LocalCache } from "@webhare/services";
import { selectFSLink, selectFSWHFSPath } from "@webhare/whdb/src/functions";
import { compareProperties, generateRandomId } from "@webhare/std";
import { whfsType } from "./contenttypes";
import { parseLanguageTag } from "@webhare/dompack/src/tree";
import { getApplyTesterForMockedObject, getApplyTesterForObject } from "./applytester";
import { describeWHFSType } from "./describe";
import { openFile, openFileOrFolder, openFolder } from "./objects";
import { WHFSError } from "./error";
import { isHistoricWHFSSpace, isRecycleBinWHFSPath } from "./support";
import { whconstant_whfsid_whfs_snapshots } from "@mod-system/js/internal/webhareconstants";

/* Translations are stored as a translation group: the `translationGroup` field of platform:web.config. All live files
   and folders with the same translation group are translations of each other. Their language is their site language,
   so files and folders without a site language are never translations (they're ignored, even if they have a group).
   A group contains either files or folders: a file can't be the translation of a folder or the other way round.
   A group id is a random id (generateRandomId), created when a group is started.

   Objects in the recycle bin and snapshots aren't members of a group, even though they still have the field (snapshots
   have a copy of it, as platform:web.config is cloned on archiving). A restored object is a member again, unless its
   group already has a member in its language by then (see isTranslationLanguageTaken).

   A group can end up with more than one member with the same language (eg. after moving one into another site). The
   oldest one (by creation date, then id) is then the translation for that language, the others are ignored until the
   group is changed. Copies don't get the group of their original: platform:web.config isn't cloned on copy. */

/** Mutex that callers of setTranslations must hold */
export const translationsMutex = "platform:whfs.translations";

/** A language version */
export type TranslationRef = { lang: string; id: number };

/** A language version of a file or folder */
export type Translation = TranslationRef & {
  /** URL of the translation, or null if it isn't published (for a folder: it has no published index document) or isn't
   * in a site. Don't link to translations without a URL */
  link: string | null;
  /** True if this isn't a translation of the object itself but of one of its parent folders (only with the `fallback`
   * option). Use these to link to the closest page in that language, but not for rel="alternate" links */
  isFallback: boolean;
};

export interface GetTranslationsOptions {
  /** For languages that the object has no translation for, return the translation of the closest parent folder that
   * has one (with `isFallback: true`), or that parent folder itself */
  fallback?: boolean;
}

/** A member of a translation group */
export interface TranslationGroupMember {
  id: number;
  /** The language of the member: its site language */
  lang: string;
  /** Path of the member, for messages. Callers showing it to a user should show the id instead for objects the user
   * can't browse */
  path: string;
}

/** A problem that makes setTranslations refuse a change */
export interface TranslationProblem {
  code: "invalid-argument" | "object-not-found" | "no-site-language" | "language-mismatch" | "in-other-group";
  /** The language involved, if any */
  lang?: string;
  /** The object involved, if any */
  id?: number;
  /** The site language of the object involved, for language-mismatch */
  siteLang?: string;
  message: string;
}

/** What setTranslations will do */
export interface TranslationPlan {
  /** The objects that can't be changed like this. If there are any, setTranslations refuses */
  problems: TranslationProblem[];
  /** The objects that get the translation group (the object itself, if its group changes, and the translations that
   * weren't in it yet) */
  join: TranslationGroupMember[];
  /** The objects that leave the translation group: the members of the resulting group that aren't in `links` */
  leave: TranslationGroupMember[];
}

interface LiveObject {
  id: number;
  isFolder: boolean;
  link: string | null;
  path: string;
  creationDate: Date;
}

function requireMutex(func: string) {
  if (!workHasMutex(translationsMutex))
    throw new Error(`${func} requires work holding the mutex '${translationsMutex}', eg. beginWork({ mutex: translationsMutex })`);
}

/** Check whether a language code is a BCP 47 language tag in its canonical casing (eg 'en', 'en-US' or 'zh-Hant-TW') */
export function isValidLang(lang: string) {
  try {
    parseLanguageTag(lang);
  } catch {
    return false;
  }
  return /^[a-z]{2,3}(-|$)/.test(lang) && toCanonicalCasing(lang) === lang;
}

function toCanonicalCasing(lang: string) {
  return lang.split("-").map((subtag, idx) =>
    idx === 0 ? subtag.toLowerCase() //language
      : /^[a-z]{2}$/i.test(subtag) ? subtag.toUpperCase() //region
        : /^[a-z]{4}$/i.test(subtag) ? subtag[0].toUpperCase() + subtag.slice(1).toLowerCase() //script
          : subtag.toLowerCase()).join("-"); //extended language subtag, numeric region or variant
}

/** Get a language tag in its canonical casing, eg. 'en-us' becomes 'en-US', 'zh-hant-tw' becomes 'zh-Hant-TW' and 'NL'
 * becomes 'nl'. Site languages in siteprofiles aren't always written that way. Only the casing changes: aliases are kept
 * as they are ('iw' stays 'iw')
 * @returns The language tag in its canonical casing, or null if it isn't a valid language tag (eg. 'en_US') */
export function toCanonicalLang(lang: string): string | null {
  const cased = toCanonicalCasing(lang);
  return isValidLang(cased) ? cased : null;
}

/** Check whether an object with site language `siteLang` can be the translation for `lang`: its site language must be
 * that language or a more specific variant of it. Compared case-insensitively.
 * @example
 * ```ts
 * matchesSiteLang("en", "en-GB"); // true: an 'en-GB' page can be the English version
 * matchesSiteLang("en-GB", "en"); // false
 * matchesSiteLang("en-GB", "en-US"); // false
 * ```
 */
export function matchesSiteLang(lang: string, siteLang: string): boolean {
  const lowerLang = lang.toLowerCase(), lowerSiteLang = siteLang.toLowerCase();
  return lowerSiteLang === lowerLang || lowerSiteLang.startsWith(lowerLang + "-");
}

/** Get the objects that can be members of a translation group: live objects. Objects that don't exist, objects in the
 * recycle bin, snapshots and other historic objects are left out
 * @param options - recycled: add the objects in the recycle bin to this map (id to whether it's a folder) */
async function getLiveObjects(ids: Iterable<number>, options?: { recycled?: Map<number, boolean> }): Promise<Map<number, LiveObject>> {
  const idList = [...new Set(ids)];
  if (!idList.length)
    return new Map;

  const rows = await db<PlatformDB>()
    .selectFrom("system.fs_objects")
    .select(["id", "isfolder", "creationdate", selectFSLink().as("link"), selectFSWHFSPath().as("whfsPath")])
    .where("id", "in", idList)
    .execute();

  const result = new Map<number, LiveObject>();
  for (const row of rows)
    if (!isHistoricWHFSSpace(row.whfsPath))
      result.set(row.id, { id: row.id, isFolder: row.isfolder, link: row.link || null, path: row.whfsPath, creationDate: row.creationdate });
    else if (isRecycleBinWHFSPath(row.whfsPath))
      options?.recycled?.set(row.id, row.isfolder);
  return result;
}

/** Read the translation groups of objects
 * @returns The translation group per object, for the objects that have one */
async function readGroups(ids: Iterable<number>): Promise<Map<number, string>> {
  const idList = [...new Set(ids)];
  if (!idList.length)
    return new Map;

  const rows = await whfsType("platform:web.config").enrich(idList.map(id => ({ id })), "id", ["translationGroup"]);
  return new Map(rows.filter(row => row.translationGroup).map(row => [row.id, row.translationGroup]));
}

/** Find all objects that have one of these translation groups, including objects that aren't live
 * @param groups - The groups, or null for all objects with a translation group (leaving out snapshots, which have a copy
 *   of the group of the object they were taken from) */
async function findGroupObjects(groups: Iterable<string> | null): Promise<Map<string, number[]>> {
  const groupList = groups ? [...new Set(groups)] : null;
  if (groupList && !groupList.length)
    return new Map;

  const descr = await describeWHFSType("platform:web.config");
  const member = descr.members.find(m => m.name === "translationGroup");
  if (!descr.id || !member)
    throw new Error(`Type 'platform:web.config' has no field 'translationGroup'`);

  const rows = await db<PlatformDB>()
    .selectFrom("system.fs_settings")
    .innerJoin("system.fs_instances", "system.fs_instances.id", "system.fs_settings.fs_instance")
    .select(["system.fs_instances.fs_object", "system.fs_settings.setting"])
    .where("system.fs_instances.fs_type", "=", descr.id)
    .where("system.fs_settings.fs_member", "=", member.id)
    .$if(groupList !== null, qb => qb.where("system.fs_settings.setting", "in", groupList!))
    .$if(groupList === null, qb => qb
      .where("system.fs_settings.setting", "!=", "")
      //Snapshots are stored directly in a folder per site in the snapshots folder
      .innerJoin("system.fs_objects", "system.fs_objects.id", "system.fs_instances.fs_object")
      .where(eb => eb.or([
        eb("system.fs_objects.parent", "is", null),
        eb("system.fs_objects.parent", "not in", eb.selectFrom("system.fs_objects as snapshotfolders").select("snapshotfolders.id").where("snapshotfolders.parent", "=", whconstant_whfsid_whfs_snapshots))
      ])))
    .execute();

  const result = new Map<string, number[]>();
  for (const row of rows)
    result.set(row.setting, [...result.get(row.setting) ?? [], row.fs_object]);
  return result;
}

/** Get the parent folders of an object, closest first
 * @returns The ids of the parent folders, empty for an object in the root folder (or an object that doesn't exist) */
export async function getParentChain(id: number): Promise<number[]> {
  const rows = await sql<{ id: number }>`
    WITH RECURSIVE chain(id, parent, depth) AS (
      SELECT id, parent, 0 FROM system.fs_objects WHERE id = ${id}
      UNION ALL
      SELECT fs_objects.id, fs_objects.parent, chain.depth + 1 FROM system.fs_objects JOIN chain ON fs_objects.id = chain.parent
    )
    SELECT id FROM chain WHERE depth > 0 ORDER BY depth`.execute(db());
  return rows.rows.map(row => row.id);
}

/** Site languages of objects, shared by the page renders in this process. An entry is invalidated when the object or one
 * of its parent folders is renamed or moved (events for their parent folders), and the whole cache when the siteprofiles
 * or sites change */
const sharedSiteLangCache = new LocalCache<string>({ masks: ["publisher:internal.siteprofiles.recompiled", "system:whfs.sitemeta.*", "system:sites"], maxSize: 10_000 });

/** Cache for site languages within a single call. shared: also use the site languages cached for this process (for
 * page rendering: a change made in the current transaction isn't seen until it's committed) */
type SiteLangCache = Map<number, Promise<string>> & { shared?: boolean };

async function lookupSiteLang(id: number): Promise<string> {
  const obj = await openFileOrFolder(id, { allowMissing: true, allowHistoric: true });
  if (!obj || isHistoricWHFSSpace(obj.whfsPath))
    return "";
  const lang = await (await getApplyTesterForObject(obj)).getSiteLanguage({ allowMissing: true });
  return lang && toCanonicalLang(lang) || "";
}

/** Get the site language of a live object in its canonical casing, or "" if it has none (or an invalid one) */
function getCachedSiteLang(id: number, cache: SiteLangCache): Promise<string> {
  let result = cache.get(id);
  if (!result) {
    result = cache.shared
      ? sharedSiteLangCache.get(String(id), async () => {
        const parents = await getParentChain(id);
        return {
          value: await lookupSiteLang(id),
          //Renaming, retyping or moving an object (or recycling it) is an event for its parent folder, 0 for the root folder
          //(eg. for a site root, which is a parent of every object in the site)
          masks: [...parents, 0].map(parent => `system:whfs.folder.${parent}`)
        };
      })
      : lookupSiteLang(id);
    cache.set(id, result);
  }
  return result;
}

/** Get the site language an object has for translations
 * @returns The site language in its canonical casing, or "" if it has none (or an invalid one), is in the recycle bin
 *   or doesn't exist */
export async function getSiteLang(id: number): Promise<string> {
  return getCachedSiteLang(id, new Map);
}

interface ResolvedGroup {
  /** The members that are the translation for their language (one per language), sorted by language */
  members: Array<LiveObject & { lang: string }>;
  /** Members ignored because an older member has the same language */
  duplicates: Array<LiveObject & { lang: string }>;
}

/** Determine the members of translation groups and their languages */
async function resolveGroups(groups: Iterable<string>, cache: SiteLangCache): Promise<Map<string, ResolvedGroup>> {
  const objectsPerGroup = await findGroupObjects(groups);
  const live = await getLiveObjects([...objectsPerGroup.values()].flat());
  const result = new Map<string, ResolvedGroup>();
  for (const [group, ids] of objectsPerGroup) {
    const candidates = ids.map(id => live.get(id)).filter(obj => obj !== undefined)
      .sort((a, b) => a.creationDate.getTime() - b.creationDate.getTime() || a.id - b.id); //the oldest member wins
    const resolved: ResolvedGroup = { members: [], duplicates: [] };
    for (const candidate of candidates) {
      const lang = await getCachedSiteLang(candidate.id, cache);
      if (!lang)
        continue;
      if (resolved.members.some(member => member.lang === lang))
        resolved.duplicates.push({ ...candidate, lang });
      else
        resolved.members.push({ ...candidate, lang });
    }
    resolved.members.sort(compareProperties(["lang"]));
    result.set(group, resolved);
  }
  return result;
}

function toMember(obj: LiveObject & { lang: string }): TranslationGroupMember {
  return { id: obj.id, lang: obj.lang, path: obj.path };
}

/** A translation of an object in a list (see getTranslationsOfObjects) */
export type ListedTranslation = TranslationRef & {
  /** URL of the translation, or null if it isn't published (for a folder: it has no published index document) */
  link: string | null;
  /** WHFS path of the translation */
  path: string;
};

/** Get the translations of many objects at once (eg. for a report), as the hreflang links of their pages list them: no
 * fallbacks, and none for an object without a site language or whose language an older member of its group has
 * @param ids - The objects
 * @param options - parentIfNoOwn: index documents and their folders. An index document without a translation group of
 *   its own gets the translations of its folder, as its page does
 * @returns The translations per object, sorted by language, for the objects that have any */
export async function getTranslationsOfObjects(ids: number[], options?: { parentIfNoOwn?: Map<number, number> }): Promise<Map<number, ListedTranslation[]>> {
  const subjects = new Map<number, number>(ids.map(id => [id, id]));
  const groups = await readGroups(ids);
  const parentIds = [...new Set(ids.map(id => !groups.has(id) ? options?.parentIfNoOwn?.get(id) : undefined).filter(id => id !== undefined))];
  for (const [id, group] of await readGroups(parentIds))
    groups.set(id, group);
  for (const id of ids) {
    const parent = options?.parentIfNoOwn?.get(id);
    if (parent && !groups.has(id) && groups.has(parent))
      subjects.set(id, parent);
  }

  const resolved = await resolveGroups(new Set(groups.values()), new Map);
  const result = new Map<number, ListedTranslation[]>();
  for (const [id, subject] of subjects) {
    const members = resolved.get(groups.get(subject) ?? "")?.members;
    //Only a member of its group has translations: not an object without a site language or with a duplicate language
    if (!members?.some(member => member.id === subject))
      continue;
    const translations = members.filter(member => member.id !== subject).map(member => ({ lang: member.lang, id: member.id, link: member.link, path: member.path }));
    if (translations.length)
      result.set(id, translations);
  }
  return result;
}

/** Get the translation group of a file or folder and its members
 * @returns The translation group (null if it has none), the language of the object ("" if it has none), and the members
 *   of the group including the object itself, sorted by language. Members with the same language as an older member are
 *   left out (they're in `duplicates`)
 */
export async function getTranslationGroup(id: number): Promise<{ group: string | null; ownLang: string; members: TranslationGroupMember[]; duplicates: TranslationGroupMember[] }> {
  const cache: SiteLangCache = new Map;
  const ownLang = await getCachedSiteLang(id, cache);
  const group = (await readGroups([id])).get(id) ?? null;
  const resolved = group ? (await resolveGroups([group], cache)).get(group) : null;
  return {
    group,
    ownLang,
    members: resolved?.members.map(toMember) ?? [],
    duplicates: resolved?.duplicates.map(toMember) ?? []
  };
}

/** Check whether an object in the recycle bin would duplicate a language of its translation group when restored: whether
 * the group already has a live member with the language the object gets at that location. Restoring code should clear
 * the object's translation group then, so the restore doesn't take the translation away from that member
 * @param id - The object in the recycle bin
 * @param destination - The folder it's restored to (0 for the root folder)
 * @param name - The name it gets there (sitelanguage rules may match on it)
 */
export async function isTranslationLanguageTaken(id: number, destination: number, name: string): Promise<boolean> {
  const group = (await readGroups([id])).get(id);
  const obj = group ? await openFileOrFolder(id, { allowMissing: true, allowHistoric: true }) : null;
  if (!group || !obj)
    return false;

  const tester = await getApplyTesterForMockedObject(await openFolder(destination, { allowRoot: true }), obj.isFolder, obj.type, name);
  const siteLang = await tester.getSiteLanguage({ allowMissing: true });
  const lang = siteLang && toCanonicalLang(siteLang);
  if (!lang)
    return false;
  const members = (await resolveGroups([group], new Map)).get(group)?.members ?? [];
  return members.some(member => member.id !== id && member.lang === lang);
}

/** Check what setTranslations will do, eg. to check rights or ask for confirmation first
 * @param id - The file or folder, 0 for an object that is still being created
 * @param links - See setTranslations
 * @param options - ownLang: the language of a new object (id 0), as it will be once it's created. isFolder: whether a
 *   new object is a folder (required for a new object with links)
 */
export async function planTranslations(id: number, links: Record<string, number>, options?: { ownLang?: string; isFolder?: boolean }): Promise<TranslationPlan & { group: string | null; ownGroup: string | null }> {
  const cache: SiteLangCache = new Map;
  const problems: TranslationProblem[] = [];
  const entries: Array<[string, number]> = [];
  for (const [lang, target] of Object.entries(links)) {
    if (!isValidLang(lang))
      problems.push({ code: "invalid-argument", lang, message: `Invalid language code '${lang}', expected a language tag in its canonical casing such as 'en' or 'en-US'` });
    else if (!(Number.isSafeInteger(target) && target > 0))
      problems.push({ code: "invalid-argument", lang, message: `Invalid object id '${target}' for language '${lang}'` });
    else if (target !== id) //a link to the object itself is ignored
      entries.push([lang, target]);
  }

  const self = id ? (await getLiveObjects([id])).get(id) : null;
  if (id && !self)
    throw new WHFSError("object-not-found", `No such file or folder #${id}`);
  const ownLang = id ? await getCachedSiteLang(id, cache) : options?.ownLang && toCanonicalLang(options.ownLang) || "";
  const isFolder = self ? self.isFolder : options?.isFolder;
  if (isFolder === undefined && entries.length)
    throw new Error(`planTranslations needs the isFolder option for a new object`);
  if (!ownLang && entries.length)
    problems.push({ code: "no-site-language", id, message: `${id ? `#${id}` : "The new object"} has no site language, so it can't have translations` });

  const targets = await getLiveObjects(entries.map(([, target]) => target));
  const langOf = new Map<number, string>();
  const siteLangs = new Map<string, number>();
  for (const [lang, target] of entries) {
    if (langOf.has(target)) {
      problems.push({ code: "invalid-argument", lang, id: target, message: `#${target} can't be the translation for both '${langOf.get(target)}' and '${lang}'` });
      continue;
    }
    langOf.set(target, lang);
    if (ownLang && lang.toLowerCase() === ownLang.toLowerCase()) {
      problems.push({ code: "invalid-argument", lang, id: target, message: `'${lang}' is the language of the object itself, so #${target} can't be its translation for it` });
      continue;
    }
    if (!targets.has(target)) {
      problems.push({ code: "object-not-found", lang, id: target, message: `No such file or folder #${target}` });
      continue;
    }
    if (targets.get(target)!.isFolder !== isFolder) {
      problems.push({ code: "invalid-argument", lang, id: target, message: `'${targets.get(target)!.path}' is a ${isFolder ? "file" : "folder"}, so it can't be the translation of a ${isFolder ? "folder" : "file"}` });
      continue;
    }
    const siteLang = await getCachedSiteLang(target, cache);
    if (!siteLang) {
      problems.push({ code: "no-site-language", lang, id: target, message: `'${targets.get(target)!.path}' has no site language, so it can't be a translation` });
      continue;
    }
    if (!matchesSiteLang(lang, siteLang)) {
      problems.push({ code: "language-mismatch", lang, id: target, siteLang, message: `'${targets.get(target)!.path}' has site language '${siteLang}', so it can't be the translation for '${lang}'` });
      continue;
    }
    if (siteLang === ownLang || siteLangs.has(siteLang)) {
      problems.push({ code: "invalid-argument", lang, id: target, siteLang, message: `'${targets.get(target)!.path}' has site language '${siteLang}', which ${siteLang === ownLang ? "the object itself" : `#${siteLangs.get(siteLang)}`} already has` });
      continue;
    }
    siteLangs.set(siteLang, target);
  }

  const currentGroups = await readGroups([...(id ? [id] : []), ...langOf.keys()]);
  const ownGroup = id ? currentGroups.get(id) ?? null : null;
  const targetGroups = new Set([...langOf.keys()].map(target => currentGroups.get(target)).filter(group => group !== undefined));
  if (targetGroups.size > 1)
    problems.push({ code: "in-other-group", message: `The translations belong to different translation groups: ${[...langOf.keys()].filter(target => currentGroups.has(target)).map(target => `#${target}`).join(", ")}` });

  if (problems.length)
    return { problems, join: [], leave: [], group: null, ownGroup };

  if (!entries.length) //leave the group
    return { problems, join: [], leave: ownGroup && self ? [{ id, lang: ownLang, path: self.path }] : [], group: null, ownGroup };

  //Join the group of the translations, or else keep our own group. null: start a new group
  const group = [...targetGroups][0] ?? ownGroup;
  const join: TranslationGroupMember[] = [];
  if (!group || ownGroup !== group)
    join.push({ id, lang: ownLang, path: self?.path ?? "" });
  for (const target of langOf.keys())
    if (!group || currentGroups.get(target) !== group)
      join.push({ id: target, lang: [...siteLangs].find(([, member]) => member === target)![0], path: targets.get(target)!.path }); //its site language, like the members of a group

  const leave: TranslationGroupMember[] = [];
  if (group) {
    const resolved = (await resolveGroups([group], cache)).get(group);
    for (const member of [...resolved?.members ?? [], ...resolved?.duplicates ?? []])
      if (member.id !== id && !langOf.has(member.id))
        leave.push(toMember(member));
  }
  return { problems, join, leave: leave.sort((a, b) => a.id - b.id), group, ownGroup };
}

/** Republish a member of a group whose translations changed, without giving it a new modification date: its published
 * pages need the new links. For a folder that's its index document.
 * TODO pages below a folder may show its translations as fallbacks (getTranslations with `fallback`), but they aren't
 *      republished. Republishing a whole subtree for every link is expensive, so find a cheaper way first
 * @param options - indexDocOnly: only republish a folder's index document (a visible edit already republishes a file) */
async function republishMember(id: number, { indexDocOnly = false } = {}) {
  const obj = await openFileOrFolder(id, { allowMissing: true });
  if (obj?.isFile && !indexDocOnly)
    await obj.republish();
  else if (obj?.isFolder && obj.indexDoc)
    await (await openFile(obj.indexDoc, { allowMissing: true }))?.republish();
}

/** Set the language versions (translations) of a file or folder.
 *
 * Translations are stored as a translation group shared by all language versions, so this changes the translations of
 * the other members too. The caller must be in a transaction and hold the mutex "platform:whfs.translations"
 * (`translationsMutex`), eg. `await beginWork({ mutex: translationsMutex })`.
 *
 * `links` is the complete set of translations: the object joins the translation group of the objects in `links`
 * (starting a new group if none of them has one), objects in `links` without a group join it too, and the members of
 * that group that aren't in `links` leave it. If the objects in `links` belong to different groups, it refuses
 * ("in-other-group"). With no links the object leaves its group, and the other members stay together.
 *
 * Files can only have files as translations, and folders only folders.
 *
 * Only objects with a site language can have translations: the language of an object is its site language. The
 * language you give an object in `links` must equal its site language, or be a more general one: an 'en-GB' page can be
 * given for 'en', but not the other way round, and not for 'en-US'.
 *
 * Throws a WHFSError with the code of the first problem (see planTranslations): "no-site-language" if the object or a
 * translation has no site language, "language-mismatch" if a translation has a site language that doesn't match,
 * "in-other-group" if the translations belong to different groups, "object-not-found" if the object or a translation
 * doesn't exist or isn't live, and "invalid-argument" for invalid language codes or ids, a folder given for a file
 * (or a file for a folder), an object given for two languages, two objects with the same site language, or another object given for the language of the object itself.
 *
 * Only `id` itself is updated visibly (modification date, republishing): the other objects are updated silently.
 *
 * @param id - File or folder whose translations to set
 * @param links - Language codes mapped to the file or folder for that language. Language codes are BCP 47 language
 *   tags in their canonical casing, eg. 'en' or 'en-US'. A link to `id` itself is ignored.
 * @param options - expect: refuse (with an Error) unless the objects that join and leave the group are exactly these
 *   (eg. the ones the user confirmed or had their rights checked on, see planTranslations)
 * @returns The translation group of the object, or null if it has none (after leaving its group)
 * @example
 * ```ts
 * await setTranslations(nlPage, { en: enPage });             // start a group: nlPage has site language 'nl'
 * await setTranslations(dePage, { en: enPage });             // dePage joins the group of nlPage and enPage
 * await setTranslations(nlPage, { de: dePage });             // enPage leaves the group
 * await setTranslations(nlPage, {});                         // nlPage leaves the group, dePage stays alone
 * ```
 */
export async function setTranslations(id: number, links: Record<string, number>, options?: { expect?: { join: number[]; leave: number[] } }): Promise<string | null> {
  requireMutex("setTranslations");
  if (!id)
    throw new WHFSError("invalid-argument", `Invalid object id '${id}'`);

  const plan = await planTranslations(id, links);
  if (plan.problems.length)
    throw new WHFSError(plan.problems[0].code, plan.problems[0].message);
  if (options?.expect) {
    const toKey = (ids: number[]) => ids.toSorted((a, b) => a - b).join(",");
    if (toKey(plan.join.map(obj => obj.id)) !== toKey(options.expect.join) || toKey(plan.leave.map(obj => obj.id)) !== toKey(options.expect.leave))
      throw new Error("Someone else changed these translations in the meantime. Check them and save again");
  }
  if (!plan.join.length && !plan.leave.length)
    return plan.ownGroup;

  const leaving = plan.leave.some(obj => obj.id === id);
  const group = leaving ? null : plan.group ?? generateRandomId();
  //The members of the old and the new group get other translations, so they need to be republished
  const affectedGroups = [plan.ownGroup, group].filter(g => g !== null);
  const before = await findGroupObjects(affectedGroups);

  for (const obj of plan.join)
    await whfsType("platform:web.config").set(obj.id, { translationGroup: group! }, { isVisibleEdit: obj.id === id });
  for (const obj of plan.leave)
    await whfsType("platform:web.config").set(obj.id, { translationGroup: "" }, { isVisibleEdit: obj.id === id });

  //A visible edit of the object itself already republishes it, but not a folder's index document. If only other
  //objects joined or left, the object itself wasn't edited, but its pages need the new links too
  const selfEdited = plan.join.some(obj => obj.id === id) || plan.leave.some(obj => obj.id === id);
  const live = await getLiveObjects([...before.values()].flat().concat(plan.join.map(obj => obj.id), [id]));
  for (const member of live.keys())
    await republishMember(member, { indexDocOnly: member === id && selfEdited });
  return group;
}

/** Get the other language versions of a file or folder
 * @param id - File or folder
 * @param options - Options
 * @returns The other language versions with their URLs, sorted by language. Returns an empty array if there are none.
 *  Returns an empty array for snapshots and objects in the recycle bin.
 * @throws WHFSError with code "object-not-found" if the object doesn't exist
 * @example
 * ```ts
 * // /en/deep/privacy is in a group with /nl/uw-gegevens, and the folders /en/, /de/ and /nl/ are in a group
 * await getTranslations(privacy.id, { fallback: true });
 * // [ { lang: "de", id: <id of /de/>, link: "https://example.net/de/", isFallback: true },
 * //   { lang: "nl", id: <id of /nl/uw-gegevens>, link: "https://example.net/nl/uw-gegevens/", isFallback: false } ]
 * ```
 */
export async function getTranslations(id: number, options?: GetTranslationsOptions): Promise<Translation[]> {
  return (await getTranslationsAndOwnLanguage(id, { fallback: options?.fallback })).translations;
}

/** Options for getTranslationsAndOwnLanguage */
export interface GetTranslationsAndOwnLanguageOptions {
  /** Add the translations of the parent folders for languages without a translation */
  fallback?: boolean;
  /** The site language of the object ("" if its site has no language), if the caller already knows it */
  siteLang?: string;
  /** The parent folders to take fallbacks from, closest first, if the caller already knows them (eg. up to the site
   * root, as a page request does). Defaults to all parent folders */
  parents?: number[];
  /** The caller knows the object exists and is live (eg. the target of a page request). Together with `parents` this
   * saves looking up the object */
  notSnapshot?: boolean;
  /** For an index document: if the object has no translation group of its own, use that of its folder (`parents[0]`)
   * and the folder's language, as the index document represents its folder then */
  parentIfNoOwn?: boolean;
  /** Use the site languages cached for this process (for page rendering). Changes made in the current transaction
   * aren't seen until they're committed */
  cacheSiteLangs?: boolean;
}

/** Get the translations of an object and the language of the object itself (null if it has no site language, or if
 * an older member of its group has the same language).
 * Runs for every page that is rendered, so it reads the groups of the object and its parents at once */
export async function getTranslationsAndOwnLanguage(id: number, options: GetTranslationsAndOwnLanguageOptions = {}): Promise<{ ownLang: string | null; translations: Translation[] }> {
  let parents: number[] = options.fallback && options.parents ? [...options.parents] : [];
  if (!(options.notSnapshot && options.fallback && options.parents)) {
    const obj = await db<PlatformDB>().selectFrom("system.fs_objects").select("parent")
      .$if(!options.notSnapshot, qb => qb.select(selectFSWHFSPath().as("whfsPath")))
      .where("id", "=", id).executeTakeFirst();
    if (!obj)
      throw new WHFSError("object-not-found", `No such file or folder #${id}`);
    //Snapshots have a copy of the group of the object they were taken from, but they aren't language versions
    if (obj.whfsPath !== undefined && isHistoricWHFSSpace(obj.whfsPath))
      return { ownLang: null, translations: [] };

    if (options.fallback && !options.parents)
      parents = await getParentChain(id);
  }

  const groups = await readGroups([id, ...parents]);
  let subject = id;
  if (options.parentIfNoOwn && !groups.has(id) && parents.length) {
    subject = parents[0];
    parents = parents.slice(1);
  }

  const cache: SiteLangCache = Object.assign(new Map, { shared: options.cacheSiteLangs });
  const knownSiteLang = subject === id && options.siteLang !== undefined ? toCanonicalLang(options.siteLang) ?? "" : undefined;
  if (knownSiteLang !== undefined)
    cache.set(subject, Promise.resolve(knownSiteLang));
  const resolved = await resolveGroups([subject, ...parents].map(obj => groups.get(obj)).filter(group => group !== undefined), cache);
  const siteLang = await getCachedSiteLang(subject, cache);
  //Without a site language the object isn't a member of its group, so it has no translations of its own
  const ownGroup = siteLang && groups.has(subject) ? resolved.get(groups.get(subject)!) : undefined;
  //An object that's a duplicate in its group (an older member has its language) doesn't have its own language there
  const ownLang = siteLang && !ownGroup?.members.some(member => member.lang === siteLang && member.id !== subject) ? siteLang : null;

  const translations: Translation[] = [];
  const covered = new Set<string>(siteLang ? [siteLang] : []);
  for (const member of ownGroup?.members ?? [])
    if (!covered.has(member.lang)) {
      covered.add(member.lang);
      translations.push({ lang: member.lang, id: member.id, link: member.link, isFallback: false });
    }
  for (const parent of parents) { //closest parent first. The parent itself is a fallback too (for its own language)
    const parentGroup = groups.has(parent) ? resolved.get(groups.get(parent)!) : undefined;
    for (const member of parentGroup?.members ?? [])
      if (!covered.has(member.lang)) {
        covered.add(member.lang);
        translations.push({ lang: member.lang, id: member.id, link: member.link, isFallback: true });
      }
  }
  return { ownLang, translations: translations.sort(compareProperties(["lang"])) };
}

/** A problem found by checkTranslations */
export interface TranslationIssue {
  /** duplicateLang: more than one member has the same language. The oldest one (`kept`) is the translation for it, the
   *    others (`ids`) are ignored until the group is changed. Not fixed by `fix`: someone needs to decide which one to keep.
   *  noSiteLang: objects (`ids`) have a translation group but no site language, so they aren't translations.
   *  alone: the only object (`ids`) with this translation group, so it has no translations.
   *  mixedKinds: the group has both folders and files (`ids`), which can't be translations of each other. `fix` splits
   *    the group: the folders keep it, the files get a new group (`newGroup`), or no group if there's only one file.
   */
  type: "duplicateLang" | "noSiteLang" | "alone" | "mixedKinds";
  group: string;
  /** The group the files got, for a fixed mixedKinds ("" if they got none) */
  newGroup?: string;
  /** The language, for duplicateLang */
  lang?: string;
  /** The member that is the translation for `lang`, for duplicateLang */
  kept?: number;
  ids: number[];
  message: string;
  /** Whether `fix` cleared (or for mixedKinds: changed) the translation group of `ids` */
  fixed: boolean;
}

/** Check all translation groups for members with the same language, for groups with both folders and files, and for
 * translation groups that don't do anything (on objects without a site language, or on the only object with that
 * group). Objects in the recycle bin count as members here, so restoring them still works.
 * @param options - fix: split groups with both folders and files, and clear the translation groups that don't do
 *   anything. Requires work holding `translationsMutex`
 * @returns The problems found
 */
export async function checkTranslations(options?: { fix?: boolean }): Promise<TranslationIssue[]> {
  if (options?.fix)
    requireMutex("checkTranslations");

  const cache: SiteLangCache = new Map;
  const issues: TranslationIssue[] = [];
  const objectsPerGroup = await findGroupObjects(null);
  //Objects in the recycle bin count as members (they're members again when restored), other historic objects (eg.
  //versions, which have a copy of the group) don't
  const recycled = new Map<number, boolean>();
  const live = await getLiveObjects([...objectsPerGroup.values()].flat(), { recycled });
  const isFolder = (id: number) => live.get(id)?.isFolder ?? recycled.get(id)!;

  /** Check the members of a group (all files or all folders) */
  const checkMembers = async (group: string, ids: number[]) => {
    if (ids.length === 1) {
      issues.push({ type: "alone", group, ids, message: `#${ids[0]} is the only object with translation group '${group}'`, fixed: false });
      return;
    }

    const liveObjects = ids.map(id => live.get(id)).filter(obj => obj !== undefined)
      .sort((a, b) => a.creationDate.getTime() - b.creationDate.getTime() || a.id - b.id); //the oldest member wins
    const noSiteLang: number[] = [];
    const byLang = new Map<string, number[]>();
    for (const obj of liveObjects) {
      const lang = await getCachedSiteLang(obj.id, cache);
      if (lang)
        byLang.set(lang, [...byLang.get(lang) ?? [], obj.id]);
      else
        noSiteLang.push(obj.id);
    }
    if (noSiteLang.length) {
      issues.push({ type: "noSiteLang", group, ids: noSiteLang, message: `${noSiteLang.map(id => `#${id}`).join(", ")} ${noSiteLang.length > 1 ? "have" : "has"} translation group '${group}' but no site language`, fixed: false });
      const remaining = ids.filter(id => !noSiteLang.includes(id));
      if (remaining.length === 1) //it's alone once those leave
        issues.push({ type: "alone", group, ids: remaining, message: `#${remaining[0]} is the only object with translation group '${group}' that has a site language`, fixed: false });
    }
    for (const [lang, members] of byLang)
      if (members.length > 1)
        issues.push({ type: "duplicateLang", group, lang, kept: members[0], ids: members.slice(1), message: `Translation group '${group}' has more than one member with language '${lang}': #${members[0]} is used, ${members.slice(1).map(id => `#${id}`).join(", ")} ${members.length > 2 ? "are" : "is"} ignored`, fixed: false });
  };

  for (const [group, allGroupIds] of objectsPerGroup) {
    const ids = allGroupIds.filter(id => live.has(id) || recycled.has(id));
    if (!ids.length)
      continue;

    const folders = ids.filter(id => isFolder(id));
    const files = ids.filter(id => !isFolder(id));
    if (!folders.length || !files.length) {
      await checkMembers(group, ids);
      continue;
    }

    //Folders and files can't be translations of each other: the folders keep the group, the files get their own
    const fileList = files.map(id => `#${id}`).join(", ");
    if (options?.fix) {
      const newGroup = files.length > 1 ? generateRandomId() : "";
      for (const id of files) //recycled objects too
        await whfsType("platform:web.config").set(id, { translationGroup: newGroup }, { isVisibleEdit: false, ifReadOnly: "update" });
      issues.push({ type: "mixedKinds", group, newGroup, ids: files, message: `Translation group '${group}' had both folders and files: ${newGroup ? `the files ${fileList} got translation group '${newGroup}'` : `cleared the translation group of the file ${fileList}`}`, fixed: true });
      await checkMembers(group, folders);
      if (newGroup)
        await checkMembers(newGroup, files);
    } else {
      issues.push({ type: "mixedKinds", group, ids: files, message: `Translation group '${group}' has both folders and files: the files ${fileList} can't be translations of the folders ${folders.map(id => `#${id}`).join(", ")}`, fixed: false });
      for (const part of [folders, files])
        if (part.length > 1) //a single one is only alone once the group is split
          await checkMembers(group, part);
    }
  }

  if (options?.fix)
    for (const issue of issues)
      if (issue.type === "noSiteLang" || issue.type === "alone") {
        for (const id of issue.ids) //recycled objects too (an object alone in its group may be in the recycle bin)
          await whfsType("platform:web.config").set(id, { translationGroup: "" }, { isVisibleEdit: false, ifReadOnly: "update" });
        issue.fixed = true;
      }
  return issues;
}
