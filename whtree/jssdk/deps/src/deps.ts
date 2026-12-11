// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/deps" {
}

////////////////////////////// esbuild //////////////////////////
// We need to expose some internal esbuild APIs for plugin builders
export * as ESBuild from "esbuild";

////////////////////////////// Kysely //////////////////////////
// We need to expose Kysely to generated db/ files
export type * as Kysely from "kysely";

////////////////////////////// Schema.org //////////////////////
// Expose schema.org types
export type * as SchemaOrg from "schema-dts";

////////////////////////////// YAML //////////////////////
// Expose schema.org types
export { default as YAML } from "yaml";

////////////////////////////// SHARP //////////////////////////
import type sharp from "sharp";
import type { Sharp } from "sharp";

let sharppromise: Promise<typeof sharp> | undefined = undefined;

/* The libvips loaders for the image formats we support. We process images from untrusted sources, so we block all other loaders
   (eg. SVG and the VIPS format, which libvips hasn't tested for security), see https://www.libvips.org/API/current/developer-checklist.html
   Raw pixel data (eg. our decoded BMPs) doesn't use a loader. */
const allowedLoaders = [
  "VipsForeignLoadJpeg",
  "VipsForeignLoadPng",
  "VipsForeignLoadNsgif",
  "VipsForeignLoadWebp",
  "VipsForeignLoadHeif", //AVIF
  "VipsForeignLoadTiff"
];

async function importSharp(): Promise<typeof sharp> {
  const lib = (await import("sharp")).default;
  /* Blocking applies to the whole process, also when sharp is first loaded in a worker thread. (VIPS_BLOCK_UNTRUSTED wouldn't: libvips
     only reads it when it initializes, and a worker thread's process.env doesn't change the process environment) */
  lib.block({ operation: ["VipsForeignLoad"] });
  lib.unblock({ operation: allowedLoaders });
  return lib;
}

/** Load Sharp  */
export async function loadSharp(): Promise<typeof sharp> {
  sharppromise ??= importSharp();
  return await sharppromise;
}

/** Load an image (loading sharp as needed) */
export async function createSharpImage(options?: sharp.SharpOptions): Promise<Sharp>;
export async function createSharpImage(input: sharp.SharpInput | Array<sharp.SharpInput>, options?: sharp.SharpOptions,): Promise<Sharp>;

export async function createSharpImage(...args: unknown[]): Promise<Sharp> {
  const lib = await loadSharp();
  lib.cache(false); //disable sharp's cache
  lib.concurrency(1); //we manage workers
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return lib(...args as any[]);
}

export type {
  Sharp,
  Metadata as SharpMetadata,
  Color as SharpColor,
  Region as SharpRegion,
  ResizeOptions as SharpResizeOptions,
  ExtendOptions as SharpExtendOptions,
  JpegOptions as SharpJpegOptions,
  PngOptions as SharpPngOptions,
  WebpOptions as SharpWebpOptions,
  AvifOptions as SharpAvifOptions,
  GifOptions as SharpGifOptions
} from "sharp";

////////////////////////////// Puppeteer //////////////////////////
import type * as Puppeteer from "puppeteer";
import { openBackendService } from "@webhare/services/src/ipc/backendservice";
export type * as Puppeteer from "puppeteer"; //allows access to Puppeteer.Browser, Puppeteer.Page, ..

let puppeteerpromise: Promise<typeof Puppeteer> | undefined = undefined;

/** Options shared by our Puppeteer launch and connect functions */
export interface WebHarePuppeteerOptions {
  /** Emulate 'prefers-reduced-motion: reduce' in all pages (including popups), so animations and view transitions
      don't swallow clicks or delay the page. Default: false */
  reducedMotion?: boolean;
}

async function emulateReducedMotion(target: Puppeteer.Target) {
  let page: Puppeteer.Page | null = null;
  try {
    page = await target.page(); //null for non-page targets such as workers
    await page?.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  } catch (e) {
    if (!page?.isClosed()) //ignore pages that closed before we got to them
      throw e;
  }
}

/** Emulate reduced motion in all current and future pages of a browser or browser context */
async function setupReducedMotion(target: Puppeteer.Browser | Puppeteer.BrowserContext) {
  //fire-and-forget, so catch here: an unhandled rejection would end the process (eg. a popup that closed itself)
  target.on("targetcreated", (created: Puppeteer.Target) => void emulateReducedMotion(created).catch(e => console.error("Failed to emulate reduced motion", e)));
  for (const existing of target.targets())
    await emulateReducedMotion(existing);
}

/** Load Puppeteer */
export async function launchPuppeteer(options?: Puppeteer.LaunchOptions & WebHarePuppeteerOptions): Promise<Puppeteer.Browser & AsyncDisposable> {
  if (!puppeteerpromise)
    puppeteerpromise = import("puppeteer");

  const { reducedMotion, ...launchOptions } = options ?? {};
  const puppeteer = await puppeteerpromise;
  process.env.CHROMIUM_PATH = await puppeteer.executablePath();

  const puppet = await puppeteer.launch({ executablePath: __dirname + "/../bin/start-chromium.sh", ...launchOptions }) as Puppeteer.Browser & AsyncDisposable;
  if (!puppet[Symbol.asyncDispose]) //it should be there, but just not exposed..
    throw new Error("Puppet unexpectedly lacks Symbol.asyncDispose");

  if (reducedMotion)
    await setupReducedMotion(puppet);

  return puppet;
}

/** Connect to an existing browser */
export async function connectPuppeteer(options: Puppeteer.ConnectOptions): Promise<Puppeteer.Browser & AsyncDisposable> {
  if (!puppeteerpromise)
    puppeteerpromise = import("puppeteer");

  const puppeteer = await puppeteerpromise;
  const puppet = await (puppeteer).connect(options) as Puppeteer.Browser & AsyncDisposable;
  if (!puppet[Symbol.asyncDispose]) //it should be there, but just not exposed..
    throw new Error("Puppet unexpectedly lacks Symbol.asyncDispose");

  return puppet;
}

/** Connect to WebHare's shared chrome headless runner
    @returns A browser context (not a Browser!) that can be used to create pages
*/
export async function connectSharedPuppeteer(options?: Puppeteer.BrowserContextOptions & WebHarePuppeteerOptions): Promise<Puppeteer.BrowserContext & AsyncDisposable> {
  const { reducedMotion, ...contextOptions } = options ?? {};
  const headlessRunner = await openBackendService("platform:chromeheadlessrunner");
  const session = await headlessRunner.getConnectParams();

  const puppet = await connectPuppeteer({ browserURL: session.connectorurl });
  const context = await puppet.createBrowserContext(contextOptions) as Puppeteer.BrowserContext & AsyncDisposable;
  if (reducedMotion)
    await setupReducedMotion(context);

  //Set up a dispose API
  context[Symbol.asyncDispose] = async () => {
    await context.close(); //Closes the browser context, which closes all pages in it
    await puppet.disconnect(); //Closes the TCP/IP connection to the browser (do NOT close() - you'll kill the browser!)
    headlessRunner.close();
  };

  return context;
}
