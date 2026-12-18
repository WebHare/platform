/* Types for the `paddock` global that the paddock page injects into every paddock app. Copy this file into the app's
   source (eg. src/paddock-api.d.ts) to use the API from TypeScript. Implemented by mod::platform/js/paddocks/injected.ts */

declare global {
  /** The API of the WebHare paddock the app runs in */
  const paddock: PaddockAPI;
}

export interface PaddockMeta {
  /** The user using the app */
  user: {
    /** The user's unique identifier (UUID) */
    guid: string;
    firstName: string;
    lastName: string;
    email: string;
  };
  /** The paddock the app belongs to */
  paddock: {
    name: string;
    title: string;
  };
  /** The version of the app that is running */
  version: {
    number: number;
    /** Users only get the published version. Developers can also open the draft (`?version=draft`) and archived versions */
    state: "draft" | "published" | "archived";
  };
}

/** A field of a WRD type, as described by `paddock.wrd.listTypes()` */
export interface PaddockField {
  /** The field's camelcased tag, eg. `wrdTitle` or `baseUrl` */
  tag: string;
  /** The kind of value, eg. `string`, `dateTime`, `integer`, `boolean`, `domain` (a reference, by wrdGuid) or `array` */
  attributeType: string;
  isRequired: boolean;
  /** Fields that WRD maintains itself (eg. `wrdId`, `wrdCreationDate`), which the app can't set */
  isReadOnly: boolean;
  /** For references: the type they refer to */
  domain?: string;
  /** For arrays: the fields of their rows */
  fields?: PaddockField[];
}

export interface PaddockType {
  metaType: "object" | "attachment" | "link" | "domain";
  fields: PaddockField[];
}

/** A value as exchanged with the API: dates and times are ISO 8601 strings, references are wrdGuids */
export type PaddockValue = string | number | boolean | null | PaddockValue[] | { [key: string]: PaddockValue };

/** An entity's fields, keyed by their tags */
export type PaddockEntity = Record<string, PaddockValue>;

export type PaddockMatchType = "=" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "like" | "contains" | "mentions" | "mentionsany" | "intersects";

/** A query on a type. Every method returns a new query */
export interface PaddockQuery<T extends PaddockEntity = PaddockEntity> {
  /** Add fields to return */
  select<F extends string>(fields: F | F[]): PaddockQuery<T & Record<F, PaddockValue>>;
  /** Add a filter */
  where(field: string, matchType: PaddockMatchType, value: PaddockValue): PaddockQuery<T>;
  /** Which entities to consider: `now` (the default: entities that are live now), `all` (also closed and future ones) */
  historyMode(mode: "now" | "active" | "all" | "unfiltered"): PaddockQuery<T>;
  /** Get all matching entities, fetching all pages */
  execute(): Promise<T[]>;
  /** Get the matching entities one page (of at most `pageSize`, default and maximum 1000) at a time */
  iterate(options?: { pageSize?: number }): AsyncGenerator<T[]>;
}

/** Access to the paddock's data: the WRD types in the paddock's schema, except its configuration. Modelled on
    @webhare/wrd, without a schema (the paddock decides) and with entities identified by their wrdGuid */
export interface PaddockWRDAPI {
  /** List the types the app can use, with their fields */
  listTypes(): Promise<Record<string, PaddockType>>;
  /** Start a query, eg. `paddock.wrd.query("utmLink").select(["wrdGuid", "baseUrl"]).where("campaign", "=", "x").execute()` */
  query(type: string): PaddockQuery<Record<never, never>>;
  /** Find the wrdGuid of the one entity matching all the values, or null if there is none
   * @throws If more than one entity matches
   */
  find(type: string, match: PaddockEntity): Promise<string | null>;
  /** Get fields of an entity, or null if it doesn't exist */
  getFields<F extends string>(type: string, wrdGuid: string, fields: F[]): Promise<Record<F, PaddockValue> | null>;
  /** Create an entity. WRD sets `wrdCreationDate` and `wrdModificationDate`
   * @returns The new entity's wrdGuid
   */
  insert(type: string, fields: PaddockEntity): Promise<string>;
  /** Update an entity */
  update(type: string, wrdGuid: string, fields: PaddockEntity): Promise<void>;
}

export interface PaddockAPI {
  /** Get the user, paddock and version of the app
   * @throws If the user logged out, or no longer has access to this version
   */
  getMeta(): Promise<PaddockMeta>;
  /** Read and write the paddock's data. All versions of the app (published, draft and archived) share the same data */
  wrd: PaddockWRDAPI;
}
