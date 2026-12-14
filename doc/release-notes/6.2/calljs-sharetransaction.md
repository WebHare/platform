## Other API additions
- `CallJS` in native HareScript accepts `sharetransaction := TRUE` to run the JavaScript function's queries in the
  caller's primary transaction, so it sees and joins the caller's uncommitted work (WASM HareScript always does this).
  Only the caller can begin, commit or roll back that work: in the function `beginWork`, `commitWork`, `rollbackWork`,
  `onFinishWork` and locking mutexes throw, and `broadcastOnCommit` broadcasts when the caller commits. WHFS and WRD
  updates made by JavaScript pass their changes on to the caller's WHFS and WRD commit handlers. APIs that run
  HareScript code to do their work, such as `createSchema`, `extendSchema` and `recycle()`, don't work in a shared
  transaction yet
- `canRegisterFinishHandlers()` in `@webhare/whdb` tells whether `onFinishWork` can be used now: work must be open,
  and not be owned by a `CallJS` caller that shares its transaction
