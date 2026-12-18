/* Support for the Paddocks backend app (tolliumapps/paddocks/), called from HareScript with CallJS (camelcase). All functions
   take a record with the entity id of the Tollium user, and check its rights through the versions library */

import { getAuthorizationInterface } from "@webhare/auth";
import { defaultDateTime } from "@webhare/hscompat";
import { describeEntity, wrd, type AnySchemaType } from "@webhare/wrd";
import { db, runInWork } from "@webhare/whdb";
import { ResourceDescriptor, type WebHareBlob } from "@webhare/services";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { decodeWRDGuid } from "@webhare/wrd/src/wrdsupport";
import { createPaddock, deletePaddock, getPaddockRight, listPaddocks, openPaddock, PaddockError, type Paddock } from "./paddocks";
import { checkPaddockVersion } from "./checks";
import { getPaddockPageURLs } from "./mcp-tools";
import { getPaddockPreviewURL } from "./page";

async function isSysop(userId: number) {
  return await getAuthorizationInterface(userId).hasRight("system:sysop");
}

async function requireSysop(userId: number) {
  if (!await isSysop(userId))
    throw new PaddockError("access-denied", "Only sysops can manage paddocks");
}

async function openAs(userId: number, name: string): Promise<Paddock> {
  const entity = await describeEntity(userId);
  return openPaddock(name, { actor: { userId, userGuid: entity?.wrdGuid ?? "" } });
}

/** Look up the names of users by their wrdGuid */
async function getUserNames(guids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const guid of new Set(guids.filter(Boolean))) {
    const row = await db<PlatformDB>().selectFrom("wrd.entities").select("id").where("guid", "=", decodeWRDGuid(guid)).executeTakeFirst();
    const entity = row ? await describeEntity(row.id) : null;
    if (entity) {
      const fields = await wrd<AnySchemaType>(entity.schema).getFields(entity.type, row!.id, ["wrdFullName"], { allowMissing: true, historyMode: "all" }) as { wrdFullName?: string } | null;
      names.set(guid, fields?.wrdFullName || guid);
    }
  }
  return names;
}

/** Run an action, returning paddock errors as a message for the user */
async function tryAction<T>(func: () => Promise<T>): Promise<{ error: string; result: T | null }> {
  try {
    return { error: "", result: await func() };
  } catch (e) {
    if (e instanceof PaddockError)
      return { error: e.message, result: null };
    throw e;
  }
}

/** The paddocks the user may develop or publish (all of them for sysops) */
export async function getPaddocksForHS({ userId }: { userId: number }) {
  const sysop = await isSysop(userId);
  const rows = [];
  for (const info of await listPaddocks()) {
    const right = await getPaddockRight(userId, info.id);
    if (!sysop && right !== "developer" && right !== "publisher")
      continue;
    const versions = await (await openAs(userId, info.name)).listVersions();
    rows.push({
      name: info.name,
      title: info.title,
      paddockRight: right ?? "",
      draft: versions.find(_ => _.state === "draft")?.number ?? 0,
      published: versions.find(_ => _.state === "published")?.number ?? 0,
      pageUrl: (await getPaddockPageURLs(info.name))[0] ?? ""
    });
  }
  return { isSysop: sysop, paddocks: rows };
}

export async function getPaddockForHS({ userId, name }: { userId: number; name: string }) {
  const paddock = await openAs(userId, name);
  paddock.requireRight("developer");
  const versions = await paddock.listVersions();
  const names = await getUserNames(versions.flatMap(_ => [_.author, _.publishedBy]));
  return {
    name: paddock.name,
    title: paddock.title,
    paddockRight: paddock.right,
    limits: await paddock.getLimits(),
    pageUrls: await getPaddockPageURLs(paddock.name),
    previewUrl: getPaddockPreviewURL(paddock.name),
    versions: versions.map(version => ({
      number: version.number,
      state: version.state,
      basedOn: version.basedOn ?? 0,
      author: names.get(version.author) ?? "",
      publishedBy: names.get(version.publishedBy) ?? "",
      created: new Date(version.created.epochMilliseconds),
      liveFrom: version.liveFrom ? new Date(version.liveFrom.epochMilliseconds) : defaultDateTime,
      liveUntil: version.liveUntil ? new Date(version.liveUntil.epochMilliseconds) : defaultDateTime,
      note: version.note
    })).reverse()
  };
}

export async function createPaddockForHS({ userId, name, title }: { userId: number; name: string; title: string }) {
  return tryAction(async () => {
    await requireSysop(userId);
    return await runInWork(() => createPaddock(name, { title }));
  });
}

export async function deletePaddockForHS({ userId, name }: { userId: number; name: string }) {
  return tryAction(async () => {
    await requireSysop(userId);
    await runInWork(() => deletePaddock(name));
    return true;
  });
}

export async function setPaddockLimitsForHS({ userId, name, maxSize, maxFiles }: { userId: number; name: string; maxSize: number; maxFiles: number }) {
  return tryAction(async () => {
    await requireSysop(userId);
    await (await openAs(userId, name)).setLimits({ maxSize, maxFiles });
    return true;
  });
}

export async function createDraftForHS({ userId, name, fromVersion }: { userId: number; name: string; fromVersion: number }) {
  return tryAction(async () => (await openAs(userId, name)).createDraft(fromVersion ? { fromVersion } : {}));
}

export async function discardDraftForHS({ userId, name }: { userId: number; name: string }) {
  return tryAction(async () => {
    await (await openAs(userId, name)).discardDraft();
    return true;
  });
}

export async function publishDraftForHS({ userId, name, note }: { userId: number; name: string; note: string }) {
  return tryAction(async () => (await openAs(userId, name)).publishDraft({ note }));
}

export async function getFilesForHS({ userId, name, version }: { userId: number; name: string; version: number }) {
  const paddock = await openAs(userId, name);
  paddock.requireRight("developer");
  const files = await paddock.listFiles(version);
  return files.map(file => ({ path: file.path, size: file.size, modified: new Date(file.modified.epochMilliseconds) }));
}

export async function deleteFilesForHS({ userId, name, paths }: { userId: number; name: string; paths: string[] }) {
  return tryAction(async () => (await openAs(userId, name)).deleteFiles(paths));
}

/** Put uploaded or dropped files in the draft. ZIP files are imported (replacing the draft if 'replace' is set),
    other files are written to the root of the draft */
export async function uploadFilesForHS({ userId, name, files, replace }: { userId: number; name: string; files: Array<{ filename: string; data: WebHareBlob }>; replace: boolean }) {
  return tryAction(async () => {
    const paddock = await openAs(userId, name);
    const zips = files.filter(file => file.filename.toLowerCase().endsWith(".zip"));
    const others = files.filter(file => !zips.includes(file));
    let count = 0;
    for (const [idx, zip] of zips.entries())
      count += (await paddock.importZip(new Blob([await zip.data.arrayBuffer()]), replace && idx === 0 ? "replace" : "merge")).length;
    if (others.length) {
      await paddock.writeFiles(await Promise.all(others.map(async file => ({
        path: file.filename,
        data: await ResourceDescriptor.from(file.data, { getHash: true, fileName: file.filename })
      }))), { replace: replace && !zips.length });
      count += others.length;
    }
    return count;
  });
}

export async function checkDraftForHS({ userId, name }: { userId: number; name: string }) {
  const paddock = await openAs(userId, name);
  paddock.requireRight("developer");
  return await checkPaddockVersion(paddock, "draft");
}
