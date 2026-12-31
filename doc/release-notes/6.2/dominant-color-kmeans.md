## Breaking changes

### `ResourceDescriptor.import()` checks `dominantColor`
`ResourceDescriptor.import()` and `setData` now check the `dominantColor` of a resource: it must be `#RRGGBB`,
`transparent` or empty. Other values used to be stored as is, and now throw a `SetDataError`. The `dominantColor`
setter now also accepts `transparent`.

## Graphics

### Dominant colors are found the way native HareScript did
The dominant color of images scanned by the TypeScript APIs (eg. `ResourceDescriptor.from` with `getDominantColor`, and
files stored through WHFS or WRD) and by HareScript running on WASM (eg. `ScanBlob` and `WrapBlob`) is found with the
same k-means clustering that native HareScript used, instead of sharp's `stats()`. sharp counted pixels in a coarse color
grid, so it gave colors like `#080808` and `#F8F8F8`. Now it's the average color of the largest group of similar pixels,
eg. `#020000` and `#EAECEF`. Images that are (nearly) completely transparent now get `transparent`, like in native
HareScript. Before, only completely transparent black images got `transparent`.

Newly scanned images may get a different dominant color than before. Images that are already stored keep their scan
data. If a test compares dominant colors, update its expected values. The colors can differ slightly from the ones native
HareScript used to find (eg. `#F0F1EB` instead of `#EFF0EB`), because libvips shrinks images a bit differently.
