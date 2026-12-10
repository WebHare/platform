import { getTid } from "@webhare/gettid";
import type { SpreadsheetColumn, SpreadsheetData } from "@webhare/office-formats";
import { listInstances, listWHFSObjects, openFolder, whfsType } from "@webhare/whfs";
import type { ReportContext } from "@webhare/backend-integration";
import { getAuthorizationInterface } from "@webhare/auth";
import { getTranslationsOfObjects } from "@webhare/whfs/src/translations";

/* Note: row keys are kept lowercase without word separators so they survive the camelcase conversion
   when this report is returned to HareScript (column names are values and are not converted) */

/** Apply inherited robot settings. Rows must be ordered by fullpath */
function applyInheritance<Row extends { fullpath: string; isfolder: boolean }>(rows: Row[], forField: keyof Row & ("noindex" | "nofollow" | "noarchive"), langCode: string) {
  let inheritance = "", inheritanceFrom = "";
  for (const row of rows) {
    if (inheritanceFrom && row.fullpath.startsWith(inheritanceFrom)) { //this is 'deeper' and inside the inheriting tree
      (row[forField] as string) = inheritance;
      continue;
    }

    inheritanceFrom = "";
    if (row.isfolder && row[forField]) { //non empty = set
      //All rows whose path is deeper than ours will be overwritten
      inheritanceFrom = row.fullpath;
      inheritance = getTid("publisher:tolliumapps.filemanager.seoreport.isinheritedfrom", [row.fullpath], { langCode });
    }
  }
}

/** onGenerate for the platform:seosettings report */
export async function getSEOReport(params: { folder: number }, settings: object, context: ReportContext): Promise<SpreadsheetData> {
  const startingFolderId = params.folder;
  const { langCode } = context;
  const startingFolder = await openFolder(startingFolderId);
  const fileFolderTypeFile = getTid("publisher:common.publisherfields.filefoldertype-file", { langCode });
  const fileFolderTypeFolder = getTid("publisher:common.publisherfields.filefoldertype-folder", { langCode });

  const listKeys = ["title", "sitePath", "link", "objectBaseURL", "publish", "indexDoc", "currentDraft"] as const;
  const objects = [
    ...await listWHFSObjects([...listKeys], { ids: [startingFolderId] }),
    ...await startingFolder.listRecursive([...listKeys])
  ];

  /* A published file shows what we publish (the live object). An unpublished file shows its latest public draft, if any.
     Only the title and workflow-managed instances (such as platform:web.metadata) differ between the live object
     and a draft: platform:web.config and boost words are never part of a draft and the path and URL belong to the live object */
  const drafts = new Map(objects.filter(obj => !obj.isFolder && !obj.publish && obj.currentDraft).map(obj => [obj.id, obj.currentDraft!]));
  const draftMetadata = new Map(drafts.size ? (await listWHFSObjects(["title"], { ids: [...drafts.values()], allowHistoric: true })).map(draft => [draft.id, draft]) : []);
  //A draft only contains the instances of the types that the workflow manages, so take the others from the live object
  const draftInstances = drafts.size ? await listInstances([...drafts.values()]) : [];
  const draftsWithWebMetadata = new Set(draftInstances.filter(instance => instance.scopedType === "platform:web.metadata").map(instance => instance.fsObject));

  const published = getTid("~yes", { langCode });
  const notPublished = getTid("~no", { langCode });
  const baseRows = objects
    .map(obj => {
      const draft = draftMetadata.get(drafts.get(obj.id) ?? 0);
      return {
        id: obj.id,
        fullpath: obj.sitePath,
        title: (draft ?? obj).title,
        link: obj.isFolder ? obj.objectBaseURL : obj.link || "", //for folders, make sure we don't show a redirecting url
        filefoldertype: obj.isFolder ? fileFolderTypeFolder : fileFolderTypeFile,
        published: obj.isFolder ? "" : obj.publish ? published : notPublished,
        metadatasource: draft && draftsWithWebMetadata.has(draft.id) ? draft.id : obj.id,
        isfolder: obj.isFolder
      };
    })
    .sort((lhs, rhs) => lhs.fullpath < rhs.fullpath ? -1 : lhs.fullpath > rhs.fullpath ? 1 : 0);

  const withConfig = await whfsType("platform:web.config").enrich(baseRows, "id", ["noIndex", "noFollow", "noArchive", "customRobots", "canonical", "comments"]);
  const withMetadata = await whfsType("platform:web.metadata").enrich(withConfig, "metadatasource", ["seoTitle", "pageHeading"]);
  const withWords = await whfsType("platform:consilio.boostwords").enrich(withMetadata, "id", ["words"]);

  const robotPropIsSet = getTid("publisher:tolliumapps.filemanager.seoreport.isset", { langCode });
  const rows = withWords.map(row => ({
    id: row.id,
    fullpath: row.fullpath,
    link: row.link,
    filefoldertype: row.filefoldertype,
    published: row.published,
    title: row.title,
    seotitle: row.seoTitle || "",
    pageheading: row.pageHeading || "",
    noindex: row.noIndex ? robotPropIsSet : "",
    nofollow: row.noFollow ? robotPropIsSet : "",
    noarchive: row.noArchive ? robotPropIsSet : "",
    canonicalid: row.canonical && row.canonical !== row.id ? row.canonical : 0,
    canonical: "",
    customrobots: row.customRobots || "",
    comments: row.comments || "",
    words: [...new Set(row.words || [])].sort().join("; "),
    isfolder: row.isfolder
  }));

  //Apply inherited noindex/nofollow/noarchive
  applyInheritance(rows, "noindex", langCode);
  applyInheritance(rows, "nofollow", langCode);
  applyInheritance(rows, "noarchive", langCode);

  //Resolve canonical URLs
  const lookupCanonicals = [...new Set(rows.map(row => row.canonicalid).filter(id => id))];
  if (lookupCanonicals.length) {
    const canonicalUrls = new Map((await listWHFSObjects(["objectBaseURL"], { ids: lookupCanonicals })).map(obj => [obj.id, obj.objectBaseURL]));

    for (const row of rows)
      if (row.canonicalid)
        row.canonical = canonicalUrls.get(row.canonicalid) || "";
  }

  //Add the translations, as the hreflang links of the pages list them. An index document without translations of its own gets those of its folder
  const parentIfNoOwn = new Map(objects.filter(obj => obj.isFolder && obj.indexDoc).map(obj => [obj.indexDoc!, obj.id]));
  const translations = await getTranslationsOfObjects(rows.map(row => row.id), { parentIfNoOwn, cacheSiteLangs: true }); //a report only needs committed data
  const langs = [...new Set([...translations.values()].flat().map(translation => translation.lang))].sort();
  //Row keys are numbered, as language codes such as 'en-GB' wouldn't survive the camelcase conversion
  const translationColumns = langs.map((lang, idx) => ({ lang, name: `translation${idx + 1}` }));
  //Translations can be in other sites, so only show the WHFS path of an unpublished translation if the user can browse it
  const unpublishedTranslations = [...new Set([...translations.values()].flat().filter(translation => !translation.link).map(translation => translation.id))];
  const browsable = new Set(context.userId === undefined ? unpublishedTranslations
    : context.userId && unpublishedTranslations.length ? await getAuthorizationInterface(context.userId).filterRightOn("system:fs_browse", unpublishedTranslations)
      : []);
  const rowsWithTranslations = rows.map(row => ({
    ...row,
    ...Object.fromEntries(translationColumns.map(col => {
      const translation = translations.get(row.id)?.find(t => t.lang === col.lang);
      return [col.name, !translation ? "" : translation.link || (browsable.has(translation.id) ? translation.path : `#${translation.id}`)]; //show the WHFS path (or id) if it has no URL
    }))
  }));

  const columns: SpreadsheetColumn[] = [
    { name: "id", type: "number", title: getTid("publisher:common.publisherfields.whfsid", { langCode }) },
    { name: "fullpath", type: "string", title: getTid("publisher:common.publisherfields.fullpath", { langCode }) },
    { name: "link", type: "string", title: getTid("~url", { langCode }) },
    { name: "filefoldertype", type: "string", title: getTid("publisher:common.publisherfields.filefoldertype", { langCode }) },
    { name: "published", type: "string", title: getTid("publisher:tolliumapps.filemanager.seoreport.published", { langCode }) },
    { name: "title", type: "string", title: getTid("publisher:common.seosettings.navigationtitle", { langCode }) },
    { name: "seotitle", type: "string", title: getTid("platform:siteprofiles.types.web.metadata.seo_title", { langCode }) },
    { name: "pageheading", type: "string", title: getTid("platform:siteprofiles.types.web.metadata.page_heading", { langCode }) },
    { name: "noindex", type: "string", title: "noindex" },
    { name: "nofollow", type: "string", title: "nofollow" },
    { name: "noarchive", type: "string", title: "noarchive" },
    { name: "canonical", type: "string", title: getTid("publisher:common.seosettings.canonical", { langCode }) },
    { name: "customrobots", type: "string", title: getTid("publisher:common.seosettings.customrobots", { langCode }) },
    { name: "comments", type: "string", title: getTid("~comments", { langCode }) },
    { name: "words", type: "string", title: getTid("consilio:objectprops.boostwords.words", { langCode }) },
    ...translationColumns.map(col => ({ name: col.name, type: "string" as const, title: getTid("publisher:tolliumapps.filemanager.seoreport.translation", [col.lang], { langCode }) }))
  ];

  const name = startingFolder.id === startingFolder.parentSite ? startingFolder.name : startingFolder.sitePath || "";
  return {
    rows: rowsWithTranslations.map(({ isfolder, canonicalid, ...row }) => row),
    columns,
    title: getTid("publisher:tolliumapps.filemanager.seoreport.exporttitle", [name], { langCode })
  };
}
