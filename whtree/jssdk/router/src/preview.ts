import type { WHFSObject } from "@webhare/whfs";
import type { WebRequest } from "./request";
import type { WebResponse } from "./response";

/** The request passed to the preview renderer of a file type (onRenderPreview) */
export type PreviewRequest = {
  /** The file being previewed, as it is in its site. For a draft or older version, this is the file it is a version of.
   * For a content link, this is the content link itself. For a file in the recycle bin, this is the root folder of the site it was deleted from */
  targetObject: WHFSObject;
  /** The version to preview: the file itself, or a draft or older version of it. For a content link, this is the file it links to.
   * Read its fields from this object */
  contentObject: WHFSObject;
  /** The request for the preview URL */
  webRequest: WebRequest;
};

/** A function that renders the Publisher preview of a file (onRenderPreview in a file type) */
export type PreviewRendererFunction = (request: PreviewRequest) => Promise<WebResponse>;
