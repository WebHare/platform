## Breaking changes

### Failing `onBeforeRollback` handlers no longer stop the rollback
When an `onBeforeRollback` handler (registered through `onFinishWork`) threw, `rollbackWork()` passed on the error but
left the work open: the database transaction and its locks stayed in place, the work's mutexes were kept and the
remaining finish handlers didn't run. The transaction is now always rolled back, the mutexes are released and the other
`onBeforeRollback`, `onAfterPrepare` and `onRollback` handlers always run, also when the `ROLLBACK` itself fails (eg.
because the connection broke). The error is thrown afterwards. Code that caught that error and then continued or
retried with the work still open has to start new work with `beginWork()`.

Closing a code context (or a worker) with open work now always closes its database connection, even when an
`onBeforeRollback` or `onRollback` handler throws. Before, the connection stayed open.
