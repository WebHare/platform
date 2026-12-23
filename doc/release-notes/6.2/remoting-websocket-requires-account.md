## Breaking changes

### WebHare remoting over websockets requires a WebHare account
Websocket connections to `/wh_services.whsock/<module>/<service>/` are now refused with a `403` unless the
`<webservice>` has `requirewhaccount="true"` in its `moduledefinition.xml`. This applies to services with the
`whremoting` transport that can be used without a WebHare account.

These services are still available through `/wh_services/<module>/<service>/`. If you invoke one with
`InvokeRemoteFunction` or `InvokeRemoteFunctionWithBrowser` and a `/wh_services.whsock/` URL, change the URL to
`/wh_services/`, or add `requirewhaccount="true"` to the service if all its users have a WebHare account.
