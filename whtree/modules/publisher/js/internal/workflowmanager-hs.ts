/* Runs the methods of HareScript's WorkflowManager (mod::publisher/lib/history.whlib) on the TypeScript implementation.
   HareScript invokes this with CallJS, sharing its transaction */

import { __openWorkflowManager, type WorkflowManager, type WorkflowSaveOptions } from "@webhare/whfs/src/workflow";
import { defaultDateTime } from "@webhare/hscompat/src/datetime";
import { ResourceDescriptor, type WebHareBlob } from "@webhare/services";
import { pick } from "@webhare/std";

/** The options of the HareScript WorkflowManager, with the user resolved by HareScript */
type HSWorkflowOptions = {
  readonly: boolean;
  /** Whether the user has write access (assumewriteaccess was set, or the user has system:fs_fullaccess on the object) */
  haswriteaccess: boolean;
  workflowtypes: string[];
  showversion: number;
  hasuser: boolean;
  authobjectid: number;
  userdata: Record<string, unknown> | null;
};

type HSMetadataUpdate = {
  name?: string;
  title?: string;
  description?: string;
  keywords?: string;
  data?: WebHareBlob;
  isunlisted?: boolean;
};

type HSSaveOptions = {
  finalize: boolean;
  publish?: boolean;
  publish_at?: Date;
  end_at?: Date;
};

function isDefaultDateTime(when: Date) {
  return when.getTime() === defaultDateTime.getTime();
}

/** Convert a date to a HareScript DATETIME (null becomes DEFAULT DATETIME) */
function toHSDateTime(when: Date | null): Date {
  return when ?? defaultDateTime;
}

async function invokeMethod(mgr: WorkflowManager, method: string, args: unknown[]): Promise<unknown> {
  switch (method) {
    case "Validate":
      return true;
    case "IsReadOnly":
      return await mgr.isReadOnly();
    case "GetObjectIdForInspect":
      return await mgr.getObjectIdForInspect(args[0] as "live" | "draft" | "autosave") ?? 0;
    case "GetContentObject":
      return await mgr.getContentObject(args[0] as "live" | "draft" | "autosave");
    case "GetInstanceSource":
      return await mgr.getInstanceSource(args[0] as string);
    case "GetWriteableAutosaveId":
      return await mgr.getWriteableAutosaveId();
    case "PrepareSetInstance":
      return await mgr.prepareSetInstance(args[0] as string);
    case "GetMetadata": {
      const metadata = await mgr.getMetadata();
      return {
        ...pick(metadata, ["name", "title", "keywords", "description"]),
        isunlisted: metadata.isUnlisted,
        ...(metadata.data?.resource ? { data: metadata.data.resource } : {})
      };
    }
    case "UpdateMetadata": {
      const updates = args[0] as HSMetadataUpdate;
      //isunlisted is accepted but not applied by the HareScript workflow manager either
      await mgr.updateMetadata({
        ...pick(updates, ["name", "title", "description", "keywords"]),
        ...(updates.data !== undefined ? { data: updates.data.size ? await ResourceDescriptor.from(updates.data) : null } : {})
      });
      return true;
    }
    case "GetCurrentStatus": {
      const status = await mgr.getCurrentStatus();
      return {
        autosave_mine: status.autosaveMine,
        autosave_saved: toHSDateTime(status.autosaveSaved),
        has_draft: status.hasDraft,
        draft_saved: toHSDateTime(status.draftSaved),
        draft_owner_authobject: status.draftOwnerAuthObject,
        draft_mine: status.draftMine,
        publish_at: toHSDateTime(status.publishAt),
        read_only: status.readOnly,
        editable: status.editable,
        publish: status.publish,
        showversion: status.showVersion
      };
    }
    case "GetCurrentDraft": {
      const draft = await mgr.getCurrentDraft();
      return draft ? { exists: true, user_auth_object: draft.userAuthObject, draft_saved: draft.draftSaved, mine: draft.mine } : { exists: false };
    }
    case "GetResumableAutosave": {
      const autosave = await mgr.getResumableAutosave();
      return autosave ? { exists: true, saved: autosave.saved } : { exists: false };
    }
    case "DiscardAutosavedChanges":
      await mgr.discardAutosavedChanges();
      return true;
    case "DiscardDraftAndAutosavedChanges":
      await mgr.discardDraftAndAutosavedChanges();
      return true;
    case "GetObjectMetadata":
      return await mgr.getObjectMetadata();
    case "IsNameExplicit":
      return await mgr.isNameExplicit();
    case "HaveAutosavedChanges":
      return await mgr.haveAutosavedChanges();
    case "HaveDraftOrAutosavedChanged":
      return await mgr.haveDraftOrAutosavedChanges();
    case "Save": {
      const options = args[0] as HSSaveOptions;
      const saveOptions: WorkflowSaveOptions = { finalize: options.finalize };
      if (options.publish !== undefined)
        saveOptions.publish = options.publish;
      if (options.publish_at !== undefined)
        saveOptions.publishAt = options.publish_at;
      if (options.end_at !== undefined)
        saveOptions.endAt = isDefaultDateTime(options.end_at) ? null : options.end_at;
      await mgr.save(saveOptions);
      return true;
    }
  }
  throw new Error(`Unknown WorkflowManager method '${method}'`);
}

/** Invoke a method of the workflow manager for HareScript
 * @param objectId - Object managed by the workflow manager
 * @param options - Options of the HareScript WorkflowManager
 * @param method - Method to invoke
 * @param args - Arguments to the method
 * @returns The method's result, converted to the format of the HareScript WorkflowManager
 */
export async function invokeWorkflowManager(objectId: number, options: HSWorkflowOptions, method: string, args: unknown[]): Promise<unknown> {
  const userdata = options.userdata;
  const mgr = await __openWorkflowManager(objectId, {
    readOnly: options.readonly,
    assumeWriteAccess: options.haswriteaccess,
    workflowTypes: options.workflowtypes,
    showVersion: options.showversion
  }, options.hasuser ? {
    authObjectId: options.authobjectid,
    getUserDataForLogging: () => userdata ?? { authobjectid: options.authobjectid, when: new Date },
    hasFullAccess: async () => options.haswriteaccess
  } : null);

  return await invokeMethod(mgr, method, args);
}
