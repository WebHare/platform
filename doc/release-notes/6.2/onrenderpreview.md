## Publisher and siteprofiles

### File types can render their own Publisher preview
A `dataFile` or `upload` file type in a YAML siteprofile can now set `onRenderPreview` to a TypeScript function such
as `preview.ts#renderPreview`. The Publisher calls it to show the preview of files of that type, including drafts and
older versions, which `browserPreview` couldn't show. The preview stays at its `/.publisher/preview/` URL, so preview
links keep working with a password and an expiry date. `onRenderPreview` takes precedence over `browserPreview`.

XML siteprofiles don't support this setting. To use it, convert the file type to YAML first, eg. with
`wh devkit:siteprl2yml`.

The function gets a `PreviewRequest` (from `@webhare/router`) with the file in its site (`targetObject`) and the
version to preview (`contentObject`), and returns a `WebResponse`. There's no public API yet to
render a page in its site design from a preview renderer, so the function builds the `WebResponse` itself, eg. with
`createWebResponse` from `@webhare/router`.
