import { createSharpImage } from "@webhare/deps";
import { WebHareBlob } from "@webhare/services";

/** Convert an image to another format, for HareScript tests */
export async function convertImage(image: WebHareBlob, format: "jpeg" | "png" | "tiff", options: { orientation?: number; autoorient?: boolean }): Promise<WebHareBlob> {
  let img = await createSharpImage(await image.bytes());
  if (options.autoorient)
    img = img.rotate(); //without an angle: applies and removes the EXIF orientation
  if (options.orientation)
    img = img.withMetadata({ orientation: options.orientation });
  return WebHareBlob.from(await img.toFormat(format).toBuffer());
}
