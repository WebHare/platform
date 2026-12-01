## Other API additions
- `ErrorCollector` in `@webhare/std`: its `attempt()` method runs a callback or handles a promise like `attempt()` does,
  but records the error, so eg. cleanup code can run all its steps before `throwIfAny()` reports the failures
