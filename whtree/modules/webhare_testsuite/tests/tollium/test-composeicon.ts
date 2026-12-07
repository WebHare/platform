import * as test from "@webhare/test-frontend";
import { composeIconSVG, type IconLayer } from "@mod-tollium/js/internal/composeicon";
import { createImage } from "@mod-tollium/js/icons";

type RGBA = [number, number, number, number];

const SIZE = 32;
const red: RGBA = [255, 0, 0, 255], black: RGBA = [0, 0, 0, 255], blue: RGBA = [0, 0, 255, 255];

/** A layer with a single colored rectangle on a SIZE x SIZE canvas */
function rectLayer(x: number, y: number, w: number, h: number, fill: string, knockout = true): IconLayer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/></svg>`;
  return { type: "image/svg+xml", data: btoa(svg), knockout, translatex: 0, translatey: 0 };
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image(SIZE, SIZE);
  img.src = src;
  await img.decode();
  return img;
}

/** Render an image src at SIZE x SIZE and return a pixel reader */
async function getPixels(src: string) {
  const img = await loadImage(src);
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, SIZE, SIZE);
  const data = ctx.getImageData(0, 0, SIZE, SIZE).data;
  return (x: number, y: number): RGBA => {
    const pos = (y * SIZE + x) * 4;
    return [data[pos], data[pos + 1], data[pos + 2], data[pos + 3]];
  };
}

function composeToURL(layers: IconLayer[]) {
  return "data:image/svg+xml;base64," + btoa(composeIconSVG(layers, SIZE, SIZE));
}

function assertColor(expect: RGBA, got: RGBA, what: string) {
  test.assert(expect.every((value, idx) => Math.abs(value - got[idx]) <= 40), `${what}: expected ${expect.join()}, got ${got.join()}`);
}

test.runTests([
  async function testLayersRender() {
    // An SVG layer and a PNG layer both render through the nested data: URL
    const pngCanvas = document.createElement("canvas");
    pngCanvas.width = SIZE;
    pngCanvas.height = SIZE;
    const pngCtx = pngCanvas.getContext("2d")!;
    pngCtx.fillStyle = "blue";
    pngCtx.fillRect(16, 0, 16, SIZE);
    const pngLayer: IconLayer = { type: "image/png", data: pngCanvas.toDataURL().split(",")[1], knockout: false, translatex: 0, translatey: 0 };

    const px = await getPixels(composeToURL([rectLayer(0, 0, 16, SIZE, "red", false), pngLayer]));
    assertColor(red, px(4, 16), "SVG layer");
    assertColor(blue, px(28, 16), "PNG layer");
  },

  async function testCutout() {
    // An overlay cuts a 1px outline out of the layer below it
    const px = await getPixels(composeToURL([rectLayer(0, 0, SIZE, SIZE, "black"), rectLayer(20, 20, 12, 12, "blue")]));
    assertColor(black, px(10, 10), "base layer");
    assertColor(blue, px(25, 25), "overlay");
    test.assert(px(19, 25)[3] < 60, `the outline around the overlay should be transparent, got ${px(19, 25).join()}`);
    assertColor(black, px(17, 25), "base layer just outside the outline");
  },

  async function testBackgroundLayer() {
    // A layer with knockout:false is never cut and shows through the outline
    const px = await getPixels(composeToURL([
      rectLayer(0, 0, SIZE, SIZE, "red", false),
      rectLayer(4, 4, 24, 24, "black"),
      rectLayer(20, 20, 12, 12, "blue")
    ]));
    assertColor(red, px(1, 1), "background layer");
    assertColor(black, px(10, 10), "object layer");
    assertColor(red, px(19, 25), "background layer showing through the outline");
    assertColor(blue, px(25, 25), "overlay");
  },

  async function testTranslate() {
    const shifted = { ...rectLayer(0, 0, 8, 8, "blue"), translatex: 8 };
    const px = await getPixels(composeToURL([rectLayer(24, 24, 8, 8, "red"), shifted]));
    assertColor(blue, px(12, 4), "shifted layer");
    test.eq(0, px(4, 4)[3], "the shifted layer should have left its original position");
  },

  async function testCreateImage() {
    // A real IXO with a background layer, an object and an overlay, through the todd RPC
    const img = createImage("tollium:files/application_x-webhare-whscript", 24, 24, "b");
    await test.wait(() => img.src.startsWith("data:"));
    test.eq("data:image/svg+xml;base64,", img.src.substring(0, 26));

    // The SVG is declared at 8x its size so Safari keeps the cutouts sharp when zooming, the <img> shows it at 24px
    test.eq(24, img.width);
    const loaded = await loadImage(img.src);
    test.eq(24 * 8, loaded.naturalWidth);
  }
]);
