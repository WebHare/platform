export interface CatalogListEntry {
  /** Catalog id */
  id: number;
  /** Catalog tag */
  tag: string;
  /** Description */
  description: string;
  /** Where this catalog was defined/created */
  definedBy: string;
  /** Catalog language */
  lang: string;
  /** True if this is managed catalog (supports contentsources) */
  managed: boolean;
  /** Wildcard mask for related suffixes, if any */
  suffixMask: string;
}

export interface AttachedIndex {
  id: number;
  indexName: string;
  searchPriority: number;
  readOnly: boolean;
  /** If set, this WebHare installation manages this index manager */
  isManaged: boolean;
}

export interface CatalogSuffix {
  // indexName: string;
  /** Suffix name. Can be empty for the main index */
  suffix: string;
  // health: string;
  // status: string;
  // docs: number;
  // size: number;
}

/** The fields Consilio adds to every document in a managed catalog (a catalog that is filled from content sources).
 *  Use it in a catalog's document type, eg. `openCatalog<ManagedCatalogDocument & MyFields>("mymodule:mycatalog")`.
 *  The values come from the content source, eg. a site. Fields with an empty value aren't stored, so they're missing from
 *  the document rather than empty. */
export interface ManagedCatalogDocument {
  /** Id of the object the document was made from, eg. the WHFS id of the file for site content (a file can give
   *  several pages), or `fsobj_<id>` for the WHFS catalog. Documents made from the same object share their group id */
  groupid: string;
  /** Id of the document, eg. the URL of a page for site content */
  objectid: string;
  /** Text of the document, if it has any. Also used for summaries */
  body?: string;
  /** When the document was indexed, eg. `2026-11-25T13:51:04.209Z` */
  _indexed: string;
  /** Id of the content source that added the document */
  _contentsource: number;
  /** Words for search suggestions, taken from the catalog's suggest fields, if it has any */
  _suggested?: { input: string[] };
}

/** The fields Consilio adds to every document in a managed catalog that indexes sites. Use it in a catalog's document
 *  type, eg. `openCatalog<SiteContentDocument & MyFields>("mymodule:mycatalog")` */
export interface SiteContentDocument extends ManagedCatalogDocument {
  /** Title of the page */
  title: string;
  /** URL of the folder that contains the page (not of the page itself: that's in `objectid`) */
  objecturl: string;
  /** WHFS ids of the folders from the root down to the folder that contains the page (not including the page itself),
   *  eg. `1/2361/2382` */
  whfspath: string;
  /** Size of the page in bytes, as a string (eg. `"1234"`) */
  size: string;
  /** Keywords of the page, if any */
  keywords?: string;
  /** Description of the page, if any */
  description?: string;
  /** Extension of the page's file type (eg. `html`), if known */
  filetype?: string;
  /** When the page was last modified, eg. `2026-11-25T13:51:04.209Z`, if known */
  modificationdate?: string;
}
