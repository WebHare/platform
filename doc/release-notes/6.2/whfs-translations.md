## WHFS

### Translations between language versions
`@webhare/whfs` has a new API to link language versions (translations) of files and folders, including across sites.
Language versions share a translation group: the `translationGroup` field of `platform:web.config`, a random id. All
live files and folders with the same translation group are translations of each other. Objects in the recycle bin and
snapshots aren't, and copies don't get the translation group of their original. A restored object (or an object inside
a restored folder) leaves its group if the group got another member in its language while it was in the recycle bin.

The language of a translation is its site language: set up a `siteLanguage` for the sites (or parts of them) that use
translations. Files and folders without a site language are never translations. Files can only be translations of
files, and folders of folders. Language codes are language tags in their canonical casing: a language, optionally
followed by a script and a region, eg. `en`, `en-US`, `zh-Hant-TW` or `es-419`. Tags with variants, extensions or
private use subtags (eg. `ca-ES-valencia`) aren't supported: objects with such a site language can't be translations.
Site languages that aren't written in their canonical casing (eg. `en-us`) are normalised: only their casing changes, so
an alias such as `iw` stays `iw` and `en_US` is not a valid site language. If a group has more than one member with the
same language (eg. after one was moved to another site), the oldest one (by creation date) is the translation for that
language.

- `getTranslations(id)` returns the other language versions with their URLs. With `{ fallback: true }` it also returns,
  for each language without a translation, the translation of the closest parent folder that has one, or that parent
  folder itself (marked `isFallback: true`). Use those to link visitors to the closest page in their language, but not
  for `rel="alternate"`.
- `setTranslations(id, links)` sets the complete set of language versions: the object joins the translation group of
  the objects in `links` (or starts a new one), objects in `links` without a group join too, and members of that group
  that aren't in `links` leave it. With no links the object leaves its group. Translations from different groups fail
  with error code `in-other-group`, an object without a site language with `no-site-language`, and an object whose site
  language doesn't match the language you give it with `language-mismatch` (a page with site language `en-GB` can be
  given for `en`, but not the other way round). Only `id` itself gets a new modification date, the other members are
  republished without one. Callers must hold the mutex `translationsMutex` (eg.
  `await beginWork({ mutex: translationsMutex })`).
- `planTranslations(id, links)` returns what `setTranslations` would do, eg. to check rights first.

In the WHFS OpenAPI and `wh whfs get-object`/`update-object`, `translationGroup` is an ordinary field: setting it
changes only the object itself, without the checks of `setTranslations`.

Pages rendered by a TypeScript webdesign get `<link rel="alternate" hreflang="...">` tags for their published
translations, including the page itself. `pageMetadata.translations` lists the page itself (`isCurrent: true`), its
translations and the fallbacks from its parent folders (`isFallback: true`), eg. for a language switcher. A page without
a site language doesn't list itself and gets no hreflang tags. An index document without translations of its own uses
those of its folder. HareScript webdesigns don't get these yet. If your webdesign renders hreflang tags, drop them
once its pages are linked, or pages will get duplicate tags.

The object properties have a Translations tab to link the language versions. Below a folder with translations, a file
or folder gets a field for each language of the translations of the highest such folder, and picks from the folder in
that language (so folders below it can be linked too, without limiting where their files pick from).
Other folders get a field for each language listed in the siteprofile with `baseProps: { alternateLanguages: [...] }`.
There's no field for the object's own language, nor for a more general one (an `en-GB` page gets no field for `en`).
A file without a parent folder with translations can't change its translations there. Picking a page that has
translations shows those translations in the other fields: saving makes this page one of them. Taking a page out of
the translations requires full access to it.

The SEO settings report in the Publisher has a column for each language with the translations of every file and folder:
the same translations their hreflang links list (no fallbacks from parent folders). It shows their URL, or their WHFS
path if they aren't published (hreflang links leave those out). Unpublished translations that the user can't browse are
shown by their id (eg. `#1234`).

`wh whfs check-translations` reports translation groups with more than one member with the same language and groups
with both folders and files (on stderr, and exits with an error), and translation groups that don't do anything: on
objects without a site language, or on the only object with that group. `--fix` splits the groups with both folders and
files (the files get a group of their own) and clears the groups that don't do anything. A timed task
(`platform:checktranslations`) runs the check (without `--fix`) every Sunday, and fails if a group has more than one
member with the same language or both folders and files.
