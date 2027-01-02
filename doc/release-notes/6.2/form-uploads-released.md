## Forms

### Uploaded files are released when a form submission is accepted
Files that a visitor uploads for a form's file or image field are kept in an upload session until the form has handled
them. That session used to stay around for a day. It is now closed, and its files are removed, as soon as the form
accepts the submission (unless the form's result contains a blob). After a failed submission the files are kept, so the
visitor doesn't have to upload them again.

An upload token can't be used again after a successful submission: `GetUploadedFile` then throws `No file found for
token`. This affects code that passes its own `uploadCache` to `buildRPCFormSubmission` and keeps it for a next
submission, and server code that reads an uploaded file by its token after the form's `Submit` has returned. Store what
you need during `Submit` instead.

If a submission refers to an uploaded file that is no longer available (eg. its session expired), the file or image
field now asks the visitor to upload the file again instead of failing the whole submission.
