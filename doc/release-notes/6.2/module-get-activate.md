## Command line tools

### `wh module get` activates the module
When WebHare is running, `wh module get` now activates a module after cloning it and installing its npm packages, the
same way `wh module install` activates an uploaded module. This also starts the module's poststart runonce scripts,
which used to wait for the next restart of WebHare, and the startup scripts of all modules (as `wh module install`
does). They run in the background, so they may still be running when the command finishes. Their output and errors go to the servicemanager log (`wh catlog servicemanager`),
and a runonce script that fails is tried again at the next start.

When you fetch several modules in one command, all of them are cloned and get their npm packages before the first one
is activated. Modules are activated in the order you list them, so list a module after the modules it depends on.

`wh module get` now exits with code 1 if activating a module fails, eg. because its module definition is invalid. It
still continues with the other modules. Failures of `wh fixmodules`, `wh apply` and asset pack compilation are
reported but don't change the exit code, as before.
