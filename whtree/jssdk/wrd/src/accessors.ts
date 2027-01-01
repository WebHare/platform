import { WRDBaseAttributeTypeId, WRDAttributeTypeId, type WRDAttrBase, type WRDGender, type WRDInsertable, type GetResultType, type SimpleWRDAttributeType, getWRDAttributeTypeName } from "./types";
import type { AttrRec, EntityPartialRec, EntitySettingsRec, EntitySettingsWHFSLinkRec, TypeRec } from "./db";
import { getGuidForEntity } from "./db";
import { sql, type SelectQueryBuilder, type ExpressionBuilder, type RawBuilder, type Expression, type SqlBool, type Updateable } from "kysely";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { recordLowerBound, recordUpperBound } from "@webhare/hscompat/src/algorithms";
import { isLike } from "@webhare/hscompat/src/strings";
import type { AddressValue } from "@webhare/address";
import { Money, omit, isValidEmail, toCLocaleUppercase, regExpFromWildcards, stringify, parseTyped, isValidUUID, throwError, isTruthy, stdTypeOf, mapMaybePromise, maybePromiseAll, allSettledOrThrow } from "@webhare/std";
import { addMissingScanData, decodeEmbeddedScanData, decodeScanData, exportIntExtLink, hashStream, importIntExtLink, mapExternalWHFSRef, ResourceDescriptor, unmapExternalWHFSRef, type ExportedResource, type ExportOptions, type ImportOptions } from "@webhare/services/src/descriptor";
import { encodeHSON, decodeHSON } from "@webhare/hscompat";
import type { IPCMarshallableData, IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import { decodeWRDGuid, encodeWRDGuid, isValidWRDTag } from "./wrdsupport";
import { db, uploadBlob } from "@webhare/whdb";
import { WebHareBlob, type RichTextDocument, IntExtLink, type Instance, buildRTD, type ResourceSource, isResourceDescriptor } from "@webhare/services";
import { wrdSettingId } from "@webhare/services/src/symbols";
import { AuthenticationSettings, type ExportedAuthenticationSettings } from "./authsettings";
import type { ValueQueryChecker } from "./checker";
import { getInstanceFromWHFS, getRTDFromWHFS, storeInstanceInWHFS, storeRTDinWHFS } from "./wrd-whfs";
import { isPromise } from "node:util/types";
import type { ExportedInstance, InstanceSource } from "@webhare/whfs/src/contenttypes";
import { buildInstance, isInstance, type RTDExport, type RTDSource } from "@webhare/services/src/richdocument";
import type { AnyWRDType } from "./schema";
import { getPaymentPrivateData, makePaymentProviderValueFromEntitySetting, makePaymentValueFromEntitySetting, type PaymentProviderValue, type PaymentValue } from "./paymentstore";
import { buildRTDFromCompoundDocument, exportRTDAsCompoundDocument } from "@webhare/hscompat/src/richdocument";
import type { ExportedIntExtLink } from "@webhare/services/src/intextlink";
import { CompoundDocument } from "@webhare/services/src/compound-document";
import { cmp, getAttrBaseCells, isSameValue, WRDAttributeValueBase, type AddToQueryResponse } from "./accessors-support";
import { WRDDBBaseCreationLimitDateValue, WRDDBBaseDateValue, WRDDBBaseModificationDateValue, WRDDBDateTimeValue, WRDDBDateValue, WRDDBTimeValue } from "./accessors-datetimes";

/// Returns `null` if Required might be false
export type NullIfNotRequired<Required extends boolean> = false extends Required ? null : never;

/// Returns T or a promise resolving to T
type MaybePromise<T> = Promise<T> | T;

/** Allowed values for wrd.entity_settings_whfslink.linktype */
export const LinkTypes = { RTD: 0, Instance: 1, FSObject: 2 } as const;

/// Single settings record
export type EncodedSetting = Updateable<PlatformDB["wrd.entity_settings"]> & {
  id?: number;
  attribute: number;
  sub?: EncodedSetting[];
  ///If we also need to encode a link in the WHFS/WRD link table
  linktype?: typeof LinkTypes[keyof typeof LinkTypes];
  link?: number;
};

export type AwaitableEncodedSetting = Updateable<PlatformDB["wrd.entity_settings"]> & {
  id?: number;
  attribute: number;
  sub?: Array<AwaitableEncodedSetting | Promise<EncodedSetting[]>>;
  ///If we also need to encode a link in the WHFS/WRD link table
  linktype?: typeof LinkTypes[keyof typeof LinkTypes];
  link?: number;
};
/// All values needed for an field update
export type EncodedValue = {
  entity?: EntityPartialRec;
  settings?: EncodedSetting | EncodedSetting[];
};
export type AwaitableEncodedValue = {
  entity?: EntityPartialRec;
  settings?: AwaitableEncodedSetting | AwaitableEncodedSetting[] | Promise<EncodedSetting[]>;
};

export async function getIdToGuidMap(ids: Array<number | null>): Promise<Map<number | null, string>> {
  return new Map((await db<PlatformDB>()
    .selectFrom("wrd.entities")
    .select(["id", "guid"])
    .where("id", "in", ids.filter(isTruthy))
    .execute()).map(row => [row.id, encodeWRDGuid(row.guid)]));
}

function decodeResourceDescriptor(val: EntitySettingsRec, links: EntitySettingsWHFSLinkRec[], cc: number): ResourceDescriptor {
  return decodeStoredResourceDescriptor(val, links, cc, false).descriptor;
}

/** Decode a resource descriptor
 * @param embedded - The setting is an image embedded in a rich text document, which also has a content id
 * @returns The descriptor, and the content id if this is an embedded image
 */
function decodeStoredResourceDescriptor(val: EntitySettingsRec, links: EntitySettingsWHFSLinkRec[], cc: number, embedded: boolean): { contentId: string | null; descriptor: ResourceDescriptor } {
  const lpos = recordLowerBound(links, val, ["id"]);
  const sourceFile = lpos.found ? links[lpos.position].fsobject : null;
  //See also GetWrappedObjectFromWRDSetting: rawdata is prefixed with WHFS: if we need to pick up a link
  const hasSourceFile = val.rawdata.startsWith("WHFS:");
  const scanData = val.rawdata.substring(hasSourceFile ? 5 : 0);
  const { contentId, metadata } = embedded ? decodeEmbeddedScanData(scanData) : { contentId: null, metadata: decodeScanData(scanData) };
  const meta = {
    ...metadata,
    sourceFile,
    dbLoc: { source: 3, id: val.id, cc }
  };

  const blob = val.blobdata;
  return { contentId, descriptor: new ResourceDescriptor(blob, meta) };
}

async function encodeResourceDescriptor(attribute: number, value: ResourceDescriptor, contentId?: string): Promise<EncodedSetting> {
  const rawdata = (value.sourceFile ? "WHFS:" : "") + await addMissingScanData(value, { contentId });
  if (value.resource.size)
    await uploadBlob(value.resource);

  const setting: EncodedSetting = { rawdata, blobdata: value.resource.size ? value.resource : null, attribute, id: value.dbLoc?.id };
  if (value.sourceFile) {
    setting.linktype = LinkTypes.FSObject;
    setting.link = value.sourceFile;
  }
  return setting;
}

function decodeWHFSLink(val: EntitySettingsRec, links: EntitySettingsWHFSLinkRec[]): number | null {
  if (val.rawdata === "WHFS" || val.rawdata.startsWith("WHFS:")) {
    const lpos = recordLowerBound(links, val, ["id"]);
    const sourceFile = lpos.found ? links[lpos.position].fsobject : null;
    return sourceFile;
  }
  return null;
}

/** Lookup domain values by id, guid or tag
 * @param type - Referring type (not necessarily the one we're searching *in*)
 * @param attr - Attribute to lookup
 */
async function lookupDomainValues(type: AnyWRDType, attr: AttrRec, vals: Array<string | number>): Promise<number[]> {
  //TODO bulk lookups
  //TODO have an import context to cache earlier lookups during the same import session
  const output: number[] = [];

  let targetType: TypeRec | undefined;

  for (const val of vals) {
    if (typeof val === "number") {
      output.push(val);
      continue;
    }

    if (!targetType) {
      const schemadata = await type.schema.__ensureSchemaData();
      targetType = attr.tag === "wrdId" ? schemadata.typeTagMap.get(type.tag) ?? throwError(`Type ${type.tag} not found in schema data`)
        : schemadata.typeIdMap.get(attr.domain!) ?? throwError(`Type #${attr.domain} not found in schema data`);
    }

    const query = db<PlatformDB>().selectFrom("wrd.entities").where("type", "in", targetType.childTypeIds);
    let res;

    if (isValidUUID(val)) {
      const binaryGuid = decodeWRDGuid(val);
      res = await query.where("guid", "=", binaryGuid).select(["id"]).executeTakeFirst();
    } else if (isValidWRDTag(val)) {
      res = await query.where("tag", "=", val).select(["id"]).executeTakeFirst();
    } else {
      throw new Error(`Unrecognized value kind '${val}' for domain ${attr.tag} in type ${type.getFormattedName()}`);
    }

    if (!res) //TODO clearer error using JS metadata/names
      throw new Error(`Unable to locate '${val}' for domain ${attr.tag} in type ${type.getFormattedName()}`);
    output.push(res.id);
    continue;
  }
  return output;
}


// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyWRDAccessor = WRDAttributeValueBase<any, any, any, any, any>;

type SettingsSelectBuilder = SelectQueryBuilder<PlatformDB, "wrd.entities" | "wrd.entity_settings", { id: number }>;
type SettingsExpressionBuilder = ExpressionBuilder<PlatformDB, "wrd.entities" | "wrd.entity_settings">;

/** Returns a subquery over wrd.entity_settings on a wrd.entities where, joined on the entity id
 * @param qb - Query over wrd.entities
 * @returns Subquery over wrd.entity_settings, with the column `id` already selected.
*/
function getSettingsSelect(qb: ExpressionBuilder<PlatformDB, "wrd.entities">, attr: number): SettingsSelectBuilder {
  return qb
    .selectFrom("wrd.entity_settings")
    .select(["wrd.entity_settings.id"])
    .whereRef("wrd.entity_settings.entity", "=", "wrd.entities.id")
    .where("wrd.entity_settings.attribute", "=", attr);
}

/** Adds query filters to a query for simple query matches
 * Given the query
 * ```
 * SELECT ...
 *   FROM wrd.entities
 * ```
 * this function adds the following condition
 *  WHERE (EXISTS (SELECT FROM wrd.entity_settings WHERE entity = entities.id AND (...part added by builder callback))
 *         OR NOT EXISTS (SELECT FROM entity_settings WHERE entity = entities.id) // only if defaultmatches === true
 * @param query - Query to extend
 * @param defaultmatches - If TRUE, entities that have no matching settings records (aka have a default value) should also be returned
 * @param builder - Function that add the relevant conditions on the first subquery to identify matching settings records
 * @returns Updated query
*/
function addQueryFilter2<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, attr: number, defaultmatches: boolean, builder?: (b: SettingsExpressionBuilder) => Expression<SqlBool>): SelectQueryBuilder<PlatformDB, "wrd.entities", O> {
  return query.where((oqb) => {
    let subquery = getSettingsSelect(oqb, attr);
    if (builder)
      subquery = subquery.where(sqb => builder(sqb));

    const valueTest = oqb.exists(subquery);
    if (defaultmatches) {
      return oqb.or([
        valueTest,
        oqb.not(oqb.exists(eqb => getSettingsSelect(eqb, attr)))
      ]);
    }
    return valueTest;
  });
}

function addIndexedSelect(builder: SettingsExpressionBuilder, expr: Expression<SqlBool>, condition: string, value: string | readonly (string | null)[]): Expression<SqlBool> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any --  !Array.isArray doesn't exclude readonly arrays
  if (condition === "=" && !(Array.isArray as (arg: any) => arg is any[] | readonly any[])(value) && value) {
    value = toCLocaleUppercase(value).substring(0, 264);
    return builder.and([
      expr,
      builder(sql`upper(left("rawdata", 264))`, `=`, value)
    ]);
  } else if (condition === "in" && Array.isArray(value)) {
    value = value.map(v => v && toCLocaleUppercase(v).substring(0, 264)).filter(v => v);
    if (!value.length)
      return expr;
    return builder.and([
      expr,
      builder(sql`upper(left("rawdata", 264))`, `in`, value)
    ]);
  }
  return expr;
}


type WRDDBStringConditions = {
  condition: "=" | ">=" | ">" | "!=" | "<" | "<="; value: string; options?: { matchCase?: boolean };
} | {
  condition: "in"; value: readonly string[]; options?: { matchCase?: boolean };
} | {
  condition: "like"; value: string; options?: { matchCase?: boolean };
} | {
  condition: "mentions"; value: string; options?: { matchCase?: boolean };
} | {
  condition: "mentionsany"; value: readonly string[]; options?: { matchCase?: boolean };
};

class WRDDBStringValue extends WRDAttributeValueBase<string, string, string, string, WRDDBStringConditions> {
  getDefaultValue() { return ""; }
  isSet(value: string) { return Boolean(value); }
  checkFilter({ condition, value }: WRDDBStringConditions) {
    if (condition === "mentions" && !value)
      throw new Error(`Value may not be empty for condition type ${JSON.stringify(condition)}`);
  }
  matchesValue(value: string, cv: WRDDBStringConditions): boolean {
    const caseInsensitive = cv.options?.matchCase === false; //matchcase defauls to true
    if (caseInsensitive)
      value = toCLocaleUppercase(value);
    if (cv.condition === "in" || cv.condition === "mentionsany") {
      if (caseInsensitive) {
        return cv.value.some(v => value === toCLocaleUppercase(v));
      } else
        return cv.value.includes(value);
    }
    const cmpvalue = caseInsensitive ? toCLocaleUppercase(cv.value) : cv.value;
    if (cv.condition === "like") {
      return isLike(value, cmpvalue);
    }
    return cmp(value, cv.condition === "mentions" ? "=" : cv.condition, cmpvalue);
  }

  isCaseInsensitve(cv: WRDDBStringConditions) {
    return cv.options?.matchCase === false; //matchcase defaults to true;
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBStringConditions): AddToQueryResponse<O> {
    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);
    const caseInsensitive = this.isCaseInsensitve(cv);

    // Rewrite like query to PostgreSQL LIKE mask format
    let db_cv = { ...cv };
    if (db_cv.condition === "like") {
      db_cv.value = db_cv.value.replaceAll(/[\\%_]/g, "\\$&").replaceAll("*", "%").replaceAll("?", "_");
    }

    // rewrite mentions and mentionsany to supported conditions
    if (db_cv.condition === "mentions")
      db_cv = { ...db_cv, condition: "=" };
    else if (db_cv.condition === "mentionsany")
      db_cv = { ...db_cv, condition: "in" };

    if (caseInsensitive) {
      if (db_cv.condition === "in")
        db_cv.value = db_cv.value.map(v => toCLocaleUppercase(v));
      else
        db_cv.value = toCLocaleUppercase(db_cv.value);
    }

    if (db_cv.condition === "in" && !db_cv.value.length)
      return null; // no results!

    // copy to a new variable to satisfy TypeScript type inference
    const filtered_cv = db_cv;
    query = addQueryFilter2(query, this.attr.id, defaultmatches, b => {
      const mainQuery = caseInsensitive ?
        b(sql`upper("rawdata")`, filtered_cv.condition, filtered_cv.value) :
        b(`rawdata`, filtered_cv.condition, filtered_cv.value);
      return addIndexedSelect(b, mainQuery, filtered_cv.condition, filtered_cv.value);
    });

    return {
      needaftercheck: false,
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): string {
    return entity_settings[settings_start].rawdata;
  }

  validateInput(value: string, checker: ValueQueryChecker, attrPath: string): string {
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (typeof value !== "string")
      throw new Error(`Expected string for attribute ${checker.typeTag}.${attrPath}${this.attr.tag} but got ${stdTypeOf(value)}`);
    if (value && this.attr.isunique)
      checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);
    if (Buffer.byteLength(value) > 4096)
      throw new Error(`Provided too large value (${Buffer.byteLength(value)} bytes) for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: string): EncodedValue {
    return value ? { settings: { rawdata: value, attribute: this.attr.id } } : {};
  }
}

class WRDDBEmailValue extends WRDDBStringValue {
  validateInput(value: string, checker: ValueQueryChecker, attrPath: string): string {
    super.validateInput(value, checker, attrPath);
    if (value && !isValidEmail(value) && !checker.importMode)
      throw new Error(`Invalid email address ${JSON.stringify(value)} for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }
  isCaseInsensitve(cv: WRDDBStringConditions) {
    return true;
  }
}

class WRDDBUrlValue extends WRDDBStringValue {
  validateInput(value: string, checker: ValueQueryChecker, attrPath: string): string {
    super.validateInput(value, checker, attrPath);
    if (value) {
      const fixedValue = URL.parse(value);
      if (!fixedValue && !checker.importMode)
        throw new Error(`Invalid URL ${JSON.stringify(value)} for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      else if (fixedValue)
        value = fixedValue.toString();
    }
    return value;
  }
}

class WRDDBBaseStringValue extends WRDAttributeValueBase<string, string, string, string, WRDDBStringConditions> {
  getDefaultValue() { return ""; }
  isSet(value: string) { return Boolean(value); }
  checkFilter({ condition, value }: WRDDBStringConditions) {
    if (condition === "mentions" && !value)
      throw new Error(`Value may not be empty for condition type ${JSON.stringify(condition)}`);
  }
  matchesValue(value: string, cv: WRDDBStringConditions): boolean {
    const caseInsensitive = cv.options?.matchCase === false; //matchcase defauls to true
    if (caseInsensitive)
      value = toCLocaleUppercase(value);
    if (cv.condition === "in" || cv.condition === "mentionsany") {
      if (caseInsensitive) {
        return cv.value.some(v => value === toCLocaleUppercase(v));
      } else
        return cv.value.includes(value);
    }
    const cmpvalue = caseInsensitive ? toCLocaleUppercase(cv.value) : cv.value;
    if (cv.condition === "like") {
      return isLike(value, cmpvalue);
    }
    return cmp(value, cv.condition === "mentions" ? "=" : cv.condition, cmpvalue);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBStringConditions): AddToQueryResponse<O> {
    const caseInsensitive = cv.options?.matchCase === false; //matchcase defauls to true
    // Rewrite like query to PostgreSQL LIKE mask format
    let db_cv = { ...cv };
    if (db_cv.condition === "like") {
      db_cv.value = db_cv.value.replaceAll(/[\\%_]/g, "\\$&").replaceAll("*", "%").replaceAll(".", "_");
    }

    // rewrite mentions and mentionsany to supported conditions
    if (db_cv.condition === "mentions")
      db_cv = { ...db_cv, condition: "=" };
    else if (db_cv.condition === "mentionsany")
      db_cv = { ...db_cv, condition: "in" };

    if (caseInsensitive) {
      if (db_cv.condition === "in")
        db_cv.value = db_cv.value.map(v => toCLocaleUppercase(v));
      else
        db_cv.value = toCLocaleUppercase(db_cv.value);
    }

    if (db_cv.condition === "in" && !db_cv.value.length)
      return null;

    // copy to a new variable to satisfy TypeScript type inference
    const filtered_cv = db_cv;

    let baseAttr: RawBuilder<unknown>;
    switch (this.attr.tag) {
      case "wrdTag": baseAttr = !caseInsensitive ? sql`tag` : sql`upper("tag")`; break;
      case "wrdInitials": baseAttr = !caseInsensitive ? sql`initials` : sql`upper("initials")`; break;
      case "wrdFirstName": baseAttr = !caseInsensitive ? sql`firstname` : sql`upper("firstname")`; break;
      case "wrdFirstNames": baseAttr = !caseInsensitive ? sql`firstnames` : sql`upper("firstnames")`; break;
      case "wrdInfix":
      case "wrdLastNamePrefix": baseAttr = !caseInsensitive ? sql`infix` : sql`upper("infix")`; break;
      case "wrdLastName": baseAttr = !caseInsensitive ? sql`lastname` : sql`upper("lastname")`; break;
      case "wrdTitles": baseAttr = !caseInsensitive ? sql`titles` : sql`upper("titles")`; break;
      case "wrdTitlesSuffix": baseAttr = !caseInsensitive ? sql`titles_suffix` : sql`upper("titles_suffix")`; break;
      default: throw new Error(`Unhandled base string attribute ${JSON.stringify(this.attr.tag)}`);
    }
    return {
      needaftercheck: false,
      query: query.where(baseAttr, filtered_cv.condition, filtered_cv.value)
    };
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityRecord: EntityPartialRec): string {
    switch (this.attr.tag) {
      case "wrdTag": return entityRecord.tag || "";
      case "wrdInitials": return entityRecord.initials || "";
      case "wrdFirstName": return entityRecord.firstname || "";
      case "wrdFirstNames": return entityRecord.firstnames || "";
      case "wrdInfix":
      case "wrdLastNamePrefix": return entityRecord.infix || "";
      case "wrdLastName": return entityRecord.lastname || "";
      case "wrdTitles": return entityRecord.titles || "";
      case "wrdTitlesSuffix": return entityRecord.titles_suffix || "";
      default: throw new Error(`Unhandled base string attribute ${JSON.stringify(this.attr.tag)}`);
    }
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): string {
    throw new Error("Not implemented for base fields");
  }

  validateInput(value: string, checker: ValueQueryChecker, attrPath: string): string {
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value.length > 256)
      throw new Error(`Value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag} is too long (${value.length} characters, maximum is 256)`);
    if (value && this.attr.isunique)
      checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);
    if (this.attr.tag === "wrdTag" && value && !isValidWRDTag(value))
      throw new Error(`Invalid wrdTag '${value}' - must start with A-Z, may only contain A-Z, 0-9 and _, but must not end with a _. Maximum length is 64 characters`);
    return value;
  }

  getAttrBaseCells(): keyof EntityPartialRec {
    return getAttrBaseCells(this.attr.tag, [
      "wrdTag",
      "wrdInitials",
      "wrdFirstName",
      "wrdFirstNames",
      "wrdInfix",
      "wrdLastNamePrefix",
      "wrdLastName",
      "wrdTitles",
      "wrdTitlesSuffix"
    ]);
  }

  encodeValue(value: string): EncodedValue {
    const key = this.getAttrBaseCells();
    return { entity: { [key]: value } };
  }
}

type WRDDBGuidConditions = {
  condition: "=" | "!="; value: string;
} | {
  condition: "in"; value: readonly string[]; options?: { matchcase?: boolean };
};

class WRDDBBaseGuidValue extends WRDAttributeValueBase<string, string, string, string, WRDDBGuidConditions> {
  checkGuid(guid: string) {
    decodeWRDGuid(guid);
  }
  getDefaultValue() { return ""; }
  isSet(value: string) { return Boolean(value); }
  checkFilter(cv: WRDDBGuidConditions) {
    if (cv.condition === "in")
      cv.value.forEach(v => this.checkGuid(v));
    else if (cv.condition === "=" || cv.condition === "!=")
      this.checkGuid(cv.value);
    else
      throw new Error(`Unsupported condition ${JSON.stringify(cv.condition)} for WRDDBGuidConditions`);
  }
  matchesValue(value: string, cv: WRDDBGuidConditions): boolean {
    if (cv.condition === "in")
      return cv.value.includes(value);
    return cmp(value, cv.condition, cv.value);
  }
  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBGuidConditions): AddToQueryResponse<O> {
    // Rewrite like query to PostgreSQL LIKE mask format
    const db_cv = cv.condition === "in" ?
      { ...cv, value: cv.value.map(decodeWRDGuid) } :
      { ...cv, value: decodeWRDGuid(cv.value) };

    if (db_cv.condition === "in" && !db_cv.value.length)
      return null;

    return {
      needaftercheck: false,
      query: query.where("guid", db_cv.condition, db_cv.value)
    };
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityRecord: EntityPartialRec): string {
    return encodeWRDGuid(entityRecord.guid!);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): string {
    throw new Error("Not implemented for base fields");
  }

  validateInput(value: string, checker: ValueQueryChecker): string {
    this.checkGuid(value);
    checker.addUniqueCheck(this.attr.fullTag, value, this.attr.tag);
    return value;
  }

  getAttrBaseCells(): null | keyof EntityPartialRec | Array<keyof EntityPartialRec> {
    return getAttrBaseCells(this.attr.tag, ["wrdGuid"]);
  }

  encodeValue(value: string): EncodedValue {
    return { entity: { guid: decodeWRDGuid(value) } };
  }
}

type WRDDBaseGeneratedStringConditions = {
  condition: "=" | ">=" | ">" | "!=" | "<" | "<="; value: string;
} | {
  condition: "in"; value: readonly string[]; options?: { matchcase?: boolean };
};

class WRDDBBaseGeneratedStringValue extends WRDAttributeValueBase<never, string, string, string, WRDDBaseGeneratedStringConditions> {
  getDefaultValue() { return ""; }

  isSet(value: string) { return Boolean(value); }

  checkFilter({ condition, value }: WRDDBaseGeneratedStringConditions) {
    // type-check is enough (for now)
  }

  matchesValue(value: string, cv: WRDDBaseGeneratedStringConditions): boolean {
    if (cv.condition === "in")
      return cv.value.includes(value);
    return cmp(value, cv.condition, cv.value);
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityRecord: EntityPartialRec): string {
    switch (this.attr.tag) {
      case "wrdFullName":
      case "wrdTitle": {
        if (!entityRecord.firstname && !entityRecord.firstnames && !entityRecord.lastname)
          return ""; //Not enough information to create a 'full name'

        let fullname = "";
        if (entityRecord.firstname !== "")
          fullname += entityRecord.firstname;
        else if (entityRecord.firstnames !== "")
          fullname += entityRecord.firstnames;
        else if (entityRecord.initials)
          fullname += entityRecord.initials;
        if (entityRecord.lastname)
          fullname += ` ${entityRecord.infix ? entityRecord.infix + " " : ""}${entityRecord.lastname}`;
        return fullname.trim();
      }
      default: throw new Error(`Unhandled base generated string attribute ${JSON.stringify(this.attr.tag)}`);
    }
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): string {
    throw new Error("Not implemented for base fields");
  }

  getAttrBaseCells(): null | keyof EntityPartialRec | ReadonlyArray<keyof EntityPartialRec> {
    return getAttrBaseCells(this.attr.tag, ["wrdFullName", "wrdTitle"]);
  }

  validateInput(value: never, checker: ValueQueryChecker, attrPath: string): never {
    throw new Error(`Unable to update generated field ${checker.typeTag}.${attrPath}${this.attr.tag}`);
  }

  encodeValue(value: string | null): EncodedValue {
    throw new Error(`Unable to updated generated field ${JSON.stringify(this.attr.tag)}`);
  }
}

type WRDDBBooleanConditions = {
  condition: "<" | "<=" | "=" | "!=" | ">=" | ">"; value: boolean;
};

class WRDDBBooleanValue extends WRDAttributeValueBase<boolean, boolean, boolean, boolean, WRDDBBooleanConditions> {
  getDefaultValue() { return false; }
  isSet(value: boolean) { return value; }
  checkFilter({ condition, value }: WRDDBBooleanConditions) {
    // type-check is enough (for now)
  }
  matchesValue(value: boolean, cv: WRDDBBooleanConditions): boolean {
    return cmp(value, cv.condition, cv.value);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBBooleanConditions): AddToQueryResponse<O> {
    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);

    query = addQueryFilter2(query, this.attr.id, defaultmatches, b => {
      const mainQuery = b(`rawdata`, cv.condition, cv.value ? "1" : "");
      return addIndexedSelect(b, mainQuery, cv.condition, cv.value ? "1" : "");
    });

    return {
      needaftercheck: false,
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): boolean {
    return entity_settings[settings_start].rawdata === "1";
  }

  validateInput(value: boolean, checker: ValueQueryChecker, attrPath: string): boolean {
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: boolean): EncodedValue {
    return value ? { settings: { rawdata: "1", attribute: this.attr.id } } : {};
  }
}

type WRDDBIntegerConditions<Required extends boolean> = {
  condition: "<" | "<=" | "=" | "!=" | ">=" | ">";
  value: number | NullIfNotRequired<Required>;
} | {
  condition: "in"; value: true extends Required ? readonly number[] : ReadonlyArray<number | null>;
} | {
  condition: "mentions"; value: number;
} | {
  condition: "mentionsany"; value: readonly number[];
};

// Required flags whether or not |null is denied. Real integers don't use null, wrdId supports null in some query scenarios
class WRDDBIntegerValue<Required extends boolean = true> extends WRDAttributeValueBase<
  number,
  number,
  number,
  number,
  WRDDBIntegerConditions<Required>> {
  getDefaultValue() { return 0; }
  isSet(value: number) { return Boolean(value); }
  checkFilter({ condition, value }: WRDDBIntegerConditions<Required>) {
    // type-check is enough (for now)
  }
  matchesValue(value: number, cv: WRDDBIntegerConditions<Required>): boolean {
    if (cv.condition === "in" || cv.condition === "mentionsany")
      return cv.value.includes(value);
    if (cv.condition === "mentions")
      cv = { condition: "=", value: cv.value };
    return cmp(value, cv.condition, cv.value);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBIntegerConditions<Required>): AddToQueryResponse<O> {
    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);

    if (cv.condition === "mentions")
      cv = { condition: "=", value: cv.value };
    else if (cv.condition === "mentionsany")
      cv = { condition: "in", value: cv.value };
    if (cv.condition === "in" && !cv.value.length)
      return null;

    query = addQueryFilter2(query, this.attr.id, defaultmatches, b => {
      const mainQuery = b(sql<number>`rawdata::integer`, cv.condition, cv.value);
      return addIndexedSelect(b, mainQuery, cv.condition, cv.value?.toString() ?? "");
    });

    return {
      needaftercheck: false,
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): number {
    return Number(entity_settings[settings_start].rawdata);
  }

  validateInput(value: number, checker: ValueQueryChecker, attrPath: string): number {
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value && this.attr.isunique)
      checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);
    return value;
  }

  encodeValue(value: number): EncodedValue {
    return value ? { settings: { rawdata: String(value), attribute: this.attr.id } } : {};
  }
}


class WRDDBBaseIntegerValue extends WRDAttributeValueBase<number, number, number, number, WRDDBIntegerConditions<true>> {
  getDefaultValue() { return 0; }
  isSet(value: number) { return Boolean(value); }
  checkFilter({ condition, value }: WRDDBIntegerConditions<true>) {
    // type-check is enough (for now)
  }
  matchesValue(value: number, cv: WRDDBIntegerConditions<true>): boolean {
    if (cv.condition === "in" || cv.condition === "mentionsany")
      return cv.value.includes(value);
    if (cv.condition === "mentions")
      cv = { condition: "=", value: cv.value };
    return cmp(value, cv.condition, cv.value);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBIntegerConditions<true>): AddToQueryResponse<O> {
    if (cv.condition === "mentions")
      cv = { condition: "=", value: cv.value };
    else if (cv.condition === "mentionsany")
      cv = { condition: "in", value: cv.value };

    if (cv.condition === "in" && !cv.value.length)
      return null;

    switch (this.attr.tag) {
      case "wrdOrdering":
      case "wrdOrder":
        query = query.where("ordering", cv.condition, cv.value);
        break;
      default:
        throw new Error(`Unhandled base integer attribute ${JSON.stringify(this.attr.tag)}`);
    }

    return {
      needaftercheck: false,
      query
    };
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityrec: EntityPartialRec): number {
    switch (this.attr.tag) {
      case "wrdId": return entityrec["id"] || 0;
      case "wrdType": return entityrec["type"] || 0;
      case "wrdOrdering":
      case "wrdOrder": return entityrec["ordering"] || 0;
      default: throw new Error(`Unhandled base integer attribute ${JSON.stringify(this.attr.tag)}`);
    }
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): number {
    throw new Error(`Should not be called for base attributes`);
  }

  validateInput(value: number, checker: ValueQueryChecker, attrPath: string): number {
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value && this.attr.isunique)
      checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);
    return value;
  }

  getAttrBaseCells(): keyof EntityPartialRec {
    return getAttrBaseCells(this.attr.tag, ["wrdId", "wrdType", "wrdOrder", "wrdOrdering"]);
  }

  encodeValue(value: number): EncodedValue {
    return { entity: { [this.getAttrBaseCells()]: value } };
  }
}

type WRDDBDomainConditions = {
  condition: "=" | "!="; value: number | null;
} | {
  condition: "in"; value: ReadonlyArray<number | null>;
} | {
  condition: "mentions"; value: number;
} | {
  condition: "mentionsany"; value: readonly number[];
};

type WRDDBDomainConditionsPlusImport = {
  condition: "=" | "!="; value: number | string | null;
} | {
  condition: "in"; value: ReadonlyArray<string | number | null>;
} | {
  condition: "mentions"; value: string | number;
} | {
  condition: "mentionsany"; value: ReadonlyArray<string | number | null>;
};

class WRDDBDomainValue<Required extends boolean> extends WRDAttributeValueBase<
  (number | NullIfNotRequired<Required>),
  (number | null),
  number | NullIfNotRequired<Required>,
  (true extends Required ? string : string | null),
  WRDDBDomainConditions
> {
  getDefaultValue(): number | null { return null; }
  isSet(value: number | null) { return Boolean(value); }
  checkFilter(cv: WRDDBDomainConditionsPlusImport) {
    if (cv.condition === "mentionsany") {
      if (cv.value.some(v => !v))
        throw new Error(`Not allowed to use 'null' or 0 for matchtype ${JSON.stringify(cv.condition)}`);
    } else if (cv.condition === "in") {
      if (cv.value.some(v => v === 0))
        throw new Error(`Not allowed to use 0 for matchtype ${JSON.stringify(cv.condition)}`);
    } else if (cv.condition === "mentions" && !cv.value)
      throw new Error(`Not allowed to use 'null' or 0 for matchtype ${JSON.stringify(cv.condition)}`);
    if (cv.value === 0)
      throw new Error(`Not allowed to use 0 for domain types`);
  }
  matchesValue(value: number | null, cv: WRDDBDomainConditions): boolean {
    switch (cv.condition) {
      case "=":
      case "mentions": {
        return value === (cv.value || null);
      }
      case "!=": {
        return value !== (cv.value || null);
      }
      case "in": {
        return Boolean(cv.value.includes(value));
      }
      case "mentionsany": {
        return Boolean(value && cv.value.includes(value));
      }
    }
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDomainConditions): AddToQueryResponse<O> {
    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);

    // rewrite mentions and mentionsany to supported conditions
    let db_cv = { ...cv };
    if (db_cv.condition === "mentions")
      db_cv = { ...db_cv, condition: "=" };
    else if (db_cv.condition === "mentionsany")
      db_cv = { ...db_cv, condition: "in" };

    if (db_cv.condition === "in" && !db_cv.value.length)
      return null;

    // copy to a new variable to satisfy TypeScript type inference
    const fixed_db_cv = db_cv;
    query = db_cv.value === null && db_cv.condition === '!='
      ? addQueryFilter2(query, this.attr.id, defaultmatches)
      : addQueryFilter2(query, this.attr.id, defaultmatches, b => b(`setting`, fixed_db_cv.condition, fixed_db_cv.value));
    return {
      needaftercheck: false,
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): number | NullIfNotRequired<Required> {
    return entity_settings[settings_start].setting as number; // for domains, always filled with valid reference
  }

  validateInput(value: number | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string): number | NullIfNotRequired<Required> {
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value && this.attr.domain) {
      checker.addRefCheck(this.attr.domain, value, attrPath + this.attr.tag);
      if (this.attr.isunique)
        checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);
    }
    if (value === 0)
      throw new Error(`Value may not be the number 0 for attribute ${checker.typeTag}.${attrPath}${this.attr.tag} - use \`null\` to encode an empty domain value`);
    return value;
  }

  encodeValue(value: number): EncodedValue {
    if (value === null)
      return {};

    return { settings: { setting: value, attribute: this.attr.id } };
  }

  importValue(value: string | number | NullIfNotRequired<Required>): MaybePromise<number | NullIfNotRequired<Required>> {
    if (typeof value === "string")
      return lookupDomainValues(this.type, this.attr, [value]).then(val => val[0]);

    return value;
  }

  async exportValue(value: number | NullIfNotRequired<Required>): Promise<true extends Required ? string : string | null> {
    if (value === null)
      return null as unknown as string; //pretend it's all right, we shouldn't receive a null anyway if Required was set

    return await getGuidForEntity(value) ?? throwError(`Domain value ${value} for attribute ${this.attr.tag} not found in database`);
  }
}

class WRDDBBaseDomainValue<Required extends boolean, ExportOut extends string | number> extends WRDAttributeValueBase<
  number | NullIfNotRequired<Required>,
  number | null,
  number | NullIfNotRequired<Required>,
  ExportOut | NullIfNotRequired<Required>,
  WRDDBDomainConditions
> {
  exportString: boolean;

  constructor(type: AnyWRDType, attr: AttrRec, exportString: boolean) {
    super(type, attr);
    this.exportString = exportString;
  }
  getDefaultValue(): number | null { return null; }
  isSet(value: number | null) { return Boolean(value); }
  checkFilter(cv: WRDDBDomainConditionsPlusImport) {
    if (cv.condition === "mentionsany") {
      if (cv.value.some(v => !v))
        throw new Error(`The value 'null' (or 0) is not allowed for matchtype ${JSON.stringify(cv.condition)}`);
    } else if (cv.condition === "mentions" && !cv.value)
      throw new Error(`The value 'null' (or 0) is not allowed for matchtype ${JSON.stringify(cv.condition)}`);
  }
  matchesValue(value: number | null, cv: WRDDBDomainConditions): boolean {
    switch (cv.condition) {
      case "=":
      case "mentions": {
        return value === (cv.value || null);
      }
      case "!=": {
        return value !== (cv.value || null);
      }
      case "in":
      case "mentionsany": {
        return Boolean(value && cv.value.includes(value));
      }
    }
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDomainConditions): AddToQueryResponse<O> {
    // rewrite mentions and mentionsany to supported conditions
    let db_cv = { ...cv };
    if (db_cv.condition === "mentions")
      db_cv = { ...db_cv, condition: "=" };
    else if (db_cv.condition === "mentionsany")
      db_cv = { ...db_cv, condition: "in" };

    if (db_cv.condition === "in" && !db_cv.value.length)
      return null; // no results!

    // copy to a new variable to satisfy TypeScript type inference
    const fixed_db_cv = db_cv;
    const fieldname = this.getAttrBaseCells();
    if (fixed_db_cv.condition === "=" && !fixed_db_cv.value)
      query = query.where(fieldname, "is", null);
    else if (fixed_db_cv.condition === "!=" && !fixed_db_cv.value)
      query = query.where(fieldname, "is not", null);
    else if (fixed_db_cv.condition === "in" && fixed_db_cv.value.some(v => !v)) {
      // convert `field in [ null, ...x ]` to `(field is null or field in [ ...x ])`
      const nonnull = fixed_db_cv.value.filter(v => v);
      if (nonnull.length)
        query = query.where(qb => qb.or([qb(fieldname, "in", nonnull), qb(fieldname, "is", null)]));
      else
        query = query.where(fieldname, "is", null);
    } else
      query = query.where(fieldname, fixed_db_cv.condition, fixed_db_cv.value);

    return {
      needaftercheck: false,
      query
    };
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityrec: EntityPartialRec): number | NullIfNotRequired<Required> {
    const retval = entityrec[this.getAttrBaseCells()] || null;
    return retval as number | NullIfNotRequired<Required>;
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): number | NullIfNotRequired<Required> {
    throw new Error(`Should not be called for base attributes`);
  }

  validateInput(value: number | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string): number | NullIfNotRequired<Required> {
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);

    if (value && this.attr.domain && (this.attr.tag === "wrdLeftEntity" || this.attr.tag === "wrdRightEntity")) {
      if (value === checker.entityId)
        throw new Error(`Entity ${checker.entityId} may not reference itself in attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      checker.addRefCheck(this.attr.domain, value, attrPath + this.attr.tag);
      if (value && this.attr.isunique)
        checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);
    }
    return value;
  }

  getAttrBaseCells(): keyof EntityPartialRec {
    return getAttrBaseCells(this.attr.tag, ["wrdId", "wrdLeftEntity", "wrdRightEntity"]);
  }

  encodeValue(value: number): EncodedValue {
    return { entity: { [this.getAttrBaseCells()]: value } };
  }

  importValue(value: ExportOut | number | NullIfNotRequired<Required>): MaybePromise<number | NullIfNotRequired<Required>> {
    if (typeof value === "string")
      return lookupDomainValues(this.type, this.attr, [value]).then(val => val[0]);

    return value as number | NullIfNotRequired<Required>;
  }

  async exportValue(value: number | NullIfNotRequired<Required>): Promise<ExportOut | NullIfNotRequired<Required>> {
    if (value === null || !this.exportString) //wrdId is not converted
      return value as unknown as ExportOut; //pretend it's all right, we shouldn't receive a null anyway if Required was set

    return await getGuidForEntity(value) as ExportOut ?? throwError(`Domain value ${value} for attribute ${this.attr.tag} not found in database`);
  }
}

/** Filter conditions for wrdType. A tag is converted to its type id by importValue, a type id is used as-is */
type WRDDBBaseTypeConditions = {
  condition: "=" | "!="; value: string | number;
} | {
  condition: "in"; value: ReadonlyArray<string | number>;
};

/** Implements wrdType (WRD_TYPE) - an integer containing the wrd.type, but exported as a tag. It is generated, so it can't be
    updated, and it can only be filtered with =, != and in */
class WRDDBBaseTypeValue extends WRDAttributeValueBase<number, number, number, string, WRDDBBaseTypeConditions> {
  getDefaultValue(): number { return 0; }
  isSet(value: number): boolean { return Boolean(value); }

  checkFilter(cv: WRDDBBaseTypeConditions) {
    if (cv.condition === "in") {
      // importValue has converted tags to type ids. 0 and null are not valid type ids
      if (!Array.isArray(cv.value) || cv.value.some(v => !v))
        throw new Error(`Invalid values ${JSON.stringify(cv.value)} for filtering on wrdType`);
      return;
    }
    if (cv.condition !== "=" && cv.condition !== "!=")
      throw new Error(`Condition ${JSON.stringify(cv.condition)} is not allowed for wrdType`);
    // importValue has converted tags to type ids, so only ids should be left. 0 and null are not valid type ids
    if (!cv.value)
      throw new Error(`Invalid value ${JSON.stringify(cv.value)} for filtering on wrdType`);
  }

  matchesValue(value: number, cv: WRDDBBaseTypeConditions): boolean {
    if (cv.condition === "in")
      return cv.value.includes(value);
    return cv.condition === "=" ? value === cv.value : value !== cv.value;
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBBaseTypeConditions): AddToQueryResponse<O> {
    if (cv.condition === "in") {
      const ids = cv.value.map(v => typeof v === "number" ? v : throwError(`The wrdType filter values must be imported before they are added to the query`));
      if (!ids.length)
        return null; // no results!
      return { needaftercheck: false, query: query.where("type", "in", ids) };
    }
    if (typeof cv.value !== "number")
      throw new Error(`The wrdType filter value must be imported before it is added to the query`);
    return {
      needaftercheck: false,
      query: query.where("type", cv.condition, cv.value)
    };
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityrec: EntityPartialRec): number {
    return entityrec["type"] || 0;
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): number {
    throw new Error(`Should not be called for base attributes`);
  }

  /** Maps an exported type tag back to the type id. The exported form "#id" of an unknown type is accepted as-is. Other values are passed through for checkFilter to validate */
  async importValue(value: string | number): Promise<number> {
    if (typeof value !== "string")
      return value;
    if (/^#\d+$/.test(value))
      return parseInt(value.substring(1));
    return await this.type.schema.__toWRDTypeId(value);
  }

  async exportValue(value: number): Promise<string> {
    return await this.type.schema.__getTypeTag(value) ?? "#" + value;
  }

  validateInput(value: number, checker: ValueQueryChecker, attrPath: string): never {
    throw new Error(`Unable to update generated field ${checker.typeTag}.${attrPath}${this.attr.tag}`);
  }

  encodeValue(value: number | null): EncodedValue {
    throw new Error(`Unable to update generated field ${JSON.stringify(this.attr.tag)}`);
  }
}

type WRDDBDomainArrayConditions = {
  condition: "mentions" | "contains"; value: number;
} | {
  condition: "mentionsany" | "intersects"; value: readonly number[];
} | {
  condition: "=" | "!="; value: readonly number[];
};

class WRDDBDomainArrayValue extends WRDAttributeValueBase<number[], number[], number[], string[], WRDDBDomainArrayConditions> {
  getDefaultValue(): number[] { return []; }
  isSet(value: number[]) { return Boolean(value?.length); }
  checkFilter({ condition, value }: WRDDBDomainArrayConditions) {
    if (Array.isArray(value)) {
      if (value.some(v => !v))
        throw new Error(`The value 'null' (or 0) is not allowed for matchtype ${JSON.stringify(condition)}`);
    } else if (!value)
      throw new Error(`The value 'null' (or 0) is not allowed for matchtype ${JSON.stringify(condition)}`);
  }
  matchesValue(value: number[], cv: WRDDBDomainArrayConditions): boolean {
    switch (cv.condition) {
      case "mentions":
      case "contains": {
        return value.includes(cv.value);
      }
      case "mentionsany":
      case "intersects": {
        for (const v of value)
          if (cv.value.includes(v))
            return true;
        return false;
      }
      case "=":
      case "!=": {
        for (const v of value)
          if (!cv.value.includes(v))
            return cv.condition === "!=";
        for (const v of cv.value)
          if (!value.includes(v))
            return cv.condition === "!=";
        return cv.condition !== "!=";
      }
    }
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDomainArrayConditions): AddToQueryResponse<O> {
    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);

    type Conditions = {
      condition: "=" | "!="; value: number;
    } | {
      condition: "in" | "not in"; value: readonly number[];
    } | undefined;

    // For '=' and '!=',
    let db_cv: Conditions;
    switch (cv.condition) {
      case "mentions":
      case "contains": db_cv = { condition: "=", value: cv.value }; break;
      case "mentionsany":
      case "intersects": db_cv = { condition: "in", value: cv.value }; break;
      case "=": if (cv.value.length) db_cv = { condition: "in", value: cv.value }; break;
    }

    if (db_cv) {
      if (db_cv.condition === "in" && !db_cv.value.length)
        return null; // no results!

      // copy to a new variable to satisfy TypeScript type inference
      const fixed_db_cv = db_cv;

      query = addQueryFilter2(query, this.attr.id, defaultmatches, b => b(`setting`, fixed_db_cv.condition, fixed_db_cv.value));
    }

    return {
      needaftercheck: cv.condition === "=" || cv.condition === "!=",
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): number[] {
    const retval: number[] = [];
    for (let idx = settings_start; idx < settings_limit; ++idx) {
      const link = entity_settings[idx].setting;
      if (link)
        retval.push(link);
    }
    return retval;
  }

  validateInput(value: number[], checker: ValueQueryChecker, attrPath: string): number[] {
    if (this.attr.required && !value.length && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value.includes(0))
      throw new Error(`Value may not include the number 0 for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);

    if (value && this.attr.domain) {
      checker.addRefCheck(this.attr.domain, value, attrPath + this.attr.tag);
    }
    return value;
  }

  encodeValue(value: number[]): EncodedValue {
    return {
      settings: [...new Set(value)].toSorted((a, b) => a - b).map((setting, idx) => ({ setting, attribute: this.attr.id, ordering: idx + 1 }))
    };
  }

  importValue(value: Array<number | string>): Promise<number[]> | number[] {
    if (value.some(_ => typeof _ !== "number"))
      return lookupDomainValues(this.type, this.attr, value);

    return value as number[];
  }

  /** The values are stored sorted and without duplicates, so their order and duplicates don't matter */
  isEqualValue(lhs: number[], rhs: number[]): boolean {
    const [sortedLhs, sortedRhs] = [lhs, rhs].map(value => [...new Set(value)].toSorted((a, b) => a - b));
    return sortedLhs.length === sortedRhs.length && sortedLhs.every((value, idx) => value === sortedRhs[idx]);
  }

  async exportValue(value: number[]): Promise<string[]> {
    if (!value.length)
      return [];

    // we're *almost* getIdToGuidMap but not quite yet...
    const lookupres = await db<PlatformDB>().selectFrom("wrd.entities").select(["guid"]).where("id", "in", value).execute();
    return lookupres.map(_ => encodeWRDGuid(_.guid)).toSorted();
  }
}

type WRDDBEnumConditions<Options extends { allowedValues: string }, Required extends boolean> = {
  condition: "=" | "!="; value: GetEnumAllowedValues<Options, Required> | null; options: { ignoreAllowedValues?: boolean };
} | {
  condition: "in"; value: ReadonlyArray<GetEnumAllowedValues<Options, Required> | null>; options: { ignoreAllowedValues?: boolean };
} | {
  condition: "like"; value: string;
} | {
  condition: "mentions"; value: GetEnumAllowedValues<Options, Required>; options: { ignoreAllowedValues?: boolean };
} | {
  condition: "mentionsany"; value: ReadonlyArray<GetEnumAllowedValues<Options, Required>>; options: { ignoreAllowedValues?: boolean };
};

// FIXME: add wildcard support
type GetEnumAllowedValues<Options extends { allowedValues: string }, Required extends boolean> = (Options extends { allowedValues: infer V } ? V : never) | (Required extends true ? never : null);

type AllowedValues = Array<string | RegExp>;

function prepAllowedValues(allowedValues: string): AllowedValues {
  return allowedValues?.split("\t").map(_ => _.includes("*") || _.includes('?') ? regExpFromWildcards(_) : _);
}

function isAllowed(allowed: AllowedValues, value: string) {
  return value.match(/^[-a-zA-Z0-9_:.]+$/) && allowed.some(_ => _ === value || (_ instanceof RegExp && _.test(value)));
}


abstract class WRDDBEnumValueBase<
  Options extends { allowedValues: string },
  Required extends boolean> extends WRDAttributeValueBase<
    GetEnumAllowedValues<Options, Required>,
    GetEnumAllowedValues<Options, Required> | null,
    GetEnumAllowedValues<Options, Required>,
    GetEnumAllowedValues<Options, Required>,
    WRDDBEnumConditions<Options, Required>
  > {
  getDefaultValue(): GetEnumAllowedValues<Options, Required> | null { return null; }
  isSet(value: string | null) { return Boolean(value); }
  checkFilter(cv: WRDDBEnumConditions<Options, Required>) {
    if ((cv.condition === "mentions" && !cv.value) || (cv.condition === "mentionsany" && cv.value.some(_ => !_)))
      throw new Error(`Value may not be empty for condition type ${JSON.stringify(cv.condition)}`);
    if (cv.value === "")
      throw new Error(`Use null instead of "" for enum compares`);

    if (cv.condition !== "like" && !cv.options?.ignoreAllowedValues) {
      if (cv.value && cv.condition === "=" && !isAllowed(prepAllowedValues(this.attr.allowedvalues), cv.value))
        throw new Error(`Invalid value ${JSON.stringify(cv.value)} for enum attribute ${this.attr.fullTag}`);
    }
  }
  //Note that even though the vlque
  matchesValue(value: GetEnumAllowedValues<Options, Required> | null, cv: WRDDBEnumConditions<Options, Required>): boolean {
    if (cv.condition === "in") {
      return cv.value.includes(value);
    }
    if (cv.condition === "mentionsany") {
      return Boolean(value && cv.value.includes(value));
    }
    if (cv.condition === "like") {
      return Boolean(value && isLike(value, cv.value));
    }
    return cmp(value, cv.condition === "mentions" ? "=" : cv.condition, cv.value);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBEnumConditions<Options, Required>): AddToQueryResponse<O> {
    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);

    // Rewrite like query to PostgreSQL LIKE mask format
    let db_cv = { ...cv };
    if (db_cv.condition === "like") {
      db_cv.value = db_cv.value.replaceAll(/[\\%_]/g, "\\$&").replaceAll("*", "%").replaceAll(".", "_");
    }

    // rewrite mentions and mentionsany to supported conditions
    if (db_cv.condition === "mentions")
      db_cv = { ...db_cv, condition: "=" };
    else if (db_cv.condition === "mentionsany")
      db_cv = { ...db_cv, condition: "in" };

    if (db_cv.condition === "in" && !db_cv.value.length)
      return null; // no results!

    // copy to a new variable to satisfy TypeScript type inference
    const filtered_cv = db_cv;
    query = addQueryFilter2(query, this.attr.id, defaultmatches, b => {
      const mainQuery = b(sql`rawdata`, filtered_cv.condition, filtered_cv.value || '');
      return addIndexedSelect(b, mainQuery, filtered_cv.condition, filtered_cv.value || '');
    });
    return {
      needaftercheck: false,
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): GetEnumAllowedValues<Options, Required> {
    return entity_settings[settings_start].rawdata as GetEnumAllowedValues<Options, Required>;
  }

  validateInput(value: GetEnumAllowedValues<Options, Required>, checker: ValueQueryChecker, attrPath: string): GetEnumAllowedValues<Options, Required> {
    if (this.attr.required && (!value || !value.length) && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value) {
      if (this.attr.isunique)
        checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);

      if (!checker.importMode && !isAllowed(prepAllowedValues(this.attr.allowedvalues), value))
        throw new Error(`Invalid value ${JSON.stringify(value)} for enum attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    }
    return value;
  }
}

class WRDDBEnumValue<Options extends { allowedValues: string }, Required extends boolean> extends WRDDBEnumValueBase<Options, Required> {
  encodeValue(value: GetEnumAllowedValues<Options, Required> | null) {
    return value ? { settings: { rawdata: value, attribute: this.attr.id } } : {};
  }
}

class WRDDBBaseGenderValue extends WRDDBEnumValueBase<{ allowedValues: WRDGender }, false> {
  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBEnumConditions<{ allowedValues: WRDGender }, false>): AddToQueryResponse<O> {
    if (this.attr.tag !== 'wrdGender')
      throw new Error(`Unhandled base gender attribute ${JSON.stringify(this.attr.tag)}`);

    //TODO implement (but low prio, searching by gender is rare)
    return { needaftercheck: true, query }; //avoid suoer() - WRDDBEnumValueBase does the wrong thing
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityrec: EntityPartialRec): WRDGender | null {
    if (this.attr.tag !== 'wrdGender')
      throw new Error(`Unhandled base gender attribute ${JSON.stringify(this.attr.tag)}`);

    switch (entityrec["gender"]) {
      case 0: return null;
      case 1: return "male";
      case 2: return "female";
      case 3: return "other";
      default: throw new Error(`Unhandled base integer attribute ${JSON.stringify(this.attr.tag)}`);
    }
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): never {
    throw new Error(`Should not be called for base attributes`);

  }
  getAttrBaseCells(): keyof EntityPartialRec {
    return getAttrBaseCells(this.attr.tag, ["wrdGender"]);
  }

  validateInput(value: GetEnumAllowedValues<{ allowedValues: WRDGender }, false> | null, checker: ValueQueryChecker, attrPath: string): GetEnumAllowedValues<{ allowedValues: WRDGender }, false> | null {
    if (this.attr.required && (!value || !value.length) && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value) {
      if (!["male", "female", "other"].includes(value))
        throw new Error(`Invalid value ${JSON.stringify(value)} for gender attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    }
    return value;
  }


  encodeValue(value: WRDGender) {
    const mapped = [null, "male", "female", "other"].indexOf(value);
    if (mapped === -1)
      throw new Error(`Unknown gender value '${value}'`);
    return { entity: { [this.getAttrBaseCells()]: mapped } };
  }
}


type WRDDBEnumArrayConditions<Options extends { allowedValues: string }> = {
  condition: "=" | "!=" | "intersects"; value: ReadonlyArray<GetEnumAllowedValues<Options, true>>; options: { ignoreAllowedValues?: boolean };
} | {
  condition: "contains"; value: GetEnumAllowedValues<Options, true>;
};

class WRDDBEnumArrayValue<Options extends { allowedValues: string }> extends WRDAttributeValueBase<
  Array<GetEnumArrayAllowedValues<Options>>,
  Array<GetEnumArrayAllowedValues<Options>>,
  Array<GetEnumArrayAllowedValues<Options>>,
  Array<GetEnumArrayAllowedValues<Options>>,
  WRDDBEnumArrayConditions<Options>> {
  getDefaultValue(): Array<GetEnumArrayAllowedValues<Options>> { return []; }
  isSet(value: string[]) { return Boolean(value?.length); }

  /** The values are stored sorted, so their order doesn't matter */
  isEqualValue(lhs: string[], rhs: string[]): boolean {
    return isSameValue(lhs.toSorted(), rhs.toSorted());
  }
  checkFilter(cv: WRDDBEnumArrayConditions<Options>) {
    const allowedvalues = prepAllowedValues(this.attr.allowedvalues);
    const testList = cv.condition === "contains" ? [cv.value] : cv.value;
    const firstBadValue = testList.find(_ => !_ || !isAllowed(allowedvalues, _));
    if (firstBadValue)
      throw new Error(`Invalid value ${JSON.stringify(firstBadValue)} for enum attribute ${this.attr.fullTag}`);
  }
  matchesValue(value: readonly string[], cv: WRDDBEnumArrayConditions<Options>): boolean {
    if (cv.condition === "contains") {
      return value.includes(cv.value);
    }
    throw new Error(`Condition ${cv.condition} not yet implemented for enumarray`);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): Array<GetEnumArrayAllowedValues<Options>> {
    return entity_settings[settings_start].rawdata ? entity_settings[settings_start].rawdata.split("\t") as Array<GetEnumArrayAllowedValues<Options>> : [];
  }

  validateInput(value: Array<GetEnumArrayAllowedValues<Options>>, checker: ValueQueryChecker, attrPath: string): Array<GetEnumArrayAllowedValues<Options>> {
    if (this.attr.required && !value.length && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);

    for (const v of value)
      if (!v)
        throw new Error(`Provided default enum value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);

    if (!checker.importMode) {
      const allowed = prepAllowedValues(this.attr.allowedvalues);
      for (const v of value)
        if (!isAllowed(allowed, v))
          throw new Error(`Invalid value ${JSON.stringify(v)} for enum attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    }
    if (Buffer.byteLength(value.join("\t")) > 4096)
      throw new Error(`EnumArray value too long for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: Array<GetEnumArrayAllowedValues<Options>>): EncodedValue {
    return value.length ? {
      settings: { rawdata: value.toSorted().join("\t"), attribute: this.attr.id }
    } : {};
  }
}

/* Statusrecords are deprecated and TS support is allowed to be minimal. At most we may want to support WRD Syncing these
   fields for some compatibility with newsletter-using modules. No need to validate them any further */
type GetStatusRecordValues<Options extends { allowedValues: string; type: object }, Required extends boolean> = (Options extends { allowedValues: infer V; type: infer T extends object } ? { status: V } & T : never) | (Required extends true ? never : null);

class WRDDBStatusRecordValue<Options extends { allowedValues: string; type: object }, Required extends boolean> extends WRDAttributeValueBase<
  GetStatusRecordValues<Options, Required>,
  GetStatusRecordValues<Options, Required> | null,
  GetStatusRecordValues<Options, Required>,
  GetStatusRecordValues<Options, Required>,
  WRDDBEnumConditions<Options, Required>> {
  getDefaultValue(): GetStatusRecordValues<Options, Required> | null { return null; }
  isSet(value: object | null) { return Boolean(value); }
  checkFilter({ condition, value }: WRDDBEnumConditions<Options, Required>) {
  }
  matchesValue(value: { status: string } | null, cv: WRDDBEnumConditions<Options, Required>): boolean {
    if (cv.condition === "=" || cv.condition === "!=")
      return cmp(value?.status || "", cv.condition, cv.value || "");

    throw new Error(`Unsupported condition type '${cv.condition}' for statusrecords in TS`);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): GetStatusRecordValues<Options, Required> {
    const rawdata = entity_settings[settings_start].rawdata;
    const tabPos = rawdata.indexOf("\t");
    if (tabPos < 0)
      return null as GetStatusRecordValues<Options, Required>;

    const status = rawdata.substring(0, tabPos);
    if (rawdata.length > tabPos + 1)
      return { status, ...(decodeHSON(rawdata.substring(tabPos + 1)) as object) } as GetStatusRecordValues<Options, Required>;
    const buf = entity_settings[settings_start].blobdata?.__getAsSyncUInt8Array();
    const bufData = buf ? decodeHSON(Buffer.from(buf).toString()) as object : {};
    return { status, ...bufData } as GetStatusRecordValues<Options, Required>;
  }

  validateInput(value: GetStatusRecordValues<Options, Required>, checker: ValueQueryChecker, attrPath: string): GetStatusRecordValues<Options, Required> {
    if (this.attr.required && !value?.status.length && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: GetStatusRecordValues<Options, Required> | null): EncodedValue | AwaitableEncodedValue {
    if (!value)
      return {};

    const restData = encodeHSON(omit(value as { status: string }, ["status"]));
    const rawdata = value.status + "\t" + restData;
    if (Buffer.byteLength(rawdata) <= 4096) {
      return { settings: { rawdata: rawdata, attribute: this.attr.id } };
    } else {
      return {
        settings: (async (): Promise<EncodedSetting[]> => {
          const blobdata = WebHareBlob.from(restData);
          await uploadBlob(blobdata);
          return [{ rawdata: value.status + "\t", blobdata, attribute: this.attr.id }];
        })()
      };
    }
  }
}

type ArraySelectable<Members extends Record<string, SimpleWRDAttributeType | WRDAttrBase>, Export extends boolean> = {
  [K in keyof Members]: GetResultType<Members[K], Export>;
};

class WRDDBArrayValue<Members extends Record<string, SimpleWRDAttributeType | WRDAttrBase>> extends WRDAttributeValueBase<
  Array<WRDInsertable<Members>>,
  Array<ArraySelectable<Members, false>>,
  Array<ArraySelectable<Members, false>>,
  Array<WRDInsertable<Members>>,
  never> {
  fields = new Array<{ name: keyof Members; accessor: AnyWRDAccessor }>;

  constructor(type: AnyWRDType, attr: AttrRec, parentAttrMap: Map<number | null, AttrRec[]>) {
    super(type, attr);

    const childAttrs = parentAttrMap.get(attr.id);
    if (childAttrs) {
      for (const childAttr of childAttrs) {
        this.fields.push({
          name: childAttr.tag,
          accessor: getAccessor(type, childAttr, parentAttrMap)
        });
      }
    }
  }

  getDefaultValue(): Array<ArraySelectable<Members, false>> { return []; }

  isSet(value: unknown[]) { return Boolean(value?.length); }

  checkFilter({ condition, value }: never) {
    throw new Error(`Filters not allowed on arrays`);
  }

  matchesValue(value: Array<ArraySelectable<Members, false>>, cv: never): boolean {
    throw new Error(`Filters not allowed on arrays`);
  }

  /** Try to add wheres to the database query on wrd.entities to filter out non-matches for this filter
   * @typeParam O - Output map for the database query
   * @param query - Database query
   * @param cv - Condition and value to compare with
   * @returns Whether after-filtering is necessary and updated query
   */
  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: never): AddToQueryResponse<O> {
    throw new Error(`Filters not allowed on arrays`);
  }

  /** Returns true all the values in a filter match the default value
   * @param cv - Condition+value to check
   * @returns true if all values match the default value
   */
  containsOnlyDefaultValues<CE extends never>(cv: CE): boolean {
    throw new Error(`Filters not allowed on arrays`);
  }

  /** Given a list of entity settings, extract the return value for a field
   * @param entity_settings - List of entity settings
   * @param settings_start - Position where settings for this attribute start
   * @param settings_limit - Limit of setting for this attribute, is always greater than settings_start
   */
  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, links: EntitySettingsWHFSLinkRec[]): Array<ArraySelectable<Members, false>> {
    throw new Error(`Not implemented yet`);
  }

  /** Given a list of entity settings, extract the return value for a field
   * @param entity_settings - List of entity settings
   * @param settings_start - Position where settings for this attribute start
   * @param settings_limit - Limit of setting for this attribute, may be the same as settings_start)
   * @returns The parsed value. The return type of this function is used to determine the selection output type for a attribute.
   */
  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, row: EntityPartialRec, links: EntitySettingsWHFSLinkRec[], cc: number): Array<ArraySelectable<Members, false>> | Promise<Array<ArraySelectable<Members, false>>> {
    type RowType = ArraySelectable<Members, false>;

    if (settings_limit <= settings_start)
      return this.getDefaultValue() as RowType[]; // Cast is needed because for required fields, Out may not extend Default.

    const retval: RowType[] = [];
    const promises: Array<{ //We try to return promises only if really needed. Track which ones we want to resolve..
      row: RowType;
      member: keyof Members;
    }> = [];

    for (let idx = settings_start; idx < settings_limit; ++idx) {
      const settingid = entity_settings[idx].id;
      const rec = {} as ArraySelectable<Members, false> & { [wrdSettingId]: number };
      for (const field of this.fields) {
        const lb = recordLowerBound(entity_settings, { attribute: field.accessor.attr.id, parentsetting: settingid }, ["attribute", "parentsetting"]);
        const ub = recordUpperBound(entity_settings, { attribute: field.accessor.attr.id, parentsetting: settingid }, ["attribute", "parentsetting"]);
        rec[field.name] = field.accessor.getValue(entity_settings, lb.position, ub, row, links, cc);

        if (isPromise(rec[field.name])) {
          promises.push({ row: rec, member: field.name });
        }
      }
      rec[wrdSettingId] = settingid;
      retval.push(rec);
    }

    if (!promises.length)
      return retval;

    return (async function () {
      const results = await Promise.all(promises.map(rec => rec.row[rec.member]));
      for (const [idx, promise] of promises.entries()) {
        promise.row[promise.member] = results[idx];
      }
      return retval;
    })();
  }

  /** Check the contents of a value used to insert or update a value
   * @param value - The value to check. The type of this value is used to determine which type is accepted in an insert or update.
   */
  validateInput(value: Array<WRDInsertable<Members>>, checker: ValueQueryChecker, attrPath: string): Array<WRDInsertable<Members>> {
    const eltBasePath = attrPath + this.attr.tag + "[";
    for (const [idx, row] of value.entries()) {
      const eltPath = eltBasePath + idx + '].';
      for (const field of this.fields) {
        if (field.name in row)
          field.accessor.validateInput(row[field.name as keyof typeof row], checker, eltPath);
        else if (field.accessor.attr.required && !checker.importMode)
          throw new Error(`Missing required field ${JSON.stringify(field.name)} for attribute ${checker.typeTag}.${eltBasePath}${field.name as string}`);
      }
    }
    return value;
  }

  getAttrIds(): number | number[] {
    const retval = [this.attr.id];
    for (const field of this.fields) {
      const childIds = field.accessor.getAttrIds();
      if (typeof childIds === "number")
        retval.push(childIds);
      else
        retval.push(...childIds);
    }
    return retval;
  }

  encodeValue(value: Array<WRDInsertable<Members> & { [wrdSettingId]?: number }>): AwaitableEncodedValue {
    return {
      settings: value.map((row, idx): AwaitableEncodedSetting => {
        // if a setting id is present in an element (stored with wrdSettingId symbol), include it for re-use
        const retval: EncodedSetting = { attribute: this.attr.id, ordering: idx + 1, id: row[wrdSettingId] };
        const subs: NonNullable<AwaitableEncodedSetting["sub"]> = [];
        for (const field of this.fields) {
          if (field.name in row) {
            const subSettings = field.accessor.encodeValue(row[field.name as keyof typeof row]);
            if (subSettings.settings)
              if (Array.isArray(subSettings.settings))
                subs.push(...subSettings.settings);
              else
                subs.push(subSettings.settings);
          }
        }
        return { ...retval, sub: subs };
      })
    };
  }

  //adding wrdSettingId to the signatures has annoying ripple effects in the typings required to set/get so removed that, but we still preserve them
  async exportValue(value: Array<ArraySelectable<Members, false>>, exportOptions?: ExportOptions): Promise<Array<WRDInsertable<Members>>> {
    return Promise.all((value as Array<WRDInsertable<Members> & { [wrdSettingId]?: number }>).map(async (row) => {
      const outrow: WRDInsertable<Members> = { [wrdSettingId]: row[wrdSettingId] } as unknown as WRDInsertable<Members>;
      for (const field of this.fields) {
        if (field.name in row) {
          let val = row[field.name as keyof typeof row];
          val = await field.accessor.exportValue(val, exportOptions);
          outrow[field.name as keyof typeof outrow] = val as typeof outrow[keyof typeof outrow];
        }
      }
      return outrow;
    })) as unknown as Array<WRDInsertable<Members>>;
  }

  /** Compare row by row, using the members' isEqualValue. A member that's missing from a row equals its default value */
  isEqualValue(lhs: Array<WRDInsertable<Members>>, rhs: Array<WRDInsertable<Members>>): MaybePromise<boolean> {
    if (lhs.length !== rhs.length)
      return false;

    let isEqual = true;
    const pending = new Array<Promise<boolean>>;
    compare: for (const [idx, lhsRow] of lhs.entries()) {
      const rhsRow = rhs[idx];
      for (const field of this.fields) {
        const lhsValue = lhsRow[field.name as keyof typeof lhsRow] ?? field.accessor.getDefaultValue();
        const rhsValue = rhsRow[field.name as keyof typeof rhsRow] ?? field.accessor.getDefaultValue();
        const result = field.accessor.isEqualValue(lhsValue, rhsValue);
        if (isPromise(result))
          pending.push(result);
        else if (!result) {
          isEqual = false;
          break compare;
        }
      }
    }

    //also on an early-out, wait for the started comparisons: nothing may still be running when we return (and the caller commits or rolls back)
    return pending.length ? allSettledOrThrow(pending).then(resolved => isEqual && resolved.every(Boolean)) : isEqual;
  }

  async importValue(value: Array<WRDInsertable<Members>>, importOptions?: ImportOptions): Promise<Array<WRDInsertable<Members>>> {
    const out: Array<WRDInsertable<Members>> = [];
    for (const row of value as Array<WRDInsertable<Members> & { [wrdSettingId]?: number }>) {
      const outrow: WRDInsertable<Members> = { [wrdSettingId]: row[wrdSettingId] } as unknown as WRDInsertable<Members>;
      for (const field of this.fields) {
        if (field.name in row) {
          let val = row[field.name as keyof typeof row];
          val = await field.accessor.importValue(val, importOptions);
          outrow[field.name as keyof typeof outrow] = val as typeof outrow[keyof typeof outrow];
        }
      }
      out.push(outrow);
    }
    return out;
  }
}

export abstract class WRDAttributeUncomparableValueBase<In, Default, Out extends Default, Export> extends WRDAttributeValueBase<In, Default, Out, Export, never> {
  checkFilter(cv: never): void {
    throw new Error(`Cannot compare values of type ${getWRDAttributeTypeName(this.attr.attributetype)}`);
  }

  matchesValue(value: unknown, cv: never): boolean {
    throw new Error(`Cannot compare values of type  ${getWRDAttributeTypeName(this.attr.attributetype)}`);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv_org: never): AddToQueryResponse<O> {
    throw new Error(`Cannot compare values of type  ${getWRDAttributeTypeName(this.attr.attributetype)}`);
  }

  containsOnlyDefaultValues(cv: never): boolean {
    throw new Error(`Cannot compare values of type  ${getWRDAttributeTypeName(this.attr.attributetype)}`);
  }
}

class WRDDBJSONValue<Required extends boolean, JSONType extends object> extends WRDAttributeUncomparableValueBase<
  JSONType | NullIfNotRequired<Required>,
  JSONType | null,
  JSONType | NullIfNotRequired<Required>,
  JSONType | NullIfNotRequired<Required>
> {
  /** Returns the default value for a value with no settings
      @returns Default value for this type
  */
  getDefaultValue(): JSONType | null {
    return null;
  }

  isSet(value: object | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): JSONType | NullIfNotRequired<Required> {
    const data = this.decodeAsStringWithOverflow(entity_settings, settings_start, settings_limit);
    return data ? parseTyped(data) : null as JSONType | NullIfNotRequired<Required>;
  }

  validateInput(value: JSONType | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string): JSONType | NullIfNotRequired<Required> {
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: JSONType | NullIfNotRequired<Required>): AwaitableEncodedValue {
    return this.encodeAsStringWithOverflowWrapped(value ? stringify(value, { typed: true }) : '');
  }
}

class WRDDBRecordValue extends WRDAttributeUncomparableValueBase<object | null, IPCMarshallableRecord | null, IPCMarshallableRecord | null, IPCMarshallableRecord | null> {
  /** Returns the default value for a value with no settings
      @returns Default value for this type
  */
  getDefaultValue(): IPCMarshallableRecord | null {
    return null;
  }

  isSet(value: object | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): IPCMarshallableRecord | null {
    const data = this.decodeAsStringWithOverflow(entity_settings, settings_start, settings_limit);
    return data ? decodeHSON(data) as IPCMarshallableRecord : null;
  }

  validateInput(value: object | null, checker: ValueQueryChecker, attrPath: string): object | null {
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: object | null): AwaitableEncodedValue {
    return this.encodeAsStringWithOverflowWrapped(value ? encodeHSON(value as IPCMarshallableData) : '');
  }
}


export type PaymentProviderValueExport = {
  /* Don't use this to manipulate the value, this exists only for API exports/imports at the moment */
  __opaquePaymentValueExport: unknown;
};

type PaymentProviderValueExportImpl = {
  /* Don't use this to manipulate the value, this exists only for API exports/imports at the moment */
  __opaquePaymentValueExport: {
    type: "opaquePaymentProviderExport";
    data: string;
  };
};

function isOpaquePaymentProviderValueExport(value: PaymentProviderValue | PaymentProviderValueExport | null): value is PaymentProviderValueExport {
  return Boolean(value && "__opaquePaymentValueExport" in value && typeof value.__opaquePaymentValueExport === "object" && (value as PaymentProviderValueExportImpl).__opaquePaymentValueExport.type === "opaquePaymentProviderExport");
}

class WRDDBPaymentProviderValue<Required extends boolean> extends WRDAttributeUncomparableValueBase<
  PaymentProviderValue | PaymentProviderValueExport | NullIfNotRequired<Required>,
  PaymentProviderValue | null,
  PaymentProviderValue | NullIfNotRequired<Required>,
  PaymentProviderValueExport | NullIfNotRequired<Required>> {
  getDefaultValue(): PaymentProviderValue | null {
    return null;
  }

  isSet(value: object | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): PaymentProviderValue | NullIfNotRequired<Required> {
    const data = this.decodeAsStringWithOverflow(entity_settings, settings_start, settings_limit);
    return data ? makePaymentProviderValueFromEntitySetting(decodeHSON(data) as object) : null as PaymentProviderValue | NullIfNotRequired<Required>;
  }

  validateInput(value: PaymentProviderValue | PaymentProviderValueExport | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string): PaymentProviderValue | PaymentProviderValueExport | NullIfNotRequired<Required> {
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: PaymentProviderValue | NullIfNotRequired<Required>): AwaitableEncodedValue {
    if (!value)
      return { settings: [] };
    const providerData = value.__paymentData;
    const strData = encodeHSON({ ...providerData.data, type: providerData.type });
    return this.encodeAsStringWithOverflowWrapped(strData);
  }

  importValue(value: PaymentProviderValue | PaymentProviderValueExport | NullIfNotRequired<Required>): PaymentProviderValue | NullIfNotRequired<Required> {
    if (isOpaquePaymentProviderValueExport(value)) {
      const data = parseTyped((value as PaymentProviderValueExportImpl).__opaquePaymentValueExport.data);
      if (!data || typeof data !== "object" || typeof data.type !== "string")
        throw new Error("Invalid PaymentProviderValue export, missing type field");
      return makePaymentProviderValueFromEntitySetting(data as object);
    }
    return value;
  }

  isEqualValue(lhs: PaymentProviderValue | NullIfNotRequired<Required>, rhs: PaymentProviderValue | NullIfNotRequired<Required>): boolean {
    return isSameValue(this.exportValue(lhs), this.exportValue(rhs));
  }

  exportValue(value: PaymentProviderValue | NullIfNotRequired<Required>, exportOptions?: ExportOptions): PaymentProviderValueExport | NullIfNotRequired<Required> {
    return value && {
      __opaquePaymentValueExport: {
        type: "opaquePaymentProviderExport",
        data: stringify({ ...value.__paymentData.data, type: value.__paymentData.type }, { typed: true }),
      }
    };
  }
}

export type PaymentValueExport = {
  __opaquePaymentValueExport: unknown;
};

type PaymentValueExportImpl = {
  /* Don't use this to manipulate the value, this exists only for API exports/imports at the moment */
  __opaquePaymentValueExport: {
    type: "opaquePaymentValueExport";
    data: { paymentProvider: string | null; data: string }[]; // stringify typed encoding of omit(PaymentDataRow, ["paymentprovider"])
  };
};

function isOpaquePaymentValueExport(value: PaymentValue | PaymentValueExport): value is PaymentValueExport {
  return "__opaquePaymentValueExport" in value && typeof value.__opaquePaymentValueExport === "object" && (value as PaymentValueExportImpl).__opaquePaymentValueExport.type === "opaquePaymentValueExport";
}


class WRDDBPaymentValue<Required extends boolean> extends WRDAttributeUncomparableValueBase<
  PaymentValue | PaymentValueExport | NullIfNotRequired<Required>,
  PaymentValue | null,
  PaymentValue | NullIfNotRequired<Required>,
  PaymentValueExport | NullIfNotRequired<Required>
> {
  getDefaultValue(): PaymentValue | null {
    return null;
  }

  isSet(value: object | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): PaymentValue | NullIfNotRequired<Required> {
    const rows = Array<{ ordering: number; data: object; setting: number | null }>();
    for (let idx = settings_start; idx < settings_limit; idx++) {
      const data = this.decodeAsStringWithOverflow(entity_settings, idx, idx + 1);
      rows.push({ ordering: entity_settings[idx].ordering, data: decodeHSON(data) as object, setting: entity_settings[idx].setting });
    }
    rows.sort((a, b) => a.ordering - b.ordering);
    return (rows.length ? makePaymentValueFromEntitySetting(rows) : null) as PaymentValue | NullIfNotRequired<Required>;
  }

  validateInput(value: PaymentValue | PaymentValueExport | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string): PaymentValue | PaymentValueExport | NullIfNotRequired<Required> {
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: PaymentValue | null): AwaitableEncodedValue {
    if (!value)
      return {};

    const rows = value[getPaymentPrivateData]();
    const settings = mapMaybePromise(maybePromiseAll(rows.map((row, idx) => {
      const rowSetting = this.encodeAsStringWithOverflow(encodeHSON(omit(row, ["paymentProvider"])));
      return mapMaybePromise(rowSetting, s => (s ? (Array.isArray(s) ? s : [s]) : []).map(r => ({ ...r, ordering: idx, setting: row.paymentProvider })));
    })), a => a.flat());
    return { settings };
  }

  importValue(value: PaymentValue | PaymentValueExport | NullIfNotRequired<Required>): MaybePromise<PaymentValue | NullIfNotRequired<Required>> {
    if (!value || !isOpaquePaymentValueExport(value))
      return value;

    return (async () => {
      const data = (value as PaymentValueExportImpl).__opaquePaymentValueExport;
      const providers = data.data.map(r => r.paymentProvider).filter(p => p !== null);
      const domVals = await lookupDomainValues(this.type, this.attr, providers);
      const domValMap = new Map(providers.map((p, idx) => [p, domVals[idx]]));


      const settings = data.data.map((row, idx) => ({
        setting: row.paymentProvider ? (domValMap.get(row.paymentProvider) ?? throwError(`Domain value ${row.paymentProvider} for attribute ${this.attr.tag} not found in database`)) : null,
        data: parseTyped(row.data)
      }));
      return makePaymentValueFromEntitySetting(settings);
    })();
  }

  isEqualValue(lhs: PaymentValue | NullIfNotRequired<Required>, rhs: PaymentValue | NullIfNotRequired<Required>): MaybePromise<boolean> {
    return mapMaybePromise(maybePromiseAll([this.exportValue(lhs), this.exportValue(rhs)]), ([lhsExport, rhsExport]) => isSameValue(lhsExport, rhsExport));
  }

  exportValue(value: PaymentValue | NullIfNotRequired<Required>, exportOptions?: ExportOptions): MaybePromise<PaymentValueExport | NullIfNotRequired<Required>> {
    if (!value)
      return value;
    return (async () => ({
      __opaquePaymentValueExport: {
        type: "opaquePaymentValueExport",
        data: await Promise.all(value[getPaymentPrivateData]().map(async row => ({
          paymentProvider: row.paymentProvider ? (await getGuidForEntity(row.paymentProvider) ?? throwError(`Domain value ${row.paymentProvider} for attribute ${this.attr.tag} not found in database`)) : null,
          data: stringify(omit(row, ["paymentProvider"]), { typed: true }),
        })))
      }
    }))();
  }
}

class WHDBResourceAttributeBase<Required extends boolean> extends WRDAttributeUncomparableValueBase<
  ResourceDescriptor | NullIfNotRequired<Required>,
  ResourceDescriptor | null,
  ResourceDescriptor | NullIfNotRequired<Required>,
  ExportedResource | NullIfNotRequired<Required>
> {
  /** Returns the default value for a value with no settings
      @returns Default value for this type
  */
  getDefaultValue(): ResourceDescriptor | null {
    return null;
  }

  isSet(value: ResourceDescriptor | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, links: EntitySettingsWHFSLinkRec[], cc: number): ResourceDescriptor | NullIfNotRequired<Required> {
    return decodeResourceDescriptor(entity_settings[settings_start], links, cc);
  }

  validateInput(value: ResourceDescriptor | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string): ResourceDescriptor | NullIfNotRequired<Required> {
    if (value && (("data" in value && value.data instanceof Buffer) || ("file" in value && value.file instanceof Buffer)))
      throw new Error(`Invalid value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}, use ResourceDescriptor instead of Buffer`);
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: ResourceDescriptor | null): AwaitableEncodedValue {
    if (!value)
      return {};

    return {
      settings: (async (): Promise<EncodedSetting[]> => {
        return [{ ...await encodeResourceDescriptor(this.attr.id, value) }];
      })()
    };
  }

  importValue(value: ResourceSource | NullIfNotRequired<Required>, importOptions?: ImportOptions): Promise<ResourceDescriptor | NullIfNotRequired<Required>> | ResourceDescriptor | NullIfNotRequired<Required> {
    if (value && (("data" in value && value.data instanceof Buffer) || ("file" in value && value.file instanceof Buffer)))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- we're letting validateInput complain about this as it has more metadata. somewhere after WH5.8 if noone has hit it that check and this can perhaps go away
      return value as any;

    if (value && !isResourceDescriptor(value)) { //looks like an ExportedResource?
      return ResourceDescriptor.import(value, importOptions);
    }
    return value;
  }

  /** Convert the returned value to its exportable version
   */
  async exportValue(value: ResourceDescriptor | NullIfNotRequired<Required>, exportOptions?: ExportOptions): Promise<ExportedResource | NullIfNotRequired<Required>> {
    return value?.export(exportOptions) ?? null as unknown as ExportedResource;
  }

  /** Compare by content and metadata. A stored resource also has a database location, so they can't be compared by
   * serializing them. The new value is compared as it would be stored: with the hash, media type and image
   * metadata that storing it adds. This reads the new value's file if its hash is unknown or equal to the stored hash. */
  async isEqualValue(lhs: ResourceDescriptor | NullIfNotRequired<Required>, rhs: ResourceDescriptor | NullIfNotRequired<Required>): Promise<boolean> {
    if (!lhs || !rhs)
      return lhs === rhs;
    if (!isResourceDescriptor(rhs)) //importValue passes invalid sources (eg. a raw Buffer) on for validateInput to reject
      return false;
    await rhs.ensureHash(); //record the hash in the descriptor, so it isn't calculated again when the value is stored
    if (lhs.hash && rhs.hash && lhs.hash !== rhs.hash)
      return false; //no need to scan the new file
    const rhsStored = { ...decodeScanData(await addMissingScanData(rhs)), sourceFile: rhs.sourceFile };
    return isSameValue(lhs.getMetadata(), rhsStored);
  }
}

class WRDDBFileValue<Required extends boolean> extends WHDBResourceAttributeBase<Required> { }

class WRDDBImageValue<Required extends boolean> extends WHDBResourceAttributeBase<Required> { }

/** Export options to compare values by their exports: files are replaced by their hash, so they don't have to be read */
const compareExportOptions: ExportOptions = {
  async exportFile(file, info) {
    return { fetch: `hash:${info.hash ?? await hashStream(await file.getStream())}`, size: file.size };
  }
};

async function compareExports(lhs: MaybePromise<unknown>, rhs: MaybePromise<unknown>): Promise<boolean> {
  return isSameValue(await lhs, await rhs);
}

class WRDDBRichDocumentValue extends WRDAttributeUncomparableValueBase<RichTextDocument | null, RichTextDocument | null, RichTextDocument | null, RTDExport | null> {
  getDefaultValue(): RichTextDocument | null {
    return null;
  }

  isSet(value: RichTextDocument | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, links: EntitySettingsWHFSLinkRec[], cc: number): null | Promise<RichTextDocument | null> {
    const val = entity_settings[settings_start];
    if (!val.blobdata) {
      const matchlink = links.find(_ => _.id === val.id);
      return matchlink ? getRTDFromWHFS(matchlink.fsobject) : null;
    }

    const embedded = new Map<string, ResourceDescriptor>();
    for (const item of entity_settings.slice(settings_start + 1, settings_limit)) {
      if (item.ordering >= 1) { //it's an embedded image
        const { contentId, descriptor } = decodeStoredResourceDescriptor(item, links, cc, true);
        if (contentId)
          embedded.set(contentId, descriptor);
      }
    }

    return buildRTDFromCompoundDocument(new CompoundDocument("platform:html", val.blobdata, { embedded }));
  }

  validateInput(value: RichTextDocument | null, checker: ValueQueryChecker, attrPath: string): RichTextDocument | null {
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: RichTextDocument | null): AwaitableEncodedValue {
    if (!value || !value?.blocks.length)
      return {};

    return {
      settings: (async (): Promise<EncodedSetting[]> => {
        //FIXME: Encode links and instances (which are currently not yet supported by RichDocument anyway)
        //FIXME Reuse existing documents/settings

        const asComposed = await exportRTDAsCompoundDocument(value);

        //do we need to use WHFS to store this document ?
        const inWHFS = asComposed.links.size > 0 || asComposed.instances.size > 0; //TODO what about embedded images ? can they have a source object which requires preservation?
        if (inWHFS) {
          //TODO Can storeRTDinWHFS reuse the asComposed value?
          const whfsId = await storeRTDinWHFS(this.attr.schemaId, value);
          const setting: EncodedSetting = { rawdata: "WHFS", blobdata: null, attribute: this.attr.id, linktype: LinkTypes.RTD, link: whfsId };
          return [setting];
        }

        //Generate direct settings.
        const rawdata = await addMissingScanData(await ResourceDescriptor.from(asComposed.text, { fileName: "rd1.html", getHash: true, mediaType: "text/html" }));
        await uploadBlob(asComposed.text);
        const settings: EncodedSetting[] = [{ rawdata, blobdata: asComposed.text, attribute: this.attr.id }];

        for (const [contentid, image] of asComposed.embedded.entries()) {
          settings.push({
            ...await encodeResourceDescriptor(this.attr.id, image, contentid),
            ordering: 1
          });
        }
        return settings;
      })()
    };
  }

  importValue(value: RTDSource | RichTextDocument | null, importOptions?: ImportOptions): Promise<RichTextDocument | null> | RichTextDocument | null {
    if (Array.isArray(value)) { //TODO can we do a more reliable 'is an Buildable RTD' check ?
      return buildRTD(value, importOptions);
    }
    return value;
  }

  exportValue(value: RichTextDocument | null, exportOptions?: ExportOptions): Promise<RTDExport> | null {
    return value?.blocks.length ? value.export(exportOptions) : null;
  }

  isEqualValue(lhs: RichTextDocument | null, rhs: RichTextDocument | null): MaybePromise<boolean> {
    if (!lhs?.blocks.length || !rhs?.blocks.length)
      return !lhs?.blocks.length && !rhs?.blocks.length;
    return compareExports(this.exportValue(lhs, compareExportOptions), this.exportValue(rhs, compareExportOptions));
  }
}

class WRDDBInstanceValue extends WRDAttributeUncomparableValueBase<Instance | InstanceSource | null, Instance | null, Instance | null, ExportedInstance | null> {
  getDefaultValue(): Instance | null {
    return null;
  }

  isSet(value: Instance | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, _settings_limit: number, links: EntitySettingsWHFSLinkRec[], _cc: number): Promise<Instance | null> | null {
    //based on RetrieveInstanceInWHFS(INTEGER64 wrd_settingid, OBJECT whfsmapper)
    const matchobj = links.find(_ => _.id === entity_settings[settings_start].id);
    if (!matchobj?.fsobject)
      throw new Error(`Unable to find WHFS instance for setting ${entity_settings[settings_start].id}`);

    return getInstanceFromWHFS(matchobj?.fsobject);
  }

  validateInput(value: Instance | InstanceSource | null, checker: ValueQueryChecker, attrPath: string): Instance | InstanceSource | null {
    if (value && !value?.whfsType)
      throw new Error(`Invalid WHFS instance value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag} - missing whfsType`);
    return value;
  }

  encodeValue(value: Instance | InstanceSource | null): AwaitableEncodedValue {
    if (!value)
      return {};

    //INSERT [ setting := 0, rawdata := "WHFS", blobdata := DEFAULT BLOB, whfsdata := val/*StoreInstanceInWHFS(this->wrdschema->id, val, whfsmapper)*/, linktype := 1 ] INTO newsets AT END;
    //FIXME reuse existing object ids, but it looks like the HS implemtentation and storeRTDinWHFS can't do that either ?x
    return {
      settings: storeInstanceInWHFS(this.attr.schemaId, value).then(whfsId => {
        return [{ rawdata: "WHFS", linktype: LinkTypes.Instance, link: whfsId, attribute: this.attr.id }];
      })
    };
  }

  importValue(value: Instance | InstanceSource | null, importOptions?: ImportOptions): MaybePromise<Instance | null> {
    if (value && !isInstance(value)) { //looks like InstanceSource?
      return buildInstance(value, importOptions);
    }

    return value;
  }

  async exportValue(value: Instance | null, exportOptions?: ExportOptions): Promise<ExportedInstance | null> {
    return await value?.export(exportOptions) ?? null;
  }

  isEqualValue(lhs: Instance | null, rhs: Instance | null): MaybePromise<boolean> {
    if (!lhs || !rhs)
      return lhs === rhs;
    return compareExports(this.exportValue(lhs, compareExportOptions), this.exportValue(rhs, compareExportOptions));
  }
}

class WRDDBWHFSLinkValue extends WRDAttributeUncomparableValueBase<number | null, number | null, number | null, string | null> {
  getDefaultValue(): number | null {
    return null;
  }

  isSet(value: number | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, _settings_limit: number, links: EntitySettingsWHFSLinkRec[], _cc: number): number | null {
    const setting = entity_settings[settings_start];
    return setting.rawdata ? decodeWHFSLink(setting, links) : null;
  }

  validateInput(value: number | null, checker: ValueQueryChecker, attrPath: string) {
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: number | null) {
    if (!value)
      return {};

    return { settings: { rawdata: "WHFS", attribute: this.attr.id, link: value, linktype: LinkTypes.FSObject } };
  }

  exportValue(value: number | null, exportOptions?: ExportOptions): MaybePromise<string | null> {
    return value ? mapExternalWHFSRef(value, exportOptions) : null;
  }

  importValue(value: number | null | string, importOptions?: ImportOptions): MaybePromise<number | null> {
    if (typeof value === "string")
      return unmapExternalWHFSRef(value, importOptions);
    return value;
  }
}

class WRDDBWHFSIntextlinkValue extends WRDAttributeUncomparableValueBase<IntExtLink | null, IntExtLink | null, IntExtLink | null, ExportedIntExtLink | null> {
  getDefaultValue(): IntExtLink | null {
    return null;
  }

  isSet(value: IntExtLink | null) { return Boolean(value); }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, _settings_limit: number, links: EntitySettingsWHFSLinkRec[], _cc: number): IntExtLink | null {
    const setting = entity_settings[settings_start];
    if (!setting.rawdata)
      return null;

    if (setting.rawdata.startsWith("*")) // external link
      return new IntExtLink(setting.rawdata.substring(1));

    const target = decodeWHFSLink(setting, links);
    if (target)
      return new IntExtLink(target, { append: setting.rawdata.substring(5) });

    return null;
  }

  validateInput(value: IntExtLink | null, checker: ValueQueryChecker, attrPath: string) {
    if (!value && this.attr.required && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: IntExtLink | null) {
    if (!value)
      return {};

    if (value.internalLink) {
      return { settings: { rawdata: "WHFS" + (value.append ? ":" + value.append : ""), attribute: this.attr.id, link: value.internalLink, linktype: LinkTypes.FSObject } };
    } else if (value.externalLink) {
      return { settings: { rawdata: "*" + value.externalLink, attribute: this.attr.id } };
    }
    throw new Error("Invalid whfs int/extlink");
  }

  exportValue(value: IntExtLink | null, exportOptions?: ExportOptions): ExportedIntExtLink | Promise<ExportedIntExtLink | null> | null {
    return value ? exportIntExtLink(value, exportOptions) : null;
  }

  importValue(value: IntExtLink | ExportedIntExtLink | null, importOptions?: ImportOptions): MaybePromise<IntExtLink | null> {
    return importIntExtLink(value, importOptions);
  }

  isEqualValue(lhs: IntExtLink | null, rhs: IntExtLink | null): boolean {
    if (!lhs || !rhs)
      return lhs === rhs;
    return IntExtLink.isEqual(lhs, rhs);
  }
}

type WRDDBInteger64Conditions = {
  condition: "<" | "<=" | "=" | "!=" | ">=" | ">"; value: bigint | number;
} | {
  condition: "in"; value: readonly bigint[];
} | {
  condition: "mentions"; value: bigint | number;
} | {
  condition: "mentionsany"; value: readonly bigint[];
};
class WRDDBInteger64Value extends WRDAttributeValueBase<bigint | number | string, bigint, bigint, string, WRDDBInteger64Conditions> {
  getDefaultValue() { return 0n; }
  isSet(value: bigint) { return Boolean(value); }
  checkFilter({ condition, value }: WRDDBInteger64Conditions) {
    // type-check is enough (for now)
  }
  matchesValue(value: bigint, cv: WRDDBInteger64Conditions): boolean {
    if (cv.condition === "in" || cv.condition === "mentionsany")
      return cv.value.includes(value);
    if (cv.condition === "mentions")
      cv = { condition: "=", value: cv.value };
    return cmp(value, cv.condition, cv.value);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBInteger64Conditions): AddToQueryResponse<O> {
    if (cv.condition === "mentions")
      cv = { condition: "=", value: cv.value };
    else if (cv.condition === "mentionsany")
      cv = { condition: "in", value: cv.value };

    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);
    if (cv.condition === "in" && !cv.value.length)
      return null;

    if (cv.condition === "in") {
      query = addQueryFilter2(query, this.attr.id, defaultmatches, b => {
        const mainQuery = b(sql<bigint>`rawdata::NUMERIC(1000)`, cv.condition, cv.value);
        return addIndexedSelect(b, mainQuery, cv.condition, cv.value.map(v => String(v)));
      });
    } else {
      const value = typeof cv.value === "number" ? BigInt(cv.value) : cv.value;
      query = addQueryFilter2(query, this.attr.id, defaultmatches, b => {
        const mainQuery = b(sql<bigint>`rawdata::NUMERIC(1000)`, cv.condition, value);
        return addIndexedSelect(b, mainQuery, cv.condition, String(value));
      });
    }

    return {
      needaftercheck: false,
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): bigint {
    return BigInt(entity_settings[settings_start].rawdata);
  }

  validateInput(value: bigint | number, checker: ValueQueryChecker, attrPath: string) {
    if (typeof value === "number")
      value = BigInt(value);
    if (this.attr.required && !value && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value >= 2n ** 63n)
      throw new Error(`Integer64 out of range for ${checker.typeTag}.${attrPath}${this.attr.tag}: ${value} > 2^63-1`);
    if (value < -(2n ** 63n))
      throw new Error(`Integer64 out of range for ${checker.typeTag}.${attrPath}${this.attr.tag}: ${value} < -2^63`);
    if (value && this.attr.isunique)
      checker.addUniqueCheck(this.attr.fullTag, value, attrPath + this.attr.tag);
    return value;
  }

  encodeValue(value: bigint): EncodedValue {
    return value ? { settings: { rawdata: String(value), attribute: this.attr.id } } : {};
  }

  isEqualValue(lhs: bigint | number | string, rhs: bigint | number | string): boolean {
    return BigInt(lhs) === BigInt(rhs);
  }

  exportValue(value: bigint): string {
    return String(value);
  }
  importValue(value: string | bigint): bigint {
    if (typeof value === "string")
      value = BigInt(value);
    return value;
  }
}

type WRDDBMoneyConditions = {
  condition: "<" | "<=" | "=" | "!=" | ">=" | ">"; value: Money;
} | {
  condition: "in"; value: readonly Money[];
} | {
  condition: "mentions"; value: Money;
} | {
  condition: "mentionsany"; value: readonly Money[];
};

class WRDDBMoneyValue extends WRDAttributeValueBase<Money | string, Money, Money, string, WRDDBMoneyConditions> {
  getDefaultValue() { return new Money("0"); }
  isSet(value: Money) { return Money.cmp(value, "0") !== 0; }
  checkFilter({ condition, value }: WRDDBMoneyConditions) {
    // type-check is enough (for now)
  }
  matchesValue(value: Money, cv: WRDDBMoneyConditions): boolean {
    if (cv.condition === "in" || cv.condition === "mentionsany")
      return cv.value.some(v => Money.cmp(value, v) === 0);
    const cmpres = Money.cmp(value, cv.value);
    switch (cv.condition) {
      case "=": return cmpres === 0;
      case "mentions": return cmpres === 0;
      case ">=": return cmpres >= 0;
      case "<=": return cmpres <= 0;
      case "<": return cmpres < 0;
      case ">": return cmpres > 0;
      case "!=": return cmpres !== 0;
    }
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBMoneyConditions): AddToQueryResponse<O> {
    if (cv.condition === "mentions")
      cv = { condition: "=", value: cv.value };
    else if (cv.condition === "mentionsany")
      cv = { condition: "in", value: cv.value };

    const defaultmatches = this.matchesValue(this.getDefaultValue(), cv);

    if (cv.condition === "in") {
      if (!cv.value.length)
        return null;
    }

    query = addQueryFilter2(query, this.attr.id, defaultmatches, b => {
      const mainQuery = b(sql<Money>`rawdata::NUMERIC(1000,5)`, cv.condition, cv.value);
      return addIndexedSelect(b, mainQuery, cv.condition, Array.isArray(cv.value) ? cv.value.map(v => v.toString()) : String(cv.value));
    });

    return {
      needaftercheck: false,
      query
    };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): Money {
    return new Money(entity_settings[settings_start].rawdata);
  }

  validateInput(value: Money, checker: ValueQueryChecker, attrPath: string) {
    if (this.attr.required && (!value || !Money.cmp(value, "0")) && !checker.importMode && (!checker.temp || attrPath))
      throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: Money): EncodedValue {
    return value ? { settings: { rawdata: String(value), attribute: this.attr.id } } : {};
  }

  isEqualValue(lhs: Money | string, rhs: Money | string): boolean {
    return Money.cmp(lhs, rhs) === 0;
  }

  exportValue(value: Money): string {
    return value.toString();
  }
  importValue(value: string | Money): Money {
    if (typeof value === "string")
      value = new Money(value);
    return value;
  }
}

/** Validate that a value is an AuthenticationSettings object (and not eg. an unconverted export) */
function validateAuthenticationSettings(value: AuthenticationSettings | null, checker: ValueQueryChecker, attrPath: string, tag: string): AuthenticationSettings | null {
  if (value !== null && !(value instanceof AuthenticationSettings))
    throw new Error(`Value for attribute ${checker.typeTag}.${attrPath}${tag} must be an AuthenticationSettings object`);
  return value;
}

function importAuthenticationSettings(value: AuthenticationSettings | ExportedAuthenticationSettings | null): AuthenticationSettings | null {
  return !value || value instanceof AuthenticationSettings ? value : AuthenticationSettings.import(value);
}

class WRDDBPasswordValue extends WRDAttributeUncomparableValueBase<
  AuthenticationSettings | null,
  AuthenticationSettings | null,
  AuthenticationSettings | null,
  ExportedAuthenticationSettings | null> {
  getDefaultValue(): null {
    return null;
  }

  isSet(value: AuthenticationSettings | null): boolean {
    return Boolean(value);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): AuthenticationSettings | null {
    return AuthenticationSettings.fromPasswordHash(entity_settings[settings_start].rawdata);
  }

  validateInput(value: AuthenticationSettings | null, checker: ValueQueryChecker, attrPath: string): AuthenticationSettings | null {
    return validateAuthenticationSettings(value, checker, attrPath, this.attr.tag);
  }

  importValue(value: AuthenticationSettings | ExportedAuthenticationSettings | null): AuthenticationSettings | null {
    return importAuthenticationSettings(value);
  }

  isEqualValue(lhs: AuthenticationSettings | null, rhs: AuthenticationSettings | null): boolean {
    return isSameValue(this.exportValue(lhs), this.exportValue(rhs));
  }

  exportValue(value: AuthenticationSettings | null): ExportedAuthenticationSettings | null {
    return value?.export() ?? null;
  }

  encodeValue(value: AuthenticationSettings | null): AwaitableEncodedValue {
    // For now this may also save us from having to port the Password->AuthenticationSetting migration from HS to TS. Would be nice to leave that all behind in HS
    throw new Error(`Writing password values is not supported in the TypeScript API - the schema needs to switch to AuthenticationSettings`);
  }
}

class WRDDBAddressValue<Required extends boolean> extends WRDAttributeUncomparableValueBase<
  AddressValue | NullIfNotRequired<Required>,
  AddressValue | null,
  AddressValue | NullIfNotRequired<Required>,
  AddressValue | NullIfNotRequired<Required>> {
  getDefaultValue(): AddressValue | null {
    return null;
  }

  isSet(value: AddressValue | null): boolean {
    return Boolean(value);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, links: EntitySettingsWHFSLinkRec[], cc: number): AddressValue | NullIfNotRequired<Required> {
    const data = this.decodeAsStringWithOverflow(entity_settings, settings_start, settings_limit);
    const parsed = JSON.parse(data) as AddressValue & { nr_detail: string };
    return { ...omit(parsed, ["nr_detail"]), houseNumber: parsed.nr_detail };
  }

  validateInput(value: AddressValue | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string): AddressValue | NullIfNotRequired<Required> {
    if (!value) {
      if (this.attr.required && !checker.importMode && (!checker.temp || attrPath))
        throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      return value;
    }
    if ("nr_detail" in value)
      throw new Error(`AddressValue should not contain nr_detail for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}, use houseNumber instead`);
    if ("housenumber" in value)
      throw new Error(`AddressValue should not contain housenumber for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}, use houseNumber instead (did you route the address value through HareScript?)`);
    if (value.country?.length !== 2)
      throw new Error(`The field 'country' is required in an address for attribute ${checker.typeTag}.${attrPath}${this.attr.tag} and must be a 2 character code`);
    if (value.country !== toCLocaleUppercase(value.country))
      throw new Error(`The field 'country' must be uppercase for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: AddressValue | NullIfNotRequired<Required>): AwaitableEncodedValue {
    return this.encodeAsStringWithOverflowWrapped(value ? JSON.stringify({ ...omit(value, ["houseNumber"]), nr_detail: value.houseNumber }) : '');
  }
}

class WRDDBAuthenticationSettingsValue extends WRDAttributeUncomparableValueBase<
  AuthenticationSettings | null,
  AuthenticationSettings | null,
  AuthenticationSettings | null,
  ExportedAuthenticationSettings | null
> {
  getDefaultValue(): null {
    return null;
  }

  isSet(value: AuthenticationSettings | null): boolean {
    return Boolean(value);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): AuthenticationSettings | null {
    const data = this.decodeAsStringWithOverflow(entity_settings, settings_start, settings_limit);
    return data.startsWith("hson:") ? AuthenticationSettings.fromHSON(data) : AuthenticationSettings.fromPasswordHash(data);
  }

  validateInput(value: AuthenticationSettings | null, checker: ValueQueryChecker, attrPath: string): AuthenticationSettings | null {
    return validateAuthenticationSettings(value, checker, attrPath, this.attr.tag);
  }

  importValue(value: AuthenticationSettings | ExportedAuthenticationSettings | null): AuthenticationSettings | null {
    return importAuthenticationSettings(value);
  }

  isEqualValue(lhs: AuthenticationSettings | null, rhs: AuthenticationSettings | null): boolean {
    return isSameValue(this.exportValue(lhs), this.exportValue(rhs));
  }

  exportValue(value: AuthenticationSettings | null): ExportedAuthenticationSettings | null {
    return value?.export() ?? null;
  }

  encodeValue(value: AuthenticationSettings | null): AwaitableEncodedValue {
    return this.encodeAsStringWithOverflowWrapped(value ? value.toHSON() : '');
  }
}

type GetEnumArrayAllowedValues<Options extends { allowedValues: string }> = Options extends { allowedValues: infer V } ? V : never;

/// Map for all attribute types that have no options
type SimpleTypeMap<Required extends boolean> = {
  [WRDBaseAttributeTypeId.Base_Integer]: WRDDBIntegerValue<true>;
  [WRDBaseAttributeTypeId.Base_Guid]: WRDDBBaseGuidValue;
  [WRDBaseAttributeTypeId.Base_Tag]: WRDDBBaseStringValue;
  [WRDBaseAttributeTypeId.Base_CreationLimitDate]: WRDDBBaseCreationLimitDateValue<true>;
  [WRDBaseAttributeTypeId.Base_ModificationDate]: WRDDBBaseModificationDateValue<true>;
  [WRDBaseAttributeTypeId.Base_Date]: WRDDBDateValue<false, true>;
  [WRDBaseAttributeTypeId.Base_GeneratedString]: WRDDBStringValue;
  [WRDBaseAttributeTypeId.Base_NameString]: WRDDBBaseStringValue;
  [WRDBaseAttributeTypeId.Base_Domain]: WRDDBBaseDomainValue<Required, string>;
  [WRDBaseAttributeTypeId.Base_Gender]: WRDDBBaseGenderValue;
  [WRDBaseAttributeTypeId.Base_Id]: WRDDBBaseDomainValue<true, number>;
  [WRDBaseAttributeTypeId.Base_Type]: WRDDBBaseTypeValue;
  [WRDBaseAttributeTypeId.Base_Legacy_CreationLimitDate]: WRDDBBaseCreationLimitDateValue<false>;
  [WRDBaseAttributeTypeId.Base_Legacy_ModificationDate]: WRDDBBaseModificationDateValue<false>;
  [WRDBaseAttributeTypeId.Base_Legacy_Date]: WRDDBDateValue<false, false>;

  [WRDBaseAttributeTypeId.Modern_Date]: WRDDBDateValue<Required, true>;
  [WRDBaseAttributeTypeId.Modern_DateTime]: WRDDBDateTimeValue<Required, true>;
  [WRDBaseAttributeTypeId.Modern_Time]: WRDDBTimeValue<Required, true>;

  [WRDAttributeTypeId.String]: WRDDBStringValue;
  [WRDAttributeTypeId.Email]: WRDDBEmailValue;
  [WRDAttributeTypeId.Telephone]: WRDDBStringValue;
  [WRDAttributeTypeId.URL]: WRDDBUrlValue;
  [WRDAttributeTypeId.Boolean]: WRDDBBooleanValue;
  [WRDAttributeTypeId.Integer]: WRDDBIntegerValue;
  [WRDAttributeTypeId.Date]: WRDDBDateValue<Required, false>;
  [WRDAttributeTypeId.DateTime]: WRDDBDateTimeValue<Required, false>;
  [WRDAttributeTypeId.Domain]: WRDDBDomainValue<Required>;
  [WRDAttributeTypeId.DomainArray]: WRDDBDomainArrayValue;
  [WRDAttributeTypeId.Address]: WRDDBAddressValue<Required>;
  [WRDAttributeTypeId.Password]: WRDDBPasswordValue;
  [WRDAttributeTypeId.Image]: WRDDBImageValue<Required>;
  [WRDAttributeTypeId.File]: WRDDBFileValue<Required>;
  [WRDAttributeTypeId.Money]: WRDDBMoneyValue;
  [WRDAttributeTypeId.RichTextDocument]: WRDDBRichDocumentValue;
  [WRDAttributeTypeId.Integer64]: WRDDBInteger64Value;
  [WRDAttributeTypeId.Instance]: WRDDBInstanceValue;
  [WRDAttributeTypeId.IntExtLink]: WRDDBWHFSIntextlinkValue;
  [WRDAttributeTypeId.HSON]: WRDDBRecordValue;
  [WRDAttributeTypeId.PaymentProvider]: WRDDBPaymentProviderValue<Required>;
  [WRDAttributeTypeId.Payment]: WRDDBPaymentValue<Required>;
  [WRDAttributeTypeId.AuthenticationSettings]: WRDDBAuthenticationSettingsValue;
  [WRDAttributeTypeId.WHFSRef]: WRDDBWHFSLinkValue;
  [WRDAttributeTypeId.Time]: WRDDBTimeValue<Required, false>;
};

/** Returns the accessor for a WRDAttr record
 * @typeParam T - WRDAttr type
 * @returns Accessor (extends WRDAttributeValueBase)
 */
export type AccessorType<T extends WRDAttrBase> = T["__attrtype"] extends keyof SimpleTypeMap<T["__required"]>
  ? SimpleTypeMap<T["__required"]>[T["__attrtype"]]
  : (T extends { __attrtype: typeof WRDAttributeTypeId.Enum }
    ? WRDDBEnumValue<T["__options"], T["__required"]>
    : (T extends { __attrtype: typeof WRDAttributeTypeId.EnumArray }
      ? WRDDBEnumArrayValue<T["__options"]>
      : (T extends { __attrtype: typeof WRDAttributeTypeId.DeprecatedStatusRecord }
        ? WRDDBStatusRecordValue<T["__options"], T["__required"]>
        : (T extends { __attrtype: typeof WRDAttributeTypeId.Array }
          ? WRDDBArrayValue<T["__options"]["members"]>
          : (T extends { __attrtype: typeof WRDAttributeTypeId.JSON }
            ? WRDDBJSONValue<T["__required"], T["__options"]["type"]>
            : never)))));


export function getAccessor<T extends WRDAttrBase>(
  type: AnyWRDType,
  attrinfo: AttrRec & { attributetype: T["__attrtype"]; required: T["__required"] },
  parentAttrMap: Map<number | null, AttrRec[]>,
): AccessorType<T> {
  //hmm.. if we're going to 'as AccessorType<T>' everything we don't need to pass as much type parameters (eg T["__required]) as we're doing now
  switch (attrinfo.attributetype) {
    case WRDBaseAttributeTypeId.Base_Integer: return new WRDDBBaseIntegerValue(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Guid: return new WRDDBBaseGuidValue(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Tag: return new WRDDBBaseStringValue(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_CreationLimitDate: return new WRDDBBaseCreationLimitDateValue<true>(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_ModificationDate: return new WRDDBBaseModificationDateValue(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Date: return new WRDDBBaseDateValue<true>(type, attrinfo) as AccessorType<T>;
    //'as unknown' was needed after implementing the last missing type due to insufficient overlap
    case WRDBaseAttributeTypeId.Base_GeneratedString: return new WRDDBBaseGeneratedStringValue(type, attrinfo) as unknown as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_NameString: return new WRDDBBaseStringValue(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Domain: return new WRDDBBaseDomainValue<T["__required"], string>(type, attrinfo, true) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Gender: return new WRDDBBaseGenderValue(type, attrinfo) as AccessorType<T>; // WRDDBBaseGenderValue
    case WRDBaseAttributeTypeId.Base_Id: return new WRDDBBaseDomainValue<true, number>(type, attrinfo, false) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Type: return new WRDDBBaseTypeValue(type, attrinfo) as AccessorType<T>;

    case WRDBaseAttributeTypeId.Base_Legacy_CreationLimitDate: return new WRDDBBaseCreationLimitDateValue<false>(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Legacy_ModificationDate: return new WRDDBBaseModificationDateValue<false>(type, attrinfo) as AccessorType<T>;
    case WRDBaseAttributeTypeId.Base_Legacy_Date: return new WRDDBBaseDateValue<false>(type, attrinfo) as AccessorType<T>;

    case WRDAttributeTypeId.String: return new WRDDBStringValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Email: return new WRDDBEmailValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Telephone: return new WRDDBStringValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.URL: return new WRDDBUrlValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Boolean: return new WRDDBBooleanValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Integer: return new WRDDBIntegerValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Time: return new WRDDBTimeValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Date: return new WRDDBDateValue<T["__required"], false>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.DateTime: return new WRDDBDateTimeValue<T["__required"], false>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Domain: return new WRDDBDomainValue<T["__required"]>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.DomainArray: return new WRDDBDomainArrayValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Address: return new WRDDBAddressValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Password: return new WRDDBPasswordValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Image: return new WRDDBImageValue<T["__required"]>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.File: return new WRDDBFileValue<T["__required"]>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Money: return new WRDDBMoneyValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.RichTextDocument: return new WRDDBRichDocumentValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Integer64: return new WRDDBInteger64Value(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Instance: return new WRDDBInstanceValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.IntExtLink: return new WRDDBWHFSIntextlinkValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.HSON: return new WRDDBRecordValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.PaymentProvider: return new WRDDBPaymentProviderValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Payment: return new WRDDBPaymentValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.AuthenticationSettings: return new WRDDBAuthenticationSettingsValue(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.WHFSRef: return new WRDDBWHFSLinkValue(type, attrinfo) as AccessorType<T>;

    case WRDAttributeTypeId.Enum: return new WRDDBEnumValue<{ allowedValues: (T["__options"] & { allowedValues: string })["allowedValues"] }, T["__required"]>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.EnumArray: return new WRDDBEnumArrayValue<{ allowedValues: (T["__options"] & { allowedValues: string })["allowedValues"] }>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.Array: return new WRDDBArrayValue<(T["__options"] & { members: Record<string, SimpleWRDAttributeType | WRDAttrBase> })["members"]>(type, attrinfo, parentAttrMap) as AccessorType<T>;
    case WRDAttributeTypeId.JSON: return new WRDDBJSONValue<T["__required"], (T["__options"] & { type: object })["type"]>(type, attrinfo) as AccessorType<T>;
    case WRDAttributeTypeId.DeprecatedStatusRecord: return new WRDDBStatusRecordValue<T["__options"] & { allowedValues: string; type: object }, T["__required"]>(type, attrinfo) as AccessorType<T>;
  }
  throw new Error(`Unhandled attribute type ${getWRDAttributeTypeName(attrinfo.attributetype)}`);
}
