## Breaking changes

### wrdauth page plugin: `getLogin()` renamed to `getLoginName()`
The `getLogin()` method of the TypeScript wrdauth page plugin (`getPlugin("platform:wrdauth")`) has been renamed to
`getLoginName()`. Update any page that calls `getLogin()`.
