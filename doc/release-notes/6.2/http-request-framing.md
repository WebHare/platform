## Breaking changes

### Stricter HTTP request framing
The webserver now answers requests with ambiguous or invalid framing with `400 Bad Request` and closes the
connection. This applies to requests that:

- send a `Transfer-Encoding` other than `chunked`, including `identity`, a list of codings or a repeated
  `Transfer-Encoding` header
- send both `Content-Length` and `Transfer-Encoding`
- send several `Content-Length` values that differ, or a value that isn't a plain decimal number
- use a chunk size, chunk delimiter or trailer line that doesn't end in CRLF

Trailer fields after a chunked body are ignored. Clients and proxies that send `Transfer-Encoding: identity` must
leave the header out instead. If you run WebHare behind your own proxy or load balancer, check that it doesn't send
`Transfer-Encoding: identity`.
