## Graphics

### `ScanBlob` applies the orientation of PNG and TIFF images
`ScanBlob` and `WrapBlob` now swap the width and height of PNG and TIFF images whose EXIF orientation rotates them by 90
or 270 degrees, as they already did for JPEG images and as `ResourceDescriptor` does. Images that are already stored keep
their dimensions until they're scanned again.

The native resize functions (eg. `GfxResizeImageBlobWithMethod` and `CreateResizedCanvasFromBlob`) now apply the EXIF
orientation of PNG and TIFF images too, as they already did for JPEG images.
