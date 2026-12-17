/* The paddock API: the API used by paddock apps through the `paddock` global. Requests authenticate with the token
   that the paddock page injected into the app (see js/paddocks/token.ts) */

import { HTTPErrorCode, HTTPSuccessCode, type OpenAPIAuthorization, type OpenAPIAuthorizationFunction, type OpenAPIRequest, type OpenAPIResponse } from "@webhare/openapi-service";
import { createJSONResponse } from "@webhare/router";
import { describeEntity, wrd, type AnySchemaType } from "@webhare/wrd";
import type { TypedRestRequest } from "../../generated/openapi/platform/paddock";
import { verifyPaddockToken, type PaddockTokenInfo } from "../../js/paddocks/token";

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

//validate signatures
verifyPaddockRequest satisfies OpenAPIAuthorizationFunction;
