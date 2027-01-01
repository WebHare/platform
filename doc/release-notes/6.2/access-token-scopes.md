## Breaking changes

### Access tokens that are limited to WRD exports only work for WRD sync
WebDAV and web services with `requirewhaccount="true"`, including those in your own modules, now only accept access tokens
with the `system:sysop` or `platform:sysop` scope. They used to accept tokens with only the `platform:wrd.export` scope
too. WRD sync still accepts those, and app passwords are not affected.

If you connected to another WebHare for WRD sync, the Publisher's synced folders and the module deployment tools will ask
you to authorize a new connection to that server. `wh devkit:push` reports `insufficientscopes` until you do. An older
WebHare that connects to an updated server doesn't ask for this but reports an error. Remove the server from its list of
connections there and add it again.
