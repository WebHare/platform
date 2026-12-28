## Breaking changes

### Web services always apply their `<accesscheck>`
The `<accesscheck>` of a `<webservice>` in `moduledefinition.xml` was ignored if the service didn't also have
`requirewhaccount="true"`. It's now applied to every call. A service without `requirewhaccount="true"` doesn't
log in its users, so it refuses calls with a `403` unless another access rule for the URL (eg. one that protects the
whole site) already logged in a user who passes the check.

Add `requirewhaccount="true"` to the service if its users have a WebHare account and log in with an `Authorization`
header, or remove the contents of the `<accesscheck>` if the service must be public. `wh checkmodule` warns about these
services.

### Ambiguous paths are refused
The webserver answers requests with one of the following in the path (the part of the URL before the `?`) with
`400 Bad Request`:

- a `.` or `..` segment, escaped or not, eg. `/a/../b`, `/a/%2e%2e/b` and `/a/..%2fb`
- a `#`, `\` or control character that isn't escaped
- a `%` that isn't followed by two hexadecimal digits

Browsers don't send these, except for an invalid `%` in a link. HTTP clients may: eg. the HareScript `WebBrowser` sends
`..` segments if they're in an absolute URL. Check any scripts, monitoring and API clients that build URLs themselves. A
path parameter of an API can no longer contain `../`, not even escaped: use a query parameter for such values.

### Stricter URLs for web services
Requests to `/wh_services/` and `/wh_services.whsock/` with an empty segment (`//`) or an escaped backslash in the path are
also refused with a `400`. A `;` is now part of the path, so don't use it to add parameters to the URL.

### Invalid `Host` headers are refused
The webserver answers requests with a `Host` header that contains whitespace, a control character or one of `/`, `\`,
`?`, `#` and `@` with `400 Bad Request`.
