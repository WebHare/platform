import type { RetrievedImagePart, TolliumToddService } from "@mod-tollium/web/ui/js/types";
import type { UIBusyLock } from "@webhare/dompack";
import { debugFlags } from "@webhare/env";
import { createClient } from "@webhare/jsonrpc-client";
import { throwError } from "@webhare/std";
import * as dompack from "dompack";
//@ts-expect-error TS doesn't understand this import, esbuild does
import brokenIcon from '../web/ui/img/broken.svg';
import { composeIconSVG } from "./internal/composeicon";

type ImageOptions = {
  className?: string;
  title?: string;
};

type ImageCacheData = {
  width: number;
  height: number;
  color: string;
};

type ImageCacheEntry = {
  key: string;
  data: ImageCacheData;
  imgs: HTMLImageElement[];
  /** (Data?) URL for the image */
  result?: string;
};

const toddrpc = createClient<TolliumToddService>("tollium:todd");

// The images to load
const imagequeue = new Map();

// The images that are already loaded
const imagecache = new Map<string, ImageCacheEntry>();

// Used to coalesce image loading
let loadimgtimeout: number | null = null, loadimglock: UIBusyLock | null = null;

// Load the image(s) and apply to an <img> node src
function updateCompositeImage(imgnode: HTMLImageElement, imgnames: string[], width: number, height: number, color: string) {
  // If a white image is requested, fallback to (inverted) black if white not directly available
  if (color === "w")
    color = "w,b";
  // If a color image is requested, fallback to black if color not directly available
  else if (color === "c")
    color = "c,b";

  const data = { imgnames, width, height, color: color || "" };
  const key = `${imgnames.join("+")}|${data.width}|${data.height}|${data.color}`;
  const cached = imagecache.get(key);

  // The data-toddimg attribute is used to reload the image after the cache is cleared
  if (imgnode.dataset.toddimg === key)
    return; //already set or being loaded

  // Update the node to explain which image is coming on. Tests that just want to check this name shouldn't need to wait for the image load itself
  imgnode.dataset.toddimg = key;

  // Check if the image isn't already on the queue
  for (const [, value] of imagecache) {
    if (value.imgs.includes(imgnode)) {
      value.imgs.splice(value.imgs.indexOf(imgnode), 1);
      break;
    }
  }

  // Check if this image src is already loaded
  if (cached && cached.result) {
    if (debugFlags.ild)
      console.log("Applying cached " + key);
    applyLoadedResultToImage(cached, imgnode);
    return imgnode;
  }

  // Add the image to the list of images to load
  if (!cached)
    imagecache.set(key, { key, data, imgs: [] });
  if (imgnode)
    imagecache.get(key)!.imgs.push(imgnode);

  if (!imagequeue.has(key)) {
    imagequeue.set(key, data);
    if (debugFlags.ild)
      console.log("Loading image " + key + ", image queue size: " + imagequeue.size);
  }

  // Try to coalesce multiple loadImages calls into one
  if (!loadimgtimeout) {
    if (debugFlags.ild)
      console.log("Setting image loading timeout");
    loadimglock = dompack.flagUIBusy();
    loadimgtimeout = window.setTimeout(() => void loadImages(), 1);
  }
}

async function loadImages() {
  loadimgtimeout = null;
  loadimglock?.release();
  loadimglock = null;

  const lock = dompack.flagUIBusy();

  // Make a list of images to load
  const toload = [];
  if (debugFlags.ild)
    console.warn("Image queue size: " + imagequeue.size);
  for (const [key, data] of imagequeue) {
    const cached = imagecache.get(key) ?? throwError(`Image ${key} missing in cache`);
    if (debugFlags.ild)
      console.log(key, cached);
    // If nobody is waiting for this image, or if it's already loaded, skip it
    if (!cached.imgs.length || cached.result) {
      applyLoadedResult(cached);
      continue;
    }
    toload.push({ key, data });
  }
  imagequeue.clear();

  // Load the images
  if (debugFlags.ild)
    console.info("Loading " + toload.length + " images");

  try {
    const result = await toddrpc.retrieveImages(toload, Boolean(debugFlags.ild));

    if (debugFlags.ild)
      console.info("Received " + result.images.length + " images", result);

    // Store the loaded images
    const loaded = result.images.map(res => {
      // Get the cache entry
      const cached = imagecache.get(res.key) ?? throwError(`Image ${res.key} missing in cache`);

      // Process the image (invert, apply overlays)
      return processImage(res.key, res.images, cached.data);
    });

    if (debugFlags.ild)
      console.info("Applying images");

    loaded.forEach((loadedimg) => {
      // Get the cache entry
      const cached = imagecache.get(loadedimg.key) ?? throwError(`Image ${loadedimg.key} missing in cache`);

      if (!cached.imgs.length)
        return;

      cached.result = loadedimg.result;

      // If no src was returned, the image is broken
      if (!cached.result)
        cached.result = brokenIcon as string;

      // Store the loaded image
      applyLoadedResult(cached);
    });
  } catch (e) {
    console.error(e);
  } finally {
    lock.release();
  }
}

function applyLoadedResult(cached: ImageCacheEntry) {
  if (cached.imgs.length && debugFlags.ild)
    console.log("Applying " + cached.key + " to " + cached.imgs.length + " images");

  // Set the src attribute of the img nodes waiting for this image and clear the list
  cached.imgs.forEach(img => applyLoadedResultToImage(cached, img));
  cached.imgs = [];
}

function applyLoadedResultToImage(cached: ImageCacheEntry, img: HTMLImageElement) {
  img.width = cached.data.width;
  img.height = cached.data.height;
  img.src = cached.result ?? throwError(`Image ${cached.key} has no result`);
}

function processImage(key: string, images: Array<RetrievedImagePart | null>, data: ImageCacheData): { key: string; result?: string } {
  // A default record (null) is returned for broken images. Return an empty src, so the 'broken' image is shown
  if (!images.length) {
    console.error(`Broken image ${key}`);
    return { key };
  }
  const found = images.filter(image => image !== null);
  if (found.length < images.length) {
    console.error(`Broken layer ${images.indexOf(null)} of image ${key}`);
    return { key };
  }

  const layers = found.map(image => {
    // If the layer is black and a white image is wanted, invert it
    if (image.invertable && image.type === "image/svg+xml" && image.color === "b" && data.color === "w,b")
      return { ...image, data: invertImage(image.data) };
    return image;
  });

  if (debugFlags.ild)
    console.log(`Received image ${key} with ${layers.length} layer(s), base type ${layers[0].type}`);

  // A single layer can be used as is
  if (layers.length === 1)
    return { key, result: `data:${layers[0].type};base64,${layers[0].data}` };

  return { key, result: "data:image/svg+xml;base64," + btoa(composeIconSVG(layers, data.width, data.height)) };
}

function invertImage(svgdata: string) {
  svgdata = window.atob(svgdata);
  //console.log(svgdata);
  // Switch '#4a4a4a' and '#f3f3f3', adding a space to prevent double substitution
  // And using doublespaces now, as the CSS rewriter for IE (RewriteImgStyles) will already add the first space
  svgdata = svgdata.replace(/(stroke|fill): ?#4a4a4a;/gi, "$1:  #f3f3f3;");
  svgdata = svgdata.replace(/(stroke|fill): ?#f3f3f3;/gi, "$1:  #4a4a4a;");
  svgdata = svgdata.replace(/(stroke|fill): ?rgb\(74,74,74\);/gi, "$1:  #f3f3f3;");
  svgdata = svgdata.replace(/(stroke|fill): ?rgb\(243,243,243\);/gi, "$1:  #4a4a4a;");
  svgdata = svgdata.replace(/(stroke|fill)="#4a4a4a/gi, "$1=\" #f3f3f3");
  svgdata = svgdata.replace(/(stroke|fill)="#f3f3f3/gi, "$1=\" #4a4a4a");
  svgdata = svgdata.replace(/(stroke|fill)="rgb\(74,74,74\)/gi, "$1=\" #f3f3f3");
  svgdata = svgdata.replace(/(stroke|fill)="rgb\(243,243,243\)/gi, "$1=\" #4a4a4a");
  //console.log(svgdata);
  return window.btoa(svgdata);
}

export function resetImageCache() {
  if (debugFlags.ild)
    console.warn("Clearing image cache");

  imagequeue.clear();
  imagecache.clear();
  if (loadimgtimeout) {
    window.clearTimeout(loadimgtimeout);
    loadimgtimeout = null;
  }
  if (loadimglock) {
    loadimglock.release();
    loadimglock = null;
  }

  loadMissingImages({ force: true });
}

export function loadMissingImages({ force, node }: { force?: boolean; node?: HTMLElement } = {}) {
  for (const img of (node || document).querySelectorAll<HTMLImageElement>("img[data-toddimg]")) {
    if ((!img.src || force) && img.dataset.toddimg) {
      const data = img.dataset.toddimg.split("|");
      img.dataset.toddimg = data.slice(0, 4).join("|") + "|reloading";
      updateCompositeImage(img, data[0].split("+"), parseInt(data[1]), parseInt(data[2]), data[3]);
    }
  }
}

export function createImage(imgname: string, width: number, height: number, color: "b" | "c" | "w", eloptions?: ImageOptions) {
  return createCompositeImage(imgname.split("+"), width, height, color, eloptions);
}

function createCompositeImage(imgnames: string[], width: number, height: number, color: "b" | "c" | "w", eloptions?: ImageOptions) {
  const imgnode = dompack.create('img', { width, height, ...eloptions });
  updateCompositeImage(imgnode, imgnames, width, height, color);
  return imgnode;
}

export function updateImage(imgnode: HTMLImageElement, imgname: string, width: number, height: number, color: "b" | "c" | "w") {
  return updateCompositeImage(imgnode, imgname.split("+"), width, height, color);
}
