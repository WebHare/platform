// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/wrd" {
}

import { WRDLegacySchema, WRDSchemaType, invalidateSchemaCachesAfterMetadataChange, invalidateSchemaCachesOnRollback, type WRDSchemaTypeOf, type AnyWRDSchema } from "./schema";
import { WRDWritableSchema, type WRDWritableType } from "./writableschema";
export { AuthenticationSettings, type ExportedAuthenticationSettings } from "./authsettings";
export { isValidWRDTag } from "./wrdsupport";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { broadcastOnCommit, db } from "@webhare/whdb";
import type { WRDAttributeType, WRDMetaType, WRDInsertable, WRDUpdatable, AnySchemaType, SchemaTypeDefinitionModern, MatchObjectQueryable } from "./types";
import { isValidWRDSchemaTag } from "./wrdsupport";
import { wrdFinishHandler } from "./finishhandler";
import { scheduleTask, scheduleTimedTask } from "@webhare/tasks";

export { getSchemaSettings, updateSchemaSettings } from "./settings";
export { importIntoWRDSchema } from "./import";
export type { WRDImportOptions } from "./schema";
export { WRDLegacySchema as WRDSchema, type WRDAttributeType, type WRDMetaType, type AnyWRDSchema };
export type { WRDInsertable, WRDUpdatable, WRDSchemaTypeOf, WRDSchemaType, WRDWritableSchema, WRDWritableType };

import { parseModuleQualifiedName } from "@webhare/services/src/naming";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import { parseSchema, wrd_baseschemaresource } from "./schemaparser";
import { loadlib } from "@webhare/harescript";
import { generateRandomId, regExpFromWildcards } from "@webhare/std";
import { updateSchemaSettings } from "./settings";
export { describeEntity, type DescribedEntity } from "./db";

export type { AnySchemaType };
import type { } from "@mod-platform/generated/ts/wrd.ts";

// @ts-ignore -- this file is only accessible when this is file loaded from a module (not from the platform tsconfig). this line *must* remain a @ts-ignore
import type { } from "wh:ts/wrd.ts";

export interface WRDSchemaLike {
  "*": AnySchemaType;
}

type EntityMatchSchema<Schema extends keyof WRDSchemaLike | AnyWRDSchema> =
  Schema extends keyof WRDSchemaLike ? WRDSchemaLike[Schema] : Schema extends WRDSchemaType<infer Definition> ? Definition : never;

/** Select an entity by its numeric wrdId or by an object of field-value pairs matched using equality.
 * Used by APIs such as `update` and `getFields`; the consuming API determines how many matching entities are allowed.
 * @typeParam Schema - A schema name registered in WRDSchemaLike, or a schema object type such as `typeof usermgmtSchema`.
 * @typeParam TypeName - An entity type tag in the selected schema.
 * @example
 * ```typescript
 * const usermgmtSchema = wrd("system:usermgmt");
 * const byTag: WRDEntityMatch<typeof usermgmtSchema, "wrdPerson"> = { wrdTag: "SYSOP" };
 * await usermgmtSchema.getFields("wrdPerson", byTag, ["wrdFirstName", "wrdLastName"]);
 * ```
 */
export type WRDEntityMatch<Schema extends keyof WRDSchemaLike | AnyWRDSchema, TypeName extends keyof EntityMatchSchema<Schema> & string> =
  number | MatchObjectQueryable<EntityMatchSchema<Schema>[TypeName]>;

/** The fields you can supply to `createEntity` (or `insert`) to create an entity of the specified type.
 * @typeParam Schema - A schema name registered in WRDSchemaLike, or a schema object type such as `typeof usermgmtSchema`.
 * @typeParam TypeName - An entity type tag in the selected schema.
 * @example
 * ```typescript
 * const newPerson: WRDInsertType<"system:usermgmt", "wrdPerson"> = { wrdFirstName: "John", wrdLastName: "Doe" };
 * await wrd("system:usermgmt").getType("wrdPerson").createEntity(newPerson);
 * ```
 */
export type WRDInsertType<Schema extends keyof WRDSchemaLike | AnyWRDSchema, TypeName extends keyof EntityMatchSchema<Schema> & string> =
  WRDInsertable<EntityMatchSchema<Schema>[TypeName]>;

/** The fields you can supply to `updateEntity` (or `update`) to update an entity of the specified type.
 * @typeParam Schema - A schema name registered in WRDSchemaLike, or a schema object type such as `typeof usermgmtSchema`.
 * @typeParam TypeName - An entity type tag in the selected schema.
 * @example
 * ```typescript
 * const changes: WRDUpdateType<"system:usermgmt", "wrdPerson"> = { wrdLastName: "Doe" };
 * await wrd("system:usermgmt").getType("wrdPerson").updateEntity(personId, changes);
 * ```
 */
export type WRDUpdateType<Schema extends keyof WRDSchemaLike | AnyWRDSchema, TypeName extends keyof EntityMatchSchema<Schema> & string> =
  WRDUpdatable<EntityMatchSchema<Schema>[TypeName]>;

/** Get a list of WRD schemas
    @returns List of schemas
*/
export async function listSchemas(options?: {
  includeDeleted?: boolean;
  includeInvalidTags?: boolean;
}) {
  //TODO? user parameter to see from their view. but requires JS userrights api
  const dbschemas = await db<PlatformDB>().selectFrom("wrd.schemas").select(["id", "name", "title", "usermgmt"]).execute();
  return dbschemas
    .filter(_ => options?.includeDeleted || !_.name.startsWith("$wrd$deleted"))
    .filter(_ => options?.includeInvalidTags || isValidWRDSchemaTag(_.name))
    .map(_ => ({ id: _.id, tag: _.name, title: _.title, userManagement: _.usermgmt }));
}

/** Open a schema by id
 * @returns WRDSchema object or null if the schema does not exist
 */
export async function openSchemaById<S extends SchemaTypeDefinitionModern = never>(id: [S] extends [never] ? "You must provide a type argument <T> or AnySchemaType" : number): Promise<WRDSchemaType<S> | null>;
export async function openSchemaById<S extends AnySchemaType = never>(id: [S] extends [never] ? "You must provide a type argument <T> or AnySchemaType" : number): Promise<WRDSchemaType<S> | null>;

export async function openSchemaById<S extends SchemaTypeDefinitionModern = never>(id: [S] extends [never] ? "You must provide a type argument <T> or AnySchemaType" : number): Promise<WRDSchemaType<S> | null> {
  const dbschema = await db<PlatformDB>().selectFrom("wrd.schemas").select(["name"]).where("id", "=", id as number).executeTakeFirst();
  if (!dbschema || dbschema.name.startsWith("$wrd$deleted"))
    return null; //because this is a rarely used API we won't bother with throws/allowMissing etc
  return wrd<SchemaTypeDefinitionModern>(dbschema.name) as unknown as WRDSchemaType<S>;
}

export async function deleteSchema(id: number) {
  //NOTE 'pinning' is being deprecated (want to check DTAP stage instead, combined with module ownership, as pinning is often forgotten) so not checking it here
  await db<PlatformDB>().updateTable("wrd.schemas").set("name", "$wrd$deleted$" + id).where("id", "=", id).execute();
  await scheduleTask("wrd:deletetask", { id });
  await scheduleTimedTask("wrd:scanforissues"); //clear out any associated errors

  wrdFinishHandler().schemaNameChanged(id);
}

export interface CreateSchemaOptions {
  /** Title */
  title?: string;
  /** Description */
  description?: string;
  /** Set to false to skip initializing the schema based on moduledefinition */
  initialize?: boolean;

  //TODO schemaDefinition - (abstract) wrd schema to apply

  /** Override the schemaresource to use for initialization */
  schemaDefinitionResource?: string;
  /** Whether this schema is used for user management */
  userManagement?: boolean;
}

function getSchemaConfiguration(tag: string) { //Equivalent of HS GetModuleWRDSchemaDefinition
  return getExtractedConfig("wrdschemas").schemas.find(_ => _.isExactMatch ? _.wrdSchema === tag : tag.match(regExpFromWildcards(_.wrdSchema)));
}

/* Creates a new WRD schema
    @param tag - Tag for the new schema
    @param metadata - Metadata
    @returns The created WRD schema's id */
export async function createSchema(tag: string, options?: CreateSchemaOptions): Promise<number> {
  parseModuleQualifiedName(tag);

  const dbschema = await db<PlatformDB>().selectFrom("wrd.schemas").select(["id"]).where("name", "=", tag).executeTakeFirst();
  if (dbschema)
    throw new Error(`A schema with tag '${tag}' already exists`);

  const schemainfo = getSchemaConfiguration(tag);

  let schemaDefinitionResource = wrd_baseschemaresource;
  if (options?.initialize !== false) {
    if (options?.schemaDefinitionResource)
      schemaDefinitionResource = options.schemaDefinitionResource;
    else {
      if (!schemainfo)
        throw new Error(`No schema definition available for WRD schema '${tag}'`);

      schemaDefinitionResource = schemainfo.schemaDefinitionResource;
    }
  }

  const newschema = await db<PlatformDB>().insertInto("wrd.schemas").values({
    name: tag,
    title: options?.title ?? schemainfo?.title ?? "",
    description: options?.description ?? "",
    creationdate: new Date(),
    protected: false,
    usermgmt: options?.userManagement ?? false,
  }).returning("id").executeTakeFirstOrThrow();
  //wrd(tag) objects will cache this schema's data below. Make sure they don't keep it if this work is rolled back
  invalidateSchemaCachesOnRollback(newschema.id);

  //apply schemadefinition
  const schemadef = await parseSchema(schemaDefinitionResource, true, null);
  const wrdschema = await loadlib("mod::wrd/lib/api.whlib").OpenWRDSchemaById(newschema.id);
  await loadlib("mod::wrd/lib/internal/metadata/updateschema.whlib").UpdateSchema(wrdschema, schemadef, { isPrimarySchema: true, isCreate: true });
  //TODO we need a true 'base' wrd schema type as domainsecret always exists
  await updateSchemaSettings(wrd<WRDSchemaLike["system:usermgmt"]>(tag), { domainSecret: generateRandomId() + generateRandomId() });

  broadcastOnCommit("wrd:schema.list");

  return newschema.id;
}

/** Extend an existing WRD schema */
export async function extendSchema(tag: string, options: { schemaDefinitionXML: string }) {
  //only supporting inline XML schemadefs, switch to inline YML schemadefs soon!
  const schemadef = await parseSchema("mod::wrd/dummy.wrdschema.xml", true, options?.schemaDefinitionXML);
  const wrdschema = await loadlib("mod::wrd/lib/api.whlib").OpenWRDSchema(tag);
  const schemaId = await wrd<AnySchemaType>(tag).getId();
  try {
    await loadlib("mod::wrd/lib/internal/metadata/updateschema.whlib").UpdateSchema(wrdschema, schemadef, { isCreate: false });
  } finally {
    invalidateSchemaCachesAfterMetadataChange(schemaId);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const schemaCache: Map<string, WeakRef<WRDSchemaType<any>>> = new Map();

/** Options for opening a WRD schema */
export interface WRDSchemaOpenOptions {
  /** Open the schema for metadata changes (eg. createType, createAttribute, updateAttribute). The returned schema
   * object is a WRDWritableSchema and is not shared with other callers of wrd() */
  writeMetadata?: boolean;
}

/** Open a WRD schema by tag for metadata changes */
export function wrd<T extends keyof WRDSchemaLike>(tag: T, options: { writeMetadata: true }): WRDWritableSchema<WRDSchemaLike[T]>;

/** Open a WRD schema by tag for metadata changes
 * @typeParam S - Specify the schema structure. Use AnySchemaType to disable type checking
*/
export function wrd<S extends SchemaTypeDefinitionModern = never>(tag: [S] extends [never] ? "You must provide a type argument <T> for custom tags" : string, options: { writeMetadata: true })
  : WRDWritableSchema<S>;

export function wrd<S extends AnySchemaType = never>(tag: [S] extends [never] ? "You must provide a type argument <T> for custom tags" : string, options: { writeMetadata: true })
  : WRDWritableSchema<S>;

export function wrd<S extends keyof WRDSchemaLike = never>(tag: [S] extends [never] ? "You must provide a type argument <T> for custom tags" : string, options: { writeMetadata: true })
  : WRDWritableSchema<WRDSchemaLike[S]>;

/** Open a WRD schema by tag */
export function wrd<T extends keyof WRDSchemaLike>(tag: T, options?: WRDSchemaOpenOptions): WRDSchemaType<WRDSchemaLike[T]>;

/** Open a WRD schema by tag
 * @typeParam S - Specify the schema structure. Use AnySchemaType to disable type checking
*/
export function wrd<S extends SchemaTypeDefinitionModern = never>(tag: [S] extends [never] ? "You must provide a type argument <T> for custom tags" : string, options?: WRDSchemaOpenOptions)
  : WRDSchemaType<S>; //not defaulting to AnySchemaTypeDefinition .. so you need to be explicit about unrecognized schemas

export function wrd<S extends AnySchemaType = never>(tag: [S] extends [never] ? "You must provide a type argument <T> for custom tags" : string, options?: WRDSchemaOpenOptions)
  : WRDSchemaType<S>;

export function wrd<S extends keyof WRDSchemaLike = never>(tag: [S] extends [never] ? "You must provide a type argument <T> for custom tags" : string, options?: WRDSchemaOpenOptions)
  : WRDSchemaType<WRDSchemaLike[S]>;

export function wrd(tag: string, options?: WRDSchemaOpenOptions): WRDSchemaType {
  if (options?.writeMetadata) //metadata writers get their own unshared instance
    return new WRDWritableSchema(tag);

  let schema = schemaCache?.get(tag)?.deref();
  if (!schema)
    schemaCache.set(tag, new WeakRef(schema = new WRDSchemaType(tag)));
  return schema;
}
