## Tollium

### Running applications come from the `tollium:apps` service
The *Applications* and *Users* dashboard panels and `wh tollium:activeapps` now get the running applications from the
`tollium:apps` service instead of asking every application starter. `wh tollium:activeapps` prints a table (or JSON
with `--json`), and no longer has a `--showmode` option. The *Users* panel fetches the statistics of an application
(memory use, instructions) when you select it, and no longer shows the total memory use of all applications.
