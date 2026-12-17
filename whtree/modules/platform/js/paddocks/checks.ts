/* Checks a paddock version against the sandbox rules (check_draft) */

import type { Paddock, VersionSelector } from "./paddocks";
import { getContentType, getExtension, isUnservedFile, textFileTypes } from "./support";

export interface PaddockCheckIssue {
  severity: "error" | "warning";
  /** The file the issue is about, if any */
  path?: string;
  message: string;
}

export interface PaddockCheckResult {
  /** Whether the version can be published: it has no errors */
  ok: boolean;
  issues: PaddockCheckIssue[];
  fileCount: number;
  totalSize: number;
}

/** Maximum size of a text file we scan for issues */
const maxScanSize = 2 * 1024 * 1024;

/** Check a version of a paddock (by default the draft) against the sandbox rules */
export async function checkPaddockVersion(paddock: Paddock, version: VersionSelector = "draft"): Promise<PaddockCheckResult> {
  const files = await paddock.listFiles(version);
  const limits = await paddock.getLimits();
  const issues: PaddockCheckIssue[] = [];

  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  if (!files.some(_ => _.path === "index.html"))
    issues.push({ severity: "error", message: "The version has no 'index.html' in its root. The app boots from that file" });
  if (files.length > limits.maxFiles)
    issues.push({ severity: "error", message: `The version has ${files.length} files, the limit is ${limits.maxFiles}` });
  if (totalSize > limits.maxSize)
    issues.push({ severity: "error", message: `The version has ${totalSize} bytes, the limit is ${limits.maxSize}` });

  for (const file of files) {
    if (!getContentType(file.path)) {
      issues.push({ severity: "error", path: file.path, message: `Files of type '${getExtension(file.path) || "(none)"}' are not allowed in a paddock` });
      continue;
    }
    if (isUnservedFile(file.path) || !textFileTypes.includes(getExtension(file.path)) || file.size > maxScanSize)
      continue;

    const data = await paddock.getFile(file.path, version);
    if (data)
      issues.push(...checkTextFile(file.path, await data.resource.text()));
  }

  return { ok: !issues.some(_ => _.severity === "error"), issues, fileCount: files.length, totalSize };
}

/** Check the contents of a text file for things that don't work in a paddock */
export function checkTextFile(path: string, text: string): PaddockCheckIssue[] {
  const issues: PaddockCheckIssue[] = [];
  const ext = getExtension(path);

  if (ext === ".html" || ext === ".htm") {
    for (const match of text.matchAll(/<(script|link|img|source|iframe)\b[^>]*?\b(src|href)\s*=\s*["']?([^"'\s>]+)/gi)) {
      const [, tag, , url] = match;
      if (/^(https?:)?\/\//i.test(url)) {
        if (tag.toLowerCase() === "script" || (tag.toLowerCase() === "link" && /rel\s*=\s*["']?(stylesheet|modulepreload|preload)/i.test(match[0])))
          issues.push({ severity: "error", path, message: `External resource '${url}'. Paddocks can't load external scripts or stylesheets, bundle them with the app` });
        else
          issues.push({ severity: "warning", path, message: `External resource '${url}'. It may be blocked; bundle it with the app` });
      } else if (url.startsWith("/"))
        issues.push({ severity: "error", path, message: `Absolute URL '${url}'. Use relative URLs (eg. with Vite's base: "./"), the app can be placed anywhere in a site` });
    }
    if (/<base\b/i.test(text))
      issues.push({ severity: "error", path, message: "The <base> element is set by the paddock page itself, remove it" });
  }

  if (ext === ".js" || ext === ".mjs" || ext === ".html" || ext === ".htm") {
    if (/\bnavigator\.serviceWorker\.register\s*\(/.test(text))
      issues.push({ severity: "warning", path, message: "Service workers don't work in a paddock's sandbox" });
    if (/\bdocument\.cookie\b/.test(text))
      issues.push({ severity: "warning", path, message: "Cookies are not available in a paddock's sandbox" });
    if (/\bindexedDB\.open\s*\(/.test(text))
      issues.push({ severity: "warning", path, message: "IndexedDB is not available in a paddock's sandbox" });
  }

  if (ext === ".css") {
    const imports = new Set<string>;
    for (const match of text.matchAll(/@import\s+(?:url\()?\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi)) {
      imports.add(match[1]);
      issues.push({ severity: "error", path, message: `External stylesheet '${match[1]}'. Bundle it with the app` });
    }
    for (const match of text.matchAll(/url\(\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi))
      if (!imports.has(match[1]))
        issues.push({ severity: "warning", path, message: `External resource '${match[1]}' (eg. a font). It may be blocked; bundle it with the app` });
  }

  return issues;
}
