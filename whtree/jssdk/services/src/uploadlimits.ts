/* Limits on uploads that protect the disk holding WebHare's data: anyone who may upload can otherwise fill it up, and a
   full disk takes down the database and everything else with it */

import { statfs } from "node:fs/promises";
import { backendConfig } from "./config.ts";
import { LocalCache } from "./localcache.ts";
import { getRegistryKeyEventMasks, readRegistryNode } from "./registry.ts";
import { toFSPath } from "./resources.ts";

/** Disk space limits for uploads */
export interface UploadLimits {
  /** Warning level: warn if less than this percentage of the disk is free */
  warnFreePercent: number;
  /** Warning level: warn if fewer than this many GBs are free */
  warnFreeGB: number;
  /** Reserve: percentage of the disk that uploads must leave free */
  reservePercent: number;
  /** Reserve: number of GBs that uploads must leave free */
  reserveGB: number;
}

/** The limits that apply when the registry keys in `platform:uploads` are not set (-1) */
export const defaultUploadLimits: Readonly<UploadLimits> = {
  warnFreePercent: 10,
  warnFreeGB: 10,
  reservePercent: 2,
  reserveGB: 2
};

/** The registry keys in `platform:uploads` that hold the limits. -1 selects the default */
const limitKeys: Record<keyof UploadLimits, string> = {
  warnFreePercent: "warnfreepercent",
  warnFreeGB: "warnfreegb",
  reservePercent: "reservepercent",
  reserveGB: "reservegb"
};

/** Get the default limits under the names of their registry keys, for HareScript (which can't read a constant) */
export function getDefaultUploadLimitsByKey(): Record<string, number> {
  return Object.fromEntries(Object.entries(limitKeys).map(([limit, key]) => [key, defaultUploadLimits[limit as keyof UploadLimits]]));
}

const registryNode = "platform:uploads";
const bytesPerMB = 1024 * 1024;
const bytesPerGB = 1024 * bytesPerMB;
/** An upload may be at most the space above the reserve divided by this. An upload can take twice its size: its chunks
    stay on disk until the session expires, and storing the file in the database writes a second copy. So with 4, a single
    upload takes at most half of the space that is left. Several uploads together can still take more: getUploadStoreRefusal
    checks the space again before a file is stored */
const maxUploadDivisor = 4;
/** How long we reuse a measurement of the free disk space. Every uploaded chunk checks it */
const diskSpaceMaxAgeMs = 2000;

const limitsCache = new LocalCache<UploadLimits>();
let lastDiskSpace: { at: number; freeBytes: number; totalBytes: number } | undefined;

/** Get the configured disk space limits for uploads, with the defaults filled in */
export async function getUploadLimits(): Promise<UploadLimits> {
  return await limitsCache.get("limits", async () => {
    const stored = new Map((await readRegistryNode(registryNode)).map(key => [key.subkey, key.data]));
    const limits = { ...defaultUploadLimits };
    for (const [limit, key] of Object.entries(limitKeys) as Array<[keyof UploadLimits, string]>) {
      const value = stored.get(key);
      if (typeof value === "number" && value >= 0)
        limits[limit] = value;
    }
    return {
      value: limits,
      masks: getRegistryKeyEventMasks(Object.values(limitKeys).map(key => `${registryNode}.${key}`))
    };
  });
}

async function getDiskSpace(): Promise<{ freeBytes: number; totalBytes: number }> {
  if (lastDiskSpace && Date.now() - lastDiskSpace.at < diskSpaceMaxAgeMs)
    return lastDiskSpace;

  /* Measure the disk the uploads are written to. Its directory is created after startup, the data root always exists.
     We assume that the database and its blobs (<dataroot>/postgresql), which get the second copy, are on the same disk */
  let stats;
  try {
    stats = await statfs(toFSPath("storage::platform/uploads"));
  } catch {
    stats = await statfs(backendConfig.dataRoot);
  }

  //bavail, not bfree: the space reserved for root isn't available to us
  //Blocks are counted in units of frsize. bsize is the preferred transfer size, which is much larger on eg. FUSE mounts
  const blockSize = stats.frsize || stats.bsize;
  lastDiskSpace = { at: Date.now(), freeBytes: stats.bavail * blockSize, totalBytes: stats.blocks * blockSize };
  return lastDiskSpace;
}

/** State of the disk that receives uploads */
export interface UploadDiskStatus {
  /** `ok`: plenty of space. `warning`: the free space is below the warning level. `blocked`: only the reserve is left, all uploads are refused */
  state: "ok" | "warning" | "blocked";
  freeBytes: number;
  totalBytes: number;
  /** Percentage of the disk that is free, as compared with the limits */
  freePercent: number;
  /** Free space above the reserve. 0 if only the reserve is left */
  availableBytes: number;
  /** Largest upload (all its files together) that is accepted now. 0 if all uploads are refused */
  maxUploadBytes: number;
  limits: UploadLimits;
}

/** Compare free disk space with the limits for uploads
 * @param freeBytes - Free space on the disk
 * @param totalBytes - Size of the disk
 * @param limits - Limits to apply
 */
export function calculateUploadDiskStatus(freeBytes: number, totalBytes: number, limits: UploadLimits): UploadDiskStatus {
  const freePercent = totalBytes > 0 ? freeBytes / totalBytes * 100 : 100;
  const reserveBytes = Math.max(limits.reserveGB * bytesPerGB, limits.reservePercent / 100 * totalBytes);
  const availableBytes = Math.max(0, Math.floor(freeBytes - reserveBytes));
  const maxUploadBytes = Math.floor(availableBytes / maxUploadDivisor);

  let state: UploadDiskStatus["state"] = "ok";
  if (freeBytes <= reserveBytes)
    state = "blocked";
  else if (freePercent < limits.warnFreePercent || freeBytes < limits.warnFreeGB * bytesPerGB)
    state = "warning";

  return { state, freeBytes, totalBytes, freePercent, availableBytes, maxUploadBytes, limits };
}

/** Get the state of the disk that receives uploads */
export async function getUploadDiskStatus(): Promise<UploadDiskStatus> {
  const limits = await getUploadLimits();
  const { freeBytes, totalBytes } = await getDiskSpace();
  return calculateUploadDiskStatus(freeBytes, totalBytes, limits);
}

/** Format a number of bytes, rounded down so a size never seems to reach a limit it is below
 * @param bytes - Number of bytes
 * @returns The size in GB with one decimal, or in whole MBs below 1 GB
 */
export function formatSizeDown(bytes: number): string {
  return bytes >= bytesPerGB ? `${(Math.floor(bytes / bytesPerGB * 10) / 10).toFixed(1)} GB` : `${Math.floor(bytes / bytesPerMB)} MB`;
}

/** Why an upload is refused */
export interface UploadRefusal {
  /** `disk-space`: no uploads are accepted. `upload-too-large`: this upload is too large for the space that is left, smaller ones are accepted */
  code: "disk-space" | "upload-too-large";
  message: string;
}

const diskSpaceRefusal: Readonly<UploadRefusal> = {
  code: "disk-space",
  message: "Uploads are temporarily not accepted because the server is low on disk space"
};

/** Check whether the free disk space allows an upload to start
 * @param uploadBytes - Size of all files in the upload together
 * @returns Why the upload must be refused, or null if it is acceptable
 */
export async function getUploadRefusal(uploadBytes: number): Promise<UploadRefusal | null> {
  const status = await getUploadDiskStatus();
  if (status.state === "blocked")
    return diskSpaceRefusal;
  if (uploadBytes > status.maxUploadBytes)
    return { code: "upload-too-large", message: `Uploads larger than ${formatSizeDown(status.maxUploadBytes)} are currently not accepted because of the disk space left on the server` };
  return null;
}

/** Check whether the free disk space allows receiving a chunk of an upload that was accepted earlier. This only guards the
    reserve: the maximum upload size shrinks while an upload is received, which shouldn't break it off halfway
 * @returns Why the chunk must be refused, or null if it is acceptable
 */
export async function getUploadChunkRefusal(): Promise<UploadRefusal | null> {
  return (await getUploadDiskStatus()).state === "blocked" ? diskSpaceRefusal : null;
}

/** Check whether the free disk space allows storing the files of an upload, which writes a second copy of them: the chunks of
    other uploads may have used up the space since its session was created. Uploads that are stored at the same moment (eg.
    those of several fields in a form) don't see each other, so together they can still use some of the reserve
 * @param uploadBytes - Size of all files in the upload together. Callers often retrieve all files before they store the
 *   first one, so checking the files one by one would compare each of them with the same free space
 * @returns Why the files must be refused, or null if they are acceptable
 */
export async function getUploadStoreRefusal(uploadBytes: number): Promise<UploadRefusal | null> {
  const status = await getUploadDiskStatus();
  return status.state === "blocked" || uploadBytes > status.availableBytes ? diskSpaceRefusal : null;
}

/** Thrown when an upload is refused. `code` tells why */
export class UploadRefusedError extends Error {
  readonly code: UploadRefusal["code"];

  constructor(refusal: UploadRefusal) {
    super(refusal.message);
    this.name = "UploadRefusedError";
    this.code = refusal.code;
  }
}
