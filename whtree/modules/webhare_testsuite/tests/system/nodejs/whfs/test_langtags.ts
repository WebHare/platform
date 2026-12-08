import * as test from "@webhare/test-backend";
import { isValidLang, matchesSiteLang, toCanonicalLang } from "@webhare/whfs/src/langtags";

function testLanguageCodes() {
  test.eq(true, matchesSiteLang("en", "en-GB"));
  test.eq(true, matchesSiteLang("en-GB", "en-gb"), "Compared case-insensitively");
  test.eq(false, matchesSiteLang("en-GB", "en"));
  test.eq(false, matchesSiteLang("en-GB", "en-US"));
  test.eq(false, matchesSiteLang("en", "eng"), "Only on subtag boundaries");

  test.eq("en-US", toCanonicalLang("en-us"));
  test.eq("nl", toCanonicalLang("NL"));
  test.eq(null, toCanonicalLang("en_US"));
  test.eq("zh-Hant-TW", toCanonicalLang("zh-hant-tw"));
  test.eq("iw", toCanonicalLang("iw"), "Only the casing changes, aliases are kept");
  test.eq("zh-yue", toCanonicalLang("ZH-YUE"));
  test.eq("es-419", toCanonicalLang("ES-419"));
  test.eq(null, toCanonicalLang("ca-ES-valencia"), "Variants aren't supported");

  for (const goodLang of ["en", "nl", "en-GB", "zh-Hant", "zh-Hant-TW", "es-419", "fil", "zh-yue-HK"])
    test.eq(true, isValidLang(goodLang), `'${goodLang}' should be valid`);
  for (const badLang of ["", " en", "EN", "en-us", "en_US", "zh-hant", "english", "e", "en-abcde", "en-abcdefghij", "ca-ES-valencia", "en-US-x-twain"])
    test.eq(false, isValidLang(badLang), `'${badLang}' should be invalid`);
}

test.runTests([
  testLanguageCodes,
]);
