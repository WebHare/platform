import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { db, workHasMutex } from "@webhare/whdb";
import { selectFSLink, selectFSWHFSPath } from "@webhare/whdb/src/functions";
import { whfsType } from "./contenttypes";
import { parseLanguageTag } from "@webhare/dompack/src/tree";
import { getApplyTesterForObject } from "./applytester";
import { describeWHFSType } from "./describe";
import { openFile, openFileOrFolder } from "./objects";
import { WHFSError } from "./error";
import { isHistoricWHFSSpace, isRecycleBinWHFSPath } from "./support";

/* Translations are stored in the `alternateLanguages` member of platform:web.config. Every member of a translation
   group stores all *other* members of the group with their language. A page doesn't store its own language: the
   other members list it. Code that needs the language of the page itself (eg. for a self-referencing hreflang) should
   use getOwnLanguage. If nobody lists a page (eg. after a one-way link), its site language is used as its language
   in the group, unless its site has no language or another member already has that language.

   Only live objects and objects in the recycle bin are members of a group. Snapshots (versions) carry a copy of the
   alternateLanguages of the object they were taken from, but aren't language versions themselves, so they are never
   read or written here. */

/** Mutex that callers of updateTranslations and repairTranslations must hold */
export const translationsMutex = "platform:whfs.translations";

/** A stored link to a language version */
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
   * has one (with `isFallback: true`) */
  fallback?: boolean;
}

export interface UpdateTranslationsOptions {
  /** What to do if a file or folder you add already belongs to another translation group: fail (default), move it
   * out of that group, or join that group (its other members are added too, keeping their languages) */
  ifInOtherGroup?: "fail" | "move" | "join";
}

export interface RepairTranslationsOptions {
  /** Also resolve conflicts with fixed rules instead of only reporting them */
  force?: boolean;
  /** Only check the groups these objects belong to (default: all) */
  ids?: number[];
}

export interface TranslationConflict {
  /** langCollision: multiple objects are listed under the same language.
   *  conflictingLang: one object is listed under different languages.
   *  unknownLang: nobody lists an object and its site language can't be used (because its site has no language, or
   *    another member has that language), so its language is unknown */
  type: "langCollision" | "conflictingLang" | "unknownLang";
  /** All members of the affected group */
  group: number[];
  /** Language involved, for langCollision */
  lang?: string;
  /** Objects involved */
  ids: number[];
  message: string;
  /** Only set with force: what was done about it */
  resolution?: string;
}

export interface RepairTranslationsResult {
  /** Objects whose stored list was rewritten. In `before`, id is null for a link to an object that was deleted */
  updated: Array<{ id: number; before: Array<{ lang: string; id: number | null }>; after: TranslationRef[] }>;
  conflicts: TranslationConflict[];
}

/** Stored entry as returned by the WHFS type. link is null if the target was deleted */
type StoredEntry = { lang: string; link: number | null };

interface ObjectInfo {
  id: number;
  link: string | null;
  recycled: boolean;
}

/** The objects found while looking for translation groups */
interface GroupScan {
  /** Groups of linked objects, each sorted by id */
  groups: number[][];
  /** Stored lists of the members */
  stored: Map<number, StoredEntry[]>;
  /** Info about the members */
  info: Map<number, ObjectInfo>;
}

function requireMutex(func: string) {
  if (!workHasMutex(translationsMutex))
    throw new Error(`${func} requires work holding the mutex '${translationsMutex}', eg. beginWork({ mutex: translationsMutex })`);
}

function compareRefs(a: TranslationRef, b: TranslationRef) {
  return a.lang < b.lang ? -1 : a.lang > b.lang ? 1 : a.id - b.id;
}

/** Check whether a language code is a BCP 47 language tag in its canonical casing (eg 'en', 'en-US' or 'zh-Hant-TW') */
export function isValidLangCode(lang: string) {
  try {
    parseLanguageTag(lang);
    return true;
  } catch {
    return false;
  }
}

function formatIds(ids: Iterable<number>) {
  return [...ids].map(id => `#${id}`).join(", ");
}

/** Get information about the objects that can be members of a translation group: live objects and objects in the
 * recycle bin. Objects that don't exist, snapshots and other historic objects are left out */
async function getObjectInfo(ids: Iterable<number>): Promise<Map<number, ObjectInfo>> {
  const idList = [...new Set(ids)];
  if (!idList.length)
    return new Map;

  const rows = await db<PlatformDB>()
    .selectFrom("system.fs_objects")
    .select(["id", selectFSLink().as("link"), selectFSWHFSPath().as("whfsPath")])
    .where("id", "in", idList)
    .execute();

  const result = new Map<number, ObjectInfo>();
  for (const row of rows) {
    const recycled = isRecycleBinWHFSPath(row.whfsPath);
    if (recycled || !isHistoricWHFSSpace(row.whfsPath))
      result.set(row.id, { id: row.id, link: row.link || null, recycled });
  }
  return result;
}

async function readStored(ids: Iterable<number>): Promise<Map<number, StoredEntry[]>> {
  const idList = [...new Set(ids)];
  if (!idList.length)
    return new Map;

  const rows = await whfsType("platform:web.config").enrich(idList.map(id => ({ id })), "id", ["alternateLanguages"]);
  return new Map(rows.map(row => [row.id, row.alternateLanguages ?? []]));
}

/** Find the objects that store translations
 * @param linkingTo - Only return objects whose stored list links to any of these objects, or null for all objects with
 *   stored translations
 */
async function getTranslationOwners(linkingTo: number[] | null): Promise<number[]> {
  if (linkingTo && !linkingTo.length)
    return [];

  const descr = await describeWHFSType("platform:web.config");
  const linkMember = descr.members.find(member => member.name === "alternateLanguages")?.children?.find(member => member.name === "link");
  if (!descr.id || !linkMember)
    throw new Error(`Type 'platform:web.config' has no member 'alternateLanguages.link'`);

  let query = db<PlatformDB>()
    .selectFrom("system.fs_settings")
    .innerJoin("system.fs_instances", "system.fs_instances.id", "system.fs_settings.fs_instance")
    .select("system.fs_instances.fs_object")
    .distinct()
    .where("system.fs_instances.fs_type", "=", descr.id)
    .where("system.fs_settings.fs_member", "=", linkMember.id);
  if (linkingTo)
    query = query.where("system.fs_settings.fs_object", "in", linkingTo);
  return (await query.execute()).map(row => row.fs_object);
}

/** Get the links to existing objects from a stored list, leaving out links to the object itself */
function getLiveRefs(owner: number, entries: StoredEntry[]): TranslationRef[] {
  return entries.filter(entry => entry.link && entry.link !== owner).map(entry => ({ lang: entry.lang, id: entry.link! }));
}

/** Find the translation groups of objects by following links in both directions
 * @param startIds - Objects whose groups to find, or null to find all groups
 */
async function scanGroups(startIds: number[] | null): Promise<GroupScan> {
  const stored = new Map<number, StoredEntry[]>();
  const info = new Map<number, ObjectInfo>();

  if (startIds) {
    // Follow the links from and to the objects we know, until we find no new objects
    const seen = new Set<number>(startIds);
    let frontier = [...seen];
    while (frontier.length) {
      const frontierInfo = await getObjectInfo(frontier);
      const members = frontier.filter(id => frontierInfo.has(id));
      const lists = await readStored(members);
      const next = new Set<number>();
      for (const member of members) {
        info.set(member, frontierInfo.get(member)!);
        stored.set(member, lists.get(member) ?? []);
        for (const ref of getLiveRefs(member, stored.get(member)!))
          next.add(ref.id);
      }
      for (const linker of await getTranslationOwners(members))
        next.add(linker);

      frontier = [...next].filter(id => !seen.has(id));
      for (const id of frontier)
        seen.add(id);
    }
  } else {
    //Only read the lists of objects that actually store translations, not of every object with a platform:web.config
    const lists = [...await readStored(await getTranslationOwners(null))].filter(([, entries]) => entries.length);
    const candidates = new Set<number>();
    for (const [owner, entries] of lists) {
      candidates.add(owner);
      for (const ref of getLiveRefs(owner, entries))
        candidates.add(ref.id);
    }
    for (const [id, objInfo] of await getObjectInfo(candidates))
      info.set(id, objInfo);
    for (const [owner, entries] of lists)
      if (info.has(owner))
        stored.set(owner, entries);
    for (const id of info.keys())
      if (!stored.has(id))
        stored.set(id, []);
  }

  // Group the members using union-find
  const parentOf = new Map<number, number>();
  const findRoot = (node: number): number => {
    let root = node;
    while (parentOf.has(root) && parentOf.get(root) !== root)
      root = parentOf.get(root)!;
    for (let walk = node; walk !== root;) { //path compression
      const next = parentOf.get(walk)!;
      parentOf.set(walk, root);
      walk = next;
    }
    return root;
  };
  for (const [owner, entries] of stored)
    for (const ref of getLiveRefs(owner, entries))
      if (info.has(ref.id) && findRoot(ref.id) !== findRoot(owner))
        parentOf.set(findRoot(ref.id), findRoot(owner));

  const groups = [...Map.groupBy(info.keys(), findRoot).values()].map(group => group.sort((a, b) => a - b));
  return { groups, stored, info };
}

/** Get the site language of objects, if their siteprofiles set one. Recycled objects don't have a site language */
async function getSiteLanguages(members: ObjectInfo[]): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  for (const member of members) {
    if (member.recycled)
      continue;
    const obj = await openFileOrFolder(member.id, { allowMissing: true });
    const lang = obj ? await (await getApplyTesterForObject(obj)).getSiteLanguage({ allowMissing: true }) : null;
    if (lang && isValidLangCode(lang))
      result.set(member.id, lang);
  }
  return result;
}

/** Determine the language of each member of a group and find the conflicts
 * @param scan - The scan that found the group
 * @param force - Determine how to resolve the conflicts (and describe that in the conflicts)
 * @returns The language of each member that stays in the group, the conflicts, and the members that (with force) leave the group
 */
async function analyzeGroup(members: number[], scan: Pick<GroupScan, "stored" | "info">, force: boolean) {
  const conflicts: TranslationConflict[] = [];
  const leaving = new Set<number>();

  // How do the other members list each member?
  const claims = new Map<number, Map<string, number>>(members.map(member => [member, new Map()]));
  for (const owner of members)
    for (const ref of getLiveRefs(owner, scan.stored.get(owner) ?? []))
      claims.get(ref.id)?.set(ref.lang, (claims.get(ref.id)!.get(ref.lang) ?? 0) + 1);

  const countClaims = (member: number) => claims.get(member)!.values().reduce((sum, count) => sum + count, 0);

  // Members that nobody lists get the language of their site, unless another member already has that language
  const unlisted = members.filter(member => !claims.get(member)!.size);
  const siteLangs = await getSiteLanguages(unlisted.map(member => scan.info.get(member)!));
  const listedLangs = new Set(members.flatMap(member => [...claims.get(member)!.keys()]));
  const siteLangUsers = Map.groupBy(siteLangs.keys(), member => siteLangs.get(member)!);

  // Determine the language of each member
  const langOf = new Map<number, string>();
  for (const member of members) {
    const memberClaims = [...claims.get(member)!].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    if (!memberClaims.length) {
      const siteLang = siteLangs.get(member);
      if (siteLang && !listedLangs.has(siteLang) && siteLangUsers.get(siteLang)!.length === 1) {
        langOf.set(member, siteLang);
        continue;
      }

      conflicts.push({
        type: "unknownLang",
        group: members,
        ids: [member],
        message: siteLang
          ? `Nobody lists #${member} and its site language '${siteLang}' is already used by another member of the group`
          : scan.info.get(member)!.recycled
            ? `Nobody lists #${member}, which is in the recycle bin, so its language is unknown`
            : `Nobody lists #${member} and its site has no language, so its language is unknown`,
        resolution: force ? `Removed #${member} from the group` : undefined
      });
      leaving.add(member);
      continue;
    }
    if (memberClaims.length > 1) {
      conflicts.push({
        type: "conflictingLang",
        group: members,
        ids: [member],
        message: `#${member} is listed under different languages: ${memberClaims.map(([lang, count]) => `'${lang}' (${count}x)`).join(", ")}`,
        resolution: force ? `Using '${memberClaims[0][0]}' for #${member}` : undefined
      });
    }
    langOf.set(member, memberClaims[0][0]);
  }

  // Check for multiple members per language
  for (const [lang, langMembers] of Map.groupBy(langOf.keys(), member => langOf.get(member)!)) {
    if (langMembers.length < 2)
      continue;

    const [keep, ...drop] = langMembers.toSorted((a, b) => countClaims(b) - countClaims(a) || a - b);
    const sortedIds = langMembers.toSorted((a, b) => a - b);
    conflicts.push({
      type: "langCollision",
      group: members,
      lang,
      ids: sortedIds,
      message: `Multiple objects are listed as '${lang}': ${formatIds(sortedIds)}`,
      resolution: force ? `Kept #${keep}, removed ${formatIds(drop)} from the group` : undefined
    });
    for (const member of drop) {
      leaving.add(member);
      langOf.delete(member);
    }
  }

  return { langOf, conflicts, leaving };
}

/** Check whether a stored list already contains exactly these translations */
function isStoredSame(current: StoredEntry[], refs: TranslationRef[]) {
  const after = refs.toSorted(compareRefs);
  const currentSorted = current.map(entry => ({ lang: entry.lang, id: entry.link ?? 0 })).sort(compareRefs);
  return currentSorted.length === after.length && currentSorted.every((entry, idx) => entry.lang === after[idx].lang && entry.id === after[idx].id);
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

/** Write the list of translations of an object if it differs from what's stored
 * @param visible - Whether this is a visible edit (updating the modification date and republishing). Only the object
 *   that the caller is changing is updated visibly, syncing the other members of a group is silent.
 * @returns The change made, or null if the stored list was already correct */
async function writeStored(member: ObjectInfo, current: StoredEntry[], refs: TranslationRef[], visible = false) {
  if (isStoredSame(current, refs))
    return null;

  const after = refs.toSorted(compareRefs);
  //Recycled objects are updated too, so their group is still correct if they're restored
  await whfsType("platform:web.config").set(member.id, { alternateLanguages: after.map(ref => ({ lang: ref.lang, link: ref.id })) }, { ifReadOnly: member.recycled ? "update" : "fail", isVisibleEdit: visible && !member.recycled });
  if (!member.recycled) //isVisibleEdit doesn't republish a folder's index document
    await republishMember(member.id, { indexDocOnly: visible });
  return { id: member.id, before: current.map(entry => ({ lang: entry.lang, id: entry.link })), after };
}

/** Get the translations of objects that still exist and aren't in the recycle bin
 * @returns The translations per object, in the order of `ids` */
async function getLiveTranslations(ids: number[], isFallback: boolean): Promise<Translation[][]> {
  const stored = await readStored(ids);
  const refsPerId = ids.map(id => getLiveRefs(id, stored.get(id) ?? []));
  const info = await getObjectInfo(refsPerId.flat().map(ref => ref.id));
  return refsPerId.map(refs => refs
    .filter(ref => info.has(ref.id) && !info.get(ref.id)!.recycled)
    .map(ref => ({ ...ref, link: info.get(ref.id)!.link, isFallback })));
}

/** Get the other members of the translation group of an object, including members in the recycle bin, with their
 * language. Used by the object properties to check changes the same way updateTranslations will.
 * @returns The language of the object itself ("" if unknown) and the other members */
export async function getTranslationGroup(id: number): Promise<{ ownLang: string; members: Array<{ id: number; lang: string }> }> {
  const { groups, stored, info } = await scanGroups([id]);
  const members = groups.find(group => group.includes(id)) ?? [id];
  if (!info.has(id))
    return { ownLang: "", members: [] };
  const { langOf } = await analyzeGroup(members, { stored, info }, false);
  return {
    ownLang: langOf.get(id) ?? "",
    members: members.filter(member => member !== id).map(member => ({ id: member, lang: langOf.get(member) ?? "" }))
  };
}

/** Check translation changes before they're passed to updateTranslations, eg. by the object properties or the WHFS API
 * @param objectId - The object being edited, 0 for a new object
 * @param changes - The changed languages, with id 0 to remove a language. An entry for the object itself sets its own language
 * @param options - ownLang: the language of a new object (objectId 0), as updateTranslations will see it once it's created
 * @returns needFullAccess: the objects (with their paths) whose existing links change, which requires full access to them.
 *   Objects in the recycle bin are left out: rights on the site don't apply there, and their lists are only kept up to
 *   date for a restore.
 *   inOtherGroup: the objects that are added but already belong to another translation group, with the paths of the
 *   other members of that group. Saving joins those groups (after the user confirmed that).
 *   joinConflicts: other members of those groups that can't join, because this group already has a page in their language.
 */
export async function checkTranslationChanges(objectId: number, changes: TranslationRef[], options?: { ownLang?: string }) {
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
    if (!change.id) //removing
      continue;
    if (change.id === objectId) { //setting our own language changes how all other members list us
      if (change.lang !== ourGroup.ownLang)
        for (const member of ourGroup.members)
          needFullAccess.add(member.id);
      continue;
    }

    const theirGroup = (await getTranslationGroup(change.id)).members;
    /* Not linked yet: read access is enough. Intended, as a compromise: linking does write the other page's translations
       and republishes it with an hreflang link back, but it doesn't change any existing link. Requiring full access would
       stop editors from linking to pages in sites they can only read. We may revisit this */
    if (!theirGroup.length)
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

/** Get the language of an object itself: the language its translations list it under, or else its site language.
 * Returns null if neither is known, or if one of its translations already has its site language (a group that needs
 * repair)
 * @param siteLanguage - The site language of the object ("" if its site has no language), if the caller already knows it.
 *   Don't pass the 'en' default of getSiteLanguage() without allowMissing */
export async function getOwnLanguage(id: number, translations: Translation[], siteLanguage?: string): Promise<string | null> {
  const stored = await readStored(translations.map(translation => translation.id));
  for (const entries of stored.values()) {
    const entryForId = entries.find(entry => entry.link === id);
    if (entryForId)
      return entryForId.lang;
  }
  let lang: string | null;
  if (siteLanguage !== undefined)
    lang = siteLanguage || null;
  else {
    const obj = await openFileOrFolder(id, { allowMissing: true });
    lang = obj ? await (await getApplyTesterForObject(obj)).getSiteLanguage({ allowMissing: true }) : null;
  }
  return lang && !translations.some(translation => translation.lang === lang) ? lang : null;
}

/** Get the other language versions of a file or folder
 * @param id - File or folder
 * @param options - Options
 * @returns The other language versions with their URLs, sorted by language. Returns an empty array if there are none.
 *  Leaves out members that were deleted or are in the recycle bin. Returns an empty array for snapshots.
 * @throws WHFSError with code "object-not-found" if the object doesn't exist
 * @example
 * ```ts
 * // /en/deep/privacy is linked to /nl/uw-gegevens, and the folders /en/, /de/ and /nl/ are linked to each other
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
  siteLanguage?: string;
  /** The parent folders to take fallbacks from, closest first, if the caller already knows them (eg. up to the site
   * root, as a page request does). Defaults to all parent folders */
  parents?: number[];
}

/** Get the translations of an object and the language of the object itself (null if unknown, or if neither `fallback`
 * nor `siteLanguage` is set as it isn't needed then).
 * Runs for every page that is rendered, so it reads the stored translations of the object and its parents at once */
export async function getTranslationsAndOwnLanguage(id: number, options: GetTranslationsAndOwnLanguageOptions = {}): Promise<{ ownLang: string | null; translations: Translation[] }> {
  const obj = await db<PlatformDB>().selectFrom("system.fs_objects").select(["parent", selectFSWHFSPath().as("whfsPath")]).where("id", "=", id).executeTakeFirst();
  if (!obj)
    throw new WHFSError("object-not-found", `No such file or folder #${id}`);
  //Snapshots carry a copy of the translations of the object they were taken from, but they aren't language versions
  if (!isRecycleBinWHFSPath(obj.whfsPath) && isHistoricWHFSSpace(obj.whfsPath))
    return { ownLang: null, translations: [] };

  const parents: number[] = [];
  if (options.fallback) {
    if (options.parents)
      parents.push(...options.parents);
    else
      for (let parent = obj.parent; parent;) {
        parents.push(parent);
        const row = await db<PlatformDB>().selectFrom("system.fs_objects").select("parent").where("id", "=", parent).executeTakeFirst();
        parent = row?.parent ?? null;
      }
  }

  const [translations, ...parentTranslations] = await getLiveTranslations([id, ...parents], false);
  const ownLang = options.fallback || options.siteLanguage !== undefined ? await getOwnLanguage(id, translations, options.siteLanguage) : null;

  // Languages we already have, including our own (so a parent's translation can't be listed as one in our language)
  const covered = new Set(translations.map(translation => translation.lang));
  if (ownLang)
    covered.add(ownLang);
  for (const list of parentTranslations) //closest parent first
    for (const translation of list)
      if (!covered.has(translation.lang)) {
        covered.add(translation.lang);
        translations.push({ ...translation, isFallback: true });
      }
  return { ownLang, translations: translations.sort(compareRefs) };
}

/** Get the other objects whose stored translations link to an object: the members whose lists change when it leaves
 * its group.
 * @param options - excludeRecycled: leave out objects in the recycle bin (eg. for rights checks: rights on the site
 *   don't apply to the recycle bin, and their lists are only kept up to date for a restore) */
export async function getTranslationLinkers(id: number, options?: { excludeRecycled?: boolean }): Promise<number[]> {
  const owners = (await getTranslationOwners([id])).filter(owner => owner !== id);
  const info = await getObjectInfo(owners);
  return owners.filter(owner => info.has(owner) && !(options?.excludeRecycled && info.get(owner)!.recycled)).sort((a, b) => a - b);
}

/** Take a file or folder out of its translation group, leaving the other members together.
 *
 * Clears the stored translations of the object and removes the links to it from the other members, without looking at
 * languages. So unlike `updateTranslations(id, { [ownLang]: null })` it also works if the object's own language is
 * unknown or its group needs a repair: the rest of the group is left as it was. The caller must be in a transaction and
 * hold the translations mutex.
 *
 * Only `id` itself is updated visibly (modification date, republishing): the other members are updated silently.
 * @throws WHFSError with code "object-not-found" if the object doesn't exist
 */
export async function leaveTranslationGroup(id: number): Promise<void> {
  requireMutex("leaveTranslationGroup");
  const linkers = await getTranslationLinkers(id);
  const info = await getObjectInfo([id, ...linkers]);
  if (!info.has(id))
    throw new WHFSError("object-not-found", `No such file or folder #${id}`);

  const stored = await readStored([id, ...linkers]);
  await writeStored(info.get(id)!, stored.get(id) ?? [], [], true);
  for (const linker of linkers) {
    const current = stored.get(linker) ?? [];
    const remaining = current.filter(entry => entry.link && entry.link !== id).map(entry => ({ lang: entry.lang, id: entry.link! }));
    await writeStored(info.get(linker)!, current, remaining);
  }
}

/** Add, change or remove language versions of a file or folder.
 *
 * Updates the stored translations of all members of the old and new translation group, so all members link to each
 * other. The caller must be in a transaction and hold the mutex "platform:whfs.translations" (`translationsMutex`), eg.
 * `await beginWork({ mutex: translationsMutex })`.
 *
 * Throws a WHFSError with code "in-other-group" if an object you add already belongs to another group (unless
 * `ifInOtherGroup` is "move" or "join", or when joining fails because both groups have a translation for the same
 * language), and with code "inconsistent-translations" if the current group (or with "join": the other group) has
 * conflicts that repairTranslations needs to resolve first.
 *
 * Only `id` itself is updated visibly (modification date, republishing): the other members are updated silently.
 *
 * @param id - File or folder whose translations to update
 * @param changes - Language codes mapped to the file or folder to use for that language, or null to remove that
 *   language. Language codes are BCP 47 language tags in their canonical casing, eg. 'en' or 'en-US'. Moving an object
 *   to a different language removes it from its old one. If nobody lists `id` yet, its site language is used. Include
 *   the language of `id` itself if its site has no language (or another one), eg `{ nl: nlPage, en: enPage }`
 * @param options - Options
 * @example
 * ```ts
 * await updateTranslations(nlPage, { nl: nlPage, en: enPage }); // start a group
 * await updateTranslations(nlPage, { de: dePage });             // add: the EN and DE pages are updated too
 * await updateTranslations(dePage, { de: null });               // the DE page leaves the group
 * ```
 */
export async function updateTranslations(id: number, changes: Record<string, number | null>, options?: UpdateTranslationsOptions): Promise<void> {
  requireMutex("updateTranslations");
  for (const [lang, target] of Object.entries(changes)) {
    if (!isValidLangCode(lang))
      throw new WHFSError("invalid-argument", `Invalid language code '${lang}', expected a language tag such as 'en' or 'en-US'`);
    if (target !== null && !(Number.isSafeInteger(target) && target > 0))
      throw new WHFSError("invalid-argument", `Invalid object id '${target}' for language '${lang}'`);
  }

  // Determine the current group, following the links of all members (not only those of 'id')
  const { groups, stored, info } = await scanGroups([id]);
  if (!info.get(id) || info.get(id)!.recycled)
    throw new WHFSError("object-not-found", `No such file or folder #${id}`);

  const members = groups.find(group => group.includes(id))!;
  const analysis = await analyzeGroup(members, { stored, info }, false);
  // Not knowing the language of 'id' itself is fine, the changes need to include it then
  const conflicts = analysis.conflicts.filter(conflict => !(conflict.type === "unknownLang" && conflict.ids[0] === id));
  if (conflicts.length)
    throw new WHFSError("inconsistent-translations", `The translations of #${id} need to be repaired first: ${conflicts.map(conflict => conflict.message).join("; ")}`);

  const before = new Map<string, number>([...analysis.langOf].map(([member, lang]) => [lang, member]));

  // Apply the changes
  const after = new Map(before);
  const removeFromAfter = (target: number) => {
    for (const [lang, member] of after)
      if (member === target)
        after.delete(lang);
  };
  for (const [lang, target] of Object.entries(changes)) {
    if (target === null) {
      after.delete(lang);
    } else {
      removeFromAfter(target);
      after.set(lang, target);
    }
  }

  const beforeIds = new Set(members);
  const afterIds = new Set(after.values());
  if (!afterIds.has(id) && !analysis.langOf.has(id) && afterIds.size)
    throw new WHFSError("invalid-argument", `The language of #${id} is unknown, include it in the changes (eg. { nl: ${id} })`);

  // Members in the recycle bin stay in the group, but can't be given another language
  for (const target of Object.values(changes))
    if (target && info.get(target)?.recycled)
      throw new WHFSError("object-not-found", `No such file or folder #${target}`);

  // Verify the added objects and check whether they already belong to another group
  const added = [...afterIds].filter(member => !beforeIds.has(member));
  if (added.length) {
    const addedScan = await scanGroups(added);
    for (const addedId of added) {
      const addedInfo = addedScan.info.get(addedId);
      if (!addedInfo || addedInfo.recycled)
        throw new WHFSError("object-not-found", `No such file or folder #${addedId}`);
      info.set(addedId, addedInfo);
      stored.set(addedId, addedScan.stored.get(addedId) ?? []);

      const otherGroup = addedScan.groups.find(group => group.includes(addedId))!;
      const others = otherGroup.filter(member => !beforeIds.has(member) && !afterIds.has(member));
      if (!others.length)
        continue;
      if (options?.ifInOtherGroup === "join") {
        // Add the other members, with the languages their group gives them
        const otherAnalysis = await analyzeGroup(otherGroup, addedScan, false);
        // Not knowing the language of the added object is fine, the changes give it one
        const otherConflicts = otherAnalysis.conflicts.filter(conflict => !(conflict.type === "unknownLang" && conflict.ids[0] === addedId));
        if (otherConflicts.length)
          throw new WHFSError("inconsistent-translations", `The translations of #${addedId} need to be repaired first: ${otherConflicts.map(conflict => conflict.message).join("; ")}`);
        for (const other of others) {
          const lang = otherAnalysis.langOf.get(other)!;
          if (after.has(lang))
            throw new WHFSError("in-other-group", `#${addedId} can't join: both #${after.get(lang)} and #${other} are a translation for '${lang}'`);
          after.set(lang, other);
          afterIds.add(other);
          info.set(other, addedScan.info.get(other)!);
          stored.set(other, addedScan.stored.get(other) ?? []);
        }
        continue;
      }
      if (options?.ifInOtherGroup !== "move")
        throw new WHFSError("in-other-group", `#${addedId} already has translations (${formatIds(others)})`);

      // Take it out of its old group. Update addedScan.stored too: the next added object may come from the same group
      for (const other of others) {
        const otherList = addedScan.stored.get(other) ?? [];
        const newRefs = getLiveRefs(other, otherList).filter(ref => ref.id !== addedId && addedScan.info.has(ref.id));
        await writeStored(addedScan.info.get(other)!, otherList, newRefs);
        addedScan.stored.set(other, newRefs.map(ref => ({ lang: ref.lang, link: ref.id })));
      }
    }
  }

  // Removed members leave the group, the remaining members all get each other
  for (const member of beforeIds)
    if (!afterIds.has(member))
      await writeStored(info.get(member)!, stored.get(member) ?? [], [], member === id);

  const group: TranslationRef[] = [...after].map(([lang, member]) => ({ lang, id: member }));
  for (const member of afterIds)
    await writeStored(info.get(member)!, stored.get(member) ?? [], group.length > 1 ? group.filter(ref => ref.id !== member) : [], member === id);
}

/** Check and repair translation groups.
 *
 * Fills in missing links (using the site language for objects that nobody lists), removes links to deleted objects and reports conflicts that need a decision: an object listed
 * under different languages, multiple objects listed under the same language, or an object that nobody lists while its
 * site language can't be used.
 * Groups with conflicts are left alone, unless `force` is set. Groups that only contain recycled objects are skipped.
 *
 * With `force`:
 * - an object listed under different languages gets the language most members list it under (on a tie: the
 *   alphabetically first language)
 * - if multiple objects have the same language, the one listed by most members stays (on a tie: the lowest id), the
 *   others leave the group
 * - an object whose language is unknown leaves the group
 *
 * The caller must be in a transaction and hold the mutex "platform:whfs.translations" (`translationsMutex`).
 */
export async function repairTranslations(options?: RepairTranslationsOptions): Promise<RepairTranslationsResult> {
  requireMutex("repairTranslations");
  const scan = await scanGroups(options?.ids ?? null);
  const result: RepairTranslationsResult = { updated: [], conflicts: [] };

  for (const members of scan.groups) {
    const plan = await planGroupRepair(members, scan, options?.force ?? false);
    result.conflicts.push(...plan.conflicts);
    if (plan.conflicts.length && !options?.force)
      continue; //needs manual intervention

    for (const write of plan.writes) {
      const change = await writeStored(scan.info.get(write.member)!, scan.stored.get(write.member) ?? [], write.refs);
      if (change)
        result.updated.push(change);
    }
  }

  result.updated.sort((a, b) => a.id - b.id);
  return result;
}

/** Find the translation groups that repairTranslations would change or report conflicts for. This only reads, so run it
 * outside a transaction before a full repair: that keeps the transaction (and the mutex) short
 * @returns The members of those groups, to pass as `ids` to repairTranslations
 */
export async function findTranslationsToRepair(): Promise<number[]> {
  const scan = await scanGroups(null);
  const ids: number[] = [];
  for (const members of scan.groups) {
    const plan = await planGroupRepair(members, scan, false);
    if (plan.conflicts.length || plan.writes.length)
      ids.push(...members);
  }
  return ids.sort((a, b) => a - b);
}

/** Determine what repairTranslations needs to do for a group
 * @returns The conflicts in the group, and the lists that need to be written (only those that differ from what's stored)
 */
async function planGroupRepair(members: number[], scan: GroupScan, force: boolean): Promise<{ conflicts: TranslationConflict[]; writes: Array<{ member: number; refs: TranslationRef[] }> }> {
  if (members.every(member => scan.info.get(member)!.recycled))
    return { conflicts: [], writes: [] }; //only recycled objects, nobody will see this group

  let conflicts: TranslationConflict[] = [];
  let wanted: Array<{ member: number; refs: TranslationRef[] }>;
  if (members.length < 2) { //only links to itself or to deleted objects
    wanted = [{ member: members[0], refs: [] }];
  } else {
    const analysis = await analyzeGroup(members, scan, force);
    conflicts = analysis.conflicts;
    const group: TranslationRef[] = [...analysis.langOf].map(([member, lang]) => ({ lang, id: member }));
    wanted = members.map(member => ({ member, refs: analysis.leaving.has(member) || group.length < 2 ? [] : group.filter(ref => ref.id !== member) }));
  }
  return { conflicts, writes: wanted.filter(write => !isStoredSame(scan.stored.get(write.member) ?? [], write.refs)) };
}
