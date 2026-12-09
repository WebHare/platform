## Server roles
Servers can now have roles, so one module can run differently on different servers, eg. only send newsletters from
one server of a cluster.

Modules declare the roles they offer in `moduledefinition.yml`. The full name of a role is `<module>:<tag>`:

```yaml
serverRoles:
  mailer:
    title: Mail server   # or tid: module.serverroles.mailer
```

A server's roles are set on the Server tab of the global settings or with `wh config roles add` and
`wh config roles remove`. Changing the roles applies the full configuration. The host can also set the roles with the
`WEBHARE_SERVERROLES` environment variable (full role names separated by spaces or commas), which overrides the
configured roles as long as it's set. `wh config roles list` lists all available roles and whether they're active, and
the dashboard shows the active roles below the server version.

WebHare also has built-in roles, which are always derived and can't be set: `platform:<dtapstage>` (eg.
`platform:production`), `platform:ci` if `WEBHARE_CI` is set and `platform:restored` in restore mode. They're added to
the other roles, never replace them.

The configured roles are stored in the database, so a backup restored onto another server brings them along. They
stay active in restore mode (`WEBHARE_ISRESTORED`), next to `platform:restored`. `wh exit-restore-mode` refuses to
continue while roles are configured, until you choose `--keep-serverroles` or `--clear-serverroles`.

Restrict configuration to servers with a role:
- In `moduledefinition.yml`, `ifWebHare` accepts `serverRoles`, eg. `ifWebHare: { serverRoles: ["mymodule:mailer"] }`.
  Use `not` to exclude servers with a role.
- In XML, use `ifserverroles="mymodule:mailer"` or `unlessserverroles="mymodule:mailer"`.

A rule applies if the server has any of the listed roles. Role names must be exact, masks aren't supported.

To check roles in code, use `hasServerRole()` and `getServerRoles()` from `@webhare/services`, or `HasServerRole()` and
`GetServerRoles()` from `mod::system/lib/configure.whlib`.
