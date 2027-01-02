## Runtime issues in the dashboard

Code can now report problems it only discovers when they happen, and that periodic checks can't find. Use `reportRuntimeIssue`
from `@webhare/services` or `ReportRuntimeIssue` from `mod::system/lib/checks.whlib`. These issues are listed in the dashboard and
by `wh check` together with the issues found by checks, so they also show up in any monitoring based on `wh check`. You can report
a problem every time it occurs: an issue is stored once, and repeated reports only update when it was last seen.

Runtime issues close automatically if they haven't been seen for 30 days (or the period set by the code reporting it). You can also
use the new 'Dismiss' button in the dashboard once you've solved one. A dismissed issue returns, with its history, when it's reported
again. Use 'Snooze' for issues you want to ignore for a while.

After upgrading you may see new issues of these types:

- `platform:crypto.legacydecrypt`: WebHare received data that's still encrypted with Blowfish, eg. a cookie or link created by an
  older version or by a module that explicitly passes `algorithm` to `EncryptForThisServer` or `secretkey` to `UpdateWebCookie`.
  Support for Blowfish will be removed in a future version. The `scope` shows what the data is used for. The issue closes if no such
  data was seen for 90 days. Data that a module decrypts itself with `DecryptSignedData` isn't reported, so check your modules for
  that function too.
- `platform:captcha.configuration`: Friendly Captcha or Google reCAPTCHA rejects the configured keys, so visitors can't submit forms
  protected by a captcha. Check the keys in the keystore, and dismiss the issue after fixing them.
