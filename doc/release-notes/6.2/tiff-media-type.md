## Graphics

### TIFF images keep their media type
The TypeScript APIs (eg. `ResourceDescriptor.from` with `getImageMetadata`) and `ScanBlob` on WASM now recognize TIFF
images as `image/tiff`. They used to report `application/octet-stream`. Files that are already stored keep their scan
data.
