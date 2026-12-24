import { compare, isDate, isMoney, isTemporalInstant, isTemporalPlainDate, isTemporalPlainDateTime, isTemporalPlainTime, isTemporalZonedDateTime, stringify, type ComparableType, type MaybePromise } from "@webhare/std";
import { baseAttrCells, type AllowedFilterConditions } from "./types";
import type { AttrRec, EntityPartialRec, EntitySettingsRec, EntitySettingsWHFSLinkRec } from "./db";
import type { AnyWRDType } from "./schema";
import type { Expression, ExpressionBuilder, SelectQueryBuilder, SqlBool } from "kysely";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import type { AwaitableEncodedValue, EncodedSetting } from "./accessors";
import type { ExportOptions, ImportOptions } from "@webhare/services/src/descriptor";
import type { ValueQueryChecker } from "./checker";
import { WebHareBlob } from "@webhare/services/src/webhareblob";
import { uploadBlob } from "@webhare/whdb/src/impl";

/** Can stringify (with `typed: true`) fully represent this value? True for plain objects and arrays and for the types
 * it encodes itself. Class instances that keep their data in private fields stringify to the same string for any value */
function isStringifiable(value: unknown): boolean {
  if (typeof value !== "object" || value === null)
    return true;
  if (Array.isArray(value))
    return value.every(isStringifiable);
  if (isDate(value) || isMoney(value) || isTemporalInstant(value) || isTemporalPlainDate(value) || isTemporalPlainDateTime(value) || isTemporalPlainTime(value) || isTemporalZonedDateTime(value))
    return true;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Object.values(value).every(isStringifiable);
}

/** Compare two values by their serialization. Values that can't be serialized faithfully (class instances that keep
 * their data private) are considered different, so a caller that skips a write for equal values never skips a change */
export function isSameValue(lhs: unknown, rhs: unknown): boolean {
  if (lhs === rhs)
    return true;
  if (typeof lhs !== "object" || typeof rhs !== "object" || lhs === null || rhs === null)
    return false;
  if (!isStringifiable(lhs) || !isStringifiable(rhs))
    return false;
  return stringify(lhs, { stable: true, typed: true }) === stringify(rhs, { stable: true, typed: true });
}

/** Response type for addToQuery. Null to signal the added condition is always false
 * @typeParam O - Kysely selection map for wrd.entities (third parameter for `SelectQueryBuilder<PlatformDB, "wrd.entities", O>`)
 */
export type AddToQueryResponse<O> = {
  needaftercheck: boolean;
  query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>;
} | null;

type SettingsSelectBuilder = SelectQueryBuilder<PlatformDB, "wrd.entities" | "wrd.entity_settings", { id: number }>;
export type SettingsExpressionBuilder = ExpressionBuilder<PlatformDB, "wrd.entities" | "wrd.entity_settings">;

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
export function addQueryFilter2<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, attr: number, defaultmatches: boolean, builder?: (b: SettingsExpressionBuilder) => Expression<SqlBool>): SelectQueryBuilder<PlatformDB, "wrd.entities", O> {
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

/** Compare values */
export function cmp<T extends ComparableType>(a: T, condition: "=" | ">=" | ">" | "!=" | "<" | "<=", b: T) {
  const cmpres = compare(a, b);
  switch (condition) {
    case "=": return cmpres === 0;
    case ">=": return cmpres >= 0;
    case "<=": return cmpres <= 0;
    case "<": return cmpres < 0;
    case ">": return cmpres > 0;
    case "!=": return cmpres !== 0;
  }
}

export function matchesValueWithCmp<
  V extends ComparableType,
  C extends ({ condition: "=" | ">=" | ">" | "!=" | "<" | "<="; value: V } | { condition: "in"; value: readonly V[] })>(value: V, cv: C): boolean {
  if (cv.condition === "in")
    return cv.value.some(v => cmp(value, '=', v));

  return cmp(value, cv.condition, cv.value);
}

export function getAttrBaseCells<T extends keyof typeof baseAttrCells>(tag: string, allowedTypes: readonly T[]): typeof baseAttrCells[T] {
  if (!allowedTypes.includes(tag as T))
    throw new Error(`Unhandled base attribute ${JSON.stringify(tag)}`);
  return baseAttrCells[tag as T];
}


/** Base for an attribute accessor
 * @typeParam In - Type for allowed values for insert and update
 * @typeParam Out - Type returned by queries
 * @typeParam Default - Output type plus default type (output may not include the default value for eg required domains, where `null` is the default)
 */
export abstract class WRDAttributeValueBase<In, Default, Out extends Default, ExportOut, C extends { condition: AllowedFilterConditions; value: unknown }> {
  attr: AttrRec;
  type: AnyWRDType;

  constructor(type: AnyWRDType, attr: AttrRec) {
    this.type = type;
    this.attr = attr;
  }

  /** Returns the default value for a value with no settings
   *  @returns Default value for this type
   */
  abstract getDefaultValue(): Default;

  /** Returns true if the value is not the default value
   * @param value - Value to check
   * @returns true if the value is not the default value
   */
  abstract isSet(value: Default): boolean;

  /** Checks if a filter (condition + value) is allowed for this attribute. Throws if not.
   * @param condition - Condition type
   * @param value - Condition value
   */
  abstract checkFilter({ condition, value }: C): void;

  /** Checks if a value matches a filter
   * @param value - Value to check
   * @param cv - Condition and value
   * @returns true if the value matches
   */
  abstract matchesValue(value: Default, cv: C): boolean;

  /** Try to add wheres to the database query on wrd.entities to filter out non-matches for this filter
   * @typeParam O - Output map for the database query
   * @param query - Database query
   * @param cv - Condition and value to compare with
   * @returns Whether after-filtering is necessary and updated query
   */
  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: C): AddToQueryResponse<O> {
    return { needaftercheck: true, query };
  }

  /** Returns true all the values in a filter match the default value
   * @param cv - Condition+value to check
   * @returns true if all values match the default value
   */
  containsOnlyDefaultValues<CE extends C>(cv: CE): boolean {
    const defaultvalue = this.getDefaultValue();
    if (Array.isArray(cv.value)) {
      for (const value of cv.value) {
        const newcv = { condition: "=", value };
        if (!this.matchesValue(defaultvalue, newcv as C))
          return false;
      }
      return true;
    } else if (cv.condition === "=")
      return this.matchesValue(defaultvalue, cv);
    else
      throw new Error(`Cannot handle condition ${cv.condition} in containsOnlyDefaultValues`);
  }

  /** Given a list of entity settings, extract the return value for a field
   * @param entity_settings - List of entity settings
   * @param settings_start - Position where settings for this attribute start
   * @param settings_limit - Limit of setting for this attribute, is always greater than settings_start
   * @param links - Entity settings whfs links, sorted on id
   * @param cc - Creationdate unified cache validator
   */
  abstract getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, links: EntitySettingsWHFSLinkRec[], cc: number): Out | Promise<Out>;

  /** Given a list of entity settings, extract the return value for a field
   * @param entity_settings - List of entity settings
   * @param settings_start - Position where settings for this attribute start
   * @param settings_limit - Limit of setting for this attribute, may be the same as settings_start
   * @param row - Entity record
   * @param links - Entity settings whfs links, sorted on id
   * @param cc - Creationdate unified cache validator
   * @returns The parsed value. The return type of this function is used to determine the selection output type for a attribute.
   */
  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, row: EntityPartialRec, links: EntitySettingsWHFSLinkRec[], cc: number): Out | Promise<Out> {
    if (settings_limit <= settings_start)
      return this.getDefaultValue() as Out; // Cast is needed because for required fields, Out may not extend Default.
    else
      return this.getFromRecord(entity_settings, settings_start, settings_limit, links, cc);
  }

  /** Preprocess (load) exportable values to be importable
   */
  importValue(value: ExportOut | In, importOptions?: ImportOptions): MaybePromise<In> {
    return value as unknown as In;
  }

  /** Convert the returned value to its exportable version
   */
  exportValue(value: Out, exportOptions?: ExportOptions): ExportOut | Promise<ExportOut> {
    return value as unknown as ExportOut;
  }

  /** Compare two values and return whether they're equal. The values must be values as returned by importValue or
   * read from the database: this function doesn't import them, so eg. a domain value must be an id, not a GUID.
   * Returns a promise only for types that can only be compared asynchronously.
   */
  isEqualValue(lhs: In | Out, rhs: In | Out): MaybePromise<boolean> {
    return isSameValue(lhs, rhs);
  }

  /** Check the contents of a value used to insert or update a value
   * @param value - The value to check. The type of this value is used to determine which type is accepted in an insert or update.
   * @returns The (possibly modified) input value
   */
  abstract validateInput(value: In, checker: ValueQueryChecker, attrPath: string): In;

  /** Returns the list of attributes that need to be fetched */
  getAttrIds(): number | number[] {
    return this.attr.id || [];
  }

  getAttrBaseCells(): null | keyof EntityPartialRec | ReadonlyArray<keyof EntityPartialRec> {
    return null;
  }

  abstract encodeValue(value: In | null): AwaitableEncodedValue; //explicitly add | null so derived classes have to handle it

  protected decodeAsStringWithOverflow(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): string {
    if (entity_settings[settings_start].rawdata)
      return entity_settings[settings_start].rawdata;
    const buf = entity_settings[settings_start].blobdata?.__getAsSyncUInt8Array();
    return buf ? Buffer.from(buf).toString() : "";
  }

  protected encodeAsStringWithOverflow(rawdata: string): undefined | EncodedSetting | Promise<EncodedSetting[]> {
    if (!rawdata)
      return undefined;
    if (Buffer.byteLength(rawdata) <= 4096)
      return { rawdata, attribute: this.attr.id };

    return (async (): Promise<EncodedSetting[]> => {
      const blobdata = WebHareBlob.from(rawdata);
      await uploadBlob(blobdata);
      return [{ blobdata, attribute: this.attr.id }];
    })();
  }

  protected encodeAsStringWithOverflowWrapped(rawdata: string): AwaitableEncodedValue {
    const data = this.encodeAsStringWithOverflow(rawdata);
    return data ? { settings: data } : {};
  }
}
