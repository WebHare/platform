## Breaking changes

### `@webhare/upload` fails the upload when the server rejects a chunk
In the browser, `upload()` ignored the HTTP status of chunk uploads, so a chunk the server rejected could result in a
damaged file without any error. It now throws an `UploadError` (after retrying network errors and HTTP 408, 429 and 5xx
responses). Code calling `upload()` in the browser should catch this error and tell the user.

## Other API additions

### `@webhare/upload` retries failed chunks and can resume uploads
`MultiFileUploader` and `SingleFileUploader` now retry a chunk that fails because of a network error or an HTTP 408,
429 or 5xx response, up to 5 attempts with an increasing delay. Configure this with the new `retry` option of
`upload()`, and use `onRetry` to tell the user a retry is coming. When the upload still fails, `upload()` throws an
`UploadError` with the HTTP `status` (0 for a network error), and `retryable` set if the failure was temporary.
Calling `upload()` again with the same instructions resumes the upload: chunks the server already accepted aren't sent
again.

Older WebHare versions answer an invalid chunk with an HTTP 500, which this version's uploader retries before it
fails.

To test how your code deals with failing uploads, pass `debugFailures` to `createUploadSession`, or enable the
`upload-flaky` (every chunk fails once) or `upload-fail` (the second chunk of every file keeps failing) debug flags.
