import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { backendConfig } from "@mod-system/js/internal/configuration";

let createdTempDir = "";

/** Get the directory for this WebHare's temporary files
 *
 * This is the directory set in the WEBHARE_TEMP environment variable or otherwise the `tmp/` directory in the data root.
 * It's on the same filesystem as the rest of the data, unlike the system's temporary directory, which may be small
 * (eg a tmpfs in a container). The directory is created if it doesn't exist yet.
 *
 * ```typescript
 * await using tempFile = await storeTempFile("download.bin", response.body, { dir: getTempDir() });
 * ```
 *
 * @returns The full path to the directory, ending with a slash
 */
export function getTempDir(): string {
  const tempDir = join(process.env.WEBHARE_TEMP || join(backendConfig.dataRoot, "tmp"), "/");
  if (createdTempDir !== tempDir) {
    mkdirSync(tempDir, { recursive: true });
    createdTempDir = tempDir;
  }
  return tempDir;
}
