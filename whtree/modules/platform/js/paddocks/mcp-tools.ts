/* The tools of the paddock MCP server (platform:paddocks), which lets AI tools build and publish paddock apps on
   behalf of a backend user. All tools check the user's paddock rights through the versions library */

import type { MCPToolContext, MCPToolHandler, MCPToolResult } from "@webhare/mcp";
import { describeEntity, wrd, type AnySchemaType } from "@webhare/wrd";
import { runInWork } from "@webhare/whdb";
import { listWRDTypes } from "../../openapi/shared/wrd";
import { listWHFSObjects, whfsType } from "@webhare/whfs";
import { backendConfig, encryptForThisServer, type ResourceDescriptor } from "@webhare/services";
import { listPaddocks, openPaddock, getPaddockRight, PaddockError, type Paddock, type PaddockActor, type VersionSelector } from "./paddocks";
import { checkPaddockVersion } from "./checks";
import { getPaddockPreviewURL } from "./page";
import { allowedFileTypes, getExtension, isPaddockAppType, textFileTypes } from "./support";

/** Maximum number of entities per import_entities call */
const maxImportEntities = 1000;

/** How long an upload URL is valid */
const uploadURLValidity = 10 * 60_000;
/** Maximum size of a file returned by read_file */
const maxReadSize = 1024 * 1024;

declare module "@webhare/services" {
  interface ServerEncryptionScopes {
    "platform:paddockupload": {
      /** Paddock (id of its WRD schema) */
      p: number;
      /** User (WRD entity id) */
      u: number;
      /** Mode */
      m: "replace" | "merge";
      /** Valid until (epoch milliseconds) */
      x: number;
    };
  }
}

type VersionArg = { version?: number | "draft" | "published" };

async function getActor(context: MCPToolContext): Promise<PaddockActor> {
  const entity = await describeEntity(context.user);
  return { userId: context.user, userGuid: entity?.wrdGuid ?? "" };
}

async function openForTool(context: MCPToolContext, name: string): Promise<Paddock> {
  return openPaddock(name, { actor: await getActor(context) });
}

type ToolSuccess<T extends Record<string, unknown>> = { content: MCPToolResult["content"]; structuredContent: T };
type ToolFailure = { content: MCPToolResult["content"]; isError: true };

function result<T extends Record<string, unknown>>(data: T): ToolSuccess<T> {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

/** Run a tool, turning paddock errors (no access, no draft, limits...) into tool errors the model can act on */
async function run<T extends Record<string, unknown>>(func: () => Promise<T>): Promise<ToolSuccess<T> | ToolFailure> {
  try {
    return result(await func());
  } catch (e) {
    if (e instanceof PaddockError)
      return { content: [{ type: "text", text: e.message }], isError: true };
    throw e;
  }
}

/** Get the URLs of the paddock pages that show a paddock */
export async function getPaddockPageURLs(paddockName: string): Promise<string[]> {
  const pages = await listWHFSObjects(["link"], { types: ["platform:filetypes.paddock"] });
  const withSettings = await whfsType("platform:filetypes.paddock").enrich(pages, "id", ["paddock"]);
  return withSettings.filter(page => page.paddock === paddockName && page.link).map(page => page.link!).sort();
}

export const listPaddocksTool = (async (_input, context) => run(async () => {
  const actor = await getActor(context);
  const paddocks = [];
  for (const info of await listPaddocks()) {
    const right = await getPaddockRight(actor.userId, info.id);
    if (right !== "developer" && right !== "publisher")
      continue;
    const versions = await (await openPaddock(info.name, { actor })).listVersions();
    paddocks.push({
      name: info.name,
      title: info.title,
      right,
      draft: versions.find(_ => _.state === "draft")?.number ?? null,
      published: versions.find(_ => _.state === "published")?.number ?? null,
      previewURL: getPaddockPreviewURL(info.name),
      pageURLs: await getPaddockPageURLs(info.name)
    });
  }
  return { paddocks };
})) satisfies MCPToolHandler;

export const getPaddockTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  return {
    name: paddock.name,
    title: paddock.title,
    right: paddock.right,
    limits: { ...await paddock.getLimits(), allowedExtensions: Object.keys(allowedFileTypes) },
    versions: await paddock.listVersions(),
    previewURL: getPaddockPreviewURL(paddock.name),
    pageURLs: await getPaddockPageURLs(paddock.name)
  };
})) satisfies MCPToolHandler<{ paddock: string }>;

export const createDraftTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  const draft = await paddock.createDraft(input.fromVersion !== undefined ? { fromVersion: input.fromVersion } : {});
  return { draft, files: (await paddock.listFiles()).length };
})) satisfies MCPToolHandler<{ paddock: string; fromVersion?: number }>;

export const discardDraftTool = (async (input, context) => run(async () => {
  await (await openForTool(context, input.paddock)).discardDraft();
  return { discarded: true };
})) satisfies MCPToolHandler<{ paddock: string }>;

export const listFilesTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  const files = await paddock.listFiles(input.version ?? "draft");
  return { files: files.map(file => ({ ...file, modified: file.modified.toString() })) };
})) satisfies MCPToolHandler<{ paddock: string } & VersionArg>;

async function describeFile(path: string, data: ResourceDescriptor) {
  return { path, size: data.resource.size, hash: await data.ensureHash() };
}

export const readFileTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  const data = await paddock.getFile(input.path, (input.version ?? "draft") as VersionSelector);
  if (!data)
    throw new PaddockError("not-found", `File '${input.path}' doesn't exist`);
  const details = await describeFile(input.path, data);
  if (!textFileTypes.includes(getExtension(input.path)))
    return { ...details, binary: true };
  if (details.size > maxReadSize)
    return { ...details, tooLarge: true };
  return { ...details, content: await data.resource.text() };
})) satisfies MCPToolHandler<{ paddock: string; path: string } & VersionArg>;

export const writeFileTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  const data = input.encoding === "base64" ? new Uint8Array(Buffer.from(input.content, "base64")) : input.content;
  await paddock.writeFiles([{ path: input.path, data }]);
  return { written: input.path };
})) satisfies MCPToolHandler<{ paddock: string; path: string; content: string; encoding?: "text" | "base64" }>;

export const deleteFilesTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  const missing = await paddock.deleteFiles(input.paths);
  return { deleted: input.paths.length - missing.length, missing };
})) satisfies MCPToolHandler<{ paddock: string; paths: string[] }>;

/** Get the URL to which a ZIP for a paddock's draft can be uploaded */
export function getPaddockUploadURL(paddockId: number, userId: number, mode: "replace" | "merge", validUntil: Temporal.Instant): string {
  const token = encryptForThisServer("platform:paddockupload", { p: paddockId, u: userId, m: mode, x: validUntil.epochMilliseconds });
  return new URL(backendConfig.backendURL).origin + "/.wh/paddock/upload/" + token;
}

export const createUploadURLTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  await paddock.getVersion("draft"); //fail now if there's no draft
  const expires = Temporal.Now.instant().add({ milliseconds: uploadURLValidity });
  const url = getPaddockUploadURL(paddock.id, context.user, input.mode, expires);
  return {
    url,
    method: "PUT",
    contentType: "application/zip",
    expires: expires.toString(),
    example: `cd dist && zip -qr ../app.zip . && cd .. && curl -sS --fail-with-body -X PUT -H 'Content-Type: application/zip' --data-binary @app.zip '${url}'`
  };
})) satisfies MCPToolHandler<{ paddock: string; mode: "replace" | "merge" }>;

export const checkDraftTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  return { ...await checkPaddockVersion(paddock, "draft") };
})) satisfies MCPToolHandler<{ paddock: string }>;

export const getPreviewURLTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  const draft = await paddock.getVersion("draft");
  return {
    draft: draft.number,
    previewURL: getPaddockPreviewURL(paddock.name, "draft"),
    pageURLs: (await getPaddockPageURLs(paddock.name)).map(url => url + "?version=draft")
  };
})) satisfies MCPToolHandler<{ paddock: string }>;

export const publishDraftTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  const published = await paddock.publishDraft(input.note ? { note: input.note } : {});
  return { published, pageURLs: await getPaddockPageURLs(paddock.name) };
})) satisfies MCPToolHandler<{ paddock: string; note?: string }>;

export const describeDataModelTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  return { types: await listWRDTypes(paddock.schema.tag, { filterType: isPaddockAppType, includeFields: true }) };
})) satisfies MCPToolHandler<{ paddock: string }>;

export const importEntitiesTool = (async (input, context) => run(async () => {
  const paddock = await openForTool(context, input.paddock);
  paddock.requireRight("developer");
  if (!isPaddockAppType(input.type) || !await paddock.schema.hasType(input.type))
    throw new PaddockError("not-found", `No such type '${input.type}' in paddock '${paddock.name}'. Use describe_data_model to list the types`);
  if (input.entities.length > maxImportEntities)
    throw new PaddockError("invalid", `At most ${maxImportEntities} entities can be imported per call`);
  for (const entity of input.entities)
    for (const field of ["wrdId", "wrdType", "wrdModified", "wrdModificationDate"])
      if (field in entity)
        throw new PaddockError("invalid", `The field '${field}' can't be imported`);

  const schema = wrd<AnySchemaType>(paddock.schema.tag);
  try {
    const wrdGuids = await runInWork(async () => {
      const guids = [];
      for (const entity of input.entities) {
        const wrdGuid = typeof entity.wrdGuid === "string" && entity.wrdGuid ? entity.wrdGuid : schema.getNextGuid(input.type);
        await schema.insert(input.type, { ...entity, wrdGuid });
        guids.push(wrdGuid);
      }
      return guids;
    });
    return { imported: wrdGuids.length, wrdGuids };
  } catch (e) {
    if (e instanceof PaddockError)
      throw e;
    throw new PaddockError("invalid", `Nothing was imported: ${(e as Error).message}`);
  }
})) satisfies MCPToolHandler<{ paddock: string; type: string; entities: Array<Record<string, unknown>> }>;
