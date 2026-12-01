import type { TypedRestRequest } from "@mod-platform/generated/openapi/platform/api";
import type { AuthorizedWRDAPIUser, HTTPErrorCode, HTTPSuccessCode, OpenAPIResponse, OpenAPIResponseType } from "@webhare/openapi-service";
import { getAuthorizationInterface } from "@webhare/auth";
import { listInstances, lookupURL, openFileOrFolder, translationsMutex, updateTranslations, WHFSError, whfsType, type WHFSObject } from "@webhare/whfs";
import { checkTranslationChanges, getTranslationLinkers, leaveTranslationGroup } from "@webhare/whfs/src/translations";
import { getVirtualObjectData } from "@webhare/whfs/src/export";
import { runInWork } from "@webhare/whdb";
import { getType } from "@webhare/whfs/src/describe";
import { exportFileAsFetch, type ExportOptions, type ImportOptions } from "@webhare/services/src/descriptor";
import { resolveVirtualMetadata, type ImportedVirtualMetadata } from "@webhare/whfs/src/import";
import { dirname } from "path";
import { SetDataError } from "@webhare/services/src/codec-support";

/** Resolve the path in a request and verify the user's rights on it
 * @param req - Request containing the path and the authorized user
 * @param options - Right to require on the resolved object. Defaults to system:fs_browse (read access). Use system:fs_fullaccess for modifications
 */
export async function resolvePath(req: { params: { path?: string }; authorization: { userId: number } }, { right = "system:fs_browse" }: { right?: "system:fs_browse" | "system:fs_fullaccess" } = {}): Promise<WHFSObject> {
  const target = await openFileOrFolder(req.params.path || "/", { allowRoot: true, allowMissing: true });
  if (!target)
    throw new WHFSError("object-not-found", `Path not found: ${req.params.path || "/"}`);
  if (!await getAuthorizationInterface(req.authorization.userId).hasRightOn(right, target.id || "all"))
    throw new WHFSError("access-denied", `Access denied to path: ${req.params.path || "/"}`);
  return target;
}

async function getInstances(obj: WHFSObject, exportOptions: ExportOptions) {
  const instanceList: OpenAPIResponseType<TypedRestRequest<AuthorizedWRDAPIUser, "get /whfs/object">, typeof HTTPSuccessCode.Ok>["instances"] = [
    {
      whfsType: 'platform:virtual.objectdata',
      clone: 'onCopy',
      data: await getVirtualObjectData(obj, { includeData: true }, exportOptions)
    }
  ];

  const instances = await listInstances(obj.id);
  for (const instance of instances) {
    if (instance.orphan)
      continue;

    const data = await whfsType(instance.scopedType || instance.namespace).get(obj.id, exportOptions);
    instanceList.push({
      whfsType: instance.scopedType || instance.namespace,
      clone: instance.clone,
      data: data || {}
    });
  }

  return instanceList;
}

export async function exportWHSFObject(targetObj: WHFSObject, instances: string, exportOptions: ExportOptions & { export: true }): Promise<OpenAPIResponseType<TypedRestRequest<AuthorizedWRDAPIUser, "get /whfs/object">, typeof HTTPSuccessCode.Ok>> {
  const result: OpenAPIResponseType<TypedRestRequest<AuthorizedWRDAPIUser, "get /whfs/object">, typeof HTTPSuccessCode.Ok> = {
    name: targetObj.name,
    whfsPath: targetObj.whfsPath,
    modified: targetObj.modified.toString(),
    type: targetObj.type,
    ...(targetObj.isFolder ? { isFolder: true } : {}),
    ...(targetObj.link ? { link: targetObj.link } : {})
  };

  if (instances) {
    result.instances = await getInstances(targetObj, exportOptions);
  }
  return result;
}

export async function getWHFSObject(req: TypedRestRequest<AuthorizedWRDAPIUser, "get /whfs/object">): Promise<OpenAPIResponse> {
  try {
    if (req.params.instances && req.params.instances !== "*")
      return req.createErrorResponse(400, { code: "invalid-argument", error: "instances parameter must be '*' if set" });

    const targetObj = await resolvePath(req);
    const result = await exportWHSFObject(targetObj, req.params.instances || '', { export: true, exportFile: exportFileAsFetch });
    if (targetObj.isFolder && req.params.children === true) {
      result.children = (await targetObj.list(["modified", "type", "link"])).map(item => ({
        name: item.name,
        whfsPath: targetObj.whfsPath + item.name + (item.isFolder ? "/" : ""),
        modified: item.modified.toString(),
        type: item.type,
        ...item.isFolder ? { isFolder: true } : {},
        ...(item.link ? { link: item.link } : {})
      }));
    }
    return req.createJSONResponse(200, result);
  } catch (e) {
    if (e instanceof WHFSError) {
      return createAPIError(req, e);
    }
    throw e;
  }
}

export async function resolveWHFSObject(req: TypedRestRequest<AuthorizedWRDAPIUser, "get /whfs/resolve">) {
  let url;
  try {
    url = new URL(req.params.url);
  } catch (e) {
    return req.createErrorResponse(400, { code: "invalid-argument", error: `Invalid URL: ${req.params.url}` });
  }
  const resolveRes = await lookupURL(url, { matchProduction: req.params.match_production || false });
  const target = resolveRes.file || resolveRes.folder;
  if (target) {
    const obj = await openFileOrFolder(target, { allowMissing: true });
    if (obj)
      return req.createJSONResponse(200, { whfsPath: obj.whfsPath });
  }

  return req.createErrorResponse(404, { code: "invalid-argument", error: `No WHFS object found for URL: ${req.params.url}` });
}

async function mapVirtualMetadata(target: { hasData: boolean }, data: Record<string, unknown>, importOptions?: ImportOptions): Promise<ImportedVirtualMetadata | null> {
  const result = await resolveVirtualMetadata(target, data, importOptions);
  if (result.errors.length > 0)
    throw new WHFSError("invalid-argument", `Invalid virtual metadata: ${result.errors.join("; ")}`);

  return result.data;
}

type InstanceUpdates = TypedRestRequest<AuthorizedWRDAPIUser, "post /whfs/object">["body"]["instances"];

export interface ApplyUpdatesOptions {
  /** The user making the changes, whose rights are checked on the other objects the update touches (eg. other members
   * of a translation group). null skips those checks: only for callers that may change anything (eg. the CLI) */
  userId: number | null;
}

/** Check whether an instance update sets the translations (alternateLanguages of platform:web.config) */
function isTranslationsUpdate(instance: NonNullable<InstanceUpdates>[number]): boolean {
  return getType(instance.whfsType)?.scopedtype === "platform:web.config" && typeof instance.data === "object" && instance.data !== null && "alternateLanguages" in instance.data;
}

/** Get the work options for applying instance updates: updating translations requires the translations mutex */
export function getWorkOptions(instances: InstanceUpdates) {
  return instances?.some(isTranslationsUpdate) ? { mutex: translationsMutex } : {};
}

/** Turn a direct update of the stored translations into an updateTranslations call, so the other members of the old and
 * new group are updated too. Like updateTranslations, a language that is left out removes that member from the group,
 * but an empty list only takes the object itself out of its group (leaveTranslationGroup), whatever the state of the
 * group. An entry linking to the object itself sets its own language.
 * @param before - The stored translations before the update
 * @param options - userId: check the rights of this user on the other members, like the object properties do
 */
async function syncTranslations(obj: WHFSObject, before: Array<{ lang: string; link: number | null }>, options: ApplyUpdatesOptions) {
  const webConfig = whfsType("platform:web.config");
  const wanted = (await webConfig.get(obj.id)).alternateLanguages.filter(entry => entry.link);
  for (const [idx, entry] of wanted.entries()) {
    if (wanted.findIndex(other => other.lang === entry.lang) !== idx)
      throw new WHFSError("invalid-argument", `Language '${entry.lang}' is listed more than once in alternateLanguages`);
    if (wanted.findIndex(other => other.link === entry.link) !== idx)
      throw new WHFSError("invalid-argument", `#${entry.link} is listed more than once in alternateLanguages`);
  }
  const toKeys = (list: Array<{ lang: string; link: number | null }>) => list.filter(entry => entry.link).map(entry => `${entry.lang}:${entry.link}`).sort().join(",");
  if (toKeys(wanted) === toKeys(before))
    return; //unchanged (eg. a GET followed by a PATCH of another member), don't touch a group that may need a repair

  //Restore the old list, updateTranslations needs to see the group as it was
  await webConfig.set(obj.id, { alternateLanguages: before }, { isVisibleEdit: false });

  if (!wanted.some(entry => entry.link !== obj.id)) { //leave the group, but keep the others together
    if (options.userId) //the members that link to us lose that link
      await checkFullAccess(await getTranslationLinkers(obj.id, { excludeRecycled: true }), options.userId);
    await leaveTranslationGroup(obj.id);
    return;
  }

  const changes: Record<string, number | null> = {};
  for (const entry of before)
    if (entry.link && !wanted.some(wantedEntry => wantedEntry.lang === entry.lang))
      changes[entry.lang] = null;
  for (const entry of wanted)
    changes[entry.lang] = entry.link;

  if (options.userId)
    await checkTranslationAccess(obj, Object.entries(changes).map(([lang, id]) => ({ lang, id: id ?? 0 })), options.userId);
  await updateTranslations(obj.id, changes);
}

/** Check that a user has full access to objects whose translations change */
async function checkFullAccess(objects: Array<number | { id: number; path: string }>, userId: number) {
  const authInterface = getAuthorizationInterface(userId);
  for (const obj of objects)
    if (!await authInterface.hasRightOn("system:fs_fullaccess", typeof obj === "number" ? obj : obj.id)) {
      const path = typeof obj === "number" ? (await openFileOrFolder(obj, { allowHistoric: true })).whfsPath : obj.path;
      throw new WHFSError("access-denied", `Full access to '${path}' is needed to change its translations`);
    }
}

/** Check that a user may make translation changes: read access to the objects they link to, and full access to the
 * objects whose existing links change (the same check as the object properties) */
async function checkTranslationAccess(obj: WHFSObject, changes: Array<{ lang: string; id: number }>, userId: number) {
  const authInterface = getAuthorizationInterface(userId);
  for (const { id } of changes)
    if (id && id !== obj.id && !await authInterface.hasRightOn("system:fs_browse", id))
      throw new WHFSError("access-denied", `Access denied to translation #${id} of '${obj.whfsPath}'`);

  await checkFullAccess((await checkTranslationChanges(obj.id, changes)).needFullAccess, userId);
}

async function applyInstanceUpdates(obj: WHFSObject, instances: InstanceUpdates, options: ApplyUpdatesOptions, importOptions?: ImportOptions) {
  for (const [idx, instance] of (instances || []).entries()) {
    if (instance.whfsType === "platform:virtual.objectdata")
      continue;
    const typeHandler = whfsType(instance.whfsType);
    const translationsBefore = isTranslationsUpdate(instance) ? (await whfsType("platform:web.config").get(obj.id)).alternateLanguages : null;
    try {
      await typeHandler.set(obj.id, instance.data as object || {}, importOptions);
    } catch (e) {
      if (e instanceof SetDataError)
        e.prependToPath("instances", idx, "data");
      throw e;
    }
    if (translationsBefore)
      await syncTranslations(obj, translationsBefore, options);
  }
}

function createAPIError(req: TypedRestRequest<AuthorizedWRDAPIUser, "*">, e: WHFSError) {
  let statusCode: HTTPErrorCode;
  switch (e.code) {
    case "object-exists":
    case "in-other-group": //setting translations that belong to another group
    case "inconsistent-translations": //setting translations of a group that needs to be repaired first
      statusCode = 409; //Conflict
      break;
    case "invalid-argument":
      statusCode = 400; // Bad Request
      break;
    case "access-denied":
      statusCode = 403; // Forbidden
      break;
    case "object-not-found":
      statusCode = 404; // Not Found
      break;
    default:
      throw new Error(`Unhandled WHFS error code: ${e.code satisfies never as string}`);
  }
  return req.createErrorResponse(statusCode, { code: e.code, error: e.message });
}

export async function createWHFSObject(req: TypedRestRequest<AuthorizedWRDAPIUser, "post /whfs/object">): Promise<OpenAPIResponse> {
  try {
    const parentFolder = await resolvePath(req, { right: "system:fs_fullaccess" });
    if (!parentFolder.isFolder) {
      return req.createErrorResponse(400, { code: "invalid-argument", error: `Cannot create object inside a file: ${parentFolder.whfsPath}` });
    }

    return await runInWork(async () => {
      const virtualMetadata = req.body.instances?.find(_ => _.whfsType === "platform:virtual.objectdata")?.data;
      const typeinfo = getType(req.body.type);
      if (!typeinfo)
        return req.createErrorResponse(400, { code: "invalid-argument", error: `Unknown type: ${req.body.type}` });
      if (!typeinfo.filetype && !typeinfo.foldertype)
        return req.createErrorResponse(400, { code: "invalid-argument", error: `Type is neither a file nor a folder type: ${req.body.type}` });

      const newObj = await parentFolder[typeinfo.foldertype ? "createFolder" : "createFile"](req.body.name, {
        type: typeinfo.scopedtype || typeinfo.namespace,
        ...virtualMetadata && await mapVirtualMetadata({ hasData: Boolean(typeinfo.filetype?.blobiscontent) }, virtualMetadata) || {}
      });
      await applyInstanceUpdates(newObj, req.body.instances, { userId: req.authorization.userId });
      return req.createJSONResponse(201, {});
    }, getWorkOptions(req.body.instances));
  } catch (e) {
    if (e instanceof SetDataError) {
      return req.createErrorResponse(400, { code: "invalid-argument", error: e.message + e.getPathErrorSuffix() });
    }
    if (e instanceof WHFSError) {
      return createAPIError(req, e);
    }
    throw e;
  }
}

async function unmapWhfsLink(targetObject: WHFSObject, ref: string) {
  if (!ref.includes("::")) {
    //local reference
    let base = targetObject.whfsPath;
    if (!targetObject.isFolder) //strip last component
      base = dirname(base);

    const target = await openFileOrFolder(base + "/" + ref);
    return target.id;
  }
  return undefined;
}

export async function applyWHFSObjectUpdates(targetObject: WHFSObject, body: TypedRestRequest<AuthorizedWRDAPIUser, "patch /whfs/object">["body"], options: ApplyUpdatesOptions) {
  const importOptions: ImportOptions = {
    unmapWhfsLink: ref => unmapWhfsLink(targetObject, ref)
  };

  const virtualMetadata = body.instances?.find(_ => _.whfsType === "platform:virtual.objectdata")?.data;
  if (virtualMetadata) {
    const updates = await mapVirtualMetadata({ hasData: targetObject.isFile && (await targetObject.describeType()).hasData }, virtualMetadata, importOptions);
    if (updates) { //TODO how about instance only updates ... they should update lastmod time too?
      await targetObject.update(updates);
    }
  }
  await applyInstanceUpdates(targetObject, body.instances, options, importOptions);

}

export async function updateWHFSObject(req: TypedRestRequest<AuthorizedWRDAPIUser, "patch /whfs/object">): Promise<OpenAPIResponse> {
  try {
    const targetObject = await resolvePath(req, { right: "system:fs_fullaccess" });
    return await runInWork(async () => {
      await applyWHFSObjectUpdates(targetObject, req.body, { userId: req.authorization.userId });
      return req.createJSONResponse(200, {});
    }, getWorkOptions(req.body.instances));
  } catch (e) {
    if (e instanceof SetDataError) {
      return req.createErrorResponse(400, { code: "invalid-argument", error: e.message + e.getPathErrorSuffix() });
    }
    if (e instanceof WHFSError) {
      return createAPIError(req, e);
    }
    throw e;
  }
}
