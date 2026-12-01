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
