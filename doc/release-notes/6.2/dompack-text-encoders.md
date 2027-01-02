## Breaking changes

### Text encoders removed from `dompack/types/text`
The deprecated functions `encodeHTML()`, `encodeValue()` and `decodeValue()` have been removed from `dompack/types/text`.
Use these functions from `@webhare/std` instead:
- `encodeString(str, 'html')` for `encodeHTML()`. It returns `<br>` instead of `<br />` for newlines
- `encodeString(str, 'attribute')` for `encodeValue()`
- `decodeString(str, 'attribute')` for `decodeValue()`, or `decodeString(str, 'html')` if `<br>` should be decoded to a newline

## Deprecations
- `encodeTextNode()` in `dompack/types/text` is deprecated. Use `encodeString(str, 'html')` from `@webhare/std` instead, which
  also converts newlines to `<br>`
