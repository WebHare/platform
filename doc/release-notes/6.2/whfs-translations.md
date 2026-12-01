## WHFS

### Translations between language versions
`@webhare/whfs` has a new API to link language versions (translations) of files and folders, including across sites.
Every member of a translation group links to all other members, stored in the `alternateLanguages` member of
`platform:web.config`. Language codes are BCP 47 language tags in their canonical casing, eg. `en` or `en-US`. A
page's own language isn't stored: the other members list it. If nobody lists a page, its site language is used.

- `getTranslations(id)` returns the other language versions with their URLs. With `{ fallback: true }` it also returns,
  for each language without a translation, the translation of the closest parent folder that has one (marked
  `isFallback: true`). Use those to link visitors to the closest page in their language, but not for `rel="alternate"`.
- `updateTranslations(id, changes)` adds, changes or removes language versions and updates all members of the group.
  Only `id` itself gets a new modification date, the other members are republished without one. Adding an object
  that already belongs to another group fails with error code `in-other-group`, unless you pass
  `ifInOtherGroup: "move"` (take it out of its group) or `"join"` (add its whole group). A group with conflicts fails with `inconsistent-translations` until it's repaired.
- `repairTranslations()` fills in missing links and reports or resolves conflicts.

Pages rendered by a TypeScript webdesign get `<link rel="alternate" hreflang="...">` tags for their published
translations, including the page itself. `pageMetadata.translations` lists the page itself (`isCurrent: true`), its
translations and the fallbacks from its parent folders (`isFallback: true`), eg. for a language switcher. An index
document without translations of its own uses those of its folder. HareScript webdesigns don't get these yet.

Importing a WHFS export doesn't copy the translations: an imported object is a copy, not a language version.

Setting `alternateLanguages` of `platform:web.config` through the WHFS OpenAPI or `wh whfs update-object` is handled
like `updateTranslations`: the other members of the old and new group are updated too, and a language you leave out
takes that member out of the group. An empty list only takes the object itself out of its group, and also works if the
group needs a repair (the rest of the group is left as it was). A conflict with
another group returns status 409 with code `in-other-group` or `inconsistent-translations`. Sending an unchanged list
doesn't touch the group.

Callers of `updateTranslations` and `repairTranslations` must hold the mutex `translationsMutex` (eg.
`await beginWork({ mutex: translationsMutex })`).

Siteprofiles can list the languages for which language versions can be configured with
`baseProps: { alternateLanguages: [...] }`. The object properties then show a Translations tab with a field for each
of these languages (except the page's own) to link the language versions. Picking a page that already has translations
adds those translations too, after a confirmation. Changing an existing link (replacing or removing a translation, or
joining the translations of another page) requires full access to the pages involved.

`wh whfs repair-translations` fills in missing links and reports conflicts that need a decision on stderr, eg. two pages
listed under the same language. Use `--dry-run` to see what it would change and `--force` to resolve the conflicts
using fixed rules. A timed task (`platform:repairtranslations`) runs the repair (without `--force`) every Sunday, and
fails if conflicts remain. Run `wh whfs repair-translations --dry-run` to see them.
