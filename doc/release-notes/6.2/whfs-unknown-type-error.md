## WHFS

### Unknown WHFS types report a `WHFSError` with code `unknown-type`
`describeWHFSType` and `WHFSObject.update({ type })` now throw a `WHFSError` with code `unknown-type` instead of a plain
`Error` when a type doesn't exist. For a type id the message includes the type's name if it's still in the database,
eg. `No such type: '#1633' (type 'http://example.net/xmlns/mytype' is not defined by any siteprofile)`. Code that
switches over all `WHFSErrorCode` values needs to handle the new code.

The WHFS API (`/whfs/object`) now reports unknown types with code `unknown-type` instead of an internal error (or
`invalid-argument` when creating an object): 409 when the object's own stored type is no longer defined and the request
needs it (reading its instances, or replacing a file's `data`), 400 when the request asks for a type that doesn't exist.
Other updates still work on objects whose type is no longer defined, so such objects can be repaired through the API.
