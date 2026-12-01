## WHFS
- `GET /whfs/object?instances=*` in the WebHare API now returns the content of a file in the `data` member of the
  `platform:virtual.objectdata` instance as an exported resource (with a `file.fetch` link to download it), like the
  resources in other instances. Before, it returned an internal descriptor that clients couldn't use. Files of a type
  that has data but that are empty get `data: null`. Folders and files of types without data (eg. rich documents)
  don't get a `data` member.
- `POST` and `PATCH /whfs/object` accept `data` in `platform:virtual.objectdata` to set the content of a file, together
  with its other properties in the same request. Pass the content as `{ file: { base64: "..." } }` (optionally with
  `mediaType`) or pass `null` for an empty file. You can also send back what `GET` returned, including its
  `file.fetch` link. Links to other servers aren't fetched. The hash, image dimensions and other scan data are always
  recalculated from the content, and the file name is the name of the object. The `mediaType` and `refPoint` are kept,
  unless a `hash` is passed that doesn't match the content (eg. after replacing `file` in data retrieved earlier).
  `wh whfs update-object` accepts the same `data`.
- `platform:virtual.objectdata` in a WHFS export (`wh whfs import`) may also contain `data`. A separate data file for
  the object in the export takes precedence.
