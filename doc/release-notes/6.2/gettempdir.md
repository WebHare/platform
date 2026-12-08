## Other API additions
- `getTempDir()` in `@webhare/services` returns the directory for WebHare's temporary files: `WEBHARE_TEMP` if set,
  otherwise the `tmp/` directory in the data root. Unlike the system's temporary directory it's on the same filesystem as
  the rest of the data, so use it for large temporary files, eg. with `storeTempFile(name, data, { dir: getTempDir() })`.
