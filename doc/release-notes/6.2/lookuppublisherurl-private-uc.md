## Publisher and siteprofiles
- `LookupPublisherURL` now resolves unified cache URLs (`/.uc/…`, `/.wh/ea/uc/…`) to files in `/webhare-private/`
  (eg. files of WRD schemas) to that file, with `site` set to 0, like the TypeScript `lookupURL` already did. It used
  to return the site hosting the URL. Code that uses the `site` of such a lookup must handle 0.
