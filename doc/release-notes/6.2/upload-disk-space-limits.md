## Uploads

### `createUploadSession` validates the upload manifest
For module developers:
- `createUploadSession` now rejects a manifest with file sizes that aren't non-negative integers, and drops any members
  of the manifest other than the `name`, `size` and `type` of its files.
