/* Composes the layers of a Tollium icon (an IXO file or an "icon1+icon2" composite) into a single SVG.

   This only builds strings (no DOM or canvas) so it can run both in the browser and in Node.

   Every layer is embedded as an <image> with a data: URL. Browsers allow that in an SVG loaded through <img>, and
   it keeps the layers isolated from each other: their ids and CSS class names can't clash.
*/

export type IconLayer = {
  /** MIME type of the layer, eg image/svg+xml or image/png */
  type: string;
  /** Base64 encoded data of the layer */
  data: string;
  /** If false, layers above this one don't cut into it (a <backgroundlayer> in an IXO, or "icon1++icon2") */
  knockout: boolean;
  /** Horizontal shift in pixels */
  translatex: number;
  /** Vertical shift in pixels */
  translatey: number;
};

/** Compose icon layers into the source of a single SVG image
 * @param layers - Layers, bottom layer first
 * @param width - Width of the icon in pixels
 * @param height - Height of the icon in pixels
 * @returns SVG source
 */
export function composeIconSVG(layers: IconLayer[], width: number, height: number): string {
  /* A layer cuts its outline, widened by the radius, out of the layers below it. It doesn't cut into a layer with
     knockout:false or anything below that, and the layer directly above a knockout:false layer cuts nothing */
  const radius = Math.max(1, width / 128);
  /* Declare the SVG at a multiple of its size, up to 1024px. Safari renders masks and filters into a bitmap at the
     SVG's declared size and stretches that when zooming, which blurs the cutouts. Users of the icon set its display
     size anyway */
  const scale = Math.max(1, Math.min(8, Math.floor(1024 / Math.max(width, height))));
  const masks: string[] = [];
  const uncuttable: string[] = []; // Layers below a knockout:false layer, never cut again
  let cuttable: string[] = []; // Layers that the next layer may cut into
  let previousIsBackground = false;

  for (const [idx, layer] of layers.entries()) {
    const image = `<image href="data:${layer.type};base64,${layer.data}" x="${layer.translatex}" y="${layer.translatey}" width="${width}" height="${height}" preserveAspectRatio="none"/>`;
    if (idx > 0 && !previousIsBackground && cuttable.length) {
      const maskid = `cut${idx}`;
      masks.push(`<mask id="${maskid}" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">`
        + `<rect width="${width}" height="${height}" fill="white"/>`
        + `<g filter="url(#outline)">${image}</g>`
        + `</mask>`);
      cuttable = [`<g mask="url(#${maskid})">${cuttable.join("")}</g>`];
    }
    cuttable.push(image);

    previousIsBackground = !layer.knockout;
    if (previousIsBackground) {
      uncuttable.push(...cuttable);
      cuttable = [];
    }
  }

  // The outline filter turns a layer into a black shape (its alpha channel), widened by the radius
  const outline = `<filter id="outline" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">`
    + `<feMorphology in="SourceAlpha" operator="dilate" radius="${radius}"/>`
    + `</filter>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">`
    + (masks.length ? `<defs>${outline}${masks.join("")}</defs>` : "")
    + uncuttable.join("")
    + cuttable.join("")
    + `</svg>`;
}
