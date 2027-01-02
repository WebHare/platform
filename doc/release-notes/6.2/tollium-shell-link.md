## Breaking changes

### The backend shell no longer listens to `/wh_events/`
The backend shell now receives its notifications and menu and dashboard refreshes over its link with the new
`tollium:apps` service, which only sends them to the shells of the users they're meant for. `BroadcastToAllSessions`
and the `BroadcastToClient` method of users send a server-side `tollium:shell.push` event instead of a `wh:eventserver`
event, so they no longer reach anything listening to `/wh_events/`. The shell settings no longer contain `eventgroups`.
