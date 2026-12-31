## Breaking changes

### Witty templates can only embed `mod::`, `wh::` and relative paths
Embedding a component from any other namespace (eg. `[embed site::...]`, `storage::`, `whfs::` or `direct::`) now fails, in
both the HareScript and the TypeScript Witty engine. This also applies to components embedded from code
(`EmbedWittyComponent`, `RunComponent` or `ctx.embed`). Witty code can come from content, eg. a Witty block widget, and
embedding `direct::` paths allowed it to read any file on disk.

Move the embedded template to a module and refer to it with a `mod::` path. `wh checkmodule` reports `[embed]`s and widget
`wittycomponent`s that are no longer allowed.

- The legacy module namespaces (`module::`, `moduledata::`, `moduleroot::` and `modulescript::`) can't be embedded either:
  replace them with the `mod::` path of the same file, eg. `moduledata::mymodule/x.witty` with `mod::mymodule/data/x.witty`.
- `mod::` and `wh::` paths can't contain `.` or `..` segments.
- Templates can still be loaded from other namespaces (eg. `LoadWittyLibrary("site::...")`), and can then embed relative
  paths.
- `wittycomponent` and `previewcomponent` in siteprofiles, `contentswitty` in form definitions and paths returned by
  `Resolve()` are expanded to a full path before they're embedded. In form definitions and libraries stored outside a module
  (eg. in `site::`) even a relative reference is therefore refused. Move these files to a module.
