## Other API additions

- `WebRequest.formData()` in `@webhare/router` now handles `multipart/form-data` requests correctly:
  - It returns all uploaded files, and keeps files and fields in their original order.
  - Text fields larger than 1 MiB are no longer truncated.
  - The name of a file is now empty instead of `undefined` if no file was selected.
  - Invalid multipart data now rejects the returned promise instead of causing an uncaught exception.
