/* TODO establish the proper/stable approach with WHFSRequest. Eg open questions:
     - should we always return resolved objects (targetObject/targetFolder/...) or id ?
     - should we wrap Request objects during routing or should we just immediately create the proper object ?
*/

import { describeWHFSType, openFileOrFolder, openFolder, openSite, whfsType, type Site, type WHFSFolder, type WHFSObject, type WHFSTypeName } from "@webhare/whfs";
import { IncomingWebRequest, type WebRequest } from "./request";
import { getApplyTesterForObject, getRTDTypeStructure, type WHFSApplyTester } from "@webhare/whfs/src/applytester";
import { renderHSWidget, runHareScriptPage, wrapHSWebdesign } from "./hswebdesigndriver";
import { importJSFunction, type IntExtLink, type RichTextDocument } from "@webhare/services";
import type { PageBuilderDataTypes, WebdesignPluginAPIs } from "@webhare/router";
import { createWebResponse, type WebResponse } from "./response";
import { getAssetPackIntegrationCode } from "./concepts";
import type { WHConfigScriptData_FromServer } from "@webhare/frontend/src/init";
import { parseModuleQualifiedName } from "@webhare/services/src/naming";
import type { FrontendDataTypes } from "@webhare/frontend";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import { isLitty, litty, littyToString, rawLitty, type Litty } from "@webhare/litty";
import type { InstanceData, WHFSTypes } from "@webhare/whfs/src/contenttypes";
import { getWHFSObjRef } from "@webhare/whfs/src/support";
import { compareProperties, isPromise, stringify, throwError, toCLocaleLowercase, toSnakeCase } from "@webhare/std";
import { type LegacyResponseInsertable, type ResponseInsertable, type ResponseInsertPoints, type SiteResponse, SiteResponseSettings } from "./sitereponse";
import { renderRTD } from "@webhare/services/src/richdocument-rendering";
import { PageMetadata, getOpenGraphData, type StructuredDataItem } from "./metadata";
import { dbLoc } from "@webhare/services/src/symbols";
import type { WebHareDBLocation } from "@webhare/services/src/descriptor";
import { debugFlags, dtapStage, setAssetBase } from "@webhare/env";
import type { RawPluginSettings } from "@webhare/whfs/src/siteprofiles";
import { getWebHareDBLocation } from "@webhare/whfs/src/objects";
import { getTranslationsAndOwnLanguage } from "@webhare/whfs/src/translations";
import type { Timings } from "@mod-platform/js/logging/timings";
import { minify } from 'html-minifier-next';
import { setTidLanguage } from "@webhare/gettid";
import { db } from "@webhare/whdb";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { selectFSWHFSPath } from "@webhare/whdb/src/functions";
import { getType } from "@webhare/whfs/src/describe";

export type PluginInterface<API extends object> = {
  api: API;
};

export type PagePluginInit = {
  settings: RawPluginSettings[];
};

export type LinkResolverContext = {
  applyTester: WHFSApplyTester;
  language: string;
  targetObject: WHFSObject;
  targetSite: Site;
};

/** @deprecated WH6.0 switches to PageBuilderFunction */
export type WebDesignFunction<T extends object> = (request: SiteRequest, settings: SiteResponseSettings) => Promise<SiteResponse<T>>;

export type ContentBuilderFunction = (request: ContentPageRequest) => Promise<WebResponse>;

export type PageBuilderFunction = (request: PageBuildRequest) => Promise<WebResponse>;

export type WidgetBuilderFunction = (request: PagePartRequest, data: InstanceData) => Promise<Litty>;

/** Options for renderRTD */
export type RenderRTDOptions = {
  /** RTD type to render the document with, eg for a rich text field whose editor uses a different RTD type than the page */
  rtdType?: string;
};

type RenderableWidget = { whfsType: string; data: InstanceData;[dbLoc]?: WebHareDBLocation | null };

/** Defines the callback offered by a plugin (not exported from webhare/router yet, plugin APIs are still unstable) */
export type PagePluginFunction = (init: PagePluginInit, req: PagePluginRequest) => Promise<void> | void;

export type LinkResolverFunction = (context: LinkResolverContext, link: IntExtLink) => Promise<string | null>;

/** Options for creating a content page request */
export type ContentPageRequestOptions = {
  /** WebRequest associated with the content page request. If not set, we're (pre)building a static content page */
  webRequest?: WebRequest;
  /** Status code, defaults to 200 */
  statusCode?: number;
  /** We're rendering a contentlink (or similar type such as A/B tests), some properties need to be taken from the targetObject instead of contentObject */
  isLinkedContent?: boolean;
  /** If set, the request is being made in the context of an editor preview. Widgets often change rendering or become non-interactive when being shown in a RTD editor */
  isEditorPreview?: boolean;
  /** If set, the request is being made in the context of a publisher preview */
  isPublisherPreview?: boolean;
  /** Timings object to measure performance */
  timings?: Timings;
};

/** Convert a camelCaseName to corresponding kebab-case-name
 * @param name - Name to convert
 * @returns Converted name
*/
function nameToKebabCase(name: string) {
  return name.replaceAll(/[A-Z]/g, c => '-' + c.toLowerCase());
}

/** Type of targetPath entries */
export type TargetPathEntry = {
  /** The WHFS object ID */
  id: number;
  /** The name of the object id */
  name: string;
  /** TThe title of the object */
  title: string;
  /** Link to the object, if published */
  link: string | null;
};

// Build a path to a targetObject
export async function buildTargetPath(targetObject: WHFSObject) {
  const targetPath: TargetPathEntry[] = [];
  //TODO more efficient DB query, have DB help? And probably @webhare/whfs should be offering APIs for building trees
  for (let item: WHFSObject | null = targetObject; item; item = item.parent ? await openFileOrFolder(item.parent) : null) {
    targetPath.unshift({ id: item.id, name: item.name, title: item.title, link: item.link });
    if (item.id === targetObject.parentSite)
      break; //found site root
  }
  return targetPath;
}

export class CPageRequest {
  #webRequest: WebRequest | null;
  #pageMetadata!: PageMetadata;

  /** The in-site object whose location we are 'targetting' to publish. From this we get the filename, URL, publish status, navigational context */
  readonly targetObject: WHFSObject; //we could've gone for "WHFSFile | null" but then you'd *always* have to check for null. pointing to WHFSObject allows you to only check the real type sometimes
  /** The source of the content. private because we think users shouldn't be looking at it. This is the object where we get content from (eg the body). May be a draft/historic version. */
  private readonly _contentObject: WHFSObject;

  /** The site to which we're publishing */
  readonly targetSite: Site & { webRoot: string }; //mark webRoot as set, or we wouldn't be rendering a ContentPageRequest
  /** The folder containing the published target */
  readonly targetFolder: WHFSFolder;
  /** If we're rendering linked content (a contentLink or A/B test). Some properties need to be taken from the targetObject in this case */
  readonly isLinkedContent: boolean;

  /** The navigation path entries from the site root to the current targetObject */
  targetPath: Array<TargetPathEntry> = [];

  /** The root URL of the currently requested page. Usually targetObject.link but not for eg. previews. Ends with a slash */
  readonly pageRoot: string;
  /** The subpath, URL decoded. Contains any filename/folder that was appended to the page name, eg for pages with captureSubPaths */
  readonly pageSubPath: string;

  //createContentPageRequest will invoke _prepareResponse immediately to set these:

  /** Apply tester for the target object. Not exposed through official interfaces as applyteser itself is still an internal object */
  public _applyTester!: WHFSApplyTester;
  private _renderinfo!: Awaited<ReturnType<WHFSApplyTester["getObjRenderInfo"]>>;
  private _siteLanguage!: string;
  private _publicationSettings!: Awaited<ReturnType<WHFSApplyTester["getWebDesignInfo"]>>;
  private _statusCode: number;
  private _isEditorPreview: boolean;
  private _isPublisherPreview: boolean;
  #pageRTDType: Promise<string | null> | undefined;

  /** If set, Timings can be used to record performance metrics for a Server-Timing header */
  public readonly timings?: Timings;

  /** Did we initialize the plugins yet? */
  private didInitializePlugins = false;

  //TODO make private but hswebdesigndriver needs to be able to read the insertions to do its rendering
  __insertions: { [key in ResponseInsertPoints]?: Array<LegacyResponseInsertable | ResponseInsertable> } = {};

  /** JS configuration data */
  private frontendConfig: WHConfigScriptData_FromServer;

  /** Page builder data */
  private pageBuilderData: Record<string, unknown> = {};

  constructor(targetSite: Site, targetFolder: WHFSFolder, targetObject: WHFSObject, contentObject: WHFSObject, options?: ContentPageRequestOptions) {
    this.#webRequest = options?.webRequest ?? null;
    this.targetSite = targetSite as Site & { webRoot: string };
    this.targetFolder = targetFolder;
    this.targetObject = targetObject;
    this._contentObject = contentObject;
    this._statusCode = options?.statusCode || 200;
    this._isEditorPreview = options?.isEditorPreview || false;
    this._isPublisherPreview = options?.isPublisherPreview || false;
    this.timings = options?.timings;
    this.isLinkedContent = options?.isLinkedContent || false;

    this.frontendConfig = {
      siteRoot: this.targetSite.webRoot || "",
      site: {},
      obj: {},
      dtapStage: dtapStage,
    };


    if (!this.targetObject.sitePath)
      throw new Error(`Target object ${this.targetObject.name} has no sitePath, cannot create a ContentPageRequest`);

    //TODO should preview handling be in preview.shtml or at least in one of our callers, passing pageRoot/pagSubPath as options?
    const url = this.#webRequest?.url ? new URL(this.#webRequest.url) : null;
    if (url?.pathname?.startsWith('/.publisher/preview/')) {
      this.pageRoot = url.origin + url.pathname.substring(0, url.pathname.indexOf('/', 22) + 1);
    } else {
      let objectRoot = this.targetSite.webRoot + encodeURI(this.targetObject.sitePath.slice(1));
      if (!objectRoot.endsWith('/'))
        objectRoot += '/';

      if (url) {
        //FIXME should we still consider ! URL parts ?
        //We'll copy the right number of path entries so we can follow slightly off path in the URL
        this.pageRoot = url.origin + url.pathname.split('/').slice(0, new URL(objectRoot).pathname.split('/').length - 1).join('/') + '/';
      } else { //static request
        this.pageRoot = objectRoot;
      }
    }

    this.pageSubPath = this.#webRequest?.url?.startsWith(this.pageRoot) ? decodeURIComponent(new URL(this.#webRequest.url).pathname.substr(new URL(this.pageRoot).pathname.length)) : "";
  }

  async _preparePageRequestBase() {
    this._applyTester = await getApplyTesterForObject(this.targetObject, { type: this._contentObject.type });
    this._renderinfo = await this._applyTester.getObjRenderInfo();
    //The translations need to know whether the site has a language at all, everything else defaults to 'en'
    const siteLangIfSet = await this._applyTester.getSiteLanguage({ allowMissing: true });
    this._siteLanguage = siteLangIfSet ?? "en"; //FIXME we need to be in a CodeContext and set tid!
    this._publicationSettings = await this._applyTester.getWebDesignInfo();
    this.#pageMetadata = new PageMetadata(await this._applyTester.getPageMetadata());

    if (!this._renderinfo.dynamicExecution)
      this.#webRequest = null;

    const seoSettings = {
      //We always use the target's web.config, no need to look that up
      ...await this.getInstance("platform:web.config", { source: "target" }),
      //Metadata is workflowed, but contentlinks take it from the target object
      ...await this.getInstance("platform:web.metadata"),
    };

    //base title for meta-title and pageHeading. folder title is a reasonable fallback for indexdocs but not for other files to prevent dupe titles
    const isIndex = this.targetFolder.indexDoc === this.targetObject.id;
    const baseTitle = (this.isLinkedContent ? this.targetObject.title : this._contentObject.title) || (isIndex ? this.targetFolder.title : "");

    //initialize the page metadata before returning the rendering function.
    this.pageMetadata.title = baseTitle;

    if (!this.targetObject.isFolder && seoSettings?.seoTitle)
      this.pageMetadata.title = seoSettings.seoTitle;
    if (!this.pageMetadata.title) { // still no title
      if (isIndex && this.targetFolder.id !== this.targetFolder.parentSite) // we're an index, but not in the root (we don't want to expose the site name)
        this.pageMetadata.title = this.targetFolder.title || this.targetFolder.name;
      else //fall back to file's name
        this.pageMetadata.title = this.targetObject.name;
    }

    this.pageMetadata.description = this.targetObject.description; //No fallback to folder. a folder's description is unlikely to apply to a file?
    this.pageMetadata.pageHeading = seoSettings?.pageHeading || baseTitle; //seoTitle is *not* a valid fallback for the printed title

    if (this.targetObject.isFile)
      this.pageMetadata.keywords = this.targetObject.keywords;

    if (seoSettings.canonical) {
      const canonicalTarget = (await openFileOrFolder(seoSettings.canonical, { allowMissing: true }))?.link;
      if (canonicalTarget)
        this.pageMetadata.canonicalUrl = canonicalTarget;
    }
    //TODO The form filetype should deal with this instead of hardcoding a type reference here
    if (!this.pageMetadata.canonicalUrl && (!this.webRequest || this.targetObject.type === "platform:filetypes.form"))
      this.pageMetadata.canonicalUrl = this.targetObject.link;

    // Build path to the target. We'll need it to initialize the breadcrumb and inital SEO settings
    this.targetPath.push(...await buildTargetPath(this.targetObject));

    // Language versions of this page, with the fallbacks from the parent folders up to the site root. An index document
    // without translations of its own represents its folder, so it gets the folder's translations
    // Use the site language as the translations library does: unknown (not 'en') if the site has no language
    const siteLang = siteLangIfSet ?? "";
    const parents = this.targetPath.slice(0, -1).map(entry => entry.id).reverse(); //closest first
    const { ownLang, translations } = await getTranslationsAndOwnLanguage(this.targetObject.id, { fallback: true, siteLang, parents, notSnapshot: true, parentIfNoOwn: isIndex, cacheSiteLangs: true });
    if (translations.length) {
      this.pageMetadata.translations = translations.map(translation => ({ ...translation, isCurrent: false }));
      if (ownLang) {
        this.pageMetadata.translations.push({ lang: ownLang, id: this.targetObject.id, link: this.targetObject.link, isFallback: false, isCurrent: true });
        this.pageMetadata.translations.sort(compareProperties(["lang"]));
      }
    }

    // Initialize robots tag
    const seoItems = (await whfsType("platform:web.config").enrich(this.targetPath.slice(0, this.targetPath.length - 1), "id", ["noIndex", "noFollow", "noArchive", "customRobots", "canonical"]));
    for (const seoItem of [...seoItems, seoSettings]) {
      if (seoItem.noIndex)
        this.pageMetadata.robotsTag.noIndex = true;
      if (seoItem.noFollow)
        this.pageMetadata.robotsTag.noFollow = true;
      if (seoItem.noArchive)
        this.pageMetadata.robotsTag.noArchive = true;
      if (seoItem.customRobots)
        this.pageMetadata.robotsTag.custom = seoItem.customRobots;
    }
    const baseProps = await this._applyTester.getBaseProperties();
    if (baseProps.noindex)
      this.pageMetadata.robotsTag.noIndex = true;
    if (baseProps.nofollow)
      this.pageMetadata.robotsTag.noFollow = true;
    if (baseProps.noarchive)
      this.pageMetadata.robotsTag.noArchive = true;

    // Initialize the breadcrumb
    const breadcrumb = this.pageMetadata.breadcrumb;
    for (const pathEntry of this.targetPath) {
      // Skip the target object if it's the index document of the target folder. And skip unlinked items which the web thinks Google may not like
      if (pathEntry.id === this.targetFolder.indexDoc || !pathEntry.link)
        continue;

      breadcrumb.push({
        "@type": "ListItem",
        item: pathEntry.link || undefined,
        name: pathEntry.title || pathEntry.name || undefined,
        position: breadcrumb.length + 1 //would seem redundant, but google's rich result validator will complain
      });
    }
  }

  /** @deprecated use getInstance instead */
  get contentObject() {
    return this._contentObject;
  }
  get webRequest() {
    return this.#webRequest;
  }
  get pageMetadata() {
    return this.#pageMetadata;
  }
  get statusCode() {
    return this._statusCode;
  }
  get isEditorPreview(): boolean {
    return this._isEditorPreview;
  }
  get isPublisherPreview(): boolean {
    return this._isPublisherPreview;
  }

  get siteLanguage() {
    return this._siteLanguage;
  }

  /** Initialize the current context for this request. Apply getTid language and assetBaseRoot */
  applyToCurrentContext(): void {
    setTidLanguage(this.siteLanguage);
    setAssetBase(this.targetSite.cdnBaseURL || "");
  }

  /** Insert a callback for use during rendering
   * @deprecated WH6.0: Insert Litties, not raw string, to ensure encoding is properly considered
  */
  insertAt(where: ResponseInsertPoints, what: LegacyResponseInsertable): void;

  /** Insert a callback for use during rendering
  */
  insertAt(where: ResponseInsertPoints, what: ResponseInsertable): void;

  /** Insert a callback for use during rendering */
  insertAt(where: ResponseInsertPoints, what: LegacyResponseInsertable | ResponseInsertable): void {
    if (!this.__insertions[where])
      this.__insertions[where] = [];

    this.__insertions[where].push(what); //ensured above
  }

  /** Set data to be sent to the client's browser */
  setFrontendData<Type extends keyof FrontendDataTypes>(dataObject: Type, data: FrontendDataTypes[Type]) {
    parseModuleQualifiedName(dataObject);
    // TODO why isn't typescript accepting this?
    // this.frontendConfig[dataObject] = data;
    this.frontendConfig = {
      ...this.frontendConfig,
      [dataObject]: data
    };
  }

  /** Get data sent to the pagebuilder */
  getPageBuilderData<Type extends keyof PageBuilderDataTypes>(dataObject: Type): PageBuilderDataTypes[Type] | undefined {
    parseModuleQualifiedName(dataObject);
    return this.pageBuilderData[dataObject] as PageBuilderDataTypes[Type] | undefined;
  }

  /** Set data to be sent to the pagebuilder for processing/tweaking the final page */
  setPageBuilderData<Type extends keyof PageBuilderDataTypes>(dataObject: Type, data: PageBuilderDataTypes[Type]) {
    parseModuleQualifiedName(dataObject);
    this.pageBuilderData[dataObject] = data;
  }

  /** Get the default source for a given whfsType, considering workflows and contentlinks
   * @returns target | content - the source to use
  */
  private getSourceFor<const Type extends keyof WHFSTypes | string & {}>(type: string extends Type ? Type : WHFSTypeName): "target" | "content" {
    /* If we're publishing a contentlink (which will be the target object) and the whfsType is marked for contentlinks, take that.
       Otherwise the workflow flag determines whether we take the version (contentobject) or the object in the site (targetobject) */
    const typeinfo = getType(type);
    return typeinfo?.workflow && !(this.targetObject.type === "platform:filetypes.contentlink" && typeinfo?.contentlink) ? "content" : "target";
  }

  /** Get the instance id to use for a given whfsType, considering workflows and contentlinks
   * @returns the whfsobject id
  */
  getInstanceSource<const Type extends keyof WHFSTypes | string & {}>(type: string extends Type ? Type : WHFSTypeName): number {
    return this.getSourceFor(type) === "target" ? this.targetObject.id : this._contentObject.id;
  }

  /** Get data for a whfsType. Considers versioning and contentlinks to ensure the right version is picked
   * @param type - The whfsType to get data for
   * @param options.source - Override the source for the data. Usually you should let WebHare autoselect the right source or fix the type's metadata if it gets it wrong
   */
  async getInstance<const Type extends keyof WHFSTypes | string & {}>(type: string extends Type ? Type : WHFSTypeName, options?: { source?: "target" | "content" }): Promise<[Type] extends [WHFSTypeName] ? WHFSTypes[Type]["GetFormat"] : InstanceData> {
    const source = (options?.source || this.getSourceFor(type)) === "target" ? this.targetObject : this._contentObject;
    return whfsType(type).get(source.id);
  }

  /** Load the function that can actually generate pages for us */
  async getPageRenderer(): Promise<ContentBuilderFunction> { //TODO should we keep this as a separate API - why not just invoke the renderer directly, as all callers do that anyway
    //TODO rename 'renderer:' to 'buildPage:' ?  rename ContentBuilderFunction although I see what it's doing there?
    if (this._renderinfo?.onRenderContent) { //JS renderer is always preferred
      const renderer: ContentBuilderFunction = await importJSFunction<ContentBuilderFunction>(this._renderinfo.onRenderContent);
      return renderer;
    }

    if (this._renderinfo.dynamicExecution) {
      let dynexec = this._renderinfo.dynamicExecution;
      if (this._renderinfo.hsPageObjectType) { // looks like a <bodyrenderer override over a <dynamicexecution
        dynexec = {
          ...dynexec,
          webpageobjectname: this._renderinfo.hsPageObjectType, // in this case we want to run the dynamic execution but with the HS page object specified in the bodyrenderer
          startmacro: "",
          routerfunction: "",
        };
      }
      return (request: ContentPageRequest) => runHareScriptPage(request, { dynamicExecution: dynexec });
    }

    if (this._renderinfo.hsPageObjectType) {
      return (request: ContentPageRequest) => runHareScriptPage(request, { hsPageObjectType: this._renderinfo.hsPageObjectType });
    }

    const typeInfo = await describeWHFSType(this._applyTester.type);
    if (typeInfo?.metaType === "widgetType") { //a widget can be rendered as a HTML fragment
      return async (_request: ContentPageRequest) => {
        const data = await whfsType(this._applyTester.type).get(this._contentObject.id);
        //TODO do we need an API to get the dbLoc for renderHSWidget (and later similar?) calls?
        const widget = await this.renderWidget({ whfsType: this._applyTester.type, data, [dbLoc]: getWebHareDBLocation(this._contentObject) });
        this.pageMetadata.htmlClasses.push('wh-widgetpreview');
        return this.render({ body: widget });
      };
    }

    //It's possible a filetype has no renderer at all.. the webdesign may handle it by itself based on type id (often done for contentlistings)
    return (request: ContentPageRequest) => request.buildWebPage(litty``);
  }

  /** Add a structured data item to the page metadata. This API is the only supported way for widgets to supply structured data */
  addStructuredData(item: StructuredDataItem) {
    this.pageMetadata.structuredData.push(item);
  }

  /** Initialize plugins */
  async initializePlugins() {
    if (this.didInitializePlugins)
      return;

    this.didInitializePlugins = true;
    for (const plugin of this._publicationSettings.plugins) {
      if (plugin.composer_hook) {
        await (await importJSFunction<PagePluginFunction>(plugin.composer_hook))({ settings: plugin.datas }, this);
      }
    }
  }

  /** Render the given HTML using the proper onRenderPage call (aka WebDesign in HareScript)
   * @param page - Generated HTML to embed (generally into the `<main>` container of the page)
  */
  async buildWebPage(page: Litty): Promise<WebResponse> {
    //FIXME wrap with content-top/content-bottom insert points
    this._page = page;
    if (this._publicationSettings.objectName) {
      using timer = this.timings?.startTimer("wrapHSWebdesign");
      void (timer);
      return await wrapHSWebdesign(this);
    }

    // Now that we're pretty sure we'll be generating HTML, initialize plugins
    await this.initializePlugins();

    if (!this._publicationSettings.onRenderPage) {
      if (this._publicationSettings.siteResponseFactory) {
        //legacy support for old-style SiteResponse factories, will be removed after WH6
        const factory = await importJSFunction<WebDesignFunction<object>>(this._publicationSettings.siteResponseFactory);
        const settings = new SiteResponseSettings;
        settings.assetpack = this._publicationSettings.assetPack;
        settings.witty = this._publicationSettings.witty;
        const assetPackInfo = getExtractedConfig("assetpacks").find(_ => _.name === this._publicationSettings.assetPack);
        settings.supportedlanguages = assetPackInfo?.supportedLanguages || [];
        settings.lang = this._siteLanguage;

        const response = await factory(this, settings);
        response.appendHTML(await littyToString(page));
        return await response.finish();
      }
      throw new Error(`buildWebPage is not available for webdesigns that have not switched to it yet`);
    }

    //TODO this is a bit of a hack to get the data for the new renderer
    const onRenderPage = await importJSFunction<PageBuilderFunction>(this._publicationSettings.onRenderPage);
    using timer = this.timings?.startTimer("onRenderPage");
    void (timer);
    let buildResult = await onRenderPage(this);

    if (this._publicationSettings.minify
      && !debugFlags["no-minify"]
      && buildResult.headers.get("Content-Type")?.split(';')[0] === "text/html") {
      //TODO skip for large HTML files (eg over 256KB) as you probably won't care for minification then anyway
      using minifyTimer = this.timings?.startTimer("minify");
      void (minifyTimer);

      /* https://github.com/j9t/minifier-benchmarks is interesting.
         @minify-html/node is fastest but appears unmaintained and has issues, mostly around removing default attribute values, that affect CSS selectors
         @swc/html is second best in performance. check here https://github.com/swc-project/extra-bindings/blob/main/packages/html/index.ts for options
                   and see https://github.com/swc-project/swc/blob/a71c8eba7b0ef4280b8866cd8e6eebc5be10f0dc/crates/swc_html_minifier/src/option.rs for some more documentation
      */
      const source = await buildResult.text();
      const minified = await minify(source, {
        collapseWhitespace: true,
        minifyCSS: true,
        minifyJS: true,
        removeAttributeQuotes: true,
      });
      buildResult = createWebResponse(minified, {
        status: buildResult.status,
        headers: buildResult.headers,
      });
    }

    return buildResult;
  }

  /** @deprecated createComposer is going away after WH6 */
  async createComposer() {
    //only stub what we need for backwards compatibility
    let html = '';
    return {
      insertAt: (where: ResponseInsertPoints, what: LegacyResponseInsertable | ResponseInsertable) => {
        //Using 'as' to work around insertAt not publishing an overload accepting both types
        this.insertAt(where, what as ResponseInsertable);
      },
      appendHTML: (data: string) => {
        html += data;
      },
      finish: async () => {
        return await this.buildWebPage(rawLitty(html));
      },
      setFrontendData: this.setFrontendData.bind(this),
    };
  }

  private _page?: Litty;
  get content(): Litty {
    return this._page ?? throwError("Page not set?");
  }

  plugins: {
    [Api in keyof WebdesignPluginAPIs]?: PluginInterface<WebdesignPluginAPIs[Api]>;
  } = {};

  //FIXME private but hswebdesigndriver needs to be able to read the insertions to do its rendering
  async __renderInserts(point: ResponseInsertPoints): Promise<Litty> {
    const output = new Array<Litty>();
    for (const insert of this.__insertions[point] || []) {
      const asAwaitable = typeof insert === "function" ? insert() : insert;
      const asValue = isPromise(asAwaitable) ? await asAwaitable : asAwaitable;
      const asLitty = typeof asValue === "string" ? rawLitty(asValue) : asValue;
      output.push(asLitty);
    }
    return litty`${output}`;
  }

  private renderRobotsTag() {
    const tagParts: string[] = [];
    for (const usualProp of ["noIndex", "noFollow", "noArchive", "noImageIndex", "noSnippet"])
      if (this.pageMetadata.robotsTag[usualProp as keyof typeof this.pageMetadata.robotsTag])
        tagParts.push(usualProp.toLowerCase());

    if (this.pageMetadata.robotsTag.noIndex && !this.pageMetadata.robotsTag.noFollow)
      tagParts.push("follow"); //various sources seem to recommend explicitly setting follow/nofollow after a noindex, and it shouldn't do harm

    if (this.pageMetadata.robotsTag.unavailableAfter)
      tagParts.push("unavailable_after:" + this.pageMetadata.robotsTag.unavailableAfter.toZonedDateTimeISO("UTC").toString({
        calendarName: "never",
        smallestUnit: "second",
        timeZoneName: "never",
        offset: "never",
      }));

    if (this.pageMetadata.robotsTag.custom)
      tagParts.push(this.pageMetadata.robotsTag.custom);

    const tag = tagParts.join(",");
    if (tag)
      return litty`<meta name="robots" content="${tag}">`;
    return '';
  }

  /** Render the hreflang links to the language versions of this page */
  private renderAlternateLinks(): Litty | "" {
    //Only real translations: a parent folder's translation isn't a version of this page. Unpublished ones would be a 404
    const alternates = this.pageMetadata.translations.filter(translation => !translation.isFallback && translation.link);
    //Google requires the page to list itself too, and a list with just the page itself is pointless
    if (alternates.length < 2 || !alternates.some(translation => translation.isCurrent))
      return '';
    //TODO these links are published with the page, but only setTranslations republishes the other members. They go stale
    //     when a translation is unpublished, moved, renamed or deleted
    //TODO if the canonical URL points to another page, hreflang links on this page contradict it. Leave them out then?
    return litty`${alternates.map(translation => litty`<link rel="alternate" hreflang="${translation.lang}" href="${translation.link!}">`)}`;
  }

  private async renderBodyFinale(): Promise<Litty> {
    const schemaOrgItems = this.#pageMetadata.getFinalStructuredData();
    // IF (IsRequest() AND IsWHDebugOptionSet("win"))
    //   PrintInvokedWitties();
    //used by dev plugins to ensure they really run last and can catch any resources loaded by body-bottom

    return litty`
      ${this.__insertions["body-bottom"] ? await this.__renderInserts("body-bottom") : ''}
      ${this.pageMetadata.consilioFields && Object.keys(this.pageMetadata.consilioFields).length > 0 ?
        litty`<script type="application/x-hson" id="wh-consiliofields">${rawLitty(stringify(toSnakeCase(this.pageMetadata.consilioFields), { target: "script" }))}</script>` : ''}
      ${this.__insertions["body-devbottom"] ? await this.__renderInserts("body-devbottom") : ''}
      <script type="application/ld+json">${rawLitty(stringify(schemaOrgItems, { target: "script" }))}</script>`;
  }

  private async buildPage(head: Litty | undefined, body: Litty, settings: SiteResponseSettings): Promise<Litty> {
    const assetpacksettings = getExtractedConfig("assetpacks").find(assetpack => assetpack.name === settings.assetpack);
    if (!assetpacksettings)
      throw new Error(`Settings for assetpack '${settings.assetpack}' not found`);

    const ogData = getOpenGraphData(this.pageMetadata, this.targetSite.webRoot);
    if (ogData.length)
      this.pageMetadata.registerHTMLPrefix("og", "http://ogp.me/ns#");

    return litty`<!DOCTYPE html>
<html lang="${settings.lang}"
      dir="${this.pageMetadata.htmlDirection}"
      ${this.pageMetadata.htmlClasses ? litty`class="${this.pageMetadata.htmlClasses.join(" ")}"` : ''}
      ${this.pageMetadata.htmlPrefixes.length ? litty`prefix="${this.pageMetadata.htmlPrefixes.map(([prefix, namespace]) => `${prefix}: ${namespace}`).join(" ")}"` : ''}
      ${Object.entries(this.pageMetadata.htmlDataSet).length ? Object.entries(this.pageMetadata.htmlDataSet).map(([key, value]) => litty`data-${nameToKebabCase(key)}="${value}" `) : ''}
      data-wh-ob="${getWHFSObjRef(this.targetObject)}">
  <head>
    <meta charset="utf-8">
    <title>${this.pageMetadata.title}</title>
    ${this.pageMetadata.viewport ? litty`<meta name="viewport" content="${this.pageMetadata.viewport}">` : ''}
    ${this.__insertions["dependencies-top"] ? await this.__renderInserts("dependencies-top") : ''}
    ${litty`<script type="application/json" id="wh-config">${rawLitty(stringify(this.frontendConfig, { target: "script", typed: true }))}</script>`}
    ${    /* TODO cachebuster /! support
      IF(cachebuster !== "")
        bundlebaseurl := "/!" || EncodeURL(cachebuster) || bundlebaseurl;
    */
      rawLitty(getAssetPackIntegrationCode(settings.assetpack, { designRoot: this.targetSite.cdnBaseURL }))}
    ${this.__insertions["dependencies-bottom"] ? await this.__renderInserts("dependencies-bottom") : ''}
    ${this.pageMetadata.description ? litty`<meta name="description" content="${this.pageMetadata.description}">` : ''}
    ${this.pageMetadata.keywords ? litty`<meta name="keywords" content="${this.pageMetadata.keywords}">` : ''}
    ${this.pageMetadata.canonicalUrl ? litty`<link rel="canonical" href="${this.pageMetadata.canonicalUrl}">` : ''}
    ${this.renderAlternateLinks()}
    ${ogData.map(item => litty`<meta property="${item.property}" content="${item.content}">`)}
    ${head ?? ''}
    ${this.renderRobotsTag()}
    </head>
    <body>
      ${this.__insertions["body-top"] ? await this.__renderInserts("body-top") : ''}
      ${body}
      ${await this.renderBodyFinale()}
    </body>
  </html>`;
  }

  /** Render our head&body into a full HTML page*/
  async render(content: {
    head?: Litty;
    body: Litty;
  }): Promise<WebResponse> {
    const settings = new SiteResponseSettings;
    settings.assetpack = this._publicationSettings.assetPack;
    settings.witty = this._publicationSettings.witty;

    const assetPackInfo = getExtractedConfig("assetpacks").find(_ => _.name === this._publicationSettings.assetPack);
    settings.supportedlanguages = assetPackInfo?.supportedLanguages || [];
    settings.lang = this._siteLanguage;

    const final = await this.buildPage(content.head, content.body, settings);
    return createWebResponse(await littyToString(final), {
      status: this.statusCode
    });
  }

  /** Render a page using a HareScript router
   * @param routerFunction - The name of the HareScript router function or page object to invoke.
   * @param routerArg - Optional argument to pass to the router function or page object
   */
  async renderUsingHareScriptRouter(routerFunction: string, ...args: unknown[]): Promise<WebResponse> {
    return runHareScriptPage(this, { pageRouter: { funcname: routerFunction, args } });
  }

  /** Get a plugin by its API type
   *
   * @param api - The API type of the plugin to retrieve
   * @returns The plugin implementing the specified API, or null if no such plugin exists.
   * @throws Error if plugins have not been initialized yet (by calling initializePlugins()). A onRenderPage doesn't need to invoke this, but a onRenderContent should (as we delay initialization until we're sure we'll be building HTML)
   */
  getPlugin<PluginType extends keyof WebdesignPluginAPIs>(api: PluginType): WebdesignPluginAPIs[PluginType] | null {
    if (!this.didInitializePlugins)
      throw new Error(`A onRenderContent must call initializePlugins() before plugins can be accessed`);

    return this.plugins[api]?.api || null;
  }

  /** Add a plugin
   *
   * @param api - The API type of the plugin to add
   * @param plugin - The plugin implementing the specified API
   */
  addPlugin<PluginType extends keyof WebdesignPluginAPIs>(api: PluginType, plugin: WebdesignPluginAPIs[PluginType]) {
    if (!this.didInitializePlugins)
      throw new Error(`A onRenderContent must call initializePlugins() before plugins can be accessed`);

    this.plugins[api] = { api: plugin };
  }

  /** Get the RTD type that applies to the target object (set by \<rtddoc>), or null if none applies */
  async #getPageRTDType(): Promise<string | null> {
    this.#pageRTDType ??= this._applyTester.getRTDTypeSettings().then(settings => settings?.rtdtype ?? null);
    return this.#pageRTDType;
  }

  /** Render a rich text document
      @param rtd - The document to render
      @param options - Rendering options
      @param options.rtdType - RTD type to render with. Defaults to the RTD type of the RTD containing the current widget, or the RTD type of the page (set by \<rtddoc>) */
  async renderRTD(rtd: RichTextDocument, options?: RenderRTDOptions): Promise<Litty> {
    return this.#renderRTD(rtd, options?.rtdType || await this.#getPageRTDType());
  }

  async #renderRTD(rtd: RichTextDocument, rtdType: string | null): Promise<Litty> {
    //FIXME need an equivalent for overriding RTD rendering. HareScript does webdesign->rtd_rendering_engine BUT in TS we won't have the webdesign yet during pagerendering. So applytester needs to ship it
    const parsedWith = this._publicationSettings.maxContentWidth.match(/^(\d+)px$/);
    const maxImageWidth = parsedWith ? parseInt(parsedWith[1]) : undefined;
    return renderRTD(this.#getPartRequestForRTD(rtdType), rtd, { maxImageWidth, resolveLink: this.resolveLink.bind(this), structure: rtdType ? getRTDTypeStructure(rtdType) : null });
  }

  /** Get the request to pass to widgets inside an RTD, so RTDs rendered by those widgets default to the same RTD type */
  #getPartRequestForRTD(rtdType: string | null): PagePartRequest {
    const partRequest: PagePartRequest = new Proxy(this, {
      get: (target, prop) => {
        if (prop === "renderRTD")
          return (rtd: RichTextDocument, options?: RenderRTDOptions) => target.#renderRTD(rtd, options?.rtdType || rtdType);
        if (prop === "renderWidget")
          return (widget: RenderableWidget) => target.#renderWidget(partRequest, widget);

        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    return partRequest;
  }

  //FIXME need a better match for the widget type
  async renderWidget(widget: RenderableWidget): Promise<Litty> {
    return this.#renderWidget(this, widget);
  }

  /** Render a widget, passing partRequest to its renderer */
  async #renderWidget(partRequest: PagePartRequest, widget: RenderableWidget): Promise<Litty> {
    const renderer = await this._applyTester.getWidgetSettings(widget.whfsType);
    if (!renderer.onRenderWidget) {
      if (renderer.renderHS) {
        if (!(widget[dbLoc]?.source === 2 || widget[dbLoc]?.source === 1))
          throw new Error(`Widget ${widget.whfsType} has a HS renderer but no JS renderer and is not sourced from a database, so we can't render it`);

        const result = await renderHSWidget(this, widget.whfsType, widget[dbLoc]);
        return result.content;
      }
      throw new Error(`Widget ${widget.whfsType} does not have a renderer and cannot be rendered`);
    }

    const renderFunction = await importJSFunction<WidgetBuilderFunction>(renderer.onRenderWidget);
    //TODO give a minimized interface/proxy as widgets are known to be eager to reach into other details
    const result = await renderFunction(partRequest, widget.data);
    if (!isLitty(result))
      throw new Error(`Widget renderer '${renderer.onRenderWidget}' failed to return a proper Litty template`);
    return result;
  }

  async resolveLink(link: IntExtLink): Promise<string | null> {
    const plugins = getExtractedConfig("plugins");
    const context = {
      language: this.siteLanguage,
      applyTester: this._applyTester,
      targetObject: this.targetObject,
      targetSite: this.targetSite,
    };
    let whfsPath: string | null = null;
    for (const linkType of plugins.linkTypes) {
      const isWhfs = linkType.startsWith.startsWith("whfs:");
      let isMatch = false;
      if (isWhfs && link.internalLink) {
        whfsPath ??= "whfs:" + toCLocaleLowercase((await db<PlatformDB>()
          .selectFrom("system.fs_objects")
          .where("id", "=", link.internalLink).
          select(selectFSWHFSPath().as("whfspath")).
          executeTakeFirst())?.whfspath ?? "");
        isMatch = whfsPath.startsWith(toCLocaleLowercase(linkType.startsWith));
      } else if (!isWhfs && link.externalLink)
        isMatch = link.externalLink.startsWith(linkType.startsWith);
      if (isMatch && linkType.onResolve) {
        const func = await importJSFunction<LinkResolverFunction>(linkType.onResolve);
        return await func(context, link);
      }
    }
    return await link.resolve();
  }
}

/** Create a request for a WHFS object (eg. a page in the CMS/Publisher)
 * @param options - Options for creating the content page request, such as the associated WebRequest.
 * @param toRender - The WHFS object to create the request for
 */
export async function createContentPageRequest(toRender: WHFSObject, options?: ContentPageRequestOptions): Promise<ContentPageRequest> {
  //Chase down the objects
  const isLinkedContent = toRender.type === "platform:filetypes.contentlink" || toRender.type === "platform:filetypes.abtest";
  const targetObject = toRender.snapshotFor ? await openFileOrFolder(toRender.snapshotFor, { allowHistoric: true }) : toRender;
  const contentObject = toRender.isFile && toRender.type === "platform:filetypes.contentlink" ? await openFileOrFolder(toRender.target?.internalLink ?? throwError(`Contentlink #${toRender.id} lost its target`)) : toRender;

  if (!targetObject.parentSite)
    throw new Error(`Target '${targetObject.whfsPath}' (#${targetObject.id}) is not in a site (toRender: ${toRender.id})`);

  const targetSite = await openSite(targetObject.parentSite);
  const targetFolder = targetObject.isFolder ? targetObject as WHFSFolder : targetObject.parent ? await openFolder(targetObject.parent) : null; //parent must exist if we're in a site.
  if (!targetFolder)
    throw new Error(`Target folder #${targetObject.parent}) not found`);

  const req = new CPageRequest(targetSite, targetFolder, targetObject, contentObject, { isLinkedContent, ...options });
  await req._preparePageRequestBase();
  return req;
}

/** The pagepart request is the part of the PageRequest API that's reasonable safe to use for widgets and RTDs */
export type PagePartRequest = Pick<CPageRequest,
  "renderRTD" | "renderWidget" | "resolveLink" | "pageRoot" | "pageSubPath" |
  "targetFolder" | "targetObject" | "targetSite" | "targetPath" | "siteLanguage" |
  "isLinkedContent" | "isEditorPreview" | "isPublisherPreview" | "webRequest" | "getInstance" | "getInstanceSource" | "timings" | "addStructuredData" |
  "getPlugin" | "setFrontendData" | "setPageBuilderData" | "insertAt" | "pageMetadata">; //TODO need something to determine emailwidgets. IsTargetEmail() ?

/** The ContentPageRequest is offered to page renderers (onRenderContent, generally depends on the file type) */
export type ContentPageRequest = PagePartRequest & Pick<CPageRequest, "buildWebPage" | "initializePlugins" | "applyToCurrentContext" | "renderUsingHareScriptRouter">;

export type ContentPageRequestWithRenderer = ContentPageRequest & Pick<CPageRequest, "getPageRenderer">; //not sure if getPageRenderer will remain as a separate API

/** The PageBuildRequest is offered to the page builder (onRenderPage, replaces what HareScript called the 'webdesign') */
export type PageBuildRequest = PagePartRequest & Pick<CPageRequest, "render" | "content" | "getPageBuilderData">;
/** The PagePluginRequest is offered to plugins to integrate into a page */
export type PagePluginRequest = PagePartRequest & Pick<CPageRequest, "addPlugin">;

/** @deprecated SiteRequest will be removed after WH6 */
export type SiteRequest = Pick<CPageRequest, "createComposer" | "contentObject" | "targetSite" | "targetObject" | "targetFolder" | "webRequest">;

/** @deprecated ResponseBuilder experiment failed. Replace with SiteRequest  */
export type ResponseBuilder = Omit<PageBuildRequest, "_prepareResponse" | "_insertions" | "_frontendConfig">;

/** Options for renderContentPage */
export type RenderContentPageOptions = {
  /** URL to render the page for: the page's own URL or, for a page with captureSubPaths, a URL below it. Defaults to the page's link.
   * Dynamic pages see it as a GET request for this URL, static pages ignore it. */
  url?: string;
  /** Render the page for the Publisher preview (see ContentPageRequest.isPublisherPreview) */
  isPublisherPreview?: boolean;
};

/** Render a WHFS page in its own site and design, the way WebHare would serve it at a URL.
 * Internal for now: not exported from @webhare/router until we know how it fits with other page rendering APIs
 * @param page - The page to render. A draft or older version renders that version in the place of the file it belongs to
 * @param options - Rendering options
 * @returns The response the page renderer built
 * @remarks This sets the language for translated texts (getTid) and the asset base of the current code context to those of the page's site.
 *   Run it in a separate code context if the caller needs to keep its own.
 *   The page gets a new GET request for the URL without any headers or cookies, so it renders as if an anonymous visitor requested it,
 *   even when the caller (eg. an editor previewing a file) is signed in on that site. Pages that depend on the visitor (eg. wrdauth or
 *   Accept-Language) won't see that state
 */
export async function renderContentPage(page: WHFSObject, options?: RenderContentPageOptions): Promise<WebResponse> {
  const url = options?.url ?? page.link ?? (page.snapshotFor ? (await openFileOrFolder(page.snapshotFor, { allowHistoric: true })).link : null);
  if (!url)
    throw new Error(`Page '${page.whfsPath}' (#${page.id}) has no URL to render it for`);

  const req = await createContentPageRequest(page, { webRequest: new IncomingWebRequest(url), isPublisherPreview: options?.isPublisherPreview });
  const renderer = await (req as CPageRequest).getPageRenderer();
  req.applyToCurrentContext();
  return await renderer(req);
}
