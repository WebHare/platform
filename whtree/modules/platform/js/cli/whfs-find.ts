/* Support for `wh whfs find-instances` */

import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { CLIRuntimeError } from "@webhare/cli";
import { loadlib } from "@webhare/harescript";
import { exportFileAsFetch } from "@webhare/services";
import type { ExportOptions } from "@webhare/services/src/descriptor";
import { db, runInWork } from "@webhare/whdb";
import { selectFSHighestParent, selectFSIsActive, selectFSLink, selectFSPublish, selectFSWHFSPath } from "@webhare/whdb/src/functions";
import { openType } from "@webhare/whfs/src/contenttypes";
import { isHistoricWHFSSpace } from "@webhare/whfs/src/path-support";
import { nameToCamelCase, omit } from "@webhare/std";
import type { CSPContentType } from "@webhare/whfs/src/siteprofiles";
import { getBestMatch } from "@webhare/js-api-tools";
import YAML from "yaml";
import { filterWHFSTypes, getAllContentTypes, getMetaTypeCategory, getSiteProfileMetaType, getTypeName, type MetaTypeCategory, type WHFSTypeOrMask } from "./whfs-types";
import { resolveWHFSPathArrayArgument } from "./cli-tools";
import { formatTable } from "./output";

/** How an object refers to the type we're looking for:
 * - object: the object itself is of this type (eg. a form file, or a widget stored as a file)
 * - instance: the object has instance data of this type (eg. a folder with a 'settings' WHFS type)
 * - embedded: the type is embedded in another instance of the object, eg. a widget in a rich text document
 */
export type FoundInstanceSource = "object" | "instance" | "embedded";

export interface FoundObjectRef {
  id: number;
  whfsPath: string;
  link: string;
  isFolder: boolean;
}

/** The information about a found instance, as passed to the --where expression as 'obj' */
export interface FoundInstanceInfo extends FoundObjectRef {
  /** The WHFS type that was found */
  type: string;
  name: string;
  /** Type of the object (file or folder type) holding the instance */
  objectType: string;
  /** Id of the site containing the object, null if not in a site */
  siteId: number | null;
  source: FoundInstanceSource;
  /** For embedded instances: the types and members containing it, outermost first and separated by '/', eg.
   * platform:filetypes.richdocument#data for a widget in a rich text document, or
   * platform:filetypes.richdocument#data/mymodule:mywidget#items.text for a widget inside rich text in an array member of
   * another widget */
  embeddedIn?: string;
  /** For embedded instances: fs_settings id (pass to openType().getBySettingId to get the data) */
  settingId?: number;
}

export interface FoundInstance extends FoundInstanceInfo {
  data?: Record<string, unknown>;
  /** For objects of a widget type: objects referring to this widget file, eg. using an 'insert snippet' widget */
  referredBy?: FoundObjectRef[];
}

export interface FindInstancesOptions {
  /** JavaScript expression to filter with. Receives the instance data as '$' and the object info as 'obj' */
  where?: string;
  /** Members to load and return. '*' selects all members */
  select?: string[];
  /** Only return objects inside one of these folders (WHFS paths) */
  startFolders?: string[];
  /** Also return objects in the recycle bin, versions and drafts */
  all?: boolean;
  /** Options for exporting the selected data. If not set, the data is returned in 'get' format */
  exportOptions?: ExportOptions & { export: true };
}

/** An error caused by the user's input, eg. an invalid --where expression or an unknown member */
export class FindInstancesError extends Error { }

type WhereFunction = ($: Record<string, unknown>, obj: FoundInstanceInfo) => unknown;

function compileWhere(expr: string): WhereFunction {
  try {
    //Evaluating the user's expression is the whole point of --where. This is a CLI tool so the user can already run any code
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    return new Function("$", "obj", `"use strict"; return (${expr}\n);`) as WhereFunction;
  } catch (e) {
    throw new FindInstancesError(`Invalid --where expression: ${(e as Error).message}`);
  }
}

/** Thrown to abort a --where evaluation that touched a member which hasn't been loaded yet */
class NeedMoreMembersError extends Error { }

/** Evaluate the --where expression against (possibly partially) loaded instance data.
 *
 * The expression gets a read-only proxy as '$' which records any access to members that aren't loaded yet. We don't
 * try to figure out in advance which members an expression uses: we just run it, and if it touched unloaded members
 * we report them so the caller can load them and try again. Listing the keys (Object.keys, spreading, JSON.stringify)
 * requires all members.
 *
 * @param where - Compiled expression
 * @param data - Instance data. Must contain all members in 'loaded'
 * @param loaded - Members that are loaded into data
 * @param memberNames - All members of the type
 * @param knownMembers - All members of the types being searched. Reading other members is an error, as they're probably mistyped
 * @param obj - Object info to pass to the expression
 * @returns The expression's result, or the members to load before evaluating again
 */
function evaluateWhere(where: WhereFunction, data: Record<string, unknown>, loaded: ReadonlySet<string>, memberNames: readonly string[], knownMembers: ReadonlySet<string>, obj: FoundInstanceInfo): { result: unknown } | { missing: Set<string> } {
  const missing = new Set<string>();
  let unknownMember: string | undefined;
  //Reading a member that none of the types has. Properties of plain objects (eg. toString) and those probed by the runtime are fine
  const isUnknown = (target: object, key: string | symbol): key is string =>
    typeof key === "string" && !knownMembers.has(key) && !(key in target) && !["toJSON", "then"].includes(key);
  const need = (names: string[]): never => {
    for (const name of names)
      missing.add(name);
    throw new NeedMoreMembersError(`Members not loaded yet: ${names.join(", ")}`);
  };
  const isUnloaded = (key: string | symbol): key is string => typeof key === "string" && memberNames.includes(key) && !loaded.has(key);

  const $ = new Proxy(data, {
    get: (target, key) => {
      if (isUnloaded(key))
        return need([key]);
      if (isUnknown(target, key)) {
        unknownMember = key;
        throw new FindInstancesError(`No such member`); //reported after the evaluation, as the expression might catch this
      }
      return Reflect.get(target, key);
    },
    has: (target, key) => isUnloaded(key) ? need([key]) : Reflect.has(target, key),
    getOwnPropertyDescriptor: (target, key) => isUnloaded(key) ? need([key]) : Reflect.getOwnPropertyDescriptor(target, key),
    ownKeys: target => {
      const unloaded = memberNames.filter(name => !loaded.has(name));
      return unloaded.length ? need(unloaded) : Reflect.ownKeys(target);
    },
    //'$' is read-only, as we reuse the data for the next evaluation. Returning false makes these throw in strict mode
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    setPrototypeOf: () => false,
  });

  let outcome: { result: unknown } | { missing: Set<string> } | { error: Error };
  try {
    const result = where($, Object.freeze({ ...obj })); //a copy, as 'obj' is also what we output
    //If the expression caught our exception, the result isn't trustworthy either
    outcome = missing.size ? { missing } : { result };
  } catch (e) {
    outcome = missing.size ? { missing } : { error: e as Error };
  }
  if (unknownMember !== undefined) { //even if the expression caught our exception
    const bestMatch = getBestMatch(unknownMember, [...knownMembers]);
    throw new FindInstancesError(`--where expression uses unknown member '${unknownMember}'${bestMatch ? `, did you mean '${bestMatch}'?` : ""}`);
  }
  if ("error" in outcome)
    throw new FindInstancesError(`--where expression failed for ${obj.whfsPath} (#${obj.id}): ${outcome.error.message}`);
  return outcome;
}

/** Check that every selected member exists in at least one of the types
 * @param typeMembers - Member names per type
 * @param select - Selected members
 */
function validateSelect(typeMembers: string[][], select: string[]) {
  const allMembers = [...new Set(typeMembers.flat())].sort();
  for (const name of select)
    if (name !== "*" && !allMembers.includes(name))
      throw new FindInstancesError(`No such member '${name}', available members: ${allMembers.join(", ")}`);
}

/** Get information about objects, without their links (calculating links is relatively expensive, see getLinks) */
async function getObjectInfo(ids: number[]) {
  return new Map((await queryObjectInfo(ids)).map(row => [row.id, row]));
}

function queryObjectInfo(ids: number[]) {
  return db<PlatformDB>()
    .selectFrom("system.fs_objects")
    .select(["id", "name", "isfolder", "type"])
    .select(selectFSWHFSPath().as("whfsPath"))
    .select(selectFSIsActive().as("isActive"))
    .select(selectFSPublish().as("isPublished"))
    .select(selectFSHighestParent().as("siteId"))
    .where("id", "in", ids)
    .execute();
}

type ObjectInfo = Awaited<ReturnType<typeof queryObjectInfo>>[number];

/** Get the links of objects
 * @returns Map of object id to its link ('' if it has none)
 */
async function getLinks(ids: number[]): Promise<Map<number, string>> {
  if (!ids.length)
    return new Map;
  const rows = await db<PlatformDB>().selectFrom("system.fs_objects").select("id").select(selectFSLink().as("link")).where("id", "in", ids).execute();
  return new Map(rows.map(row => [row.id, row.link]));
}

/** Get the 'embeddedIn' paths of embedded instances, see FoundInstanceInfo
 * @param settingIds - fs_settings ids of the embedded instances
 * @param getName - Function returning the name of a type
 * @returns Map of setting id to its path
 */
async function getEmbeddedPaths(settingIds: number[], getName: (typeId: number | null) => string): Promise<Map<number, string>> {
  //Load the settings and all their parents. An embedded instance's setting may be nested in array members and other embedded instances
  const settings = new Map<number, { parent: number | null; fs_member: number; instancetype: number | null }>();
  for (let todo = settingIds; todo.length;) {
    const rows = await db<PlatformDB>().selectFrom("system.fs_settings").select(["id", "parent", "fs_member", "instancetype"]).where("id", "in", todo).execute();
    for (const row of rows)
      settings.set(row.id, row);
    todo = [...new Set(rows.map(row => row.parent).filter(parent => parent !== null && !settings.has(parent)))] as number[];
  }

  //Load the members of these settings, and the array members containing them
  const members = new Map<number, { name: string; fs_type: number; parent: number | null }>();
  for (let todo = [...new Set([...settings.values()].map(setting => setting.fs_member))]; todo.length;) {
    const rows = await db<PlatformDB>().selectFrom("system.fs_members").select(["id", "name", "fs_type", "parent"]).where("id", "in", todo).execute();
    for (const row of rows)
      members.set(row.id, row);
    todo = [...new Set(rows.map(row => row.parent).filter(parent => parent !== null && !members.has(parent)))] as number[];
  }

  const getMemberPath = (memberId: number): string => {
    const member = members.get(memberId);
    return member ? (member.parent ? getMemberPath(member.parent) + "." : "") + nameToCamelCase(member.name) : String(memberId); //fs_members stores the HareScript names
  };

  //Every setting holding an instance (the embedded instance itself and the instances containing it) adds the type and member it's stored in
  return new Map(settingIds.map(settingId => {
    const path: string[] = [];
    for (let setting = settings.get(settingId); setting; setting = setting.parent ? settings.get(setting.parent) : undefined)
      if (setting.instancetype !== null)
        path.unshift(`${getName(members.get(setting.fs_member)?.fs_type ?? null)}#${getMemberPath(setting.fs_member)}`);
    return [settingId, path.join("/")];
  }));
}

type MemberLoader = (keys: number[], members: string[], exportOptions?: ExportOptions & { export: true }) => Promise<Array<Record<string, unknown>>>;

/** Create a function loading members of instances
 * @param enrich - enrich() or enrichBySettingId() of the accessor
 * @returns Function returning the requested members for each key, in the same order as the keys
 */
function createMemberLoader(enrich: (data: Array<{ key: number }>, field: "key", properties: never[], options?: ExportOptions) => Promise<Array<{ key: number }>>): MemberLoader {
  return async (keys, members, exportOptions) => {
    //enrich() can't type member names for an untyped accessor, so cast them
    const rows = await enrich(keys.map(key => ({ key })), "key", members as never[], exportOptions);
    return rows.map(row => omit(row, ["key"]));
  };
}

/** Filter candidates using the --where expression, loading only the members it needs
 *
 * Filters in rounds: evaluate the expression for all candidates, load the members it needed but which weren't loaded
 * yet, and evaluate again for the candidates that needed them. Every round loads at least one more member, and all
 * candidates still pending have all members in 'loaded'
 * @param candidates - Candidates to filter
 * @param where - Compiled expression
 * @param memberNames - All members of the type
 * @param knownMembers - All members of the types being searched
 * @param load - Function loading members for candidates
 * @returns The candidates matching the expression
 */
async function filterByWhere<T extends { key: number; found: FoundInstanceInfo }>(candidates: T[], where: WhereFunction, memberNames: string[], knownMembers: ReadonlySet<string>, load: MemberLoader): Promise<T[]> {
  const loaded = new Set<string>();
  const matches: T[] = [];
  let pending = candidates.map(item => ({ item, data: {} as Record<string, unknown> }));
  while (pending.length) {
    const missing = new Set<string>();
    const retry: typeof pending = [];
    for (const entry of pending) {
      const outcome = evaluateWhere(where, entry.data, loaded, memberNames, knownMembers, entry.item.found);
      if ("missing" in outcome) {
        outcome.missing.forEach(name => missing.add(name));
        retry.push(entry);
      } else if (outcome.result)
        matches.push(entry.item);
    }

    if (retry.length) {
      const newData = await load(retry.map(entry => entry.item.key), [...missing]);
      newData.forEach((row, idx) => Object.assign(retry[idx].data, row));
      missing.forEach(name => loaded.add(name));
    }
    pending = retry;
  }
  return matches;
}

/** What we need to know about the types we're searching, set up once per search */
interface SearchContext {
  /** Member names per type id */
  typeMembers: Map<number, string[]>;
  /** Members of all types we're searching */
  knownMembers: Set<string>;
  /** Compiled --where expression */
  where: WhereFunction | null;
  /** Get the name of a type, by id */
  getName: (typeId: number | null) => string;
}

async function createSearchContext(types: CSPContentType[], where: string | undefined): Promise<SearchContext> {
  const typeMembers = new Map(await Promise.all(types.map(async type => [type.id, (await openType(type.namespace).describe()).members.map(m => m.name)] as const)));
  const allTypes = new Map(getAllContentTypes().map(t => [t.id, t]));
  return {
    typeMembers,
    knownMembers: new Set([...typeMembers.values()].flat()),
    where: where ? compileWhere(where) : null,
    getName: (typeId: number | null) => {
      const found = typeId ? allTypes.get(typeId) : undefined;
      return found ? getTypeName(found) : typeId ? String(typeId) : "";
    }
  };
}

/** Find the objects using a type and apply the scope (startFolders, all) and the where expression
 * @param type - Type to look for
 * @param context - Search context for all types being searched
 * @param options - Search options. If 'referrals' is set, also look up the objects referring to widget files of this type
 *   and return them in 'referredBy'. If 'links' is set, look up the links of the found objects
 * @returns The matching instances, without their data
 */
async function gatherInstances(type: CSPContentType, context: SearchContext, options: Omit<FindInstancesOptions, "where" | "select" | "exportOptions"> & { referrals: boolean; links: boolean }) {
  const { where, getName, knownMembers } = context;
  const accessor = openType(type.namespace);
  const memberNames = context.typeMembers.get(type.id)!;
  const isWidgetType = getMetaTypeCategory(getSiteProfileMetaType(type)) === "widget";

  // Gather candidates: objects of this type, objects with an instance of this type, settings embedding this type
  const [ofType, withInstance, embedded] = await Promise.all([
    db<PlatformDB>().selectFrom("system.fs_objects").select("id").where("type", "=", type.id).execute(),
    db<PlatformDB>().selectFrom("system.fs_instances").select("fs_object").where("fs_type", "=", type.id).execute(),
    db<PlatformDB>().selectFrom("system.fs_settings")
      .innerJoin("system.fs_instances", "system.fs_instances.id", "system.fs_settings.fs_instance")
      .select(["system.fs_settings.id as settingId", "system.fs_instances.fs_object"])
      .where("system.fs_settings.instancetype", "=", type.id)
      .orderBy("system.fs_settings.id")
      .execute()
  ]);

  const ofTypeIds = new Set(ofType.map(row => row.id));
  const objectIds = new Set([...ofTypeIds, ...withInstance.map(row => row.fs_object)]);

  // Objects referring to widget files of this type (eg. using an 'insert snippet' widget)
  const referrals = options.referrals && isWidgetType && ofTypeIds.size ? await db<PlatformDB>()
    .selectFrom("system.fs_settings")
    .innerJoin("system.fs_instances", "system.fs_instances.id", "system.fs_settings.fs_instance")
    .select(["system.fs_settings.fs_object as target", "system.fs_instances.fs_object as referrer"])
    .where("system.fs_settings.fs_object", "in", [...ofTypeIds])
    .execute() : [];

  const objInfo = await getObjectInfo([...new Set([...objectIds, ...embedded.map(row => row.fs_object), ...referrals.map(row => row.referrer)])]);

  const startPaths = options.startFolders?.map(path => path.toUpperCase().endsWith("/") ? path.toUpperCase() : path.toUpperCase() + "/");
  //Is the object live, ie. not in the recycle bin or versions/drafts storage (unless we want all objects)
  const isLive = (info: ObjectInfo | undefined): info is ObjectInfo =>
    Boolean(info && (options.all || (info.isActive && !isHistoricWHFSSpace(info.whfsPath))));
  const inScope = (info: ObjectInfo | undefined): info is ObjectInfo =>
    isLive(info) && (!startPaths?.length || startPaths.some(path => info.whfsPath.toUpperCase().startsWith(path)));

  //Apply the scope before looking up links and embedding paths, as they're only needed for the objects in scope
  const directInScope = [...objectIds].map(id => objInfo.get(id)).filter(inScope);
  const embeddedInScope = embedded.filter(row => inScope(objInfo.get(row.fs_object)));
  const links = options.links ? await getLinks([...new Set([...directInScope.map(info => info.id), ...embeddedInScope.map(row => row.fs_object)])]) : new Map<number, string>();
  const embeddedPaths = await getEmbeddedPaths(embeddedInScope.map(row => row.settingId), getName);

  const typeName = getTypeName(type);
  const makeInfo = (info: ObjectInfo, source: FoundInstanceSource): FoundInstanceInfo => ({
    type: typeName,
    id: info.id,
    whfsPath: info.whfsPath,
    link: links.get(info.id) ?? "",
    isFolder: info.isfolder,
    name: info.name,
    objectType: getName(info.type),
    siteId: info.siteId,
    source,
  });

  const loadDirect = createMemberLoader((data, field, properties, opts) => accessor.enrich(data, field, properties, opts));
  const loadEmbedded = createMemberLoader((data, field, properties, opts) => accessor.enrichBySettingId(data, field, properties, opts));

  // Direct instances (and objects of the type without stored instance data, which get the defaults)
  let directMatches = directInScope.map(info => ({ key: info.id, found: makeInfo(info, ofTypeIds.has(info.id) ? "object" : "instance") as FoundInstance }));
  if (where)
    directMatches = await filterByWhere(directMatches, where, memberNames, knownMembers, loadDirect);

  //Referrers depend on the found widget files, so they're not limited to the start folders
  const matchedIds = new Set(directMatches.map(match => match.found.id));
  const foundReferrals = referrals.filter(r => r.target !== null && matchedIds.has(r.target)).map(r => ({ ...r, info: objInfo.get(r.referrer) })).filter(r => isLive(r.info));
  const referralsByTarget = Map.groupBy(foundReferrals, r => r.target);
  const referrerLinks = options.links ? await getLinks([...new Set(foundReferrals.map(r => r.referrer))]) : new Map<number, string>();
  const direct = directMatches.map(({ found }) => {
    if (options.referrals && isWidgetType && ofTypeIds.has(found.id))
      found.referredBy = [...new Set((referralsByTarget.get(found.id) ?? []).map(({ info }) => info!))] //an object can refer to the same widget file from multiple members
        .map((info): FoundObjectRef => ({ id: info.id, whfsPath: info.whfsPath, link: referrerLinks.get(info.id) ?? "", isFolder: info.isfolder }));
    return found;
  });

  // Embedded instances (widgets inside rich text, members of type 'instance')
  let embeddedMatches = embeddedInScope.map(row => ({
    key: row.settingId,
    found: { ...makeInfo(objInfo.get(row.fs_object)!, "embedded"), embeddedIn: embeddedPaths.get(row.settingId), settingId: row.settingId } as FoundInstance & { settingId: number }
  }));
  if (where)
    embeddedMatches = await filterByWhere(embeddedMatches, where, memberNames, knownMembers, loadEmbedded);

  return { direct, embedded: embeddedMatches.map(({ found }) => found), loadDirect, loadEmbedded };
}

/** Find the files and folders using one or more types
 * @param types - Types to look for
 * @param options - Search options. A selected member only needs to exist in one of the types
 * @returns The found instances, sorted by path
 */
export async function findInstances(types: CSPContentType[], options: FindInstancesOptions): Promise<FoundInstance[]> {
  const context = await createSearchContext(types, options.where);
  if (options.select?.length) //validate before doing the actual work
    validateSelect([...context.typeMembers.values()], options.select);

  const results: FoundInstance[] = [];
  for (const type of types) {
    const { direct, embedded, loadDirect, loadEmbedded } = await gatherInstances(type, context, { ...options, referrals: true, links: true });
    const typeMembers = context.typeMembers.get(type.id)!;
    const select = options.select?.includes("*") ? typeMembers : options.select?.filter(name => typeMembers.includes(name)) ?? [];
    if (select.length) { //only load the selected members, but load them in bulk
      const directData = await loadDirect(direct.map(found => found.id), select, options.exportOptions);
      direct.forEach((found, pos) => found.data = directData[pos]);
      const embeddedData = await loadEmbedded(embedded.map(found => found.settingId), select, options.exportOptions);
      embedded.forEach((found, pos) => found.data = embeddedData[pos]);
    }
    results.push(...direct, ...embedded);
  }

  return results.sort((lhs, rhs) => lhs.whfsPath.localeCompare(rhs.whfsPath) || lhs.type.localeCompare(rhs.type) || (lhs.settingId ?? 0) - (rhs.settingId ?? 0));
}

export interface FoundInstanceCount {
  /** Number of files and folders of this type */
  objects: number;
  /** Number of files and folders with instance data of this type, not counting the objects of this type */
  instances: number;
  /** Number of embedded instances of this type, eg. widgets inside rich text. One document can embed a type multiple times */
  embedded: number;
  /** Number of distinct files and folders using this type in any of the above ways */
  total: number;
}

/** Count the files and folders that would be returned by findInstances
 * @param types - Types to look for
 * @param options - Search options
 * @returns The counts per type, in the order of the types
 */
export async function countInstances(types: CSPContentType[], options: Omit<FindInstancesOptions, "select" | "exportOptions">): Promise<Array<{ type: string } & FoundInstanceCount>> {
  const context = await createSearchContext(types, options.where);
  const counts = [];
  for (const type of types) {
    //only calculate links if the where expression may need them
    const { direct, embedded } = await gatherInstances(type, context, { ...options, referrals: false, links: Boolean(options.where) });
    counts.push({
      type: getTypeName(type),
      objects: direct.filter(found => found.source === "object").length,
      instances: direct.filter(found => found.source === "instance").length,
      embedded: embedded.length,
      total: new Set([...direct, ...embedded].map(found => found.id)).size
    });
  }
  return counts;
}


/** Schedule republishing of the found objects (and the objects referring to them). For folders the files directly in them are republished
 * @returns Number of files and folders scheduled
 */
export async function republishFoundInstances(found: FoundInstance[]): Promise<{ files: number; folders: number }> {
  const objects = new Map<number, FoundObjectRef>();
  for (const item of found)
    for (const ref of [item, ...item.referredBy ?? []])
      objects.set(ref.id, ref);

  const info = await getObjectInfo([...objects.keys()]);
  const control = loadlib("mod::publisher/lib/control.whlib");
  const result = { files: 0, folders: 0 };
  await runInWork(async () => {
    for (const obj of objects.values()) {
      if (obj.isFolder) { //Only the files directly in the folder, not its subfolders: a folder found for its folder settings could be a site root
        await control.scheduleFolderRepublish(obj.id, false);
        ++result.folders;
      } else if (info.get(obj.id)?.isPublished) {
        await control.scheduleFileRepublish(obj.id);
        ++result.files;
      }
    }
  });
  return result;
}

/** The options of `wh whfs find-instances` */
export interface FindInstancesCLIOptions {
  all: boolean;
  ids: boolean;
  republish: boolean;
  count: boolean;
  json: boolean;
  where?: string;
  select?: string[];
  startFolder?: string[];
  kind?: MetaTypeCategory[];
  resources: "fetch" | "base64";
}

/** Run a search, reporting errors in the user's input as plain CLI errors */
async function runSearch<T>(search: () => Promise<T>): Promise<T> {
  try {
    return await search();
  } catch (e) {
    throw e instanceof FindInstancesError ? new CLIRuntimeError(e.message) : e;
  }
}

/** Implements `wh whfs find-instances`: validates the options, runs the search and prints the results */
export async function runFindInstances(typeArg: WHFSTypeOrMask, opts: FindInstancesCLIOptions): Promise<void> {
  if (opts.count) {
    const conflicting = [opts.ids && "--ids", opts.select?.length && "--select", opts.republish && "--republish"].filter(Boolean);
    if (conflicting.length)
      throw new CLIRuntimeError(`--count cannot be combined with ${conflicting.join(", ")}`);
  }
  if (opts.ids && opts.select?.length)
    throw new CLIRuntimeError(`--ids cannot be combined with --select`);

  const types = filterWHFSTypes(typeArg.types, { categories: opts.kind });
  if (!types.length)
    throw new CLIRuntimeError(`No WHFS types of kind ${opts.kind!.map(kind => `'${kind}'`).join(", ")} match '${typeArg.input}'`);

  const startFolders = await resolveWHFSPathArrayArgument(opts.startFolder ?? []);
  const notAFolder = startFolders.find(folder => !folder.isFolder);
  if (notAFolder)
    throw new CLIRuntimeError(`'${notAFolder.whfsPath}' is not a folder`);

  if (opts.count) {
    const counts = await runSearch(() => countInstances(types, { where: opts.where, startFolders: startFolders.map(folder => folder.whfsPath), all: opts.all }));
    counts.sort((lhs, rhs) => rhs.total - lhs.total || lhs.type.localeCompare(rhs.type));
    if (opts.json)
      console.log(JSON.stringify(counts, null, 2));
    else
      console.log(formatTable(counts));
    return;
  }

  const found = await runSearch(() => findInstances(types, {
    where: opts.where,
    select: opts.select,
    startFolders: startFolders.map(folder => folder.whfsPath),
    all: opts.all,
    exportOptions: opts.resources === "fetch" ? { export: true, exportFile: exportFileAsFetch } : { export: true }
  }));

  if (opts.ids)
    process.stdout.write([...new Set(found.map(item => item.id))].map(id => `${id}\n`).join(""));
  else if (opts.json)
    console.log(JSON.stringify(found, null, 2));
  else
    process.stdout.write(found.length ? YAML.stringify(found) : "");

  if (opts.republish) {
    const scheduled = await republishFoundInstances(found);
    console.error(`Scheduled ${scheduled.folders} folder(s) and ${scheduled.files} file(s) for republication`);
  }
}
