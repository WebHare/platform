import type { CSPApplyTo, CSPApplyRule, CSPApplyToTo, RawPluginSettings, CSPDynamicExecution, CSPBaseProperties, CSPPlugin, CSPRtddoc, CSPRTDStructure } from "./siteprofiles";
import { db, type Selectable } from "@webhare/whdb";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { isLike, isNotLike } from "@webhare/hscompat/src/strings";
import { emplace, nameToSnakeCase, omit, pick, slugify, toCamelCase, toCLocaleLowercase } from "@webhare/std";
import { getExtractedConfig, getExtractedHSConfig } from "@mod-system/js/internal/configuration";
import { openFileOrFolder, openFolder, type WHFSFolder, type WHFSObject } from "./objects";
import type { SiteRow } from "./sites";
import type { CookieOptions } from "@webhare/dompack/src/cookiebuilder";
import { tagToJS } from "@webhare/wrd/src/wrdsupport";
import { selectSitesWebRoot } from "@webhare/whdb/src/functions";
import { parseModuleQualifiedName } from "@webhare/services/src/naming";
import type { GlobalRight, TargettedRight } from "@webhare/auth";
import { describeWHFSType, getType } from "./describe";
import { resolveResource } from "@webhare/services";
import type { ApplyAuth, ApplySetMetadata } from "@mod-platform/generated/schema/siteprofile";
import { whfsType, type WHFSTypeInfo, type WHFSTypeName } from "@webhare/whfs/src/contenttypes";
import { lookupURL, type LookupURLOptions } from "./lookupurl";
import { isHistoricWHFSSpace } from "./path-support";
import { whconstant_whfsid_repository } from "@mod-system/js/internal/webhareconstants";

export interface WebDesignInfo {
  objectname: string;
  witty: string;
}

export type WRDAuthPluginSettings = {
  wrdSchema: string | null;
  loginPage: string | null;
  cookieName: string;
  customizer: string | null;
  cookieDomain: string | null;
  sameSite: CookieOptions["sameSite"];
  supportObjectName: string | null;
  cacheFields: string[] | null;
  firstLoginField: string | null;
  lastLoginField: string | null;
  /** Lifetime of password reset links in minutes, if configured */
  passwordResetLifetime: number | null;
};

interface PluginData extends CSPPlugin {
  datas: RawPluginSettings[];
}

interface SiteApplicabilityInfo {
  siteprofileids: number[];
  roottype: number;
  sitedesign: string;
}

///describe a specific site for apply testing
async function getSiteApplicabilityInfo(siteid: number | null): Promise<SiteApplicabilityInfo> {
  const match = getExtractedHSConfig("siteprofilerefs").find(_ => _.id === siteid);
  return match ? pick(match, ["siteprofileids", "roottype", "sitedesign"]) : { siteprofileids: [], roottype: 0, sitedesign: "" };
}

function matchPathRegex(pattern: string, path: string | null): boolean {
  if (path === null)
    return false;

  const compiledpattern = new RegExp(pattern, 'i');
  return compiledpattern.test(path);
}

interface BaseInfo extends SiteApplicabilityInfo {
  site: SiteRow | null;
  obj: WHFSObject | null;
  parent: WHFSFolder;
  isfile: boolean;
  type: string;
  typeneedstemplate: boolean;
  /** Name, set for mocked objects */
  name?: string;
}

function isResourceMatch(rule_siteprofileids: number[], test_siteprofileids: number[]) {
  // RETURN Length(rule_siteprofileids) = 0 //applies everywhere
  //  OR Length(ArrayIntersection(rule_siteprofileids, test_siteprofileids)) > 0;
  return rule_siteprofileids.length === 0 //Rule applies everywhere
    || rule_siteprofileids.filter(_ => test_siteprofileids.includes(_)).length > 0; //intersection between sets
}

export function parseYamlPluginConfig<T = Record<string, unknown>>(rows: RawPluginSettings[], options?: { resolveAttributes?: string[] }): T {
  const settings: Record<string, unknown> = {};
  for (const row of rows) {
    for (const [field, value] of Object.entries(row)) {
      if (field === "source")
        continue;

      if (options?.resolveAttributes?.includes(field))
        settings[field] = resolveResource(row.source.siteProfile, value as string);
      else
        settings[field] = value;
    }
  }
  return settings as T;
}

/** Expand the [sitename] and [siteslug] variables in wrdauth settings. Must match ExpandContextVariables in mod::wrd/lib/internal/auth/pluginhelpers.whlib */
function expandSiteVariables(value: string, siteName: string): string {
  if (!value.includes("["))
    return value;

  return value.
    replaceAll("[sitename]", () => siteName).
    replaceAll("[siteslug]", () => toCLocaleLowercase(siteName.replaceAll(" ", "-"))).
    replaceAll("[[", "["); //support simple escaping
}

/** Get the wrdauth settings
 * @param rows - Plugin settings from the siteprofiles
 * @param siteName - Name of the site the settings apply to, for the [sitename] and [siteslug] variables
 */
export function getWRDPlugindata(rows: RawPluginSettings[], siteName: string): WRDAuthPluginSettings {
  const data = parseYamlPluginConfig<ApplyAuth>(rows, { resolveAttributes: ["supportObjectName", "customizer", "authPagesWitty"] });

  const wrdSchema = expandSiteVariables(data?.wrdSchema as string || "", siteName) || null;
  // TODO More users should probably rely on automatic cookieName selection!
  const cookieName = expandSiteVariables(data?.cookieName as string || "", siteName) || (wrdSchema ? "webharelogin-" + slugify(wrdSchema.replaceAll(":", "-")) : "webharelogin");

  /* Unparsed so far:
  - servicemailtemplate := siteprofile->ParseFSPath(node, "servicemailtemplate")
  - routerfeatures := ParseXSList(node->GetAttribute("routerfeatures"))
  - authpageswitty := siteprofile->ParseFSPath(node, "authpageswitty")
*/
  return {
    wrdSchema,
    loginPage: data?.loginPage as string || null,
    cookieName,
    supportObjectName: data?.supportObjectName as string || null,
    customizer: data?.customizer as string || null,
    cookieDomain: data?.cookieDomain as string || null,
    cacheFields: data?.cacheFields as string[] || null,
    sameSite: (data?.sameSite || "Lax") as CookieOptions["sameSite"],
    firstLoginField: data?.firstLoginField ? tagToJS(data?.firstLoginField as string) : null,
    lastLoginField: data?.lastLoginField ? tagToJS(data?.lastLoginField as string) : null,
    passwordResetLifetime: data?.passwordResetLifetime ?? null
  };
}

async function getBaseInfoForMockedApplyCheck(parent: WHFSFolder, isFolder: boolean, type: string, name: string): Promise<BaseInfo> {
  const siteapply = await getSiteApplicabilityInfo(parent.parentSite);
  let site: SiteRow | null = null;
  if (parent.parentSite) {
    site = await db<PlatformDB>().selectFrom("system.sites").
      selectAll().
      select(selectSitesWebRoot().as("webroot")).
      where("id", "=", parent.parentSite).executeTakeFirst() ?? null; //TODO why doesn't getSiteApplicabilityInfo give us what we need here
  }

  let typeneedstemplate = false;
  if (!isFolder) {
    const typeinfo = await describeWHFSType(type, { allowMissing: true });
    if (typeinfo?.metaType === "fileType" && typeinfo.isWebPage)
      typeneedstemplate = true;
  }

  return {
    ...siteapply,
    obj: null,
    site,
    parent,
    isfile: !isFolder,
    type,
    typeneedstemplate,
    name,
  };
}

function isNotLikeMask(input: string | null, mask: string): boolean {
  return input === null || isNotLike(input.toUpperCase(), mask.toUpperCase());
}

async function getHistoricBaseInfo(obj: WHFSObject): Promise<BaseInfo> {
  let origparentid: number = 0, currentname = '';

  const recycleinfo = await db<PlatformDB>().selectFrom("system.fs_history").
    select(["fs_object", "currentname", "currentparent"]).
    where("fs_object", "=", obj.id).
    where("type", "=", 0).
    execute();

  if (recycleinfo.length !== 1 || !recycleinfo[0].currentparent) {
    origparentid = whconstant_whfsid_repository;
    currentname = obj.name;
  } else {
    origparentid = recycleinfo[0].currentparent;
    currentname = recycleinfo[0].currentname;
  }

  //TODO chase parents that are already deleted/historic
  const origparent = await openFolder(origparentid, { allowHistoric: true });
  return getBaseInfoForMockedApplyCheck(origparent, obj.isFolder, obj.type, currentname);
}

export async function getBaseInfoForApplyCheck(obj: WHFSObject, options?: { type?: WHFSTypeName }): Promise<BaseInfo> {
  if (isHistoricWHFSSpace(obj.whfsPath)) {
    if (obj.snapshotFor) {
      const snapshotSource = await openFileOrFolder(obj.snapshotFor);
      if (!isHistoricWHFSSpace(snapshotSource.whfsPath)) //prevents loops (TODO deal with snapshot target being in the recycle bin)
        return await getBaseInfoForApplyCheck(await openFileOrFolder(obj.snapshotFor, { allowHistoric: true }), options);
    }
    return await getHistoricBaseInfo(obj);
  }

  const siteapply = await getSiteApplicabilityInfo(obj.parentSite);
  let site: SiteRow | null = null;
  if (obj.parentSite) { //TODO Caller should be able to supply this if it already knows
    site = await db<PlatformDB>().selectFrom("system.sites").
      selectAll().
      select(selectSitesWebRoot().as("webroot")).
      where("id", "=", obj.parentSite).executeTakeFirst() ?? null; //TODO why doesn't getSiteApplicabilityInfo give us what we need here
  }

  // Gather type info. Caller should specify it if it already knows to save us a database lookup
  let typeinfo: WHFSTypeInfo | null = null;
  if (options?.type)
    typeinfo = await describeWHFSType(options.type, { allowMissing: true });

  // For contentlinks we substitute the target type for our type when evaluating contentlink rules
  if (!typeinfo && obj.isFile && obj.type === "platform:filetypes.contentlink" && obj.target?.internalLink) {
    const targetTypeId = await db<PlatformDB>().selectFrom("system.fs_objects").select("type").where("id", "=", obj.target.internalLink).executeTakeFirst();
    typeinfo = await describeWHFSType(targetTypeId?.type || 0, { allowMissing: true, metaType: "fileType" });
  }
  if (!typeinfo)
    typeinfo = await describeWHFSType(obj.type, { allowMissing: true });

  const typeneedstemplate = typeinfo?.metaType === "fileType" && typeinfo.isWebPage;

  //TODO don't actually open the objects if we can avoid it. allow caller to supply them
  //TODO don't applytesters need the full typeinfo instead of just the type name ?
  return {
    ...siteapply,
    obj,
    site,
    parent: obj.parentSite === obj.id || !obj.parent ? (obj as WHFSFolder) //a root *has* to be a folder
      : (await openFolder(obj.parent)),
    isfile: obj.isFile,
    type: typeinfo?.scopedType || typeinfo?.namespace || obj.type,
    typeneedstemplate,
  };
}

export class WHFSApplyTester {
  private readonly objinfo: BaseInfo;
  constructor(objinfo: BaseInfo) {
    this.objinfo = objinfo;
  }

  //TODO shouldn't take access to dbrecord, just need to add some more fields to the base types
  private async toIsMatch(element: CSPApplyTo, site: SiteRow | null, folder: WHFSFolder | null): Promise<boolean> {
    switch (element.type) {
      case "and":
        for (const crit of element.criteria)
          if (!await this.toIsMatch(crit, site, folder))
            return false;

        return true;

      case "or":
        for (const crit of element.criteria)
          if (await this.toIsMatch(crit, site, folder))
            return true;
        return false;

      case "not":
        for (const crit of element.criteria)
          if (await this.toIsMatch(crit, site, folder))
            return false;
        return true;

      case "testdata": { /* TODO can we git rid of <testdata> ? it's one of the few reasons why
                            we are async and have to be able to reach out to the DB (and implement caching which is also gets
                            flaky very fast... just see the <testdata> tests in HS) */
        const totest = element.target === "parent" ? folder && folder.id : element.target === "root" ? site?.id || 0 : this.objinfo.obj?.id || 0;
        if (!totest)
          return false;

        //TODO select only the field we need
        const field = (await whfsType(element.typedef).get(totest))[element.membername];

        if (typeof field === "string")
          return field === (element?.value ?? '');
        if (typeof field === "number")
          return field === (element?.value ? Number(element.value) : 0);
        if (typeof field === "boolean")
          return field === (element?.value ? element.value === "true" || element.value === true : false);
        if (field instanceof Date && element?.value)
          return field.getTime() === new Date(String(element.value)).getTime(); //new Date("invalid").getTime() === nan
        else if (field === null) //just like HS <testdata> is very limited, we'll assume null is a DEFAULT DATETIME. in practice that's tested for using value="" so..
          return !element.value;

        return false;
      }

      case "to": {
        if (element.match_file && !this.objinfo.isfile)
          return false;
        if (element.match_index && (!folder || folder.indexDoc !== this.objinfo.obj?.id))
          return false;
        if (element.match_folder && this.objinfo.isfile)
          return false;
        if (element.whfstype && !this.matchType(this.objinfo.type, element.whfstype, !this.objinfo.isfile))
          return false;
        if (element.foldertype || element.filetype) {
          if (element.foldertype && (this.objinfo.isfile || !this.matchType(this.objinfo.type, element.foldertype, true)))
            return false;
          if (element.filetype && (!this.objinfo.isfile || !this.matchType(this.objinfo.type, element.filetype, false)))
            return false;
        }
        if (element.typeneedstemplate && !this.isTypeNeedsTemplate())
          return false;
        if (element.webfeatures?.length && !await this.matchWebFeatures(element.webfeatures))
          return false;
        if (element.webfeatureregex && !await this.matchWebFeatureRegex(element.webfeatureregex))
          return false;

        //TODO can we somehow share with GetMatchesBySiteFilter ?
        if (element.sitename && (!site || site.name.toUpperCase() !== element.sitename.toUpperCase()))
          return false;
        if (element.sitemask && (!site || isNotLike(site.name.toUpperCase(), element.sitemask.toUpperCase())))
          return false;
        if (element.siteregex && (!site || !matchPathRegex(element.siteregex, site.name)))
          return false;
        if (element.webrootregex && (!site || !matchPathRegex(element.webrootregex, site.webroot)))
          return false;
        if (!await this.testPathConstraint(element, site, folder))
          return false;
      }
    }
    return true;
  }

  private getPath(which: "whfsPath" | "sitePath") {
    if (this.objinfo.obj)
      return this.objinfo.obj[which] || null;
    // We generate a path based on the parent path and the name of the mocked object. HareScript would always use "NEW OBJECT" as a name
    if (this.objinfo.parent.sitePath)
      return `${(this.objinfo.parent.sitePath + this.objinfo.name)}${this.objinfo.isfile ? "" : "/"}`;

    return null;
  }

  private async matchWithinType(folderType: string, matchwith: string, isfolder: boolean) {
    //TODO API to optimize patterns like this and get the tree in one query.
    let tryparent: number | null = this.objinfo.parent.id;
    for (let maxdepth = 16; maxdepth > 0 && tryparent; maxdepth--) {
      const rec = await db<PlatformDB>().selectFrom("system.fs_objects").select(["id", "type", "parent"]).where("id", "=", tryparent).executeTakeFirst();
      if (!rec)
        return false;

      const typeInfo = await describeWHFSType(rec.type || 0, { allowMissing: true, metaType: "folderType" });
      if (typeInfo && (isLike(typeInfo.namespace, matchwith) || (typeInfo.scopedType && isLike(typeInfo.scopedType, matchwith))))
        return true;

      if (this.objinfo.site && rec.parent === this.objinfo.site.id)
        break;

      tryparent = rec.parent;
    }
    return false;
  }

  private async testPathConstraint(rec: CSPApplyToTo, site: SiteRow | null, parentitem: WHFSFolder | null): Promise<boolean> {
    if (rec.pathmask && isNotLikeMask(this.getPath("sitePath"), rec.pathmask))
      return false;
    if (rec.parentmask && (!parentitem || isNotLikeMask(parentitem.sitePath, rec.parentmask)))
      return false;

    //TODO decide whether the API should still expose numeric types.... or have siteprofiles simply make them irrelevant (do we still support numbers *anywhere*? )
    const numerictype = (parentitem as unknown as { dbrecord: Selectable<PlatformDB, "system.fs_objects"> }).dbrecord.type;
    if (rec.parenttype && (!parentitem || !this.matchType(numerictype, rec.parenttype, true)))
      return false;
    if (rec.withintype && (!parentitem || !await this.matchWithinType(parentitem.type, rec.withintype, true)))
      return false; //Implement this, but we'll need to gather more info during baseobj info OR become async too
    if (rec.whfspathmask && isNotLikeMask(this.getPath("whfsPath"), rec.whfspathmask))
      return false;
    if (rec.sitetype !== "" && (!site || !this.matchType(this.objinfo.roottype, rec.sitetype, true)))
      return false;
    if (rec.pathregex && !matchPathRegex(rec.pathregex, this.getPath("sitePath")))
      return false;
    if (rec.whfspathregex && !matchPathRegex(rec.whfspathregex, this.getPath("whfsPath")))
      return false;
    if (rec.parentregex && (!parentitem || !matchPathRegex(rec.parentregex, parentitem.sitePath)))
      return false;

    return true;
  }

  private getHSInfo() {
    return {
      ismocked: this.isMocked(),
      objectid: this.objinfo.obj?.id ?? 0,
      parentfolder: this.objinfo.parent?.id ?? 0,
      type: this.objinfo.type,
      name: this.objinfo.name || ''
    };
  }

  /** Get target object for rights checks */
  getRightsTarget(): number | null {
    return this.objinfo.obj?.id || this.objinfo.parent?.id || null;
  }

  isMocked() {
    return !this.objinfo.obj;
  }

  isTypeNeedsTemplate() {
    return this.objinfo.typeneedstemplate;
  }

  get type() {
    return this.objinfo.type;
  }

  /** Are any of these webfeatures active? ('to webfeatures=') */
  async matchWebFeatures(masks: string[]) {
    const { webfeatures } = await whfsType("platform:web.sitesettings").get(this.objinfo.site?.id || 0);
    return webfeatures?.some(feature => masks.some(mask => isLike(feature.toUpperCase(), mask.toUpperCase()))) ?? false;
  }

  /** Are any active webfeatures matching this regex? */
  async matchWebFeatureRegex(regex: string) {
    const { webfeatures } = await whfsType("platform:web.sitesettings").get(this.objinfo.site?.id || 0);
    return webfeatures?.some(feature => matchPathRegex(regex, feature)) ?? false;
  }

  matchType(folderType: string | number | null, matchwith: string, isfolder: boolean): boolean {
    folderType = folderType ?? 0; // emulate HareScript behaviour for typeless files/folders
    if (folderType && typeof folderType === 'number' && folderType < 1000 && matchwith === String(folderType)) //only match by ID for well-knowns
      return true;

    const types = getExtractedHSConfig("siteprofiles").contenttypes;
    const matchtype = typeof folderType === "string" ?
      types.find(_ => (isfolder ? _.foldertype : _.filetype) && (_.scopedtype === folderType || _.namespace === folderType))
      :
      types.find(_ => (isfolder ? _.foldertype : _.filetype) && (_.id === folderType));

    return Boolean(matchtype && (isLike(matchtype.namespace, matchwith) || isLike(matchtype.scopedtype, matchwith)));
  }

  private async applyIsMatch(apply: CSPApplyRule): Promise<boolean> {
    if (!isResourceMatch(apply.siteprofileids, this.objinfo.siteprofileids))
      return false;
    if (apply.whfstype)
      return this.matchType(this.objinfo.type, apply.whfstype, !this.objinfo.isfile);

    try {
      for (const appl of apply.tos)
        if (await this.toIsMatch(appl, this.objinfo.site, this.objinfo.parent))
          return true;
    } catch (e) {
      (e as Error).message += ` (evaluating ${apply.siteprofile}#${apply.line})`;
      throw e;
    }
    return false;
  }

  /** List all matching apply rules
   * @param propname -- Only return rules that have this property set. null to get all rules
   */
  private async getMatchingRules<Prop extends keyof CSPApplyRule>(propname: Prop | null, yamlonly = false) {
    const siteprofs = getExtractedHSConfig("siteprofiles");
    //Mark the Prop as never null or we wouldn't have returned it
    const resultset: Array<{ [key in Prop]: NonNullable<CSPApplyRule[Prop]> } & Omit<CSPApplyRule, Prop>> = [];
    for (const rule of siteprofs.applies) {
      if (yamlonly && !rule.yaml)
        continue;

      if (propname) { //test if the property is set, skip actual matching if there isn't anything interesting in this rule
        const propvalue = (rule as unknown as { [key: string]: unknown })[propname];
        if (!propvalue || (Array.isArray(propvalue) && !propvalue.length))
          continue;
      }

      if (await this.applyIsMatch(rule))
        resultset.push(rule);
    }
    return resultset;
  }

  //TODO should we just expose getMatchingRules instead?
  async __getCustomFields() {
    return {
      baseprops: await this.getMatchingRules('baseproperties', true),
      extendprops: await this.getMatchingRules('extendproperties', true)
    };
  }

  //Debugging API. get all current matches
  async __getAllMatches({ yamlonly = false } = {}) {
    return this.getMatchingRules(null, yamlonly);
  }

  async getExtendProps() {
    const extendProps: Array<{
      whfsType: string;
      requireRight?: GlobalRight | TargettedRight;
      extension: string;
    }> = [];
    for (const apply of await this.getMatchingRules('extendproperties')) {
      for (const extend of apply.extendproperties)
        if (extend.extension)
          extendProps.push({
            whfsType: extend.contenttype || '',
            extension: extend.extension,
            ...extend.requireright ? { requireRight: extend.requireright } : undefined,
          });
    }
    return extendProps;
  }

  async getBaseProperties() {
    const baseProperties: CSPBaseProperties = {
      description: true,
      isunlisted: false,
      keywords: this.objinfo.isfile,
      seotab: false,
      noindex: false,
      nofollow: false,
      noarchive: false,
      requiretitle: false,
      seotitle: false,
      pageheading: false,
      alternatelanguages: [],
    };
    for (const apply of await this.getMatchingRules('baseproperties'))
      for (const fld of apply.baseproperties.haslist) {
        const key = fld.toLowerCase() as keyof CSPBaseProperties;
        if (key in baseProperties && key in apply.baseproperties)
          (baseProperties as Record<string, unknown>)[key] = apply.baseproperties[key];
      }
    return baseProperties;
  }

  async getObjectEditor() {
    if (this.objinfo.obj?.type === "platform:filetypes.contentlink") //a contentlink should ignore any objecteditor settings
      return null;

    let name = '';
    for (const apply of await this.getMatchingRules('setobjecteditor')) {
      name = apply.setobjecteditor.name;
    }

    if (name) {
      const doceditor = getExtractedConfig("plugins").objectEditors.find(_ => _.name === name);
      if (doceditor)
        return doceditor;
    }

    return null;
  }

  /** Get the plugin settings associated with the specified name
      @param name The name of the plugin, corresponding to a <module>:<name> property. Snake case if it was mixed case in the YAML
      @return An array of settings records found. Each record includes a 'source' member specifying the source site profile rule. It's up to the caller to merge them as needed
  */
  async getPluginSettings(name: string): Promise<RawPluginSettings[]> {
    name = nameToSnakeCase(name);
    if (!["auth", "experiments"].includes(name))
      parseModuleQualifiedName(name);

    const cellname: keyof CSPApplyRule = "yml_" + name as keyof CSPApplyRule;

    const rows: RawPluginSettings[] = [];
    for (const apply of await this.getMatchingRules(cellname))
      for (const setting of apply[cellname as keyof typeof apply] || []) {
        rows.push({ ...toCamelCase(setting), source: { siteProfile: apply.siteprofile } });
      }

    return rows;
  }

  async getWRDAuth() {
    const data = await this.getPluginSettings("auth");
    return getWRDPlugindata(data, this.objinfo.site?.name || "");
  }

  /** Get the site language. Returns 'en' if no siteprofile sets the language
   * @param options - allowMissing: return null instead of 'en' if no siteprofile sets the language
   */
  async getSiteLanguage(options: { allowMissing: true }): Promise<string | null>;
  async getSiteLanguage(options?: { allowMissing?: false }): Promise<string>;
  async getSiteLanguage(options?: { allowMissing?: boolean }): Promise<string | null>;
  async getSiteLanguage(options?: { allowMissing?: boolean }): Promise<string | null> {
    let lang: string | null = null;
    for (const apply of await this.getMatchingRules('sitelanguage')) {
      if (apply.sitelanguage.has_lang)
        lang = apply.sitelanguage.lang;
    }
    return lang ?? (options?.allowMissing ? null : 'en');
  }

  async getWebDesignInfo() {
    //Inspired on GetWebDesignObjinfo()
    const webDesign = {
      objectName: "mod::publisher/lib/webdesign.whlib#WebDesignBase",
      siteResponseFactory: "",
      onRenderPage: "",
      witty: "mod::publisher/lib/defaultwebdesign.witty",
      assetPack: "",
      designFolder: "",
      maxContentWidth: "",
      wittyEncoding: "HTML",
      defaultGid: "",

      renderInfo: null,
      supportsErrors: true,
      supportsAccessDenied: false,
      siteProfile: "",
      is404: false,
      minify: true,
      contentNavStops: [] as string[],

      plugins: [] as PluginData[]
    };

    for (const apply of await this.getMatchingRules('webdesign')) {
      //specifying either HS (objectname) or JS rendering (getdata) invalidates the other
      if (apply.webdesign.objectname) {
        webDesign.objectName = apply.webdesign.objectname;
        webDesign.siteResponseFactory = '';
        webDesign.onRenderPage = '';
      } else if (apply.webdesign.siteresponsefactory || apply.webdesign.pagebuilder) {
        webDesign.objectName = '';
        webDesign.siteResponseFactory = apply.webdesign.siteresponsefactory;
        webDesign.onRenderPage = apply.webdesign.pagebuilder || '';
      }
      webDesign.witty = apply.webdesign.witty || webDesign.witty;
      webDesign.designFolder = apply.webdesign.designfolder || webDesign.designFolder;
      webDesign.maxContentWidth = apply.webdesign.maxcontentwidth || webDesign.maxContentWidth;
      webDesign.siteProfile = apply.siteprofile;
      webDesign.wittyEncoding = apply.webdesign.wittyencoding || webDesign.wittyEncoding;
      webDesign.minify = apply.webdesign.minify ?? webDesign.minify;

      if (apply.webdesign.has_assetpack) {
        webDesign.assetPack = apply.webdesign.assetpack;
      }

      webDesign.supportsErrors = apply.webdesign.has_supportserrors ? apply.webdesign.supportserrors : webDesign.supportsErrors;
      webDesign.supportsAccessDenied = apply.webdesign.has_supportsaccessdenied ? apply.webdesign.supportsaccessdenied : webDesign.supportsAccessDenied;
      webDesign.contentNavStops = apply.webdesign.has_contentnavstops ? apply.webdesign.contentnavstops : webDesign.contentNavStops;
    }

    //Parse plugins
    const namedplugins = new Map<string, PluginData>();

    for (const apply of await this.getMatchingRules('plugins')) {
      for (const plugin of apply.plugins) {
        if (!plugin.yaml_property)
          continue; //we only support yaml-capable plugins to simplify the TS side. they all need to switch anyway

        const pluginData = emplace(namedplugins, plugin.name, { insert: () => ({ ...plugin, datas: [] }) });
        const data = apply[`yml_${nameToSnakeCase(plugin.yaml_property)}`] || [];
        for (const row of data)
          if (row)
            pluginData.datas.push({ ...toCamelCase(row), source: { siteProfile: apply.siteprofile } });
      }
    }

    webDesign.plugins = [...namedplugins.values()];
    return webDesign;
  }

  async getPageMetadata() {
    const setMetadata: ApplySetMetadata = {};
    for (const apply of await this.getMatchingRules('setmetadata')) {
      const toSet: Record<string, unknown> = toCamelCase(apply.setmetadata);
      //overwrite all attributes so far, but openGraph needs to be merged on its own level
      Object.assign(setMetadata, omit(toSet as Record<string, unknown>, ["openGraph"]));
      if (toSet.openGraph) {
        setMetadata.openGraph ||= {};
        //we don't recurse further as eg. setting image shoud replace the whole object (to not leave width/height around)
        Object.assign(setMetadata.openGraph as Record<string, unknown>, toSet.openGraph);
      }
    }
    return setMetadata;
  }

  /** Get the merged \<rtddoc> settings that apply to this object
      @returns The settings, or null if no RTD type applies */
  async getRTDTypeSettings(): Promise<CSPRtddoc & { rtdtype: string } | null> {
    let rtddoc: CSPRtddoc = {};
    for (const apply of await this.getMatchingRules('rtddoc'))
      rtddoc = { ...rtddoc, ...apply.rtddoc };

    return rtddoc.rtdtype ? { ...rtddoc, rtdtype: rtddoc.rtdtype } : null;
  }

  async getObjRenderInfo() {
    const baseinfo = { onRenderContent: "", hsPageObjectType: "", dynamicExecution: null as CSPDynamicExecution | null };
    const typeInfo = getType(this.objinfo.type === "platform:filetypes.dynamicfoldercontents" ? this.objinfo.parent.type : this.objinfo.type);
    if (typeInfo?.dynamicexecution) {
      baseinfo.dynamicExecution = typeInfo.dynamicexecution;
      if (baseinfo.dynamicExecution.onrendercontent)
        baseinfo.onRenderContent = baseinfo.dynamicExecution.onrendercontent;
    }

    for (const apply of await this.getMatchingRules('bodyrenderer')) {
      baseinfo.onRenderContent = apply.bodyrenderer.onrendercontent || "";
      baseinfo.hsPageObjectType = apply.bodyrenderer.objectname || "";
    }

    if (baseinfo.onRenderContent && baseinfo.dynamicExecution) {
      //Clear HS run info - just to be sure
      baseinfo.dynamicExecution = {
        ...baseinfo.dynamicExecution,
        webpageobjectname: "",
        routerfunction: "",
        startmacro: ""
      };
    }

    return baseinfo;
  }

  async getUserData(key: string) {
    let userdata: Record<string, unknown> | null = null;

    for (const apply of await this.getMatchingRules('userdata'))
      for (const userdataentry of apply.userdata)
        if (userdataentry.key === key)
          userdata = { ...(userdata || {}), ...JSON.parse(userdataentry.value) };

    return userdata;
  }

  async getWidgetSettings(type: string): Promise<{
    renderHS: string; //HareScript renderer
    onRenderWidget: string; //JS renderer
  }> {
    const retval = { renderHS: "", onRenderWidget: "" };
    const typeInfo = getType(type);
    if (!typeInfo)
      return retval;

    if (typeInfo.renderer?.objectname)
      retval.renderHS = typeInfo.renderer.objectname;
    if (typeInfo.onrenderwidget)
      retval.onRenderWidget = typeInfo.onrenderwidget;

    for (const applyRule of await this.getMatchingRules("setwidget")) {
      for (const set of applyRule.setwidget) {
        if (set.contenttype && (set.contenttype === typeInfo?.namespace || set.contenttype === typeInfo?.scopedtype)) {
          retval.renderHS = set.renderer?.objectname || '';
          retval.onRenderWidget = set.onrenderwidget || '';
        }
      }
    }

    return retval;
  }
}

export async function getApplyTesterForObject(obj: WHFSObject, options?: { type?: WHFSTypeName }) {
  return new WHFSApplyTester(await getBaseInfoForApplyCheck(obj, options));
}

export async function getApplyTesterForMockedObject(parent: WHFSFolder, isFolder: boolean, type: WHFSTypeName, name = "new object") { //FIXME why defaults on an internal API?
  return new WHFSApplyTester(await getBaseInfoForMockedApplyCheck(parent, isFolder, type, name)); //TODO root object support
}

/** Get the block and cell styles of an RTD type
    @param rtdType - Namespace of the RTD type
    @returns The RTD type's structure. Throws if the RTD type doesn't exist */
export function getRTDTypeStructure(rtdType: string): CSPRTDStructure {
  const typeinfo = getExtractedHSConfig("siteprofiles").rtdtypes.find(type => type.namespace === rtdType && type.isrtdtype);
  if (!typeinfo?.structure)
    throw new Error(`RTDType '${rtdType}' has not been registered`);
  return typeinfo.structure;
}

export async function getApplyTesterForURL(url: string, options?: LookupURLOptions) {
  const lookupresult = await lookupURL(new URL(url), options);
  if (!lookupresult || !lookupresult.folder)
    return null;

  const obj = await openFileOrFolder(lookupresult.file ?? lookupresult.folder);
  return getApplyTesterForObject(obj);
}
