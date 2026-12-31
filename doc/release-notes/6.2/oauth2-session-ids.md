## Breaking changes

### The `oauth2session` of an OAuth2 or OpenID Connect login differs from its `state`
After the provider sends the user back to WebHare, the result of the authorization gets a new session id. The final URL
receives this new id in its `oauth2session` parameter. The `state` that was sent to the provider can't be used to get the
tokens or to log in.

Code that reads `oauth2session` from the URL keeps working. If your module takes the `state` from the authorize URL and
uses it later as `oauth2session`, change it to read `oauth2session` from the URL the user returns to.

The URL that completes an OpenID Connect login in WebHare (`/.wrd/endpoints/oidc.shtml`) now works only once. Opening it
again returns a `410 Gone`. It returns a `403 Forbidden` if the page the user returns to is on another host, or uses
another WRD schema than the one that contains the OpenID Connect provider.
