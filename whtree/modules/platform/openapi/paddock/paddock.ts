/* The paddock API: the API used by paddock apps through the `paddock` global. Requests authenticate with the token
   that the paddock page injected into the app (see js/paddocks/token.ts).

   The WRD endpoints share their definitions and code with the WebHare API (../shared/). Apps get full access to their
   paddock's own types, but never to wrdSettings and the paddock* types, and can't set the fields WRD maintains */

import { HTTPErrorCode, HTTPSuccessCode, type OpenAPIAuthorization, type OpenAPIAuthorizationFunction, type OpenAPIRequest, type OpenAPIResponse } from "@webhare/openapi-service";
import { createJSONResponse } from "@webhare/router";
import { describeEntity, wrd, type AnySchemaType } from "@webhare/wrd";
import type { TypedRestRequest } from "../../generated/openapi/platform/paddock";
import { verifyPaddockToken, type PaddockTokenInfo } from "../../js/paddocks/token";
import { isPaddockAppType, paddockReadOnlyFields } from "../../js/paddocks/support";
import { createWRDEntity, listWRDTypes, queryWRDType, updateWRDEntity, WRDAPIError, type EntityFields } from "../shared/wrd";

export async function verifyPaddockRequest(req: OpenAPIRequest): Promise<OpenAPIAuthorization<PaddockTokenInfo>> {
  const token = req.webRequest.headers.get("authorization")?.match(/^bearer +(.+)$/i)?.[1];
  const result = token ? await verifyPaddockToken(token) : { error: "Missing 'Authorization: Bearer ...' header" };
  if ("error" in result)
    return {
      authorized: false,
      response: createJSONResponse(HTTPErrorCode.Unauthorized, { error: result.error }, { headers: { "WWW-Authenticate": "Bearer" } })
    };

  return {
    authorized: true,
    authorization: result,
    loginfo: { paddock: result.paddock.name, version: result.version, userId: result.userId }
  };
}

export async function getMeta(req: TypedRestRequest<PaddockTokenInfo, "get /meta">): Promise<OpenAPIResponse> {
  const { paddock, version, userId } = req.authorization;
  const entity = await describeEntity(userId);
  if (!entity)
    return req.createErrorResponse(HTTPErrorCode.Unauthorized, { error: "The user no longer exists" });
  //the user is a person in the wrdauth schema of the site. The name and email fields are optional
  const userSchema = wrd<AnySchemaType>(entity.schema);
  const fields = (await userSchema.getType(entity.type).listAttributes()).map(attr => attr.tag);
  const user = await userSchema.getFields(entity.type, userId, ["wrdFirstName", "wrdLastName", "wrdContactEmail"].filter(field => fields.includes(field))) as { wrdFirstName?: string; wrdLastName?: string; wrdContactEmail?: string };

  const { state } = await paddock.getVersion(version);
  return req.createJSONResponse(HTTPSuccessCode.Ok, {
    user: {
      guid: entity.wrdGuid,
      email: user.wrdContactEmail ?? "",
      firstName: user.wrdFirstName ?? "",
      lastName: user.wrdLastName ?? ""
    },
    paddock: { name: paddock.name, title: paddock.title },
    version: { number: version, state }
  });
}

/** Check that the app may use a type, and return the paddock's schema tag */
async function getAppSchema(info: PaddockTokenInfo, type: string): Promise<string> {
  if (!isPaddockAppType(type) || !await info.paddock.schema.hasType(type))
    throw new WRDAPIError(HTTPErrorCode.NotFound, `No such type '${type}'`);
  return info.paddock.schema.tag;
}

/** Refuse fields that the app may not set */
function checkWritableFields(fields: EntityFields): EntityFields {
  for (const field of paddockReadOnlyFields)
    if (field in fields)
      throw new WRDAPIError(HTTPErrorCode.BadRequest, `The field '${field}' can't be set`);
  return fields;
}

/** Run an API call, returning WRDAPIErrors and invalid WRD requests (eg. unknown fields) as errors */
async function runWRDCall<T>(req: { createErrorResponse: (status: HTTPErrorCode, body: { error: string }) => OpenAPIResponse }, func: () => Promise<T>): Promise<T | OpenAPIResponse> {
  try {
    return await func();
  } catch (e) {
    if (e instanceof WRDAPIError)
      return req.createErrorResponse(e.status, { error: e.message });
    if (e instanceof Error) //WRD's own errors (eg. 'No such attribute') are about the request
      return req.createErrorResponse(HTTPErrorCode.BadRequest, { error: e.message });
    throw e;
  }
}

export async function listTypes(req: TypedRestRequest<PaddockTokenInfo, "get /type">): Promise<OpenAPIResponse> {
  return req.createJSONResponse(HTTPSuccessCode.Ok, await listWRDTypes(req.authorization.paddock.schema.tag, { filterType: isPaddockAppType, includeFields: true }));
}

export async function queryType(req: TypedRestRequest<PaddockTokenInfo, "post /type/{type}/query">): Promise<OpenAPIResponse> {
  const result = await runWRDCall(req, async () => queryWRDType(await getAppSchema(req.authorization, req.params.type), req.params.type, req.body));
  return "results" in result ? req.createJSONResponse(HTTPSuccessCode.Ok, result) : result;
}

export async function createEntity(req: TypedRestRequest<PaddockTokenInfo, "post /type/{type}/entity">): Promise<OpenAPIResponse> {
  const result = await runWRDCall(req, async () => ({ wrdGuid: await createWRDEntity(await getAppSchema(req.authorization, req.params.type), req.params.type, checkWritableFields(req.body.fields)) }));
  return "wrdGuid" in result ? req.createJSONResponse(HTTPSuccessCode.Created, result) : result;
}

export async function updateEntity(req: TypedRestRequest<PaddockTokenInfo, "patch /type/{type}/entity/{entity}">): Promise<OpenAPIResponse> {
  const result = await runWRDCall(req, async () => {
    const schemaTag = await getAppSchema(req.authorization, req.params.type);
    if (!await wrd<AnySchemaType>(schemaTag).find(req.params.type, { wrdGuid: req.params.entity }, { historyMode: "all" }))
      throw new WRDAPIError(HTTPErrorCode.NotFound, `No such entity`);
    await updateWRDEntity(schemaTag, req.params.type, req.params.entity, checkWritableFields(req.body.fields));
    return null;
  });
  return result ?? req.createJSONResponse(HTTPSuccessCode.NoContent, null);
}

//validate signatures
verifyPaddockRequest satisfies OpenAPIAuthorizationFunction;
