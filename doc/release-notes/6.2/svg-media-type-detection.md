## Graphics

### SVGs without an XML declaration are recognized
Files that start with an `<svg` root element are now recognized as `image/svg+xml`, even without an `<?xml ...?>`
declaration:

- The TypeScript WHFS and WRD APIs now store such an SVG as `image/svg+xml` when it's stored as
  `application/octet-stream`. Its unified cache links get a `.svg` extension instead of `.bin`.
- HareScript's `ScanBlob` and `WrapBlob` now return `image/svg+xml` instead of `text/plain` for such an SVG. In WHFS it
  then becomes an image file instead of a plain text file, and a WRD image field accepts it.
- `ScanBlob` and `WrapBlob` also recognize an SVG named `*.svg` or `*.xml` that has no `xmlns` attribute (it was
  `text/xml`), and skip comments and an SVG doctype before the `<svg` root element, just like the TypeScript APIs.
- `GetExtensionForMimeType("image/svg+xml")` now returns `.svg` (it returned an empty string), so `WrapBlob` gives
  these files a `.svg` extension.

Code that sends every `image/*` file to the image cache or to sharp should skip `image/svg+xml`, as these can't be
resized. SVGs with an XML declaration already got this media type. Files that are already stored keep their scan data.
