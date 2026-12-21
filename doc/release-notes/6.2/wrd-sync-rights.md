## Breaking changes

### The WRD sync service requires `wrd:read` for all calls
The `RunWRDQuery` and `ListTypeEntities` calls of the `wrd/sync` web service now require the `wrd:read` right on the
schema, like `GetSyncInstructions` already did. Make sure accounts and tokens that call `RunWRDQuery` directly (eg. for
the webshop's order sync) have `wrd:read` on the schema.
