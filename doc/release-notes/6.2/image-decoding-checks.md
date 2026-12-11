## Breaking changes

### sharp only loads JPEG, PNG, GIF, WebP, AVIF and TIFF images
WebHare now blocks all other image loaders in libvips (the image library behind sharp) as soon as it loads sharp,
because it processes images from untrusted sources. In WebHare's sharp build, this blocks SVG and the VIPS (`.v`)
format. Their loaders haven't been tested for security against untrusted input. Raw pixel data and images created with
`{ create: ... }` aren't affected.

- `createSharpImage` from `@webhare/deps` throws 'Input buffer contains unsupported image format' (or 'Input file
  contains unsupported image format' for a disk path) for an SVG. So do `createQRCode` with an SVG logo, and
  `wh image resize` with an SVG input, even with `--unsafe`. If your module rasterizes SVGs with sharp, render them
  some other way, eg. with Puppeteer.
- An SVG stored through the TypeScript WHFS and WRD APIs keeps its `image/svg+xml` media type. It no longer gets a
  width, height or dominant color. Previously its dimensions were recorded, but its media type was replaced by
  `application/octet-stream`. SVGs that are already stored keep their scan data.

## Graphics

### Images with decoder warnings can be resized and scanned
WebHare no longer refuses images that only cause a decoder warning, such as JPEGs from cameras that write invalid SOS
parameters ('Invalid SOS parameters for sequential JPEG'). These images can now be resized, eg. through the image cache
or `resizeImage`. When stored, they now get their media type, dimensions and dominant color. Before, they were stored
as `application/octet-stream` without dimensions. Images that are already stored keep their scan data.

Truncated and undecodable images are still refused, as are images larger than 268 megapixels. Progressive JPEGs,
interlaced PNGs and WebP, GIF, AVIF and BMP images have to be decoded completely in memory, so they're now limited to 50
megapixels. Larger ones can't be resized and get no dominant color, but their dimensions are still recorded (except for
BMP images, which get no scan data at all). Images larger than 4 megapixels are shrunk before their dominant color is
determined, which may give them a slightly different dominant color than before.
