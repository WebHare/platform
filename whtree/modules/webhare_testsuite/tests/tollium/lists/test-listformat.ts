/* Tests the functions the list uses to format cell values, by comparing them with the HareScript functions they replace */

import * as test from "@webhare/test-backend";
import { loadlib } from "@webhare/harescript";
import { Money } from "@webhare/std";
import { formatFileSize, formatFloat, formatMoney } from "@mod-tollium/webdesigns/webinterface/components/list/listformat";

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

test.runTests([
  testFormatFloat,
  testFormatMoney,
  testFormatFileSize,
]);
