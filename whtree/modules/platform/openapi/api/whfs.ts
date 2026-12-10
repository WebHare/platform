import type { TypedRestRequest } from "@mod-platform/generated/openapi/platform/api";
import type { AuthorizedWRDAPIUser, HTTPErrorCode, HTTPSuccessCode, OpenAPIResponse, OpenAPIResponseType } from "@webhare/openapi-service";
import { getAuthorizationInterface } from "@webhare/auth";
import { listInstances, listSites, lookupURL, openFileOrFolder, openSite, WHFSError, whfsType, type WHFSObject } from "@webhare/whfs";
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

  const site = targetObj.parentSite && targetObj.sitePath ? await openSite(targetObj.parentSite, { allowMissing: true }) : null;
  if (site) {
    result.siteName = site.name;
    result.sitePath = targetObj.sitePath!;
  }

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
      const items = await targetObj.list(["modified", "type", "link", "parentSite", "sitePath"]);
      //Children of a folder outside a site may be the roots of different sites, so look up each child's site
      const siteNames = items.some(item => item.parentSite) ? new Map((await listSites()).map(site => [site.id, site.name])) : null;
      result.children = items.map(item => {
        const siteName = item.parentSite && item.sitePath ? siteNames?.get(item.parentSite) : undefined;
        return {
          name: item.name,
          whfsPath: targetObj.whfsPath + item.name + (item.isFolder ? "/" : ""),
          modified: item.modified.toString(),
          type: item.type,
          ...item.isFolder ? { isFolder: true } : {},
          ...(item.link ? { link: item.link } : {}),
          ...(siteName ? { siteName, sitePath: item.sitePath } : {})
        };
      });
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

async function applyInstanceUpdates(obj: WHFSObject, instances: TypedRestRequest<AuthorizedWRDAPIUser, "post /whfs/object">["body"]["instances"], importOptions?: ImportOptions) {
  for (const [idx, instance] of (instances || []).entries()) {
    if (instance.whfsType === "platform:virtual.objectdata")
      continue;
    const typeHandler = whfsType(instance.whfsType);
    try {
      await typeHandler.set(obj.id, instance.data as object || {}, importOptions);
    } catch (e) {
      if (e instanceof SetDataError)
        e.prependToPath("instances", idx, "data");
      throw e;
    }
  }
}

function createAPIError(req: TypedRestRequest<AuthorizedWRDAPIUser, "*">, e: WHFSError) {
  let statusCode: HTTPErrorCode;
  switch (e.code) {
    case "object-exists":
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
    case "no-site-language": //only thrown by setTranslations, which this API doesn't use
    case "language-mismatch":
    case "in-other-group":
      throw e;
    default:
      throw new Error(`Unhandled WHFS error code: ${e.code satisfies never}`);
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
      await applyInstanceUpdates(newObj, req.body.instances);
      return req.createJSONResponse(201, {});
    });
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

export async function applyWHFSObjectUpdates(targetObject: WHFSObject, body: TypedRestRequest<AuthorizedWRDAPIUser, "patch /whfs/object">["body"]) {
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
  await applyInstanceUpdates(targetObject, body.instances, importOptions);

}

export async function updateWHFSObject(req: TypedRestRequest<AuthorizedWRDAPIUser, "patch /whfs/object">): Promise<OpenAPIResponse> {
  try {
    const targetObject = await resolvePath(req, { right: "system:fs_fullaccess" });
    return await runInWork(async () => {
      await applyWHFSObjectUpdates(targetObject, req.body);
      return req.createJSONResponse(200, {});
    });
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
