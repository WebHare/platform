## Other new `wh` commands
- `wh user` manages the users of the primary user management schema, or of another schema with `--schema`:
  - `wh user add <login>` creates a user, with optional `--password` (or `--password-stdin`), `--unit` and `--sysop`
  - `wh user get <user>` describes a user (in YAML, or JSON with `--json`)
  - `wh user disable-2fa <user>` removes a user's two-factor authentication, eg. after losing their authenticator
  - `wh user reset-password <user>` prints a link with which the user can set a new password, like 'Get reset link' in
    the user management application. Pass `--url` for users of schemas other than the primary one

## Deprecations
- `wh users` is replaced by `wh user`. Use `wh user add` instead of `wh users adduser` and `wh user get` instead of
  `wh users getuser`. Note that `wh user get` doesn't show the authobject id.

## Other API additions
- `wh user add` logs the `platform:createuser` audit event, like the user management application
