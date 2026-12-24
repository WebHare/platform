## Graphics

### Native `ScanBlob` and `WrapBlob` find dominant colors using sharp
With `extractdominantcolor`, `ScanBlob` and `WrapBlob` from `wh::files.whlib` now use sharp for the dominant color in
native HareScript too, instead of WebHare's own image decoders. This also applies to images stored through the
HareScript WHFS and WRD APIs. Type and dimensions are still read from the image header.

- WebP and AVIF images now get a dominant color in native HareScript.
- Damaged images (eg. truncated JPEGs), images of 50 MB and up, and progressive JPEGs and other images that must be
  decoded completely in memory of more than 50 megapixels no longer get a dominant color. They keep their type and
  dimensions if their header is readable, also when running on WASM (which used to drop the dimensions of damaged images).
- Native HareScript has to call the `platform:calljs` service to find a dominant color. `ScanBlob` and `WrapBlob` throw if
  that service isn't available, eg. because it's restarting. The same goes for storing an image.
- Newly scanned images may get a slightly different color, eg. `#F0F1EB` instead of `#EFF0EB`. Images that are already
  stored keep their scan data. If a test compares dominant colors, update its expected values.
- The `mimetype` option now also overrides the detected type of images when running on WASM, as it already did in native
  HareScript.
