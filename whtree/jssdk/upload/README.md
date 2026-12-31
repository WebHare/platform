# WebHare upload library

## Uploading blobs to WebHare

Client side

```typescript
import { SingleFileUploader, type UploadInstructions, type UploadResult } from "@webhare/upload";

//Prepares the upload. use requestFile(s) to show a picker to the user
const uploader = new SingleFileUploader(blob);
//Ask the server if it's okay to upload these files
const uploadinstructions = await backend.requestUpload(uploader.manifest);
//Run the actual upload. Options: onProgress, signal, retry, onRetry
const uploadedfile: UploadResult = await uploader.upload(uploadinstructions);
//Run an API call that does something with the just uploaded file
await backend.processUpload("slide:42", uploadedfile);
```

### Failing uploads
`upload()` retries a chunk that fails because of a network error or an HTTP 408, 429 or 5xx response (except 507, the
server has no disk space for the upload), up to 5 attempts with an increasing delay. Set `retry: { maxAttempts, initialDelay, maxDelay }` to change this, and use `onRetry` to
tell the user a retry is coming.

If the upload still fails, `upload()` throws an `UploadError` with the HTTP `status` (0 if there was no response).
Its `retryable` property tells whether the failure was temporary (eg. a network error or a 503). If it was, you can
offer the user to try again: calling `upload()` again with the same instructions resumes the upload, sending only the
chunks the server didn't accept yet.

To test this, pass `debugFailures` to `createUploadSession` (eg. `[{ offset: 0, times: 2 }]` fails the first chunk
twice), or enable the `upload-flaky` or `upload-fail` debug flags.

Server side API

```typescript
import { runInWork } from "@webhare/whdb";
import { createUploadSession, getUploadedFile, type UploadManifest, type UploadInstructions } from "@webhare/services";

export class MyApi {
  async requestUpload(manifest: UploadManifest): Promise<UploadInstructions> {
    return await runInWork(() => createUploadSession(manifest));
  }
  async processUpload(slide: string, upload: UploadResult) {
    const upl: File = await getUploadedFile(upload);
    // add code…
  }
}
```

Use `closeServerSession` with the original sessionid returned in the upload instruction to free the used space on the server side after processing the uploaded file. If not set
the session will be closed automatically after 24 hours.

If you need to access uploaded file from HareScript use `GetUploadedFile()` to access uploaded files by token and `CloseWebSession(uploadsession, "platform:uploadsession")` to close the session.
