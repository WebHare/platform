## Other API additions
- `test.doubleClick(element, options)` in `@webhare/test-frontend` double clicks an element in a single gesture. Use it
  instead of two `test.click()` calls, which only become a double click when they happen less than 100ms apart. The
  second `click` event of a double click now also has `detail` 2, as in browsers
