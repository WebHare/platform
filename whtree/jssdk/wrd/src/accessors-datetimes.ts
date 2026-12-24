import type { PlatformDB } from "@mod-platform/generated/db/platform";
import type { EncodedValue, NullIfNotRequired } from "./accessors";
import type { EntityPartialRec, EntitySettingsRec } from "./db";
import type { ValueQueryChecker } from "./checker";
import { sql, type SelectQueryBuilder } from "kysely";
import { addQueryFilter2, cmp, getAttrBaseCells, matchesValueWithCmp, WRDAttributeValueBase, type AddToQueryResponse } from "./accessors-support";
import { dateToParts, defaultDateTime, makeDateFromParts, maxDateTime, maxDateTimeTotalMsecs } from "@webhare/hscompat/src/datetime";
import { isDate, isTemporalInstant, isTemporalPlainDate, isTemporalPlainTime } from "@webhare/std";

type WRDDBDateConditions<ModernSchema extends boolean> = {
  condition: "=" | "!="; value: (ModernSchema extends true ? Temporal.PlainDate : Date) | null;
} | {
  condition: ">=" | "<=" | "<" | ">"; value: ModernSchema extends true ? Temporal.PlainDate : Date;
} | {
  condition: "in"; value: ReadonlyArray<(ModernSchema extends true ? Temporal.PlainDate : Date) | null>;
};

type WRDDBTimeConditions<ModernSchema extends boolean> = {
  condition: "=" | "!="; value: (ModernSchema extends true ? Temporal.PlainTime : number) | null;
} | {
  condition: ">=" | "<=" | "<" | ">"; value: ModernSchema extends true ? Temporal.PlainTime : number;
} | {
  condition: "in"; value: ReadonlyArray<(ModernSchema extends true ? Temporal.PlainTime : number) | null>;
};

type DateRangeBound = Date | Temporal.Instant | Temporal.PlainDate;

/** Get the day count of a date(time), as used in wrd.entity_settings.rawdata */
function getDayCount(value: DateRangeBound): number {
  /* dateToParts returns day 0 for everything before the year 1, but throws on the earliest PlainDate (-271821-04-19) as its
     midnight in UTC is not a valid Instant */
  if (isTemporalPlainDate(value) && Temporal.PlainDate.compare(value, "0001-01-01") < 0)
    return 0;
  return dateToParts(value).days;
}

/** Get the bounds for looking up a range of date(time)s in the index on wrd.entity_settings.rawdata
 * @param lower - Lower bound of the range
 * @param upper - Upper bound of the range
 * @returns The first matching and the first non-matching value of the index expression, or null if the index can't be used for this range
 */
export function getDateRangeIndexBounds(lower: DateRangeBound, upper: DateRangeBound): { first: string; limit: string } | null {
  /* Dates are stored as text: '<days>' for a date and '<days>,<msecs>' for a datetime. Text only sorts like the day count
     for day counts with the same number of digits, so we need both bounds (every value between them then has that number
     of digits too) and can't optimize a range with just one bound: a date in the year 9999 has more digits than today, and
     sorts before it. We only support 6 digits: the years 274 - 2738 */
  const first = getDayCount(lower), limit = getDayCount(upper) + 1;
  if (first < 100000 || limit > 999999 || first >= limit)
    return null;
  return { first: first.toString(), limit: limit.toString() };
}

/** Limit a query to the entities whose date(time) attribute may be in a range, using the index on the values. The match is
 * day-granular (and may match values outside the range), so the conditions themselves still have to be checked afterwards.
 */
function addDateRangeToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, attr: number, lower: DateRangeBound, upper: DateRangeBound): SelectQueryBuilder<PlatformDB, "wrd.entities", O> {
  const bounds = getDateRangeIndexBounds(lower, upper);
  if (!bounds)
    return query;

  // The expression must be exactly that of the index entity_settings_wh_attr_rawdata
  return addQueryFilter2(query, attr, false, b => b.and([
    b(sql<string>`upper(left("rawdata", 264))`, ">=", bounds.first),
    b(sql<string>`upper(left("rawdata", 264))`, "<", bounds.limit)
  ]));
}

/** Get the bounds for looking up all date(time)s on the day of a value in the index on wrd.entity_settings.rawdata
 * @param value - Value to look up, null for the stored values that are read as null
 * @returns The first matching and the first non-matching value of the index expression
 */
export function getDateValueIndexBounds(value: DateRangeBound | null): { first: string; limit: string } {
  /* Matches '<days>' and '<days>,<msecs>'. Dates may have been stored in both forms, so we can't look up the exact text.
     <msecs> is at most 86399999, so it sorts before 99999999, also as text and in any collation (a limit like '<days>-'
     would only work in the C collation, others may sort '-' before ','). A stored maxDateTime is read as null */
  const days = value ? getDayCount(value).toString() : "2147483647";
  return { first: days, limit: days + ",99999999" };
}

/** Look up at most this many different days in the index. Every day adds its own range to the query, and Kysely's recursion
 * overflows the stack with a few thousand of them */
const maxIndexedDays = 100;

/** Limit a query to the entities whose date(time) attribute may have one of the values, using the index on the values. The
 * match is day-granular, so the condition itself still has to be checked afterwards.
 * @param values - Values to match. null matches the entities without a value
 */
function addDateValuesToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, attr: number, values: ReadonlyArray<DateRangeBound | null>): SelectQueryBuilder<PlatformDB, "wrd.entities", O> {
  // Datetimes often share a day: look up every day just once
  const bounds = [...new Map(values.map(value => getDateValueIndexBounds(value)).map(bound => [bound.first, bound])).values()];
  if (bounds.length > maxIndexedDays)
    return query;

  // The expression must be exactly that of the index entity_settings_wh_attr_rawdata
  return addQueryFilter2(query, attr, values.includes(null), b => b.or(bounds.map(({ first, limit }) => b.and([
    b(sql<string>`upper(left("rawdata", 264))`, ">=", first),
    b(sql<string>`upper(left("rawdata", 264))`, "<", limit)
  ]))));
}

/** Add the conditions for a filter on a date(time) attribute that the database can (partially) check */
function addDateFilterToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, attr: number, cv: { condition: string; value: unknown }): AddToQueryResponse<O> {
  if (cv.condition === "in") {
    const values = cv.value as ReadonlyArray<DateRangeBound | null>;
    if (!values.length)
      return null; // no results!
    query = addDateValuesToQuery(query, attr, values);
  } else if (cv.condition === "=") {
    query = addDateValuesToQuery(query, attr, [cv.value as DateRangeBound | null]);
  } else if (cv.condition === "!=" && cv.value === null) { // has any value. '!=' a value matches (nearly) everything, so there's nothing to gain there
    query = addQueryFilter2(query, attr, false);
  }
  // Ranges need both bounds, see addRangeToQuery
  return { needaftercheck: true, query };
}

function isValidDate(value: unknown): value is Date {
  return isDate(value) && !isNaN(value.getTime());
}

/** Verify the type of the values in a filter on a date(time) attribute. The comparison itself also throws on a wrong type, but only
 * sees the entities that the database conditions left over, so without this check a wrong type could silently match nothing.
 * Only null means 'no value': undefined is refused too
 */
function checkDateFilterValues(cv: { condition: string; value: unknown }, fullTag: string, expect: string, isValid: (value: unknown) => boolean) {
  for (const value of cv.condition === "in" ? cv.value as readonly unknown[] : [cv.value])
    if (value !== null && !isValid(value))
      throw new Error(`Invalid value in filter on attribute '${fullTag}', expected ${expect} or null`);
}

/* Base for date validation.
   Note that with dates ... accepting Date (or HS DATETIME) is pretty dangerous as Date objects may also have a time and unexpected things
   may happen with non-midnight dates. So we don't accept any form of Date with 'modern' WRD integrations

   For datetime values it's not such a problem to allow mixing Date & Temporal.Instant
   */

abstract class WRDDBPlainDateValueBase<Required extends boolean, ModernSchema extends boolean> extends WRDAttributeValueBase<
  (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>,
  (ModernSchema extends true ? Temporal.PlainDate : Date) | null,
  (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>,
  string | NullIfNotRequired<Required>,
  WRDDBDateConditions<ModernSchema>
> {
  getDefaultValue(): null { return null; }
  isSet(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | null) { return Boolean(value); }

  matchesValue(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | null, cv: WRDDBDateConditions<ModernSchema>): boolean {
    return matchesValueWithCmp(value, cv);
  }

  exportValue(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>): string | NullIfNotRequired<Required> {
    if (value === null)
      return null as unknown as string; //pretend it's all right, we shouldn't receive a null anyway if Required was set

    if (isDate(value)) {
      return value.toISOString().substring(0, 10); //only return the Date part "2004-01-01"
    } else {
      return value.toString(); // Temporal.PlainDate to string
    }
  }

  importValue(value: string | (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>): (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required> {
    type RetVal = (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>;
    if (typeof value === "string") {
      try {
        if (this.type.legacySchema)
          return new Date(Temporal.PlainDate.from(value).toZonedDateTime("UTC").epochMilliseconds) as RetVal; //Temporal parser actually limits itselfs to dates
        else
          return Temporal.PlainDate.from(value) as RetVal;
      } catch (e) {
        throw new Error(`Invalid value ${JSON.stringify(value)} for date attribute ${this.attr.fullTag}`);
      }
    }
    return value;
  }
}

export class WRDDBDateValue<Required extends boolean, ModernSchema extends boolean> extends WRDDBPlainDateValueBase<Required, ModernSchema> {
  checkFilter(cv: WRDDBDateConditions<ModernSchema>) {
    checkDateFilterValues(cv, this.attr.fullTag, this.type.legacySchema ? "Date" : "Temporal.PlainDate", value => this.type.legacySchema ? isValidDate(value) : isTemporalPlainDate(value));
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDateConditions<ModernSchema>): AddToQueryResponse<O> {
    return addDateFilterToQuery(query, this.attr.id, cv);
  }

  /** Limit a query to the entities that may match both a lower bound (`>` or `>=`) and an upper bound (`<` or `<=`) on this attribute */
  addRangeToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, lower: Temporal.PlainDate | Date, upper: Temporal.PlainDate | Date): SelectQueryBuilder<PlatformDB, "wrd.entities", O> {
    return addDateRangeToQuery(query, this.attr.id, lower, upper);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required> {
    type RetVal = (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>;
    const parts = entity_settings[settings_start].rawdata.split(",");
    if (Number(parts[0]) >= 2147483647)
      return null as NullIfNotRequired<Required>; // invalid date, return null
    const dt = makeDateFromParts(Number(parts[0]), 0);
    if (!this.type.legacySchema)
      return dt.toTemporalInstant().toZonedDateTimeISO("UTC").toPlainDate() as RetVal;
    else
      return dt as RetVal;
  }

  validateInput(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string) {
    if (value === null) {
      if (this.attr.required && !checker.importMode && (!checker.temp || attrPath))
        throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      return value;
    }

    if (this.type.legacySchema) {
      if (!isDate(value) || isNaN(value.getTime()))
        throw new Error(`Invalid date value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      if (value.getTime() <= defaultDateTime.getTime() || value.getTime() >= maxDateTimeTotalMsecs)
        throw new Error(`Not allowed use defaultDateTime of maxDateTime for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    } else {
      if (!isTemporalPlainDate(value))
        throw new Error(`Invalid date value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    }
    return value;
  }

  encodeValue(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | NullIfNotRequired<Required>): EncodedValue {
    if (!value)
      return {};
    const asDate = isTemporalPlainDate(value) ? new Date(value.toZonedDateTime("UTC").epochMilliseconds) : value;
    const parts = dateToParts(asDate);
    return { settings: { rawdata: parts.days.toString(), attribute: this.attr.id } };
  }
}

export class WRDDBBaseDateValue<ModernSchema extends boolean> extends WRDDBPlainDateValueBase<false, ModernSchema> {
  validateFilterInput(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | null) {
    if (value && isDate(value) && (value.getTime() <= defaultDateTime.getTime() || value.getTime() >= maxDateTimeTotalMsecs))
      throw new Error(`Not allowed to use defaultDateTime or maxDateTime, use null`);
  }
  checkFilter(cv: WRDDBDateConditions<ModernSchema>) {
    if (cv.condition === "in")
      cv.value.forEach(v => this.validateFilterInput(v));
    else
      this.validateFilterInput(cv.value);
  }
  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDateConditions<ModernSchema>): AddToQueryResponse<O> {
    let fieldname: "dateofbirth" | "dateofdeath";
    if (this.attr.tag === "wrdDateOfBirth")
      fieldname = "dateofbirth";
    else if (this.attr.tag === "wrdDateOfDeath")
      fieldname = "dateofdeath";
    else
      throw new Error(`Unhandled base string attribute ${JSON.stringify(this.attr.tag)}`);

    const asDateCv: WRDDBDateConditions<false> =
      cv.condition === "in"
        ? { condition: "in", value: (cv.value.map(v => v ? isDate(v) ? v : new Date(v.toZonedDateTime("UTC").epochMilliseconds) : defaultDateTime)) }
        : { condition: cv.condition, value: (cv.value ? isDate(cv.value) ? cv.value : new Date(cv.value.toZonedDateTime("UTC").epochMilliseconds) : defaultDateTime) };

    if (asDateCv.condition === "in" && !asDateCv.value.length)
      return null; // no results!

    query = query.where(fieldname, asDateCv.condition, asDateCv.value);
    return { needaftercheck: false, query };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): null {
    throw new Error(`not used`);
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityrec: EntityPartialRec): (ModernSchema extends true ? Temporal.PlainDate : Date) | null {
    type RetVal = (ModernSchema extends true ? Temporal.PlainDate : Date) | null;
    let val: Date | undefined;
    if (this.attr.tag === "wrdDateOfBirth")
      val = entityrec.dateofbirth;
    else if (this.attr.tag === "wrdDateOfDeath")
      val = entityrec.dateofdeath;
    else
      throw new Error(`Unhandled base domain attribute ${JSON.stringify(this.attr.tag)}`);

    if (!val || val.getTime() <= defaultDateTime.getTime() || val.getTime() >= maxDateTimeTotalMsecs)
      return null;

    if (this.type.legacySchema)
      return val as RetVal;
    else
      return val.toTemporalInstant().toZonedDateTimeISO("UTC").toPlainDate() as RetVal;
  }

  validateInput(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | null, checker: ValueQueryChecker, attrPath: string) {
    if (value === null) {
      if (this.attr.required && !checker.importMode && (!checker.temp || attrPath))
        throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      return value;
    }

    //TODO the wrdDateOfXX checks are probably incorrect for positive time zones that already passed midnight before UTC did
    if (this.type.legacySchema) {
      if (!isDate(value) || isNaN(value.getTime()))
        throw new Error(`Invalid date value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      if (value.getTime() <= defaultDateTime.getTime() || value.getTime() >= maxDateTimeTotalMsecs)
        throw new Error(`Not allowed use defaultDateTime of maxDateTime, use null for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      if (["wrdDateOfDeath", "wrdDateOfBirth"].includes(this.attr.tag) && value.getTime() > Date.now() && !checker.importMode)
        throw new Error(`Provided '${this.attr.tag}' in the future for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    } else {
      if (!isTemporalPlainDate(value))
        throw new Error(`Invalid date value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      if (["wrdDateOfDeath", "wrdDateOfBirth"].includes(this.attr.tag) && value.toZonedDateTime("UTC").epochMilliseconds > Date.now() && !checker.importMode)
        throw new Error(`Provided '${this.attr.tag}' in the future for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    }
    return value;
  }

  getAttrBaseCells(): keyof EntityPartialRec {
    return getAttrBaseCells(this.attr.tag, ["wrdDateOfBirth", "wrdDateOfDeath"]);
  }

  encodeValue(value: (ModernSchema extends true ? Temporal.PlainDate : Date) | null): EncodedValue {
    if (!value)
      return { entity: { [this.getAttrBaseCells()]: defaultDateTime } };

    const asDate = isTemporalPlainDate(value) ? new Date(value.toZonedDateTime("UTC").epochMilliseconds) : value;
    return { entity: { [this.getAttrBaseCells()]: asDate } };
  }
}

//////////////////////////////////////
//
// DATE and DATETIME support

// DATE and DATETIME shared
export type WRDDBDateTimeConditions<AllowInstants> = {
  condition: "=" | "!="; value: Date | (AllowInstants extends true ? Temporal.Instant : never) | null;
} | {
  condition: ">=" | "<=" | "<" | ">"; value: Date | (AllowInstants extends true ? Temporal.Instant : never);
} | {
  condition: "in"; value: ReadonlyArray<Date | (AllowInstants extends true ? Temporal.Instant : never) | null>;
};

abstract class WRDDBDateValueBase<Required extends boolean, ModernSchema extends boolean> extends WRDAttributeValueBase<
  Temporal.Instant | Date | NullIfNotRequired<Required>,
  Temporal.Instant | Date | null,
  (ModernSchema extends true ? Temporal.Instant : Date) | NullIfNotRequired<Required>,
  string | NullIfNotRequired<Required>,
  WRDDBDateTimeConditions<true>> {
  getDefaultValue(): null { return null; }
  isSet(value: Temporal.Instant | Date | null) { return Boolean(value); }
}

// Plain DATEs: type Date, field wrdDateOfBirth, wrdDateOfDeath

// DATETIMEs: type DateTime, field wrdCreationDate, wrdLimitDate, wrdModificationDate

abstract class WRDDBDateTimeValueBase<Required extends boolean, ModernSchema extends boolean> extends WRDDBDateValueBase<Required, ModernSchema> {
  /** importValue returns a Date, also for modern schemas that return a Temporal.Instant, so compare by time */
  isEqualValue(lhs: Temporal.Instant | Date | null, rhs: Temporal.Instant | Date | null): boolean {
    if (!lhs || !rhs)
      return lhs === rhs;
    const toEpochMilliseconds = (value: Temporal.Instant | Date) => isDate(value) ? value.getTime() : value.epochMilliseconds;
    return toEpochMilliseconds(lhs) === toEpochMilliseconds(rhs);
  }

  exportValue(value: Temporal.Instant | Date | NullIfNotRequired<Required>): string | NullIfNotRequired<Required> {
    if (value === null)
      return null as unknown as string; //pretend it's all right, we shouldn't receive a null anyway if Required was set

    let retval = "toISOString" in value ? value.toISOString() : value.toString();
    if (retval.endsWith(".000Z")) // remove milliseconds if they are 0
      retval = retval.substring(0, 19) + "Z";

    return retval;
  }

  importValue(value: string | Date | NullIfNotRequired<Required>): Date | NullIfNotRequired<Required> {
    if (typeof value === "string") {
      try {
        return new Date(Temporal.Instant.from(value).epochMilliseconds); //Temporal parser is much stricter (and thus safer) than new Date
      } catch (e) {
        throw new Error(`Invalid value ${JSON.stringify(value)} for datetime attribute ${this.attr.fullTag}`);
      }
    }
    return value;
  }

  protected asDateTimeCv(cv: WRDDBDateTimeConditions<true>): WRDDBDateTimeConditions<false> {
    return cv.condition === "in"
      ? { condition: "in", value: (cv.value.map(v => v ? isDate(v) ? v : new Date(v.epochMilliseconds) : defaultDateTime)) }
      : { condition: cv.condition, value: (cv.value ? isDate(cv.value) ? cv.value : new Date(cv.value.epochMilliseconds) : defaultDateTime) };
  }
}

export class WRDDBDateTimeValue<Required extends boolean, ModernSchema extends boolean> extends WRDDBDateTimeValueBase<Required, ModernSchema> {
  checkFilter(cv: WRDDBDateTimeConditions<true>) {
    checkDateFilterValues(cv, this.attr.fullTag, "Temporal.Instant or Date", value => isTemporalInstant(value) || isValidDate(value));
  }
  matchesValue(value: Temporal.Instant | Date | null, cv: WRDDBDateTimeConditions<true>): boolean {
    return matchesValueWithCmp(value, cv);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDateTimeConditions<true>): AddToQueryResponse<O> {
    return addDateFilterToQuery(query, this.attr.id, cv);
  }

  /** Limit a query to the entities that may match both a lower bound (`>` or `>=`) and an upper bound (`<` or `<=`) on this attribute */
  addRangeToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, lower: Temporal.Instant | Date, upper: Temporal.Instant | Date): SelectQueryBuilder<PlatformDB, "wrd.entities", O> {
    return addDateRangeToQuery(query, this.attr.id, lower, upper);
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): (ModernSchema extends true ? Temporal.Instant : Date) | NullIfNotRequired<Required> {
    const parts = entity_settings[settings_start].rawdata.split(",");
    if (Number(parts[0]) >= 2147483647)
      return null as (ModernSchema extends true ? Temporal.Instant : Date) | NullIfNotRequired<Required>;
    const dt = makeDateFromParts(Number(parts[0]), Number(parts[1]));
    return (this.type.legacySchema ? dt : Temporal.Instant.fromEpochMilliseconds(dt.getTime())) as (ModernSchema extends true ? Temporal.Instant : Date) | NullIfNotRequired<Required>;
  }

  validateInput(value: Date | Temporal.Instant | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string) {
    if (value === null) {
      if (this.attr.required && !checker.importMode && (!checker.temp || attrPath))
        throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      return value;
    }

    if (isTemporalInstant(value))
      return value;
    if (!isDate(value) || isNaN(value.getTime()))
      throw new Error(`Invalid date value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  encodeValue(value: Date | Temporal.Instant | NullIfNotRequired<Required>): EncodedValue {
    if (!value)
      return {};

    const asDate = isDate(value) ? value : new Date(value.epochMilliseconds);
    const parts = dateToParts(asDate);
    return { settings: { rawdata: `${parts.days.toString()},${parts.msecs.toString()}`, attribute: this.attr.id } };
  }
}

export class WRDDBBaseCreationLimitDateValue<ModernSchema extends boolean> extends WRDDBDateTimeValueBase<false, ModernSchema> {
  validateFilterInput(value: Temporal.Instant | Date | null) {
    if (value && isDate(value) && (value.getTime() <= defaultDateTime.getTime() || value.getTime() >= maxDateTimeTotalMsecs))
      throw new Error(`Not allowed to use defaultDateTime or maxDateTime`);
  }

  checkFilter(cv: WRDDBDateTimeConditions<true>) {
    if (cv.condition === "in")
      cv.value.forEach(v => this.validateFilterInput(v));
    else
      this.validateFilterInput(cv.value);
  }
  matchesValue(value: Temporal.Instant | Date | null, cv: WRDDBDateTimeConditions<true>): boolean {
    return matchesValueWithCmp(value, cv);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDateTimeConditions<true>): AddToQueryResponse<O> {
    const defaultMatches = this.matchesValue(this.getDefaultValue(), cv);

    let fieldname: "creationdate" | "limitdate";
    if (this.attr.tag === "wrdCreationDate" || this.attr.tag === "wrdCreated")
      fieldname = "creationdate";
    else if (this.attr.tag === "wrdLimitDate" || this.attr.tag === "wrdClosed")
      fieldname = "limitdate";
    else
      throw new Error(`Unhandled base string attribute ${JSON.stringify(this.attr.tag)}`);

    const asDateTimeCv = this.asDateTimeCv(cv);
    if (asDateTimeCv.condition === "in" && !asDateTimeCv.value.length)
      return null; // no results!

    const maxDateTimeMatches = this.matchesValue(maxDateTime, cv);
    if (defaultMatches && !maxDateTimeMatches) {
      query = query.where(qb => qb.or([
        qb(fieldname, cv.condition, asDateTimeCv.value),
        qb(fieldname, "=", maxDateTime)
      ]));
    } else {
      query = query.where(fieldname, cv.condition, asDateTimeCv.value);
      if (maxDateTimeMatches && !defaultMatches)
        query = query.where(fieldname, "!=", maxDateTime);
    }
    return { needaftercheck: false, query };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): null {
    throw new Error(`not used`);
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityrec: EntityPartialRec): (ModernSchema extends true ? Temporal.Instant : Date) | null {
    let val: Date | number | undefined;
    if (this.attr.tag === "wrdCreationDate" || this.attr.tag === "wrdCreated")
      val = entityrec.creationdate as Date | number;
    else if (this.attr.tag === "wrdLimitDate" || this.attr.tag === "wrdClosed")
      val = entityrec.limitdate as Date | number;
    else
      throw new Error(`Unhandled base domain attribute ${JSON.stringify(this.attr.tag)}`);
    if (typeof val === "number") // -Infinity and Infinity
      return null;
    if (!val || val.getTime() <= defaultDateTime.getTime() || val.getTime() >= maxDateTimeTotalMsecs)
      return null;
    return (this.type.legacySchema ? val : val.toTemporalInstant()) as ModernSchema extends true ? Temporal.Instant : Date;
  }

  validateInput(value: Date | Temporal.Instant | null, checker: ValueQueryChecker, attrPath: string) {
    if (isTemporalInstant(value))
      return value;
    if (value !== null && (!isDate(value) || isNaN(value.getTime())))
      throw new Error(`Invalid date value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    // FIXME: check temp mode
    if (value && (value.getTime() <= defaultDateTime.getTime() || value.getTime() >= maxDateTimeTotalMsecs))
      throw new Error(`Not allowed to use defaultDateTime or maxDateTime for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}, use null`);
    if (!value && this.attr.tag === "wrdCreationDate" && !checker.temp && !checker.importMode)
      throw new Error(`Not allowed to use \`null\` for attribute ${checker.typeTag}.${attrPath}${this.attr.tag} for non-temp entities`);
    return value;
  }

  getAttrBaseCells(): keyof EntityPartialRec {
    return getAttrBaseCells(this.attr.tag, ["wrdCreationDate", "wrdLimitDate", "wrdCreated", "wrdClosed"]);
  }

  encodeValue(value: Date | null): EncodedValue {
    return { entity: { [this.getAttrBaseCells()]: value ?? maxDateTime } };
  }
}

export class WRDDBBaseModificationDateValue<ModernSchema extends boolean> extends WRDDBDateTimeValueBase<true, ModernSchema> {
  validateFilterInput(value: Temporal.Instant | Date | null) {
    if (value && isDate(value) && (value.getTime() <= defaultDateTime.getTime() || value.getTime() >= maxDateTimeTotalMsecs))
      throw new Error(`Not allowed to use defaultDateTime or maxDateTime`);
  }

  checkFilter(cv: WRDDBDateTimeConditions<true>) {
    if (cv.condition === "in") {
      for (const value of cv.value)
        if (!value)
          throw new Error(`Not allowed to use null in comparisions`);
        else
          this.validateFilterInput(value);
    } else if (!cv.value)
      throw new Error(`Not allowed to use null in comparisions`);
    else
      this.validateFilterInput(cv.value);
  }
  matchesValue(value: Date, cv: WRDDBDateTimeConditions<true>): boolean {
    if (cv.condition === "in") {
      return cv.value.includes(value);
    }
    return cmp(value, cv.condition, cv.value);
  }

  addToQuery<O>(query: SelectQueryBuilder<PlatformDB, "wrd.entities", O>, cv: WRDDBDateTimeConditions<true>): AddToQueryResponse<O> {
    const asDateTimeCv = this.asDateTimeCv(cv);
    if (asDateTimeCv.condition === "in" && !asDateTimeCv.value.length)
      return null; // no results!

    query = query.where("modificationdate", asDateTimeCv.condition, asDateTimeCv.value);
    return { needaftercheck: false, query };
  }

  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): ModernSchema extends true ? Temporal.Instant : Date {
    throw new Error(`not used`);
  }

  getValue(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number, entityrec: EntityPartialRec): (ModernSchema extends true ? Temporal.Instant : Date) {
    const value =
      (!entityrec.modificationdate || entityrec.modificationdate.getTime() <= defaultDateTime.getTime() || entityrec.modificationdate.getTime() >= maxDateTimeTotalMsecs)
        ? defaultDateTime
        : entityrec.modificationdate;

    return (this.type.legacySchema ? value : value.toTemporalInstant()) as ModernSchema extends true ? Temporal.Instant : Date;
  }

  validateInput(value: Date, checker: ValueQueryChecker, attrPath: string) {
    if (value !== null && (!isDate(value) || isNaN(value.getTime())))
      throw new Error(`Invalid date value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (!value)
      throw new Error(`Not allowed to use null for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    if (value.getTime() <= defaultDateTime.getTime() || value.getTime() >= maxDateTimeTotalMsecs)
      throw new Error(`Not allowed to use defaultDateTime or maxDateTime for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    return value;
  }

  getAttrBaseCells(): keyof EntityPartialRec {
    return getAttrBaseCells(this.attr.tag, ["wrdModificationDate", "wrdModified"]);
  }

  encodeValue(value: Date | null): EncodedValue {
    return { entity: { [this.getAttrBaseCells()]: value } };
  }
}

////////////////////////////////////////
//
// TIME
//
function plainTimeToMsecs(time: Temporal.PlainTime): number {
  return time.hour * 3600000 + time.minute * 60000 + time.second * 1000 + time.millisecond;
}
function msecsToPlainTime(msecs: number): Temporal.PlainTime {
  const hour = Math.floor(msecs / 3600000);
  msecs -= hour * 3600000;
  const minute = Math.floor(msecs / 60000);
  msecs -= minute * 60000;
  const second = Math.floor(msecs / 1000);
  msecs -= second * 1000;
  const millisecond = msecs;
  return new Temporal.PlainTime(hour, minute, second, millisecond);
}

export class WRDDBTimeValue<Required extends boolean, ModernSchema extends boolean> extends WRDAttributeValueBase<
  (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>,
  (ModernSchema extends true ? Temporal.PlainTime : number) | null,
  (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>,
  string | NullIfNotRequired<Required>,
  WRDDBTimeConditions<ModernSchema>
> {
  getDefaultValue(): null { return null; }
  isSet(value: (ModernSchema extends true ? Temporal.PlainTime : number) | null) { return Boolean(value); }

  matchesValue(value: (ModernSchema extends true ? Temporal.PlainTime : number) | null, cv: WRDDBTimeConditions<ModernSchema>): boolean {
    return matchesValueWithCmp(value, cv);
  }

  exportValue(value: (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>): string | NullIfNotRequired<Required> {
    if (value === null)
      return null as unknown as string; //pretend it's all right, we shouldn't receive a null anyway if Required was set

    const pt = isTemporalPlainTime(value) ? value : msecsToPlainTime(value);
    return pt.toString();
  }

  importValue(value: string | (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>): (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required> {
    type RetVal = (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>;
    if (typeof value === "string") {
      const pt = Temporal.PlainTime.from(value);
      return (this.type.legacySchema ? plainTimeToMsecs(pt) : pt) as RetVal;
    }
    return value;
  }

  checkFilter({ condition, value }: WRDDBTimeConditions<ModernSchema>) {
    /* always ok */
  }
  getFromRecord(entity_settings: EntitySettingsRec[], settings_start: number, settings_limit: number): (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required> {
    type RetVal = (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>;
    const pt = msecsToPlainTime(parseInt(entity_settings[settings_start].rawdata));
    return (this.type.legacySchema ? plainTimeToMsecs(pt) : pt) as RetVal;
  }

  validateInput(value: (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>, checker: ValueQueryChecker, attrPath: string) {
    if (value === null) {
      if (this.attr.required && !checker.importMode && (!checker.temp || attrPath))
        throw new Error(`Provided default value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
      return value;
    }

    if (this.type.legacySchema) {
      if (typeof value !== "number" || value < 0 || value >= 24 * 60 * 60 * 1000)
        throw new Error(`Invalid time value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    } else {
      if (!isTemporalPlainTime(value))
        throw new Error(`Invalid time value for attribute ${checker.typeTag}.${attrPath}${this.attr.tag}`);
    }
    return value;
  }

  encodeValue(value: (ModernSchema extends true ? Temporal.PlainTime : number) | NullIfNotRequired<Required>): EncodedValue {
    if (!value)
      return {};

    const asTime = isTemporalPlainTime(value) ? plainTimeToMsecs(value) : value;
    return { settings: { rawdata: String(asTime), attribute: this.attr.id } };
  }
}
