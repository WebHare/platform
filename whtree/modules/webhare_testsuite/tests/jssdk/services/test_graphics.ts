import { getResource } from "@mod-webhare_testsuite/tests/system/nodejs/data/calls";
import { compareSharpImages } from "@mod-webhare_testsuite/tests/system/nodejs/data/image-fetch";
import { createSharpImage } from "@webhare/deps";
import { getSharpResizeOptions } from "@mod-platform/js/cache/imgcache";
import { createQRCode, createdResizedSharpImage, resizeImage } from "@webhare/graphics";
import { ResourceDescriptor, WebHareBlob } from "@webhare/services";
import { analyzeImage, createSharpImageFromBlob } from "@webhare/services/src/descriptor";
import { getKMeansPalette } from "@webhare/services/src/kmeans-palette";
import * as test from "@webhare/test-backend";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

test.runTests([
  "Resize images",
  async function () {
    //TODO it'd be nice if createSharpImage also supported the createSharpImage(options) syntax, avoiding the first 'undefined' parameter here
    const source = await createSharpImage({ create: { width: 80, height: 40, channels: 3, background: "#ff0000" } });
    const resource = await ResourceDescriptor.from(await source.png().toBuffer(), { getImageMetadata: true, fileName: "source.image.png" });

    const sharpImage = await createdResizedSharpImage(resource, { method: "fit", width: 20, height: 20 });
    const result = await sharpImage.png().toBuffer({ resolveWithObject: true });
    test.eqPartial({ width: 20, height: 10, format: "png" }, result.info);

    const file = await resizeImage(resource, { method: "fit", width: 20, height: 20 });
    test.assert(file instanceof File);
    test.eq("source.image.png", file.name);
    test.eq("image/png", file.type);
    test.eqPartial({ width: 20, height: 10, format: "png" }, await (await createSharpImage(await file.bytes())).metadata());

    for (const method of ["fitCanvas", "scaleCanvas"] as const) {
      const options = { method, width: 20, height: 20, bgColor: 0xff0000ff };
      const canvasImage = await createdResizedSharpImage(resource, options);
      const canvasFile = await resizeImage(resource, options);
      for (const image of [canvasImage, await createSharpImage(await canvasFile.bytes())]) {
        const { data, info } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true });
        test.eqPartial({ width: 20, height: 20, channels: 3 }, info);
        test.eq([0, 0, 255], [...data.subarray(0, 3)]);
        const center = (10 * info.width + 10) * info.channels;
        test.eq([255, 0, 0], [...data.subarray(center, center + 3)]);
      }
    }

    for (const [format, extension, sharpFormat] of [
      ["image/jpeg", ".jpg", "jpeg"],
      ["image/png", ".png", "png"],
      ["image/webp", ".webp", "webp"],
      ["image/avif", ".avif", "heif"],
      ["image/gif", ".gif", "gif"]
    ] as const) {
      const converted = await resizeImage(resource, { method: "fill", width: 10, height: 10, format });
      test.eq("source.image" + extension, converted.name);
      test.eq(format, converted.type);
      test.eqPartial({ width: 10, height: 10, format: sharpFormat }, await (await createSharpImage(await converted.bytes())).metadata());
    }

    const unchanged = await createdResizedSharpImage(resource, { method: "none", noForce: true });
    test.eqPartial({ width: 80, height: 40, format: "png" }, await unchanged.metadata());
    const unchangedFile = await resizeImage(resource, { method: "none", noForce: true, format: "keep" });
    test.eq("source.image.png", unchangedFile.name);
    test.eq("image/png", unchangedFile.type);
    test.eqPartial({ width: 80, height: 40, format: "png" }, await (await createSharpImage(await unchangedFile.bytes())).metadata());
    test.eq(Buffer.from(await resource.file.arrayBuffer()), Buffer.from(await unchangedFile.arrayBuffer()));

    const jpegResource = await ResourceDescriptor.from((await getResource("mod::system/web/tests/snowbeagle.jpg")).file, { getImageMetadata: true });
    for (const method of [
      { method: "none", noForce: true },
      { method: "fit", width: 500, height: 500, noForce: true, format: "keep" }
    ] as const) {
      const jpegFile = await resizeImage(jpegResource, method);
      test.eq("image/jpeg", jpegFile.type);
      test.eq(Buffer.from(await jpegResource.file.arrayBuffer()), Buffer.from(await jpegFile.arrayBuffer()));
    }

    const grayscaleOptions = { method: "none", noForce: true, grayscale: true } as const;
    const grayscaleImage = await createdResizedSharpImage(resource, grayscaleOptions);
    const grayscaleFile = await resizeImage(resource, grayscaleOptions);
    for (const image of [grayscaleImage, await createSharpImage(await grayscaleFile.bytes())]) {
      const rendered = await createSharpImage(await image.png().toBuffer());
      const { data, info } = await rendered.toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
      test.eqPartial({ width: 80, height: 40, channels: 3 }, info);
      test.eq(data[0], data[1]);
      test.eq(data[1], data[2]);
      test.assert(data[0] > 0 && data[0] < 255);
    }
    test.assert(getSharpResizeOptions(resource, { method: "none", noForce: true, blur: 1, format: "keep" }) !== null);
    test.eq(null, getSharpResizeOptions(resource, { method: "none", noForce: true, blur: 0, format: "keep" }));

    const unnamed = await ResourceDescriptor.from(await source.png().toBuffer(), { getImageMetadata: true });
    test.eq("image.jpg", (await resizeImage(unnamed, { method: "none", format: "image/jpeg" })).name);
    test.eq({ width: 80, height: 40, fileName: "source.image.png" }, { width: resource.width, height: resource.height, fileName: resource.fileName });

    const unscanned = await ResourceDescriptor.from(await source.png().toBuffer(), { mediaType: "image/png" });
    await test.throws(/Width and height are required/, createdResizedSharpImage(unscanned, { method: "fit", width: 10 }));
    const text = await ResourceDescriptor.from("not an image", { mediaType: "text/plain" });
    await test.throws(/not supported for resizing/, resizeImage(text, { method: "none" }));
  },

  "Opaque JPEG renders avoid raw materialization",
  async function () {
    const source = await createSharpImage({ create: { width: 80, height: 40, channels: 3, background: "#ff0000" } });
    for (const sourceFormat of ["jpeg", "png"] as const) {
      const resource = await ResourceDescriptor.from(await source.clone().toFormat(sourceFormat).toBuffer(), { getImageMetadata: true });
      for (const method of [
        { method: "none" },
        { method: "fit", width: 40, height: 40 },
        { method: "fitCanvas", width: 160, height: 120, bgColor: 0xffff0000 },
        { method: "scaleCanvas", width: 160, height: 120, bgColor: 0xffff0000 },
        { method: "fitCanvas", width: 40, height: 20 },
        { method: "scaleCanvas", width: 160, height: 80 }
      ] as const) {
        const image = await createdResizedSharpImage(resource, { ...method, format: "image/jpeg" });
        test.eq(sourceFormat, (await image.metadata()).format, "The pipeline must retain the encoded source rather than a materialized raw input");
        test.eq("jpeg", (await image.toBuffer({ resolveWithObject: true })).info.format);
      }
      const padded = await createdResizedSharpImage(resource, { method: "fitCanvas", width: 160, height: 120, format: "image/jpeg" });
      test.eq("raw", (await padded.metadata()).format, "Transparent padding requires flattening the completed canvas");
    }
  },

  "JPEG transparency is flattened onto white after canvas padding",
  async function () {
    for (const alpha of [0, 0.5, 1]) {
      const source = await createSharpImage({ create: { width: 80, height: 40, channels: 4, background: { r: 255, g: 0, b: 0, alpha } } });
      const resource = await ResourceDescriptor.from(await source.png().toBuffer(), { getImageMetadata: true });

      for (const [method, width, height] of [
        ["fitCanvas", 160, 120],
        ["fitCanvas", 40, 40],
        ["scaleCanvas", 160, 120]
      ] as const) {
        for (const bgColor of [undefined, "transparent", 0x00ffffff, 0xffff0000, 0x80ff0000] as const) {
          const file = await resizeImage(resource, { method, width, height, bgColor, format: "image/jpeg", quality: 100 });
          const image = await createSharpImage(await file.bytes());
          const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
          test.eqPartial({ width, height, channels: 3 }, info);
          const background = bgColor === 0xffff0000 ? [255, 0, 0] : bgColor === 0x80ff0000 ? [255, 127, 127] : [255, 255, 255];
          for (let channel = 0; channel < 3; ++channel)
            test.assert(Math.abs(data[channel] - background[channel]) <= 2, `JPEG padding should blend onto white (${method}, ${bgColor}, ${alpha}): expected ${background}, got ${Array.from(data.subarray(0, 3))}`);
        }
      }

      const jpeg = await resizeImage(resource, { method: "none", format: "image/jpeg" });
      const jpegPixels = await (await createSharpImage(await jpeg.bytes())).raw().toBuffer();
      const blended = Math.round(255 * (1 - alpha));
      for (const [channel, expected] of [255, blended, blended].entries())
        test.assert(Math.abs(jpegPixels[channel] - expected) <= 2, "Transparent source pixels should blend onto white");

      const png = await resizeImage(resource, { method: "fitCanvas", width: 160, height: 120, format: "image/png", bgColor: "transparent" });
      const { data, info } = await (await createSharpImage(await png.bytes())).raw().toBuffer({ resolveWithObject: true });
      test.eqPartial({ width: 160, height: 120, channels: 4 }, info);
      test.eq(0, data[3]);
      const center = (60 * info.width + 80) * info.channels;
      test.eq(Math.round(alpha * 255), data[center + 3]);
    }
  },

  "Create QR codes",
  async function () {
    const logo = (await getResource("mod::tollium/webdesigns/webinterface/web/img/favicon/apple-touch-icon.png")).file;
    const qrCode = await createQRCode("https://webhare.dev/", {
      size: 500,
      correctLevel: "L",
      colorDark: "#52aefe",
      colorLight: "#4a4a4a",
      logo,
      logoSize: 15,
    });
    const qrSharp = await createSharpImageFromBlob(qrCode);
    const refCode = (await getResource("mod::webhare_testsuite/tests/jssdk/services/data/qr.png")).file;
    const refSharp = await createSharpImageFromBlob(refCode);
    await compareSharpImages(refSharp, qrSharp);
  },

  "Untrusted image checks",
  async function () {
    const source = await createSharpImage({ create: { width: 64, height: 32, channels: 3, background: "#00ff00" } });
    const baseline = await source.clone().jpeg().toBuffer();
    const progressive = await source.clone().jpeg({ progressive: true }).toBuffer();

    //Accepts decoder warnings: a baseline JPEG with a nonzero Ah/Al byte in its SOS header gives 'Invalid SOS parameters for sequential JPEG'
    const invalidSOS = patchJpegSegment(baseline, 0xDA, segment => segment[segment[4] * 2 + 7] = 0x01);
    const resized = await (await createSharpImageFromBlob(new Blob([invalidSOS]))).resize(32).toBuffer();
    test.eqPartial({ width: 32, height: 16, format: "jpeg" }, await (await createSharpImage(resized)).metadata());

    //Rejects truncated images
    const truncated = baseline.subarray(0, baseline.length / 2);
    await test.throws(/premature end of JPEG/, async () => (await createSharpImageFromBlob(new Blob([truncated]))).resize(32).toBuffer());

    //Rejects formats we don't support, such as SVG (libvips hasn't tested its SVG loader for security)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`;
    await test.throws(/unsupported image format/, () => createSharpImageFromBlob(new Blob([svg])));

    //Rejects images with too many pixels, as found in their header (sharp's limitInputPixels)
    const huge = patchJpegSegment(baseline, 0xC0, segment => setJpegFrameSize(segment, 20000, 20000));
    await test.throws(/exceeds pixel limit/, () => createSharpImageFromBlob(new Blob([huge])));

    //Progressive images are fully decoded in memory, so they have a lower limit
    const largeProgressive = patchJpegSegment(progressive, 0xC2, segment => setJpegFrameSize(segment, 8000, 7000));
    await test.throws(/Progressive or interlaced image of 8000x7000 pixels exceeds the maximum/, () => createSharpImageFromBlob(new Blob([largeProgressive])));
    const largeBaseline = patchJpegSegment(baseline, 0xC0, segment => setJpegFrameSize(segment, 8000, 7000));
    test.eqPartial({ width: 8000, height: 7000 }, await (await createSharpImageFromBlob(new Blob([largeBaseline]))).metadata());

    //We still report the dimensions of images we won't process, but don't decode them to get their dominant color
    test.eqPartial({ width: 8000, height: 7000, mediaType: "image/jpeg", dominantColor: null }, (await ResourceDescriptor.from(Buffer.from(largeProgressive), { getDominantColor: true })).getMetadata());
    test.eqPartial({ width: 64, height: 32, mediaType: "image/jpeg", dominantColor: /^#/ }, (await ResourceDescriptor.from(Buffer.from(progressive), { getDominantColor: true })).getMetadata());

    //WebP, GIF and HEIF/AVIF images are fully decoded in memory too
    const largeWebP = (await getResource("mod::webhare_testsuite/tests/jssdk/services/data/large-8000x7000.webp")).file;
    await test.throws(/format 'webp' and 8000x7000 pixels exceeds the maximum/, () => createSharpImageFromBlob(largeWebP));
    test.eqPartial({ width: 8000, height: 7000, mediaType: "image/webp", dominantColor: null }, (await ResourceDescriptor.from(largeWebP, { getDominantColor: true })).getMetadata());

    //TIFFs keep their media type
    const tiff = await source.clone().tiff().toBuffer();
    test.eqPartial({ width: 64, height: 32, mediaType: "image/tiff", extension: ".tif", dominantColor: /^#/ }, (await ResourceDescriptor.from(tiff, { getDominantColor: true })).getMetadata());

    //A disk blob can be a part of a file. Don't analyze the whole file then
    const partialPath = `${await fs.mkdtemp(path.join(os.tmpdir(), "test-graphics-"))}/partial`;
    try {
      const red = await (await createSharpImage({ create: { width: 10, height: 10, channels: 3, background: "#ff0000" } })).png().toBuffer();
      await fs.writeFile(partialPath, Buffer.concat([red, tiff]));
      const both = await WebHareBlob.fromDisk(partialPath);
      test.eqPartial({ width: 10, mediaType: "image/png", dominantColor: "#FF0000" }, await analyzeImage(both.slice(0, red.length) as WebHareBlob, true));
      test.eqPartial({ width: 64, mediaType: "image/tiff" }, await analyzeImage(both.slice(red.length) as WebHareBlob, true));

      //libvips interprets a [...] at the end of a path as options
      const bracketPath = path.join(path.dirname(partialPath), "photo [1]");
      await fs.writeFile(bracketPath, red);
      test.eqPartial({ width: 10, mediaType: "image/png", dominantColor: "#FF0000" }, await analyzeImage(await WebHareBlob.fromDisk(bracketPath), true));
    } finally {
      await fs.rm(path.dirname(partialPath), { recursive: true });
    }

    //We decode BMPs ourselves, and check their dimensions before allocating memory for them
    test.eqPartial({ width: 2, height: 2, format: "raw" }, await (await createSharpImageFromBlob(new Blob([makeBMPHeader(2, 2), Buffer.alloc(16)]))).metadata());
    await test.throws(/BMP image of 60000x60000 pixels exceeds the maximum/, () => createSharpImageFromBlob(new Blob([makeBMPHeader(60000, 60000)])));
    await test.throws(/Invalid BMP dimensions 0x10/, () => createSharpImageFromBlob(new Blob([makeBMPHeader(0, 10)])));

    //The palette and pixels of a BMP follow its header, which can have several sizes
    for (const headerSize of [40, 108, 124])
      for (const format of ["8bit", "rgb565", "bgra32", "rgba32"] as const)
        test.eqPartial({ width: 64, height: 64, mediaType: "image/x-bmp", dominantColor: format === "rgb565" ? "#F80000" : "#FF0000" }, await analyzeImage(WebHareBlob.from(makeRedBMP(headerSize, format)), true), `${format} with a ${headerSize} byte header`);

    //Large images get a dominant color too, as they are shrunk to 100x100 pixels first
    const sixMegapixels = await (await createSharpImage({ create: { width: 3000, height: 2000, channels: 3, background: "#00ff00" } })).jpeg().toBuffer();
    test.eqPartial({ width: 3000, height: 2000, mediaType: "image/jpeg", dominantColor: /^#[0-9A-F]{2}F[0-9A-F]/ }, (await ResourceDescriptor.from(sixMegapixels, { getDominantColor: true })).getMetadata());
  },

  "Dominant color",
  async function () {
    //The color clusters are sorted by their number of pixels. The green pixels are too transparent to count
    const pixels = new Uint8Array(100 * 4);
    for (let i = 0; i < 100; ++i)
      pixels.set(i < 30 ? [0, 0, 200, 255] : i < 90 ? [250, 0, 0, 255] : [0, 255, 0, 10], i * 4);
    const options = { clusterCount: 6, minimumAlpha: 50, maxIterations: 10, initialPoint: 0.5 };
    test.eq([{ r: 250, g: 0, b: 0 }, { r: 0, g: 0, b: 200 }], getKMeansPalette(pixels, options));
    //A cluster's color is the average of its pixels (rounded down)
    test.eq([{ r: 166, g: 0, b: 66 }], getKMeansPalette(pixels, { ...options, clusterCount: 1 }));
    test.eq([], getKMeansPalette(pixels, { ...options, minimumAlpha: 256 }));
    test.throws(/maxIterations/, () => getKMeansPalette(pixels, { ...options, maxIterations: 0 }));
    test.throws(/initialPoint/, () => getKMeansPalette(pixels, { ...options, initialPoint: -0.1 }));
    test.throws(/initialPoint/, () => getKMeansPalette(pixels, { ...options, initialPoint: 1 }));

    //Images that are (nearly) all transparent
    const transparent = await (await createSharpImage({ create: { width: 20, height: 20, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.1 } } })).png().toBuffer();
    test.eqPartial({ dominantColor: "transparent" }, (await ResourceDescriptor.from(transparent, { getDominantColor: true })).getMetadata());

    //Grayscale images. A gray below 50 would be seen as transparent if the pixels weren't converted to RGBA
    const gray = await (await createSharpImage({ create: { width: 20, height: 20, channels: 3, background: "#202020" } })).toColourspace("b-w").png().toBuffer();
    test.eqPartial({ dominantColor: "#202020" }, (await ResourceDescriptor.from(gray, { getDominantColor: true })).getMetadata());

    //The same color HareScript's Drawlib (__DRAWLIB_V2_GETKMEANSQUANTIZEDPALETTE) finds
    test.eqPartial({ dominantColor: "#020000" }, (await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getDominantColor: true })).getMetadata());
  }
]);

/** Find the first JPEG segment with the specified marker and let the callback modify it (the segment starts at its 0xFF marker byte) */
function patchJpegSegment(jpeg: Buffer, marker: number, patch: (segment: Buffer) => void): Buffer<ArrayBuffer> {
  const result = Buffer.from(jpeg);
  for (let pos = 2; pos < result.length;) { //skip SOI
    if (result[pos] !== 0xFF)
      throw new Error(`Expected a JPEG marker at offset ${pos}`);
    const length = result.readUInt16BE(pos + 2);
    if (result[pos + 1] === marker) {
      patch(result.subarray(pos, pos + 2 + length));
      return result;
    }
    if (result[pos + 1] === 0xDA)
      break; //entropy coded data follows the SOS segment
    pos += 2 + length;
  }
  throw new Error(`JPEG marker 0xFF${marker.toString(16).toUpperCase()} not found`);
}

/** Create the header of an uncompressed 24 bits BMP image (its pixel data should follow) */
function makeBMPHeader(width: number, height: number): Buffer<ArrayBuffer> {
  const header = Buffer.alloc(54);
  header.write("BM", 0);
  header.writeUInt32LE(54, 10); //offset of the pixel data
  header.writeUInt32LE(40, 14); //BITMAPINFOHEADER size
  header.writeUInt32LE(width, 18);
  header.writeInt32LE(height, 22);
  header.writeUInt16LE(1, 26); //planes
  header.writeUInt16LE(24, 28); //bits per pixel
  return header;
}

/** Create a 64x64 BMP image in which every pixel is red */
function makeRedBMP(headerSize: number, format: "8bit" | "rgb565" | "bgra32" | "rgba32"): Buffer<ArrayBuffer> {
  const { bits, masks, pixel } = {
    "8bit": { bits: 8, masks: [], pixel: [1] },
    "rgb565": { bits: 16, masks: [0xF800, 0x7E0, 0x1F], pixel: [0x00, 0xF8] },
    "bgra32": { bits: 32, masks: [0xFF0000, 0xFF00, 0xFF], pixel: [0, 0, 255, 255] },
    "rgba32": { bits: 32, masks: [0xFF, 0xFF00, 0xFF0000], pixel: [255, 0, 0, 255] }
  }[format];

  const header = Buffer.alloc(14 + Math.max(headerSize, masks.length ? 52 : 40));
  makeBMPHeader(64, 64).copy(header);
  const palette = Buffer.from(bits === 8 ? [0, 0, 0, 0, 0, 0, 255, 0] : []); //black and red, as BGR0
  header.writeUInt32LE(header.length + palette.length, 10);
  header.writeUInt32LE(headerSize, 14);
  header.writeUInt16LE(bits, 28);
  header.writeUInt32LE(masks.length ? 3 : 0, 30); //BI_BITFIELDS or BI_RGB
  header.writeUInt32LE(palette.length / 4, 46);
  masks.forEach((mask, i) => header.writeUInt32LE(mask, 54 + i * 4));
  return Buffer.concat([header, palette, Buffer.alloc(64 * 64 * bits / 8, Buffer.from(pixel))]);
}

/** Set the dimensions in a JPEG SOFn segment */
function setJpegFrameSize(segment: Buffer, width: number, height: number) {
  segment.writeUInt16BE(height, 5);
  segment.writeUInt16BE(width, 7);
}
