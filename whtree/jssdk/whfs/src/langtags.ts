/** Check whether a language code is a language tag in its canonical casing: a language (with an optional extended
 * language subtag), optionally followed by a script and a region, eg. 'en', 'en-US', 'zh-Hant-TW' or 'es-419'. Other
 * BCP 47 subtags (variants, extensions and private use) aren't supported */
export function isValidLang(lang: string): boolean {
  return /^[a-z]{2,3}(-[a-z]{3})?(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/.test(lang);
}

function toCanonicalCasing(lang: string) {
  return lang.split("-").map((subtag, idx) =>
    idx === 0 ? subtag.toLowerCase() //language
      : /^[a-z]{2}$/i.test(subtag) ? subtag.toUpperCase() //region
        : /^[a-z]{4}$/i.test(subtag) ? subtag[0].toUpperCase() + subtag.slice(1).toLowerCase() //script
          : subtag.toLowerCase()).join("-"); //extended language subtag or numeric region
}

/** Get a language tag in its canonical casing, eg. 'en-us' becomes 'en-US', 'zh-hant-tw' becomes 'zh-Hant-TW' and 'NL'
 * becomes 'nl'. Site languages in siteprofiles aren't always written that way. Only the casing changes: aliases are kept
 * as they are ('iw' stays 'iw')
 * @returns The language tag in its canonical casing, or null if it isn't a valid language tag (eg. 'en_US') */
export function toCanonicalLang(lang: string): string | null {
  const cased = toCanonicalCasing(lang);
  return isValidLang(cased) ? cased : null;
}

/** Check whether an object with site language `siteLang` can be the translation for `lang`: its site language must be
 * that language or a more specific variant of it. Compared case-insensitively.
 * @example
 * ```ts
 * matchesSiteLang("en", "en-GB"); // true: an 'en-GB' page can be the English version
 * matchesSiteLang("en-GB", "en"); // false
 * matchesSiteLang("en-GB", "en-US"); // false
 * ```
 */
export function matchesSiteLang(lang: string, siteLang: string): boolean {
  const lowerLang = lang.toLowerCase(), lowerSiteLang = siteLang.toLowerCase();
  return lowerSiteLang === lowerLang || lowerSiteLang.startsWith(lowerLang + "-");
}
