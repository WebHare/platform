## Breaking changes

### Forms limit the size of uploaded files
File, image and rich text fields in forms now limit the size of the files a visitor can upload. Until now any size was
accepted.

- File and image fields accept files of at most 100 MB, unless the field sets its own limit. Forms that are expected to
  receive larger files stop accepting them after upgrading, until you raise the limit of those fields or the server's
  default.
- A field sets its own limit, higher or lower, with `maxfilesize` (in MB): the `maxfilesize` attribute of `<upload>`,
  `<imgedit>` and `<rtdedit>` in a form definition, the 'Maximum file size' setting of the field in the form editor, or
  the `maxfilesize` property of the field in HareScript. For a rich text field it limits the images added to the
  document, and defaults to 20 MB as before. Pasted images are never larger than 20 MB, whatever the limit says.
- No field accepts files larger than the server's maximum of 1000 MB, whatever its own limit says.
- The server's default and maximum are the registry keys `publisher:forms.defaultmaxfilesize` and
  `publisher:forms.maxfilesize` (in MB), eg. `wh registry set publisher:forms.defaultmaxfilesize 250`.
  You can also set them in the 'Uploads' tab of the global settings. The limit a browser applies is part of the page, so
  republish static pages with a form in them after you change it.

The browser refuses a file that is too large when it is selected, the server refuses to open an upload session for it
and refuses it again when the form is submitted.

### Form uploads are requested for a specific field
The anonymous `requestUpload` RPC of the `publisher:formsts` service, which gave anyone an upload session for files of
any size without checking that the form existed, has been removed together with that service. The browser now asks
the form's field for permission to upload (`requestUpload` of `/wh_services/publisher/forms`), and the field checks the
number of files and their size.

- These requests, together with those for images in rich text fields, are limited to 30 per minute per IP address (per
  /64 for IPv6), set by the registry keys
  `publisher:forms.ipuploads_maxhits` and `publisher:forms.ipuploads_timeperiod` (in seconds). Above the limit the
  server answers HTTP 429. Like the limits on form submissions, they are suspended while
  `publisher:forms.disableratelimits` is in the future.
- Pages with a form must be loaded with the current JavaScript: a browser that still runs the previous version of a
  site's asset pack can't upload files until the page is reloaded.
- A custom form field (a HareScript objecttype that extends `FormFieldBase`, but not `FileEditFieldBase`) that receives
  files uploaded with the form's value must override `RequestFileUpload` to check and accept the manifest. Without it
  the upload is refused with `Field '...' doesn't accept uploaded files`. Return the instructions of
  `createUploadSession` (from `@webhare/services`, called with `CallJS`) in snake case, or a record with a `refused` code
  to refuse the upload and tell the visitor why (see the documentation of `RequestFileUpload`).
- `RequestRTDImageUpload` and `GetUploadedRTDImageURL` take a `maxsize` option, and the rich text editor (`createRTE`) a
  `maxImageSize` option.

### Forms explain why an upload failed
If a file can't be uploaded when a form is submitted, the form now shows the reason at the field, eg. that the server
doesn't accept files at the moment. Until now the visitor saw nothing.

- Such a submission now counts as a failed one: the form fires `wh:form-failed` (with the error in `errors`) and calls
  `onSubmitFailed`, instead of firing `wh:form-exception`, calling `onSubmitException` and rejecting the promise returned
  by `submit()`. Form analytics receive a `failed` event instead of an `exception` event.
- `buildFormSubmission` from `@webhare/forms` throws a `FormUploadError` if a file can't be uploaded. Its `code` tells
  why: `disk-space`, `upload-too-large`, `file-too-large` or `failed`.
