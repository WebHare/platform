/** Returns the configuration of a content type
 * @param type - Namespace of the content type
 * @param options - Options:
 *   allowMissing - if set and if combined with kind fileType/folderType, will return a mockup of the type if missing. null if kind is not set
 *   kind - expect the specified kind to be returend
 * @returns The content type configuration, or null if the type was not found, allowMissing was set and expect was not set
 * @throws If the type could not be found and allowMissing was not set
*/

import type { PlatformDB } from "@mod-platform/generated/db/platform";
import type { FileTypeInfo, FolderTypeInfo, WHFSTypeInfo, WHFSMetaTypeInfo, WHFSTypeMember, WHFSTypeName } from "./contenttypes";
import { db, type Selectable } from "@webhare/whdb";
import type { MemberType } from "./codecs";
import type { CSPContentType } from "./siteprofiles";
import { getExtractedHSConfig } from "@mod-system/js/internal/configuration";
import type { WHFSTypes } from "@webhare/whfs/src/contenttypes";
import { WHFSError } from "./error";

//positioned list to convert database ids:
export const membertypenames: Array<MemberType | null> =
  [null, null, "string", null, "instant", "file", "boolean", "integer", "float", "money", null, "whfsRef", "array", "whfsRefArray", "stringArray", "richTextDocument", "intExtLink", null, "instance", "url", "compoundDocument", "hson", null, "record", null, "plainDate", "json", "formDefinition", "compoundHTMLDocument"];

export type FSSettingsRow = Selectable<PlatformDB, "system.fs_settings">;
type FSMemberRow = Selectable<PlatformDB, "system.fs_members">;

export const unknownfiletype: WHFSTypeName = "platform:filetypes.unknown";
export const normalfoldertype: WHFSTypeName = "platform:foldertypes.default";

export function getType(type: string | number, kind?: "fileType" | "folderType"): CSPContentType | undefined {
  const types = getExtractedHSConfig("siteprofiles").contenttypes;
  if (typeof type === "string") {
    if (!type)
      return undefined;
    return types.find(_ => _.scopedtype === type || _.namespace === type);
  }

  if (!type) {
    if (!kind)
      return undefined;

    const fallbackns = kind === "fileType" ? unknownfiletype : normalfoldertype;
    return types.find(_ => _.scopedtype === fallbackns);
  }

  return types.find(_ => _.id === type);
}

function explainCSPContentType(matchtype: CSPContentType): WHFSMetaTypeInfo {
  const baseinfo: WHFSMetaTypeInfo = {
    id: matchtype.id || null,
    namespace: matchtype.namespace,
    scopedType: matchtype.scopedtype || null,
    title: matchtype.title,
    clone: matchtype.workflow ? "onDraft" : matchtype.cloneoncopy ? "onCopy" : matchtype.cloneonarchive ? "onArchive" : "never",
  };

  if (matchtype.filetype)
    if (matchtype.isembeddedobjecttype) {
      return {
        ...baseinfo,
        metaType: "widgetType"
      };
    } else {
      return {
        ...baseinfo,
        metaType: "fileType",
        isWebPage: Boolean(matchtype.filetype.needstemplate),
        isPublishable: Boolean(matchtype.filetype.ispublishable),
        hasData: Boolean(matchtype.filetype.blobiscontent),
      };
    }

  if (matchtype.foldertype)
    return {
      ...baseinfo,
      metaType: "folderType"
    };

  return baseinfo;
}

/** Explain why a type id isn't available, using its name from system.fs_types if it's still there */
async function explainMissingType(type: string | number): Promise<string> {
  const id = typeof type === "number" ? type : /^#[0-9]+$/.test(type) ? parseInt(type.substring(1)) : 0;
  if (!Number.isSafeInteger(id) || id <= 0)
    return "";

  const row = id <= 0x7FFFFFFF && await db<PlatformDB>().selectFrom("system.fs_types").select(["namespace", "scopedtype", "orphan"]).where("id", "=", id).executeTakeFirst();
  if (!row)
    return ` (no type with id #${id} exists)`;
  return ` (type '${row.scopedtype || row.namespace}' is ${row.orphan ? "an orphan" : "not defined by any siteprofile"})`;
}

//Added keyof WHFSTypes overloads so intellisense will complete types
export async function describeWHFSType(type: keyof WHFSTypes, options: { allowMissing: true; metaType: "fileType" }): Promise<FileTypeInfo | null>;
export async function describeWHFSType(type: keyof WHFSTypes, options: { allowMissing: true; metaType: "folderType" }): Promise<FolderTypeInfo | null>;
export async function describeWHFSType(type: string | number, options: { allowMissing: true; metaType: "fileType" }): Promise<FileTypeInfo | null>;
export async function describeWHFSType(type: string | number, options: { allowMissing: true; metaType: "folderType" }): Promise<FolderTypeInfo | null>;
export async function describeWHFSType(type: keyof WHFSTypes, options: { allowMissing?: boolean; metaType: "fileType" }): Promise<FileTypeInfo>;
export async function describeWHFSType(type: keyof WHFSTypes, options: { allowMissing?: boolean; metaType: "folderType" }): Promise<FolderTypeInfo>;
export async function describeWHFSType(type: string | number, options: { allowMissing?: boolean; metaType: "fileType" }): Promise<FileTypeInfo>;
export async function describeWHFSType(type: string | number, options: { allowMissing?: boolean; metaType: "folderType" }): Promise<FolderTypeInfo>;
export async function describeWHFSType(type: keyof WHFSTypes | string | number, options: { allowMissing: true; metaType?: "fileType" | "folderType" }): Promise<WHFSTypeInfo | null>;
export async function describeWHFSType(type: keyof WHFSTypes | string | number, options?: { metaType?: "fileType" | "folderType" }): Promise<WHFSTypeInfo>;
export async function describeWHFSType(type: keyof WHFSTypes | string | number, options?: { allowMissing: true; metaType?: "fileType" | "folderType" }): Promise<WHFSTypeInfo | null>;
export async function describeWHFSType(type: keyof WHFSTypes | string | number, options?: { allowMissing?: boolean; metaType?: "fileType" | "folderType" }): Promise<WHFSTypeInfo | null>;

export async function describeWHFSType(type: keyof WHFSTypes | string | number, options?: { allowMissing?: boolean; metaType?: "fileType" | "folderType" }): Promise<WHFSTypeInfo | null> {
  const matchtype = getType(type, options?.metaType);
  if (!matchtype) {
    if (!options?.allowMissing || type === "") //never accept '' (but we do accept '0' as that is historically a valid file type in WebHare)
      throw new WHFSError("unknown-type", `No such type: '${type}'${await explainMissingType(type)}`);
    if (!options?.metaType || !['fileType', 'folderType'].includes(options?.metaType))
      return null;

    const fallbackns = options.metaType === "fileType" ? unknownfiletype : normalfoldertype;
    const fallbacktype = await describeWHFSType(fallbackns);
    const usenamespace = typeof type === "string" ? type : "#" + type;

    return {
      ...fallbacktype,
      id: null,
      namespace: usenamespace,
      title: ":" + usenamespace,
      members: [],
      ...(options.metaType === "fileType" ? { hasData: false } : {})
    };
  }

  //TODO just load the IDs of the members into the CSP, we have enough data already, and then we don't need to go to the database just for that on every describe
  const allmembers = await db<PlatformDB>().selectFrom("system.fs_members").selectAll().where("fs_type", "=", matchtype.id).execute();
  const members = mapRecurseMembers(allmembers);

  const baseinfo = explainCSPContentType(matchtype);
  return { ...baseinfo, members };
}

/** List available WHFS types */
export async function listWHFSTypes(): Promise<WHFSMetaTypeInfo[]> {
  const types = getExtractedHSConfig("siteprofiles").contenttypes;
  return types.map(type => explainCSPContentType(type));
}

function memberNameToJS(tag: string): string {
  tag = tag.toLowerCase();
  tag = tag.replaceAll(/_[a-z]/g, c => c[1].toUpperCase());
  return tag;
}

function mapRecurseMembers(allrows: FSMemberRow[], parent: number | null = null): WHFSTypeMember[] {
  return allrows.filter(_ => _.parent === parent).map(_ => ({
    id: _.id,
    name: memberNameToJS(_.name),
    type: membertypenames[_.type] as MemberType,
    children: mapRecurseMembers(allrows, _.id)
  }));
}
