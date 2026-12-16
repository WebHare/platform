## Breaking changes

### HareScript loopback database transactions removed
`wh::dbase/loopback.whlib` has been removed. It let HareScript code implement a database driver itself
(`LoopbackTransaction`, `LoopbackCursor`, `CreateForwardingLoopbackTransactionFromObject`), so that tables bound to it
could be queried with SQL statements. The base objecttypes for such drivers, `TransactionBase`,
`TransactionCursorBase`, `ForwardingTransaction` and `ForwardingTransactionCursor`, have been removed from
`wh::dbase/transaction.whlib` as well. To query data from another source, read it into a record array and query that
instead, or use TypeScript.
