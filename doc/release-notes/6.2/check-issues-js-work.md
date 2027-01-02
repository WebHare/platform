## Breaking changes

### `SnoozeIssue` and `UnsnoozeIssue` require work that is shared with JavaScript
`SnoozeIssue` and `UnsnoozeIssue` in `mod::system/lib/checks.whlib` now store their changes from TypeScript. Native
HareScript code that calls them must open its work with `GetPrimary()->BeginWork([ js := TRUE ])`, or with
`this->BeginWork([ js := TRUE ])` in a Tollium screen. Otherwise they throw an exception. HareScript that runs in the
WASM engine doesn't need to change.
