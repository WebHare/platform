import { getTypedArray, HareScriptType } from "@webhare/hscompat/src/hson";
import { emplace } from "@webhare/std";
import { type FinishHandler, broadcastOnCommit } from "@webhare/whdb";
import { finishHandlerFactory, type SharedTransactionHost } from "@webhare/whdb/src/impl";


class WRDFinishHandler implements FinishHandler {
  linkCheckedSettings = new Set<number>;
  /// Map from wrdschema id to changeset id
  autoChangeSets = new Map<number, number>;
  typeChanges = new Map<number, {
    type: number;
    created?: Set<number>;
    updated?: Set<number>;
    deleted?: Set<number>;
    num: number;
    allinvalidated?: boolean;
  }>;
  schemaChanges = new Map<number, {
    metadata?: boolean;
    name?: boolean;
  }>;

  onBeforeCommit() {
    this.autoChangeSets.clear();

    // schedule the broadcasts to take place before the commit handlers
    for (const typeRec of this.typeChanges.values()) {
      broadcastOnCommit(`wrd:type.${typeRec.type}.change`, {
        allinvalidated: typeRec.allinvalidated || false,
        created: getTypedArray(HareScriptType.IntegerArray, typeRec.allinvalidated ? [] : [...typeRec.created || []].sort()),
        updated: getTypedArray(HareScriptType.IntegerArray, typeRec.allinvalidated ? [] : [...typeRec.updated || []].sort()),
        deleted: getTypedArray(HareScriptType.IntegerArray, typeRec.allinvalidated ? [] : [...typeRec.deleted || []].sort()),
      });
    }

    let anyListChange = false;
    for (const [id, changes] of this.schemaChanges) {
      if (changes.metadata)
        broadcastOnCommit(`wrd:schema.${id}.change`, { metadatachanged: true });
      if (changes.name)
        anyListChange = true;
    }
    if (anyListChange)
      broadcastOnCommit(`wrd:schema.list`);
  }

  getTypeRecord(wrdTypeId: number) {
    let typeRec = this.typeChanges.get(wrdTypeId);
    if (!typeRec) {
      typeRec = {
        type: wrdTypeId,
        num: 0,
      };
      this.typeChanges.set(wrdTypeId, typeRec);
    }
    return typeRec;
  }

  entityChange(wrdSchemaId: number, wrdTypeId: number, entityId: number, type: "created" | "updated" | "deleted") {
    const typeRec = this.getTypeRecord(wrdTypeId);
    if (typeRec.allinvalidated)
      return;

    if (++typeRec.num > 500) {
      typeRec.allinvalidated = true;
      return;
    }

    (typeRec[type] ??= new Set).add(entityId);
  }

  schemaNameChanged(wrdSchemaId: number) {
    const changes = emplace(this.schemaChanges, wrdSchemaId, { insert: () => ({}) });
    changes.metadata = true;
    changes.name = true;
  }

  schemaMetadataChanged(wrdSchemaId: number) {
    const changes = emplace(this.schemaChanges, wrdSchemaId, { insert: () => ({}) });
    changes.metadata = true;
  }

  entityCreated(wrdSchemaId: number, wrdTypeId: number, entityId: number): void {
    this.entityChange(wrdSchemaId, wrdTypeId, entityId, "created");
  }

  entityUpdated(wrdSchemaId: number, wrdTypeId: number, entityId: number): void {
    this.entityChange(wrdSchemaId, wrdTypeId, entityId, "updated");
  }

  entityDeleted(wrdSchemaId: number, wrdTypeId: number, entityId: number): void {
    this.entityChange(wrdSchemaId, wrdTypeId, entityId, "deleted");
  }

  addLinkCheckedSettings(settingids: number[]): void {
    for (const id of settingids)
      this.linkCheckedSettings.add(id);
  }

  getAutoChangeSet(wrdSchemaId: number): number | null {
    return this.autoChangeSets.get(wrdSchemaId) ?? null;
  }

  setAutoChangeSet(wrdSchemaId: number, changeSetId: number): void {
    this.autoChangeSets.set(wrdSchemaId, changeSetId);
  }
}

/** Passes the WRD changes made in work shared by a native HareScript caller (CallJS with sharetransaction) on to the
 * caller's WRD commit handler (GetWRDCommitHandler), which broadcasts them when the caller commits. Keep its methods in
 * sync with the notification methods of WRDFinishHandler: callers can use either.
 */
class HostWRDFinishHandler {
  #host: SharedTransactionHost;
  /** Automatic changesets known to the host. The host only resets them when it commits, after we stopped sharing its work */
  #autoChangeSets = new Map<number, number>();

  constructor(host: SharedTransactionHost) {
    this.#host = host;
  }

  #call(method: string, ...args: unknown[]) {
    return this.#host.callFinishHandler("wrd", method, args); //the host waits for the call before the shared work ends
  }

  schemaNameChanged(wrdSchemaId: number) {
    void this.#call("SchemaNameChanged", wrdSchemaId);
  }
  schemaMetadataChanged(wrdSchemaId: number) {
    void this.#call("MetadataChanged", wrdSchemaId);
  }
  entityCreated(wrdSchemaId: number, wrdTypeId: number, entityId: number): void {
    void this.#call("EntityCreated", wrdSchemaId, wrdTypeId, entityId);
  }
  entityUpdated(wrdSchemaId: number, wrdTypeId: number, entityId: number): void {
    void this.#call("EntityUpdated", wrdSchemaId, wrdTypeId, entityId);
  }
  entityDeleted(wrdSchemaId: number, wrdTypeId: number, entityId: number): void {
    void this.#call("EntityDeleted", wrdSchemaId, wrdTypeId, entityId);
  }
  addLinkCheckedSettings(settingids: number[]): void {
    void this.#call("AddLinkCheckedSettings", settingids);
  }
  async getAutoChangeSet(wrdSchemaId: number): Promise<number | null> {
    let changeSetId = this.#autoChangeSets.get(wrdSchemaId);
    if (!changeSetId) {
      changeSetId = await this.#call("GetAutoChangeset", wrdSchemaId) as number;
      if (changeSetId)
        this.#autoChangeSets.set(wrdSchemaId, changeSetId);
    }
    return changeSetId || null;
  }
  setAutoChangeSet(wrdSchemaId: number, changeSetId: number): void {
    this.#autoChangeSets.set(wrdSchemaId, changeSetId);
    void this.#call("SetAutoChangeset", wrdSchemaId, changeSetId);
  }
}

export const wrdFinishHandler = finishHandlerFactory(WRDFinishHandler, { forwardToHost: host => new HostWRDFinishHandler(host) });
