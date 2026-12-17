/* The endpoint for create_upload_url: a PUT of a ZIP to a signed, short-lived URL replaces or adds to a paddock's
   draft. Lets an AI tool with a shell upload a build without sending every file through the conversation */

import { createJSONResponse, HTTPErrorCode, HTTPSuccessCode, type WebRequest, type WebResponse } from "@webhare/router";
import { decryptForThisServer } from "@webhare/services";
import { describeEntity } from "@webhare/wrd";
import { openPaddockById, PaddockError } from "./paddocks";
import { checkPaddockVersion } from "./checks";
import "./mcp-tools"; //for the platform:paddockupload encryption scope

export async function paddockUploadRouter(req: WebRequest): Promise<WebResponse> {
  if (req.method !== "PUT")
    return createJSONResponse(HTTPErrorCode.MethodNotAllowed, { error: "Upload the ZIP file with a PUT request" }, { headers: { Allow: "PUT" } });

  const token = new URL(req.url).pathname.match(/^\/\.wh\/paddock\/upload\/([^/]+)$/)?.[1];
  const data = token ? decryptForThisServer("platform:paddockupload", token, { nullIfInvalid: true }) : null;
  if (!data)
    return createJSONResponse(HTTPErrorCode.NotFound, { error: "Invalid upload URL" });
  if (data.x < Date.now())
    return createJSONResponse(HTTPErrorCode.Gone, { error: "This upload URL has expired, create a new one" });

  try {
    const entity = await describeEntity(data.u);
    const paddock = await openPaddockById(data.p, { actor: { userId: data.u, userGuid: entity?.wrdGuid ?? "" } });
    const files = await paddock.importZip(await req.blob(), data.m);
    const check = await checkPaddockVersion(paddock, "draft");
    return createJSONResponse(HTTPSuccessCode.Ok, { imported: files.length, files, check });
  } catch (e) {
    if (e instanceof PaddockError)
      return createJSONResponse(e.code === "access-denied" || e.code === "not-found" ? HTTPErrorCode.Forbidden : HTTPErrorCode.BadRequest, { error: e.message });
    if (e instanceof Error && /zip|archive|central directory/i.test(e.message))
      return createJSONResponse(HTTPErrorCode.BadRequest, { error: `The upload is not a valid ZIP file: ${e.message}` });
    throw e;
  }
}
