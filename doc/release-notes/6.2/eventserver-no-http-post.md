## Breaking changes

### Messages can no longer be posted to `/wh_events/` over HTTP
The event server at `/wh_events/` no longer accepts messages over HTTP (a `POST`, or a `GET` with `method=post`): it
answers these with `405 Method Not Allowed`. Anyone could compute the token these posts needed, so anyone could send
messages, such as notifications, to logged-in backend users.

Listening to `/wh_events/` still works. Send messages from the server with the `wh:eventserver` broadcast event
(eg. `BroadcastEvent("wh:eventserver", [ groupid := ..., data := ... ])`), which is what WebHare itself uses. The
`broadcastMessage` method of `@mod-system/js/net/eventserver` and `GetEventServerToken` in
`mod::system/lib/internal/webserver/eventserver.whlib` have been removed.

