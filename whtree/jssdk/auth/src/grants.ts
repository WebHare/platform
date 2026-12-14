/* Granting and revoking rights and roles. Ported from RightsUserObject::UpdateGrant and UpdateRoleGrant in
   mod::system/lib/internal/rightsmgmt.whlib, which now invoke these functions using CallJS with sharetransaction */

import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import { encodeHSON, type IPCMarshallableRecord } from "@webhare/hscompat/src/hson";
import type { ModuleQualifiedName } from "@webhare/services/src/naming";
import { broadcastOnCommit, db, isWorkOpen } from "@webhare/whdb";
import { __getAuthorizationInterfaceForUser, describeChain, type WRDEntityAuthorization } from "./userrights";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RightsDB = any;

const authobjectTypeRole = 3;

export type GrantAction = "grant" | "update" | "revoke";

/** The user granting or revoking a right or role */
export interface Grantor {
  /** Authobject of the granting user */
  authObjectId: number;
  /** Data describing the granting user, stored with the grant. Defaults to its authobject and the current time */
  userDataForLogging?: IPCMarshallableRecord;
}

export interface UpdateGrantOptions {
  /** Skip the check whether the grantor may grant the right if the grantor grants it to itself */
  allowSelfAssignment?: boolean;
  /** Whether the grantee may grant the right to others. If not set, a new grant doesn't get it and an existing grant keeps its setting */
  withGrantOption?: boolean;
  /** Comment for the grant. If not set, a new grant has no comment and an existing grant keeps its comment */
  comment?: string;
}

export interface UpdateRoleGrantOptions {
  /** Comment for the grant. If not set, a new grant has no comment and an existing grant keeps its comment */
  comment?: string;
}

function validateAction(action: string): asserts action is GrantAction {
  if (!["grant", "update", "revoke"].includes(action))
    throw new Error(`The action must be one of 'grant', 'update' or 'revoke', not '${action}'`);
  if (!isWorkOpen())
    throw new Error("This operation requires an explicitly opened transaction");
}

async function describeAuthObject(authObjectId: number) {
  const name = (await db<PlatformDB>().selectFrom("system.authobjects").where("id", "=", authObjectId).select("name").executeTakeFirst())?.name ?? "";
  return `#${authObjectId} (${name})`;
}

function getGrantorData(grantor: Grantor): string {
  return encodeHSON(grantor.userDataForLogging ?? { authobjectid: grantor.authObjectId, when: new Date });
}

/** Grant, update or revoke a right of a user or role.
 * @param grantor - The user granting the right. Throws if the grantor may not grant the right
 * @param action - grant, update or revoke. update and revoke do nothing if the right hasn't been granted
 * @param right - Right to grant, eg. `system:sysop`
 * @param object - Object to grant the right on, `null` for all objects. Must be `null` for global rights
 * @param grantee - Authobject of the user or role to grant the right to
 * @param options - Options
 */
export async function updateGrant(grantor: Grantor, action: GrantAction, right: string, object: number | null, grantee: number, options: UpdateGrantOptions = {}): Promise<void> {
  validateAction(action);
  if (object === 0)
    throw new Error("Cannot grant rights on object 0 - pass 'null' instead");

  right = right.toLowerCase();
  if (!getExtractedConfig("userrights").rights.some(r => r.name === right))
    throw new Error(`Right '${right}' does not exist or its module isn't initialized yet`);

  const rightName = right as ModuleQualifiedName;
  const { chain, rightsTable } = await describeChain(rightName);
  const rightId = chain[0].databaseId;
  const isObjectRight = Boolean(chain[0].target);
  if (!rightId || (isObjectRight && !rightsTable))
    throw new Error(`Right '${right}' does not exist or its module isn't initialized yet`);

  // Check if the grantor has enough rights to grant this right
  if (!(options.allowSelfAssignment && grantor.authObjectId === grantee)) {
    const auth = __getAuthorizationInterfaceForUser(grantor.authObjectId);
    const hasRight = (withGrantOption: boolean) => (auth as WRDEntityAuthorization)["executeHasRight"](rightName, isObjectRight ? "target" : "global", isObjectRight ? object ?? "all" : "any", { withGrantOption });
    if (!await hasRight(true)) {
      const lacksGrant = await hasRight(false);
      throw new Error(`Grantor '${await describeAuthObject(grantor.authObjectId)}' lacks ${lacksGrant ? "the right to grant the right" : "the right"} '${right}'${object ? ` on #${object}` : ""}`);
    }
  }

  if (!isObjectRight && object)
    throw new Error(`Right '${right}' does not apply to specific objects`);
  if (!grantee)
    throw new Error("Invalid grantee");

  // Look up any existing grants. Ordered like HareScript's GetSpecificGrantDataFor, as we keep the first one
  const table: string = isObjectRight ? rightsTable! : "system_rights.global_rights";
  const grants: Array<{ id: number; comment: string; withgrantoption: boolean }> = await db<RightsDB>()
    .selectFrom(table)
    .select(["id", "comment", "withgrantoption"])
    .where("grantee", "=", grantee)
    .where("right", "=", rightId)
    .where("object", object ? "=" : "is", object)
    .orderBy("withgrantoption")
    .orderBy("id")
    .execute();

  if (!grants.length && action !== "grant") //nothing to update or revoke. we never threw on a non-existing revoke so we don't on an update either
    return;

  broadcastOnCommit("system:rights.change"); //we don't worry yet about the no-op update case

  if (!grants.length) {
    await db<RightsDB>().insertInto(table).values({
      grantee,
      grantor: grantor.authObjectId,
      object,
      right: rightId,
      creationdate: new Date,
      withgrantoption: options.withGrantOption ?? false,
      comment: options.comment ?? "",
      grantordata: getGrantorData(grantor)
    }).execute();
    return;
  }

  if (action === "revoke") {
    await db<RightsDB>().deleteFrom(table).where("id", "in", grants.map(g => g.id)).execute();
    return;
  }

  // We're granting an existing right or explicitly updating it. Remove superfluous grants
  if (grants.length > 1)
    await db<RightsDB>().deleteFrom(table).where("id", "in", grants.slice(1).map(g => g.id)).execute();

  const update: { comment?: string; withgrantoption?: boolean; grantordata?: string } = {};
  if (options.comment !== undefined && options.comment !== grants[0].comment)
    update.comment = options.comment;
  if (options.withGrantOption !== undefined && options.withGrantOption !== grants[0].withgrantoption) {
    update.withgrantoption = options.withGrantOption;
    if (options.withGrantOption) //setting the grant option? then you 'own' this right now!
      update.grantordata = getGrantorData(grantor);
  }

  if (Object.keys(update).length)
    await db<RightsDB>().updateTable(table).set(update).where("id", "=", grants[0].id).execute();
}

/** Grant, update or revoke a role.
 * @param grantor - The user granting the role. Throws if the grantor doesn't have system:manageroles on the role
 * @param action - grant, update or revoke. update and revoke do nothing if the role hasn't been granted
 * @param roleId - Authobject of the role to grant
 * @param grantee - Authobject of the user to grant the role to
 * @param options - Options
 */
export async function updateRoleGrant(grantor: Grantor, action: GrantAction, roleId: number, grantee: number, options: UpdateRoleGrantOptions = {}): Promise<void> {
  validateAction(action);

  const role = await db<PlatformDB>().selectFrom("system.authobjects").where("id", "=", roleId).where("type", "=", authobjectTypeRole).select("name").executeTakeFirst();
  if (!role)
    throw new Error(`The role to grant (#${roleId}) does not exist`);

  if (!await __getAuthorizationInterfaceForUser(grantor.authObjectId).hasRightOn("system:manageroles", roleId))
    throw new Error(`Grantor '${await describeAuthObject(grantor.authObjectId)}' does not have enough rights to grant the role #${roleId} ('${role.name}')`);

  if (!grantee)
    throw new Error("Invalid grantee");

  const grants = await db<PlatformDB>().selectFrom("system.rolegrants").select(["id", "comment"]).where("grantee", "=", grantee).where("role", "=", roleId).orderBy("id").execute();
  if (!grants.length && action !== "grant") //nothing to update or revoke
    return;

  broadcastOnCommit("system:rights.change"); //we don't worry yet about the no-op update case

  if (!grants.length) {
    await db<PlatformDB>().insertInto("system.rolegrants").values({
      role: roleId,
      grantee,
      creationdate: new Date,
      grantor: grantor.authObjectId,
      comment: options.comment ?? "",
      grantordata: getGrantorData(grantor)
    }).execute();
    return;
  }

  if (action === "revoke") {
    await db<PlatformDB>().deleteFrom("system.rolegrants").where("id", "in", grants.map(g => g.id)).execute();
    return;
  }

  // We're granting an already granted role or explicitly updating it. Remove superfluous grants
  if (grants.length > 1)
    await db<PlatformDB>().deleteFrom("system.rolegrants").where("id", "in", grants.slice(1).map(g => g.id)).execute();

  if (options.comment !== undefined && options.comment !== grants[0].comment)
    await db<PlatformDB>().updateTable("system.rolegrants").set({ comment: options.comment }).where("id", "=", grants[0].id).execute();
}
