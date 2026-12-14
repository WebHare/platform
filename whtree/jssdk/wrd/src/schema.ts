/* eslint-disable @typescript-eslint/no-explicit-any -- too much any's needed for generic types */
import { db, isWorkOpen, nextVal, onFinishWork } from "@webhare/whdb";
import { __onLeaveSharedWork } from "@webhare/whdb/src/impl";
import { type AnySchemaType, type AllowedFilterConditions, type RecordOutputMap, type SchemaTypeDefinition, recordizeOutputMap, type WRDInsertable, type WRDUpdatable, type CombineSchemas, type OutputMap, type RecordizeOutputMap, type RecordizeEnrichOutputMap, type MapRecordOutputMap, type AttrRef, type EnrichOutputMap, type CombineRecordOutputMaps, combineRecordOutputMaps, WRDAttributeTypes, type MapEnrichRecordOutputMap, type MapEnrichRecordOutputMapWithDefaults, recordizeEnrichOutputMap, type MatchObjectQueryable, type EnsureExactForm, type UpsertMatchQueryable, type WhereFields, type WhereConditions, type WhereValueOptions, type WRDMetaType, WRDMetaTypes, WRDBaseAttributeTypes } from "./types";
export type { SchemaTypeDefinition } from "./types";
import { loadlib, type HSVMObject } from "@webhare/harescript";
import { ensureScopedResource, setScopedResource } from "@webhare/services/src/codecontexts";
import { tagToHS, tagToJS, checkValidWRDTag, type WRDAttributeConfiguration, isValidWRDSchemaTag } from "./wrdsupport";
import { getSchemaData, schemaExists, type SchemaData } from "./db";
import { getDefaultJoinRecord, runSimpleWRDQuery } from "./queries";
import { attempt, generateRandomId, isPromise, isTemporalInstant, isTruthy, omit, pick, throwError } from "@webhare/std";
import { type EnrichmentResult, executeEnrichment, type RequiredKeys } from "@mod-system/js/internal/util/algorithms";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { __internalUpdEntity } from "./updates";
import { getAccessor, type AnyWRDAccessor } from "./accessors";
import whbridge from "@mod-system/js/internal/whmanager/bridge";
import { nameToCamelCase } from "@webhare/std/src/types";
import { wrdFinishHandler } from "./finishhandler";
import type { ExportOptions, ImportOptions } from "@webhare/services/src/descriptor";
import type { WRDEntityMatch } from "./wrd";
import type { WRDWritableSchema } from "./writableschema";

const getWRDSchemaType = Symbol("getWRDSchemaType"); //'private' but accessible by friend WRDType

const WRDCloseModes = ["close", "delete", "delete-closereferred", "delete-denyreferred", "close-denyreferred"] as const;
type WRDCloseMode = typeof WRDCloseModes[number];

interface SyncOptions extends WRDImportOptions {
  /** What to dot with unmatched entities during a sync? Defaults to 'keep' */
  unmatched?: WRDCloseMode | "keep";
}

export interface SchemaUpdates {
  accountType?: string | null;
}

interface GetFieldsOptions extends ExportOptions {
  historyMode?: SimpleHistoryMode | HistoryModeData;
  allowMissing?: boolean;
}

interface EntityCloseOptions {
  mode?: WRDCloseMode;
}
interface WRDTypeMetadataBase {
  id: number;
  metaType: WRDMetaType;
  tag: string;
  title: string;
  deleteClosedAfter: number;
  keepHistoryDays: number;
  hasPersonalData: boolean;
  /** Tag of parent type (if any) */
  parent: string | null;
}

interface WRDObjectTypeMetadata extends WRDTypeMetadataBase {
  metaType: "object";
}

interface WRDAttachmentTypeMetadata extends WRDTypeMetadataBase {
  metaType: "attachment";
  left: string;
}

export interface WRDLinkTypeMetadata extends WRDTypeMetadataBase {
  metaType: "link";
  left: string;
  right: string;
}

interface WRDDomainTypeMetadata extends WRDTypeMetadataBase {
  metaType: "domain";
}

export type WRDTypeMetadata = WRDObjectTypeMetadata | WRDAttachmentTypeMetadata | WRDLinkTypeMetadata | WRDDomainTypeMetadata;

export type WRDAttributeCreateConfiguration = Pick<WRDAttributeConfiguration, 'attributeType'> & Partial<Omit<WRDAttributeConfiguration, 'attributeType'>>;

// TODO not actually a CoVM anymore but this still points to some loadlibs we need to cleanup for WRD efficiency
type CoVMSchemaCache = {
  schemaobj: Promise<HSVMObject>;
  types: Record<string, Promise<HSVMObject> | undefined>;
};

type NumberOrNullKeys<O extends object> = keyof { [K in keyof O as O[K] extends number | null ? K : never]: null } & string;

type WRDEnrichResult<
  S extends SchemaTypeDefinition,
  T extends keyof S & string,
  EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
  DataRow extends object,
  Mapping extends EnrichOutputMap<S[T]>,
  RightOuterJoin extends boolean,
> = EnrichmentResult<
  DataRow,
  EnrichKey,
  MapEnrichRecordOutputMap<S[T], RecordizeEnrichOutputMap<S[T], Mapping>, false>,
  never,
  true extends RightOuterJoin ? MapEnrichRecordOutputMapWithDefaults<S[T], RecordizeEnrichOutputMap<S[T], Mapping>, false> : never,
  never>;

function validateCloseMode(closeMode: string) {
  if (!WRDCloseModes.includes(closeMode as WRDCloseMode))
    throw new Error(`Illegal delete mode '${closeMode}' - must be one of: ${WRDCloseModes.join(", ")}`);
}

const legacyTranslations = {
  "wrdCreated": "wrdCreationDate",
  "wrdClosed": "wrdLimitDate",
  "wrdModified": "wrdModificationDate",
  "wrdOrder": "wrdOrdering",
  "wrdLastNamePrefix": "wrdInfix"
} as const;
const invalidLegacyFields = Object.values(legacyTranslations);

function translateToLegacyUpdate<T>(toUpdate: T): T {
  const translated: Record<string, unknown> = { ...toUpdate } as Record<string, unknown>;
  for (const [field, legacyField] of Object.entries(legacyTranslations)) {
    if (legacyField in translated) {
      throw new Error(`Cannot use field '${legacyField}' in update object, as it's translated to '${field}' for legacy schemas. Please use '${field}' instead.`);
    }
    if (field in translated) {
      translated[legacyField] = translated[field];
      delete translated[field];
    }
    if (isTemporalInstant(translated[legacyField]))
      translated[legacyField] = new Date(translated[legacyField].epochMilliseconds);
  }
  return translated as T;
}

function validateLegacyOutputMap(toUpdate: OutputMap<any>) {
  if (typeof toUpdate !== "object")
    toUpdate = [toUpdate];
  else if (!Array.isArray(toUpdate)) { //it's a record selection, ie a field sith subfields. validate the deeper fields instead
    for (const field of Object.values(toUpdate))
      validateLegacyOutputMap(field);
    return;
  }

  const badCell = toUpdate.find(field => field in legacyTranslations);
  if (badCell)
    throw new Error(`Cannot use field '${badCell}' in output map for legacy schemas, use '${legacyTranslations[badCell as keyof typeof legacyTranslations]}' instead.`);
}

function validateModernOutputMap(toUpdate: OutputMap<any>) {
  if (typeof toUpdate !== "object")
    toUpdate = [toUpdate];
  else if (!Array.isArray(toUpdate)) { //it's a record selection, ie a field sith subfields. validate the deeper fields instead
    for (const field of Object.values(toUpdate))
      validateModernOutputMap(field);
    return;
  }

  const badCell = toUpdate.find(field => invalidLegacyFields.includes(field as typeof invalidLegacyFields[number]));
  if (badCell)
    throw new Error(`Cannot use legacy field '${badCell}' in output map for modern schemas, use '${Object.entries(legacyTranslations).find(([_, v]) => v === badCell)?.[0]}' instead.`);
}

type Invalidation = { type: "schema"; id: number };

function isSchemaDataInvalidatedBy(schemaData: SchemaData, invalidation: Invalidation) {
  return invalidation.type === "schema" && schemaData.schema.id === invalidation.id;
}

class SchemaUpdateListener {
  /** The collectors gather the schemadata during load, as the schema id isn't known when loading the schema but we should
   * invalidate its data when an invalidation comes in during loading
   */
  collectors = new Set<SchemaDataInvalidationCollector>;

  /** WeakMap to keep track of the schemas and their invalidation callbacks. Also the weakRef key used for the schemaDataMap, so that key is stable
   * Keep the invalidation callback here, instead as reachable property
   */
  schemaWeakMap = new WeakMap<WRDSchemaType<any>, { weakRef: WeakRef<WRDSchemaType<any>>; invalidationCallback: () => void }>();
  /// WeakMaps are not iterable, so we need to keep a separate map to be able to iterate over the schemas
  schemaDataMap = new Map<WeakRef<WRDSchemaType<any>>, SchemaData>();

  constructor() {
    whbridge.on("event", (event) => {
      // match wrd:schema.<id>.change events
      const match = event.name.match(/^wrd:(schema)\.(\d+)\.(change)/);
      if (!match)
        return;
      this.invalidate({ type: "schema", id: parseInt(match[2]) });
    });
  }

  /** Process an invalidation
   * @param invalidation - Invalidation to process
   * @param except - Schema object to skip (but still notify collectors)
   */
  invalidate(invalidation: Invalidation, except?: WRDSchemaType<any>) {
    // Send the invalidation to the invalidation collectors
    for (const collector of this.collectors)
      collector.invalidations.push(invalidation);

    // Call the invalidation callback for all relevant schemas
    for (const [schemaWeakPtr, schemaData] of this.schemaDataMap) {
      const schema = schemaWeakPtr.deref();
      if (!schema) {
        // Schema was already garbage collected, remove it from the this.schemaDataMap
        this.schemaDataMap.delete(schemaWeakPtr);
      } else if (schema !== except && isSchemaDataInvalidatedBy(schemaData, invalidation)) {
        // invalidate the schemadata, remove from the schemaDataMap
        this.schemaWeakMap.get(schema)?.invalidationCallback();
        this.schemaWeakMap.delete(schema);
        this.schemaDataMap.delete(schemaWeakPtr);
      }
    }
  }

  /** Register the cached data for a schema */
  addSchema(schema: WRDSchemaType<any>, schemaData: SchemaData, invalidations: Invalidation[], invalidationCallback: () => void) {
    // check if the schema was invalidated during loading
    const invalidated = invalidations.some(invalidation => isSchemaDataInvalidatedBy(schemaData, invalidation));
    let weakData = this.schemaWeakMap.get(schema);
    // invalidated during loading?
    if (invalidated) {
      invalidationCallback();
      if (weakData)
        this.schemaDataMap.delete(weakData.weakRef);
    } else {
      // register the schema in the schemaWeakMap and its invalidation callback
      if (!weakData)
        this.schemaWeakMap.set(schema, weakData = { weakRef: new WeakRef(schema), invalidationCallback });
      else
        weakData.invalidationCallback = invalidationCallback;
      // register in the schemaDataMap
      this.schemaDataMap.set(weakData.weakRef, schemaData);
    }
  }
}

/// Gathers a list of invalidations for a schema while running
class SchemaDataInvalidationCollector {
  listener: SchemaUpdateListener;
  invalidations: Invalidation[] = [];
  constructor(listener: SchemaUpdateListener) {
    this.listener = listener;
    listener.collectors.add(this);
  }
  [Symbol.dispose]() {
    this.listener.collectors.delete(this);
  }
}

let schemaUpdateListener: SchemaUpdateListener | null = null;

/** Drop the cached data of all schema objects in this process referring to a schema if the current work is rolled back.
 * Use this when the current work creates or modifies the schema: other schema objects may cache the uncommitted data,
 * and the wrd:schema.<id>.change event that would invalidate it is only broadcast on commit */
export function invalidateSchemaCachesOnRollback(schemaId: number) {
  if (!isWorkOpen()) //nothing to roll back
    return;
  const invalidate = () => schemaUpdateListener?.invalidate({ type: "schema", id: schemaId });
  //In work shared with a native HareScript caller we can't hear about its rollback, so don't keep its uncommitted data
  if (__onLeaveSharedWork(`wrd:invalidateschema.${schemaId}`, invalidate))
    return;
  onFinishWork({ onRollback: invalidate }, { uniqueTag: `wrd:invalidateschemaonrollback.${schemaId}` });
}

/** Immediately drop the cached data of all schema objects in this process referring to a schema whose metadata was
 * changed by the current work (they would otherwise only be invalidated after commit), and again if that work is rolled back
 * @param except - Schema object to skip, eg. because it reloads the data itself */
export function invalidateSchemaCachesAfterMetadataChange(schemaId: number, except?: WRDSchemaType<any>) {
  invalidateSchemaCachesOnRollback(schemaId);
  schemaUpdateListener?.invalidate({ type: "schema", id: schemaId }, except);
}

type CallbackValue<T> = T | (() => T) | (() => Promise<T>);
const wrdImportOptionKeys = ["importFile", "unmapWhfsLink", "allowResourceImports"] as const;

/** Import options accepted by WRD writes, to write back values exported with `exportFile` and `mapWhfsLink` */
export type WRDImportOptions = Pick<ImportOptions, typeof wrdImportOptionKeys[number]>;
/** Options for insert */
export type WRDInsertOptions = WRDImportOptions & { temp?: boolean; importMode?: boolean };
/** Options for update */
export type WRDUpdateOptions = WRDImportOptions & { importMode?: boolean };

/** Take the import options from an options object that also holds other options (eg. upsert or sync options) */
function pickImportOptions(options: WRDImportOptions | undefined): WRDImportOptions {
  return options ? pick(options, [...wrdImportOptionKeys]) : {};
}

type UpsertOptions<T extends object, Other extends object> = object extends T ? [{ ifNew?: CallbackValue<T> } & Other] | [] : [{ ifNew: CallbackValue<T> } & Other];

export type WRDSchemaTypeOf<T extends AnyWRDSchema> = T extends WRDSchemaType<infer S> ? S : never;

export type AnyWRDSchema = WRDSchemaType<any> | WRDLegacySchema<any> | WRDWritableSchema<any>;

export class WRDSchemaType<S extends SchemaTypeDefinition = AnySchemaType> {
  readonly tag: string;
  private coVMSchemaCacheSymbol: symbol;
  private schemaData: Promise<SchemaData> | undefined;

  /** Open a WRD schema by tag */
  constructor(tag: string) {
    // We keep the 'open by tag' path sync as that's what's generally used by apps in practice. We'll see if the tag is OK once we eventually start to open schemas
    if (!isValidWRDSchemaTag(tag)) //lightweight check - createSchema does deeper checking and isValidModuleScopedName is too strict to open eg. .bak schemas
      throw new Error(`Invalid schema tag '${tag}'`);

    this.tag = tag;
    this.coVMSchemaCacheSymbol = Symbol("WHCoVMSchemaCache " + this.tag);
  }

  async getId(opts: { allowMissing: true }): Promise<number | null>;
  async getId(opts?: { allowMissing?: boolean }): Promise<number>;

  async getId({ allowMissing = false } = {}): Promise<number | null> {
    if (this.schemaData) {
      //if the load failed (eg. the schema doesn't exist), we'll check the database ourselves
      const loaded = await attempt(this.schemaData, null);
      if (loaded)
        return loaded.schema.id;
    }
    const dbschema = await db<PlatformDB>().selectFrom("wrd.schemas").select(["id"]).where("name", "=", this.tag).executeTakeFirst();
    if (dbschema)
      return dbschema.id;
    else if (allowMissing)
      return null;
    else
      throw new Error(`No such WRD schema '${this.tag}'`);
  }

  /*private*/ __clearCache() {
    this.schemaData = undefined;
    setScopedResource(this.coVMSchemaCacheSymbol, undefined);
  }

  /*private*/ async __ensureSchemaData({ refresh = false } = {}): Promise<SchemaData> {
    if (!refresh && this.schemaData) {
      return this.schemaData;
    }
    schemaUpdateListener ??= new SchemaUpdateListener();
    using invalidationCollector = new SchemaDataInvalidationCollector(schemaUpdateListener);
    const data = getSchemaData(this.tag);
    this.schemaData = data;
    let loaded: SchemaData;
    try {
      loaded = await data;
    } catch (e) {
      //don't cache the failure (eg. the schema doesn't exist yet), or we'd keep failing after the schema has been created
      if (this.schemaData === data)
        this.schemaData = undefined;
      throw e;
    }
    schemaUpdateListener.addSchema(this, loaded, invalidationCollector.invalidations, () => this.__clearCache());
    //Data loaded in work shared with a native HareScript caller may include its uncommitted (and possibly later rolled
    //back) metadata changes, and the caller's commit can't tell us. Don't keep it after we stop sharing its work
    __onLeaveSharedWork(`wrd:invalidateschema.${loaded.schema.id}`, () => schemaUpdateListener?.invalidate({ type: "schema", id: loaded.schema.id }));
    return data;
  }

  /** Reload our schema data after a metadata change, and immediately invalidate the cached data of other schema objects
   * in this process referring to the same schema (they would otherwise only be invalidated after commit)
   */
  /*private*/ async __reloadAfterMetadataChange(): Promise<void> {
    invalidateSchemaCachesAfterMetadataChange(await this.getId(), this);
    await this.__ensureSchemaData({ refresh: true });
  }

  /*private*/ async __toWRDTypeId(tag: string | undefined): Promise<number> {
    if (!tag)
      return 0;

    const schemaData = await this.__ensureSchemaData();
    const type = schemaData.typeTagMap.get(tag);
    if (!type)
      throw new Error(`No such type '${tag}' in schema '${this.tag}'`);
    return type.id;
  }


  /** Describe a wrdType
   * @param tagOrId - Either the string tag or the type number to describe
   */
  async describeType(tagOrId: string | number): Promise<WRDTypeMetadata | null> {
    const schemaid = await this.getId();
    const typeinfo = await db<PlatformDB>().
      selectFrom("wrd.types").
      selectAll().
      where("wrd_schema", "=", schemaid).
      where(cb => typeof tagOrId === "string" ? cb("tag", "=", tagToHS(tagOrId)) : cb("id", "=", tagOrId)).
      executeTakeFirst();

    if (!typeinfo)
      return null;

    const retval: WRDTypeMetadata = {
      id: typeinfo.id,
      tag: tagToJS(typeinfo.tag),
      metaType: WRDMetaTypes[typeinfo.metatype - 1],
      title: typeinfo.title,
      deleteClosedAfter: typeinfo.deleteclosedafter,
      keepHistoryDays: typeinfo.keephistorydays,
      hasPersonalData: typeinfo.haspersonaldata,
      parent: typeinfo.parenttype ? await this.__getTypeTag(typeinfo.parenttype) ?? throwError(`No such type ${typeinfo.parenttype} (resolving parent for type ${this.tag}:${typeinfo.tag} (#${typeinfo.id}))`) : null
    } satisfies WRDTypeMetadataBase as WRDTypeMetadata; //TODO workaround to still get some validation even though metaType doesn't validate

    if (retval.metaType === "link" || retval.metaType === "attachment")
      retval.left = await this.__getTypeTag(typeinfo.requiretype_left || 0) ?? throwError(`No such type ${typeinfo.requiretype_left} (resolving left entity for type ${this.tag}:${typeinfo.tag} (#${typeinfo.id}))`);
    if (retval.metaType === "link")
      retval.right = await this.__getTypeTag(typeinfo.requiretype_right || 0) ?? throwError(`No such type ${typeinfo.requiretype_right} (resolving right entity for type ${this.tag}:${typeinfo.tag} (#${typeinfo.id}))`);

    return retval;
  }

  getType<T extends keyof S & string>(type: T): WRDType<S, T> {
    return new WRDType<S, T>(this, type, false);
  }

  async __getTypeTag(type: number): Promise<string | null> {
    const schemaData = await this.__ensureSchemaData();
    return schemaData.typeIdMap.get(type)?.tag ?? null;
  }

  async listTypes() {
    const schemaData = await this.__ensureSchemaData();
    return schemaData.typeIdMap.entries().map(([id, data]) => ({
      id,
      tag: data.tag,
      metaType: WRDMetaTypes[data.metatype - 1]
    }));
  }

  /** Test whether a type exists in this schema */
  async hasType(tag: string): Promise<boolean> {
    const schemaData = await this.__ensureSchemaData();
    return schemaData.typeTagMap.has(tag);
  }

  private getWRDSchemaCache(): CoVMSchemaCache {
    return ensureScopedResource(this.coVMSchemaCacheSymbol, (context) => ({
      schemaobj: (async () => {
        const wrd_api = loadlib("mod::wrd/lib/api.whlib"); //FIXME
        const wrdschema = await wrd_api.OpenWRDSchema(this.tag) as HSVMObject | null;
        if (!wrdschema)
          throw new Error(`No such WRD schema '${this.tag}'`);

        /* ensure listeners are in place to discard the cache where needed */
        await this.__ensureSchemaData();

        return wrdschema;
      })(),
      types: {}
    }));
  }

  /*private*/ async __getWRDSchema(): Promise<HSVMObject> {
    return this.getWRDSchemaCache().schemaobj;
  }

  /** Test whether this schema actually exists in the database */
  async exists(): Promise<boolean> {
    return schemaExists(this.tag);
  }

  async[getWRDSchemaType](type: string, allowMissingType: true): Promise<HSVMObject | null>;
  async[getWRDSchemaType](type: string, allowMissingType: false): Promise<HSVMObject>;

  async[getWRDSchemaType](type: string, allowMissingType: boolean): Promise<HSVMObject | null> {
    const cache: CoVMSchemaCache = this.getWRDSchemaCache();
    if (!cache.types[type]) {
      cache.types[type] = (await cache.schemaobj).getType(tagToHS(type)) as Promise<HSVMObject>;
    }
    const typeobj = await cache.types[type];
    if (!typeobj)
      if (allowMissingType)
        return null;
      else
        throw new Error(`No such type ${JSON.stringify(type)}`);
    return typeobj;
  }

  query<T extends keyof S & string>(type: T): WRDSingleQueryBuilder<S, T, null> {
    const wrdtype = this.getType(type);
    return new WRDSingleQueryBuilder(wrdtype, null, [], null, null);
  }

  modify<T extends keyof S & string>(type: T): WRDModificationBuilder<S, T> {
    const wrdtype = this.getType(type);
    return new WRDModificationBuilder(wrdtype, [], null);
  }

  /** Reserve a wrdId */
  getNextId<T extends keyof S & string>(type: T): Promise<number> {
    return nextVal("wrd.entities.id");
  }

  /** Reserve a wrdGuid */
  getNextGuid<T extends keyof S & string>(type: T): string {
    return generateRandomId("uuidv4");
  }

  insert<T extends keyof S & string>(type: T, value: Partial<WRDInsertable<S[T]>>, options: WRDInsertOptions & { temp: true }): Promise<number>;
  insert<T extends keyof S & string>(type: T, value: Partial<WRDInsertable<S[T]>>, options: WRDInsertOptions & { importMode: true }): Promise<number>;
  insert<T extends keyof S & string>(type: T, value: WRDInsertable<S[T]>, options?: WRDInsertOptions): Promise<number>;

  insert<T extends keyof S & string>(type: T, value: WRDInsertable<S[T]>, options?: WRDInsertOptions): Promise<number> {
    return this.getType(type).createEntity(value, options);
  }

  /** Updates fields of a specific entity
   * @param entity - wrdId of the entity to update, or a query object to find the entity (throws if none or multiple entities match the query)
   * @param value - Value to match (using condition "=")
   * @param options - Additional options for the filter
   * @example
   * ```typescript
   * /// Returns the wrdId of an entity with the first name "John" (or null if no such entity exists)
   * const result = await schema.search("wrdPerson", "wrdFirstName", "John");
   * ```
   */
  update<T extends keyof S & string>(type: T, entity: WRDEntityMatch<WRDSchemaType<S>, T>, value: WRDUpdatable<S[T]>, options?: WRDUpdateOptions): Promise<void> {
    return this.getType(type).updateEntity(entity, value, options);
  }

  /** Insert an entity, or update if it exists */
  upsert<T extends keyof S & string, Q extends object, U extends object>(type: T, query: Q & EnsureExactForm<Q, UpsertMatchQueryable<S[T]>>, value: U & EnsureExactForm<U, WRDUpdatable<S[T]>>, ...options: UpsertOptions<Omit<WRDInsertable<S[T]>, RequiredKeys<Q> | RequiredKeys<U>>, { historyMode?: SimpleHistoryMode | HistoryModeData } & WRDImportOptions>): Promise<[number, boolean]> {
    /* The '...options' construction is used to make ifNew only optional if you've set all required keys. Haven't found a way to it with options?
       Unfortunately this does give confusing errors if you forget a required paramteer:
       Expected 4 arguments, but got 3.ts(2554)
       Arguments for the rest parameter 'options' were not provided.
    */
    return this.getType(type).upsert(query, value, ...options);
  }

  /** Returns the wrdId of an entity that has a field with a specific value, or null if not found.
   * @param field - Field to filter on
   * @param value - Value to match (using condition "=")
   * @param options - Additional options for the filter
   * @example
   * ```typescript
   * /// Returns the wrdId of an entity with the first name "John" (or null if no such entity exists)
   * const result = await schema.search("wrdPerson", "wrdFirstName", "John");
   * ```
   */
  search<T extends keyof S & string, F extends AttrRef<S[T]>>(type: T, field: F, value: WhereValueOptions<S[T], F, WhereConditions<S[T], F> & "=">["value"], options?: GetOptionsIfExists<WhereValueOptions<S[T], F, WhereConditions<S[T], F> & "=">, object> & { historyMode?: SimpleHistoryMode | HistoryModeData }): Promise<number | null> {
    return this.getType(type).search(field, value, options);
  }

  /** Returns the wrdId of the entity that matches the properties of the query object.
   * @param type - Type to search in
   * @param query - Query object (field-value pairs)
   * @param options - Options for the search
   */
  find<T extends keyof S & string>(type: T, query: MatchObjectQueryable<S[T]>, options?: { historyMode?: SimpleHistoryMode | HistoryModeData }): Promise<number | null> {
    return this.getType(type).find(query, options);
  }

  // Overloads: allowMisisng controls null or not, export controls export flag setting

  async getFields<M extends OutputMap<S[T]>, T extends keyof S & string>(type: T, id: WRDEntityMatch<WRDSchemaType<S>, T>, mapping: M, options: GetFieldsOptions & { allowMissing: true; export: true }): Promise<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, true> | null>;
  async getFields<M extends OutputMap<S[T]>, T extends keyof S & string>(type: T, id: WRDEntityMatch<WRDSchemaType<S>, T>, mapping: M, options: GetFieldsOptions & { allowMissing: true; export?: false | undefined }): Promise<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, false> | null>;
  async getFields<M extends OutputMap<S[T]>, T extends keyof S & string>(type: T, id: WRDEntityMatch<WRDSchemaType<S>, T>, mapping: M, options: GetFieldsOptions & { export: true }): Promise<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, true>>;
  async getFields<M extends OutputMap<S[T]>, T extends keyof S & string>(type: T, id: WRDEntityMatch<WRDSchemaType<S>, T>, mapping: M, options: GetFieldsOptions & { export?: false | undefined }): Promise<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, false>>;
  async getFields<M extends OutputMap<S[T]>, T extends keyof S & string>(type: T, id: WRDEntityMatch<WRDSchemaType<S>, T>, mapping: M): Promise<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, false>>;
  async getFields<M extends OutputMap<S[T]>, T extends keyof S & string, Export extends boolean>(type: T, id: WRDEntityMatch<WRDSchemaType<S>, T>, mapping: M, options?: GetFieldsOptions): Promise<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, Export> | null>;

  async getFields<M extends OutputMap<S[T]>, T extends keyof S & string, Export extends boolean>(type: T, id: WRDEntityMatch<WRDSchemaType<S>, T>, mapping: M, options?: GetFieldsOptions): Promise<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, Export> | null> {
    const baseQuery = this.query(type).select(mapping);
    const selector = typeof id === "number" ? baseQuery.where("wrdId", "=" as any, id as any) : baseQuery.match(id);
    const rows: Array<MapRecordOutputMap<S[T], RecordizeOutputMap<S[T], M>, Export>> = await selector
      .historyMode(options?.historyMode || "active")
      .execute(options);

    if (rows.length)
      return rows[0];

    if (options?.allowMissing)
      return null;

    throw new Error(`No such ${type} #${id} in schema ${this.tag}`);
  }

  enrich<
    T extends keyof S & string,
    EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
    DataRow extends { [K in EnrichKey]: number | null },
    Mapping extends EnrichOutputMap<S[T]>,
    RightOuterJoin extends boolean = false,
  >(
    type: T,
    data: DataRow[],
    field: EnrichKey,
    mapping: Mapping,
    options: {
      /** Keep original data records even if no match was found*/
      allowMissing?: RightOuterJoin;
      /** @deprecated With the modern wrd() API you should switch to allowMissing: true */
      rightOuterJoin?: RightOuterJoin;
      /** History mode for matching enriching records */
      historyMode?: SimpleHistoryMode | HistoryModeData;
    } = {}
  ): WRDEnrichResult<S, T, EnrichKey, DataRow, Mapping, RightOuterJoin> {
    return this.getType(type).enrich(data, field, mapping, options);
  }

  close<T extends keyof S & string>(type: T, ids: number | number[], options?: EntityCloseOptions): Promise<void> {
    return this.getType(type).close(ids, options);
  }

  delete<T extends keyof S & string>(type: T, ids: number | number[]): Promise<void> {
    return this.getType(type).close(ids, { mode: "delete" });
  }

  extendWith<T extends SchemaTypeDefinition>(): WRDLegacySchema<CombineSchemas<S, T>> {
    return this as unknown as WRDLegacySchema<CombineSchemas<S, T>>;
  }

  async getEventMasks(type: keyof S & string | Array<keyof S & string>): Promise<string[]> {
    type = Array.isArray(type) ? type : [type];
    const schemadata = await this.__ensureSchemaData();
    const retval = new Set<string>([`wrd:schema.${schemadata.schema.id}.change`]);
    for (const tag of type) {
      const typeRec = schemadata.typeTagMap.get(tag);
      if (!typeRec)
        throw new Error(`No such type ${JSON.stringify(tag)}`);
      for (const childId of typeRec.childTypeIds)
        retval.add(`wrd:type.${childId}.change`);
    }
    return Array.from(retval).sort();
  }

}

export class WRDLegacySchema<S extends SchemaTypeDefinition = AnySchemaType> extends WRDSchemaType<S> {
  getType<T extends keyof S & string>(type: T): WRDType<S, T> {
    return new WRDType<S, T>(this, type, true);
  }
  /** @deprecated use query() in WebHare 5.4.1+ */
  selectFrom<T extends keyof S & string>(type: T): WRDSingleQueryBuilder<S, T, null> {
    const wrdtype = this.getType(type);
    return new WRDSingleQueryBuilder(wrdtype, null, [], null, null);
  }
}

export type AnyWRDType = WRDType<any, any>;

export class WRDType<S extends SchemaTypeDefinition, T extends keyof S & string> {
  schema: WRDSchemaType<S>;
  tag: T;
  public readonly legacySchema: boolean;

  constructor(schema: WRDSchemaType<S>, tag: T, legacySchema: boolean) {
    this.schema = schema;
    this.tag = tag;
    this.legacySchema = legacySchema;
  }

  /** Test whether this type actually exists in the database */
  async exists() {
    const schemaid = await this.schema.getId();
    const typeinfo = await db<PlatformDB>().
      selectFrom("wrd.types").
      select(["id"]). //we need to select *something* or the PG/Kysely integration goes boom
      where("wrd_schema", "=", schemaid).
      where("tag", "=", tagToHS(this.tag)).
      executeTakeFirst();

    return Boolean(typeinfo);
  }

  async _getType() {
    return this.schema[getWRDSchemaType](this.tag, false);
  }

  async listAttributes(parent?: number | string | null): Promise<WRDAttributeConfiguration[]> {
    if (typeof parent === "string")
      checkValidWRDTag(parent, { allowMultiLevel: true });
    const schemadata = await this.schema.__ensureSchemaData();
    const typeRec = schemadata.typeTagMap.get(this.tag);
    if (!typeRec)
      throw new Error(`No such type ${JSON.stringify(this.tag)}`);

    if (typeof parent === "string") {
      const parentId = typeRec?.attrByFullTagMap.get(parent)?.id;
      if (!parentId)
        throw new Error(`No such parent attribute ${JSON.stringify(parent)} in type ${this.tag}`);
      parent = parentId;
    }

    const attrRecs = parent ?
      typeRec?.parentAttrMap.get(parent) ?? [] :
      typeRec?.rootAttrMap.values().toArray() ?? [];

    const removeAttributes = this.legacySchema ? Object.keys(legacyTranslations) : Object.values(legacyTranslations);
    return attrRecs.filter(_ =>
      !removeAttributes.includes(_.fullTag) &&
      !(!this.legacySchema && _.fullTag === "wrdTitle" && (this.tag === "wrdPerson" || this.tag === "wrdOrganization"))
    ).map((attrRec): WRDAttributeConfiguration => ({
      id: attrRec.id || null,
      tag: attrRec.fullTag,
      attributeType: attrRec.attributetype > 0 ? WRDAttributeTypes[attrRec.attributetype - 1] : WRDBaseAttributeTypes[-attrRec.attributetype - 1],
      checkLinks: attrRec.checklinks,
      domain: attrRec.domain ? schemadata.typeIdMap.get(attrRec.domain)?.tag ?? null : null,
      isUnsafeToCopy: attrRec.isunsafetocopy,
      isRequired: attrRec.required,
      isOrdered: attrRec.ordered,
      isReadOnly: attrRec.isreadonly,
      isUnique: attrRec.isunique,
      allowedValues: attrRec.allowedvalues ? attrRec.allowedvalues.split("\t") : [],
    }));
  }

  async createEntity(value: WRDInsertable<S[T]>, options?: WRDInsertOptions): Promise<number> {
    if (!this.legacySchema)
      value = translateToLegacyUpdate(value);

    const res = await __internalUpdEntity(this, value, 0, options || {});
    return res.entityId;
  }

  async updateEntity(entity: number | MatchObjectQueryable<S[T]>, value: WRDUpdatable<S[T]>, options?: WRDUpdateOptions): Promise<void> {
    if (!this.legacySchema)
      value = translateToLegacyUpdate(value);

    if (typeof entity === "object") {
      const matches = await this.schema.query(this.tag).select("wrdId").match(entity).execute();
      if (matches.length !== 1)
        throw new Error(`Expected exactly one match for update, got ${matches.length}`);
      entity = matches[0] as number;
    }

    //Updatable and Insertable only differ in practice on wrdId, so check for wrdId and then cast
    if ("wrdId" in value)
      throw new Error(`An entity update may not set wrdId`);
    await __internalUpdEntity(this, value as WRDInsertable<S[T]>, entity, options || {});
  }

  async upsert<Q extends object, U extends object>(query: Q & EnsureExactForm<Q, UpsertMatchQueryable<S[T]>>, value: U & EnsureExactForm<U, WRDUpdatable<S[T]>>, ...options: UpsertOptions<Omit<WRDInsertable<S[T]>, RequiredKeys<Q> | RequiredKeys<U>>, { historyMode?: SimpleHistoryMode | HistoryModeData } & WRDImportOptions>): Promise<[number, boolean]> {
    if (Array.isArray(query)) {
      // @ts-expect-error Fallback code for old upsert function signature. remove in WH5.7 or when all modules are updated
      [query, value] = [pick(value, query), omit(value, query)];
    }
    const result = await this.schema.query(this.tag).select("wrdId").match(query).historyMode(options[0]?.historyMode ?? "now").execute() as number[];
    if (result.length > 1) {
      const schemaVar = nameToCamelCase(`${this.schema.tag.replace(":", "_")}_schema`);
      throw new Error(`Query ${schemaVar}.upsert(${JSON.stringify(query)}, ...) matched ${result.length} entities, at most one is allowed`);
    }

    if ("wrdLimitDate" in value && value.wrdLimitDate === null && options[0]?.historyMode !== "all")
      throw new Error(`Resetting wrdLimitDate requires historyMode: all`);
    if ("wrdClosed" in value && value.wrdClosed === null && options[0]?.historyMode !== "all")
      throw new Error(`Resetting wrdClosed requires historyMode: all`);

    const importOptions = pickImportOptions(options[0]);
    if (result.length === 1) {
      await this.updateEntity(result[0], value, importOptions);
      return [result[0], false];
    } else if (result.length > 1) {
      throw new Error(`Query matched multiple entities, expected at most one`);
    }

    const newValue = typeof options[0]?.ifNew === "function" ? await options[0].ifNew() : options[0]?.ifNew;

    /* TODO: verify if all updatable / queryable values can be converted to insertable values */
    const newId = await this.createEntity({ ...query, ...value, ...newValue } as unknown as WRDInsertable<S[T]>, importOptions);
    return [newId, true];
  }

  async search<F extends AttrRef<S[T]>>(field: F, value: WhereValueOptions<S[T], F, WhereConditions<S[T], F> & "=">["value"], options?: GetOptionsIfExists<WhereValueOptions<S[T], F, WhereConditions<S[T], F> & "=">, object> & { historyMode?: SimpleHistoryMode | HistoryModeData }): Promise<number | null> {
    const historyMode = toHistoryData(options?.historyMode ?? "now");
    type FilterOverride = { field: keyof S[T] & string; condition: AllowedFilterConditions; value: unknown };
    const list = await runSimpleWRDQuery(this, "wrdId", [{ field, condition: "=", value, options } as FilterOverride], historyMode, 1);
    return list.length ? list[0] as number : null;
  }

  /** Returns the wrdId of the entity that matches the properties of the query object.
   * @param query - Query object (field-value pairs)
   * @param options - Options for the search
   */
  find(query: MatchObjectQueryable<S[T]>, options?: { historyMode?: SimpleHistoryMode | HistoryModeData }): Promise<number | null> {
    const baseQuery = this.schema.query(this.tag).select("wrdId").match(query).historyMode(options?.historyMode ?? "now");
    return baseQuery.executeRequireAtMostOne() as Promise<number | null>;
  }

  private async getBulkFields<Mapping extends EnrichOutputMap<S[T]>, Id extends number | null>(
    enrichMapping: Mapping,
    ids: Id[],
    isLeftOuterJoin: boolean,
    matchCase: boolean, //FIXME unused and thus untested...
    historyMode: HistoryModeData): Promise<Map<Id, MapEnrichRecordOutputMap<S[T], RecordizeEnrichOutputMap<S[T], Mapping>, false>>> {
    const vals = await runSimpleWRDQuery(
      this,
      { __joinId: "wrdId", data: recordizeEnrichOutputMap(enrichMapping) },
      isLeftOuterJoin ? [] : [{ field: "wrdId", condition: "in", value: ids.filter(isTruthy) }],
      historyMode,
      null) as Array<{ __joinId: Id; data: MapEnrichRecordOutputMap<S[T], RecordizeEnrichOutputMap<S[T], Mapping>, false> }>;

    return new Map(vals.map(row => [row.__joinId, row.data]));
  }

  async enrich<
    EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
    DataRow extends { [K in EnrichKey]: number | null },
    Mapping extends EnrichOutputMap<S[T]>,
    RightOuterJoin extends boolean = false,
  >(
    data: DataRow[],
    field: EnrichKey,
    mapping: Mapping,
    options: {
      /** Keep original data records even if no match was found*/
      allowMissing?: RightOuterJoin;
      /** @deprecated With the modern wrd() API you should switch to allowMissing: true */
      rightOuterJoin?: RightOuterJoin;
      /** History mode for matching enriching records */
      historyMode?: SimpleHistoryMode | HistoryModeData;
    } = {}
  ): WRDEnrichResult<
    S,
    T,
    EnrichKey,
    DataRow,
    Mapping,
    RightOuterJoin
  > {
    type RetVal = ReturnType<typeof this.enrich< EnrichKey, DataRow, Mapping, RightOuterJoin>>;

    type RightOuterJoinType = true extends RightOuterJoin ?
      never :
      MapEnrichRecordOutputMapWithDefaults<S[T], RecordizeEnrichOutputMap<S[T], Mapping>, false>;

    const historyMode = toHistoryData(options.historyMode ?? "now");

    const rightOuterJoin = ((options.allowMissing ?? options.rightOuterJoin) ?
      () => {
        const recordizedOutputMap = recordizeOutputMap(mapping);
        return getDefaultJoinRecord(this, recordizedOutputMap);
      } : null) as (() => RightOuterJoinType) | null;

    const result = executeEnrichment<
      DataRow,
      EnrichKey,
      MapEnrichRecordOutputMap<S[T], RecordizeEnrichOutputMap<S[T], Mapping>, false>,
      never,
      RightOuterJoinType,
      never>(
        data,
        field,
        {},
        (ids, isLeftOuterJoin, matchCase) => this.getBulkFields(mapping, ids, isLeftOuterJoin, matchCase, historyMode),
        null,
        rightOuterJoin,
      );

    return result as RetVal;
  }

  async isReferenced(id: number): Promise<boolean> {
    if (!id)
      return false;

    if (await db<PlatformDB>().selectFrom("wrd.entities").select("id").where("leftentity", "=", id).where("id", "!=", id).executeTakeFirst())
      return true;
    if (await db<PlatformDB>().selectFrom("wrd.entities").select("id").where("rightentity", "=", id).where("id", "!=", id).executeTakeFirst())
      return true;
    if (await db<PlatformDB>().selectFrom("wrd.entity_settings").select("id").where("setting", "=", id).where("entity", "!=", id).executeTakeFirst())
      return true;

    return false;
  }

  private async __closeEntities(ids: number[], closeAt: Date): Promise<void> {
    //Don't move the close date of entities that were already closed
    const alreadyClosed = new Set((await db<PlatformDB>().selectFrom("wrd.entities").select("id").where("id", "in", [...new Set(ids)]).where("limitdate", "<=", closeAt).execute()).map(_ => _.id));
    for (const id of ids) {
      if (alreadyClosed.has(id))
        continue;
      //@ts-expect-error WRD doesn't recognize wrdClosed/wrdLimitDate as existing everywhere
      await this.updateEntity(id, this.legacySchema ? { wrdLimitDate: closeAt } : { wrdClosed: closeAt });
    }
  }

  private async __deleteEntities(ids: number[]): Promise<void> {
    const schemadata = await this.schema.__ensureSchemaData();
    const typeRec = schemadata.typeTagMap.get(this.tag);
    if (!typeRec)
      throw new Error(`No such type ${JSON.stringify(this.tag)}`);

    // Only delete existing entities of this type or its subtypes. Any other id points to a logic error in the caller,
    // so check them all before deleting anything
    const toDelete = await db<PlatformDB>().selectFrom("wrd.entities").select(["id", "type"]).where("id", "in", [...new Set(ids)]).execute();
    const typeOf = new Map(toDelete.map(e => [e.id, e.type]));
    for (const id of ids) {
      const type = typeOf.get(id);
      if (type === undefined)
        throw new Error(`Trying to delete entity #${id} which does not exist`);
      if (!typeRec.childTypeIds.includes(type))
        throw new Error(`Trying to delete entity #${id} of type #${type} but we are type #${typeRec.id}`);
    }

    await db<PlatformDB>().deleteFrom("wrd.entities").where("id", "in", toDelete.map(e => e.id)).execute();
    for (const entity of toDelete)
      wrdFinishHandler().entityDeleted(schemadata.schema.id, entity.type, entity.id);
    return;
  }

  async close(ids: number | number[], options?: EntityCloseOptions): Promise<void> {
    const closeMode = options?.mode ?? "close";
    validateCloseMode(closeMode);

    ids = Array.isArray(ids) ? ids : [ids];
    if (!ids.length)
      return;

    if (closeMode === "delete")
      return this.__deleteEntities(ids);
    if (closeMode === "close")
      return this.__closeEntities(ids, new Date);

    const toclose: number[] = [], todelete: number[] = [];

    for (const id of ids) {
      const isreferred = await this.isReferenced(id); //TODO add bulk checker
      switch (closeMode) {
        case "close-denyreferred":
          if (isreferred)
            throw new Error(`Entity ${id} cannot be closed, it is still being referred`);

          toclose.push(id);
          break;

        case "delete-closereferred":
          (isreferred ? toclose : todelete).push(id);
          break;

        case "delete-denyreferred":
          if (isreferred)
            throw new Error(`Entity ${id} cannot be deleted, it is still being referred`);

          todelete.push(id);
          break;
      }
    }

    if (todelete.length)
      await this.__deleteEntities(todelete);
    if (toclose.length)
      await this.__closeEntities(toclose, new Date);
  }

  async describeAttribute(tag: string): Promise<WRDAttributeConfiguration | null> {
    checkValidWRDTag(tag, { allowMultiLevel: true });
    const schemaData = await this.schema.__ensureSchemaData();
    const typeRec = schemaData.typeTagMap.get(this.tag);
    if (!typeRec)
      throw new Error(`No such type ${JSON.stringify(this.tag)}`);
    const attrRec = typeRec.attrByFullTagMap.get(tag);
    if (!attrRec)
      return null;

    const removeAttributes = this.legacySchema ? Object.keys(legacyTranslations) : Object.values(legacyTranslations);
    if (removeAttributes.includes(attrRec.fullTag))
      return null;

    return {
      id: attrRec.id || null,
      tag: attrRec.fullTag,
      attributeType: attrRec.attributetype > 0 ? WRDAttributeTypes[attrRec.attributetype - 1] : WRDBaseAttributeTypes[-attrRec.attributetype - 1],
      checkLinks: attrRec.checklinks,
      domain: attrRec.domain ? schemaData.typeIdMap.get(attrRec.domain)?.tag ?? null : null,
      isUnsafeToCopy: attrRec.isunsafetocopy,
      isRequired: attrRec.required,
      isOrdered: attrRec.ordered,
      isReadOnly: attrRec.isreadonly,
      isUnique: attrRec.isunique,
      allowedValues: attrRec.allowedvalues ? attrRec.allowedvalues.split("\t") : [],
    };
  }

  async getEventMasks(): Promise<string[]> {
    const schemadata = await this.schema.__ensureSchemaData();
    const typeRec = schemadata.typeTagMap.get(this.tag);
    if (!typeRec)
      throw new Error(`No such type ${JSON.stringify(this.tag)}`);

    return [
      `wrd:schema.${typeRec.schemaId}.change`,
      ...typeRec.childTypeIds.map(id => `wrd:type.${id}.change`),
    ].sort();
  }

  /** Get the name to us in error messages */
  getFormattedName() {
    return `'${this.schema.tag}.${this.tag}'`;
  }
}

/** Simple history modes:
 * now: Only show currently visible entities (the default for queryFrom)
 * all: Show all entities, including past and future - but no temporaries
 * active: Show all entities that are now visible plus any temporaries (the default for getFields).
 */
export type SimpleHistoryMode = "now" | "all" | "active" | "unfiltered"; //'active' because that doesn't really suggest 'time' as much as 'now' or 'at'
export type HistoryModeData = { mode: SimpleHistoryMode } | { mode: "at"; when: Date } | { mode: "range"; start: Date; limit: Date } | null;
type GetOptionsIfExists<T, Fallback> = T extends { options?: any } ? T["options"] : Fallback;

type QueryReturnArrayType<S extends SchemaTypeDefinition, T extends keyof S & string, O extends RecordOutputMap<S[T]> | null, Export extends boolean> = O extends RecordOutputMap<S[T]> ? Array<MapRecordOutputMap<S[T], O, Export>> : never;
type QueryReturnRowType<S extends SchemaTypeDefinition, T extends keyof S & string, O extends RecordOutputMap<S[T]> | null, Export extends boolean> = O extends RecordOutputMap<S[T]> ? MapRecordOutputMap<S[T], O, Export> : never;

function toHistoryData(mode: SimpleHistoryMode | HistoryModeData): HistoryModeData {
  return typeof mode === "string" ? { mode } : mode;
}

export class WRDQueryBuilder<S extends SchemaTypeDefinition, T extends keyof S & string> {
  protected type: WRDType<S, T>;
  protected wheres: Array<{ field: keyof S[T] & string; condition: AllowedFilterConditions; value: unknown; options: unknown }>;
  protected _historyMode: HistoryModeData;

  constructor(type: WRDType<S, T>, wheres: Array<{ field: keyof S[T] & string; condition: AllowedFilterConditions; value: unknown; options: unknown }>, historyMode: HistoryModeData) {
    this.type = type;
    this.wheres = wheres;
    this._historyMode = historyMode;
  }
}

export class WRDModificationBuilder<S extends SchemaTypeDefinition, T extends keyof S & string> extends WRDQueryBuilder<S, T> {
  //TODO can we share more of where / $call / historyMode with WRDSingleQueryBuilder?

  private __select<M extends OutputMap<S[T]>>(mapping: M): WRDSingleQueryBuilder<S, T, RecordizeOutputMap<S[T], M>> {
    const recordmapping = recordizeOutputMap<S[T], typeof mapping>(mapping);
    return new WRDSingleQueryBuilder(this.type, recordmapping, this.wheres, this._historyMode, null);
  }

  /** Returns a function that looks up (and caches) the accessor for a field of this type, or null if the type has no
   * such attribute */
  private async getFieldAccessorLookup(): Promise<(key: string) => AnyWRDAccessor | null> {
    const schemadata = await this.type.schema.__ensureSchemaData();
    const typeRec = schemadata.typeTagMap.get(this.type.tag) ?? throwError(`No such type ${JSON.stringify(this.type.tag)}`);
    const accessors = new Map<string, AnyWRDAccessor | null>;
    return (key: string) => {
      let accessor = accessors.get(key);
      if (accessor === undefined) {
        //rootAttrMap uses the legacy names of the base attributes
        const attr = typeRec.rootAttrMap.get(this.type.legacySchema ? key : legacyTranslations[key as keyof typeof legacyTranslations] ?? key);
        accessor = attr ? getAccessor(this.type, attr, typeRec.parentAttrMap) : null;
        accessors.set(key, accessor);
      }
      return accessor;
    };
  }

  /** Run the values of entity rows through their attributes' importValue, eg. to turn exported values (GUIDs, mapped
   * WHFS links, exported files) into the values they would be stored as, so they can be compared with the current values.
   * Fields that aren't attributes of this type are returned unchanged and left for the update code to reject.
   */
  private async importValues(rows: object[], getFieldAccessor: (key: string) => AnyWRDAccessor | null, importOptions: WRDImportOptions): Promise<Array<Record<string, unknown>>> {
    const out = new Array<Record<string, unknown>>;
    for (const row of rows) {
      const imported: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        if (value === undefined) //an undefined member means the value isn't set by this row
          continue;
        const accessor = getFieldAccessor(key);
        let importedValue = accessor ? accessor.importValue(value, importOptions) : value;
        if (isPromise(importedValue)) //sequentially, the import callbacks may not expect to run in parallel
          importedValue = await importedValue;
        imported[key] = importedValue;
      }
      out.push(imported);
    }
    return out;
  }

  /** Match only the entities for which the field meets the specified condition
   * @param field - Field to filter on
   * @param condition - Condition to match
   * @param value - Value to match
   * @param options - Additional options for the filter
   * @example
   * ```typescript
   * /// Returns an array of all wrdIds of entities with the first name "John".
   * const result = await schema.query("wrdPerson").select("wrdId").where("wrdFirstName", "=", "John").execute();
   * /// Returns an array of all wrdIds of entities that are born before 1980.
   * const result = await schema.query("wrdPerson").select("wrdId").where("wrdBirthDate", "&lt;", new Date(1980, 0, 1)).execute();
   * ```
   */
  where<Field extends WhereFields<S[T]>, Condition extends WhereConditions<S[T], Field>>(field: Field, condition: Condition, value: WhereValueOptions<S[T], Field, Condition>["value"], options?: GetOptionsIfExists<WhereValueOptions<S[T], Field, Condition>, object>): WRDModificationBuilder<S, T> {
    return new WRDModificationBuilder<S, T>(this.type, [...this.wheres, { field, condition, value, options }], this._historyMode);
  }

  /** Match only the entities that match all the properties in the specified object.
   * @param obj - Object with field-value pairs to match
   * @example
   * ```typescript
   * /// Returns an array of all wrdIds of entities with the first name "John" and last name "Doe".
   * const result = await schema.query("wrdPerson").select("wrdId").match({ wrdFirstName: "John", wrdLastName: "Doe" }).execute()
   * ```
   */
  match(obj: MatchObjectQueryable<S[T]>): WRDModificationBuilder<S, T> {
    const newWheres = Object.entries(obj).map(([field, value]) => ({ field, condition: "=" as const, value, options: undefined }));
    return new WRDModificationBuilder<S, T>(this.type, [...this.wheres, ...newWheres], this._historyMode);
  }

  $call(cb: (b: WRDModificationBuilder<S, T>) => WRDModificationBuilder<S, T>): WRDModificationBuilder<S, T> {
    return cb(this);
  }

  /*** Set the history mode for this query
   * @param mode - History mode
   * - "now": Only show currently visible entities
   * - "all": Show all entities, including past and future - but no temporaries
   * - `{ mode: "now" }`: Only show currently visible entities
   * - `{ mode: "all" }`: Show all entities, including past and future - but no temporaries
   * - `{ mode: "active" }`: Show all entities that are now visible plus any temporaries
   * - `{ mode: "unfiltered" }`: Show all entities (including invisible and temporaries)
   * - `{ mode: "at", when: Date }`: Show all entities that were visible at a specific time
   * - `{ mode: "range", start: Date, limit: Date }`: Show all entities that were visible anywhere in a range of time
   */
  historyMode(mode: SimpleHistoryMode | HistoryModeData): WRDModificationBuilder<S, T>;

  /*** Set the history mode for this query to show all entities that were visible at a specific time
   * @param mode - "at": Show all entities that were visible at a specific time
   * @param when - The time at which the entities are/were visible
  */
  historyMode(mode: "at", when: Date): WRDModificationBuilder<S, T>;

  /*** Set the history mode for this query to show all entities that were visible anywhere in a range of time
   * @param mode - "range": Show all entities that were visible anywhere in a range of time
   * @param start - Start of the range
   * @param limit - End of the range
  */
  historyMode(mode: "range", start: Date, limit: Date): WRDModificationBuilder<S, T>;

  historyMode(mode: SimpleHistoryMode | "at" | "range" | HistoryModeData, start?: Date, limit?: Date): WRDModificationBuilder<S, T> {
    if (typeof mode === "object")
      return new WRDModificationBuilder(this.type, this.wheres, mode);
    switch (mode) {
      case "active":
      case "all":
      case "now":
      case "unfiltered": {
        return new WRDModificationBuilder(this.type, this.wheres, { mode });
      }
      case "at": {
        return new WRDModificationBuilder(this.type, this.wheres, { mode, when: start! });
      }
      case "range": {
        return new WRDModificationBuilder(this.type, this.wheres, { mode, start: start!, limit: limit! });
      }
    }
  }

  async sync<F extends AttrRef<S[T]>>(joinAttribute: F, inrows: Array<WRDInsertable<S[T]>>, options?: SyncOptions) {
    const retval = {
      created: new Array<number>,
      updated: new Array<number>,
      unmatched: new Array<number>,
      matched: new Array<number>
    };

    const unmatchedCloseMode = options?.unmatched || "keep";
    if (unmatchedCloseMode !== 'keep')
      validateCloseMode(unmatchedCloseMode);

    /* Import the rows before matching them, so exported values (eg. GUIDs, mapped WHFS links, exported files) are
       matched and compared as the values they'd be stored as. Comparing the raw values would see every exported
       value as a change.

       createEntity/updateEntity import these values again when writing them, so every accessor's importValue must
       accept (and leave unchanged) a value that was already imported. */
    const importOptions = pickImportOptions(options);
    const getFieldAccessor = await this.getFieldAccessorLookup();
    const importedRows = await this.importValues(inrows, getFieldAccessor, importOptions);

    //gather rows to sync
    const currentCells = new Set<string>;
    for (const row of importedRows)
      for (const key of Object.keys(row))
        if (key !== joinAttribute)
          currentCells.add(key);

    const outputColumns = {
      wrdId: "wrdId",
      wrdClosed: this.type.legacySchema ? "wrdLimitDate" : "wrdClosed",
      joinField: joinAttribute,
      current: [...currentCells]
    };

    //TODO we should filter on joinField too or make this a two stage select. we don't need the currentcells for entities we won't be updating
    const currentRows: any[] = await this.__select(outputColumns).execute();
    const now = new Date();
    const currentRowMap = new Map<unknown, typeof currentRows[number]>();

    for (const row of currentRows) { //Build map but watch for duplicates that will prevent proper matching
      if (currentRowMap.has(row.joinField))
        throw new Error(`Duplicate joinField '${row.joinField.toString()}' in current data (entity #${row.wrdId} and ${currentRowMap.get(row.joinField)!.wrdId})`);
      currentRowMap.set(row.joinField, row);
    }

    const inrowKeys = new Map<unknown, number>;
    for (const [idx, row] of importedRows.entries()) {
      const rowkey = row[joinAttribute] as string | number | null;
      if (!rowkey)
        throw new Error(`Import row #${idx} has no value for '${joinAttribute}'`);
      if (inrowKeys.has(rowkey))
        throw new Error(`Duplicate joinField '${rowkey.toString()}' in imported data (row #${inrowKeys.get(rowkey)} and #${idx})`);
      inrowKeys.set(rowkey, idx);
    }

    const expectedKeys = new Set;
    for (const inrow of importedRows as any[]) {
      if (!(joinAttribute in inrow))
        throw new Error(`ImportEntities: joinAttribute ${joinAttribute} not found in input row`);

      //FIXME warn if joinAttribute is not unique in source data
      const inrowkey = inrow[joinAttribute as string];
      expectedKeys.add(inrowkey);

      const currentRow: any = currentRowMap.get(inrowkey);

      if (!currentRow) { //it's a new entity
        const newid = await this.type.createEntity(
          this.type.legacySchema ? { wrdCreationDate: now, wrdModificationDate: now, ...inrow }
            : { wrdCreated: now, wrdModified: now, ...inrow }, importOptions);
        retval.created.push(newid);
      } else { //we may have to update the existing entity
        const changes: any = {};
        //re-open entity if it was closed
        if (currentRow["wrdClosed"]) //we renamed it on selection but need to use right name when setting
          changes[this.type.legacySchema ? "wrdLimitDate" : "wrdClosed"] = null;

        for (const key of currentCells) {
          if (inrow[key] === undefined) //a missing value or undefined means the value isn't set by this row
            continue;
          //fields that aren't attributes of this type are passed on, so the update rejects them
          const accessor = getFieldAccessor(key);
          let isSame = accessor ? accessor.isEqualValue(currentRow.current[key], inrow[key]) : false;
          if (isPromise(isSame))
            isSame = await isSame;
          if (!isSame)
            changes[key] = inrow[key];
        }

        if (Object.keys(changes).length) { // we need to update
          await this.type.updateEntity(currentRow.wrdId, changes, importOptions);
          retval.updated.push(currentRow.wrdId);
        } else {
          retval.matched.push(currentRow.wrdId);
        }
      } //done update

      currentRowMap.delete(inrowkey);
    }

    const unreferenced = [...currentRowMap.values()].map(_ => _.wrdId);
    retval.unmatched = unreferenced;
    if (retval.unmatched.length && unmatchedCloseMode !== 'keep')
      await this.type.close(retval.unmatched, { mode: unmatchedCloseMode });

    return retval;
  }
}

/* The query object. We are initially created by selectFrom() with an O === null - select() then recreates us with a set O
*/
export class WRDSingleQueryBuilder<S extends SchemaTypeDefinition, T extends keyof S & string, O extends RecordOutputMap<S[T]> | null> extends WRDQueryBuilder<S, T> {
  private selects: O;
  private _limit: number | null;

  constructor(type: WRDType<S, T>, selects: O, wheres: Array<{ field: keyof S[T] & string; condition: AllowedFilterConditions; value: unknown; options: unknown }>, historyMode: HistoryModeData, limit: number | null) {
    super(type, wheres, historyMode);
    this.selects = selects;
    this._limit = limit;
  }

  private describeQuery() {
    const schemaVar = nameToCamelCase(`${this.type.schema.tag.replace(":", "_")} _schema`);
    return `${schemaVar}.query(${JSON.stringify(this.type.tag)}).select(${JSON.stringify(this.selects)})${this.wheres.map(_ => `.where(${JSON.stringify(_.field)}, ${JSON.stringify(_.condition)}, ${JSON.stringify(_.value)})`).join("")}${this._historyMode ? `.historyMode(${JSON.stringify(this._historyMode)})` : ""}${this._limit !== null ? `.limit(${this._limit})` : ""}`;
  }

  select<M extends OutputMap<S[T]>>(mapping: M): WRDSingleQueryBuilder<S, T, CombineRecordOutputMaps<S[T], O, RecordizeOutputMap<S[T], M>>> {
    if (this.type.legacySchema)
      validateLegacyOutputMap(mapping);
    else
      validateModernOutputMap(mapping);

    const recordmapping = recordizeOutputMap<S[T], typeof mapping>(mapping);
    return new WRDSingleQueryBuilder(this.type, combineRecordOutputMaps(this.selects, recordmapping), this.wheres, this._historyMode, this._limit);
  }

  where<Field extends WhereFields<S[T]>, Condition extends WhereConditions<S[T], Field>>(field: Field, condition: Condition, value: WhereValueOptions<S[T], Field, Condition>["value"], options?: GetOptionsIfExists<WhereValueOptions<S[T], Field, Condition>, object>): WRDSingleQueryBuilder<S, T, O> {
    return new WRDSingleQueryBuilder(this.type, this.selects, [...this.wheres, { field, condition, value, options }], this._historyMode, this._limit);
  }

  match(obj: MatchObjectQueryable<S[T]>): WRDSingleQueryBuilder<S, T, O> {
    const newwheres = Object.entries(obj).map(([field, value]) => ({ field, condition: "=" as const, value, options: undefined }));
    return new WRDSingleQueryBuilder(this.type, this.selects, [...this.wheres, ...newwheres], this._historyMode, this._limit);
  }

  $call<TO extends RecordOutputMap<S[T]> | null>(cb: (b: WRDSingleQueryBuilder<S, T, O>) => WRDSingleQueryBuilder<S, T, TO>): WRDSingleQueryBuilder<S, T, TO> {
    return cb(this);
  }

  /*** Set the history mode for this query
   * @param mode - History mode
   * - "now": Only show currently visible entities
   * - "all": Show all entities, including past and future - but no temporaries
   * - `{ mode: "now" }`: Only show currently visible entities
   * - `{ mode: "all" }`: Show all entities, including past and future - but no temporaries
   * - `{ mode: "active" }`: Show all entities that are now visible plus any temporaries
   * - `{ mode: "unfiltered" }`: Show all entities (including invisible and temporaries)
   * - `{ mode: "at", when: Date }`: Show all entities that were visible at a specific time
   * - `{ mode: "range", start: Date, limit: Date }`: Show all entities that were visible anywhere in a range of time
   */
  historyMode(mode: SimpleHistoryMode | HistoryModeData): WRDSingleQueryBuilder<S, T, O>;

  /*** Set the history mode for this query to show all entities that were visible at a specific time
   * @param mode - "at": Show all entities that were visible at a specific time
   * @param when - The time at which the entities are/were visible
   */
  historyMode(mode: "at", when: Date): WRDSingleQueryBuilder<S, T, O>;

  /*** Set the history mode for this query to show all entities that were visible anywhere in a range of time
   * @param mode - "range": Show all entities that were visible anywhere in a range of time
   * @param start - Start of the range
   * @param limit - End of the range
   */
  historyMode(mode: "range", start: Date, limit: Date): WRDSingleQueryBuilder<S, T, O>;

  historyMode(mode: SimpleHistoryMode | "at" | "range" | HistoryModeData, start?: Date, limit?: Date): WRDSingleQueryBuilder<S, T, O> {
    if (typeof mode === "object")
      return new WRDSingleQueryBuilder(this.type, this.selects, this.wheres, mode, this._limit);
    switch (mode) {
      case "now":
      case "active":
      case "unfiltered":
      case "all": {
        return new WRDSingleQueryBuilder(this.type, this.selects, this.wheres, { mode }, this._limit);
      }
      case "at": {
        return new WRDSingleQueryBuilder(this.type, this.selects, this.wheres, { mode, when: start! }, this._limit);
      }
      case "range": {
        return new WRDSingleQueryBuilder(this.type, this.selects, this.wheres, { mode, start: start!, limit: limit! }, this._limit);
      }
      default:
        throw new Error(`Unknown history mode '${mode}'`);
    }
  }

  limit(limit: number | null): WRDSingleQueryBuilder<S, T, O> {
    if (limit && limit < 0)
      throw new Error(`Illegal negative query result limit`);
    return new WRDSingleQueryBuilder(this.type, this.selects, this.wheres, this._historyMode, limit);
  }

  private async executeInternal<Export extends boolean>(options?: ExportOptions): Promise<QueryReturnArrayType<S, T, O, Export>> {
    if (!this.selects)
      throw new Error(`A select is required`);

    return runSimpleWRDQuery(this.type, this.selects || {}, this.wheres, this._historyMode, this._limit, options) as unknown as Promise<QueryReturnArrayType<S, T, O, Export>>;
  }

  enrich<
    EnrichTypeTag extends keyof S & string,
    EnrichKey extends keyof DataRow & NumberOrNullKeys<DataRow>,
    Mapping extends EnrichOutputMap<S[EnrichTypeTag]>,
    RightOuterJoin extends boolean = false,
    DataRow extends QueryReturnRowType<S, T, O, false> & Record<EnrichKey, number | null> = QueryReturnRowType<S, T, O, false> & Record<EnrichKey, number | null>,
  >(type: EnrichTypeTag,
    field: EnrichKey,
    mapping: Mapping,
    options: {
      /** Keep original data records even if no match was found*/
      allowMissing?: RightOuterJoin;
      /** @deprecated With the modern wrd() API you should switch to allowMissing: true */
      rightOuterJoin?: RightOuterJoin;
      /** History mode for matching enriching records */
      historyMode?: SimpleHistoryMode | HistoryModeData;
    } = {}
  ): WRDSingleQueryBuilderWithEnrich<S,
    Awaited<WRDEnrichResult<
      S,
      EnrichTypeTag,
      EnrichKey,
      DataRow,
      Mapping,
      RightOuterJoin>>[number]> {
    return new WRDSingleQueryBuilderWithEnrich(this.type.schema, this, [{ type, field, mapping, options }]);
  }

  execute(options: ExportOptions & { export: true }): Promise<QueryReturnArrayType<S, T, O, true>>;
  execute(options?: ExportOptions & { export?: false | undefined }): Promise<QueryReturnArrayType<S, T, O, false>>;
  execute<Export extends boolean>(options?: ExportOptions): Promise<QueryReturnArrayType<S, T, O, Export>>;

  execute<Export extends boolean>(options?: ExportOptions): Promise<QueryReturnArrayType<S, T, O, Export>> {
    return this.executeInternal(options);
  }

  executeRequireExactlyOne(options: ExportOptions & { export: true }): Promise<QueryReturnArrayType<S, T, O, true>[number]>;
  executeRequireExactlyOne(options?: ExportOptions & { export?: false | undefined }): Promise<QueryReturnArrayType<S, T, O, false>[number]>;
  executeRequireExactlyOne<Export extends boolean>(options?: ExportOptions): Promise<QueryReturnArrayType<S, T, O, Export>[number]>;

  async executeRequireExactlyOne<Export extends boolean>(options?: ExportOptions): Promise<QueryReturnArrayType<S, T, O, Export>[number]> {
    if (this._limit === null)
      return this.limit(2).executeRequireExactlyOne(options);
    return this.executeInternal(options).then(res => {
      if (res.length !== 1)
        throw new Error(`Expected exactly one result, got ${res.length} when running ${this.describeQuery()}.executeRequireExactlyOne()`);
      return res[0];
    });
  }

  async executeRequireAtMostOne(options: ExportOptions & { export: true }): Promise<QueryReturnArrayType<S, T, O, true>[number] | null>;
  async executeRequireAtMostOne(options?: ExportOptions & { export?: false | undefined }): Promise<QueryReturnArrayType<S, T, O, false>[number] | null>;
  async executeRequireAtMostOne<Export extends boolean>(options?: ExportOptions): Promise<QueryReturnArrayType<S, T, O, Export>[number] | null>;

  async executeRequireAtMostOne<Export extends boolean>(options?: ExportOptions): Promise<QueryReturnArrayType<S, T, O, Export>[number] | null> {
    if (this._limit === null)
      return this.limit(2).executeRequireAtMostOne() as Promise<QueryReturnArrayType<S, T, O, Export>[number] | null>;
    return this.executeInternal().then(res => {
      if (res.length > 1)
        throw new Error(`Expected at most one result, got ${res.length} when running ${this.describeQuery()}.executeRequireAtMostOne()`);
      return res[0] ?? null;
    });
  }

  async getEventMasks(): Promise<string[]> {
    return this.type.getEventMasks();
  }
}

export class WRDSingleQueryBuilderWithEnrich<S extends SchemaTypeDefinition, O extends object> {
  private schema: WRDSchemaType<S>;
  private baseQuery: WRDSingleQueryBuilder<S, any, any>;
  private enriches: Array<{
    type: string;
    field: string;
    mapping: any;
    options: any;
  }>;

  constructor(schema: WRDSchemaType<S>, baseQuery: WRDSingleQueryBuilder<S, any, any>, enriches: Array<{
    type: string;
    field: string;
    mapping: any;
    options: any;
  }>) {
    this.schema = schema;
    this.baseQuery = baseQuery;
    this.enriches = enriches;
  }

  private describeQuery() {
    return `${this.baseQuery["describeQuery"]()}${this.enriches.map(enrich => `.enrich(${JSON.stringify(enrich.type)}, ${JSON.stringify(enrich.field)}, ${JSON.stringify(enrich.mapping)}${enrich.options ? `, ${JSON.stringify(enrich.options)}` : ""})`).join("")}`;
  }

  private async executeInternal(options?: ExportOptions): Promise<O[]> {
    let retval = await this.baseQuery.execute(options) as any;
    for (const enrich of this.enriches)
      retval = await this.schema.enrich(enrich.type, retval, enrich.field as never, enrich.mapping, enrich.options);
    return retval as O[];
  }

  enrich<
    EnrichTypeTag extends keyof S & string,
    EnrichKey extends keyof O & NumberOrNullKeys<O>,
    Mapping extends EnrichOutputMap<S[EnrichTypeTag]>,
    RightOuterJoin extends boolean = false,
  >(type: EnrichTypeTag,
    field: EnrichKey,
    mapping: Mapping,
    options: {
      /** Keep original data records even if no match was found*/
      allowMissing?: RightOuterJoin;
      /** @deprecated With the modern wrd() API you should switch to allowMissing: true */
      rightOuterJoin?: RightOuterJoin;
      /** History mode for matching enriching records */
      historyMode?: SimpleHistoryMode | HistoryModeData;
    } = {}
  ): WRDSingleQueryBuilderWithEnrich<S,
    Awaited<WRDEnrichResult<
      S,
      EnrichTypeTag,
      EnrichKey,
      O,
      Mapping,
      RightOuterJoin>>[number]> {
    return new WRDSingleQueryBuilderWithEnrich(this.schema, this.baseQuery, [...this.enriches, { type, field, mapping, options }]);
  }

  execute(options?: ExportOptions): Promise<O[]> {
    return this.executeInternal(options);
  }

  executeRequireExactlyOne(options?: ExportOptions): Promise<O> {
    return this.executeInternal(options).then(res => {
      if (res.length !== 1)
        throw new Error(`Expected exactly one result, got ${res.length} when running ${this.describeQuery()}.executeRequireExactlyOne()`);
      return res[0];
    });
  }

  executeRequireAtMostOne(options?: ExportOptions): Promise<O | null> {
    return this.executeInternal(options).then(res => {
      if (res.length > 1)
        throw new Error(`Expected at most one result, got ${res.length} when running ${this.describeQuery()}.executeRequireAtMostOne()`);
      return res[0] ?? null;
    });
  }

  async getEventMasks(): Promise<string[]> {
    const masks = await this.baseQuery.getEventMasks();
    for (const maskList of await Promise.all(this.enriches.map(enrich => this.schema.getType(enrich.type).getEventMasks())))
      masks.push(...maskList);
    return [...new Set(masks)].sort();
  }
}
