## Breaking changes

### Filters on `wrdType` only accept `=`, `!=` and `in`
A `where("wrdType", ...)` filter now only accepts the `=`, `!=` and `in` conditions. Other conditions, such as `mentions`,
throw an error. The value can be a type tag or a type id. `null` and `0` also throw an error now; before, `0` silently
matched nothing.

### WRD and WHFS exports apply the export options to instances and compound documents
`exportFile` and `mapWhfsLink` now also apply to instance attributes, and to compound documents and the instances nested
in them. This affects WRD exports (`getFields()`, `query().execute()` and similar calls) and WHFS exports of
`compoundDocument` members, for example with `wh whfs export`. Before, these options were ignored for those values, so
the exported links and files can now differ from earlier exports that passed the same options.

### `sync()` compares values per attribute type
`modify().sync()` now compares each value according to its attribute type instead of treating some values as unchanged,
so it can write changes and updates entities that it left alone before:
- Changes it never wrote before, because it saw them as unchanged, are now written: a date, datetime or time passed as a
  string that differs from the stored value, a domain array or enum array changed to other values of the same length, and
  changes to rich text, instances and authentication settings. Rich text and instances are compared by their export, so a
  change to or from a link to a WHFS object that can't be mapped (eg. a deleted object) isn't seen as a change.
- `sync()` no longer treats two "empty" values as equal. A row with `null` for an attribute that doesn't accept `null`
  (the TypeScript types don't allow this) is now seen as a change, or fails when the value is invalid for that attribute.
  Correct such rows to pass a valid value, or leave the member out of the row.
- Values that were exported (GUIDs, ISO date strings, exported files) now count as unchanged when they match the stored
  values. Before, a GUID or file always counted as a change.
- The order of domain arrays and enum arrays doesn't matter, as they're stored sorted.
- A member with the value `undefined` is treated as not present in the row, for new and existing entities, so `sync()`
  leaves the stored value alone. Before, it was ignored when the stored value was empty, and otherwise caused an error.
- Files and images are compared as they would be stored, so a file or image that has no hash, media type or image
  metadata yet still counts as unchanged when its content is the same. This reads the files of rows that have no hash.

## WRD

### Import options for WRD writes
`insert()`, `update()`, `upsert()` and `modify().sync()` accept the import options `importFile`, `unmapWhfsLink` and
`allowResourceImports` next to their other options, and `importIntoWRDSchema()` accepts them as a new third parameter. The
`WRDImportOptions` type from `@webhare/wrd` describes them. This allows values exported with `exportFile` and
`mapWhfsLink` (files, images, rich text, instances, WHFS links and array members containing them) to be written back on
another server. Before, these options could not be passed on writes.

These attribute types can't be used in filters, so `where()`, `find()` and the match keys of `update()` and `upsert()`
don't take import options.

`sync()` now converts the rows it receives the same way `insert()` and `update()` do (eg. entity GUIDs to ids) before it
matches and compares them with the current values. The `importFile` and `unmapWhfsLink` callbacks are called for every
row, including rows that turn out to be unchanged.

`ResourceDescriptor` has a new `ensureHash()` method that returns the hash of the file, calculating it first if the
descriptor doesn't have one yet.
