import type { PlatformDB } from "@mod-platform/generated/db/platform";
import type { SchemaTypeDefinition } from "@webhare/wrd/src/types";
import { lookupCountryInfo } from "@webhare/geoip";
import { broadcastOnCommit, db, onFinishWork, type Insertable, type Selectable } from "@webhare/whdb/src/impl";
import { describeEntity, WRDSchema, type WRDSchemaType } from "@webhare/wrd";
import { getAuthSettings } from "./support";
import { convertFlexibleInstantToDate, getUTF8Length, limitUTF8Length, omit, stringify, type FlexibleInstant } from "@webhare/std";
import { log } from "@webhare/services";
import type { AuthEventData } from "@webhare/auth";
import type { AuthAuditContext } from "./audit-context";
import { decodeHSONorJSONRecord } from "@webhare/hscompat";

export { getAuditContext, updateAuditContext, type AuthAuditContext } from "./audit-context";

export type AuthAuditEvent<Type extends keyof AuthEventData> = AuthAuditContext & {
  /** Entity affected by this event. Can be null for unknown accounts (eg. unknown login name) */
  entity: number | null;
  /** Login name of the entity affected by this event. If not set it will be looked up */
  entityLogin?: string;
  /** Event type */
  type: Type;
} &
  (
    AuthEventData[Type] extends unknown[] ? unknown :
    AuthEventData[Type] extends object
    ? {
      /** Additional data/message */
      data: AuthEventData[Type];
    }
    : unknown
  );

export type SelectedAuditEvent<Type extends keyof AuthEventData> = AuthAuditEvent<Type> & {
  /** When the event was generated */
  creationDate: Temporal.Instant;
};

async function describeActingEntity(user: number, requireAuthInfo: boolean) {
  const actor = await describeEntity(user);
  if (!actor)
    throw new Error(`Actor #${user} not found`);

  const actorSchema = new WRDSchema(actor.schema);
  const authsettings = await getAuthSettings(actorSchema);
  let actorInfo;

  if (authsettings?.accountType && authsettings.loginAttribute)
    actorInfo = await actorSchema.getFields(authsettings.accountType, user, { login: authsettings.loginAttribute }, { historyMode: requireAuthInfo ? "now" : "all", allowMissing: true });
  if (!actorInfo && requireAuthInfo)
    throw new Error(`Actor ${user}'s schema does not have authentication settings`);

  return {
    wrdSchema: actor.schema,
    login: actorInfo?.login || ""
  };
}

async function unmapAuthEvent<Type extends keyof AuthEventData>(event: Selectable<PlatformDB, "wrd.auditevents">): Promise<SelectedAuditEvent<Type>> {
  return {
    creationDate: event.creationdate.toTemporalInstant(),
    entity: event.entity,
    entityLogin: event.login || undefined,
    type: event.type as Type,
    clientIp: event.ip || undefined,
    browserTriplet: event.browsertriplet || undefined,
    impersonatedBy: event.impersonator_entity || null,
    impersonatedByLogin: event.impersonator_login || undefined,
    actionBy: event.byentity || null,
    actionByLogin: event.bylogin || undefined,
    country: event.country || undefined,
    data: decodeHSONorJSONRecord(event.data, { typed: true }) as AuthEventData[Type]
  };
}

/** Get audit events in a WRD Schema */
export async function getAuditEvents<S extends SchemaTypeDefinition, Type extends keyof AuthEventData>(
  w: WRDSchemaType<S>,
  filter?: {
    type?: string;
    since?: FlexibleInstant;
    until?: FlexibleInstant;
    user?: number;
    /** Get the most recent N events */
    limit?: number;
  }): Promise<Array<SelectedAuditEvent<Type>>> {
  let query = db<PlatformDB>().
    selectFrom("wrd.auditevents").selectAll().where("wrdschema", "=", await w.getId());
  if (filter?.type)
    query = query.where("type", "=", filter.type);
  if (filter?.since)
    query = query.where("creationdate", ">=", convertFlexibleInstantToDate(filter.since));
  if (filter?.until)
    query = query.where("creationdate", "<=", convertFlexibleInstantToDate(filter.until));
  if (filter?.user)
    query = query.where("entity", "=", filter.user);

  if (filter?.limit !== undefined)
    query = query.orderBy("creationdate", "desc").limit(filter.limit);

  const rows = await query.execute();
  //unmap and sort back to ascending order
  return (await Promise.all(rows.map(eventRecord => unmapAuthEvent<Type>(eventRecord)))).sort((a, b) => a.creationDate.epochMilliseconds - b.creationDate.epochMilliseconds);
}

/** Maximum length in characters of the login columns in wrd.auditevents */
const maxAuditLoginLength = 128;

/** Maximum size in bytes of wrd.auditevents.data */
const maxAuditDataBytes = 4096;

/** Shorten a login name (which can be any text, eg. as typed by a user or sent by an OpenID provider) if it wouldn't fit */
function limitAuditLogin(login: string): string {
  return login.length > maxAuditLoginLength ? limitUTF8Length(login, maxAuditLoginLength - 1) + "…" : login;
}

/** Encode event data for storage. Shortens the 'error' (which can be any text, eg. from a customizer) if the data wouldn't fit */
function encodeAuditData(data: object): string {
  let encoded = stringify(data, { typed: true });
  if (!("error" in data) || typeof data.error !== "string")
    return encoded;

  //How much room a character needs depends on its escaping, so shorten the error in steps until the encoded data fits
  let maxErrorBytes = maxAuditDataBytes;
  while (getUTF8Length(encoded) > maxAuditDataBytes && maxErrorBytes > 0) {
    maxErrorBytes = Math.floor(maxErrorBytes * 0.9);
    encoded = stringify({ ...data, error: limitUTF8Length(data.error, maxErrorBytes) + "…" }, { typed: true });
  }
  return encoded;
}

/** Logs an audit event
    @param wrdSchema - Target schema
    @param event - Event data
*/
export async function writeAuthAuditEvent<S extends SchemaTypeDefinition, Type extends keyof AuthEventData>(wrdSchema: WRDSchemaType<S>, event: AuthAuditEvent<Type>) {
  const schemaId = await wrdSchema.getId();

  //FIXME if we receive the *Login values in the eventdata, actually use that instead of bothering with a lookup
  const accountInfo = event.entity ? await describeActingEntity(event.entity, false) : null;
  const impersonatedBy = event.impersonatedBy ? await describeActingEntity(event.impersonatedBy, true) : null;
  const actionBy = event.actionBy ? event.actionBy === event.impersonatedBy ? impersonatedBy : await describeActingEntity(event.actionBy, true) : null;

  if (accountInfo && accountInfo.wrdSchema !== wrdSchema.tag)
    throw new Error(`Entity #${event.entity} is not in schema ${wrdSchema.tag}`);

  const toInsert: Insertable<PlatformDB, "wrd.auditevents"> = {
    creationdate: new Date,
    wrdschema: schemaId,
    entity: event.entity || null,
    ip: event.clientIp || "",
    country: event.clientIp ? (await lookupCountryInfo(event.clientIp))?.country?.iso_code || "" : "",
    browsertriplet: event.browserTriplet || "",
    type: event.type,
    impersonated: event.impersonatedBy ? true : false,
    impersonator_entity: event.impersonatedBy || null,
    impersonator_login: limitAuditLogin(impersonatedBy?.login || ""),
    byentity: event.actionBy || null,
    bylogin: limitAuditLogin(actionBy?.login || ""),
    login: limitAuditLogin(event.entityLogin || accountInfo?.login || ""),
    data: "data" in event && event.data ? encodeAuditData(event.data) : ""
  };

  const inserted = await db<PlatformDB>().insertInto("wrd.auditevents").values(toInsert).returning("id").execute();

  const toLog = {
    source: "platform:auth",
    wrdSchema: wrdSchema.tag,
    type: toInsert.type,
    auditEventId: inserted[0].id,
    ip: toInsert.ip || undefined,
    country: toInsert.country || undefined,
    browserTriplet: toInsert.browsertriplet || undefined,
    impersonatedBy: toInsert.impersonated || undefined,
    impersonatedByLogin: toInsert.impersonator_login || undefined,
    actionBy: toInsert.byentity || undefined,
    actionByLogin: toInsert.bylogin || undefined,
    entity: toInsert.entity || undefined,
    entityLogin: toInsert.login || undefined,
    data: "data" in event && event.data ? event?.data : undefined
  };

  broadcastOnCommit(`wrd:auditlog.${schemaId}.${event?.entity || 0}`);
  log("system:audit", toLog);

  onFinishWork(() => ({
    toRetract: new Array<typeof toLog>,
    onRollback() {
      for (const item of this.toRetract) {
        // Original auth event can be identified by auditEventId
        log("system:audit", { ...omit(item, ["data"]), type: "platform:retract-authevent", });
      }
    }
  }), { uniqueTag: "auth:writeauthevent" }).toRetract.push(toLog);
}
