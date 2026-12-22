import type { WebRequestInfo, WebResponseInfo } from "../../../system/js/internal/types";
import { checkHostedOrigin, newForwardedWebRequest, newUncheckedWebRequestFromInfo } from "@webhare/router/src/request";
import { type WebHareRouter, createWebResponse } from "@webhare/router/src/router";
import { importJSFunction } from "@webhare/services";

export async function jsRouterCall(routerfunc: string, req: WebRequestInfo, localbaseurl: string): Promise<WebResponseInfo> {
  const router = await importJSFunction<WebHareRouter>(routerfunc);
  let originalreq, webreq;
  try {
    originalreq = await newUncheckedWebRequestFromInfo(req);
    webreq = newForwardedWebRequest(originalreq, localbaseurl.substring(1));
  } catch (e) {
    return createWebResponse("Invalid request", { status: 400 }).asWebResponseInfo();
  }
  //Not inside the try: errors here (eg. from the database) aren't caused by the request. webreq gets this value from originalreq
  originalreq.hasHostedOrigin = await checkHostedOrigin(originalreq.headers, originalreq.url);

  const response = await router(webreq);
  return response.asWebResponseInfo();
}
