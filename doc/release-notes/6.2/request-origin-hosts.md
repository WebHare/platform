## Breaking changes

### `Origin` and `Referer` headers only select known hostnames
`GetWebOriginURL` (HareScript) now only uses the `Origin` or `Referer` header if it refers to the host of the current
request, or to a hostname that is explicitly configured for one of the webservers. Otherwise it uses the URL of the
request itself. Forms use this to determine the URL of the page they're on.

`getOriginURL()` in TypeScript (on `WebRequest` and on the `RPCContext` of RPC services) checks these headers the same way,
but returns `null` if they refer to an unknown hostname. RPC services that are called from pages on another site, eg. a
frontend that isn't hosted by this WebHare, can no longer use it to get the URL of that site.

The mails sent by the built-in 'forgot password' and 'change email' pages link to the webserver's own base URL if the
visitor used a hostname that only matches a wildcard (eg. `*.example.com`), a port that isn't configured in WebHare, or
`http:` on a webserver with a `https:` base URL. If the base URL itself has a wildcard hostname, they link to an alias
without wildcards that isn't an IP address. If there is no such alias either, these pages fail with an error and don't
send a mail. On the rescue port they link to the webserver that hosts the WebHare backend, unless the visitor used the
port's own base URL (`http://127.0.0.1:<port>/`).

Confirming an email address change requires a login. If the link in the mail goes to a hostname where the user isn't logged
in yet, it now shows the login page first and confirms the change after the login. Pages that call `GetWRDAuthPages` with
`fallbacktologin := FALSE` still lose the link: users have to open it again after logging in.

You need to act if:

- a proxy in front of WebHare uses another public hostname than it passes on to WebHare. Add the public hostname as the
  webserver's base URL or as an alias, or have the proxy pass on the original `Host` header. A webserver that listens
  on its own port has no aliases: set its base URL to the public URL.
- users should receive password reset or change email links on a hostname that only matches a wildcard. Add that hostname
  as an alias.
- a webserver with a wildcard hostname in its base URL has 'forgot password' or 'change email' pages. Add at least one
  hostname without wildcards as an alias. A webserver that listens on its own port has no aliases: change its base URL.
- HareScript code uses `GetWebOriginURL` to check whether a request came from a trusted site, eg. to decide whether to send
  an `Access-Control-Allow-Origin` header. It now returns the URL of the request itself for unknown origins, so such a check
  may pass. Compare the `Origin` header (`GetWebHeader("Origin")`) with the expected origin instead.
