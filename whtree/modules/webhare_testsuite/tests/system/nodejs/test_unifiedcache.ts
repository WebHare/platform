import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { createWRDTestSchema } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import { loadlib } from "@webhare/harescript";
import { backendConfig, ResourceDescriptor, toFSPath } from "@webhare/services";
import { explainImageProcessing, fromMetaDatatoResized, getUCSubUrl, getUnifiedCC, packImageResizeMethod, unpackImageResizeMethod, type ResourceMetadata } from "@webhare/services/src/descriptor";
import { beginWork, commitWork } from "@webhare/whdb";
import { whfsType } from "@webhare/whfs";
import { getSharpResizeOptions, isImageLossless } from "@mod-platform/js/cache/imgcache";
import { createSharpImage } from "@webhare/deps/src/deps";
import { promises as fs } from "node:fs";
import { listDirectory } from "@webhare/system-tools";
import { compareSharpImages, fetchUCLink } from "./data/image-fetch";
import { throwError } from "@webhare/std";

async function clearUnifiedCache() {
  const ucCacheDir = backendConfig.dataRoot + "caches/platform/uc/";

  for (const elt of await listDirectory(ucCacheDir, { allowMissing: true })) {
    // Only delete dirs with 3 hex digits
    if (elt.name.match(/^[0-9a-f]{3}$/)) {
      await fs.rm(elt.fullPath, { recursive: true });
    }
  }

  // Ensure the directory is now empty (or maybe a CACHEDIR.TAG file)
  test.eq([], (await listDirectory(ucCacheDir, { allowMissing: true })).filter(_ => _.name !== "CACHEDIR.TAG"));
}

async function testLosslessDetection() {
  for (const [mimetype, filename, lossless] of [
    ["image/avif", "hdr_cosmos01000_cicp9-16-9_yuv444_full_qp10.avif", true],
    ["image/avif", "hdr_cosmos01000_cicp9-16-9_yuv420_limited_qp10.avif", false],
    ["image/webp", "webp_lossless.webp", true],
    ["image/webp", "webp_lossy_alpha.webp", false]
  ] as const) {
    const path = toFSPath("mod::webhare_testsuite/tests/system/nodejs/data/images/" + filename);
    test.eq(lossless, await isImageLossless(mimetype, path));
    test.eq(lossless, await isImageLossless(mimetype, new Blob([await fs.readFile(path)])));
  }
}

async function testResizeMethods() {
  const examplePng = { width: 320, height: 240, mediaType: "image/png", refPoint: null } as const;
  const exampleBmp = { width: 320, height: 240, mediaType: "image/x-bmp", refPoint: null } as const;
  const exampleJpg = { width: 320, height: 240, mediaType: "image/jpeg", refPoint: null } as const;
  const exampleTiff = { width: 320, height: 240, mediaType: "image/tiff", refPoint: null } as const;
  const examplerefPoint = { width: 320, height: 240, mediaType: "image/png", refPoint: { x: 180, y: 180 } } as const;
  const exampleKikkertje = { width: 122, height: 148, mediaType: "image/jpeg", refPoint: null } as const;
  const exampleSnowbeagle = { width: 428, height: 284, mediaType: "image/jpeg", refPoint: null } as const;

  //Test sharp resize methods
  test.eq({
    extract: null,
    resize: { width: 21, height: 25, fit: "cover" }, //scaling/stretching requires cover to prevent lines at the edges
    extend: null,
    format: "jpeg",
    formatOptions: { quality: 85 }
  }, getSharpResizeOptions(exampleKikkertje, { method: "scale", width: 25, height: 25, format: "keep" }));

  //Scale === fit when shrinking
  test.eq({
    extract: null,
    resize: { width: 21, height: 25, fit: "cover" }, //scaling/stretching requires cover to prevent lines at the edges
    extend: null,
    format: "jpeg",
    formatOptions: { quality: 85 }
  }, getSharpResizeOptions(exampleKikkertje, { method: "fit", width: 25, height: 25, format: "keep" }));

  //Scale to bigger size
  test.eq({
    extract: null,
    resize: { width: 244, height: 296, fit: "cover" }, //scaling/stretching requires cover to prevent lines at the edges
    extend: null,
    format: "jpeg",
    formatOptions: { quality: 85 }
  }, getSharpResizeOptions(exampleKikkertje, { method: "scale", width: 244, height: 400, format: "keep" }));

  //Fix rounding error
  test.eq({
    extract: null,
    resize: { width: 754, height: 500, fit: "cover" }, //scaling/stretching requires cover to prevent lines at the edges
    extend: null,
    format: "jpeg",
    formatOptions: { quality: 85 }
  }, getSharpResizeOptions(exampleSnowbeagle, { method: "scale", height: 500, format: "keep" }));

  //Fit to bigger size - should be ignored!
  test.eq({
    extract: null,
    resize: null,
    extend: null,
    format: "jpeg",
    formatOptions: { quality: 85 }
  }, getSharpResizeOptions(exampleKikkertje, { method: "fit", width: 244, height: 400, format: "keep" }));

  test.eq({
    extract: null,
    resize: null,
    extend: { top: 108, bottom: 108, left: 36, right: 36, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    format: "avif",
    formatOptions: { lossless: false, quality: 50 }
  }, getSharpResizeOptions(exampleSnowbeagle, { method: "fitcanvas", height: 500, width: 500, format: "image/avif", bgColor: 0xFFFF0000 }));

  test.eq({
    extract: null,
    resize: { width: 100, height: 100, fit: 'contain', background: { r: 255, g: 0, b: 0, alpha: 1 } },
    extend: null,
    format: "avif",
    formatOptions: { lossless: false, quality: 50 }
  }, getSharpResizeOptions(exampleSnowbeagle, { method: "scalecanvas", height: 100, width: 100, format: "image/avif", bgColor: 0xFFFF0000 }));

  test.eq({
    extract: null,
    resize: { width: 500, height: 500, fit: 'contain', background: { r: 255, g: 0, b: 0, alpha: 1 } },
    extend: null,
    format: "avif",
    formatOptions: { lossless: false, quality: 50 }
  }, getSharpResizeOptions(exampleSnowbeagle, { method: "scalecanvas", height: 500, width: 500, format: "image/avif", bgColor: 0xFFFF0000 }));

  test.eq({
    extract: null,
    resize: null,
    extend: null,
    format: "avif",
    formatOptions: { lossless: true, quality: 50 }
  }, getSharpResizeOptions(examplePng, { method: "none", format: "image/avif" }));

  test.eq({
    extract: { height: 284, left: 73, top: 0, width: 283 },
    resize: { width: 100, height: 100, fit: 'cover' },
    extend: null,
    format: "avif",
    formatOptions: { lossless: false, quality: 50 }
  }, getSharpResizeOptions(exampleSnowbeagle, { method: "fill", height: 100, width: 100, format: "image/avif", bgColor: 0xFFFF0000 }));

  test.eq({
    extract: { height: 284, left: 73, top: 0, width: 283 },
    resize: { width: 100, height: 100, fit: 'cover' },
    extend: null,
    format: "webp",
    formatOptions: { lossless: false, quality: 80 }
  }, getSharpResizeOptions(exampleSnowbeagle, { method: "fill", height: 100, width: 100, format: "image/webp", bgColor: 0xFFFF0000 }));

  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(examplePng, { method: "none", format: "keep" }));

  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleBmp, { method: "none", format: "image/png" }));

  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleBmp, { method: "none", format: "image/png", noForce: true }));
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: false, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleBmp, { method: "none", format: "image/png", noForce: false }));

  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: false, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0, refPoint: { x: 180, y: 180 } },
    explainImageProcessing(examplerefPoint, { method: "none", format: "image/png", noForce: false }));

  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleBmp, { method: "none", format: "keep" }));

  //non web formats should still be converted (tiff->jpeg, bmp->png)
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleTiff, { method: "none", format: "keep" }));
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: false, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleTiff, { method: "none", noForce: false, format: "keep" }));
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleBmp, { method: "none", format: "keep" }));
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: false, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleBmp, { method: "none", noForce: false, format: "keep" }));

  //Fit reduces a too-big input canvas and will return a canvas of varying size. Fitcanvas will always return a canvas of setWidth x setHeight and center the image

  //equal dimensions
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fit", width: 320, height: 240, format: "keep" }));
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fitcanvas", width: 320, height: 240, format: "keep" }));
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleTiff, { method: "fit", width: 320, height: 240, format: "keep" }));

  //on a 640X480 canvas, fit won't change a thing. fitcanvas will grow it.
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fit", width: 640, height: 480, format: "keep" })
  );
  test.eqPartial({ outWidth: 640, outHeight: 480, outType: "image/jpeg", renderX: 160, renderY: 120, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fitcanvas", width: 640, height: 480, format: "keep" })
  );

  //on a 200x100 canvas, fit should go for 134x100. fitcanvas should still go for 200x100 but horizontally center it
  test.eqPartial({ outWidth: 134, outHeight: 100, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 134, renderHeight: 100, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fit", width: 200, height: 100, format: "keep" })
  );
  test.eqPartial({ outWidth: 200, outHeight: 100, outType: "image/jpeg", renderX: 33, renderY: 0, renderWidth: 134, renderHeight: 100, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fitcanvas", width: 200, height: 100, format: "keep" })
  );

  //Fitting to 640x0 (fit: 320x240, fitcanvas: 640x240)
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fit", width: 640, height: 0, format: "keep" })
  );
  test.eqPartial({ outWidth: 640, outHeight: 240, outType: "image/jpeg", renderX: 160, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fitcanvas", width: 640, height: 0, format: "keep" })
  );
  //Fitting to 200x0 canvas, fit should go for 200x150. fitcanvas agrees
  test.eqPartial({ outWidth: 200, outHeight: 150, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 200, renderHeight: 150, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fit", width: 200, height: 0, format: "keep" })
  );
  test.eqPartial({ outWidth: 200, outHeight: 150, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 200, renderHeight: 150, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fitcanvas", width: 200, height: 0, format: "keep" })
  );
  //Fitting to 0x480 (fit: 320x240, fitcanvas: 320x480)
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fit", width: 0, height: 480, format: "keep" })
  );
  test.eqPartial({ outWidth: 320, outHeight: 480, outType: "image/jpeg", renderX: 0, renderY: 120, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fitcanvas", width: 0, height: 480, format: "keep" })
  );
  //Fitting to 0x100 canvas, fit should go for 134x100. fitcanvas agrees
  test.eqPartial({ outWidth: 134, outHeight: 100, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 134, renderHeight: 100, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fit", width: 0, height: 100, format: "keep" })
  );
  test.eqPartial({ outWidth: 134, outHeight: 100, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 134, renderHeight: 100, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fitcanvas", width: 0, height: 100, format: "keep" })
  );

  //refPoint is irrelevant for cutoffs (but still scaled)
  test.eqPartial({
    outWidth: 120, outHeight: 90, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 120, renderHeight: 90, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0, refPoint: { x: 68, y: 68 }
  }, explainImageProcessing(examplerefPoint, { method: "fit", width: 120, height: 120, format: "keep" }));

  test.eqPartial({
    outWidth: 320, outHeight: 240, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0, refPoint: { x: 180, y: 180 }
  }, explainImageProcessing(examplerefPoint, { method: "fit", width: 320, height: 0, format: "keep" }));

  //refPoint is irrelevant for cutoffs (but still scaled)
  test.eqPartial({
    outWidth: 120, outHeight: 120, outType: "image/png", renderX: 0, renderY: 15, renderWidth: 120, renderHeight: 90, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0, refPoint: { x: 68, y: 83 }
  }, explainImageProcessing(examplerefPoint, { method: "fitcanvas", width: 120, height: 120, format: "keep" }));


  //Scale

  //equal dimensions
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scale", width: 320, height: 240, format: "keep" }));
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scalecanvas", width: 320, height: 240, format: "keep" }));

  //on a 640X480 canvas, scale and scalecanvas will grow it.
  test.eqPartial({ outWidth: 640, outHeight: 480, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 640, renderHeight: 480, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scale", width: 640, height: 480, format: "keep" })
  );
  test.eqPartial({ outWidth: 640, outHeight: 480, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 640, renderHeight: 480, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scalecanvas", width: 640, height: 480, format: "keep" })
  );

  //on a 640X400 canvas, scale and scalecanvas will grow it, but scalecanvas will return 640x400, scale will return 534x400
  test.eqPartial({ outWidth: 534, outHeight: 400, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 534, renderHeight: 400, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scale", width: 640, height: 400, format: "keep" })
  );
  test.eqPartial({ outWidth: 640, outHeight: 400, outType: "image/jpeg", renderX: 53, renderY: 0, renderWidth: 534, renderHeight: 400, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scalecanvas", width: 640, height: 400, format: "keep" })
  );


  //on a 640X0 canvas, scale and scalecanvas will grow it.
  test.eqPartial({ outWidth: 640, outHeight: 480, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 640, renderHeight: 480, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scale", width: 640, height: 0, format: "keep" })
  );
  test.eqPartial({ outWidth: 640, outHeight: 480, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 640, renderHeight: 480, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scalecanvas", width: 640, height: 0, format: "keep" })
  );

  //on a 0x400 canvas, scale and scalecanvas will grow it.
  test.eqPartial({ outWidth: 534, outHeight: 400, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 534, renderHeight: 400, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scale", width: 0, height: 400, format: "keep" })
  );
  test.eqPartial({ outWidth: 534, outHeight: 400, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 534, renderHeight: 400, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "scalecanvas", width: 0, height: 400, format: "keep" })
  );

  //refPoint is irrelevant for cutoffs (but still scaled)
  test.eqPartial({
    outWidth: 120, outHeight: 90, outType: "image/png", renderX: 0, renderY: 0, renderWidth: 120, renderHeight: 90, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0, refPoint: { x: 68, y: 68 }
  },
    explainImageProcessing(examplerefPoint, { method: "scale", width: 120, height: 120, format: "keep" }));

  //refPoint is irrelevant for cutoffs (but still scaled)
  test.eqPartial({
    outWidth: 120, outHeight: 120, outType: "image/png", renderX: 0, renderY: 15, renderWidth: 120, renderHeight: 90, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0, refPoint: { x: 68, y: 83 }
  },
    explainImageProcessing(examplerefPoint, { method: "scalecanvas", width: 120, height: 120, format: "keep" }));

  //Fill

  //equal dimensions
  test.eqPartial({ outWidth: 320, outHeight: 240, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 320, renderHeight: 240, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fill", width: 320, height: 240, format: "keep" }));

  //fill to 640X480 canvas, simply stretches it
  test.eqPartial({ outWidth: 640, outHeight: 480, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 640, renderHeight: 480, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fill", width: 640, height: 480, format: "keep" })
  );

  //fill to 640x400, render a 640x480 picture but position it at -40
  test.eqPartial({ outWidth: 640, outHeight: 400, outType: "image/jpeg", renderX: 0, renderY: -40, renderWidth: 640, renderHeight: 480, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fill", width: 640, height: 400, format: "keep" })
  );

  //fill to 640x0, render a 640x480 picture
  test.eqPartial({ outWidth: 640, outHeight: 480, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 640, renderHeight: 480, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fill", width: 640, height: 0, format: "keep" })
  );
  //fill to 0x400, render a 534x400 picture
  test.eqPartial({ outWidth: 534, outHeight: 400, outType: "image/jpeg", renderX: 0, renderY: 0, renderWidth: 534, renderHeight: 400, bgColor: 0x00FFFFFF, noForce: true, quality: 85, grayscale: false, rotate: 0, mirror: false, blur: 0 },
    explainImageProcessing(exampleJpg, { method: "fill", width: 0, height: 400, format: "keep" })
  );

  //in the output, the image must be rendered somewhat more to the left (-23 (22.5) instead of -20)
  test.eqPartial({
    outWidth: 120, outHeight: 120, outType: "image/png", renderX: -23, renderY: 0, renderWidth: 160, renderHeight: 120, bgColor: 0x00FFFFFF, noForce: true, quality: 100, grayscale: false, rotate: 0, mirror: false, blur: 0, refPoint: { x: 67, y: 90 }
  }, explainImageProcessing(examplerefPoint, { method: "fill", width: 120, height: 120, format: "keep" }));

  test.eq({
    extract: { height: 240, left: 46, top: 0, width: 240 },
    resize: { fit: "cover", height: 120, width: 120 },
    extend: null,
    format: "png",
    formatOptions: null
  }, getSharpResizeOptions(examplerefPoint, { method: "fill", width: 120, height: 120, format: "keep" }));

  //test refpoints in corners
  test.eq({
    extract: { height: 240, left: 0, top: 0, width: 240 },
    resize: { fit: "cover", height: 120, width: 120 },
    extend: null,
    format: "png",
    formatOptions: null
  }, getSharpResizeOptions({ ...examplerefPoint, refPoint: { x: 0, y: 0 } }, { method: "fill", width: 120, height: 120, format: "keep" }));


  test.eq({
    extract: { height: 240, left: 80, top: 0, width: 240 },
    resize: { fit: "cover", height: 120, width: 120 },
    extend: null,
    format: "png",
    formatOptions: null
  }, getSharpResizeOptions({ ...examplerefPoint, refPoint: { x: 319, y: 239 } }, { method: "fill", width: 120, height: 120, format: "keep" }));
}

async function testImgMethodPacking() {
  let finalHsMethod, finalMethod;
  const hsUnpack = loadlib("wh::graphics/filters.whlib").GfxUnpackImageResizeMethod;

  finalHsMethod = await hsUnpack(packImageResizeMethod({ method: "fitcanvas", width: 125, height: 131, format: "keep" }));
  test.eq({ method: "fitcanvas", setwidth: 125, setheight: 131, format: "keep", bgcolor: 0x00FFFFFF, noforce: true, quality: 0, grayscale: false, fixorientation: true, hblur: 0, vblur: 0 }, finalHsMethod);
  finalMethod = unpackImageResizeMethod(new Uint8Array(packImageResizeMethod({ method: "fitcanvas", width: 125, height: 131, format: "keep" })));
  test.eq({ method: "fitcanvas", width: 125, height: 131, format: "keep", bgColor: "transparent", noForce: true, quality: 0, grayscale: false, blur: 0 }, finalMethod);

  finalHsMethod = await hsUnpack(packImageResizeMethod({ method: "none", format: "keep" }));
  test.eq(true, finalHsMethod.fixorientation);
  test.eq("keep", finalHsMethod.format);
  finalMethod = unpackImageResizeMethod(new Uint8Array(packImageResizeMethod({ method: "none", format: "keep" })));
  test.eq("keep", finalMethod?.format);

  finalHsMethod = await hsUnpack(packImageResizeMethod({ method: "none", format: "image/png" }));
  test.eq(true, finalHsMethod.fixorientation);
  test.eq("image/png", finalHsMethod.format);
  finalMethod = unpackImageResizeMethod(new Uint8Array(packImageResizeMethod({ method: "none", format: "image/png" })));
  test.eq("image/png", finalMethod?.format);

  finalHsMethod = await hsUnpack(packImageResizeMethod({ method: "none", format: "image/gif" }));
  test.eq(true, finalHsMethod.fixorientation);
  test.eq("image/gif", finalHsMethod.format);
  finalMethod = unpackImageResizeMethod(new Uint8Array(packImageResizeMethod({ method: "none", format: "image/gif" })));
  test.eq("image/gif", finalMethod?.format);

  finalHsMethod = await hsUnpack(packImageResizeMethod({ method: "none", blur: 4321, format: "keep" }));
  test.eq(4321, finalHsMethod.hblur);
  test.eq(4321, finalHsMethod.vblur);
  finalMethod = unpackImageResizeMethod(new Uint8Array(packImageResizeMethod({ method: "none", blur: 4321, format: "keep" })));
  test.eq(4321, finalMethod?.blur);
}

async function testImgCacheTokens() {
  const exampleJpeg = { width: 320, height: 240, mediaType: "image/jpeg", hash: "u4HI1_mWV8E0UWndfoBvwsQr4PxwK7pdZLzYjWSw_0Q", refPoint: null, dbLoc: { source: 1, id: 123, cc: 456 } } as ResourceMetadata;
  const examplePng = { width: 320, height: 240, mediaType: "image/png", hash: "u4HI1_mWV8E0UWndfoBvwsQr4PxwK7pdZLzYjWSw_0Q", refPoint: null, dbLoc: { source: 1, id: 123, cc: 456 } } as ResourceMetadata;
  const exampleRefPoint = { ...examplePng, refPoint: { x: 120, y: 180 } };

  async function analyze(suburl: string, extension: ".png" | ".jpg") {
    return await loadlib("mod::system/lib/internal/cache/imgcache.whlib").AnalyzeUnifiedURLToken(`i${suburl}/image${extension}`);
  }
  async function getHSUC(...args: unknown[]) {
    return await loadlib("mod::system/lib/internal/cache/imgcache.whlib").GetUCSubUrl(...args);
  }
  async function getHSCC(date: Date) {
    return await loadlib("mod::system/lib/internal/cache/imgcache.whlib").GetUnifiedCC(date);
  }

  const pngJsTok = getUCSubUrl({ method: "fill", width: 25, height: 25, format: "keep" }, examplePng, 1, '.png');
  const pngHsTok = await getHSUC({ method: "fill", setWidth: 25, setHeight: 25, format: "keep" }, examplePng, 1, 1, 123, 456, '.png');
  test.eq(pngJsTok, pngHsTok);
  test.eqPartial({ item: { type: 1, id: 123, cc: 456, resizemethod: { method: 'fill', setwidth: 25, setheight: 25, quality: 0 } } }, await analyze(pngHsTok, '.png'));

  const refPointJsTok = getUCSubUrl({ method: "fill", width: 25, height: 25, format: "keep" }, exampleRefPoint, 1, '.png');
  const refPointHsTok = await getHSUC({ method: "fill", setWidth: 25, setHeight: 25, format: "keep" }, exampleRefPoint, 1, 1, 123, 456, '.png');
  test.assert(refPointJsTok !== pngJsTok, "A refpoint should affect the hash so the tokens cannot match");
  test.eq(refPointJsTok, refPointHsTok);

  const testdate = new Date(2021, 1, 1, 12, 34, 56, 789);
  test.eq(await getHSCC(testdate), getUnifiedCC(testdate));

  //85 is the default quality for jpeg, but we'll now encoce
  const jpegJsTok = getUCSubUrl({ method: "fill", width: 25, height: 25, format: "keep" }, exampleJpeg, 1, '.jpg');
  const jpegJsTokExplicit85 = getUCSubUrl({ method: "fill", width: 25, height: 25, quality: 85, format: "keep" }, exampleJpeg, 1, '.jpg');
  const jpegHsTok = await getHSUC({ method: "fill", setWidth: 25, setHeight: 25, format: "keep" }, examplePng, 1, 1, 123, 456, '.jpg');
  const jpegHsTokExplicit85 = await getHSUC({ method: "fill", setWidth: 25, setHeight: 25, quality: 85, format: "keep" }, examplePng, 1, 1, 123, 456, '.jpg');

  test.eq(jpegJsTok, jpegHsTok);
  test.eq(jpegJsTokExplicit85, jpegHsTokExplicit85);

  test.eqPartial({ item: { type: 1, id: 123, cc: 456, resizemethod: { method: 'fill', setwidth: 25, setheight: 25, quality: 0 } } }, await analyze(jpegJsTok, '.jpg'));
  test.eqPartial({ item: { type: 1, id: 123, cc: 456, resizemethod: { method: 'fill', setwidth: 25, setheight: 25, quality: 85 } } }, await analyze(jpegJsTokExplicit85, '.jpg'));

  //the uploaded file's own name may use either .tif or .tiff, both should be dropped from the URL
  for (const fileName of ["scan.tif", "scan.tiff", "scan.TIFF"]) {
    const exampleTiff = { ...examplePng, mediaType: "image/tiff", fileName, dominantColor: null };
    test.eq(/\/scan\.jpg$/, fromMetaDatatoResized(1, exampleTiff, { method: "none", format: "image/jpeg" }).link, `Should not keep the extension of '${fileName}'`);
  }
}

async function testImgCache() {
  const fish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getImageMetadata: true });
  test.throws(/Cannot use toResize/, () => fish.toResized({ method: "none" }));

  const testsitejs = await test.getTestSiteJS();
  const snowbeagle = await testsitejs.openFile("photoalbum/snowbeagle.jpg");
  const snowbeagleAvifFile = await testsitejs.openFile("photoalbum/snowbeagle.avif");
  const snowBeagleWebpFile = await testsitejs.openFile("photoalbum/snowbeagle.webp");
  const goldfishpng = await testsitejs.openFile("photoalbum/goudvis.png");
  const transparentPngFile = await testsitejs.openFile("photoalbum/transparency.png");
  test.assert(snowbeagle.data && snowbeagleAvifFile.data && snowBeagleWebpFile.data && goldfishpng.data && transparentPngFile.data);
  const snowbeaglewithrefpoint = snowbeagle.data;
  snowbeaglewithrefpoint.refPoint = { x: 107, y: 142 }; // Set refPoint in horizontal 1/4 and vertical middle of the image
  const wrappedBeagle = snowbeaglewithrefpoint.toResized({ method: "none", format: "keep" });
  test.eq("#EAECEF", wrappedBeagle.dominantColor);
  test.eq("25.0000% 50.0000%", wrappedBeagle.objectPosition);
  test.eq(wrappedBeagle.link, (await loadlib("mod::system/lib/cache.whlib").WrapCachedImage(snowbeagle.data, { method: "none", fixorientation: true, format: "keep" })).link);
  test.eq(428, wrappedBeagle.width);
  test.eq(284, wrappedBeagle.height);
  const dlSnowBeagle = await fetchUCLink(wrappedBeagle.link, "image/jpeg");
  const snowBeagleJpeg = await createSharpImage(dlSnowBeagle.fetchBuffer);
  const snowBeagleAvif = await createSharpImage(await snowbeagleAvifFile.data.file.arrayBuffer());
  const snowBeagleWebp = await createSharpImage(await snowBeagleWebpFile.data.file.arrayBuffer());
  const transparentPng = await createSharpImage(await transparentPngFile.data.file.arrayBuffer());

  const wrappedGoldfishPng = goldfishpng.data.toResized({ method: "none", format: "keep" });
  const dlFishPng = await fetchUCLink(wrappedGoldfishPng.link, "image/png");
  const imgFishPng = await createSharpImage(dlFishPng.fetchBuffer);

  //convert to WEBP using imagecache
  const wrappedGoldfishWebp = goldfishpng.data.toResized({ method: "none", format: "image/webp" });
  test.eq(/\/goudvis\.webp$/, wrappedGoldfishWebp.link, "Should not contain 'png' in the name");
  const dlFishWebp = await fetchUCLink(wrappedGoldfishWebp.link, "image/webp");
  await compareSharpImages(imgFishPng, await createSharpImage(dlFishWebp.fetchBuffer));

  //verify compatibility setting does something
  const snowBeagleWebp10 = await fetchUCLink(snowbeagle.data.toResized({ method: "none", format: "image/webp", quality: 10 }).link, "image/webp");
  const snowBeagleWebp90 = await fetchUCLink(snowbeagle.data.toResized({ method: "none", format: "image/webp", quality: 90 }).link, "image/webp");
  await compareSharpImages(snowBeagleJpeg, await createSharpImage(snowBeagleWebp10.fetchBuffer), { minMSE: 10, maxMSE: 40 });
  await compareSharpImages(snowBeagleJpeg, await createSharpImage(snowBeagleWebp90.fetchBuffer), { minMSE: 1, maxMSE: 5 });

  //convert to AVIF using imagecache
  const wrappedGoldfishAvif = goldfishpng.data.toResized({ method: "none", format: "image/avif" });
  test.eq(/\/goudvis\.avif$/, wrappedGoldfishAvif.link, "Should not contain 'png' in the name");

  //however if we download it... we'll see a PNG first!
  const dlFishAvifFast = await fetchUCLink(wrappedGoldfishAvif.link, "image/png");
  console.log(`${dlFishAvifFast.finalurl} (now an ${dlFishAvifFast.contentType})`);
  test.eq("public, max-age=60", dlFishAvifFast.cacheControl);
  test.assert(dlFishAvifFast.lastModified, "Expected Last-Modified header to be set for the fast JPEG result");

  //as fast JPEGs go through a dynamic path they need to implement 304 handling themselves. verify they did it right:
  const dlFishAvifFastCheck304 = await fetch(dlFishAvifFast.finalurl, { headers: { "If-Modified-Since": dlFishAvifFast.lastModified! } });
  test.eq(304, dlFishAvifFastCheck304.status, `Expected 304 Not Modified for ${dlFishAvifFast.finalurl} with If-Modified-Since: ${dlFishAvifFast.lastModified}`);

  //this will trigger a process to eventually create an AVIF. fetchUCLink willl wait for that AVIF
  const dlFishAvif = await fetchUCLink(wrappedGoldfishAvif.link, "image/avif");
  await compareSharpImages(imgFishPng, await createSharpImage(dlFishAvif.fetchBuffer), { maxMSE: 0.20 });
  test.eq("public, max-age=31536000, immutable", dlFishAvif.cacheControl);

  //And verify that the AVIF also implements 304 handling correctly
  const dlFishAvifCheck304 = await fetch(dlFishAvif.finalurl, { headers: { "If-Modified-Since": dlFishAvif.lastModified! } });
  test.eq(304, dlFishAvifCheck304.status, `Expected 304 Not Modified for ${dlFishAvif.finalurl} with If-Modified-Since: ${dlFishAvif.lastModified}`);

  //Test with a transparent image
  const wrappedTransparentAvif = transparentPngFile.data.toResized({ method: "none", format: "image/avif" });
  const dlTransparentAvif_Fast = await fetchUCLink(wrappedTransparentAvif.link, "image/png");
  await compareSharpImages(transparentPng, await createSharpImage(dlTransparentAvif_Fast.fetchBuffer));
  const dlTransparentAvif = await fetchUCLink(wrappedTransparentAvif.link, "image/avif");
  await compareSharpImages(transparentPng, await createSharpImage(dlTransparentAvif.fetchBuffer));

  //verify compatibility setting does something
  const snowBeagleAvif10_JPEG = await fetchUCLink(snowbeagle.data.toResized({ method: "none", format: "image/avif", quality: 10 }).link, "image/jpeg");
  await compareSharpImages(snowBeagleJpeg, await createSharpImage(snowBeagleAvif10_JPEG.fetchBuffer), { maxMSE: 0.5 });

  const snowBeagleAvif10 = await fetchUCLink(snowbeagle.data.toResized({ method: "none", format: "image/avif", quality: 10 }).link, "image/avif");
  await compareSharpImages(snowBeagleJpeg, await createSharpImage(snowBeagleAvif10.fetchBuffer), { minMSE: 10, maxMSE: 80 });

  const snowBeagleAvif90Fast = await fetchUCLink(snowbeagle.data.toResized({ method: "none", format: "image/avif", quality: 90 }).link, "image/jpeg");
  await compareSharpImages(snowBeagleJpeg, await createSharpImage(snowBeagleAvif90Fast.fetchBuffer), { maxMSE: 15 }); //higher MSE for the quick JPEG

  const snowBeagleAvif90 = await fetchUCLink(snowbeagle.data.toResized({ method: "none", format: "image/avif", quality: 90 }).link, "image/avif");
  await compareSharpImages(snowBeagleJpeg, await createSharpImage(snowBeagleAvif90.fetchBuffer), { minMSE: 0.1, maxMSE: 3 });

  //cross avif->webp and webp->avif
  const avifBeagleAsWebP = await fetchUCLink(snowbeagleAvifFile.data.toResized({ method: "none", format: "image/webp" }).link, "image/webp");
  await compareSharpImages(snowBeagleWebp, await createSharpImage(avifBeagleAsWebP.fetchBuffer), { minMSE: 0, maxMSE: 8 });
  const webPBeagleAsAvif = await fetchUCLink(snowBeagleWebpFile.data.toResized({ method: "none", format: "image/avif" }).link, "image/avif");
  await compareSharpImages(snowBeagleAvif, await createSharpImage(webPBeagleAsAvif.fetchBuffer), { minMSE: 0, maxMSE: 11 });
  const avifBeagleAsJpeg = await fetchUCLink(snowbeagleAvifFile.data.toResized({ method: "none", format: "image/jpeg" }).link, "image/jpeg");
  await compareSharpImages(snowBeagleWebp, await createSharpImage(avifBeagleAsJpeg.fetchBuffer), { minMSE: 0, maxMSE: 10 });

  const avifBeagleAsAvif = await fetchUCLink(snowbeagleAvifFile.data.toResized({ method: "none", format: "keep" }).link, "image/avif");
  test.assert(snowbeagleAvifFile.data.hash);
  test.eq(snowbeagleAvifFile.data.hash, avifBeagleAsAvif.resource.hash);

  const kikkerdata = await whfsType("http://www.webhare.net/xmlns/beta/test").get(testsitejs.id) as any; //FIXME remove 'as any' as soon as we have typings
  const wrappedKikker = kikkerdata.arraytest[0].blobcell.toResized({ method: "none", fixorientation: true, format: "keep" });
  await fetchUCLink(wrappedKikker.link, "image/jpeg");
  test.eq(wrappedKikker.link, (await loadlib("mod::system/lib/cache.whlib").WrapCachedImage(kikkerdata.arraytest[0].blobcell, { method: "none", fixorientation: true, format: "keep" })).link);

  //test BMP to WEBP
  const homersbrainBMP = await testsitejs.openFile("photoalbum/homersbrain.bmp");
  const wrappedHomersbrainWebp = homersbrainBMP.data?.toResized({ method: "none", format: "image/webp" });
  const dlHomersbrainWebp = await fetchUCLink(wrappedHomersbrainWebp!.link, "image/webp");

  const homersbrainPNG = await ResourceDescriptor.fromResource("mod::webhare_testsuite/tests/system/testdata/homersbrain.png", { getImageMetadata: true });
  const homersbrainSharp = await createSharpImage(await homersbrainPNG.resource.arrayBuffer());
  await compareSharpImages(homersbrainSharp, await createSharpImage(dlHomersbrainWebp.fetchBuffer));

  //test rotation fixing
  const landscape5 = await testsitejs.openFile("photoalbum/landscape_5.jpg");
  const wrappedLandscape5 = landscape5.data?.toResized({ method: "none", format: "image/avif" });
  const dlLandscape5 = await fetchUCLink(wrappedLandscape5!.link, "image/avif");
  const landscape_proper = await ResourceDescriptor.fromResource("mod::webhare_testsuite/tests/baselibs/hsengine/data/exif/landscape_5-fixed.jpg", { getImageMetadata: true });
  const landscapeSharp = await createSharpImage(await landscape_proper.resource.arrayBuffer());
  await compareSharpImages(landscapeSharp, await createSharpImage(dlLandscape5.fetchBuffer), { maxMSE: 80 });
}

async function testFitCanvasJpegBackground() {
  const testsite = await test.getTestSiteJS();
  const snowbeagle = await testsite.openFile("photoalbum/snowbeagle.jpg");
  test.assert(snowbeagle.data);
  test.eq(428, snowbeagle.data.width);
  test.eq(284, snowbeagle.data.height);

  const wrapped = snowbeagle.data.toResized({ method: "fitcanvas", width: 800, height: 600, format: "keep" });
  const fetched = await fetchUCLink(wrapped.link, "image/jpeg");
  const image = await createSharpImage(fetched.fetchBuffer);
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  test.eq(800, info.width);
  test.eq(600, info.height);
  test.eq(3, info.channels);

  for (const [x, y] of [[0, 0], [400, 0], [799, 0], [0, 300], [799, 300], [0, 599], [400, 599], [799, 599]]) {
    const offset = (y * info.width + x) * info.channels;
    test.eq([255, 255, 255], Array.from(data.subarray(offset, offset + info.channels)), `Default JPEG canvas background at (${x}, ${y}) should be white`);
  }
}

async function testFileCache() {
  await beginWork();
  const testsite = await test.getTestSiteJS();
  const tmpfolder = await test.getTestSiteHSTemp();
  const docxje = await tmpfolder.createFile("empty.docx", { data: await ResourceDescriptor.fromResource("mod::webhare_testsuite/tests/system/testdata/empty.docx") /* FIXME, publish: false*/ });
  const extensionless = await tmpfolder.createFile("extensionless", { data: await ResourceDescriptor.from(Buffer.from("\x00\x01\x02\x03")) });
  const oddity = await tmpfolder.createFile("Bowie Space!.oddity", { data: await ResourceDescriptor.from(Buffer.from("Space?")) });
  const oddity2 = await tmpfolder.createFile("Bowie Space!.oddity 2!", { data: await ResourceDescriptor.from(Buffer.from("Space?")) });
  const pdf = await tmpfolder.createFile("test.pdf", { data: await ResourceDescriptor.fromResource("mod::webhare_testsuite/web/resources/tests/test.pdf") });
  const svg = await tmpfolder.createFile("script.svg", { data: await ResourceDescriptor.from(Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><script>document.title="svg-script-ran"</script><text x="5" y="25">svg</text></svg>`), { mediaType: "image/svg+xml" }) });
  //An SVG without an XML declaration and without a media type must be recognized from its contents
  const untypedSVG = await tmpfolder.createFile("untyped.svg", { data: await ResourceDescriptor.from(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>`)) });
  test.assert(docxje.data && oddity.data && oddity2.data && extensionless.data && pdf.data && svg.data && untypedSVG.data);

  await commitWork();

  const docxjelink = docxje.data.toLink({ fileName: "empty.docx" });
  test.eq(/\/empty.docx$/, docxjelink);
  const docxjelink_fetched = await fetch(new URL(docxjelink, backendConfig.backendURL));
  test.eq(200, docxjelink_fetched.status, `Failed to fetch ${docxjelink_fetched.url}`);
  test.eq("application/vnd.openxmlformats-officedocument.wordprocessingml.document", docxjelink_fetched.headers.get("content-type"));
  test.eq("sandbox", docxjelink_fetched.headers.get("content-security-policy"), "Unified cache content should be sandboxed");

  //Active content (SVG, PDF) must be served sandboxed so it can't run scripts in the site's origin
  const pdflink = pdf.data.toLink({ fileName: "test.pdf" });
  test.eq(/\/test.pdf$/, pdflink);
  const pdflink_fetched = await fetch(new URL(pdflink, backendConfig.backendURL));
  test.eq(200, pdflink_fetched.status, `Failed to fetch ${pdflink_fetched.url}`);
  test.eq("application/pdf", pdflink_fetched.headers.get("content-type"));
  test.eq("sandbox", pdflink_fetched.headers.get("content-security-policy"));

  const svglink = svg.data.toLink({ fileName: "script.svg" });
  test.eq(/\/script\.svg$/, svglink);
  const svglink_fetched = await fetch(new URL(svglink, backendConfig.backendURL));
  test.eq(200, svglink_fetched.status, `Failed to fetch ${svglink_fetched.url}`);
  test.eq("image/svg+xml", svglink_fetched.headers.get("content-type"));
  test.eq("sandbox", svglink_fetched.headers.get("content-security-policy"));

  test.eq("image/svg+xml", untypedSVG.data.mediaType);
  const untypedSVGLink = untypedSVG.data.toLink({ fileName: "untyped.svg" });
  test.eq(/\/untyped\.svg$/, untypedSVGLink);
  const untypedSVGFetched = await fetch(new URL(untypedSVGLink, backendConfig.backendURL));
  test.eq(200, untypedSVGFetched.status, `Failed to fetch ${untypedSVGFetched.url}`);
  test.eq("image/svg+xml", untypedSVGFetched.headers.get("content-type"));
  test.eq("sandbox", untypedSVGFetched.headers.get("content-security-policy"));

  let odditylink = oddity.data.toLink({ baseURL: backendConfig.backendURL });
  test.eq(/\/bowie-space.oddity.bin$/, odditylink);
  let odditylink_fetched = await fetch(odditylink);
  test.eq(200, odditylink_fetched.status);
  test.eq("application/octet-stream", odditylink_fetched.headers.get("content-type"));

  odditylink = oddity.data.toLink({ allowAnyExtension: true, baseURL: "https://beta.webhare.net/sub/" });
  test.assert(odditylink.startsWith("https://beta.webhare.net/sub/"), "we shouldn't remove subpaths from baseURL as that will break CDNs-in-subdirectory support");

  odditylink = oddity.data.toLink({ allowAnyExtension: true, baseURL: new URL("/", testsite.webRoot!).toString() });
  test.eq(/\/bowie-space.oddity$/, odditylink);
  odditylink_fetched = await fetch(odditylink);
  test.eq(200, odditylink_fetched.status);
  test.eq("application/octet-stream", odditylink_fetched.headers.get("content-type"));

  let oddity2link = oddity2.data.toLink();
  test.eq(/\/bowie-space.oddity-2.bin$/, oddity2link);
  let oddity2link_fetched = await fetch(new URL(oddity2link, backendConfig.backendURL));
  test.eq(200, oddity2link_fetched.status);
  test.eq("application/octet-stream", oddity2link_fetched.headers.get("content-type"));

  //TBH allowAnyExtension sounds like asking for trouble. Once we have a JS webserver attempt to fully lock down the content-type returned
  oddity2link = oddity2.data.toLink({ allowAnyExtension: true });
  test.eq(/\/bowie-space.oddity-2$/, oddity2link);
  oddity2link_fetched = await fetch(new URL(oddity2link, backendConfig.backendURL));
  test.eq(200, oddity2link_fetched.status);
  test.eq("application/octet-stream", oddity2link_fetched.headers.get("content-type"));

  const extensionlesslink = extensionless.data.toLink({ allowAnyExtension: true, baseURL: backendConfig.backendURL });
  test.eq(/\/extensionless$/, extensionlesslink);
  const extensionlesslink_fetched = await fetch(extensionlesslink);
  test.eq(200, extensionlesslink_fetched.status);
  test.eq("application/octet-stream", extensionlesslink_fetched.headers.get("content-type"));
}

async function testWHFSSettingsImgCache() {
  const whfsImageGoldFish = (await whfsType("http://www.webhare.net/xmlns/beta/test").get((await test.getTestSiteJS()).id)).arraytest[0].blobcell;
  test.assert(whfsImageGoldFish);

  const imgFishPng = await createSharpImage(await whfsImageGoldFish.file.arrayBuffer());

  const fetchedGoldFishAVIFLink = whfsImageGoldFish.toResized({ method: "none", format: "image/avif" }).link;
  const fetchedGoldFishAVIFFast = await fetchUCLink(fetchedGoldFishAVIFLink, "image/jpeg");
  await compareSharpImages(imgFishPng, await createSharpImage(fetchedGoldFishAVIFFast.fetchBuffer));
  const fetchedGoldFishAVIF = await fetchUCLink(fetchedGoldFishAVIFLink, "image/avif");
  await compareSharpImages(imgFishPng, await createSharpImage(fetchedGoldFishAVIF.fetchBuffer), { maxMSE: 25 });
}

async function testWRDImgCache() {
  const schema = await createWRDTestSchema();
  const fish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getImageMetadata: true }); //FIXME WRD should auto-complete metadata itself
  await beginWork();
  const unit_id = await schema.insert("whuserUnit", { wrdTitle: "Root unit", wrdTag: "TAG" });
  const personid = await schema.insert("wrdPerson", { testFile: fish, testImage: fish, whuserUnit: unit_id, wrdContactEmail: "goldfish@beta.webhare.net", wrdauthAccountStatus: { status: "active" } });
  await commitWork();

  const wrappedGoldfish = await schema.getFields("wrdPerson", personid, ["testImage"]);
  test.assert(wrappedGoldfish);
  const imgFishPng = await createSharpImage(await wrappedGoldfish.testImage?.file.arrayBuffer() ?? throwError("Failed to load test image"));

  const fetchedGoldFishLink = wrappedGoldfish.testImage!.toResized({ method: "none", format: "keep" }).link;
  test.eq(/goudvis\.png$/, fetchedGoldFishLink);
  const fetchedGoldFish = await fetchUCLink(fetchedGoldFishLink, "image/png");
  test.eq(fetchedGoldFishLink, (await loadlib("mod::system/lib/cache.whlib").WrapCachedImage(wrappedGoldfish.testImage, { method: "none", fixorientation: true, format: "keep" })).link);
  const fetchedGoldFishDirect = await fetchUCLink(wrappedGoldfish.testImage!.toLink(), "image/png");
  test.eq(fetchedGoldFish.resource.hash, fetchedGoldFishDirect.resource.hash);

  const fetchedGoldFishAVIFLink = wrappedGoldfish.testImage!.toResized({ method: "none", format: "image/avif" }).link;
  const fetchedGoldFishAVIFFast = await fetchUCLink(fetchedGoldFishAVIFLink, "image/png");
  await compareSharpImages(imgFishPng, await createSharpImage(fetchedGoldFishAVIFFast.fetchBuffer));
  const fetchedGoldFishAVIF = await fetchUCLink(fetchedGoldFishAVIFLink, "image/avif");
  await compareSharpImages(imgFishPng, await createSharpImage(fetchedGoldFishAVIF.fetchBuffer));
}

test.runTests([
  test.reset,
  clearUnifiedCache,
  testLosslessDetection,
  testResizeMethods,
  testImgMethodPacking,
  testImgCacheTokens,
  testImgCache,
  testFitCanvasJpegBackground,
  testFileCache,
  testWHFSSettingsImgCache,
  testWRDImgCache
]);
