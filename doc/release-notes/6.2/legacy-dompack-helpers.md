## Deprecations
- The functions in `dompack/extra/browser` and `dompack/extra/preload` are deprecated. Use these functions from
  `@webhare/dompack` instead:
  - `getBrowser()` for `getName()`, `getVersion()`, `getPlatform()`, `getDevice()` and `getTriplet()`
  - `loadImage()` and `loadScript()` for `promiseImage()` and `promiseScript()`. These return the `<img>` or `<script>`
    node itself
  - `loadCSS()` for `promiseCSS()` and `promiseNewLinkNode()`
