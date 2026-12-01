## Debugging

### `wh debug list-enabled-flags`
`wh debug list-enabled-flags` prints the currently enabled debug flags, one per line. Add `--process <pid>` to list the
flags of a specific JavaScript process. `wh debug enable` and `wh debug disable` now autocomplete flag names
(`disable` also suggests flags that are enabled but undocumented).

### `DebugFlags` exported from `@webhare/env`
The `DebugFlags` type (the type of `debugFlags`) is now exported from `@webhare/env`. Import it from there instead of
from `@webhare/env/src/envbackend`.
