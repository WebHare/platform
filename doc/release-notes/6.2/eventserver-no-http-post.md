## Breaking changes

### Messages can no longer be posted to `/wh_events/` over HTTP
The event server at `/wh_events/` no longer accepts messages over HTTP (a `POST`, or a `GET` with `method=post`): it
answers these with `405 Method Not Allowed`. Anyone could compute the token these posts needed, so anyone could send
messages, such as notifications, to logged-in backend users.

Listening to `/wh_events/` still works. Send messages from the server with the `wh:eventserver` broadcast event
(eg. `BroadcastEvent("wh:eventserver", [ groupid := ..., data := ... ])`), which is what WebHare itself uses. The
`broadcastMessage` method of `@mod-system/js/net/eventserver` and `GetEventServerToken` in
`mod::system/lib/internal/webserver/eventserver.whlib` have been removed.

The group names the backend shell listens to are now derived from the server's secret, so they can't be guessed, and
the backend only hands them out to logged in users. This changes them, which only matters to code that computed them
itself instead of calling `GetBroadcastAllTarget` or the user's `GetBroadcastTarget`. As the names depend on the
cookie secret, backend tabs that are open while you rotate it (`wh auth rotate-secrets`) stop receiving notifications
until they're reloaded.
