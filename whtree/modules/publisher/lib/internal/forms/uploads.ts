import { createUploadSession, UploadRefusedError } from "@webhare/services";
import { toSnakeCase } from "@webhare/std";
import type { UploadManifest } from "@webhare/upload";
import { runInWork } from "@webhare/whdb";

/** Create an upload session for files a visitor adds to a form field. The field has already checked the manifest
 * @param manifest - The files to upload
 * @returns Upload instructions, in snake case so they survive the trip through HareScript (and are converted back by the client),
 *   or the code of the refusal (in `refused`) if the server is too low on disk space
 */
export async function createFormUploadSession(manifest: UploadManifest) {
  try {
    return toSnakeCase(await runInWork(() => createUploadSession(manifest)));
  } catch (e) {
    if (e instanceof UploadRefusedError)
      return { refused: e.code }; //the browser explains this to the visitor
    throw e;
  }
}
