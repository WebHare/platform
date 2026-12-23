## Breaking changes

### Web services always apply their `<accesscheck>`
The `<accesscheck>` of a `<webservice>` in `moduledefinition.xml` was ignored if the service didn't also have
`requirewhaccount="true"`. It's now applied to every call. A service without `requirewhaccount="true"` doesn't
log in its users, so it refuses calls with a `403` unless another access rule for the URL (eg. one that protects the
whole site) already logged in a user who passes the check.

Add `requirewhaccount="true"` to the service if its users have a WebHare account and log in with an `Authorization`
header, or remove the contents of the `<accesscheck>` if the service must be public. `wh checkmodule` warns about these
services.

### Stricter URLs for web services
Requests to `/wh_services/` and `/wh_services.whsock/` with a path that contains `.`, `..` or empty segments (`//`) or a
backslash, escaped or not, are refused with a `400`. A `;` is now part of the path, so don't use it to add parameters
to the URL.

### Invalid `Host` headers are refused
The webserver answers requests with a `Host` header that contains whitespace, a control character or one of `/`, `\`,
`?`, `#` and `@` with `400 Bad Request`.
