import type { PreviewRendererFunction } from "@webhare/router";
import { newWebRequestFromInfo } from "@webhare/router/src/request";
import { importJSFunction } from "@webhare/services";
import { getCodeContext } from "@webhare/services/src/codecontexts";
import * as whfs from "@webhare/whfs";
import type { WebRequestInfo, WebResponseInfo } from "@mod-system/js/internal/types";

/** Invoked by preview.shtml to render the preview of a file whose type has an onRenderPreview.
 * CallJS already runs us in our own code context, so the language and page state the renderer sets up don't leak */
export async function renderPreviewHS(onRenderPreview: string, targetId: number, contentId: number, webreq: WebRequestInfo): Promise<WebResponseInfo> {
  const webRequest = await newWebRequestFromInfo(webreq);
  getCodeContext().applyDebugSettings(webRequest.getDebugSettings());

  const renderer = await importJSFunction<PreviewRendererFunction>(onRenderPreview);
  const response = await renderer({
    targetObject: await whfs.openFileOrFolder(targetId, { allowHistoric: true }),
    contentObject: await whfs.openFileOrFolder(contentId, { allowHistoric: true }),
    webRequest,
  });
  return await response.asWebResponseInfo();
}
