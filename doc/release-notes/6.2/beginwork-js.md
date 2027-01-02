## Other API additions
- `GetPrimary()->BeginWork([ js := TRUE ])` lets native HareScript run its work in JavaScript, so HareScript and the
  JavaScript functions it calls with `CallJS` share one transaction: each side sees the other's uncommitted changes,
  and the HareScript commit or rollback covers both. WASM HareScript already worked this way.
  - Only HareScript can commit or roll back this work: `commitWork()` and `rollbackWork()` throw for JavaScript code
    called from it.
  - WHFS and WRD changes made by both sides are combined in the same events when the work commits.
  - `IsJSTransaction()` on a transaction tells whether its current work is run by JavaScript. It's always TRUE for the
    primary transaction in WASM.
  - `BeginWork` of Tollium screens and background tasks accepts the same option: `this->BeginWork([ js := TRUE ])`.
    If the database is read-only the returned work has already failed, so check `work->HasFailed()` before using
    `CallJS`.
  - Every query becomes a round trip to the CallJS service, so use it for work that needs to share changes with
    JavaScript, not for query-heavy code. `WaitForChangesIndexed()` isn't supported in this work.
  - Queries in this work have no command timeout and can't be cancelled by aborting the script yet.
