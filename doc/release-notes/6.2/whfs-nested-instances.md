## WHFS
- `whfsType(...).set()` in `@webhare/whfs` no longer deletes the values of the members it sets from instances nested in
  an instance of the same type (eg. the `str` member of a widget inside an `instance` or rich text member of a widget of
  the same type), and `enrich()` no longer returns array members of such nested instances twice. Values that were
  deleted this way before the upgrade can't be restored. HareScript's `SetInstanceData` wasn't affected.
