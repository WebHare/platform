## WHFS
- `GET /whfs/object` in the WebHare API now also returns `siteName` and `sitePath` for an object inside a site, and for
  such `children`. Links to these objects are exported as `site::<siteName><sitePath>`, so a client can recognize links
  into a folder it retrieved.
