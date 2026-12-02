## Breaking changes

### Table output of `wh` commands
`wh` commands that print a table (eg. `wh site list`, `wh registry list`, `wh devkit:container list` and
`wh whfs show-usage`) no longer use Node's `console.table`. They print plain columns separated by spaces,
without box drawing characters or an index column, so the output can be copied and filtered with tools like `grep`.
Columns that only contain numbers are right-aligned (sizes such as `12.34 MB` are text, so they're not), dates are
shown as ISO 8601 and newlines in values as `⏎`. If you parse the output of these commands in scripts, use their
`--json` option (`--format json` for `wh db showusage`). `wh service list`, `wh debug list-global-ports` and
`wh validate --tids` don't have one yet.
