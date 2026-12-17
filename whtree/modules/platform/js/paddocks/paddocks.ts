/* Paddocks: applications built by users, stored as versions of static files in a WRD schema per paddock.
   This library is shared by the paddock page, the paddock MCP server and the backend app. */

import { createSchema, deleteSchema, getSchemaSettings, listSchemas, updateSchemaSettings, wrd, type WRDSchemaLike } from "@webhare/wrd";
import { runInWork, db, isWorkOpen } from "@webhare/whdb";
import { openFolder, openFileOrFolder, type WHFSFolder, type WHFSFile } from "@webhare/whfs";
import { ResourceDescriptor } from "@webhare/services";
import { getAuthorizationInterface } from "@webhare/auth";
import { generateRandomId, omit } from "@webhare/std";
import { unpackArchive } from "@webhare/zip";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import {
  paddockSchemaPrefix, defaultMaxFiles, defaultMaxSize, includesRight, isValidPaddockName, normalizeFilePath, checkAllowedFile,
  type PaddockRight, type PaddockVersionState
} from "./support";

export type PaddockSchemaType = WRDSchemaLike["platform:paddock.*"];

/** The user on whose behalf a paddock is accessed */
export interface PaddockActor {
  /** WRD entity id of the user, used to check rights */
  userId: number;
  /** wrdGuid of the user, recorded as author/publisher */
  userGuid: string;
}

export interface PaddockInfo {
  /** Name of the paddock (the part after platform:paddock.) */
  name: string;
  /** Id of the paddock's WRD schema, the object rights are granted on */
  id: number;
  title: string;
}

export interface PaddockVersion {
  /** Version number, counting from 1 */
  number: number;
  state: PaddockVersionState;
  /** The version this version was created from */
  basedOn: number | null;
  /** wrdGuid of the user who created the version */
  author: string;
  /** wrdGuid of the user who published the version */
  publishedBy: string;
  created: Temporal.Instant;
  liveFrom: Temporal.Instant | null;
  liveUntil: Temporal.Instant | null;
  note: string;
}

export interface PaddockFile {
  /** Path relative to the version's root, eg. "assets/app.js" */
  path: string;
  size: number;
  modified: Temporal.Instant;
  /** UFS encoded SHA-256 hash of the file */
  hash: string;
}

export interface PaddockLimits {
  /** Maximum total size of a version's files, in bytes */
  maxSize: number;
  /** Maximum number of files in a version */
  maxFiles: number;
}

/** Selects a version: its number, or the current draft or published version */
export type VersionSelector = number | "draft" | "published";

const versionFields = {
  wrdId: "wrdId",
  number: "number",
  state: "state",
  basedOnId: "basedOn",
  author: "author",
  publishedBy: "publishedBy",
  created: "wrdCreated",
  liveFrom: "liveFrom",
  liveUntil: "liveUntil",
  note: "note",
  folder: "folder",
  assetSecret: "assetSecret",
} as const;

export type PaddockErrorCode = "not-found" | "access-denied" | "conflict" | "invalid" | "limit-exceeded";

export class PaddockError extends Error {
  readonly code: PaddockErrorCode;

  constructor(code: PaddockErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Get the WRD schema name of a paddock */
export function getPaddockSchemaName(name: string): string {
  if (!isValidPaddockName(name))
    throw new PaddockError("invalid", `Invalid paddock name '${name}'`);
  return paddockSchemaPrefix + name;
}

/** Create a new paddock. Must be called inside work
 * @param name - Name of the paddock (lowercase letters, digits, '-' and '_')
 * @returns The paddock's info
 */
export async function createPaddock(name: string, options?: { title?: string }): Promise<PaddockInfo> {
  if (!isWorkOpen())
    throw new Error(`createPaddock requires open work`);

  const schemaName = getPaddockSchemaName(name);
  const id = await createSchema(schemaName, { title: options?.title || name });
  const platformFolder = await openFolder("/webhare-private/platform");
  const paddocksFolder = await platformFolder.ensureFolder("paddocks");
  await (await paddocksFolder.ensureFolder(String(id))).ensureFolder("assets");
  return { name, id, title: options?.title || name };
}

/** Delete a paddock with all its versions and files. Must be called inside work */
export async function deletePaddock(name: string): Promise<void> {
  if (!isWorkOpen())
    throw new Error(`deletePaddock requires open work`);

  const paddock = await openPaddock(name);
  const folder = await openFolder(`/webhare-private/platform/paddocks/${paddock.id}`, { allowMissing: true });
  await folder?.delete();
  await deleteSchema(paddock.id);
}

/** List all paddocks */
export async function listPaddocks(): Promise<PaddockInfo[]> {
  return (await listSchemas())
    .filter(schema => schema.tag.startsWith(paddockSchemaPrefix))
    .map(schema => ({ name: schema.tag.substring(paddockSchemaPrefix.length), id: schema.id, title: schema.title }))
    .sort((lhs, rhs) => lhs.name.localeCompare(rhs.name));
}

/** Get the right a user has on a paddock (including the rights implied by it)
 * @param userId - WRD entity id of the user
 * @param paddockId - Id of the paddock (its WRD schema)
 * @returns The highest paddock right of the user, or null if the user has no access
 */
export async function getPaddockRight(userId: number, paddockId: number): Promise<PaddockRight | null> {
  const auth = getAuthorizationInterface(userId);
  if (await auth.hasRightOn("platform:paddockpublisher", paddockId))
    return "publisher";
  if (await auth.hasRightOn("platform:paddockdeveloper", paddockId))
    return "developer";
  if (await auth.hasRightOn("platform:paddockuser", paddockId))
    return "user";
  return null;
}

/** Open a paddock
 * @param name - Name of the paddock (the part after platform:paddock.)
 * @param options - actor: check all operations against the rights of this user, and record them as author/publisher
 * @throws PaddockError "not-found" if the paddock doesn't exist, "access-denied" if the actor has no right on it
 */
export async function openPaddock(name: string, options?: { actor?: PaddockActor }): Promise<Paddock> {
  const schemaName = getPaddockSchemaName(name);
  const dbschema = await db<PlatformDB>().selectFrom("wrd.schemas").select(["id", "title"]).where("name", "=", schemaName).executeTakeFirst();
  if (!dbschema)
    throw new PaddockError("not-found", `No such paddock '${name}'`);

  const right = options?.actor ? await getPaddockRight(options.actor.userId, dbschema.id) : "publisher";
  if (!right)
    throw new PaddockError("not-found", `No such paddock '${name}'`); //don't reveal the paddock exists
  return new Paddock(name, dbschema.id, dbschema.title, options?.actor ?? null, right);
}

/** Open a paddock by the id of its WRD schema. See openPaddock */
export async function openPaddockById(id: number, options?: { actor?: PaddockActor }): Promise<Paddock> {
  const dbschema = await db<PlatformDB>().selectFrom("wrd.schemas").select(["name"]).where("id", "=", id).executeTakeFirst();
  if (!dbschema?.name.startsWith(paddockSchemaPrefix))
    throw new PaddockError("not-found", `No such paddock #${id}`);
  return openPaddock(dbschema.name.substring(paddockSchemaPrefix.length), options);
}

export class Paddock {
  /** Name of the paddock (the part after platform:paddock.) */
  readonly name: string;
  /** Id of the paddock's WRD schema */
  readonly id: number;
  readonly title: string;
  /** The user on whose behalf we access the paddock, or null for full access */
  readonly actor: PaddockActor | null;
  /** The right of the actor on this paddock */
  readonly right: PaddockRight;
  readonly schema;

  constructor(name: string, id: number, title: string, actor: PaddockActor | null, right: PaddockRight) {
    this.name = name;
    this.id = id;
    this.title = title;
    this.actor = actor;
    this.right = right;
    this.schema = wrd<PaddockSchemaType>(paddockSchemaPrefix + name);
  }

  /** Throw unless the actor has the specified right */
  requireRight(right: PaddockRight) {
    if (!includesRight(this.right, right))
      throw new PaddockError("access-denied", `This requires the paddock ${right} right on paddock '${this.name}'`);
  }

  private inWork<T>(func: () => Promise<T>): Promise<T> {
    return runInWork(func, { mutex: `platform:paddock.${this.id}` });
  }

  async getLimits(): Promise<PaddockLimits> {
    const settings = await getSchemaSettings(this.schema, ["paddockMaxSize", "paddockMaxFiles"]);
    return {
      maxSize: Number(settings.paddockMaxSize) || defaultMaxSize,
      maxFiles: settings.paddockMaxFiles || defaultMaxFiles
    };
  }

  /** Set the limits. 0 restores the default. Sysops only (not checked here) */
  async setLimits(limits: Partial<PaddockLimits>): Promise<void> {
    await runInWork(() => updateSchemaSettings(this.schema, {
      ...limits.maxSize !== undefined ? { paddockMaxSize: BigInt(limits.maxSize) } : {},
      ...limits.maxFiles !== undefined ? { paddockMaxFiles: limits.maxFiles } : {}
    }));
  }

  private async queryVersions() {
    const rows = await this.schema.query("paddockVersions").select(versionFields).execute();
    return rows.map(row => ({
      ...row,
      state: row.state!,
      created: row.created!,
      basedOn: row.basedOnId ? rows.find(_ => _.wrdId === row.basedOnId)?.number ?? null : null,
    })).sort((lhs, rhs) => lhs.number - rhs.number);
  }

  private async getVersionRecord(version: VersionSelector) {
    const versions = await this.queryVersions();
    const match = versions.find(_ => typeof version === "number" ? _.number === version : _.state === version);
    if (!match)
      throw new PaddockError("not-found", typeof version === "number" ? `Paddock '${this.name}' has no version ${version}` : `Paddock '${this.name}' has no ${version} version`);
    if (match.state !== "published") //drafts and archived versions are for developers only
      this.requireRight("developer");
    return match;
  }

  /** List all versions, oldest first. Users without the developer right only see the published version */
  async listVersions(): Promise<PaddockVersion[]> {
    const versions = await this.queryVersions();
    return versions
      .filter(_ => includesRight(this.right, "developer") || _.state === "published")
      .map(version => omit(version, ["wrdId", "basedOnId", "folder", "assetSecret"]));
  }

  /** Get a version, including the internal details needed to serve it */
  async getVersion(version: VersionSelector) {
    return omit(await this.getVersionRecord(version), ["basedOnId"]);
  }

  private async openVersionFolder(version: { folder: number | null; number: number }): Promise<WHFSFolder> {
    if (!version.folder)
      throw new Error(`Version ${version.number} of paddock '${this.name}' has no folder`);
    return await openFolder(version.folder);
  }

  /** Create the draft
   * @param options - fromVersion: copy the files of this version (default: the published version, if any)
   * @returns The number of the new draft
   */
  async createDraft(options?: { fromVersion?: number }): Promise<number> {
    this.requireRight("developer");
    return await this.inWork(async () => {
      const versions = await this.queryVersions();
      if (versions.some(_ => _.state === "draft"))
        throw new PaddockError("conflict", `Paddock '${this.name}' already has a draft`);

      const source = options?.fromVersion !== undefined ? versions.find(_ => _.number === options.fromVersion) : versions.find(_ => _.state === "published");
      if (options?.fromVersion !== undefined && !source)
        throw new PaddockError("not-found", `Paddock '${this.name}' has no version ${options.fromVersion}`);

      const number = Math.max(0, ...versions.map(_ => _.number)) + 1;
      const assetsFolder = await openFolder(`/webhare-private/platform/paddocks/${this.id}/assets`);
      const folder = await assetsFolder.createFolder(String(number));
      if (source)
        await copyFolderContents(await this.openVersionFolder(source), folder);

      await this.schema.insert("paddockVersions", {
        number,
        state: "draft",
        basedOn: source?.wrdId ?? null,
        author: this.actor?.userGuid ?? "",
        folder: folder.id,
        assetSecret: generateRandomId(),
      });
      return number;
    });
  }

  /** Discard the draft and its files */
  async discardDraft(): Promise<void> {
    this.requireRight("developer");
    await this.inWork(async () => {
      const draft = await this.getVersionRecord("draft");
      if (draft.folder)
        await (await openFolder(draft.folder, { allowMissing: true }))?.delete();
      await this.schema.delete("paddockVersions", draft.wrdId);
    });
  }

  /** Publish the draft. The published version becomes archived */
  async publishDraft(options?: { note?: string }): Promise<number> {
    this.requireRight("publisher");
    return await this.inWork(async () => {
      const versions = await this.queryVersions();
      const draft = versions.find(_ => _.state === "draft");
      if (!draft)
        throw new PaddockError("not-found", `Paddock '${this.name}' has no draft to publish`);

      const now = Temporal.Now.instant();
      for (const published of versions.filter(_ => _.state === "published"))
        await this.schema.update("paddockVersions", published.wrdId, { state: "archived", liveUntil: now });

      await this.schema.update("paddockVersions", draft.wrdId, {
        state: "published",
        liveFrom: now,
        publishedBy: this.actor?.userGuid ?? "",
        note: options?.note ?? "",
      });
      return draft.number;
    });
  }

  /** List the files of a version
   * @param version - The version (default: the draft)
   */
  async listFiles(version: VersionSelector = "draft"): Promise<PaddockFile[]> {
    const folder = await this.openVersionFolder(await this.getVersionRecord(version));
    const items = await folder.listRecursive(["data", "modified"]);
    const files: PaddockFile[] = [];
    for (const item of items)
      if (!item.isFolder)
        files.push({
          path: item.path,
          size: item.data?.resource.size ?? 0,
          modified: item.modified,
          hash: await item.data?.ensureHash() ?? ""
        });
    return files.sort((lhs, rhs) => lhs.path.localeCompare(rhs.path));
  }

  /** Get a file of a version
   * @returns The file's data, or null if the file doesn't exist
   */
  async getFile(path: string, version: VersionSelector = "draft"): Promise<ResourceDescriptor | null> {
    const folder = await this.openVersionFolder(await this.getVersionRecord(version));
    return getFileFromFolder(folder, path);
  }

  /** Write files to the draft. Checks the file types and the limits
   * @param files - Files to write, with their path and data
   * @param options - replace: delete all other files in the draft first
   */
  async writeFiles(files: Array<{ path: string; data: string | Uint8Array | ResourceDescriptor }>, options?: { replace?: boolean }): Promise<void> {
    this.requireRight("developer");
    const prepared = await Promise.all(files.map(async file => {
      const path = normalizeFilePath(file.path);
      checkAllowedFile(path);
      const data = file.data instanceof ResourceDescriptor ? file.data : await ResourceDescriptor.from(typeof file.data === "string" ? file.data : Buffer.from(file.data), { getHash: true, fileName: path.split("/").at(-1) });
      return { path, data };
    }));

    const seen = new Set<string>();
    for (const file of prepared) {
      if (seen.has(file.path.toLowerCase()))
        throw new PaddockError("invalid", `File '${file.path}' appears more than once`);
      seen.add(file.path.toLowerCase());
    }

    await this.inWork(async () => {
      const draft = await this.getVersionRecord("draft");
      const folder = await this.openVersionFolder(draft);
      if (options?.replace)
        for (const item of await folder.list())
          await (await openFileOrFolder(item.id)).delete();

      for (const file of prepared) {
        const parts = file.path.split("/");
        let target = folder;
        for (const part of parts.slice(0, -1)) {
          const existing = await target.openFileOrFolder(part, { allowMissing: true });
          if (existing && !existing.isFolder)
            throw new PaddockError("conflict", `Cannot create folder '${part}' for '${file.path}': a file with that name exists`);
          target = existing as WHFSFolder | null ?? await target.createFolder(part);
        }

        const existing = await target.openFileOrFolder(parts.at(-1)!, { allowMissing: true });
        if (existing?.isFolder)
          throw new PaddockError("conflict", `Cannot write '${file.path}': a folder with that name exists`);
        if (existing && existing.name !== parts.at(-1)) //only the case differs. WHFS names are case insensitive
          await existing.delete();
        else if (existing) {
          await (existing as WHFSFile).update({ data: file.data });
          continue;
        }
        await target.createFile(parts.at(-1)!, { data: file.data });
      }

      await this.verifyLimits(folder);
    });
  }

  /** Delete files from the draft. Folders that become empty are deleted too
   * @returns The paths that didn't exist
   */
  async deleteFiles(paths: string[]): Promise<string[]> {
    this.requireRight("developer");
    const normalized = paths.map(normalizeFilePath);
    return await this.inWork(async () => {
      const folder = await this.openVersionFolder(await this.getVersionRecord("draft"));
      const missing: string[] = [];
      for (const path of normalized) {
        const file = await folder.openFile(path, { allowMissing: true });
        if (!file) {
          missing.push(path);
          continue;
        }
        let parentId = file.parent;
        await file.delete();
        while (parentId && parentId !== folder.id) { //remove folders that are now empty
          const parent = await openFolder(parentId);
          if ((await parent.list()).length)
            break;
          parentId = parent.parent;
          await parent.delete();
        }
      }
      return missing;
    });
  }

  /** Import a ZIP file into the draft
   * @param zip - The ZIP file
   * @param mode - "replace" replaces the whole draft, "merge" adds and overwrites files
   * @returns The paths of the imported files
   */
  async importZip(zip: Blob | Uint8Array<ArrayBuffer>, mode: "replace" | "merge"): Promise<string[]> {
    this.requireRight("developer");
    const entries = (await unpackArchive(zip)).filter(_ => _.type === "file");
    let paths = entries.map(_ => _.fullPath.replace(/^\/+/, ""));

    //If everything is inside one folder that has the index.html (eg. 'dist/'), strip that folder
    const topFolders = new Set(paths.map(_ => _.includes("/") ? _.split("/")[0] : ""));
    if (topFolders.size === 1 && !topFolders.has("") && paths.some(_ => _.toLowerCase() === [...topFolders][0].toLowerCase() + "/index.html")) {
      const strip = [...topFolders][0].length + 1;
      paths = paths.map(_ => _.substring(strip));
    }

    const files = await Promise.all(entries.map(async (entry, idx) => ({
      path: paths[idx],
      data: await ResourceDescriptor.fromBlob(await entry.blob(), { getHash: true, fileName: paths[idx].split("/").at(-1) })
    })));
    await this.writeFiles(files, { replace: mode === "replace" });
    return files.map(_ => normalizeFilePath(_.path));
  }

  private async verifyLimits(folder: WHFSFolder) {
    const limits = await this.getLimits();
    const files = (await folder.listRecursive(["data"])).filter(_ => !_.isFolder);
    const totalSize = files.reduce((sum, file) => sum + (file.data?.resource.size ?? 0), 0);
    if (files.length > limits.maxFiles)
      throw new PaddockError("limit-exceeded", `The draft would have ${files.length} files, but paddock '${this.name}' allows at most ${limits.maxFiles}`);
    if (totalSize > limits.maxSize)
      throw new PaddockError("limit-exceeded", `The draft would be ${totalSize} bytes, but paddock '${this.name}' allows at most ${limits.maxSize}`);
  }
}

/** Look up a file in a version folder by its path
 * @returns The file's data, or null if the file doesn't exist or the path is invalid
 */
export async function getFileFromFolder(folder: WHFSFolder, path: string): Promise<ResourceDescriptor | null> {
  let normalized;
  try {
    normalized = normalizeFilePath(path);
  } catch {
    return null;
  }
  const file = await folder.openFile(normalized, { allowMissing: true });
  return file?.data ?? null;
}

async function copyFolderContents(source: WHFSFolder, target: WHFSFolder) {
  for (const item of await source.list(["data"])) {
    if (item.isFolder)
      await copyFolderContents(await source.openFolder(item.name), await target.createFolder(item.name));
    else
      await target.createFile(item.name, { data: item.data });
  }
}
