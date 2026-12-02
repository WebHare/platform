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
