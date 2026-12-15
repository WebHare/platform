import * as kysely from "kysely";
import { db, isWorkOpen, runInWork, uploadBlob } from "@webhare/whdb";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import type { } from "@mod-platform/generated/ts/whfstypes.ts";
import { __openWHFSObj } from "./objects";
import { getWHFSDescendantIds, isHistoricWHFSSpace } from "./support";
import { getData, setData, type CodecExportMemberType, type CodecGetMemberType, type CodecImportMemberType, type EncodedFSSetting, type MemberType } from "./codecs";
import { addMissingScanData, decodeEmbeddedScanData, decodeScanData, getUnifiedCC, ResourceDescriptor, type ExportOptions, type ImportOptions, type WebHareDBLocation } from "@webhare/services/src/descriptor";
import { appendToArray, compareProperties, convertWaitPeriodToDate, nameToCamelCase, omit, throwError, type WaitPeriod } from "@webhare/std";
import { SettingsStorer } from "@webhare/wrd/src/entitysettings";
import { describeWHFSType, type FSSettingsRow } from "./describe";
import type { WebHareBlob } from "@webhare/services";

// @ts-ignore -- this file is only accessible when this is file loaded from a module (not from the platform tsconfig). this line *must* remain a @ts-ignore
import type { } from "wh:ts/whfstypes.ts";
import { CSPMemberType } from "./siteprofiles";
import { whfsFinishHandler } from "./finishhandler";
import type { dbLoc } from "@webhare/services/src/symbols";

// We keep this internal, we might want cq like to restructure this API in the future
export interface WHFSTypes {
}

/** All (short) names of the WHFS types in this installation */
export type WHFSTypeName = keyof WHFSTypes;

export type WHFSMetaType = "fileType" | "folderType" | "widgetType";

/** WHFS Type copy/clone mode */
export type WHFSCloneMode = "onCopy" | "onArchive" | "onDraft" | "never";

/** Generic instance data format */
export type InstanceData = { [key in string]: CodecGetMemberType };

/** Generic instance source format */
export type InstanceSource = {
  whfsType: WHFSTypeName | string;
  data?: { [key in string]?: CodecImportMemberType };
  [dbLoc]?: WebHareDBLocation;
};

/** Generic instance export format */
export type ExportedInstance = {
  whfsType: WHFSTypeName | string;
  data?: { [key in string]?: CodecExportMemberType };
};

/** The result of a .get() operation on an instance of a specific type
  * @example let webdesigns: TypedInstanceData<"platform:web.sitesettings">["webfeatures"] = …;
*/
export type TypedInstanceData<Type extends WHFSTypeName> = WHFSTypes[Type]["GetFormat"];

/** The result of a .export() operation on an instance of a specific type */
export type ExportedTypedInstance<Type extends WHFSTypeName> = Type extends string ? { whfsType: Type; data?: WHFSTypes[Type]["ExportFormat"] } : never;

/** The input of buildInstance for an instance of a specific type, usable for set()
*/
export type TypedInstanceSource<Type extends WHFSTypeName> = Type extends string ? { whfsType: Type; data?: WHFSTypes[Type]["SetFormat"] } : never;

type NumberOrNullKeys<O extends object> = keyof { [K in keyof O as O[K] extends number | null ? K : never]: null } & string;

export interface WHFSTypeMember {
  id: number;
  name: string;
  type: MemberType;
  //children. only if type === array
  children?: WHFSTypeMember[];
}

/** Properties implemented by all WHFS Types */
export interface WHFSMetaTypeBase {
  id: number | null;
  title?: string;
  namespace: string;
  scopedType: string | null;
  clone: WHFSCloneMode;
}

/** The interface used for WHFS Types that only contain fields but don't explicitly implement a file, folder or widget type */
interface FieldsMetaTypeInfo extends WHFSMetaTypeBase {
  metaType?: never;
}

//TODO mark inwebdesign etc as present..
export interface FileMetaTypeInfo extends WHFSMetaTypeBase {
  metaType: "fileType";

  /** When rendered, render inside a webdesign (formerly 'needstemplate') */
  isWebPage: boolean;
  /** Is this a directly downloadable type? (does its "data" member make sense, formerly 'blobiscontent') */
  hasData: boolean;
  /** Can this type be published? */
  isPublishable: boolean;
}

export interface WidgetMetaTypeInfo extends WHFSMetaTypeBase {
  metaType: "widgetType";
}

export interface FolderMetaTypeInfo extends WHFSMetaTypeBase {
  metaType: "folderType";
}

export type WHFSMetaTypeInfo = FieldsMetaTypeInfo | FileMetaTypeInfo | FolderMetaTypeInfo | WidgetMetaTypeInfo;

type WHFSTypeMemberInfo = {
  members: WHFSTypeMember[];
};

type WHFSTypeBase = WHFSMetaTypeInfo & WHFSTypeMemberInfo;

export type FileTypeInfo = FileMetaTypeInfo & WHFSTypeMemberInfo;
export type FolderTypeInfo = FolderMetaTypeInfo & WHFSTypeMemberInfo;
export type WidgetTypeInfo = WidgetMetaTypeInfo & WHFSTypeMemberInfo;

/** A type representing all possible WHFS Type interfaces */
export type WHFSTypeInfo = WHFSMetaTypeInfo & WHFSTypeMemberInfo;

interface InstanceSetOptions extends ImportOptions {
  ///How to handle readonly fsobjects. fail (the default), skip or actually update
  ifReadOnly?: "fail" | "skip" | "update";
  isVisibleEdit?: boolean;
}

class RecursiveSetter {
  linkchecked_settingids: number[] = [];
  toinsert: EncodedFSSetting[] = [];
  //The complete list of settings being updated
  cursettings;

  constructor(cursettings: readonly FSSettingsRow[]) {
    this.cursettings = cursettings;
  }

  async apply(instanceId: number) {
    const storer = new SettingsStorer(this.toinsert);

    //TODO learn/share more with WRD about matching/reusing settings
    const reusedSettings = new Set(storer.reuseExistingSettings("parent", "fs_member", this.cursettings));
    await storer.allocateIdsAndParents(storer.flattened, "system.fs_settings.id");

    //Kysely's InsertQueryBuilder builds a huge parametered insert statement, but there's a 32767 variable limit in PG. We're updating 8 fields, plus 1 for ID, but let's just keep it a approx 4K vars which is about 400 records per insert block
    const updateBlockSize = 400;
    for (let pos = 0; pos < storer.flattened.length; pos += updateBlockSize) {
      await db<PlatformDB>()
        .insertInto("system.fs_settings")
        .values(storer.flattened.slice(pos, pos + updateBlockSize).map(row => ({
          ordering: 0,
          ...omit(row, ["sub", "checkLink", "parentsetting"]),
          setting: row.setting || '',
          parent: row.parentsetting,
          fs_instance: instanceId
        })))
        .onConflict((oc) => oc
          .column("id")
          .doUpdateSet({
            setting: kysely.sql`excluded.setting`,
            fs_object: kysely.sql`excluded.fs_object`,
            instancetype: kysely.sql`excluded.instancetype`,
            blobdata: kysely.sql`excluded.blobdata`,
            ordering: kysely.sql`excluded.ordering`,
            parent: kysely.sql`excluded.parent`,
          })
        )
        .execute();
    }

    //Basically we discard all settingIds we didn't reuse
    const todiscard = this.cursettings.filter(row => !reusedSettings.has(row.id)).map(row => row.id);
    if (todiscard.length)
      await db<PlatformDB>().deleteFrom("system.fs_settings").where("id", "in", todiscard).execute();

    const checkedLinks = storer.flattened.filter(_ => _.checkLink).map(_ => _.id!);
    if (checkedLinks.length)
      whfsFinishHandler().addLinkCheckSettings(checkedLinks);
  }
}

/** An API offering access to data stored in an instance type.
 */
class WHFSTypeAccessor<GetFormat extends object, SetFormat extends object, ExportFormat extends object> {
  private readonly ns: string;
  private descr: WHFSTypeInfo | undefined;

  constructor(ns: string) {
    this.ns = ns;
  }

  async describe(): Promise<{ id: number | null; members: WHFSTypeMember[] }> {
    this.descr ??= await describeWHFSType(this.ns);
    return {
      id: this.descr.id,
      members: this.descr.members,
    };
  }

  async defaultInstance(): Promise<GetFormat> {
    this.descr ??= await describeWHFSType(this.ns);
    return await getData(this.descr.members, null, { allsettings: [], cc: 0 }) as GetFormat;
  }

  private async getCurrentInstanceId(fsobj: number) {
    this.descr ??= await describeWHFSType(this.ns);
    return (await db<PlatformDB>()
      .selectFrom("system.fs_instances").select("id").where("fs_type", "=", this.descr.id).where("fs_object", "=", fsobj).executeTakeFirst())?.id || null;
  }
  /** Get the settings of instances
   * @param instanceIds - Instances to get the settings for
   * @param descr - Type of the instances (or of the embedded instances, if underSettings is set)
   * @param options - Options:
   *   keysToSet - Only get the settings for these members of descr (the embedded instances' members if underSettings is set)
   *   underSettings - Get the settings of the instances embedded in these settings instead of the toplevel settings
   */
  private async getCurrentSettings(instanceIds: readonly number[], descr: WHFSTypeBase, { keysToSet, underSettings }: { keysToSet?: readonly string[]; underSettings?: readonly number[] } = {}) {
    const dbsettings: FSSettingsRow[] = [];
    let query = db<PlatformDB>()
      .selectFrom("system.fs_settings")
      .selectAll()
      .where("fs_instance", "in", instanceIds);

    if (underSettings)
      query = query.where("parent", "in", underSettings);
    else //Only toplevel settings: members of nested instances of the same type have the same member ids
      query = query.where("parent", "is", null);
    if (keysToSet) {
      const memberIds = descr.members.filter(_ => keysToSet.includes(_.name)).map(_ => _.id);
      if (!memberIds.length)
        return [];
      query = query.where("fs_member", "in", memberIds);
    }

    let worklist = await query.execute();

    appendToArray(dbsettings, worklist);
    const seenids = new Set(worklist.map(_ => _.id));

    while (worklist.length) { //recurse to get more settings by parent. just filtering by all toplevel memberids recursively isn't enough to catch instances as they can be any member id
      const childQuery = await db<PlatformDB>()
        .selectFrom("system.fs_settings")
        .selectAll()
        .where("fs_instance", "in", instanceIds)
        .where("parent", "in", worklist.map(_ => _.id))
        .execute();

      worklist = childQuery.filter(_ => !seenids.has(_.id)); //prevent loops and duplicate rows
      for (const row of worklist)
        seenids.add(row.id);
      appendToArray(dbsettings, worklist);
    }

    return dbsettings.sort((a, b) => (a.parent || 0) - (b.parent || 0) || a.fs_member - b.fs_member || a.ordering - b.ordering);
  }

  private async getBulk(fsObjIds: number[], properties: string[] | null, options?: ExportOptions): Promise<Map<number, unknown>> {
    this.descr ??= await describeWHFSType(this.ns);
    const instanceIdMapping = await db<PlatformDB>()
      .selectFrom("system.fs_instances")
      .innerJoin("system.fs_objects", "system.fs_objects.id", "system.fs_instances.fs_object")
      .select(["system.fs_instances.id", "fs_object", "system.fs_objects.creationdate"])
      .where("fs_type", "=", this.descr.id)
      .where("fs_object", "in", fsObjIds)
      .execute();
    const instanceIds = instanceIdMapping.map(_ => _.id);
    const instanceInfo = new Map(instanceIdMapping.map(_ => [_.fs_object, _]));
    const cursettings = instanceIds.length ? await this.getCurrentSettings(instanceIds, this.descr, { keysToSet: properties || undefined }) : [];
    const groupedSettings = Map.groupBy(cursettings, _ => _.fs_instance);
    const getMembers = properties ? this.descr.members.filter(_ => properties.includes(_.name as string)) : this.descr.members;

    const retval = new Map<number, unknown>();
    for (const id of fsObjIds) {
      const mapping = instanceInfo.get(id);
      const cc = mapping ? getUnifiedCC(mapping.creationdate) : 0;
      const settings = groupedSettings.get(mapping?.id || 0) || [];
      const decoderContext = {
        allsettings: settings,
        cc,
        export: false,
        ...options
      };
      //TODO if settings is empty, we could straight away take or reuse the defaultinstance
      const result = await getData(getMembers, null, decoderContext);
      retval.set(id, result);
    }

    return retval;
  }

  async get(id: number, options: ExportOptions & { export: true }): Promise<ExportFormat>;
  async get(id: number, options?: ExportOptions): Promise<GetFormat>;

  async get(id: number, options?: ExportOptions): Promise<GetFormat | ExportFormat> {
    const bulkdata = await this.getBulk([id], null, options);
    return bulkdata.get(id) as GetFormat | ExportFormat;
  }

  async getBySettingId(id: number, options: ExportOptions & { export: true }): Promise<ExportFormat>;
  async getBySettingId(id: number, options?: ExportOptions): Promise<GetFormat>;

  async getBySettingId(id: number, options?: ExportOptions): Promise<GetFormat | ExportFormat> {
    const bulkdata = await this.getBulkBySettingId([id], null, options);
    return bulkdata.get(id) as GetFormat | ExportFormat;
  }

  /** Get the data of embedded instances. Only loads the settings of these instances, not of the instances embedding them
   * @param settingIds - Setting ids of the embedded instances. null gives the default instance
   * @param properties - Members to get, null for all members
   * @param options - Export options
   * @returns Map of setting id to the instance data
   */
  private async getBulkBySettingId(settingIds: Array<number | null>, properties: string[] | null, options?: ExportOptions): Promise<Map<number | null, unknown>> {
    this.descr ??= await describeWHFSType(this.ns);
    const ids = [...new Set(settingIds.filter(id => id !== null))];
    const settingInfo = ids.length ? await db<PlatformDB>()
      .selectFrom("system.fs_settings")
      .innerJoin("system.fs_instances", "system.fs_instances.id", "system.fs_settings.fs_instance")
      .innerJoin("system.fs_objects", "system.fs_objects.id", "system.fs_instances.fs_object")
      .select(["system.fs_settings.id", "system.fs_settings.instancetype", "system.fs_instances.id as instanceId", "system.fs_objects.creationdate"])
      .where("system.fs_settings.id", "in", ids)
      .execute() : [];
    const infoById = new Map(settingInfo.map(_ => [_.id, _]));
    const missing = ids.find(id => !infoById.has(id));
    if (missing !== undefined)
      throw new Error(`No instance found for setting id ${missing}`);
    const typeId = this.descr.id;
    const wrongType = settingInfo.find(_ => _.instancetype !== typeId);
    if (wrongType)
      throw new Error(`Setting id ${wrongType.id} is not an instance of type '${this.ns}'`);

    const cursettings = ids.length ? await this.getCurrentSettings([...new Set(settingInfo.map(_ => _.instanceId))], this.descr, { keysToSet: properties || undefined, underSettings: ids }) : [];
    const groupedSettings = Map.groupBy(cursettings, _ => _.fs_instance);
    const getMembers = properties ? this.descr.members.filter(_ => properties.includes(_.name as string)) : this.descr.members;

    const retval = new Map<number | null, unknown>();
    for (const id of settingIds) {
      if (retval.has(id))
        continue;
      const info = id !== null ? infoById.get(id) : undefined;
      const decoderContext = {
        allsettings: groupedSettings.get(info?.instanceId || 0) || [],
        cc: info?.creationdate ? getUnifiedCC(info.creationdate) : 0,
        export: false,
        ...options
      };
      retval.set(id, await getData(getMembers, id, decoderContext));
    }
    return retval;
  }

  /** Add instance data to rows referring to files or folders
   * @param data - Rows to enrich
   * @param field - Field containing the id of the file or folder
   * @param properties - Members to add
   * @param options - Export options. If 'export' is set, the members are added in their export format. Members with
   *   their default value are then left out, as get() does with export set, and rows keep their own field of that name if they have one
   * @returns The rows with the requested members added
   */
  async enrich<
    DataRow extends { [K in EnrichKey]: number | null },
    EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
    AddKey extends keyof ExportFormat = never>(data: DataRow[], field: EnrichKey, properties: AddKey[], options: ExportOptions & { export: true }): Promise<Array<DataRow & Pick<ExportFormat, AddKey>>>;
  async enrich<
    DataRow extends { [K in EnrichKey]: number | null },
    EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
    AddKey extends keyof GetFormat = never>(data: DataRow[], field: EnrichKey, properties: AddKey[], options?: ExportOptions): Promise<Array<DataRow & Pick<GetFormat, AddKey>>>;

  async enrich(data: Array<Record<string, unknown>>, field: string, properties: string[], options?: ExportOptions): Promise<Array<Record<string, unknown>>> {
    const bulkdata = await this.getBulk(data.map(_ => _[field] as number), properties, options);
    return data.map(row => ({ ...row, ...bulkdata.get(row[field] as number) as object }));
  }

  /** Add instance data to rows referring to embedded instances, eg. widgets in rich text documents
   * @param data - Rows to enrich
   * @param field - Field containing the setting id of the embedded instance (as returned in dbLoc or by getBySettingId)
   * @param properties - Members to add
   * @param options - Export options. If 'export' is set, the members are added in their export format. Members with
   *   their default value are then left out, as get() does with export set, and rows keep their own field of that name if they have one
   * @returns The rows with the requested members added
   */
  async enrichBySettingId<
    DataRow extends { [K in EnrichKey]: number | null },
    EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
    AddKey extends keyof ExportFormat = never>(data: DataRow[], field: EnrichKey, properties: AddKey[], options: ExportOptions & { export: true }): Promise<Array<DataRow & Pick<ExportFormat, AddKey>>>;
  async enrichBySettingId<
    DataRow extends { [K in EnrichKey]: number | null },
    EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
    AddKey extends keyof GetFormat = never>(data: DataRow[], field: EnrichKey, properties: AddKey[], options?: ExportOptions): Promise<Array<DataRow & Pick<GetFormat, AddKey>>>;

  async enrichBySettingId(data: Array<Record<string, unknown>>, field: string, properties: string[], options?: ExportOptions): Promise<Array<Record<string, unknown>>> {
    const bulkdata = await this.getBulkBySettingId(data.map(_ => _[field] as number | null), properties, options);
    return data.map(row => ({ ...row, ...bulkdata.get(row[field] as number | null) as object }));
  }

  async set(id: number, data: SetFormat, options?: InstanceSetOptions): Promise<void> {
    let instanceId = await this.getCurrentInstanceId(id);
    if (!this.descr?.id)
      throw new Error(`You cannot set instances of type '${this.ns}'`);
    const objinfo = await __openWHFSObj(0, id, undefined, false, "setInstanceData", true, false); //TODO should we derive InstanceSetOptions from OpenWHFSObjectOptions ? but how does that work with readonly skip/fail/update ?
    if (options?.ifReadOnly !== 'update' && isHistoricWHFSSpace(objinfo?.whfsPath)) {
      if (options?.ifReadOnly !== 'skip') //ie "fail"
        throw new Error(`Attempting to update instance data on recycled or historic object #${id} `);
      return;
    }


    //TODO bulk insert once we've prepared all settings
    const keysToSet = Object.keys(data);
    const cursettings = instanceId && keysToSet.length ? await this.getCurrentSettings([instanceId], this.descr, { keysToSet }) : [];

    const setter = new RecursiveSetter(cursettings);
    appendToArray(setter.toinsert, await setData(this.descr.members, data, options));

    // Only write when an instance
    const needInstance = Boolean(setter.toinsert.length);

    if (!needInstance) {
      if (instanceId) // remove existing settings
        await setter.apply(instanceId);

      // Delete the instance if it has no settings anymore
      if (!(await db<PlatformDB>().selectFrom("system.fs_settings").where("fs_instance", "=", instanceId).select("id").limit(1).executeTakeFirst()))
        await db<PlatformDB>().deleteFrom("system.fs_instances").where("id", "=", instanceId).execute();
    } else {
      instanceId ??= (await db<PlatformDB>().insertInto("system.fs_instances").values({ fs_type: this.descr.id, fs_object: id, workflow: false }).returning("id").executeTakeFirstOrThrow()).id;
      await setter.apply(instanceId);
    }

    if (this.descr.namespace === "http://www.webhare.net/xmlns/publisher/sitesettings") {
      if ("webdesign" in data || "webfeatures" in data) {
        //TODO limit to cases where webdesign/webfeatures actually changed - and 'id' is actually a site
        whfsFinishHandler().siteUpdated(id, { siteProfileRefs: true });
      }
      //this might change siteprofile associations or webdesign/webfeatures
      whfsFinishHandler().checkSiteSettings();
    }
    if (options?.isVisibleEdit ?? this.descr.clone !== "never")
      whfsFinishHandler().triggerEmptyUpdateOnCommit(id);
    else
      whfsFinishHandler().triggerReindexOnCommit(id);
  }

  /** List objects with data for this instance */
  async listInstances(): Promise<Set<number>> {
    this.descr ??= await describeWHFSType(this.ns);
    const instances = await db<PlatformDB>().selectFrom("system.fs_instances").where("fs_type", "=", this.descr.id).select("fs_object").execute();
    return new Set(instances.map(i => i.fs_object));
  }
}

/** Remove the instance of a WHFS type from an object, if it has one
 * @param objectId - Object to remove the instance from. Throws if it doesn't exist
 * @param type - WHFS type (scoped type or namespace) of the instance
 * @param options - Set `isVisibleEdit` to control whether the object's modification date is updated. Defaults to
 *   updating it unless the type is never cloned, like `set()` does. `ifReadOnly` controls what happens with recycled or
 *   historic objects, like for `set()`: fail (the default), skip or actually delete ("update")
 * @returns True if the object had an instance of this type and it was removed
 */
export async function deleteWHFSInstance(objectId: number, type: string, options?: Pick<InstanceSetOptions, "isVisibleEdit" | "ifReadOnly">): Promise<boolean> {
  const descr = await describeWHFSType(type);
  if (!descr.id)
    throw new Error(`You cannot delete instances of type '${type}'`);
  const objinfo = await __openWHFSObj(0, objectId, undefined, false, "deleteInstance", true, false);
  if (options?.ifReadOnly !== 'update' && isHistoricWHFSSpace(objinfo.whfsPath)) {
    if (options?.ifReadOnly !== 'skip') //ie "fail"
      throw new Error(`Attempting to delete instance data on recycled or historic object #${objectId}`);
    return false;
  }

  //fs_settings rows are removed by the cascading delete
  const deleted = await db<PlatformDB>().deleteFrom("system.fs_instances").where("fs_type", "=", descr.id).where("fs_object", "=", objectId).returning("id").execute();
  if (!deleted.length)
    return false;

  if (descr.namespace === "http://www.webhare.net/xmlns/publisher/sitesettings") {
    whfsFinishHandler().siteUpdated(objectId, { siteProfileRefs: true });
    whfsFinishHandler().checkSiteSettings();
  }
  if (options?.isVisibleEdit ?? descr.clone !== "never")
    whfsFinishHandler().triggerEmptyUpdateOnCommit(objectId);
  else
    whfsFinishHandler().triggerReindexOnCommit(objectId);
  return true;
}

export interface VisitedResourceContext {
  fsObject: number;
  fieldType: MemberType & ("file" | "richTextDocument" | "compoundDocument" | "formDefinition");
  fieldName: string;
  fsType: string;
}

export type VisitCallback = (ctx: VisitedResourceContext, resource: ResourceDescriptor) => Promise<ResourceDescriptor | void> | ResourceDescriptor | void;

/** Update image resources in WHFS Type settings (both files and inside rich documents)
 * @param callback - Callback to call for each resource optionally returning a ResourceDescriptor to update the resource with
 * @returns A continuation token which can be passed into 'nextToken' to resume processing. An empty string if we're done
*/
export async function visitResources(callback: VisitCallback, scope: {
  startingPoints: number[];
  nextToken?: string;
  batchSize?: number;
  deadline?: WaitPeriod;
  isVisibleEdit?: boolean;
}): Promise<string> {
  if (isWorkOpen())
    throw new Error("visitResources should not be called inside a transaction");

  // Expand starting points to all folders, sorted.
  const allfolderids = [...scope.startingPoints, ...await getWHFSDescendantIds(scope.startingPoints, true, false)];
  const deadline = scope.deadline ? convertWaitPeriodToDate(scope.deadline) : undefined;

  //We loop once with folder '0' where we take the startingPoints *themselves* (id IN startingPoints) and then we work our way down the parents (parent IN ...)
  const allQueries: Array<{ condition: "in" | "parent"; value: number }> = [
    ...scope.startingPoints.map(startingPoint => ({ condition: "in" as const, value: startingPoint })),
    ...allfolderids.map(folderId => ({ condition: "parent" as const, value: folderId }))
  ].toSorted(compareProperties(["value", "condition"]));

  // TODO: Sorting by creationdates instead of IDs should be more robust against deletions between iterations, if we also store dates in nexttoken ?
  let batchSize = scope.batchSize ?? Number.MAX_SAFE_INTEGER;
  let queryPos = 0, resultPos = 0;

  if (scope.nextToken) {
    const parsedNextToken = scope.nextToken.match(/^instance:(\d+):(\d+)$/);
    if (parsedNextToken) {
      queryPos = parseInt(parsedNextToken[1], 10);
      resultPos = parseInt(parsedNextToken[2], 10);
    }
  }

  const composedMembers: number[] = [
    CSPMemberType.RichTextDocument,
    CSPMemberType.File,
    CSPMemberType.CompoundDocument,
    CSPMemberType.FormDefinition,
    CSPMemberType.CompoundHTMLDocument
  ];

  for (; queryPos < allQueries.length; ++queryPos) {
    const query = allQueries[queryPos];
    const queryBuilder = db<PlatformDB>().
      selectFrom("system.fs_settings").
      innerJoin("system.fs_members", "system.fs_members.id", "system.fs_settings.fs_member").
      where("system.fs_members.type", "in", composedMembers).
      where("system.fs_settings.blobdata", "is not", null).
      innerJoin("system.fs_instances", "system.fs_settings.fs_instance", "system.fs_instances.id").
      select(["system.fs_settings.id", "system.fs_settings.setting", "system.fs_settings.blobdata", "system.fs_instances.fs_object", "system.fs_members.type", "system.fs_members.name", "system.fs_members.fs_type"]).
      orderBy("system.fs_settings.id");

    let results: Array<{ id: number; setting: string; blobdata: WebHareBlob | null; type: number; fs_object: number; fs_type: number; name: string }> = [];
    if (query.condition === "in")
      results = await queryBuilder.where("system.fs_instances.fs_object", "=", query.value).execute();
    else
      results = await queryBuilder.innerJoin("system.fs_objects", "system.fs_objects.id", "system.fs_instances.fs_object").
        where("system.fs_objects.parent", "=", query.value).execute();

    for (; resultPos < results.length; ++resultPos) {
      const result = results[resultPos];

      if (result.setting === "RD1" || result.setting === "FD1" || result.setting.startsWith("CD1:"))
        continue; //richdocument blob. ignore

      if (batchSize-- <= 0 || (deadline && new Date() > deadline))
        return `instance:${queryPos}:${resultPos}`; //there will be something to do, but we reached the batch size, it will be up to the next run

      //Images embedded in a rich text document, compound document or form definition also have a content id
      const isEmbedded = result.type !== CSPMemberType.File;
      const { contentId, metadata } = isEmbedded ? decodeEmbeddedScanData(result.setting) : { contentId: null, metadata: decodeScanData(result.setting) };

      //As we're not calculating the original 'cc' we can't add a dbLoc. Wouldn't be too difficult to add if really needed
      const reconstructedDescriptor = new ResourceDescriptor(result.blobdata, metadata);

      const typeInfo = await describeWHFSType(result.fs_type, { allowMissing: true });
      if (!typeInfo)
        continue; //ignore orphans

      const update = await callback(
        {
          fsObject: result.fs_object,
          fsType: typeInfo?.scopedType ?? typeInfo?.namespace,
          fieldType: result.type === CSPMemberType.File ? "file"
            : result.type === CSPMemberType.RichTextDocument ? "richTextDocument"
              : result.type === CSPMemberType.CompoundDocument || result.type === CSPMemberType.CompoundHTMLDocument ? "compoundDocument"
                : result.type === CSPMemberType.FormDefinition ? "formDefinition"
                  : throwError(`Unexpected type ${result.type}`), //TODO don't hardcode constant, add RTD and 'image' type
          fieldName: nameToCamelCase(result.name) //FIXME take full path and member name from type info
        }, reconstructedDescriptor);

      if (update) {
        //TODO check against parallel modification, if so retry or skip
        await runInWork(async () => {
          // When updating embedded content we shouldn't change its content id
          await db<PlatformDB>().updateTable("system.fs_settings").
            set({ blobdata: await uploadBlob(update.resource), setting: await addMissingScanData(update, { fileName: update.fileName ?? undefined, contentId: contentId ?? undefined }) }).
            where("id", "=", result.id).
            executeTakeFirstOrThrow();
          if (scope?.isVisibleEdit ?? true)
            whfsFinishHandler().triggerEmptyUpdateOnCommit(result.fs_object);
        });
      }
    }

    resultPos = 0; //clear for the next query we will process
  }

  return ''; //done!
}

export function whfsType<const Type extends keyof WHFSTypes | string & {}>(ns: string extends Type ? Type : WHFSTypeName): [Type] extends [WHFSTypeName] ?
  WHFSTypeAccessor<WHFSTypes[Type]["GetFormat"], WHFSTypes[Type]["SetFormat"], WHFSTypes[Type]["ExportFormat"]> :
  WHFSTypeAccessor<InstanceData, NonNullable<InstanceSource["data"]>, NonNullable<ExportedInstance["data"]>> {

  //export function whfsType<WHFSTypeName extends keyof WHFSTypes>(ns: WHFSTypeName): WHFSTypeAccessor<WHFSTypes[WHFSTypeName]["GetFormat"], WHFSTypes[WHFSTypeName]["SetFormat"], WHFSTypes[WHFSTypeName]["ExportFormat"]>;
  //export function whfsType(ns: string): WHFSTypeAccessor<Record<string, unknown>, Record<string, unknown>, Record<string, unknown>>;
  //export function whfsType(ns: string): WHFSTypeAccessor<object, object, object> {
  //note that as we're sync, we can't actually promise to validate whether the type exists
  return new WHFSTypeAccessor(ns);
}


/** @deprecated With WH5.9+ just use whfsType() as this call isn't really opening anything until a method is called */
export function openType<Type extends keyof WHFSTypes>(ns: Type): WHFSTypeAccessor<WHFSTypes[Type]["GetFormat"], WHFSTypes[Type]["SetFormat"], WHFSTypes[Type]["ExportFormat"]>;

//We need to preserve the 'explicitly indicated type' form as existing apps might rely on it
/** @deprecated With WH5.9+ just use whfsType() as this call isn't really opening anything until a method is called */
export function openType<GetFormat extends object = Record<string, unknown>>(ns: string): WHFSTypeAccessor<GetFormat, GetFormat, GetFormat>;

/** @deprecated With WH5.9+ just use whfsType() as this call isn't really opening anything until a method is called */
export function openType(ns: string): WHFSTypeAccessor<Record<string, unknown>, Record<string, unknown>, Record<string, unknown>> {
  //note that as we're sync, we can't actually promise to validate whether the type exists
  return new WHFSTypeAccessor(ns);
}
