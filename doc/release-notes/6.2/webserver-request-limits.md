## Breaking changes

### The webserver limits the size of requests
The webserver now refuses requests that are too large, and closes connections that send a request too slowly:

- Request bodies larger than 100 MB (the `Content-Length` or the total of all chunks) get a
  `413 Request Entity Too Large`. Url-encoded form posts may be at most 16 MB.
- A request line longer than 16 KB gets a `414 Request-URI Too Long`.
- More than 200 request headers, or more than 64 KB of headers in total, get a
  `431 Request Header Fields Too Large`.
- `multipart/form-data` bodies with more than 10000 parts, or nested deeper than a form can use, get a
  `400 Bad Request`.
- Only the first 10000 form variables and the first 1000 cookies of a request are used, the rest is ignored.
- The request line and headers must arrive within 60 seconds of the first byte, and while a request body is being
  received some data must arrive at least every 60 seconds. Otherwise the connection is closed.

This also applies to WebDAV: files larger than 100 MB can't be uploaded through WebDAV anymore. If you upload files
larger than 100 MB to WebHare in a single request, split them into parts.
