import type { UploadManifest, UploadInstructions } from "@webhare/upload";
import { createUploadSession, getUploadedFile, type UploadDebugFailure, type UploadSessionOptions } from "@webhare/services";
import { runInWork } from "@webhare/whdb";
import * as crypto from "node:crypto";
import { getSignedWHDebugOptions } from "@webhare/router/src/debug";

function hash(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest('base64url');
}

export const testInvokeApi = {
  /** Get a wh-debug cookie value enabling the specified debug flags (eg. upload-fail) */
  getDebugCookie: async (flags: string[]): Promise<string> => {
    return getSignedWHDebugOptions({ debugFlags: Object.fromEntries(flags.map(flag => [flag, true])) });
  },

  offerFiles: async (manifest: UploadManifest, { chunkSize = 0, debugFailures }: { chunkSize?: number; debugFailures?: UploadDebugFailure[] }): Promise<UploadInstructions> => {
    const opts: UploadSessionOptions = { debugFailures };
    if (chunkSize)
      opts.chunkSize = chunkSize;
    return await runInWork(() => createUploadSession(manifest, opts));
  },

  getFile: async (token: string) => {
    const file = await getUploadedFile(token);
    const data = file.size > 10 * 1024 ? `[${file.size} bytes]` : await file.text();
    return {
      fileName: file.name,
      size: file.size,
      mediaType: file.type,
      data,
      hash: hash(Buffer.from(await file.arrayBuffer()))
    };
  }
};
