/* The draft/autosave/publish workflow of an editor. This is the implementation of HareScript's WorkflowManager
   (mod::publisher/lib/history.whlib), which invokes it through mod::publisher/js/internal/workflowmanager-hs.ts */

import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { db, nextVal, uploadBlob } from "@webhare/whdb";
import { whfsType, type WHFSTypes } from "@webhare/whfs/src/contenttypes";
import { createWHFSObject, openFileOrFolder, openFolder, type WHFSFile, type WHFSFolder } from "./objects";
import { getType } from "./describe";
import { limitUTF8Length, pick, slugify, throwError } from "@webhare/std";
import { encodeHSON } from "@webhare/hscompat";
import {
  whconstant_historytype_abandoned_autosave, whconstant_historytype_abandoned_draft, whconstant_historytype_approved,
  whconstant_historytype_autosave, whconstant_historytype_created, whconstant_historytype_final, whconstant_historytype_import,
  whconstant_historytype_saved, whconstant_publisherschedule_depublish, whconstant_publisherschedule_publish,
  whconstant_whfsid_whfs_snapshots
} from "@mod-system/js/internal/webhareconstants";
import { IntExtLink } from "@webhare/services/src/intextlink";
import type { ResourceDescriptor, WebHareBlob } from "@webhare/services";
import type { AuthorizationInterface } from "@webhare/auth";
import { __getAuthObjectId } from "@webhare/auth/src/userrights";
import { getFSObjectData, isHistoricWHFSSpace, PublishedFlag_HasPublicDraft, PublishedFlag_Scheduled, setFlagInPublished, testFlagFromPublished } from "./support";
import { whfsFinishHandler } from "./finishhandler";
import { selectFSHighestParent } from "@webhare/whdb/src/functions";
import type { CSPContentType } from "./siteprofiles";
import { scheduleTimedTask } from "@webhare/tasks/src/impl";
import { defaultDateTime } from "@webhare/hscompat/src/datetime";

/** The type of the instance that holds the name of a snapshot's object */
const draftMetadataType: string = "http://www.webhare.net/xmlns/publisher/draftmetadata";

type WHFSObject = WHFSFile | WHFSFolder;

/** An entry in the history of the object we're managing */
type HistoryEntry = {
  id: number;
  snapshot: number;
  type: number;
  when: Date;
  user: number;
  currentName: string;
};

/** The fields of an object the workflow copies to and from snapshots */
type SnapshotFields = {
  title: string;
  description: string;
  keywords: string;
  data: WebHareBlob | null;
  scandata: string;
};

/** The metadata of the version being edited */
export type WorkflowMetadata = {
  name: string;
  title: string;
  keywords: string;
  description: string;
  data: ResourceDescriptor | null;
  isUnlisted: boolean;
};

/** Updates to the metadata of the version being edited */
export type WorkflowMetadataUpdate = {
  /** The name to give the file when it's finalized */
  name?: string;
  title?: string;
  description?: string;
  keywords?: string;
  data?: ResourceDescriptor | null;
};

export type WorkflowStatus = {
  /** There is an autosave by the current user */
  autosaveMine: boolean;
  /** When the current autosave was last updated */
  autosaveSaved: Date | null;
  /** There is a saved draft */
  hasDraft: boolean;
  /** When the current draft was saved */
  draftSaved: Date | null;
  /** The authobject of the user that saved the current draft (0 if none) */
  draftOwnerAuthObject: number;
  /** The current draft was saved by the current user */
  draftMine: boolean;
  /** When a scheduled publication will take place */
  publishAt: Date | null;
  /** The object can't be edited by this workflow manager */
  readOnly: boolean;
  /** The object can be edited now (not read only and no publication has been scheduled) */
  editable: boolean;
  /** The live object is published */
  publish: boolean;
  /** The history entry that is being shown (0 if showing the current state) */
  showVersion: number;
};

export type WorkflowSaveOptions = {
  /** Finalize the current version (autosave or draft), ie. apply it to the live object. If not set, the autosave
      is saved as a draft */
  finalize?: boolean;
  /** Publish or unpublish the object (requires finalize) */
  publish?: boolean;
  /** Publish the object at this moment (requires finalize, and can't be combined with publish) */
  publishAt?: Temporal.Instant | Date;
  /** Unpublish the object at this moment, or null to cancel a scheduled unpublish (requires finalize) */
  endAt?: Temporal.Instant | Date | null;
};

export type WorkflowOptions = {
  /** @deprecated Ignored, the workflow manager always manages the workflow */
  useWorkflow?: boolean;
  /** Specify the workflow types we intend to update.
      We need this list as we can't assume you'll edit *all* workflow supporting types and we need to lock down the actual values of all workflowed types as soon as you save the first draft
      (even if you're not touching them)
  */
  workflowTypes?: string[];
  /** Assume the user has system:fs_fullaccess on the object, don't check rights */
  assumeWriteAccess?: boolean;
  /** Force read only access */
  readOnly?: boolean;
  /** Show this history entry (implies readOnly) */
  showVersion?: number;
  /** User to hold responsible */
  user?: AuthorizationInterface | null;
};

/** @deprecated Use WorkflowOptions */
export type WorklowOptions = WorkflowOptions;

/** The user on whose behalf the workflow manager works */
export type WorkflowUser = {
  /** Authobject of the user (0 if the user has none) */
  authObjectId: number;
  /** Data to store with history entries (see GetUserDataForLogging in HareScript) */
  getUserDataForLogging(): Record<string, unknown>;
  /** Check whether the user has system:fs_fullaccess on an object */
  hasFullAccess(objectId: number): Promise<boolean>;
};

type ResolvedWorkflowOptions = {
  workflowTypes: string[];
  assumeWriteAccess: boolean;
  readOnly: boolean;
  showVersion: number;
};

function toDate(when: Temporal.Instant | Date): Date {
  return when instanceof Date ? when : new Date(when.epochMilliseconds);
}

function toInstant(when: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(when.getTime());
}

//TODO - To avoid races, create WHFS folders for a site immediately when creating the site. But having multiple shouldn't really matter..
async function ensureWHFSSiteFolder(parent: number, site: number | null): Promise<number> {
  //Always prefer the 'oldest' version folder. cleanversions will merge newers into the oldest anyway
  const versionRoot = await db<PlatformDB>()
    .selectFrom("system.fs_objects")
    .where("parent", "=", parent)
    .$if(site !== null, qb => qb.where("filelink", "=", site))
    .$if(site === null, qb => qb.where("filelink", "is", null))
    .select("id")
    .orderBy("creationdate")
    .executeTakeFirst();
  if (versionRoot)
    return versionRoot.id;

  const newVersionDir = await nextVal("system.fs_objects.id");
  const type = getType("platform:foldertypes.default") ?? throwError("Could not find default folder type");
  await createWHFSObject({ id: parent, parentSite: null }, newVersionDir.toString(), type, {
    id: newVersionDir,
    target: site ? new IntExtLink(site) : null
  });
  return newVersionDir;
}

export async function ensureSnapshotsFolder(site: number | null) {
  return await ensureWHFSSiteFolder(whconstant_whfsid_whfs_snapshots, site);
}

/** Get the highest version number in the history of an object */
async function getLastSnapshotVersion(objectId: number) {
  const versions = await db<PlatformDB>()
    .selectFrom("system.fs_history")
    .select("version")
    .where("fs_object", "=", objectId)
    .where("version", "!=", "")
    .execute();

  let best = { major: 0, minor: 0, patch: 0 };
  for (const { version } of versions) {
    const toks = (version + ".0").split("."); //append .0 so we can always find a patch
    const parts = { major: parseInt(toks[0]) || 0, minor: parseInt(toks[1]) || 0, patch: parseInt(toks[2]) || 0 };
    if (parts.major > best.major
      || (parts.major === best.major && (parts.minor > best.minor
        || (parts.minor === best.minor && parts.patch > best.patch))))
      best = parts;
  }
  return best;
}

/** Copy instance data from one object to another
 * @param source - Object to copy from
 * @param dest - Object to copy to
 * @param filter - Selects the instances to copy
 * @param options - Options for the updates of dest
 * @returns The ids of the types copied
 */
async function copyInstances(source: number, dest: number, filter: (inst: { fsType: number; workflow: boolean; cloneOnArchive: boolean }) => boolean, options: { workflow: boolean }): Promise<number[]> {
  const instances = await db<PlatformDB>()
    .selectFrom("system.fs_instances")
    .innerJoin("system.fs_types", "system.fs_types.id", "system.fs_instances.fs_type")
    .select(["system.fs_instances.fs_type as fsType", "system.fs_instances.workflow", "system.fs_types.namespace", "system.fs_types.cloneonarchive as cloneOnArchive"])
    .where("system.fs_instances.fs_object", "=", source)
    .execute();

  const copied: number[] = [];
  for (const inst of instances) {
    if (!filter(inst))
      continue;
    if (!getType(inst.namespace)) //TODO copy orphans too, HareScript did, but we can't describe their members
      continue;

    copied.push(inst.fsType);
    const type = whfsType(inst.namespace);
    await type.set(dest, await type.get(source), { ifReadOnly: "update", isVisibleEdit: false, workflow: options.workflow });
  }
  return copied;
}

/** Copy the instances that are managed by the workflow
 * @param source - Object to copy from
 * @param dest - Object to copy to
 * @param addWorkflowTypes - Types to copy even if they aren't marked as workflow instances (yet)
 * @param isFinal - True if dest is the live object, false if it's a draft or autosave
 */
async function copyWorkflowInstances(source: number, dest: number, addWorkflowTypes: number[], isFinal: boolean) {
  const copied = await copyInstances(source, dest, inst => inst.workflow || addWorkflowTypes.includes(inst.fsType), { workflow: !isFinal });

  //Create explicit empty instances as needed
  if (!isFinal)
    for (const typeId of addWorkflowTypes)
      if (!copied.includes(typeId)) {
        const type = getType(typeId);
        if (type)
          await whfsType(type.namespace).set(dest, {}, { ifReadOnly: "update", isVisibleEdit: false, workflow: true });
      }
}

/** Insert the object for a snapshot */
async function insertSnapshotObject({ id, parent, now, type, snapshotFor, modifiedBy, fields }: {
  id: number;
  parent: number;
  now: Date;
  type: number | null;
  snapshotFor: number;
  modifiedBy: number;
  fields: SnapshotFields;
}) {
  if (fields.data)
    await uploadBlob(fields.data);

  await db<PlatformDB>().insertInto("system.fs_objects").values({
    id,
    parent,
    name: id.toString(),
    creationdate: now,
    modificationdate: now,
    modifiedby: modifiedBy || null,
    title: fields.title,
    description: fields.description,
    keywords: fields.keywords,
    data: fields.data,
    scandata: fields.data ? fields.scandata : "",
    type: type || null,
    snapshotfor: snapshotFor,
    errordata: "",
    externallink: "",
    filelink: null,
    isfolder: false,
    firstpublishdate: defaultDateTime,
    contentmodificationdate: defaultDateTime,
    lastpublishdate: defaultDateTime,
    lastpublishsize: 0,
    lastpublishtime: 0,
    ordering: 0,
    published: 0,
    ispinned: false,
    isunlisted: false,
    indexdoc: null
  }).execute();
}

/** Create a snapshot of the current state of an object, including all instances that are cloned on archive
 * @returns The id of the snapshot
 */
async function createFullSnapshot(now: Date, baseObjectId: number, modifiedBy: number): Promise<number> {
  const objinfo = await db<PlatformDB>()
    .selectFrom("system.fs_objects")
    .select(["name", "type", "data", "scandata", "title", "description", "keywords"])
    .select(selectFSHighestParent().as("parentsite"))
    .where("id", "=", baseObjectId)
    .executeTakeFirstOrThrow();

  const destId = await nextVal("system.fs_objects.id");
  const parent = await ensureSnapshotsFolder(objinfo.parentsite);
  await insertSnapshotObject({ id: destId, parent, now, type: objinfo.type, snapshotFor: baseObjectId, modifiedBy, fields: objinfo });

  //We're building a full snapshot, so it should receive all instances that are cloned on archive
  await copyInstances(baseObjectId, destId, inst => inst.cloneOnArchive, { workflow: false });
  await whfsType(draftMetadataType).set(destId, { name: objinfo.name }, { ifReadOnly: "update" });

  whfsFinishHandler().objectCreate(null, parent, destId, false);
  return destId;
}

/** Record the current state of an object as the start of its history */
async function importCurrentState(baseObjectId: number) {
  const now = new Date;
  const destId = await createFullSnapshot(now, baseObjectId, 0);

  await db<PlatformDB>().insertInto("system.fs_history").values({
    fs_object: baseObjectId,
    type: whconstant_historytype_import,
    when: now,
    version: "1.0",
    snapshot: destId,
    user: null,
    userdata: "",
    currentname: "",
    currentparent: null
  }).execute();
}

/** Set or clear a flag in the published field of an object */
async function updatePublishedFlag(objectId: number, flag: number, set: boolean) {
  const cur = await db<PlatformDB>().selectFrom("system.fs_objects").select("published").where("id", "=", objectId).executeTakeFirst();
  if (!cur)
    return;
  const published = setFlagInPublished(cur.published, flag, set);
  if (published !== cur.published)
    await db<PlatformDB>().updateTable("system.fs_objects").set({ published }).where("id", "=", objectId).execute();
}

/** Reapply the 'is scheduled' bit (the clock icon) of an object */
async function updateScheduleBit(objectId: number) {
  const anyTasks = Boolean(await db<PlatformDB>().selectFrom("publisher.schedule").select("id").where("file", "=", objectId).limit(1).executeTakeFirst());
  await updatePublishedFlag(objectId, PublishedFlag_Scheduled, anyTasks);
}

/** Schedule a publish or depublish of a file (like AddScheduledWHFSTask in HareScript) */
async function addScheduledPublication(fileId: number, event: typeof whconstant_publisherschedule_publish | typeof whconstant_publisherschedule_depublish, when: Date, owner: number) {
  await db<PlatformDB>().insertInto("publisher.schedule").values({
    event,
    owner: owner || null,
    when,
    file: fileId,
    folder: null
  }).execute();

  // mark the file as having a schedule attached
  await updatePublishedFlag(fileId, PublishedFlag_Scheduled, true);
  await scheduleTimedTask("publisher:scheduledtasks", { when });
}

/** Manage the draft/autosave/publish workflow for an editor */
export class WorkflowManager {
  /// The original object, outside draft/autosave namespace
  #base: WHFSObject;
  #options: ResolvedWorkflowOptions;
  #user: WorkflowUser | null;
  #workflowTypes: CSPContentType[] = [];

  #history: HistoryEntry[] = [];
  /// Live object (may be a snapshot when viewing history)
  #liveObject = 0;
  #currentAutosaveVersion: HistoryEntry | null = null;
  #currentDraftVersion: HistoryEntry | null = null;
  #relevantCreatedVersion: HistoryEntry | null = null;
  #readOnly = false;
  #editable = false;
  #publishAt: Date | null = null;

  /** @internal Use openWorkflowManager */
  constructor(base: WHFSObject, options: ResolvedWorkflowOptions, user: WorkflowUser | null) {
    this.#base = base;
    this.#options = options;
    this.#user = user;
    this.#addTypes(options.workflowTypes);
  }

  /** The id of the object being managed */
  get id(): number {
    return this.#base.id;
  }

  #addTypes(types: string[]) {
    for (const type of types) {
      if (this.#workflowTypes.some(t => t.namespace === type || t.scopedtype === type))
        continue;

      const typeinfo = getType(type);
      if (!typeinfo)
        throw new Error(`Type '${type}' is not a known content type`);
      if (!typeinfo.cloneonarchive && !typeinfo.cloneoncopy)
        throw new Error(`Type '${type}' is not copyable and not a suitable workflow type`);
      if (!typeinfo.workflow)
        throw new Error(`Type '${type}' is not marked with ${typeinfo.siteprofile.endsWith(".xml") ? `workflow="true"` : `workflow: true`} in siteprofile ${typeinfo.siteprofile}`);

      this.#workflowTypes.push(typeinfo);
    }
  }

  #getWorkflowType(type: string) {
    return this.#workflowTypes.find(t => t.namespace === type || t.scopedtype === type)
      ?? throwError(`Type '${type}' is not setup to be tracked in the workflow`);
  }

  get #currentUser(): number {
    return this.#user?.authObjectId ?? 0;
  }

  #getUserDataForLogging(): string {
    const userdata = this.#user?.getUserDataForLogging();
    return userdata ? encodeHSON(userdata as Parameters<typeof encodeHSON>[0]) : "";
  }

  async #ensureMetadataUpToDate(forWriteAccess: boolean) {
    if (forWriteAccess && this.#options.readOnly)
      throw new Error("Workflowmanager is in read-only mode");

    await this.#base.refresh();

    //TODO skip if our cached info should be up to date.
    const fileReadOnly = this.#options.readOnly
      || isHistoricWHFSSpace(this.#base.whfsPath)
      || (!this.#options.assumeWriteAccess && (!this.#user || !await this.#user.hasFullAccess(this.#base.id)));

    this.#history = (await db<PlatformDB>()
      .selectFrom("system.fs_history")
      .select(["id", "snapshot", "type", "when", "user", "currentname"])
      .where("fs_object", "=", this.#base.id)
      .orderBy("when")
      .orderBy("id")
      .execute()).map(h => ({ id: h.id, snapshot: h.snapshot ?? 0, type: h.type, when: h.when, user: h.user ?? 0, currentName: h.currentname }));

    if (!this.#options.showVersion) {
      this.#liveObject = this.#base.id;
      this.#publishAt = await this.#getScheduledPublication();

      //TODO ReplaceWith tasks trigger autosaves without an owner/user. (see test-lifecycle). Should we optimize that path?
      const lastAutosave = this.#history.findLast(h => h.type === whconstant_historytype_autosave);
      //The last version superseding any autosave
      const lastCancelAutosave = this.#history.findLast(h => [whconstant_historytype_saved, whconstant_historytype_approved, whconstant_historytype_final, whconstant_historytype_abandoned_autosave, whconstant_historytype_abandoned_draft].includes(h.type));
      //The last version superseding any draft
      const lastDraftPublish = this.#history.findLast(h => [whconstant_historytype_saved, whconstant_historytype_approved, whconstant_historytype_final, whconstant_historytype_abandoned_draft].includes(h.type));

      //only take an autosave if it was created by the current user and is newer than the last draft or published version
      this.#currentAutosaveVersion = lastAutosave && lastAutosave.user === this.#currentUser && (!lastCancelAutosave || lastAutosave.when > lastCancelAutosave.when) ? lastAutosave : null;
      this.#currentDraftVersion = lastDraftPublish?.type === whconstant_historytype_saved ? lastDraftPublish : null;
      this.#relevantCreatedVersion = this.#history.length === 1 && this.#history[0].type === whconstant_historytype_created ? this.#history[0] : null;
    } else {
      const showVersion = this.#history.find(h => h.id === this.#options.showVersion);
      if (!showVersion)
        throw new Error("Specified version does not exist");

      this.#currentAutosaveVersion = null;
      if ([whconstant_historytype_final, whconstant_historytype_import].includes(showVersion.type)) {
        this.#liveObject = showVersion.snapshot;
        this.#currentDraftVersion = null;
        this.#relevantCreatedVersion = showVersion;
      } else {
        this.#liveObject = this.#base.id;
        this.#currentDraftVersion = showVersion;
        this.#relevantCreatedVersion = null;
      }
    }

    //a scheduled publish makes the document readonly until it is published
    this.#readOnly = fileReadOnly;
    this.#editable = !this.#readOnly && !this.#publishAt;
  }

  /** Get the moment of the first scheduled publication of an unpublished object */
  async #getScheduledPublication(): Promise<Date | null> {
    if (this.#base.isFile && this.#base.publish)
      return null;

    const task = await db<PlatformDB>()
      .selectFrom("publisher.schedule")
      .select("when")
      .where("file", "=", this.#base.id)
      .where("event", "=", whconstant_publisherschedule_publish)
      .orderBy("when")
      .limit(1)
      .executeTakeFirst();
    return task?.when ?? null;
  }

  #getAutosaveId() {
    return this.#currentAutosaveVersion?.snapshot || null;
  }

  #getDraftId() {
    return this.#currentDraftVersion?.snapshot || null;
  }

  /** @deprecated Use getCurrentStatus() */
  async isReadOnly(): Promise<boolean> {
    await this.#ensureMetadataUpToDate(false);
    return this.#readOnly || !this.#editable;
  }

  /** Get the explicit object for a specific version
   * @returns The id of the object, or null if this version doesn't exist
   */
  async getObjectIdForInspect(version: "live" | "draft" | "autosave"): Promise<number | null> {
    await this.#ensureMetadataUpToDate(false);
    switch (version) {
      case "live":
        return this.#liveObject;
      case "draft":
        return this.#getDraftId();
      case "autosave":
        return this.#getAutosaveId();
      default:
        throw new Error("Invalid version, must be one of 'live', 'draft' or 'autosave'");
    }
  }

  /** Get the object to use for a specific version. Mostly useful for a preview depending on the Save button that wants to show either draft or live, but not autosave - it would request getContentObject("draft")
   * @returns The id of the object
   */
  async getContentObject(version: "live" | "draft" | "autosave"): Promise<number> {
    await this.#ensureMetadataUpToDate(false);
    switch (version) {
      case "live":
        return this.#liveObject;
      case "draft":
        return this.#getDraftId() ?? this.#liveObject;
      case "autosave":
        return this.#getAutosaveId() ?? this.#getDraftId() ?? this.#liveObject;
      default:
        throw new Error("Invalid version, must be one of 'live', 'draft' or 'autosave'");
    }
  }

  /** Get the object to read the data of a workflow type from
   * @returns The id of the autosave or draft if its instance of the type is managed by the workflow, the live object otherwise
   */
  async getInstanceSource(type: string): Promise<number> {
    await this.#ensureMetadataUpToDate(false);
    const match = this.#getWorkflowType(type);
    const source = this.#getAutosaveId() ?? this.#getDraftId() ?? this.#liveObject;

    const inst = await db<PlatformDB>()
      .selectFrom("system.fs_instances")
      .select("workflow")
      .where("fs_object", "=", source)
      .where("fs_type", "=", match.id)
      .executeTakeFirst();
    return inst?.workflow ? source : this.#liveObject;
  }

  /** Get the data of a workflow type, from the autosave or draft if it has been edited there */
  async get<const Type extends keyof WHFSTypes>(type: Type): Promise<WHFSTypes[Type]["GetFormat"]> {
    return await whfsType(type).get(await this.getInstanceSource(type));
  }

  async #ensureStartOfHistory() {
    if (!this.#history.length) {
      await importCurrentState(this.#base.id); //Import the current final state
      await this.#ensureMetadataUpToDate(true);
    }
  }

  /** Get the fields of the version being edited (the autosave, draft or the live object) */
  async #getActiveFields() {
    const active = this.#currentAutosaveVersion ?? this.#currentDraftVersion ?? this.#relevantCreatedVersion;

    //Take the fields from the snapshot (or live version if this version has no snapshot)
    const fields = await db<PlatformDB>()
      .selectFrom("system.fs_objects")
      .select(["id", "name", "title", "keywords", "description", "data", "scandata", "isunlisted", "creationdate"])
      .where("id", "=", active?.snapshot || this.#base.id)
      .executeTakeFirstOrThrow();

    //But if a specific version is associated we can take the file name from there
    if (active)
      fields.name = active.currentName;
    return fields;
  }

  /** Make sure there is an autosave to edit
   * @returns The id of the autosave
   */
  async #ensureAutosave(): Promise<number> {
    await this.#ensureMetadataUpToDate(true);
    if (this.#currentAutosaveVersion)
      return this.#currentAutosaveVersion.snapshot;

    await this.#ensureStartOfHistory();

    const curVersion = await getLastSnapshotVersion(this.#base.id);
    const setVersion = `${curVersion.major}.${curVersion.minor}.${curVersion.patch + 1}`;

    //The autosave must be linked to the file we're editing, but we should grab instance data from the draft if it exists
    const fields = await this.#getActiveFields();
    const autosave = await this.#startWorkflowUpdate(this.#getDraftId() ?? this.#base.id, fields.name, fields, setVersion);

    await this.#ensureMetadataUpToDate(false);
    const created = this.#currentAutosaveVersion as HistoryEntry | null; //TS doesn't see that ensureMetadataUpToDate updated it
    if (created?.snapshot !== autosave)
      throw new Error("Failed to properly create an autosave object");
    return autosave;
  }

  /** Start a workflow update (create an autosave to have an object that can receive a RTD being updated)
   * @param sourceId - The ID of the object to copy the workflow instances from. Draft or final object id
   * @returns The id of the autosave
   */
  async #startWorkflowUpdate(sourceId: number, name: string, fields: SnapshotFields, setVersion: string): Promise<number> {
    // Set up the new object (the 'autosave', or at least it will be an autosave as soon as we start writing data from editdocument here)
    const now = new Date;
    const destId = await nextVal("system.fs_objects.id");
    const setParent = await ensureSnapshotsFolder(this.#base.parentSite);
    await insertSnapshotObject({
      id: destId,
      parent: setParent,
      now,
      type: getType(this.#base.type)?.id ?? null,
      snapshotFor: this.#base.id,
      modifiedBy: this.#currentUser,
      fields
    });

    await copyWorkflowInstances(sourceId, destId, this.#workflowTypes.map(t => t.id), false);

    await db<PlatformDB>().insertInto("system.fs_history").values({
      fs_object: this.#base.id,
      user: this.#currentUser || null,
      userdata: this.#getUserDataForLogging(),
      type: whconstant_historytype_autosave,
      when: now,
      snapshot: destId,
      currentname: name,
      currentparent: null,
      version: setVersion
    }).execute();

    if (name)
      await whfsType(draftMetadataType).set(destId, { name }, { ifReadOnly: "update", isVisibleEdit: false });

    // Fire events
    const handler = whfsFinishHandler();
    handler.objectHistoryChange(this.#base.parentSite, this.#base.parent, this.#base.id, this.#base.isFolder);
    handler.objectCreate(null, setParent, destId, false);
    return destId;
  }

  /** Get the autosave to update, creating it if needed
   * @returns The id of the autosave
   */
  async getWriteableAutosaveId(): Promise<number> {
    return await this.#ensureAutosave();
  }

  /** Prepare the update of a workflow type
   * @returns The id of the autosave to update
   */
  async prepareSetInstance(type: string): Promise<number> {
    this.#getWorkflowType(type);
    return await this.#ensureAutosave();
  }

  /** Update the data of a workflow type in the autosave */
  async set<const Type extends keyof WHFSTypes>(type: Type, data: WHFSTypes[Type]["SetFormat"]): Promise<void> {
    const id = await this.prepareSetInstance(type);
    //TODO workflow validation?
    await whfsType(type).set(id, data, { ifReadOnly: "update", workflow: true });
  }

  /** Get the metadata of the version being edited */
  async getMetadata(): Promise<WorkflowMetadata> {
    await this.#ensureMetadataUpToDate(false);
    const fields = await this.#getActiveFields();
    return {
      name: fields.name,
      title: fields.title,
      keywords: fields.keywords,
      description: fields.description,
      data: getFSObjectData({ ...fields, isfolder: false }),
      isUnlisted: fields.isunlisted
    };
  }

  /** Update the metadata of the autosave */
  async updateMetadata(updates: WorkflowMetadataUpdate): Promise<void> {
    const autosaveId = await this.#ensureAutosave();

    const now = new Date;
    await db<PlatformDB>()
      .updateTable("system.fs_history")
      .set({ when: now, ...(updates.name !== undefined ? { currentname: updates.name } : {}) })
      .where("id", "=", this.#currentAutosaveVersion!.id)
      .execute();

    const directUpdates = pick(updates, ["title", "description", "keywords", "data"]);
    if (Object.keys(directUpdates).length) {
      const autosave = await openFileOrFolder(autosaveId, { allowHistoric: true });
      if (autosave.isFile)
        await autosave.update({ ...directUpdates, modified: toInstant(now) });
      else
        await autosave.update({ ...pick(directUpdates, ["title", "description"]), modified: toInstant(now) });
    }
  }

  /** Get the status of the workflow */
  async getCurrentStatus(): Promise<WorkflowStatus> {
    await this.#ensureMetadataUpToDate(false);
    const draftOwnerAuthObject = this.#currentDraftVersion?.user ?? 0;
    return {
      autosaveMine: Boolean(this.#currentAutosaveVersion),
      autosaveSaved: this.#currentAutosaveVersion?.when ?? null,
      hasDraft: Boolean(this.#currentDraftVersion),
      draftSaved: this.#currentDraftVersion?.when ?? null,
      draftOwnerAuthObject,
      draftMine: Boolean(this.#user) && this.#currentUser === draftOwnerAuthObject,
      publishAt: this.#publishAt,
      readOnly: this.#readOnly,
      editable: this.#editable,
      publish: this.#base.isFile && this.#base.publish,
      showVersion: this.#options.showVersion
    };
  }

  /** Get information about the current draft
   * @returns The current draft, or null if there is none
   */
  async getCurrentDraft(): Promise<{ userAuthObject: number; draftSaved: Date; mine: boolean } | null> {
    await this.#ensureMetadataUpToDate(false);
    if (!this.#currentDraftVersion)
      return null;

    return {
      userAuthObject: this.#currentDraftVersion.user,
      draftSaved: this.#currentDraftVersion.when,
      mine: Boolean(this.#user) && this.#currentDraftVersion.user === this.#currentUser
    };
  }

  /** Get information about the autosave of the current user that can be resumed
   * @returns The autosave, or null if there is none
   */
  async getResumableAutosave(): Promise<{ saved: Date } | null> {
    await this.#ensureMetadataUpToDate(false);
    return this.#currentAutosaveVersion ? { saved: this.#currentAutosaveVersion.when } : null;
  }

  async #discardAutosavedChanges(revertDraft: boolean) {
    await this.#ensureMetadataUpToDate(true);
    if ((this.#currentDraftVersion && revertDraft) || this.#currentAutosaveVersion) { //do we have something to discard?
      await db<PlatformDB>().insertInto("system.fs_history").values({
        fs_object: this.#base.id,
        user: this.#currentUser || null,
        userdata: this.#getUserDataForLogging(),
        type: revertDraft ? whconstant_historytype_abandoned_draft : whconstant_historytype_abandoned_autosave,
        when: new Date,
        snapshot: null,
        currentname: "",
        currentparent: null,
        version: ""
      }).execute();
    }

    // Fire events
    const handler = whfsFinishHandler();
    handler.objectHistoryChange(this.#base.parentSite, this.#base.parent, this.#base.id, this.#base.isFolder);

    if (this.#currentDraftVersion && revertDraft) {
      await updatePublishedFlag(this.#base.id, PublishedFlag_HasPublicDraft, false);
      handler.objectUpdate(this.#base.parentSite, this.#base.parent, this.#base.id, this.#base.isFolder);
    }

    await this.#ensureMetadataUpToDate(false);
  }

  /** Discard the autosave of the current user */
  async discardAutosavedChanges(): Promise<void> {
    await this.#discardAutosavedChanges(false);
  }

  /** Discard the autosave of the current user and the current draft */
  async discardDraftAndAutosavedChanges(): Promise<void> {
    await this.#discardAutosavedChanges(true);
  }

  /** Get the metadata of the autosave or draft if any, or of the live object */
  async getObjectMetadata(): Promise<{ name: string; title: string; keywords: string; description: string }> {
    await this.#ensureMetadataUpToDate(false);
    const sourceId = this.#getAutosaveId() ?? this.#getDraftId();
    const source = sourceId ? await openFileOrFolder(sourceId, { allowHistoric: true }) : this.#base;
    return {
      name: source.name,
      title: source.title,
      keywords: source.isFile ? source.keywords : "",
      description: source.description
    };
  }

  /** True if the name is explicitly set and should no longer follow the SEO-ified title. This is false until the document has been published (ie its URL has been potentially visible) */
  async isNameExplicit(): Promise<boolean> {
    if (this.#base.isFile && this.#base.publish)
      return true;
    return Boolean(await db<PlatformDB>().selectFrom("publisher.urlhistory").select("id").where("fsobject", "=", this.#base.id).limit(1).executeTakeFirst());
  }

  /** Check whether the current user has an autosave */
  async haveAutosavedChanges(): Promise<boolean> {
    await this.#ensureMetadataUpToDate(false);
    return Boolean(this.#currentAutosaveVersion);
  }

  /** Check whether there is a draft or autosave (ie 'there may be something to revert') */
  async haveDraftOrAutosavedChanges(): Promise<boolean> {
    await this.#ensureMetadataUpToDate(false);
    return Boolean(this.#currentAutosaveVersion || this.#currentDraftVersion);
  }

  /** Save the autosave as a draft, or finalize the current version */
  async save(options?: WorkflowSaveOptions): Promise<void> {
    if (options?.publishAt === null)
      throw new Error("Cannot set publishAt to null, use 'publish: false' instead");
    if (!options?.finalize && (options?.publishAt !== undefined || options?.endAt !== undefined || options?.publish !== undefined))
      throw new Error("Changing/scheduling a publish or depublish requires finalizing the document");
    if (options?.publish !== undefined && options?.publishAt !== undefined)
      throw new Error("Cannot set both publish and publishAt");

    await this.#ensureMetadataUpToDate(true);
    await this.#ensureStartOfHistory(); //create an import if needed

    if (!options?.finalize) {
      if (!this.#currentAutosaveVersion)
        return; //nothing to save

      await this.#saveAsNewPublicDraft();
      await this.#ensureMetadataUpToDate(false);
      return;
    }

    let publish = options.publish;
    if (publish !== undefined || options.publishAt !== undefined) {
      await db<PlatformDB>().deleteFrom("publisher.schedule").where("file", "=", this.#base.id).where("event", "=", whconstant_publisherschedule_publish).execute();
      if (options.publishAt !== undefined) {
        publish = false;
        await addScheduledPublication(this.#base.id, whconstant_publisherschedule_publish, toDate(options.publishAt), this.#currentUser);
      }
    }

    if (options.endAt !== undefined) {
      await db<PlatformDB>().deleteFrom("publisher.schedule").where("file", "=", this.#base.id).where("event", "=", whconstant_publisherschedule_depublish).execute();
      if (options.endAt)
        await addScheduledPublication(this.#base.id, whconstant_publisherschedule_depublish, toDate(options.endAt), this.#currentUser);
    }

    //revalidate the scheduled flag bit, this will ensure the bit is cleared if our deletes above did work
    const { published } = await db<PlatformDB>().selectFrom("system.fs_objects").select("published").where("id", "=", this.#base.id).executeTakeFirstOrThrow();
    if (testFlagFromPublished(published, PublishedFlag_Scheduled))
      await updateScheduleBit(this.#base.id);

    //If no autosave/draft present *AND* history already ends with a 'final', no need to add an entry
    if (!this.#currentAutosaveVersion && !this.#currentDraftVersion) {
      if (this.#history.at(-1)?.type === whconstant_historytype_final) {
        if (publish !== undefined) //we only need to update publish then, but just toggling that doesn't create additional history
          await this.#updateBase({ publish });
        return;
      }
      //Create an autosave to finalize. Bit redundant DB work but allows us to use the saveAsFinal code (which needs an autosave or draft)
      await this.#ensureAutosave();
    }

    await this.#saveAsFinal(publish);
    await this.#ensureMetadataUpToDate(false);
  }

  /** Suggest a SEO friendly name for the object based on a title (like SuggestSeoNameFromTitle in HareScript) */
  async #suggestSeoNameFromTitle(title: string): Promise<string> {
    const filetype = getType(this.#base.type)?.filetype;
    const extension = !filetype || filetype.ispublishedassubdir ? "" : filetype.extensions[0] ?? "";
    const suggestion = (slugify(limitUTF8Length(title, 200)) ?? "unknown") + extension;
    const parent = await openFolder(this.#base.parent, { allowRoot: true });
    return await parent.generateName(suggestion, { ignoreObject: this.#base.id });
  }

  /** Update the live object. Rereads it first, as its published flags may have been changed by direct updates */
  async #updateBase(metadata: { title?: string; description?: string; keywords?: string; data?: ResourceDescriptor | null; name?: string; publish?: boolean; modified?: Temporal.Instant }) {
    await this.#base.refresh();
    if (this.#base.isFile)
      await this.#base.update(metadata);
    else
      await this.#base.update(pick(metadata, ["title", "description", "name", "modified"]));
  }

  /** Finish an autosave - move it to a snapshot and patch its history
   * @returns The id of the history entry
   */
  async #finishAutosave(now: Date, saveType: number, setName: string, setVersion: string): Promise<number> {
    //We're cleaning this.#currentAutosaveVersion by definition
    const autosave = this.#currentAutosaveVersion ?? throwError("No autosave to finish");
    const setParent = await ensureSnapshotsFolder(this.#base.parentSite);

    await db<PlatformDB>().updateTable("system.fs_objects").set({ modificationdate: now }).where("id", "=", autosave.snapshot).execute();

    //Patch the existing autosave entry. The autosave will remain the associated snapshot
    await db<PlatformDB>()
      .updateTable("system.fs_history")
      .set({ when: now, type: saveType, version: setVersion, currentname: setName || autosave.currentName })
      .where("id", "=", autosave.id)
      .execute();

    // Fire events
    const handler = whfsFinishHandler();
    handler.objectUpdate(null, setParent, autosave.snapshot, false);
    handler.objectHistoryChange(this.#base.parentSite, this.#base.parent, this.#base.id, this.#base.isFolder);
    return autosave.id;
  }

  /** Save the autosave as a new public draft */
  async #saveAsNewPublicDraft() {
    const now = new Date;
    const autosave = this.#currentAutosaveVersion ?? throwError("No autosave to save");

    //Get next version#
    const curVersion = await getLastSnapshotVersion(this.#base.id);
    const setVersion = `${curVersion.major}.${curVersion.minor + 1}`;

    //Move our version to the draft folder
    await this.#finishAutosave(now, whconstant_historytype_saved, "", setVersion);

    /* When saving a draft that has never been explicitly named, its name should follow the slugified title, just like the editdoc interface will show as placeholder
       As soon as an explicit name has been given, we'll rename the draft to that the first time (but what if you picked a dupe? where exactly will editdoc warn ?)
       Once a file has been published for the first time, we should stop applying the draft name to the fsobject
    */
    if (!await this.isNameExplicit()) { //then we still want filemanager to follow temporary titles for clarity
      const meta = await db<PlatformDB>().selectFrom("system.fs_objects").select("title").where("id", "=", autosave.snapshot).executeTakeFirst();
      if (meta?.title)
        await this.#updateBase({
          title: meta.title,
          name: autosave.currentName || await this.#suggestSeoNameFromTitle(meta.title)
        });
    }

    //Set draft flag
    await updatePublishedFlag(this.#base.id, PublishedFlag_HasPublicDraft, true);

    // Fire events
    whfsFinishHandler().objectUpdate(this.#base.parentSite, this.#base.parent, this.#base.id, this.#base.isFolder);
  }

  /** Save the current version (autosave or draft) as the final version */
  async #saveAsFinal(publish: boolean | undefined) {
    const now = new Date;

    //Update version info
    const curVersion = await getLastSnapshotVersion(this.#base.id);
    const setVersion = `${curVersion.major + 1}.0`;

    const baseVersion = this.#currentAutosaveVersion ?? this.#currentDraftVersion ?? throwError("No autosave or draft to finalize");
    const sourceData = await db<PlatformDB>()
      .selectFrom("system.fs_objects")
      .select(["id", "name", "creationdate", "data", "scandata", "title", "description", "keywords"])
      .where("id", "=", baseVersion.snapshot)
      .executeTakeFirstOrThrow();

    //take the version suggested name first
    let setName = baseVersion.currentName;
    if (!setName) {
      //There is no name yet. Have we ever been published?
      if (await this.isNameExplicit())
        setName = this.#base.name;
      else if (sourceData.title)
        setName = await this.#suggestSeoNameFromTitle(sourceData.title);
      else
        setName = this.#base.name;
    }

    let finalHistoryEntry: number;
    if (this.#currentAutosaveVersion) {
      //We have an autosave that didn't make it into a draft. Avoid seemingly double version entries (an unrequested save and the explicit finalization) and reuse the autosave
      finalHistoryEntry = await this.#finishAutosave(now, whconstant_historytype_final, setName, setVersion);
    } else {
      //We have a draft (explicitly saved) so we'll add a new history entry
      finalHistoryEntry = (await db<PlatformDB>().insertInto("system.fs_history").values({
        fs_object: this.#base.id,
        user: this.#currentUser || null,
        userdata: this.#getUserDataForLogging(),
        type: whconstant_historytype_final,
        when: now,
        version: setVersion,
        snapshot: baseVersion.snapshot,
        currentname: setName,
        currentparent: null
      }).returning("id").executeTakeFirstOrThrow()).id;
    }

    //Copy managed data from the draft to the final
    await copyWorkflowInstances(baseVersion.snapshot, this.#base.id, [], true);

    //And reapply managed fields
    await this.#updateBase({
      title: sourceData.title,
      description: sourceData.description,
      keywords: sourceData.keywords,
      data: getFSObjectData({ ...sourceData, isfolder: false }),
      modified: toInstant(now),
      name: setName,
      //FIXME what if file is not publishable? test workflow against those too that publish is ignored
      ...(publish !== undefined ? { publish } : {})
    });

    // Duplicate the final as a snapshot
    const finalSnapshot = await createFullSnapshot(now, this.#base.id, this.#currentUser);
    await db<PlatformDB>().updateTable("system.fs_history").set({ snapshot: finalSnapshot }).where("id", "=", finalHistoryEntry).execute();

    //Clear draft flag
    await updatePublishedFlag(this.#base.id, PublishedFlag_HasPublicDraft, false);

    // Fire events
    whfsFinishHandler().objectHistoryChange(this.#base.parentSite, this.#base.parent, this.#base.id, this.#base.isFolder);
  }
}

/** @internal Open a workflow manager for a user that has already been resolved (eg. by HareScript) */
export async function __openWorkflowManager(objectId: number, options: Partial<ResolvedWorkflowOptions>, user: WorkflowUser | null): Promise<WorkflowManager> {
  //TODO Or handle this as part of state requests
  const base = await openFileOrFolder(objectId, { allowMissing: true, allowHistoric: true });
  if (!base)
    throw new Error(`No such object: ${objectId}`);

  return new WorkflowManager(base, {
    workflowTypes: options.workflowTypes ?? [],
    assumeWriteAccess: options.assumeWriteAccess ?? false,
    readOnly: Boolean(options.readOnly || options.showVersion),
    showVersion: options.showVersion ?? 0
  }, user);
}

/** Open a workflow manager to manage the drafts, autosaves and publication of an object
 * @param objectId - The object to manage
 * @param options - Options
 */
export async function openWorkflowManager(objectId: number, options?: WorkflowOptions): Promise<WorkflowManager> {
  let user: WorkflowUser | null = null;
  if (options?.user) {
    const auth = options.user;
    const authObjectId = await __getAuthObjectId(auth) ?? 0;
    user = {
      authObjectId,
      getUserDataForLogging: () => ({ authobjectid: authObjectId, when: new Date }),
      hasFullAccess: (id: number) => auth.hasRightOn("system:fs_fullaccess", id)
    };
  }
  return await __openWorkflowManager(objectId, options ?? {}, user);
}

/** @deprecated Use WorkflowManager */
export type WorkFlowManager = WorkflowManager;
