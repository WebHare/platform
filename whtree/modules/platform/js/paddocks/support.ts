/* Shared definitions for paddocks: naming, file rules and limits */

export type PaddockErrorCode = "not-found" | "access-denied" | "conflict" | "invalid" | "limit-exceeded";

/** An error the user (or the AI tool) can act on, eg. no access, no draft or a limit exceeded */
export class PaddockError extends Error {
  readonly code: PaddockErrorCode;

  constructor(code: PaddockErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Prefix of the WRD schema of every paddock */
export const paddockSchemaPrefix = "platform:paddock.";

/** Default maximum total size of a version's files, if the paddock doesn't set paddockMaxSize */
export const defaultMaxSize = 50 * 1024 * 1024;
/** Default maximum number of files in a version, if the paddock doesn't set paddockMaxFiles */
export const defaultMaxFiles = 2000;

/** Files that are stored with a version (for the tools building the app) but never served to its users. Lowercase */
export const unservedFiles = ["readme.md", "agents.md"];

/** The file types a paddock may contain, and the content type they're served with. No server-side code */
export const allowedFileTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

/** Extensions of text files (which read_file returns as text) */
export const textFileTypes = [".html", ".htm", ".js", ".mjs", ".css", ".json", ".map", ".webmanifest", ".txt", ".md", ".csv", ".svg"];

export type PaddockRight = "user" | "developer" | "publisher";
export type PaddockVersionState = "draft" | "published" | "archived";

const rightLevels: PaddockRight[] = ["user", "developer", "publisher"];

/** Whether right 'has' includes right 'needs' */
export function includesRight(has: PaddockRight | null, needs: PaddockRight): boolean {
  return has !== null && rightLevels.indexOf(has) >= rightLevels.indexOf(needs);
}

/** Whether a name is valid for a paddock (the part after platform:paddock.) */
export function isValidPaddockName(name: string): boolean {
  return /^[a-z0-9][-a-z0-9_]*[a-z0-9]$/.test(name);
}

/** Get the extension of a path, lowercase and including the dot. Empty if none */
export function getExtension(path: string): string {
  const name = path.substring(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.substring(dot).toLowerCase() : "";
}

/** Get the content type a file is served with, or null if its type isn't allowed in a paddock */
export function getContentType(path: string): string | null {
  return allowedFileTypes[getExtension(path)] ?? null;
}

/** Whether a file is stored with a version but not served to users */
export function isUnservedFile(path: string): boolean {
  return unservedFiles.includes(path.toLowerCase());
}

/** Normalize and validate a path inside a version. Throws on invalid paths
 * @param path - Path relative to the version's root, eg. "index.html" or "assets/app.js". A leading slash is ignored
 * @returns The normalized path
 */
export function normalizeFilePath(path: string): string {
  const parts = path.replace(/^\/+/, "").split("/");
  for (const part of parts)
    if (!isValidPathPart(part))
      throw new PaddockError("invalid", `Invalid path '${path}'`);
  return parts.join("/");
}

function isValidPathPart(part: string): boolean {
  if (!part || part === "." || part === ".." || part.length > 255)
    return false;
  if (["^", "!", " "].includes(part[0]) || [".", " "].includes(part.at(-1)!))
    return false;
  // eslint-disable-next-line no-control-regex -- we really want to refuse control characters here
  return !/[\x00-\x1f\\:*?"<>|]/.test(part);
}

/** Check that a file may be stored in a paddock. Throws if not */
export function checkAllowedFile(path: string) {
  if (!getContentType(path))
    throw new PaddockError("invalid", `Files of type '${getExtension(path) || "(none)"}' are not allowed in a paddock: '${path}'`);
}

/** Whether a type in a paddock's schema holds the app's own data. The app may never use wrdSettings and the paddock*
    types (the paddock's configuration and versions), nor WRD's other built-in types (wrdPerson, wrdOrganization...) */
export function isPaddockAppType(tag: string): boolean {
  return !/^(wrd|paddock)[A-Z]/.test(tag);
}

/** Fields that WRD maintains itself, which apps may not set (including their legacy names) */
export const paddockReadOnlyFields: readonly string[] = ["wrdId", "wrdType", "wrdCreated", "wrdCreationDate", "wrdModified", "wrdModificationDate"];
