## Uploads

### Uploads are limited by the free disk space
Anyone who can upload a file, eg. through a public form, could fill the disk that holds WebHare's data. Upload sessions
(`createUploadSession` from `@webhare/services`, used by forms, Tollium and the rich text editor) now look at the free
space on that disk:

- Uploads must leave a reserve free: 2 GB or 2% of the disk, whichever is more. All uploads are refused once only the
  reserve is left.
- The files in an upload can together be at most a quarter of the space above the reserve. With 50 GB free on a 100 GB
  disk that's 12 GB, with 5 GB free it's 768 MB.
- The space is checked again when an uploaded file is retrieved to store it, as that writes a second copy: all files in
  the upload together must fit in the space above the reserve. Uploads that are stored at the same moment, eg. those of
  several fields in a form, can still use some of the reserve.
- The dashboard shows a warning (`platform:uploads.diskspace.warning`) if less than 10 GB or less than 10% is free, and a
  critical issue (`platform:uploads.diskspace.blocked`) once all uploads are refused. `wh check` lists them too.

A server that already has only the reserve left will refuse uploads after upgrading. Free up space, or change the warning
level and the reserve in the 'Uploads' tab of the global settings (linked from the dashboard). They are stored in the
registry keys `platform:uploads.warnfreepercent`, `warnfreegb`, `reservepercent` and `reservegb`, where -1 selects the
default and 0 switches that part of the limit off. Files that sysops upload in the backend are never refused for lack of
disk space, except images they add to a rich text document.

For module developers:
- `createUploadSession` throws an `UploadRefusedError` (exported by `@webhare/services`) when it refuses an upload. Its
  `code` is `upload-too-large` if a smaller upload would be accepted, or `disk-space` if all uploads are refused. The
  upload endpoint answers chunks it refuses with HTTP status 507, which `@webhare/upload` doesn't retry. RPCs that pass a
  manifest to `createUploadSession` should catch `UploadRefusedError` and turn its `code` into a message their users
  understand, instead of letting the RPC fail with a generic error.
- `getUploadedFile` throws an `UploadRefusedError` with code `disk-space` if there isn't enough space left to store all
  files of the upload. `GetUploadedFile` in HareScript throws an `UploadRefusedException` (in
  `mod::system/lib/webserver.whlib`) with the same `code`. Tollium's uploads and the file and image fields in forms
  handle this, but code that calls these functions itself should catch it and tell its users. The upload isn't lost: the
  file can be retrieved again once there is enough space, until the upload session expires.
- If a file in a form is refused, a form RPC (`invokeRPC`) fails before its handler runs. A form handler that skips the
  validation of its fields, eg. with `BeginWork([ validate := OBJECT[] ])`, isn't told that a file is missing.
- `createUploadSession` now rejects a manifest with file sizes that aren't non-negative integers, and drops any members
  of the manifest other than the `name`, `size` and `type` of its files.
- Pass `ignoreDiskLimits: true` to `createUploadSession` for uploads by users who manage the server and must be able to
  upload when the disk is nearly full.
