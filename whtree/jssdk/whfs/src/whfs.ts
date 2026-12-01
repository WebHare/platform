// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/whfs" {
}

export { openType, visitResources, whfsType } from "./contenttypes";
export { listInstances } from "./listinstances";
export type {
  VisitedResourceContext,
  VisitCallback,
  WHFSTypeName,
  InstanceData,
  InstanceSource,
  ExportedInstance,
  TypedInstanceData,
  ExportedTypedInstance,
  TypedInstanceSource,
  WHFSTypeMember,
} from "./contenttypes";
export { describeWHFSType, listWHFSTypes } from "./describe";
export { openTagManager } from "./tagmanager";
export type { TagManager, Tag } from "./tagmanager";
export { isValidName } from "./support";

export type { CreateFileMetadata, CreateFolderMetadata, HistoryEntry, HistoryEntryType, ListHistoryOptions, UpdateFileMetadata, UpdateFolderMetadata, WHFSFile, WHFSFolder, WHFSObject } from "./objects";
export { openFile, openFolder, openFileOrFolder, nextWHFSObjectId } from "./objects";
export { createSite, openSite, listSites, type Site, type CreateSiteOptions, type SiteOutput } from "./sites";
export { lookupURL, type LookupURLOptions, type LookupURLResult } from "./lookupurl";
export { listWHFSObjects, type WHFSListResult, type WHFSRecursiveListResult } from "./list.ts";
export { republishWHFSObjects, waitForPublication, type RepublishOptions, type WaitForPublicationOptions, type WaitForPublicationResult, type PublicationFailure } from "./publication";

export { createWHFSExportZip, storeWHFSExport, type ExportWHFSOptions, type WHFSInstanceFilter } from "./export";
export { importIntoWHFS, pruneWHFSImport, type ImportWHFSOptions, type ImportWHFSResult, type ImportWHFSProgress, type ImportWHFSAction, type WHFSImportPruneScope, type PruneWHFSImportOptions, type PruneWHFSImportResult } from "./import";
export { parseYamlPluginConfig } from "./applytester";

export { getTranslations, updateTranslations, repairTranslations, translationsMutex } from "./translations";
export type { Translation, TranslationRef, GetTranslationsOptions, UpdateTranslationsOptions, RepairTranslationsOptions, TranslationConflict, RepairTranslationsResult } from "./translations";

export { lookupInWHFSRegister, setWHFSRegisterSlot } from "./register";
export { WHFSError, type WHFSErrorCode } from "./error";
