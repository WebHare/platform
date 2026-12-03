import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { getSEOReport } from "@mod-publisher/tolliumapps/filemanager/reports/seoreport";
import { openFile, openFolder, setTranslations, translationsMutex, whfsType } from "@webhare/whfs";
import { beginWork, commitWork, runInWork } from "@webhare/whdb";
import { createTranslationsTestTree } from "@mod-webhare_testsuite/js/translations";
import { throwError } from "@webhare/std";
import { generateReport } from "@mod-platform/js/reports/reports";
import { loadlib, type HSVMObject } from "@webhare/harescript";

const emptyRow = { title: "", seotitle: "", pageheading: "", noindex: "", nofollow: "", noarchive: "", canonical: "", customrobots: "", comments: "", words: "" };

async function testSiteReport() {
  const site = await test.getTestSiteJS();
  const report = await getSEOReport({ folder: site.id }, {}, { langCode: "en" });

  test.eq("SEO report for webhare_testsuite.testsitejs", report.title);
  test.eq(["id", "fullpath", "link", "filefoldertype", "title", "seotitle", "pageheading", "noindex", "nofollow", "noarchive", "canonical", "customrobots", "comments", "words"],
    report.columns?.map(col => col.name));
  test.eq(["Object ID", "Site path", "URL", "File/Folder", "Navigation title", "Meta title", "Page heading", "noindex", "nofollow", "noarchive", "Canonical URL", "Additional robot tags", "Comments", "Additional keywords"],
    report.columns?.map(col => col.title));

  //First row is the root, rows are sorted by site path
  test.eq({ ...emptyRow, id: site.id, fullpath: "/", link: site.webRoot, filefoldertype: "Folder" }, report.rows[0]);
  const fullpaths = report.rows.map(row => row.fullpath as string);
  test.eq(fullpaths.toSorted((lhs, rhs) => lhs < rhs ? -1 : lhs > rhs ? 1 : 0), fullpaths);

  const staticpage = await openFile("site::webhare_testsuite.testsitejs/testpages/staticpage");
  test.eq({ ...emptyRow, id: staticpage.id, fullpath: "/TestPages/StaticPage", link: staticpage.link, filefoldertype: "File" },
    report.rows.find(row => row.id === staticpage.id));

  //Generating it as platform:seosettings report should give the same result
  test.eq(report, await generateReport("platform:seosettings", { folder: site.id }, null, { langCode: "en" }));
}

async function testSEOSettings() {
  await beginWork();
  const tmpfolder = await test.getTestSiteJSTemp();
  const seofolder = await tmpfolder.createFolder("seofolder", { title: "SEO folder" });
  const subfolder = await seofolder.createFolder("subfolder");
  const subfile = await subfolder.createFile("subfile", { type: "platform:filetypes.richdocument", publish: true });
  const target = await tmpfolder.createFile("target", { type: "platform:filetypes.richdocument", publish: true });
  const seofile = await tmpfolder.createFile("seofile", { type: "platform:filetypes.richdocument", publish: true, title: "SEO file" });
  await tmpfolder.createFile("unpublished", { type: "platform:filetypes.richdocument", publish: false });

  await whfsType("platform:web.config").set(seofolder.id, { noIndex: true, noArchive: true });
  await whfsType("platform:web.config").set(target.id, { canonical: target.id }); //pointing to yourself is not reported
  await whfsType("platform:web.config").set(seofile.id, { noFollow: true, canonical: target.id, customRobots: "noimageindex", comments: "Some comments" });
  await whfsType("platform:web.metadata").set(seofile.id, { seoTitle: "The SEO title", pageHeading: "The page heading" });
  await whfsType("platform:consilio.boostwords").set(seofile.id, { words: ["beta", "alpha", "beta"] });
  await commitWork();

  const report = await getSEOReport({ folder: tmpfolder.id }, {}, { langCode: "en" });
  const tmpUrl = (await test.getTestSiteJS()).webRoot + "tmp/";
  test.eq(null, tmpfolder.link, "tmpfolder has no index so no link, but the report should still give its URL");
  test.eq("SEO report for /tmp/", report.title);
  test.eq([
    { ...emptyRow, id: tmpfolder.id, fullpath: "/tmp/", link: tmpUrl, filefoldertype: "Folder" },
    {
      ...emptyRow, id: seofile.id, fullpath: "/tmp/seofile", link: seofile.link, filefoldertype: "File",
      title: "SEO file", seotitle: "The SEO title", pageheading: "The page heading", nofollow: "Is set",
      canonical: target.link, customrobots: "noimageindex", comments: "Some comments", words: "alpha; beta"
    },
    { ...emptyRow, id: seofolder.id, fullpath: "/tmp/seofolder/", link: tmpUrl + "seofolder/", filefoldertype: "Folder", title: "SEO folder", noindex: "Is set", noarchive: "Is set" },
    { ...emptyRow, id: subfolder.id, fullpath: "/tmp/seofolder/subfolder/", link: tmpUrl + "seofolder/subfolder/", filefoldertype: "Folder", noindex: "Is set from /tmp/seofolder/", noarchive: "Is set from /tmp/seofolder/" },
    { ...emptyRow, id: subfile.id, fullpath: "/tmp/seofolder/subfolder/subfile", link: subfile.link, filefoldertype: "File", noindex: "Is set from /tmp/seofolder/", noarchive: "Is set from /tmp/seofolder/" },
    { ...emptyRow, id: target.id, fullpath: "/tmp/target", link: target.link, filefoldertype: "File" }
  ], report.rows);
}

async function testTranslations() {
  const tmpfolder = await test.getTestSiteJSTemp();
  const tree = await runInWork(() => createTranslationsTestTree(tmpfolder), { mutex: translationsMutex });

  /** Get the translation columns of a row by language */
  async function getTranslationCells(userId?: number) {
    const report = await getSEOReport({ folder: tmpfolder.id }, {}, { langCode: "en", userId });
    const columns = report.columns!.filter(col => col.name.startsWith("translation"));
    test.eq(["Translation (de)", "Translation (en)", "Translation (nl)"], columns.map(col => col.title));
    return (id: number) => {
      const row = report.rows.find(r => r.id === id) ?? throwError(`No row for #${id}`);
      return Object.fromEntries(columns.map((col, idx) => [["de", "en", "nl"][idx], row[col.name]]));
    };
  }

  let cells = await getTranslationCells();
  //The folders have no index document so no URL: the report shows their WHFS paths
  test.eq({ de: tree.deFolder.whfsPath, en: "", nl: tree.nlFolder.whfsPath }, cells(tree.enFolder.id));
  test.eq({ de: tree.deFolder.whfsPath, en: tree.enFolder.whfsPath, nl: "" }, cells(tree.nlFolder.id));
  //Only real translations, so no fallback to fallback-de/ for privacy
  test.eq({ de: "", en: "", nl: tree.uwGegevens.link }, cells(tree.privacy.id));
  test.eq({ de: "", en: tree.privacy.link, nl: "" }, cells(tree.uwGegevens.id));
  test.eq({ de: "", en: "", nl: "" }, cells(tree.untranslated.id));
  test.eq({ de: "", en: "", nl: "" }, cells(tree.deep.id));

  //Translations can be in other sites, so a user only sees the WHFS paths of unpublished translations they can browse
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema("wrd:testschema");
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  const sysop = await rightsApi.GetUser(test.getUser("sysop").wrdId) as HSVMObject;
  const marge = await rightsApi.GetUser(test.getUser("marge").wrdId) as HSVMObject;
  await runInWork(() => sysop.UpdateGrant("grant", "system:fs_browse", tree.enFolder.id, marge, {}));
  cells = await getTranslationCells(test.getUser("marge").wrdId);
  test.eq({ de: `#${tree.deFolder.id}`, en: "", nl: `#${tree.nlFolder.id}` }, cells(tree.enFolder.id));
  test.eq({ de: `#${tree.deFolder.id}`, en: tree.enFolder.whfsPath, nl: "" }, cells(tree.nlFolder.id));
  test.eq({ de: "", en: "", nl: tree.uwGegevens.link }, cells(tree.privacy.id), "Published translations show their URL");
  cells = await getTranslationCells(test.getUser("sysop").wrdId);
  test.eq({ de: tree.deFolder.whfsPath, en: "", nl: tree.nlFolder.whfsPath }, cells(tree.enFolder.id));
  cells = await getTranslationCells(0);
  test.eq({ de: `#${tree.deFolder.id}`, en: "", nl: `#${tree.nlFolder.id}` }, cells(tree.enFolder.id), "A user without a WRD entity sees no paths");

  //Add index documents. The one in fallback-nl/ gets translations of its own, the others use those of their folder
  const [enIndex, deIndex, nlIndex] = await runInWork(async () => {
    const indexes = [];
    for (const folder of [tree.enFolder, tree.deFolder, tree.nlFolder]) {
      const index = await folder.createFile("index.rtd", { type: "platform:filetypes.richdocument", data: null, publish: true });
      await folder.update({ indexDoc: index.id });
      indexes.push(index);
    }
    await setTranslations(indexes[2].id, { de: indexes[1].id });
    return Promise.all(indexes.map(index => openFile(index.id)));
  }, { mutex: translationsMutex });
  const [enFolder, deFolder, nlFolder] = await Promise.all([tree.enFolder, tree.deFolder, tree.nlFolder].map(folder => openFolder(folder.id)));
  test.assert(enFolder.link && deFolder.link && nlFolder.link, "The folders have a URL now");

  cells = await getTranslationCells();
  test.eq({ de: deFolder.link, en: "", nl: nlFolder.link }, cells(enFolder.id));
  test.eq({ de: deFolder.link, en: "", nl: nlFolder.link }, cells(enIndex.id), "An index document without translations of its own has those of its folder");
  test.eq({ de: deIndex.link, en: "", nl: "" }, cells(nlIndex.id), "An index document with translations of its own");
  test.eq({ de: "", en: "", nl: nlIndex.link }, cells(deIndex.id));
}

test.runTests([
  () => test.resetWTS({
    users: {
      sysop: { grantRights: ["system:sysop"] },
      marge: {} //gets browse rights on part of the translations in testTranslations
    }
  }),
  testSiteReport,
  testSEOSettings,
  testTranslations
]);
