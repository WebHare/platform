import { getTypedArray, HareScriptType } from "@webhare/hscompat/src/hson";
import { emplace } from "@webhare/std";
import { type FinishHandler, broadcastOnCommit } from "@webhare/whdb";
import { finishHandlerFactory } from "@webhare/whdb/src/impl";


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

  entityInvalidateAll(wrdSchemaId: number, wrdTypeId: number): void {
    this.getTypeRecord(wrdTypeId).allinvalidated = true;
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

export const wrdFinishHandler = finishHandlerFactory(WRDFinishHandler);

/** Methods HareScript's GetWRDCommitHandler() forwards to us when native HareScript runs its work in JavaScript */
const hsForwardedMethods = [
  "entityCreated", "entityUpdated", "entityDeleted", "entityInvalidateAll", "schemaMetadataChanged", "schemaNameChanged", "getAutoChangeSet",
  "setAutoChangeSet"
] as const satisfies Array<keyof WRDFinishHandler>;

/** Invoke a method of the WRD finish handler of the current work for HareScript (after BeginWork([ js := TRUE ]))
    @private */
export function __callWRDFinishHandlerForHS(method: string, args: unknown[]): number {
  if (!(hsForwardedMethods as readonly string[]).includes(method))
    throw new Error(`Method '${method}' of the WRD finish handler cannot be invoked from HareScript`);

  const handler = wrdFinishHandler();
  //HareScript expects an INTEGER from getAutoChangeSet, and ignores the result of the other methods
  return (handler[method as typeof hsForwardedMethods[number]] as (...params: unknown[]) => number | null | void).apply(handler, args) ?? 0;
}
