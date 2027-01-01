## Breaking changes

### Web services and WebDAV no longer accept a WebHare account password
Logging in with only a username and password bypassed the second factor, so this is no longer possible for:

- Web services with `requirewhaccount="true"`, eg. `/wh_services/system/admin/`, `/wh_services/wrd/sync/` and services in
  your own modules. They now require an access token and answer anything else, including Basic authentication, with a
  `401` status. Connections between WebHare servers already use tokens, so this change doesn't affect them.
- WebDAV. Log in with an app password instead of your normal password. Existing app passwords keep working.

If you have scripts that call such a web service with a username and password, create a token for the user with `wh auth
create-api-token --scopes system:sysop --title "<name>" <login>` and send it in an `Authorization: Bearer <token>`
header. The token needs the `system:sysop` or `platform:sysop` scope, and the user still needs the rights the service
itself requires. For `/wh_services/wrd/sync/`, and for `Connect` in `/wh_services/system/admin/`, a token with only the
`platform:wrd.export` scope is enough. Tokens expire after 7 days by default: use eg. `--expires P1Y` or `--expires
never` to change that. HareScript code that calls such a service with a username and password in the URL should call
`SetAuthorization(<url>, "Bearer " || token)` on a `WebBrowser` and use `InvokeRemoteFunctionWithBrowser`.

If you use WebDAV with your normal password, create an app password with scope `system:webdav` under 'Create passwords for
apps and devices' in your personal settings.

`OpenMarshalledWebHarePeer` in `mod::system/lib/internal/webharepeers/remoteserverapi.whlib` only accepts `bearer:` tokens.
