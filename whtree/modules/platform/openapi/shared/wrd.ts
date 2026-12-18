/* WRD API code shared by the WebHare API (openapi/api/wrd.ts) and other OpenAPI services.
   Each API authenticates the request and decides which schema, types and fields it may use. These functions then do
   the actual work, and throw a WRDAPIError for errors that should be returned to the caller */

import { HTTPErrorCode } from "@webhare/openapi-service";
import { runInWork } from "@webhare/whdb";
import { wrd, type AnySchemaType, type WRDSchemaType } from "@webhare/wrd";
import type { AllowedFilterConditions } from "@webhare/wrd/src/types";
import { exportFileAsFetch } from "@webhare/services/src/descriptor";
import { decryptForThisServer, encryptForThisServer } from "@webhare/services";
import type { components } from "@mod-platform/generated/openapi/platform/api";

export type TypeQuery = components["schemas"]["TypeQuery"];
export type TypeQueryResult = components["schemas"]["TypeQueryResult"];
export type EntityFields = components["schemas"]["EntityFields"];
type Type = components["schemas"]["Type"];
type Field = NonNullable<Type["fields"]>[number];

const maxPageSize = 1000;

declare module "@webhare/services" {
  interface ServerEncryptionScopes {
    "platform:wrdapi": {
      lastId: number;
      /** The schema and type queried, so a token can't be used for another query */
      query?: string;
    };
  }
}

/** An error to return to the API's caller */
export class WRDAPIError extends Error {
  readonly status: HTTPErrorCode;

  constructor(status: HTTPErrorCode, message: string) {
    super(message);
    this.status = status;
  }
}

function openSchema(schemaTag: string): WRDSchemaType<AnySchemaType> {
  return wrd<AnySchemaType>(schemaTag);
}

async function describeFields(schema: WRDSchemaType<AnySchemaType>, type: string, parent: string | null = null): Promise<Field[]> {
  const fields: Field[] = [];
  for (const attr of await schema.getType(type).listAttributes(parent)) {
    //listAttributes returns the full tag (eg. 'myArray.subField'), but a Field holds the tag within its parent
    fields.push({
      tag: parent ? attr.tag.slice(parent.length + 1) : attr.tag,
      attributeType: attr.attributeType,
      isRequired: attr.isRequired,
      isReadOnly: attr.isReadOnly,
      ...attr.domain ? { domain: attr.domain } : {},
      ...attr.attributeType === "array" ? { fields: await describeFields(schema, type, attr.tag) } : {}
    });
  }
  return fields;
}

/** List the types of a schema
 * @param options - filterType: only include the types for which this returns true. includeFields: describe the fields of each type
 */
export async function listWRDTypes(schemaTag: string, options?: { filterType?: (tag: string) => boolean; includeFields?: boolean }): Promise<Record<string, Type>> {
  const schema = openSchema(schemaTag);
  const result: Record<string, Type> = {};
  for (const type of await schema.listTypes()) {
    if (options?.filterType && !options.filterType(type.tag))
      continue;
    result[type.tag] = {
      metaType: type.metaType,
      ...options?.includeFields ? { fields: await describeFields(schema, type.tag) } : {}
    };
  }
  return result;
}

/** Query the entities of a type, one page at a time */
export async function queryWRDType(schemaTag: string, type: string, body: TypeQuery): Promise<TypeQueryResult> {
  /* We paginate by wrdId but that is not supposed to be a future promise - whatever works for pagination!
     Keyset pagination: the nextToken holds the last returned wrdId, and every page selects the next pageSize+1 ids
     above it (a limited WRD query orders by id). This keeps every page a single bounded query instead of re-reading
     and slicing the full result set for every page */
  const schema = openSchema(schemaTag);
  const queryKey = `${schemaTag}/${type}`;
  const historyMode = body.historyMode ?? "now";
  let query = schema.query(type).select("wrdId").historyMode(historyMode);
  for (const filter of body.filters || [])
    query = query.where(filter.field, filter.matchType as AllowedFilterConditions, filter.value);

  const usePageSize = body.pageSize ? Math.min(body.pageSize, maxPageSize) : maxPageSize;
  if (usePageSize < 1)
    throw new WRDAPIError(HTTPErrorCode.BadRequest, "pageSize must be at least 1");

  if (body.nextToken) {
    const prevToken = decryptForThisServer("platform:wrdapi", body.nextToken, { nullIfInvalid: true });
    if (!prevToken || (prevToken.query && prevToken.query !== queryKey))
      throw new WRDAPIError(HTTPErrorCode.BadRequest, "Invalid nextToken");

    query = query.where("wrdId", ">", prevToken.lastId);
  }

  //Fetch one extra id to find out whether there's another page
  const resultIds = await query.limit(usePageSize + 1).execute();
  const haveMoreResults = resultIds.length > usePageSize;
  if (haveMoreResults)
    resultIds.splice(usePageSize);

  if (!resultIds.length)
    return { results: [] };

  const nextToken = haveMoreResults ? encryptForThisServer("platform:wrdapi", { lastId: resultIds[resultIds.length - 1], query: queryKey }) : undefined;

  const finalResults = await schema.query(type).
    historyMode(historyMode).
    where("wrdId", "in", resultIds).
    select(body.fields || []).
    execute({ export: true, exportFile: exportFileAsFetch });

  return {
    results: finalResults,
    ...nextToken ? { nextToken } : {}
  };
}

/** Create an entity
 * @returns The new entity's wrdGuid
 */
export async function createWRDEntity(schemaTag: string, type: string, fields: EntityFields): Promise<string> {
  const schema = openSchema(schemaTag);
  return await runInWork(async () => {
    const wrdGuid = fields.wrdGuid || schema.getNextGuid(type);
    await schema.insert(type, { ...fields, wrdGuid });
    return wrdGuid;
  });
}

/** Update an entity, identified by its wrdGuid */
export async function updateWRDEntity(schemaTag: string, type: string, wrdGuid: string, fields: EntityFields): Promise<void> {
  const schema = openSchema(schemaTag);
  await runInWork(async () => {
    await schema.update(type, { wrdGuid }, fields);
  });
}
