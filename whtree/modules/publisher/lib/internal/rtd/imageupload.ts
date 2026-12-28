import { createUploadSession } from "@webhare/services";
import { toSnakeCase } from "@webhare/std";
import type { UploadManifest } from "@webhare/upload";
import { runInWork } from "@webhare/whdb";

/** Create an upload session for images added in a rich text editor. imageupload.whlib has already checked the manifest
 * @param manifest - The files to upload
 * @returns Upload instructions, in snake case so they survive the trip through HareScript (and are converted back by the client)
 */
export async function createRTDImageUploadSession(manifest: UploadManifest) {
  return toSnakeCase(await runInWork(() => createUploadSession(manifest)));
}
