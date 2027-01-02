## Command line tools

### `wh devkit:lintchanged --since <ref>`
`wh devkit:lintchanged` can now also check the files changed by commits. With `--since origin/main` it checks everything
that changed since the current branch split off from `origin/main`, including staged and unstaged changes.
