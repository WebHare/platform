/* Tests the functions the list uses to format and sort cell values. The format functions are compared with the HareScript
   functions they replace */

import * as test from "@webhare/test-backend";
import { loadlib } from "@webhare/harescript";
import { Money } from "@webhare/std";
import { dateToParts, makeDateFromParts } from "@webhare/hscompat";
import { compareListSortValues, decodeListSortValue, formatDateTime, formatFileSize, formatFloat, formatMoney, formatTimestamp, getListSortValue, normalizeText, type DateTimeFormatSettings, type ListFormatSettings, type ListSortValue, type TimePrecision } from "@mod-tollium/webdesigns/webinterface/components/list/listformat";

async function testFormatFloat() {
  const hsFormatFloat = loadlib("wh::float.whlib").FormatFloat;
  const values = [0, 0.5, 1.5, 2.5, -0.4, -0.5, 1234.565, -1.005, 0.125, 0.004, 0.005, 9.995, 99.5, 1e6, 123456789.125, 0.1 + 0.2, 1.5e-7, 1e21, 1.7976931348623157e308, 5e-324];
  for (const value of values)
    for (const decimals of [0, 1, 2, 5, 20])
      test.eq(await hsFormatFloat(value, decimals), formatFloat(value, decimals), `FormatFloat(${value}, ${decimals})`);

  test.eq("-0", formatFloat(-0, 0));
  test.eq("1234,57", formatFloat(1234.565, 2, ","));
  test.eq("3", formatFloat(2.5, 0, ","));
}

async function testFormatMoney() {
  const hsFormatMoney = loadlib("wh::money.whlib").FormatMoney;
  const values = ["0", "0.5", "2", "-0.00001", "0.00001", "1234.5", "1234567.895", "-1.005", "0.994", "0.995", "-0.995", "999.999", "999999.99999", "-1000", "9999999999.99995", "-9999999999.99995"];
  for (const value of values)
    for (const decimals of [0, 1, 2, 5])
      for (const round of [false, true])
        for (const [decimalsep, thousandsep] of [[".", ""], [",", "."], [".", ","]])
          test.eq(await hsFormatMoney(new Money(value), decimals, decimalsep, thousandsep, round), formatMoney(value, decimals, decimalsep, thousandsep, round),
            `FormatMoney(${value}, ${decimals}, '${decimalsep}', '${thousandsep}', ${round})`);

  //The largest money value doesn't fit in a Money from @webhare/std
  test.eq("92.233.720.368.547,76", formatMoney("92233720368547.75807", 2, ",", ".", true));
  test.eq("-92233720368547.75807", formatMoney("-92233720368547.75807", 0, ".", "", false));
}

function testFormatFileSize() {
  //The HareScript version is private to the Tollium user object, so we test against what it returns
  test.eq("1 bytes", formatFileSize(1, 0, ",", true));
  test.eq("1 kB", formatFileSize(1, 0, ",", false));
  test.eq("0 kB", formatFileSize(0, 0, ",", false));
  test.eq("1023 bytes", formatFileSize(1023, 0, ",", true));
  test.eq("1 kB", formatFileSize(1024, 0, ",", true));
  test.eq("2 kB", formatFileSize(1536, 0, ",", true));
  test.eq("1,50 kB", formatFileSize(1536, 2, ",", true));
  test.eq("1.50 kB", formatFileSize(1536, 2, "", true));
  test.eq("2 MB", formatFileSize(1048577, 0, ",", false));
  test.eq("3 MB", formatFileSize(3 * 1024 * 1024, 0, ",", false));
  test.eq("1,177375 MB", formatFileSize(1234567, 6, ",", true));
  test.eq("2 GB", formatFileSize(1073741825, 0, ",", true));
}

async function testFormatDateTime() {
  const hsdatetime = loadlib("wh::datetime.whlib");

  //A HareScript datetime can be far beyond what a JavaScript Date can hold. We show nothing for those
  for (const storeUTC of [false, true])
    test.eq("", formatDateTime([2147483647, 0], { dateFormat: "%d-%m-%Y", time24h: true, timeZone: "Europe/Amsterdam", dateTexts: [] }, { storeUTC, precision: "minutes" }));
  const precisions: TimePrecision[] = ["minutes", "seconds", "milliseconds"];
  const dates = [
    new Date("2024-03-05T23:30:15.089Z"), new Date("2024-07-14T22:30:15Z"), new Date("2023-12-31T23:00:00Z"), new Date("1999-12-31T00:00:00Z"),
    new Date("2024-03-31T00:59:59.999Z"), new Date("2024-03-31T01:00:00Z"), new Date("2024-10-27T00:59:59Z"), new Date("2024-10-27T01:00:00Z"), //Europe's DST changes
    new Date("2024-06-01T12:00:00Z"), new Date("2024-06-01T00:00:00Z"), new Date("1936-02-29T12:00:00Z"), new Date("1850-01-01T00:00:00Z"),
    makeDateFromParts(3, 0), makeDateFromParts(360000, 45296789), new Date("9999-12-31T23:59:59.999Z"),
  ];

  for (const language of ["en", "nl", "de", "fr"]) {
    const dateTexts: string[] = (await hsdatetime.GetLanguageDatetimeStrings(language)).split(";");
    for (const dateFormat of ["%d-%m-%Y", "%#d\u00A0%b\u00A0%Y", "%m/%d/%Y", "%#d %B %Y", "%Y.%#m.%d"]) {
      for (const timeZone of ["Europe/Amsterdam", "America/New_York", "CET", "UTC", "Asia/Tokyo", "W. Europe Standard Time"]) { //the last one is unknown, so shown in UTC
        for (const time24h of [true, false]) {
          const settings: DateTimeFormatSettings = { dateFormat, time24h, timeZone, dateTexts };
          for (const date of dates) {
            const { days, msecs } = dateToParts(date);
            for (const storeUTC of [false, true]) {
              const showdate = storeUTC ? await hsdatetime.UTCToLocal(date, timeZone) : date;
              test.eq(await hsdatetime.FormatDateTime(dateFormat, showdate, language), formatDateTime([days, msecs], settings, { storeUTC }),
                `Date ${date.toISOString()} as '${dateFormat}' in ${language}, ${timeZone}, storeUTC: ${storeUTC}`);

              for (const precision of precisions) {
                const hstimeformat = (time24h ? "%H:%M" : "%#I:%M") + { minutes: "", seconds: ":%S", milliseconds: ":%S.%Q" }[precision] + (time24h ? "" : " %p");
                test.eq(await hsdatetime.FormatDateTime(dateFormat + " " + hstimeformat, showdate, language), formatDateTime([days, msecs], settings, { storeUTC, precision }),
                  `Datetime ${date.toISOString()} as '${dateFormat}' with ${precision} in ${language}, ${timeZone}, 24h: ${time24h}, storeUTC: ${storeUTC}`);
              }
            }
          }
        }
      }
    }
  }

  //The default and maximum datetimes are shown as empty
  const settings: DateTimeFormatSettings = { dateFormat: "%d-%m-%Y", time24h: true, timeZone: "Europe/Amsterdam", dateTexts: [] };
  test.eq("", formatDateTime([0, 0], settings, { storeUTC: false }));
  test.eq("", formatDateTime([0, 0], settings, { storeUTC: true, precision: "seconds" }));
  test.eq("", formatDateTime([2147483647, 86399999], settings, { storeUTC: true, precision: "seconds" }));
  test.eq("01-01-0001 00:00:00.001", formatDateTime([1, 1], settings, { storeUTC: false, precision: "milliseconds" }));
}

async function testFormatTimestamp() {
  const hsFormatTimestamp = loadlib("wh::datetime.whlib").FormatTimestamp;
  const hsformats = { minutes: "%#&H:%M", seconds: "%#&H:%M:%S", milliseconds: "%#&H:%M:%S.%Q" } as const; //as the Tollium user's FormatTimestamp uses them
  for (const msecs of [0, 1, 999, 1000, 59999, 60000, 32887006, 45296789, 86399999, 86400000, 90000000, 360000000, -1])
    for (const precision of ["minutes", "seconds", "milliseconds"] as const)
      test.eq(await hsFormatTimestamp(hsformats[precision], msecs), formatTimestamp(msecs, precision), `Timestamp ${msecs} with ${precision}`);

  test.eq("0:13", formatTimestamp(13 * 60000, "minutes"));
  test.eq("25:12", formatTimestamp(25 * 3600000 + 12 * 60000 + 18 * 1000, "minutes"), "A duration isn't capped to 24h");
}

async function testNormalizeText() {
  const hsNormalizeText = loadlib("wh::util/langspecific.whlib").NormalizeText;

  //All characters up to U+024F (the range with accents removed ends at U+017F), in chunks of 16
  const texts = ["", "apple", "Zebra", "\u00C4rger", "\u00E9clair", "Stra\u00DFe", "\u0132sselmeer", "c\u0153ur", "\u0391\u03B2\u03B3 \u042F\u0431", "a\tb\nc"];
  for (let start = 0x20; start < 0x250; start += 16)
    texts.push(String.fromCodePoint(...Array.from({ length: 16 }, (_, idx) => start + idx)));

  for (const language of ["en", "nl", "de", "DE", "nl-BE", "fr", "da", "es", "it", "pt", "ja", "x", ""])
    for (const text of texts)
      test.eq(await hsNormalizeText(text, language), normalizeText(text, language), `NormalizeText(${JSON.stringify(text)}, '${language}')`);

  //HareScript's NormalizeText garbles characters outside the BMP. We keep them
  test.eq("\u{1F600} smile", normalizeText("\u{1F600} Smile", "en"));
}

function testSortValues() {
  const settings: ListFormatSettings = { language: "en", decimalSeparator: ".", thousandSeparator: "", dateFormat: "%d-%m-%Y", time24h: true, timeZone: "UTC", dateTexts: [] };

  //Every value sorts before the values after it
  const ordered: ListSortValue[] = [
    null, false, true,
    -(2n ** 63n), -5000000000n, -3, -2.5, -2n, 0, 0.5, 1, 2n, 3, 2 ** 53, 2n ** 53n + 1n, 2n ** 63n - 1n,
    "", "a", "a\tb", "aa", "b",
    [], [null], [1], [1, 1], [1, 2], [2], ["a"]
  ];
  for (const [lhsidx, lhs] of ordered.entries())
    for (const [rhsidx, rhs] of ordered.entries())
      test.eq(Math.sign(lhsidx - rhsidx), Math.sign(compareListSortValues(lhs, rhs)), `Comparing #${lhsidx} with #${rhsidx}`);

  test.eq(0, compareListSortValues(2, 2n));
  test.eq(0, compareListSortValues([1, ["a"]], [1, ["a"]]));

  //Sort values from the values we show
  test.eq("eclair", getListSortValue({ valuetype: "text" }, "\u00C9clair", settings));
  test.eq("", getListSortValue({ valuetype: "text" }, "", settings));
  test.eq(5, getListSortValue({ valuetype: "text" }, 5, settings));
  test.eq("", getListSortValue({ valuetype: "text" }, { value: 1, text: ["Structured"] }, settings));
  test.eq("big deal", getListSortValue({ valuetype: "text" }, ["Big ", { text: "D", bold: true }, "eal"], settings), "Inline items sort on their text");
  test.eq("zed start", getListSortValue({ valuetype: "text" }, [{ text: "Zed", bold: true }, " start"], settings));

  test.eq(null, getListSortValue({ valuetype: "integer" }, "", settings));
  test.eq(null, getListSortValue({ valuetype: "integer" }, { value: 1, text: ["Structured"] }, settings));
  test.eq(-5, getListSortValue({ valuetype: "integer" }, -5, settings));
  test.eq(-9223372036854775808n, getListSortValue({ valuetype: "integer" }, "-9223372036854775808", settings));
  test.eq(1.5, getListSortValue({ valuetype: "float" }, 1.5, settings));
  test.eq(90000000, getListSortValue({ valuetype: "time" }, 90000000, settings));
  test.eq(1024, getListSortValue({ valuetype: "filesize" }, 1024, settings));
  test.eq([730000, 1], getListSortValue({ valuetype: "datetime" }, [730000, 1], settings));
  test.eq([3, 1], getListSortValue({ valuetype: "icons" }, [3, 1], settings));

  test.eq(150000n, getListSortValue({ valuetype: "money" }, "1.5", settings));
  test.eq(-1n, getListSortValue({ valuetype: "money" }, "-0.00001", settings));
  test.eq(0n, getListSortValue({ valuetype: "money" }, "0", settings));
  test.eq(9223372036854775807n, getListSortValue({ valuetype: "money" }, "92233720368547.75807", settings));
  test.eq(-9223372036854775808n, getListSortValue({ valuetype: "money" }, "-92233720368547.75808", settings));

  //Sort values from sort cells
  test.eq(null, decodeListSortValue(null, settings));
  test.eq(true, decodeListSortValue(true, settings));
  test.eq(-2.5, decodeListSortValue(-2.5, settings));
  test.eq("strasse", decodeListSortValue("Stra\u00DFe", settings));
  test.eq(9223372036854775807n, decodeListSortValue({ type: "integer64", value: "9223372036854775807" }, settings));
  test.eq(-250000n, decodeListSortValue({ type: "money", value: "-2.5" }, settings));
  test.eq([730000, 1], decodeListSortValue({ type: "datetime", value: [730000, 1] }, settings));
  test.eq(["a", 1, [5n]], decodeListSortValue(["A", 1, [{ type: "integer64", value: "5" }]], settings));
}

test.runTests([
  testFormatFloat,
  testFormatMoney,
  testFormatFileSize,
  testFormatDateTime,
  testFormatTimestamp,
  testNormalizeText,
  testSortValues,
]);
