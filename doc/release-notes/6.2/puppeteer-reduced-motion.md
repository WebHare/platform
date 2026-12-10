## Other API additions
- `launchPuppeteer()` and `connectSharedPuppeteer()` in `@webhare/deps` accept a `reducedMotion` option that
  emulates `prefers-reduced-motion: reduce` in all pages, including popups
- `openTestPuppeteer()` in `@webhare/test-backend` now emulates reduced motion by default, so animations and the
  backend's view transitions don't swallow clicks. Use `openTestPuppeteer({ reducedMotion: false })` to test them
