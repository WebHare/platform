## Command line tools

### Subcommand aliases in `@webhare/cli`
Subcommands of a command run with `runCli` from `@webhare/cli` can now list `aliases`: other names that also invoke
the subcommand, eg. to keep an old name working after renaming it. Aliases are not shown in help output or
autocompletion. Use `deprecatedAliases` instead to also print a warning telling the user to switch to the real name.
You no longer need a hidden duplicate subcommand or remapping `process.argv` to keep an old name working.
