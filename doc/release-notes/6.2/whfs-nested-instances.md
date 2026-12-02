## Breaking changes

### `getBySettingId()` checks the type of the instance
`whfsType(type).getBySettingId(id)` in `@webhare/whfs` now throws if setting `id` isn't an instance of `type`, like
HareScript's `GetInstanceDataByDirectRef` already did. Before, it returned the default values of `type`.

## WHFS
- `whfsType(...).set()` in `@webhare/whfs` no longer deletes the values of the members it sets from instances nested in
  an instance of the same type (eg. the `str` member of a widget inside an `instance` or rich text member of a widget of
  the same type), and `enrich()` no longer returns array members of such nested instances twice. Values that were
  deleted this way before the upgrade can't be restored. HareScript's `SetInstanceData` wasn't affected.
