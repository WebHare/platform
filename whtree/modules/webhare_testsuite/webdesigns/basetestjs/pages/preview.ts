import type { PreviewRequest } from "@webhare/router";
import { createWebResponse } from "@webhare/router";
import { renderContentPage } from "@webhare/router/src/siterequest";
import { openFile, whfsType } from "@webhare/whfs";

/** Preview renderer for base_test.previewrendered: renders the page in previewPage, and passes the text of the previewed version in a header */
export async function renderTestPreview(req: PreviewRequest) {
  const data = await whfsType("webhare_testsuite:base_test.previewrendered").get(req.contentObject.id);
  if (!data.previewPage)
    throw new Error(`File #${req.contentObject.id} has no previewPage set`);

  const page = await openFile(data.previewPage);
  const url = new URL(page.link!);
  url.searchParams.set("setmetadata", "1");
  const response = await renderContentPage(page, { url: url.toString(), isPublisherPreview: true });
  response.headers.set("X-WTS-Preview-Text", data.text);
  return response;
}

/** Preview renderer for base_test.previewrendered_upload, which also has a browserPreview: shows that onRenderPreview wins */
export async function renderTestUploadPreview(req: PreviewRequest) {
  return createWebResponse(`<html><body>upload preview of ${req.contentObject.name}</body></html>`, { headers: { "content-type": "text/html", "X-WTS-Preview-Text": "upload preview" } });
}
