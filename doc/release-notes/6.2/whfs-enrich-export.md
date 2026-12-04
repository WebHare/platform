## WHFS
- `whfsType(...).enrich()` in `@webhare/whfs` accepts export options, eg. `enrich(rows, "id", ["data"], { export: true })`
  returns the members in their export format, like `get(id, { export: true })`. The new `enrichBySettingId()` does
  the same for embedded instances (eg. widgets in rich text), taking setting ids as `getBySettingId()` does
