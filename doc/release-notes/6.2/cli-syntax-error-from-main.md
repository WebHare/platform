## Command line tools

### `CLISyntaxError` and `CLIShowHelp` thrown from `main()`
When the `main()` of a command run with `runCli` from `@webhare/cli` throws a `CLISyntaxError`, `runCli` now prints the
error and the help of the command and sets exit code 1, just like it does for a `CLISyntaxError` thrown while parsing
arguments. A `CLIShowHelp` thrown from `main()` prints the help. Previously both ended up as an unhandled rejection with
a stack trace. Other errors, including `CLIConfigError`, are still not handled by `runCli`.
