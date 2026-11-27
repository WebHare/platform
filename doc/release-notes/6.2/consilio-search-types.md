## Breaking changes

### `Catalog.search()` checks field names and narrows its hits to the selected fields
`search()` on a catalog opened with `openCatalog<DocType>()` (from `@webhare/consilio`) now uses `DocType` more
strictly:

- `hit._source` only has the fields selected in `_source` (eg. `_source: ["title"]` gives `{ title?: string }`), or all
  fields of `DocType` when `_source` doesn't list any. A path selects the field it starts with (`"user_agent.os"` selects
  `user_agent`). Fields that `DocType` doesn't declare, and `_id`, are no longer in `hit._source` (they used to be
  `any`). All fields are optional, as OpenSearch leaves out fields that are missing from a stored document. With
  `_source: false`, `hit._source` is `undefined`.
- Field names in `_source`, and in `match` queries directly in `query` or `post_filter` or in `bool` clauses there, must
  be fields of `DocType` (other than `_id`) or paths into them. `match` also accepts `_id`. A field list that is not a
  literal (eg. a `string[]` variable) isn't checked, and gives all fields of `DocType`.
- If `DocType` is a union, the fields of all its members can be used. `hit._source` is a union too, in which a selected
  field that a member doesn't have is always `undefined`.

`wh checkmodule` may now report type errors in code that searches a catalog, eg. for a misspelled field, a field that
is missing from `DocType`, or a field that wasn't selected. Add missing fields to `DocType` and fix the misspelled ones.
Fields that Consilio adds itself to the documents in a managed catalog (eg. `groupid` and `body`) are available as the
types `ManagedCatalogDocument` and `SiteContentDocument` (for catalogs that index sites), which you can combine with
your own fields, eg. `openCatalog<SiteContentDocument & MyFields>()`.

Code that is generic over the document type (eg. a function taking a `Catalog<T>`) can't have its field names checked
and gets type errors for them. Pass the type of the hits explicitly there, eg. `search<T>(...)`: `hit._source` is then
`Partial<T>`, with any other fields `any`, as it was before. Unlike before, the request isn't checked against a type
passed this way.

Catalogs opened without a document type still accept any field name, and their fields are still `any`, but `hit._source`
is narrowed to the selected fields for them too: with `_source: ["title"]`, reading another field is a type error.
