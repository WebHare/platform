import { encodeHSON, decodeHSON, Marshaller, HareScriptType, getHareScriptResourceDescriptor } from "@webhare/hscompat/src/hson";
import { dateToParts, type ValidDateTimeSources } from "@webhare/hscompat/src/datetime.ts";
import { pick, slugify, throwError, typedEntries, typedFromEntries, type MaybePromise } from "@webhare/std";
import * as crypto from "node:crypto";
import { WebHareBlob, type WebHareDiskBlob } from "./webhareblob";
import { basename, extname } from "node:path";
import { isAbsoluteResource, toFSPath } from "./resources";
import { createSharpImage, type Sharp, type SharpMetadata } from "@webhare/deps";
import type { HSVMVar } from "@webhare/harescript/src/wasm-hsvmvar";
import { backendConfig, getFullConfigFile } from "@mod-system/js/internal/configuration";
import { decodeBMP } from "./bmp-to-raw";
import { getKMeansPalette } from "./kmeans-palette";
import { db } from "@webhare/whdb";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { selectFSFullPath, selectFSHighestParent, selectFSWHFSPath } from "@webhare/whdb/src/functions";
import { lookupWHFSObject } from "@webhare/whfs/src/database";
import { getWHType } from "@webhare/std/src/quacks";
import { IntExtLink, isIntExtLink, type ExportedIntExtLink } from "./intextlink";
import { __getBlobDatabaseId, createPGBlobByBlobRec } from "@webhare/whdb/src/blobs";
import { decryptForThisServer, encryptForThisServer } from "./secrets";
import { SetDataError } from "./codec-support";
import { isHistoricWHFSSpace } from "@webhare/whfs/src/path-support";
import { getAssetBase } from "@webhare/env";
import { open, readFile, stat } from "node:fs/promises";

declare module "@webhare/services" {
  interface ServerEncryptionScopes {
    "platform:blob": {
      db: string;
      until: Date;
      /** Media type to serve the blob as (only safe types are honoured by the download handler) */
      mediaType?: string;
    };
  }
}


const MaxImageScanSize = 50 * 1024 * 1024; //Size above which we don't trust images. Now 50MB starting with WH5.9.2/WH6.0. Keep in sync with filetypes.whlib
/* Progressive JPEGs, interlaced PNGs and WebP, GIF and HEIF/AVIF images can't be decoded sequentially, so libvips keeps the whole
   image in memory while decoding it (a 3 KB AVIF file of 16000x16000 pixels takes 3.5 GB). So does our own BMP decoder. Limit these to 50 megapixels (eg. 8660x5773)
   so a small file can't make us allocate gigabytes. Other images are limited by sharp's limitInputPixels (default 0x3FFF * 0x3FFF pixels),
   which it already checks when reading the image header */
const MaxNonSequentialImagePixels = 50_000_000;
const NonSequentialImageFormats = ["webp", "gif", "heif"];
const BlobLinkValidity = 86400_000; //one day

export const PackMethods = {
  none: 0,
  fit: 1,
  scale: 2,
  fill: 3,
  fitCanvas: 5,
  scaleCanvas: 6
} as const;

//List of bitmap formats we support for upload and editing. (image/gif is unsafe to edit as it will generally be used for animation!)
export const supportedBitmapImages = ["image/jpeg", "image/png", "image/webp", "image/avif"];
export const outputFormats = ["keep", "image/jpeg", "image/gif", "image/png", "image/webp", "image/avif"] as const; //outputFormats mirrors graphics.whlib __packformats. Note that the ordering cannot change as this is directly mapped to an integer in the packed format

export function isValidOutputFormat(format: string): format is typeof outputFormats[number] {
  return outputFormats.includes(format as typeof outputFormats[number]);
}

const EmptyFileHash = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";
const DefaultMediaType = "application/octet-stream";
const BitmapImageTypes = ["image/jpeg", "image/gif", "image/png", "image/webp", "image/avif"];
const MapBitmapImageTypes: Record<string, string> = {
  "jpeg": "image/jpeg",
  "png": "image/png",
  "gif": "image/gif",
  "webp": "image/webp",
  "heif": "image/avif",
  "tiff": "image/tiff"
};

const metadataFields = ["extension", "mediaType", "width", "height", "refPoint", "dominantColor", "hash", "fileName", "sourceFile"] as const;

/** The result of a toResized() call */
export type ResizedImage = {
  /** Link to the image. May start with `http://`, `https://`, `//` or `/` */
  link: string;
  /** Post-resize width in pixels */
  width: number;
  /** Post-resize height in pixels */
  height: number;
  /** Dominant color as `#RRGGBB` hex code, `transparent` if the image is (nearly) completely transparent, null if not known */
  dominantColor: string | null;
  /** Object position as `x% y%` (eg 25.0000% 50.0000%) */
  objectPosition: string | null;
};

type LegacyResizeMethodName = "fitcanvas" | "scalecanvas";
export type ResizeMethodName = keyof typeof PackMethods | LegacyResizeMethodName;
export type OutputFormatName = Exclude<typeof outputFormats[number], null>;

export type ExportMapWhfsLinkInfo = {
  id: number;
  whfsPath: string;
  isFolder: boolean;
  parentSite: number | null;
  parentSiteName: string | null;
  sitePath: string;
  defaultMapping: string;
};
export type ExportOptions = {
  export?: boolean;
  /** Callback that should attempt to store/refer blobs outside the export structure */
  exportFile?: (file: WebHareBlob, info: Pick<ResourceBaseMetadata, "fileName" | "extension" | "hash" | "mediaType">) => MaybePromise<ExportedBlobReference | undefined>;
  mapWhfsLink?: (data: ExportMapWhfsLinkInfo) => string | null | Promise<string | null>;
};

export type ImportOptions = {
  unmapWhfsLink?: (mappedPath: string) => number | null | undefined | Promise<number | null | undefined>;
  /** Generic file import callback. This callback gets the first shot at importing files to process eg `asset:` resource references */
  importFile?: (file: ExportedBlobReference) => MaybePromise<WebHareBlob | undefined>;
  /** Set to allow resource: references to be imported where a blob is expected */
  allowResourceImports?: boolean;
  /** We're receiving data from HareScript? This allows us to accept 'data' in resource members */
  sourceIsHareScript?: boolean;
};

export type LinkMethod = {
  allowAnyExtension?: boolean;
  embed?: boolean;
  fileName?: string;
  baseURL?: string;
};

//TODO make ResizeMethod smarter - reject most props when "none" is set etc
export type ResizeMethod = {
  // method: "none";
  // method: Exclude<ResizeMethodName, "none">;
  method: ResizeMethodName;
  quality?: number;
  blur?: number;
  format?: "keep" | OutputFormatName;
  bgColor?: number | "transparent";
  noForce?: boolean;
  grayscale?: boolean;
  width?: number;
  height?: number;
};

/** PackableResizeMethod is ResizeMethod without local defaults that are encoded into the packet.
    Currently that excludes an unspecified format as we expect that to be resolved to either 'keep' or an explicit format
    depending on the configured defaultImageFormat */
export type PackableResizeMethod = ResizeMethod & Required<Pick<ResizeMethod, "format">>;

type ResourceResizeOptions = Partial<ResizeMethod> & LinkMethod;
export interface ResizeSpecs {
  outWidth: number;
  outHeight: number;
  outType: Exclude<typeof outputFormats[number], "keep">;
  renderX: number;
  renderY: number;
  renderWidth: number;
  renderHeight: number;
  bgColor: number | "transparent";
  noForce: boolean;
  quality: number;
  grayscale: boolean;
  rotate: number;
  mirror: boolean;
  blur: number;
  refPoint: { x: number; y: number } | null;
}

export interface ResourceScanOptions {
  mediaType?: string;
  fileName?: string;
  getHash?: boolean;
  getImageMetadata?: boolean;
  getDominantColor?: boolean;
  sourceFile?: number | null;
}

interface ResourceBaseMetadata {
  ///The proper or usual extension for the file's mimetype, if known to webhare. Either null or a text starting with a dot ('.')
  extension: string | null;
  ///Media type (http://www.iana.org/assignments/media-types/)
  mediaType: string;
  ///Width (in pixels), null if not known or not applicable
  width: number | null;
  ///Height (in pixels)
  height: number | null;
  ///Reference point if set, default record otherwise
  refPoint: { x: number; y: number } | null;
  ///Image's dominant color as a `#RRGGBB` code, `transparent` if the image is (nearly) completely transparent, null if not known or not an image. Only extracted if the getDominantColor option is enabled
  dominantColor: string | null;
  ///UFS encoded SHA-256 hash of the file. Only calculated if the generatehash option is enabled
  hash: string | null;
  ///filename
  fileName: string | null;
}

export interface ExportedResourceMetadata extends ResourceBaseMetadata {
  ///Path to original in image library
  sourceFile: string | null;
}

/** An exported blob reference */
export type ExportedBlobReference = {
  /** Directly embedded base64 encoded data */
  base64: string;
} | {
  /** URL to fetch */
  fetch: string;
  /** Size of the resource */
  size: number;
} | {
  /** Reference to a resource shipped with a module */
  resource: string;
} | {
  /** Reference to an asset file shipped with eg a ZIP file or on-disk folder tree */
  asset: string;
};

export type ExportedResource = Partial<ExportedResourceMetadata> & { file: ExportedBlobReference };

export type WebHareDBLocation = {
  /** Source. 1 = fsobjects, 2 = fssettings, 3 = wrdsetting, 4 = formresult */
  source: number;
  /** ID */
  id: number;
  /** Creation check. Type-specific identifier to protect against replays if an ID is reused */
  cc: number;
};

export interface ResourceMetadata extends ResourceBaseMetadata {
  /** Original in image library */
  sourceFile: number | null;
  /** Database location support cached URL generation */
  dbLoc?: WebHareDBLocation;
}

export interface ResourceSourceMetadata extends ResourceBaseMetadata {
  /** Original in image library */
  sourceFile: string | number | null;
}

export type SourceBlobReference = ExportedBlobReference | WebHareBlob;

export type ResourceSource = Partial<ResourceSourceMetadata> & {
  file: SourceBlobReference;
};

export type ResourceMetadataInit = Partial<ResourceMetadata> & Pick<ResourceMetadata, "mediaType">;

/** Check and normalize a dominant color
    @param color - The color to check
    @param createError - Creates the error to throw if the color is invalid
    @returns The color as `#RRGGBB` (uppercased) or `transparent`, null if empty
*/
function normalizeDominantColor(color: string | null | undefined, createError: (message: string) => Error): string | null {
  if (!color)
    return null;
  if (color === "transparent")
    return color;
  if (/^#[0-9A-F]{6}$/i.test(color))
    return color.toUpperCase();
  throw createError(`Invalid color format '${color}', expected 6-digit hex color or 'transparent'`);
}

export const mimeToExt: Record<string, string> = {
  "image/tiff": ".tif",
  "image/x-bmp": ".bmp",
  "image/gif": ".gif",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/svg+xml": ".svg",
  "image/webp": ".webp",
  "image/avif": ".avif",

  "application/zip": ".zip",

  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",

  "application/vnd.oasis.opendocument.text": ".odt",
  "application/vnd.oasis.opendocument.spreadsheet": ".ods",
  "application/vnd.oasis.opendocument.presentation": ".odp",
  "application/vnd.oasis.opendocument.graphics": ".odg",
  "application/vnd.oasis.opendocument.chart": ".odc",
  "application/vnd.oasis.opendocument.formula": ".odf",
  "application/vnd.oasis.opendocument.image": ".odi",
  "application/vnd.oasis.opendocument.text-master": ".odm",
  "application/vnd.oasis.opendocument.base": ".odb",
  "application/vnd.oasis.opendocument.database": ".odb", //TODO this is not yet supported by the platform
  "application/vnd.oasis.opendocument.text-template": ".ott",
  "application/vnd.oasis.opendocument.spreadsheet-template": ".ots",
  "application/vnd.oasis.opendocument.presentation-template": ".otp",
  "application/vnd.oasis.opendocument.graphics-template": ".otg",
  "application/vnd.oasis.opendocument.chart-template": ".otc",
  "application/vnd.oasis.opendocument.formula-template": ".otf",
  "application/vnd.oasis.opendocument.image-template": ".oti",
  "application/vnd.oasis.opendocument.text-web": ".oth",

  "application/vnd.android.package-archive": ".apk",
  "application/x-silverlight-app": ".xap",

  "application/msword": ".doc",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.ms-powerpoint": ".ppt",

  "application/x-webhare-template": ".tpl",
  "application/x-webhare-library": ".whlib",
  "application/x-webhare-shtmlfile": ".shtml",
  "application/x-webhare-harescriptfile": ".whscr",

  "text/xml": ".xml",

  "application/x-javascript": ".js",
  "application/javascript": ".js",
  "audio/amr": ".amr",
  "text/css": ".css",
  "text/csv": ".csv",
  "audio/x-wav": ".wav",
  "audio/mpeg": ".mp3",
  "video/mpeg": ".mpg",
  "video/x-msvideo": ".avi",
  "video/quicktime": ".mov",
  "video/mp4": ".mp4",
  "image/vnd.microsoft.icon": ".ico",
  "application/x-rar-compressed": ".rar",
  "text/html": ".html",
  "application/x-gzip": ".gz",
  "text/plain": ".txt",
  "application/pdf": ".pdf",
  "message/rfc822": ".eml",
  "text/x-vcard": ".vcf",
  "video/x-flv": ".flv",
  "text/calendar": ".ics"
};

export function isResourceDescriptor(value: unknown): value is ResourceDescriptor {
  return Boolean(value && getWHType(value) === "ResourceDescriptor");
}

export function exportFileAsFetch(file: WebHareBlob, info?: Pick<ResourceBaseMetadata, "mediaType">): ExportedBlobReference | undefined {
  const dbid = __getBlobDatabaseId(file);
  if (dbid) {
    const mediaType = info?.mediaType && info.mediaType !== "application/octet-stream" ? info.mediaType : undefined;
    return {
      fetch: backendConfig.backendURL + `.wh/common/download/blob.shtml?ref=${encryptForThisServer("platform:blob", { db: dbid, until: new Date(Date.now() + BlobLinkValidity), ...(mediaType ? { mediaType } : {}) })}`,
      size: file.size
    };
  }
}

/** Get the proper or usual extension for the file's mimetype
    @param mediaType - Mimetype
    @returns Extension (including the ".", eg ".jpg"), null if no extension has been defined for this mimetype.
*/
function getExtensionForMediaType(mediaType: string): string | null {
  return mimeToExt[mediaType] ?? null;
}

/** Get the mime type by extension
    @param ext - Extension including initial dot
    @returns Mime type or null
*/
/* The image cache (mod::platform/js/cache/imgcache.ts) has its own version, which looks up the configured types in the
   system.mimetypes table and falls back to application/octet-stream. We can't use that one: this function must be the
   inverse of getExtensionForMediaType, return null for an unknown extension, and not need the database */
function getMimeTypeForExtension(ext: string): string | null {
  for (const [mime, ext2] of Object.entries(mimeToExt)) {
    if (ext2 === ext)
      return mime;
  }
  return null;
}

type SerializedScanData = {
  x?: string;
  m?: string;
  w?: number;
  h?: number;
  r?: 0 | 90 | 180 | 270;
  s?: boolean;
  p?: { x: number; y: number };
  d?: string;
  /** File name. For images embedded in a rich text document this holds the content id, and 'n' holds the file name */
  f?: string;
  /** File name of an embedded image, whose 'f' holds its content id */
  n?: string;
};


function colorToHex({ r, g, b }: { r: number; g: number; b: number }) {
  return "#" + (("0" + r.toString(16)).slice(-2) + ("0" + g.toString(16)).slice(-2) + ("0" + b.toString(16)).slice(-2)).toUpperCase();
}

/** Convert an ID to a site:: or whfs:: path for export */
export async function mapExternalWHFSRef(inId: number, options?: ExportOptions): Promise<string | null> {
  if (!inId)
    return null;

  //should this be in WHFS or some shared 'simple low level WHFS library' shared between the various export/importers ?
  //TODO return 'null' for objects in hidden /webhare-private/ folders?
  const objinfo = await db<PlatformDB>().selectFrom("system.fs_objects").where("id", "=", inId).
    select("isfolder").
    select(selectFSHighestParent().as("parentsite")).
    select(selectFSWHFSPath().as("whfspath")).
    select(selectFSFullPath().as("fullpath")).
    executeTakeFirst();

  if (!objinfo)
    return null;

  const parentSiteName = (objinfo.parentsite ? (await db<PlatformDB>().selectFrom("system.sites").select(["name"]).where("id", "=", objinfo.parentsite).executeTakeFirst())?.name : null) ?? null;
  let mapped = parentSiteName ? `site::${parentSiteName}${objinfo.fullpath}` : isHistoricWHFSSpace(objinfo.whfspath) ? null : `whfs::${objinfo.whfspath}`;

  if (mapped && options?.mapWhfsLink) {
    mapped = await options.mapWhfsLink({
      id: inId,
      whfsPath: objinfo.whfspath,
      isFolder: objinfo.isfolder,
      parentSite: objinfo.parentsite,
      parentSiteName,
      sitePath: objinfo.fullpath,
      defaultMapping: mapped,
    });
    //we're not validating the return value: unmapWhfsLink is always preprocessing and it's your responsibility to match both sides of export/import
  }
  return mapped;
}

/** Import a site:: or whfs:: path*/
export async function unmapExternalWHFSRef(inId: string, options?: ImportOptions): Promise<number | null> {
  if (options?.unmapWhfsLink) {
    const unmapped = await options.unmapWhfsLink(inId);
    if (unmapped !== undefined)
      return unmapped;
  }

  if (!inId.startsWith("site::") && !inId.startsWith("whfs::"))
    throw new Error(`WHFS link unmapper is required for WHFS paths that are not site:: or whfs:: (prefix: ${/^([^:]*)::?/.exec(inId)?.[1] || "unknown"})`);

  const target = await lookupWHFSObject(0, inId);
  return target > 0 ? target : null;
}

export function exportIntExtLink(value: IntExtLink | null, options?: ExportOptions): MaybePromise<ExportedIntExtLink | null> {
  if (value?.internalLink)
    return mapExternalWHFSRef(value.internalLink, options).then(id => id ? {
      internalLink: id,
      ...(value.append ? { append: value.append } : {})
    } : null);
  if (value?.externalLink)
    return { externalLink: value.externalLink };
  return null;
}

export function importIntExtLink(value: IntExtLink | null | ExportedIntExtLink, options?: ImportOptions): MaybePromise<IntExtLink | null> {
  if (!value || isIntExtLink(value))
    return value;

  if ("externalLink" in value)
    return new IntExtLink(value.externalLink);

  return unmapExternalWHFSRef(value.internalLink, options).then(id => id ? new IntExtLink(id, { append: value.append }) : null);
}

export async function createRawBufferFromBMP(image: Blob | string, options?: { maxPixels?: number }) {
  if (typeof image === "string") { //a disk path
    const header = new Uint8Array(2);
    const fd = await open(image, 'r');
    await fd.read(header, 0, 2, 0);
    await fd.close();
    if (header[0] === 0x42 && header[1] === 0x4D) //'B' 'M' - Bitmap
      return decodeBMP(await readFile(image), options);
  } else {
    const header = new Uint8Array(await image.slice(0, 2).arrayBuffer()); //don't read the whole image if it isn't a bitmap
    if (header[0] === 0x42 && header[1] === 0x4D) //'B' 'M' - Bitmap
      return decodeBMP(Buffer.from(await image.arrayBuffer()), options); //TODO avoid copy?
  }
  return null;
}

/** Explain why an image is too expensive to decode, based on the header (which libvips reads without decoding the image)
    @returns An error message, or null if the image can be processed
*/
function getImageDimensionsError(metadata: SharpMetadata): string | null {
  const width = metadata.width ?? 0, height = metadata.height ?? 0;
  if (width * height > MaxNonSequentialImagePixels) {
    if (metadata.isProgressive)
      return `Progressive or interlaced image of ${width}x${height} pixels exceeds the maximum of ${MaxNonSequentialImagePixels} pixels for such images`;
    if (metadata.format && NonSequentialImageFormats.includes(metadata.format))
      return `Image of format '${metadata.format}' and ${width}x${height} pixels exceeds the maximum of ${MaxNonSequentialImagePixels} pixels for this format`;
  }
  return null;
}

async function openSharpImageFromBlob(image: Blob | string, options?: { unsafe?: boolean; mediaType?: string }) {
  if (!options?.unsafe) { //validate input size
    const fileSize = typeof image === "string" ? (await stat(image)).size : image.size;
    if (fileSize >= MaxImageScanSize)
      throw new Error(`Image size of ${fileSize} bytes exceeds maximum image size ${MaxImageScanSize} bytes.`);
  }

  if ((!options?.mediaType?.startsWith("image/") || options?.mediaType === "image/x-bmp")) { //we only check for a BMP if the image type doesn't show it being pointless
    //We decode BMPs ourselves, completely in memory, so they get the same limit as other non-sequential formats
    const decodedBMP = await createRawBufferFromBMP(image, { maxPixels: options?.unsafe ? undefined : MaxNonSequentialImagePixels });
    if (decodedBMP)
      return await createSharpImage(decodedBMP.data, { raw: { width: decodedBMP.width, height: decodedBMP.height, channels: 4 } });
  }

  /* failOn "error" accepts decoder warnings (eg. the nonzero Ah/Al byte some cameras write in the SOS header of a baseline JPEG, https://github.com/lovell/sharp/issues/1578)
     but still rejects truncated and undecodable images. libvips recommends this level combined with only enabling the loaders we need (see loadSharp)
     and checking image dimensions before processing: https://github.com/libvips/libvips/issues/5378 and https://www.libvips.org/API/current/developer-checklist.html */
  return await createSharpImage(typeof image === "string" ? image : await image.bytes(), { failOn: options?.unsafe ? "none" : "error" });
}

/** Open an image for processing
    @param image - Image data or a disk path
    @param options - unsafe: Skip size and sanity checks, and try to decode broken images too. Only use this for images from trusted sources.
                     mediaType: Media type of the image, if known
    @throws If the image is too large or too expensive to decode, or can't be decoded
*/
export async function createSharpImageFromBlob(image: Blob | string, options?: { unsafe?: boolean; mediaType?: string }) {
  const img = await openSharpImageFromBlob(image, options);
  if (!options?.unsafe) {
    const error = getImageDimensionsError(await img.metadata());
    if (error)
      throw new Error(error);
  }
  return img;
}

/** Find the dominant color of an image the way HareScript does: stretch it to 100x100 pixels and take the largest of 6 color clusters
    @returns The color as #RRGGBB, or 'transparent' if (nearly) all pixels are transparent
*/
async function findDominantColor(img: Sharp): Promise<string> {
  //toColourspace("srgb") and ensureAlpha() give us 8-bit RGBA pixels
  const { data } = await img.resize(100, 100, { fit: "fill" }).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const palette = getKMeansPalette(data, {
    clusterCount: 6,
    minimumAlpha: 50, //ignore pixels with an alpha below 20%, as these are hardly visible
    maxIterations: 10, //enough to find the dominant color
    initialPoint: 0.5
  });
  return palette.length ? colorToHex(palette[0]) : "transparent";
}

/** Get the path of a blob that is exactly one file on disk, so sharp can read that file without us loading it into memory
    @returns The path, or null if the blob isn't on disk or is only a part of the file
*/
async function getWholeFilePath(image: WebHareBlob): Promise<string | null> {
  if (getWHType(image) !== "WebHareDiskBlob")
    return null;
  const { path, offset, size } = image as WebHareDiskBlob;
  //libvips would interpret a [...] at the end of a path as loader options
  return !offset && !path.endsWith("]") && (await stat(path)).size === size ? path : null;
}

/** Get the dimensions, media type and optionally the dominant color of an image. HareScript's ScanBlob uses this too
    @returns The metadata, or an empty object if the image can't be read (eg. corrupt or too large to scan)
*/
export async function analyzeImage(image: WebHareBlob, getDominantColor: boolean): Promise<Partial<ResourceMetadata>> {
  if (image.size >= MaxImageScanSize)
    return {}; //too large to scan

  let metadata, dominantColor;
  try {
    const img = await openSharpImageFromBlob(await getWholeFilePath(image) ?? image);
    metadata = await img.metadata();
    //Still report the dimensions of an image that's too expensive to decode, but don't decode it to find its dominant color
    if (getDominantColor && !getImageDimensionsError(metadata))
      dominantColor = await findDominantColor(img);
  } catch (e) {
    if ((e as Error).message.match?.(/Something went wrong installing the "sharp" module/))
      throw e; //rethrow installation issues

    //TODO should we be putting something in the image/metadata to recognize a corrupt image? but perhaps someone was just blindly enabling getImageData on a non-image
    return {}; //assuming it was't an image
  }

  const rotation = metadata.orientation ? ([0, 0, 180, 180, 270, 270, 90, 90] as const)[metadata.orientation - 1] ?? 0 : 0;
  const isrotated = [90, 270].includes(rotation!); //looks like sharp doesn't flip width/height, so we have to do it ourselves
  const mediaType = metadata.format === 'raw' ? 'image/x-bmp' : (metadata.format ? MapBitmapImageTypes[metadata.format] : undefined) || DefaultMediaType;

  return {
    width: metadata[isrotated ? "height" : "width"] || null,
    height: metadata[isrotated ? "width" : "height"] || null,
    dominantColor: dominantColor ?? null,
    mediaType,
    extension: getExtensionForMediaType(mediaType)
  };
}

/** Does this text start like an SVG document? A cheap prefix check, not an XML parse: skips a BOM, the XML declaration,
    processing instructions, comments and an SVG doctype and then expects an svg root element */
export function looksLikeSVG(text: string): boolean {
  let pos = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
  for (; ;) {
    while (pos < text.length && " \t\r\n".includes(text[pos]))
      ++pos;

    let skipTo; //matches the end of what we skip
    if (text.startsWith("<?", pos))
      skipTo = /\?>/g;
    else if (text.startsWith("<!--", pos))
      skipTo = /-->/g;
    else if (text.startsWith("<!", pos)) { //doctype, possibly with an internal subset
      const svgDoctype = /<!DOCTYPE[ \t\r\n]+svg[ \t\r\n>[]/iy;
      svgDoctype.lastIndex = pos;
      if (!svgDoctype.test(text))
        return false; //not an SVG doctype (eg. HTML)
      const subsetStart = text.indexOf("[", pos), tagEnd = text.indexOf(">", pos);
      skipTo = subsetStart >= 0 && subsetStart < tagEnd ? /\][ \t\r\n]*>/g : />/g;
    } else
      return /^<svg[ \t\r\n/>]/.test(text.substring(pos, pos + 5));

    skipTo.lastIndex = pos + 2;
    if (!skipTo.exec(text))
      return false; //runs past the part we looked at
    pos = skipTo.lastIndex;
  }
}

/** Does this resource start like an SVG document? Only looks at the first kilobyte */
async function isSVGResource(resource: WebHareBlob): Promise<boolean> {
  const start = new TextDecoder().decode(await resource.slice(0, 1024).arrayBuffer());
  return looksLikeSVG(start);
}

/** Get the image metadata of a resource. SVGs aren't scanned as they have no pixel dimensions or dominant color for us
    (and sharp would report them as an unknown type), but an SVG stored as application/octet-stream gets its proper media type */
async function scanImageMetadata(resource: WebHareBlob, mediaType: string | undefined, getDominantColor: boolean): Promise<Partial<ResourceMetadata>> {
  if (mediaType === "image/svg+xml")
    return {};
  if ((!mediaType || mediaType === DefaultMediaType) && await isSVGResource(resource))
    return { mediaType: "image/svg+xml", extension: getExtensionForMediaType("image/svg+xml") };
  return await analyzeImage(resource, getDominantColor);
}

export type EncodableResourceMetadata = Omit<ResourceMetadata, "sourceFile" | "extension">;

export function encodeScanData(meta: EncodableResourceMetadata, options?: { contentId?: string }): string {
  const data: SerializedScanData = {};
  if (!meta.hash)
    throw new Error("Hash is required");
  else if (meta.hash !== EmptyFileHash)
    data.x = meta.hash;

  if (!meta.mediaType)
    throw new Error("MediaType is required");
  else if (meta.mediaType !== DefaultMediaType)
    data.m = meta.mediaType;

  if (BitmapImageTypes.includes(meta.mediaType) && (!meta.width || !meta.height))
    throw new Error("Width and height are required for bitmap images");

  if (meta.width)
    data.w = meta.width;
  if (meta.height)
    data.h = meta.height;
  if (meta.refPoint)
    data.p = meta.refPoint;
  if (meta.dominantColor)
    data.d = meta.dominantColor;
  if (options?.contentId) { //an embedded image: the storage format keeps the content id where others keep their file name
    data.f = options.contentId;
    if (meta.fileName && meta.fileName !== options.contentId && !isPlaceholderFileName(meta.fileName))
      data.n = meta.fileName;
  } else if (meta.fileName)
    data.f = meta.fileName;

  return encodeHSON(data);
}

export async function hashStream(r: ReadableStream<Uint8Array>) {
  const hasher = crypto.createHash('sha256');
  for await (const chunk of r)
    hasher.update(chunk);

  return hasher.digest("base64url");
}

/** Add missing data before storing into the database. Eg detect filetypes if still octestreams, get image info...
 * @param meta - Resource descriptor to encode
 * @param options - Options
 * @param options.fileName - Override the fileName to use
 * @param options.contentId - Store as an image embedded in a rich text document, with this content id
*/
export async function addMissingScanData(meta: ResourceDescriptor, options?: {
  fileName?: string;
  contentId?: string;
}) { //TODO cache missing metadata with the resource to prevent recalculation when inserted multiple times
  let newmeta: EncodableResourceMetadata = pick(meta, ["hash", "mediaType", "width", "height", "refPoint", "dominantColor", "fileName"]);
  if (options?.fileName !== undefined)
    newmeta.fileName = options.fileName;

  if (!newmeta.hash)
    newmeta.hash = await hashStream(await meta.resource.getStream());

  if (!newmeta.mediaType)
    throw new Error("mediaType is required");

  if (newmeta.mediaType === "application/octet-stream" || (newmeta.mediaType.startsWith("image/") && (!newmeta.width || !newmeta.dominantColor))) {
    newmeta = { ...newmeta, ...await scanImageMetadata(meta.resource, newmeta.mediaType, true) };
  }

  //An embedded image's file name is only a label and shouldn't decide its type
  if (newmeta.mediaType === "application/octet-stream" && newmeta.fileName && !options?.contentId) {
    //TODO do we want to re-add some of WebHare's file content based magic?
    const mediatype = getMimeTypeForExtension(extname(newmeta.fileName));
    if (mediatype && !mediatype.startsWith("image/"))
      newmeta.mediaType = mediatype;
  }

  return encodeScanData(newmeta, { contentId: options?.contentId });
}

/** Is this a name HareScript's WrapBlob made up for a file without a name ('noname' plus the extension)? We never store or return it as a file name */
export function isPlaceholderFileName(fileName: string): boolean {
  return fileName === 'noname' || fileName.startsWith('noname.');
}

/** Decode the scan data of an image embedded in a rich text document
 * @returns The image's content id (null if it has none) and its metadata. The metadata's fileName is null if no file name was stored with the image
 */
export function decodeEmbeddedScanData(scandata: string): { contentId: string | null; metadata: ResourceMetadata } {
  const parseddata = scandata ? decodeHSON(scandata) as SerializedScanData : {};
  return {
    contentId: parseddata.f || null,
    metadata: buildMetadataFromScanData(parseddata, parseddata.n)
  };
}

export function decodeScanData(scandata: string): ResourceMetadata {
  const parseddata = scandata ? decodeHSON(scandata) as SerializedScanData : {};
  return buildMetadataFromScanData(parseddata, parseddata.f);
}

function buildMetadataFromScanData(parseddata: SerializedScanData, storedFileName: string | undefined): ResourceMetadata {
  let fileName = storedFileName || null;
  if (fileName && isPlaceholderFileName(fileName))
    fileName = null; //WebHare would write 'noname' followed by the extension if the filename was not set. make it clear we didn't have a filename (TODO stop writing 'noname', probably need to rename 'f' for backwards compat with existing data)

  const rotation = parseddata.w ? (parseddata.r || 0) : null;
  const isrotated = [90, 270].includes(rotation!);
  const width = parseddata[isrotated ? "h" : "w"] || null;
  const height = parseddata[isrotated ? "w" : "h"] || null;
  return {
    hash: parseddata.x || EmptyFileHash,
    mediaType: parseddata.m || DefaultMediaType,
    extension: getExtensionForMediaType(parseddata.m || DefaultMediaType),
    width,
    height,
    refPoint: parseddata.p || null,
    dominantColor: parseddata.d || null,
    fileName,
    sourceFile: null
  };
}

function validateResizeMethod(resizemethod: PackableResizeMethod) {
  let methodName: ResizeMethodName;
  if (resizemethod.method === "fitcanvas" || resizemethod.method === "scalecanvas") {
    //TODO start throwing explicitly once all are WH6+ and we can phase out the lowercase names
    methodName = resizemethod.method === "fitcanvas" ? "fitCanvas" as const : "scaleCanvas" as const;
  } else if (['stretch-x', 'stretch-y', 'stretch', 'cropcanvas', 'crop'].includes(resizemethod.method)) { //unsupported methods
    throw new Error(`Resize method '${resizemethod.method}' is no longer supported`);
  } else {
    methodName = resizemethod.method;
  }

  const method = PackMethods[methodName];
  if (method === undefined)
    throw new Error(`Unrecognized method '${resizemethod.method}'`);

  const format = outputFormats.indexOf(resizemethod.format ?? "keep");
  if (format < 0)
    throw new Error(`Unrecognized format '${resizemethod.format}'`);

  return {
    bgColor: 0x00ffffff,
    quality: 0,
    noForce: true,
    blur: 0,
    width: 0,
    height: 0,
    ...resizemethod,
    methodIdx: method,
    formatIdx: format
  } satisfies ResizeMethod & { methodIdx: number; formatIdx: number };
}

export function suggestImageFormat(mediaType: string): Exclude<OutputFormatName, "keep"> {
  if (mediaType === "image/x-bmp")
    return "image/png";
  if (mediaType === "image/tiff")
    return "image/jpeg";
  return mediaType as Exclude<OutputFormatName, "keep">;
}

const resizableImageTypes = ["image/jpeg", "image/png", "image/x-bmp", "image/gif", "image/tiff", "image/webp", "image/avif"];

/** Check whether toResized can process this resource (a bitmap image type we support, with known dimensions) */
export function isResizableImage(resource: Pick<ResourceMetadata, "width" | "height" | "mediaType">): boolean {
  return resizableImageTypes.includes(resource.mediaType) && Boolean(resource.width && resource.height);
}

export function explainImageProcessing(resource: Pick<ResourceMetadata, "width" | "height" | "refPoint" | "mediaType">, method: PackableResizeMethod): ResizeSpecs {
  if (!resizableImageTypes.includes(resource.mediaType))
    throw new Error(`Image type '${resource.mediaType}' is not supported for resizing`);
  if (!resource.width || !resource.height)
    throw new Error("Width and height are required for bitmap images");

  method = validateResizeMethod(method);

  const outtype: ResizeSpecs["outType"] = method.format && method.format !== "keep" ? method.format : suggestImageFormat(resource.mediaType);
  const defaultQualities = {
    "image/jpeg": 85,
    "image/png": 100,
    "image/gif": 100,
    "image/webp": 80,
    "image/avif": 50
  };
  const quality = method?.quality || defaultQualities[outtype];

  const instr: ResizeSpecs = {
    outWidth: resource.width,
    outHeight: resource.height,
    outType: outtype,
    renderX: 0,
    renderY: 0,
    renderWidth: resource.width,
    renderHeight: resource.height,
    bgColor: method.bgColor ?? 0xffffff,
    noForce: method.noForce ?? true,
    quality,
    grayscale: method.grayscale ?? false,
    rotate: 0,
    mirror: false,
    blur: method?.blur ?? 0,
    refPoint: structuredClone(resource.refPoint) //make sure we don't update the resource's original refpoint
  };

  return getResizeInstruction(instr, method);
}

function getResizeInstruction(instr: ResizeSpecs, method: ResizeMethod): ResizeSpecs {
  const width = instr.outWidth;
  const height = instr.outHeight;

  if (method.method === "none")
    return instr;

  const setwidth = method.width ?? 0;
  const setheight = method.height ?? 0;

  /* dx = input image width / method setwidth    (dx < 1: input image is smaller than requested by method)
     dy = input image height / method setheight

     scale: make the image fit, scale up or down to cover at least one of the full width/height if needed
            renderwidth /= max(dx,dy)  renderheight /= min(dx,dy)

     fit: like scale, but do not grow the image
          if(dx>1 || dy>1): scale
          else: noop

     fill: resize the image to its smallest size still covering the entire canvas
            renderwidth /= min(dx,dy)   renderheight /= min(dx,dy)

     stretch: resize exactly to the specified dimensions
     stretch-x: resize x-axis, constrain y to setwidth
     stretch-y: resize y-axis, constrain x to setwidth
     */

  const infx = setwidth === 0;
  const infy = setheight === 0;
  const dx = infx ? 0 : width / setwidth;
  const dy = infy ? 0 : height / setheight;

  let scale = 1;

  if ((method.method === "fit" || method.method === "fitcanvas") && dx <= 1 && dy <= 1) { //no-op, it already fits
    instr.renderWidth = width;
    instr.renderHeight = height;
  } else {
    if (setwidth === 0)
      scale = dy;
    else if (setheight === 0)
      scale = dx;
    else if (method.method === "fill")
      scale = Math.min(dx, dy);
    else
      scale = Math.max(dx, dy);

    instr.renderWidth = Math.ceil(width / scale);
    instr.renderHeight = Math.ceil(height / scale);

    if (method.method !== "fill") {
      //Clamp to setwidth/height if set, to prevent us from generating a 754x501 image when resizing to height: 500
      if (setwidth)
        instr.renderWidth = Math.min(instr.renderWidth, setwidth);
      if (setheight)
        instr.renderHeight = Math.min(instr.renderHeight, setheight);
    }
  }

  if (method.method === "fitcanvas" || method.method === "scalecanvas" || method.method === "fill") { //output must be setwith/setheight
    instr.outWidth = setwidth === 0 ? instr.renderWidth : setwidth;
    instr.outHeight = setheight === 0 ? instr.renderHeight : setheight;
    instr.renderX = setwidth === 0 ? 0 : Math.floor((setwidth - instr.renderWidth) / 2);
    instr.renderY = setheight === 0 ? 0 : Math.floor((setheight - instr.renderHeight) / 2);
  } else {
    instr.outWidth = instr.renderWidth;
    instr.outHeight = instr.renderHeight;
  }

  if (instr.refPoint) {
    instr.refPoint.x = Math.ceil(instr.refPoint.x / scale);
    if (instr.outWidth > instr.renderWidth)
      instr.refPoint.x += (instr.outWidth - instr.renderWidth) / 2;
    instr.refPoint.y = Math.ceil(instr.refPoint.y / scale);
    if (instr.outHeight > instr.renderHeight)
      instr.refPoint.y += (instr.outHeight - instr.renderHeight) / 2;
  }

  if (method.method === "fill" && instr.refPoint) {
    instr.renderX = Math.floor(((instr.refPoint.x * instr.outWidth) / instr.renderWidth) - instr.refPoint.x);
    instr.renderY = Math.floor(((instr.refPoint.y * instr.outHeight) / instr.renderHeight) - instr.refPoint.y);

    // move the refpoint to within the cropped area
    instr.refPoint.x += instr.renderX;
    instr.refPoint.y += instr.renderY;
  }
  return instr;
}

export function packImageResizeMethod(resizemethod: PackableResizeMethod): ArrayBuffer {
  const validatedMethod = validateResizeMethod(resizemethod);
  let method = validatedMethod.methodIdx;
  let format = validatedMethod.formatIdx;

  if (validatedMethod.grayscale)
    method += 0x10;

  //fixOrientation: enforced in TS. this bit goes into format, the rest of the bigflags go into method
  format += 0x80;

  const havequality = validatedMethod.quality !== 0;
  if (havequality)
    method += 0x20; //Set quality flag

  const dropbgcolor = validatedMethod.bgColor === 0x00FFFFFF || validatedMethod.bgColor === "transparent";
  if (dropbgcolor)
    method += 0x80; //Set 'no bgcolor flag'

  if (validatedMethod.noForce !== false)
    method += 0x40;

  const buffer = new ArrayBuffer(32);
  const view = new DataView(buffer);
  let ptr = 0;
  const blur = ((validatedMethod.blur & 0x7fff) << 15) | (validatedMethod.blur & 0x7fff);
  if (blur) {
    view.setUint8(ptr, 2); //the 'blur' header byte
    view.setInt32(ptr + 1, blur, true);
    ptr += 5;
  }

  //Build the image data packet. <01> <method> <setwidth:u16> <setheight:u16> <format:s8>
  view.setUint8(ptr, 1);
  view.setUint8(ptr + 1, method);
  ptr += 2;
  if (validatedMethod.method !== 'none') { //only write setWidth/height for methods other than none
    view.setInt16(ptr, validatedMethod.width, true);
    view.setInt16(ptr + 2, validatedMethod.height, true);
    ptr += 4;
  }

  view.setUint8(ptr, format);
  ptr += 1;

  if (havequality) { //adds quality:8
    view.setUint8(ptr, validatedMethod.quality);
    ptr += 1;
  }

  if (!dropbgcolor) { //adds bgcolor:L
    view.setInt32(ptr, validatedMethod.bgColor === "transparent" ? 0 : validatedMethod.bgColor, true);
    ptr += 4;
  }

  return buffer.slice(0, ptr);
}

const packmethods = [
  /*0*/"none",
  /*1*/"fit",
  /*2*/"scale",
  /*3*/"fill",
  /*4*/"", // scrapped
  /*5*/"fitcanvas",
  /*6*/"scalecanvas",
] as const;

export function unpackImageResizeMethod(packedMethod: Uint8Array): Required<ResizeMethod> | null {
  let dataView = new DataView(packedMethod.buffer, packedMethod.byteOffset, packedMethod.byteLength);
  let version = packedMethod[0];

  let blur = 0;
  if (version === 2) {
    blur = dataView.getUint32(1, true);
    packedMethod = packedMethod.subarray(5);
    dataView = new DataView(packedMethod.buffer, packedMethod.byteOffset, packedMethod.byteLength);
    version = packedMethod[0];
  }

  let method = packedMethod[1];

  const dropbgcolor = Boolean(method & 0x80);
  const noforce = Boolean(method & 0x40);
  const havequality = Boolean(method & 0x20);
  const grayscale = Boolean(method & 0x10);

  method &= 0x0F;

  if (version !== 1 || method < 0 || method >= packmethods.length)
    return null;

  // test for scrapped methods
  const methodStr = packmethods[method];
  if (!methodStr)
    return null;

  let idx = 2;
  let setwidth = 0, setheight = 0, quality = 0, bgColor: number | "transparent" = "transparent";
  if (method !== 0) {
    setwidth = dataView.getUint16(idx, true);
    setheight = dataView.getUint16(idx + 2, true);
    idx += 4;
  }
  const format = packedMethod[idx++];
  if (havequality)
    quality = packedMethod[idx++];
  if (!dropbgcolor) {
    bgColor = dataView.getUint32(idx, true);
    idx += 4;
  }

  if (dataView.byteLength < idx)
    return null;

  const packFormat = format & 0x7F;
  if (packFormat < 0 || packFormat >= outputFormats.length)
    return null;

  return {
    method: methodStr,
    width: setwidth,
    height: setheight,
    format: outputFormats[packFormat],
    bgColor,
    noForce: noforce,
    quality,
    grayscale,
    blur: Math.max((blur >> 15) & 0x7FFF, blur & 0x7FFF) // blur is stored as hblur and vblur, take the max
  };
}

export function getUnifiedCC(date: ValidDateTimeSources) {
  const parts = dateToParts(date);
  return parts.days ^ parts.msecs;
}

/** Calculate the hash that signs a unified cache URL
    @param packet - Packet to sign
    @param useExtension - Extension of the URL
    @param secret - Cache secret to use. Defaults to the current one (only pass a retired one when verifying URLs)
*/
export function getUCPacketHash(packet: Uint8Array, useExtension: string, secret?: string): string {
  const key = secret ?? getFullConfigFile().secrets.cache;
  if (!key)
    throw new Error("No cache secret configured");

  const hash2 = crypto.createHash('md5');
  hash2.update(packet);
  hash2.update(useExtension, "utf8");
  hash2.update(key, "utf8");

  return hash2.digest("hex").substring(0, 8);
}

export function getUCSubUrl(scaleMethod: PackableResizeMethod | null, fileData: Pick<ResourceMetadata, "dbLoc" | "hash" | "refPoint">, dataType: number, useExtension: string): string {
  if (!fileData.dbLoc)
    throw new Error("Cannot use toResize on a resource not backed by a supported database location");

  /* Format of added imginfo fields
   _t type (U8)
   _i id (U32)
   _c c^c (U32)
   _md = (U32)
   _ms = (U32) */

  let imgdata: ArrayBuffer | null = null;
  if (scaleMethod) {
    imgdata = packImageResizeMethod(scaleMethod);
    if (imgdata.byteLength > 255)
      throw new Error("imgdata unexpectedly too long");
    if (imgdata.byteLength === 0)
      throw new Error("imgdata could not be generated");
  }

  if (!fileData.hash)
    throw new Error("fileData.hash is required");

  let contenthash;
  if (dataType === 1 && scaleMethod?.method === 'fill' && fileData.refPoint) {
    const contenthasher = crypto.createHash('md5');
    contenthasher.update(fileData.hash);
    contenthasher.update(encodeHSON(fileData.refPoint));
    contenthash = contenthasher.digest();
  } else {
    contenthash = Buffer.from(fileData.hash, "base64url");
  }

  const hashdata = contenthash.toString("hex");
  const md = parseInt(hashdata.substring(0, 8), 16);
  const ms = parseInt(hashdata.substring(8, 16), 16);

  // u1packet := <version = 1:8><type:8><id:32><cc:32><md:32><ms:32><imgdatalen:8>  1+1+4+4+4+4+1 = 19
  const packet = new Uint8Array(19 + (imgdata?.byteLength ?? 0));
  const view = new DataView(packet.buffer);
  view.setUint8(0, 1);
  view.setUint8(1, fileData.dbLoc.source);
  view.setUint32(2, fileData.dbLoc.id, true); //FIXME fssetting/wrdsetting ids are 53bit - this is not future proof!
  view.setInt32(6, fileData.dbLoc.cc, true);
  view.setInt32(10, md, true);
  view.setInt32(14, ms, true);
  view.setUint8(18, imgdata?.byteLength ?? 0);
  if (imgdata)
    packet.set(new Uint8Array(imgdata), 19);

  return getUCPacketHash(packet, useExtension) + Buffer.from(packet).toString("hex");
}

function getUnifiedCacheURL(dataType: number, metadata: Pick<ResourceMetadata, "refPoint" | "width" | "height" | "dominantColor" | "mediaType" | "fileName" | "hash" | "dbLoc">, options?: ResourceResizeOptions): string {
  if (dataType === 1 && !options?.method)
    throw new Error("A scalemethod is required for images");
  if (dataType === 2 && options?.method)
    throw new Error("A cached file cannot have a scale method. Did you mean to use one of the image APIs ?");

  //If options.format is explicitly set, use that or the original mimetype is format is explicitly 'keep'.
  const embed = dataType === 1 || options?.embed === true;
  const allowanyextension = options?.allowAnyExtension === true;
  const validextensions = [];
  if (dataType === 1) {
    const setFormat = options?.format || process.env.WEBHARE_DEFAULT_IMAGE_FORMAT || getFullConfigFile().defaultImageFormat;

    const mimetype = setFormat === 'keep' ? metadata.mediaType : setFormat;
    if (mimetype === "image/jpeg")
      validextensions.push("jpg");
    else if (mimetype === "image/png" || mimetype === "image/x-bmp" || mimetype === "image/tiff")
      validextensions.push("png");
    else if (mimetype === "image/gif")
      validextensions.push("gif");
    else if (mimetype === "image/webp")
      validextensions.push("webp");
    else if (mimetype === "image/avif")
      validextensions.push("avif");
    else
      throw new Error(`Unsupported mimetype for image: ${mimetype}`);
    //HS did: return ""; //if someone got an incorrect filetype into something that should have been an image, don't crash on render - should have been prevented earlier. or we should be able to do file hosting with preset mimetypes (not extension based)
  } else {
    //TOOD HS allowed the extendable mimetype table to be used but that's getting too complex for here I think. should probably reconsider unifiedcache-file usage once we run into this
    const ext = getExtensionForMediaType(metadata.mediaType);
    validextensions.push(ext ? ext.substring(1) : "bin");  //'bin' was the fallback application/octet-stream extension in WebHare. as long as we do extension-base mimetypeing on imgcache downloads, we *must* attach an extension for safety
  }

  let filename: string = options?.fileName ?? metadata?.fileName ?? "";
  let useextension = "";
  if (filename.includes(".")) {
    const fileext = extname(filename).substring(1).toLowerCase();
    if (validextensions.length && !allowanyextension && !validextensions.includes(fileext))
      useextension = validextensions[0];
    else {
      useextension = slugify(fileext) ?? "bin"; //still 'some' sanity applied to extensions, TODO but reconsider to drop allowAnyExtension
      filename = filename.substring(0, filename.length - fileext.length - 1);
    }
  } else if (validextensions.length && !allowanyextension) {
    useextension = validextensions[0];
  }

  if (!options?.fileName) { //filename was derived from metadata, not explicitly set
    //drop any image extensions, we don't want goldfish-png.webp
    if (useextension && ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.tif', '.tiff', '.webp', '.avif'].includes(extname(filename).toLowerCase()))
      filename = basename(filename, extname(filename));

    filename = slugify(filename) ?? (options?.method ? 'image' : 'file'); //then sanitize it
  }

  const packet = getUCSubUrl(options?.method ? options as PackableResizeMethod : null, metadata, dataType, useextension ? '.' + useextension : '');
  let suffix = dataType === 1 ? "i" : embed ? "e" : "f";
  suffix += packet;
  suffix += '/' + encodeURIComponent((filename?.substring(0, 80) ?? "data") + (useextension ? '.' + useextension : ''));

  const useBaseURL = (options?.baseURL === undefined ? getAssetBase() : options?.baseURL) || "/";
  return `${useBaseURL}.wh/ea/uc/${suffix}`;
}

export function fromMetaDatatoResized(dataType: number, metadata: Pick<ResourceMetadata, "refPoint" | "width" | "height" | "dominantColor" | "mediaType" | "hash" | "fileName" | "dbLoc">, method: ResizeMethod): ResizedImage {
  const setFormat = method.format || process.env.WEBHARE_DEFAULT_IMAGE_FORMAT as OutputFormatName || getFullConfigFile().defaultImageFormat; //TODO dupe with getUnifiedCacheURL ?
  const processing = explainImageProcessing(metadata, { ...method, format: setFormat });

  const objectPosition = metadata.refPoint && metadata.width && metadata.height ?
    (metadata.refPoint.x * 100 / metadata.width).toFixed(4) + "% " + (metadata.refPoint.y * 100 / metadata.height).toFixed(4) + "%"
    : null;

  return {
    link: getUnifiedCacheURL(dataType, metadata, method),
    width: processing.outWidth,
    height: processing.outHeight,
    dominantColor: metadata.dominantColor,
    objectPosition: objectPosition
  };
}


/* A baseclass to hold the actual properties. This approach is based on an unverified assumption that it will be more efficient to load
  a metadata object into an existing class have getters ready in the class prototype rather than destructuring the scandata record */
export class ResourceDescriptor implements ResourceMetadata {
  private readonly metadata: ResourceMetadataInit; // The metadata of the blob
  private readonly _resource: WebHareBlob; // The resource itself
  private readonly _dbLoc?: WebHareDBLocation;

  [Marshaller] = {
    type: HareScriptType.Record,
    setValue: function (this: ResourceDescriptor, value: HSVMVar) {
      value.setJSValue(getHareScriptResourceDescriptor(this));
    }
  };

  private static "__ $whTypeSymbol" = "ResourceDescriptor"; //Used to identify this as a ResourceDescriptor in the WebHare API

  constructor(resource: WebHareBlob | null, metadata: ResourceMetadataInit) {
    this._resource = resource || WebHareBlob.from("");
    this.metadata = pick(metadata, metadataFields); //ensure no 'data' fields leak through
    this._dbLoc = metadata.dbLoc;
  }

  private async applyScanOptions(options: ResourceScanOptions) {
    if ("sourceFile" in options)
      this.metadata.sourceFile = options.sourceFile;

    if (options.fileName !== undefined)
      this.metadata.fileName = options.fileName;

    if (options.mediaType !== undefined)
      this.metadata.mediaType = options.mediaType;

    if ((options?.getImageMetadata || options?.getDominantColor)) { //FIXME don't rerun if we already have this data (how to verify?)
      if (options.mediaType !== undefined)
        throw new Error("Cannot update the mediaType of an image when getting the image metadata or dominant color");

      Object.assign(this.metadata, await scanImageMetadata(this._resource, this.metadata.mediaType, options?.getDominantColor || false));
    }

    if (options?.getHash && !this.metadata.hash)
      this.metadata.hash = await hashStream(await this._resource.getStream());
  }

  async clone(options?: ResourceScanOptions): Promise<ResourceDescriptor> {
    const newdescr = new ResourceDescriptor(this._resource, this.getMetadata());
    if (options)
      await newdescr.applyScanOptions(options);
    return newdescr;
  }

  static async from(str: string | Buffer<ArrayBuffer> | WebHareBlob, options?: ResourceScanOptions): Promise<ResourceDescriptor> {
    const blob = WebHareBlob.isWebHareBlob(str) ? str : WebHareBlob.from(str);
    const res = buildDescriptorFromResource(blob, options);
    if (options)
      await res.applyScanOptions(options);
    return res;
  }

  /** Copies the blob to a new WebHareBlob */
  static async fromBlob(str: Blob | File, options?: ResourceScanOptions): Promise<ResourceDescriptor> {
    // Extract name from File, use as (backup) filename if set
    if ("name" in str && str.name)
      options = { fileName: str.name || undefined, ...options };
    // Convert data to real WebHareBlob by copying it into memory
    const blob = await WebHareBlob.fromBlob(str);
    const res = buildDescriptorFromResource(blob, options);
    if (options)
      await res.applyScanOptions(options);
    return res;
  }

  static async fromDisk(path: string, options?: ResourceScanOptions): Promise<ResourceDescriptor> {
    const blob = await WebHareBlob.fromDisk(path);
    const res = buildDescriptorFromResource(blob, { fileName: basename(path), ...options });
    if (options)
      await res.applyScanOptions(options);
    return res;
  }

  static async fromResource(resource: string, options?: ResourceScanOptions): Promise<ResourceDescriptor> {
    if (!isAbsoluteResource(resource))
      throw new Error(`Opening a resource requires an absolute path, got: '${resource}'`);

    if (!resource.startsWith("mod::"))
      throw new Error(`Cannot yet open resources other than mod:: `);

    return ResourceDescriptor.fromDisk(toFSPath(resource), options);
  }

  private static async importBlob(file: SourceBlobReference, options?: ImportOptions): Promise<WebHareBlob> {
    if (WebHareBlob.isWebHareBlob(file))
      return file;

    if (options?.importFile) {
      const blob = await options.importFile(file);
      if (blob)
        return blob;
    }

    if ("base64" in file && file.base64 !== undefined)
      return WebHareBlob.from(Buffer.from(file.base64, 'base64'));

    if ("resource" in file && file.resource) {
      if (!options?.allowResourceImports)
        throw new SetDataError(`Cannot import resource '${file.resource}' without allowResourceImports enabled`, { path: ["file", "resource"] });

      return await WebHareBlob.fromDisk(toFSPath(file.resource));
    }

    if ("fetch" in file && file.fetch !== undefined) {
      if (file.fetch.startsWith(backendConfig.backendURL + ".wh/common/download/blob.shtml?ref=")) {
        const url = new URL(file.fetch);
        const ref = url.searchParams.get("ref");
        const decoded = decryptForThisServer("platform:blob", ref || "", { nullIfInvalid: true }) ??
          throwError(new SetDataError(`Invalid blob link '${file.fetch}'`, { path: ["file", "fetch"] }));
        return createPGBlobByBlobRec(decoded.db, null);
      }

      throw new SetDataError("External fetching of resources is not enabled", { path: ["file", "fetch"] });
      /* TODO once we allow external fetching through an importOption:
      const response = await fetch(file.fetch);
      if (!response.ok)
        throw new Error(`Failed to fetch resource from '${file.fetch}', status ${ response.status } `);
      blob = WebHareBlob.fromBlob(await response.blob());
      */
    }

    if ("asset" in file)
      throw new SetDataError(`Importing from asset reference '${file.asset}' requires an importFile option to handle it`);

    throw new SetDataError(`Not sure how to import file from ExportedBlobReference, got keys: ${Object.keys(file).slice(0, 5).join(", ")} `, { path: ["file"] });
  }

  static async import(resource: ResourceSource, options?: ImportOptions): Promise<ResourceDescriptor> {
    if (isResourceDescriptor(resource))
      return resource;

    const file = resource.file ??
      (options?.sourceIsHareScript && (resource as unknown as { data: ResourceSource["file"] }).data) ??
      throwError(new SetDataError("Resource must have a 'file' property containing a file reference"));

    const dominantColor = normalizeDominantColor(resource.dominantColor, message => new SetDataError(message, { path: ["dominantColor"] }));
    const blob = await ResourceDescriptor.importBlob(file, options);
    const importData: ResourceMetadataInit = {
      ...resource,
      sourceFile: typeof resource.sourceFile === "string" ? await unmapExternalWHFSRef(resource.sourceFile, options) : resource.sourceFile,
      dominantColor,
      mediaType: resource.mediaType || "application/octet-stream"
    };
    return new ResourceDescriptor(blob, importData);
  }

  /** @deprecated Use .file instead */
  get resource() {
    return this._resource;
  }
  get file() {
    return this._resource;
  }
  get extension() {
    return this.metadata.extension ?? null;
  }
  get mediaType() {
    return this.metadata.mediaType;
  }
  get width() {
    return this.metadata.width ?? null;
  }
  get height() {
    return this.metadata.height ?? null;
  }
  get refPoint() {
    return this.metadata.refPoint ?? null;
  }
  set refPoint(refPoint: { x: number; y: number } | null) {
    //set a copy
    this.metadata.refPoint = refPoint ? { x: refPoint.x, y: refPoint.y } : null;
  }
  get dominantColor() {
    return this.metadata.dominantColor ?? null;
  }
  set dominantColor(color: string | null) {
    this.metadata.dominantColor = normalizeDominantColor(color, message => new Error(message));
  }
  get hash() {
    return this.metadata.hash ?? null;
  }
  /** Get the hash of the file, calculating it (by reading the file) if it's missing. A calculated hash is kept in this
   * descriptor, so the file is read at most once.
   * @returns The UFS encoded SHA-256 hash of the file
   */
  async ensureHash(): Promise<string> {
    return this.metadata.hash ??= await hashStream(await this._resource.getStream());
  }
  get fileName() {
    return this.metadata.fileName ?? null;
  }
  get sourceFile() {
    return this.metadata.sourceFile || null;
  }
  get dbLoc() {
    return this._dbLoc;
  }

  //Gets a simple object containing *only* the metadata
  getMetadata(): ResourceMetadata {
    return pick(this, metadataFields); //TODO fix fallback value during construction, not during getters, and we can just return this.metadta
  }

  toLink(method?: LinkMethod): string {
    return getUnifiedCacheURL(2, this, method);
  }

  toResized(method: ResizeMethod): ResizedImage {
    return fromMetaDatatoResized(1, this, method);
  }

  async export(options?: ExportOptions): Promise<ExportedResource> {
    let file: ExportedBlobReference | undefined;
    if (this.file.size > 0) {
      if (options?.exportFile)
        file = await options.exportFile(this.file, this.getMetadata());
    }

    if (file === undefined) //no out-of-line storage? base64 it...
      file = { base64: Buffer.from(await this.file.arrayBuffer()).toString("base64") };

    return {
      file,
      ...(this.sourceFile ? { sourceFile: await mapExternalWHFSRef(this.sourceFile, options) } : {}),
      ...typedFromEntries(typedEntries(this.getMetadata()).filter(entry => entry[0] !== "dbLoc" && entry[0] !== "sourceFile").filter(([key, val]) => val))
    };
  }
}

function buildDescriptorFromResource(blob: WebHareBlob, options?: ResourceScanOptions) {
  const mediaType = options?.mediaType ?? (blob.type || "application/octet-stream");
  const metadata = {
    mediaType,
    fileName: options?.fileName || null,
    extension: getExtensionForMediaType(mediaType),
    hash: null
  };

  return new ResourceDescriptor(blob, metadata);
}
