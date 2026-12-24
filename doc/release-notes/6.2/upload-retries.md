## Breaking changes

### `@webhare/upload` fails the upload when the server rejects a chunk
In the browser, `upload()` ignored the HTTP status of chunk uploads, so a chunk the server rejected could result in a
damaged file without any error. It now throws an `UploadError` (after retrying network errors and HTTP 408, 429 and 5xx
responses). Code calling `upload()` in the browser should catch this error and tell the user.

## Other API additions

### `@webhare/upload` retries failed chunks and can resume uploads
`MultiFileUploader` and `SingleFileUploader` now retry a chunk that fails because of a network error or an HTTP 408,
429 or 5xx (except 507) response, up to 5 attempts with an increasing delay. Configure this with the new `retry` option of
`upload()`, and use `onRetry` to tell the user a retry is coming. When the upload still fails, `upload()` throws an
`UploadError` with the HTTP `status` (0 for a network error), and `retryable` set if the failure was temporary.
Calling `upload()` again with the same instructions resumes the upload: chunks the server already accepted aren't sent
again.

Older WebHare versions answer an invalid chunk with an HTTP 500, which this version's uploader retries before it
fails.

To test how your code deals with failing uploads, pass `debugFailures` to `createUploadSession`, or enable the
`upload-flaky` (every chunk fails once) or `upload-fail` (the second chunk of every file keeps failing) debug flags.

## Tollium

### Failed uploads show an error and can be retried
When an upload in the backend (eg. in the Publisher) fails after the automatic retries, an error dialog now asks the
user to check their internet connection, with buttons to retry or cancel the upload. Retrying continues where the
upload stopped. An upload that can't succeed on a retry (eg. one the server rejected as invalid) shows an error with
only a Close button. Before, the upload dialog disappeared without any message.
