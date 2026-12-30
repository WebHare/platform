/* Formats list cell values for display, and gets the values to sort them on. The format functions give the same results
   as the HareScript functions the list used to format its cells with on the server (tests/tollium/lists/test-listformat.ts
   compares them). They don't use the DOM, so they can also run on the server. */

/** Split a finite number into the digits and exponent of its shortest decimal notation (value = digits * 10^exponent) */
function getDecimalParts(value: number): { digits: bigint; exponent: number } {
  const [mantissa, exponent] = value.toExponential().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { digits: BigInt(whole + fraction), exponent: parseInt(exponent) - fraction.length };
}

/** Format a number with a fixed number of decimals, like HareScript's FormatFloat
 * @param value - The number to format
 * @param decimals - The number of decimals (0 to 20). The value is rounded half away from zero, based on its shortest
 *     decimal notation (so 1.005 with 2 decimals is 1.01, where toFixed gives 1.00)
 * @param decimalSeparator - The decimal separator to use
 */
export function formatFloat(value: number, decimals: number, decimalSeparator = "."): string {
  if (decimals < 0 || decimals > 20)
    decimals = 20;

  const negate = value < 0 || Object.is(value, -0);
  if (!Number.isFinite(value)) //HareScript formats these as the largest float
    value = Number.MAX_VALUE;

  let { digits, exponent } = getDecimalParts(Math.abs(value));
  while (-exponent > decimals) { //chop off the decimals we don't want, rounding at the last one
    if (-exponent === decimals + 1)
      digits += 5n;
    digits /= 10n;
    ++exponent;
  }

  let text = digits.toString() + "0".repeat(Math.max(exponent, 0));
  const havedecimals = Math.max(-exponent, 0);
  text = text.padStart(havedecimals + 1, "0"); //ensure a digit before the separator
  const whole = text.substring(0, text.length - havedecimals);
  const fraction = text.substring(text.length - havedecimals).padEnd(decimals, "0");
  return (negate ? "-" : "") + whole + (fraction ? decimalSeparator + fraction : "");
}

/** Format a money value, like HareScript's FormatMoney
 * @param value - The value in plain decimal notation, with up to 5 decimals (eg "-1234.5")
 * @param decimals - The minimum number of decimals (0 to 5)
 * @param decimalSeparator - The decimal separator to use
 * @param thousandSeparator - The separator for groups of three digits, empty for none
 * @param round - Round to exactly `decimals` decimals. If not set, all decimals the value has are shown
 */
export function formatMoney(value: string, decimals: number, decimalSeparator: string, thousandSeparator: string, round: boolean): string {
  if (decimals < 0 || decimals > 5)
    decimals = 5;

  const negate = value.startsWith("-");
  const [whole, fraction = ""] = (negate ? value.substring(1) : value).split(".");
  let primarypart = BigInt(whole);
  let decimalpart = parseInt(fraction.padEnd(5, "0").substring(0, 5));

  if (round && decimals < 5) {
    decimalpart += [50000, 5000, 500, 50, 5][decimals];
    decimalpart -= decimalpart % [100000, 10000, 1000, 100, 10][decimals];
    if (decimalpart >= 100000) {
      decimalpart -= 100000;
      ++primarypart;
    }
  }

  let primarystr = primarypart.toString();
  if (thousandSeparator)
    primarystr = primarystr.replace(/\B(?=(\d{3})+$)/g, thousandSeparator);

  let decimalstr = decimalpart.toString().padStart(5, "0");
  if (round) {
    decimalstr = decimalstr.substring(0, decimals);
  } else {
    while (decimalstr.endsWith("0") && decimalstr.length > decimals)
      decimalstr = decimalstr.substring(0, decimalstr.length - 1);
  }
  return (negate ? "-" : "") + primarystr + (decimalstr ? decimalSeparator + decimalstr : "");
}

/** Format the size of a file, like the HareScript Tollium user's FormatFileSize
 * @param size - The size in bytes
 * @param decimals - The number of decimals. With 0 decimals the size is rounded up
 * @param decimalSeparator - The decimal separator to use
 * @param showBytes - Show sizes below 1 kB in bytes instead of in kB
 */
export function formatFileSize(size: number, decimals: number, decimalSeparator: string, showBytes: boolean): string {
  let unit, unitsize;
  if (size >= 1073741824)
    [unit, unitsize] = ["GB", 1073741824];
  else if (size >= 1048576)
    [unit, unitsize] = ["MB", 1048576];
  else if (!showBytes || size >= 1024)
    [unit, unitsize] = ["kB", 1024];
  else
    return size + " bytes";

  const showsize = decimals === 0 ? Math.ceil(size / unitsize) : size / unitsize;
  return formatFloat(showsize, decimals, decimals > 0 && decimalSeparator ? decimalSeparator : ".") + " " + unit;
}

/** A date and time as HareScript stores it: the day number (1 is January 1st of the year 1) and the milliseconds since midnight */
export type DayCountAndMsecs = [days: number, msecs: number];

/** The user's settings for showing dates and times */
export interface DateTimeFormatSettings {
  /** Date format, with the codes %d, %m, %b (abbreviated month name), %B (month name) and %Y. Add a # to remove leading zeros (eg %#d) */
  dateFormat: string;
  /** Use a 24 hour clock */
  time24h: boolean;
  /** Time zone to show UTC values in, eg Europe/Amsterdam */
  timeZone: string;
  /** Texts for am and pm, the names of the 12 months and the 7 days, and the abbreviated names of the 12 months and the 7 days */
  dateTexts: string[];
}

export type TimePrecision = "minutes" | "seconds" | "milliseconds";

type WallClock = { year: number; month: number; day: number; hour: number; minute: number; second: number; msec: number };

const msecsPerDay = 86400000;
const unixEpochDayCount = 719163;
const maxDayCount = 2147483647;

const zoneformatters = new Map<string, Intl.DateTimeFormat>;

/** Get the date and time a clock would show
 * @param value - The date and time
 * @param timeZone - Time zone to convert the value to, null to show the value as it is
 * @returns The date and time, null if the value is outside the range of a JavaScript Date (beyond the year 275760)
*/
function getWallClock(value: DayCountAndMsecs, timeZone: string | null): WallClock | null {
  const date = new Date((value[0] - unixEpochDayCount) * msecsPerDay + value[1]);
  if (Number.isNaN(date.getTime()))
    return null;
  if (!timeZone)
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds(), msec: date.getUTCMilliseconds() };

  let formatter = zoneformatters.get(timeZone);
  if (!formatter) {
    const options = { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" } as const;
    try {
      formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
    } catch { //unknown time zone: show the value in UTC, like HareScript's UTCToLocal
      formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
    }
    zoneformatters.set(timeZone, formatter);
  }

  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(date))
    parts[part.type] = parseInt(part.value);
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second, msec: date.getUTCMilliseconds() };
}

/** Format a date and time using the codes of HareScript's FormatDateTime that the list needs */
function formatWallClock(format: string, clock: WallClock, dateTexts: string[]): string {
  return format.replace(/%(#?)(.)/g, (match, strip: string, code: string) => {
    const pad = (value: number, length: number) => strip ? value.toString() : value.toString().padStart(length, "0");
    switch (code) {
      case "d": return pad(clock.day, 2);
      case "m": return pad(clock.month, 2);
      case "b": return dateTexts[20 + clock.month];
      case "B": return dateTexts[1 + clock.month];
      case "Y": return pad(clock.year, 4);
      case "H": return pad(clock.hour, 2);
      case "I": return pad(clock.hour % 12 || 12, 2);
      case "M": return pad(clock.minute, 2);
      case "S": return pad(clock.second, 2);
      case "Q": return pad(clock.msec, 3);
      case "p": return dateTexts[clock.hour < 12 ? 0 : 1];
      case "%": return "%";
      default: throw new Error(`Unsupported date format code '${match}'`);
    }
  });
}

/** Format a date, optionally with its time, like the HareScript Tollium user's FormatDate and FormatDateTime
 * @param value - The date and time to format
 * @param settings - The user's settings
 * @param options - storeUTC: The value is in UTC and must be shown in the user's time zone. precision: Show the time too, with this precision
 * @returns The formatted date, empty for the default and the maximum datetime, and for a value a JavaScript Date can't hold
 */
export function formatDateTime(value: DayCountAndMsecs, settings: DateTimeFormatSettings, options: { storeUTC: boolean; precision?: TimePrecision }): string {
  if ((value[0] === 0 && value[1] === 0) || (value[0] === maxDayCount && value[1] === msecsPerDay - 1))
    return "";

  const clock = getWallClock(value, options.storeUTC ? settings.timeZone : null);
  if (!clock)
    return "";

  let format = settings.dateFormat;
  if (options.precision) {
    format += settings.time24h ? " %H:%M" : " %#I:%M";
    if (options.precision !== "minutes")
      format += options.precision === "seconds" ? ":%S" : ":%S.%Q";
    if (!settings.time24h)
      format += " %p";
  }
  return formatWallClock(format, clock, settings.dateTexts);
}

/** Format a time of day or duration, like the HareScript Tollium user's FormatTimestamp
 * @param msecs - The time in milliseconds (since midnight). Values of 24 hours and more are shown as eg 25:00
 * @param precision - The precision to show
 * @returns The formatted time, empty for a negative time
 */
export function formatTimestamp(msecs: number, precision: TimePrecision): string {
  if (msecs < 0)
    return "";

  const pad = (value: number, length: number) => value.toString().padStart(length, "0");
  let text = Math.floor(msecs / 3600000) + ":" + pad(Math.floor(msecs / 60000) % 60, 2);
  if (precision !== "minutes")
    text += ":" + pad(Math.floor(msecs / 1000) % 60, 2);
  if (precision === "milliseconds")
    text += "." + pad(msecs % 1000, 3);
  return text;
}

/** The characters U+00C0 to U+017F without their accents. Characters that have no single unaccented letter are unchanged */
const removeAccentLatin = "AAAAAA\u00C6CEEEEIIII\u00D0NOOOOO\u00D7OUUUUY\u00DE\u00DFaaaaaa\u00E6ceeeeiiii\u00F0nooooo\u00F7ouuuuy\u00FEyAaAaAaCcCcCcCcDd\u0110\u0111EeEeEeEeEeGgGgGgGgHh\u0126\u0127IiIiIiIiIi\u0132\u0133JjKk\u0138LlLlLlLl\u0141\u0142NnNnNnn\u014A\u014BOoOoOo\u0152\u0153RrRrRrSsSsSsSsTtTt\u0166\u0167UuUuUuUuUuUuWwYyYZzZzZzs";

/** Languages NormalizeText supports */
const normalizeLanguages = ["da", "de", "en", "es", "fr", "it", "nl", "pt"];

/** Normalize a text for sorting, like HareScript's NormalizeText: lowercase it and remove accents from latin characters
 * @param text - The text to normalize
 * @param language - Language code of the text. In German a, e, i, o and u with an umlaut become ae, ee, ie, oe and ue
 * @returns The normalized text. An empty string if the language isn't supported
 */
export function normalizeText(text: string, language: string): string {
  language = language.substring(0, 2).toLowerCase();
  if (!normalizeLanguages.includes(language))
    return "";

  let normalized = "";
  for (const char of text) {
    let code = char.codePointAt(0)!;
    if (code === 0)
      break;

    if (language === "de" && "\u00C4\u00CB\u00CF\u00D6\u00DC\u00E4\u00EB\u00EF\u00F6\u00FC".includes(char)) {
      normalized += removeAccentLatin[code - 0xC0].toLowerCase() + "e";
      continue;
    }

    if (code === 0xDF) { // sharp s
      normalized += "ss";
    } else if (code === 0xC6 || code === 0xE6) { // AE ligature
      normalized += "ae";
    } else if (code === 0x132 || code === 0x133) { // IJ ligature
      normalized += "ij";
    } else if (code === 0x152 || code === 0x153) { // OE ligature
      normalized += "oe";
    } else {
      if (code >= 0xC0 && code <= 0x17F)
        code = removeAccentLatin.charCodeAt(code - 0xC0);

      if ((code >= 0x41 && code <= 0x5A) || code === 0xD0 || code === 0xDE) // A-Z, eth and thorn
        code |= 0x20;
      else if (code === 0x110 || code === 0x126 || code === 0x141 || code === 0x166) // D, H, L and T with a stroke
        ++code;

      normalized += String.fromCodePoint(code);
    }
  }
  return normalized;
}

/** The user's settings for formatting and sorting the values in a list */
export interface ListFormatSettings extends DateTimeFormatSettings {
  /** Language code, used to normalize texts when sorting */
  language: string;
  decimalSeparator: string;
  /** Separator for groups of three digits, empty for none */
  thousandSeparator: string;
}

/** How the server sends the values of a list column:
 * - text: the text to show
 * - integer: a number, or a string with a decimal number if it's a 64 bit integer
 * - float: a number
 * - money: a string with a decimal number, with '.' as decimal separator
 * - datetime: the HareScript day count and the milliseconds since midnight. The default and maximum datetime show nothing
 * - time: a number of milliseconds
 * - filesize: a number of bytes
 * - icons: an array with the numbers of the icons to show (1 for the list's first icon)
 *
 * Whatever the type, a cell that shows nothing is sent as an empty string, and a structured cell as it is
 */
export type ListValueType = "text" | "integer" | "float" | "money" | "datetime" | "time" | "filesize" | "icons";

/** The properties of a list column that say how to format its values */
export interface ListColumnFormat {
  valuetype: ListValueType;
  /** Number of decimals to show (float), or to show at least (money) */
  decimals?: number;
  /** Round to the number of decimals (money) */
  round?: boolean;
  /** The value is in UTC and shown in the user's time zone (datetime) */
  storeutc?: boolean;
  /** Precision of the time to show (time, datetime). A datetime without it shows only the date */
  precision?: TimePrecision;
}

/** Get what to show for a value in a list column
 * @param column - The column
 * @param value - The value as the server sent it
 * @param settings - The user's format settings
 * @returns The text to show (a string or the inline items of a rich text). For an icons column: the numbers of the icons
 */
export function formatListValue(column: ListColumnFormat, value: unknown, settings: ListFormatSettings): unknown {
  if (column.valuetype === "text" || value === "" || value === null || (typeof value === "object" && !Array.isArray(value)))
    return value;

  switch (column.valuetype) {
    case "integer":
      return String(value);
    case "float":
      return formatFloat(value as number, column.decimals ?? 0, settings.decimalSeparator);
    case "money":
      return formatMoney(value as string, column.decimals ?? 0, settings.decimalSeparator, settings.thousandSeparator, column.round ?? false);
    case "datetime":
      return formatDateTime(value as DayCountAndMsecs, settings, { storeUTC: column.storeutc ?? false, precision: column.precision });
    case "time":
      return formatTimestamp(value as number, column.precision ?? "minutes");
    case "filesize":
      return formatFileSize(value as number, 0, settings.decimalSeparator, false);
    case "icons":
      return value;
  }
}

/** A value to sort list rows on. A missing value (null) sorts first. Arrays are compared element by element */
export type ListSortValue = null | boolean | number | bigint | string | ListSortValue[];

/** A sort value as the server sends it in a sort cell: a text (string), boolean, number, a tagged value for the types
    JSON can't hold, or an array of these */
export type EncodedListSortValue = null | boolean | number | string | { type: "integer64" | "money"; value: string } | { type: "datetime"; value: DayCountAndMsecs } | EncodedListSortValue[];

function getSortTypeRank(value: ListSortValue): number {
  if (value === null)
    return 0;
  if (typeof value === "boolean")
    return 1;
  if (typeof value === "number" || typeof value === "bigint")
    return 2;
  if (typeof value === "string")
    return 3;
  return 4;
}

/** Compare two sort values
 * @returns A negative number if lhs sorts before rhs, a positive number if it sorts after rhs, 0 if they're equal
 */
export function compareListSortValues(lhs: ListSortValue, rhs: ListSortValue): number {
  if (lhs === rhs)
    return 0;

  const rankdiff = getSortTypeRank(lhs) - getSortTypeRank(rhs);
  if (rankdiff)
    return rankdiff;

  if (Array.isArray(lhs) && Array.isArray(rhs)) {
    for (let i = 0; i < lhs.length && i < rhs.length; ++i) {
      const diff = compareListSortValues(lhs[i], rhs[i]);
      if (diff)
        return diff;
    }
    return lhs.length - rhs.length;
  }
  return lhs! < rhs! ? -1 : lhs! > rhs! ? 1 : 0; //compares a number with a bigint too
}

/** Get a money value (a decimal string) as a number of 1/100000ths, which is the precision of a HareScript money */
function getMoneySortValue(value: string): bigint {
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.substring(1) : value).split(".");
  const scaled = BigInt(whole + fraction.padEnd(5, "0").substring(0, 5));
  return negative ? -scaled : scaled;
}

/** Get the text of the inline items of a rich text, without its formatting */
function getInlineItemsText(items: unknown[]): string {
  let text = "";
  for (const item of items) {
    if (typeof item === "string")
      text += item;
    else if (item && typeof item === "object" && "text" in item)
      text += String(item.text);
  }
  return text;
}

/** Get the value to sort a list cell on from the value the server sent for showing it
 * @param column - The column
 * @param value - The cell's value as the server sent it
 * @param settings - The user's format settings
 */
export function getListSortValue(column: ListColumnFormat, value: unknown, settings: ListFormatSettings): ListSortValue {
  if (column.valuetype === "text") {
    if (typeof value === "string")
      return normalizeText(value, settings.language);
    if (typeof value === "number" || typeof value === "boolean")
      return value;
    if (Array.isArray(value)) { //Inline items. This is how the server made their sort key: the whole text for every plain text item, nothing for the other items
      const text = normalizeText(getInlineItemsText(value), settings.language);
      return value.map(item => typeof item === "string" ? text : "").join("\t");
    }
    return ""; //structured cells don't sort
  }

  if (value === "" || value === null || (typeof value === "object" && !Array.isArray(value)))
    return null;

  switch (column.valuetype) {
    case "integer":
      return typeof value === "string" ? BigInt(value) : value as number;
    case "float":
    case "time":
    case "filesize":
      return value as number;
    case "money":
      return getMoneySortValue(value as string);
    case "datetime":
    case "icons":
      return value as number[];
  }
}

/** Get the value to sort a list cell on from the sort cell the server sent for it
 * @param value - The value of the sort cell
 * @param settings - The user's format settings
 */
export function decodeListSortValue(value: EncodedListSortValue, settings: ListFormatSettings): ListSortValue {
  if (typeof value === "string")
    return normalizeText(value, settings.language);
  if (value === null || typeof value !== "object")
    return value;
  if (Array.isArray(value))
    return value.map(item => decodeListSortValue(item, settings));
  switch (value.type) {
    case "integer64":
      return BigInt(value.value);
    case "money":
      return getMoneySortValue(value.value);
    case "datetime":
      return value.value;
  }
}
