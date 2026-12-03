import * as test from "@mod-webhare_testsuite/js/wts-backend.ts";
import { fetchAsDoc, fetchPreviewAsDoc, getAsDoc } from "@mod-webhare_testsuite/js/whfs";
import { openSite, openFile, whfsType, translationsMutex } from "@webhare/whfs";
import { beginWork, commitWork, runInWork } from "@webhare/whdb";
import { createContentPageRequest } from "@webhare/router";
import { IncomingWebRequest } from "@webhare/router/src/request";
import { IntExtLink, ResourceDescriptor } from "@webhare/services";
import { fetchUCLink } from "../data/image-fetch";
import { createTranslationsTestTree } from "@mod-webhare_testsuite/js/translations";

async function getTranslationGroupOf(id: number) {
  return (await whfsType("platform:web.config").get(id)).translationGroup;
}


async function testBreadCrumbs() {
  const testSiteRoot: string = (await test.getTestSiteJS()).webRoot!;

  let parsed = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/index.rtd");
  let breadcrumbs = test.extractSchemaOrgData(parsed.doc).filter(_ => _["@type"] === "BreadcrumbList");

  test.eq(1, breadcrumbs.length);
  // There should be only one entry with the site's url and the root folder's name
  test.eq([
    {
      "@type": "ListItem",
      item: testSiteRoot,
      name: "webhare_testsuite.testsitejs",
      position: 1
    },
  ], breadcrumbs[0].itemListElement);

  parsed = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/staticpage");
  breadcrumbs = parsed.schemaOrg.filter(_ => _["@type"] === "BreadcrumbList");
  test.eq(1, breadcrumbs.length);
  test.eq([
    {
      "@type": "ListItem",
      item: testSiteRoot,
      name: "webhare_testsuite.testsitejs",
      position: 1
    }, {
      "@type": "ListItem",
      item: testSiteRoot + "TestPages/StaticPage/",
      name: "StaticPage",
      position: 2
    }
  ], breadcrumbs[0].itemListElement);

  const faq = parsed.schemaOrg.find(_ => _["@type"] === "FAQPage");
  test.eqPartial({
    "mainEntity": [
      {
        "@type": "Question",
        "name": "How to find an apprenticeship?",
      }, {
        "@type": "Question",
        "name": "Whom to contact?",
      }
    ]
  }, faq);
}

async function testGTM() {
  { //test HS/HS page with GTM plugin
    const dynamicPage = await fetchPreviewAsDoc("site::webhare_testsuite.testsite/TestPages/consenttest.rtd");
    test.eq({ a: "GTM-TN7QQM", m: true }, dynamicPage.config?.["socialite:gtm"]);
    test.eq(/<wh-socialite-gtm push.*datalayerpush.*420042004200}/, dynamicPage.responsetext);
  }
  { //test TS hosted HS page
    const dynamicPage = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/TestPages/staticpage.html");
    test.eq({ a: "GTM-TN7QQM", m: false }, dynamicPage.config?.["socialite:gtm"]);
    test.eq(/<wh-socialite-gtm push.*datalayerpush.*430043004300}/, dynamicPage.responsetext);
  }
  { //test TS hosted HS page that adds its own datalayer push
    const dynamicPage = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/TestPages/dynamicpage");
    test.eq({ a: "GTM-TN7QQM", m: false }, dynamicPage.config?.["socialite:gtm"]);
    test.eq(/<wh-socialite-gtm push.*datalayerpush.*430043004300}/, dynamicPage.responsetext);
    test.eq(/<wh-socialite-gtm push.*HiThere/, dynamicPage.responsetext);
  }
}

async function testPageMetadata() {
  //HS generated, HS and TS rendered
  for (const site of ["webhare_testsuite.testsite", "webhare_testsuite.testsitejs"]) {
    const siteObj = await openSite(site);
    const dynamicPage = await fetchPreviewAsDoc(`site::${site}/TestPages/dynamicpage`, { setmetadata: "1" });
    const faq = dynamicPage.schemaOrg.find(_ => _["@type"] === "FAQPage");
    test.eqPartial({
      "mainEntity": [
        {
          "@type": "Question",
          "name": "Where is this page's code located?",
          acceptedAnswer: { '@type': 'Answer', text: 'Try basetestpages.whlib#DynamicPage' },
        }
      ]
    }, faq);

    const htmlClasses = dynamicPage.doc.documentElement?.getAttribute("class")?.split(" ") ?? [];
    test.assert(htmlClasses.includes("html--dynamicpage"), "HS generated class should be present in " + site);
    test.eq("asxd-8231", dynamicPage.doc.documentElement?.getAttribute("data-test_data_field"));

    test.eqPartial([{ href: siteObj.webRoot + "TestPages/dynamicpage/?canonical=true" }], dynamicPage.linkMap.get("canonical"), `Canonical link should be present in ${site}`);

    const breadcrumbs = dynamicPage.schemaOrg.filter(_ => _["@type"] === "BreadcrumbList");
    test.eqPartial([
      {
        itemListElement: [
          {
            item: siteObj.webRoot!,
            name: siteObj.name,
          }, {
            item: siteObj.webRoot + "TestPages/dynamicpage/",
            name: "dynamicpage"
          }, {
            item: siteObj.webRoot + "TestPages/dynamicpage/?canonical=true#custom",
            name: "Custom entry"
          }
        ]
      }
    ], breadcrumbs, `Breadcrumbs should be present in ${site} and contain the custom entry added by the page's GetPageBody macro`);

    test.eq("dynamic page", dynamicPage.doc.getElementsByTagName("title")[0]?.textContent, `Page title should be rendered in ${site}`);
    test.eq("A dynamic page", dynamicPage.metaTags.get("description"), `Page description should be present in meta tags in ${site}`);

    test.eq("consilio </script> value", dynamicPage.consilioFields.test_consilio, `Custom consilio field should be present in ${site}`);

    if (site === "webhare_testsuite.testsitejs") {
      //Test pure TS/TS integration. camelCase field names should be converted to snake_case so HareScript can access them
      const dynamicJSPage = await fetchPreviewAsDoc(`site::${site}/TestPages/dynamicpage-js`, { consilio: "1" });
      test.eq({
        wts_page_type: "dynamic",
        wts_image: { alt_text: "Snowbeagle", image_width: 1200 }
      }, dynamicJSPage.consilioFields);
    }

    const dynamicPageNoBreadcrumb = await fetchPreviewAsDoc(`site::${site}/TestPages/dynamicpage`, { setmetadata: "1", nobreadcrumb: "1" });
    test.eq([], dynamicPageNoBreadcrumb.schemaOrg.filter(_ => _["@type"] === "BreadcrumbList"), `Breadcrumbs should not be present in ${site} when nobreadcrumb is set`);
  }

  //test metadata
  const markdowndoc = await openFile("site::webhare_testsuite.testsitejs/testpages/markdownpage");
  const markdownReq = await createContentPageRequest(markdowndoc, { webRequest: new IncomingWebRequest(markdowndoc.link!) });
  test.eq([
    { id: markdowndoc.parentSite!, name: "webhare_testsuite.testsitejs", title: "", link: (await openSite(markdowndoc.parentSite!)).webRoot },
    { id: markdowndoc.parent!, name: "TestPages", title: "", link: null },
    { id: markdowndoc.id, name: "markdownpage", title: "Markdown page", link: markdowndoc.link },
  ], markdownReq.targetPath);
  test.eq("Markdown page", markdownReq.pageMetadata.title);
  test.eq("Markdown page", markdownReq.pageMetadata.pageHeading);

  /* Test SEO titles etc
     doc1:
     - title: Meta title
     - seoTitle: SEO title
     - pageHeading: <should fall back to Meta title>
     - betatestprops#anyField: Any doc1

     doc1-clink1 - points to doc1, no metadata of its own

     doc1-clink2 - points to doc1
     - title: Doc1 Clink2
     - betatestprops#anyField: Any doc1-clink2

     doc1-clink3 - points to doc1
     - seoTitle: Doc1 Clink3 Seo
     - pageHeading: Doc1 Clink3 PH

     doc2:
     - title: (empty, falls back to folder title)
     - seoTitle: (mepty)
     - pageHeading: (empty - no fallback to doc2 fs_object title)

     doc3:
     - title: (empty, falls back to folder title)
     - seoTitle: SEO title
     - pageHeading: (empty - no fallback to doc2 fs_object title or to seo title)
     */
  await beginWork();
  const testfolder = await (await test.getTestSiteJSTemp()).ensureFolder("testmetadata", { title: "Folder title" });
  const testfolderHS = await (await test.getTestSiteHSTemp()).ensureFolder("testmetadata", { title: "Folder title" });

  const doc1 = await testfolder.ensureFile("doc1", { publish: true, title: "The meta title", type: "platform:filetypes.markdown" });
  await whfsType("platform:web.metadata").set(doc1.id, { seoTitle: "The seo title 1" });
  await whfsType("webhare_testsuite:base_test.base_test_props").set(doc1.id, { anyField: "Any doc1" });
  await whfsType("webhare_testsuite:global.type_clone_ondraft").set(doc1.id, { onDraftString: "onDraft-doc1" });

  const doc1HS = await testfolderHS.ensureFile("doc1", { publish: true, title: "The meta title", type: "platform:filetypes.markdown" });
  await whfsType("platform:web.metadata").set(doc1HS.id, { seoTitle: "The seo title 1" });
  await whfsType("webhare_testsuite:base_test.base_test_props").set(doc1HS.id, { anyField: "Any doc1 HS" });
  await whfsType("webhare_testsuite:global.type_clone_ondraft").set(doc1HS.id, { onDraftString: "onDraft-doc1 HS" });

  const doc1Req = await createContentPageRequest(doc1, { webRequest: new IncomingWebRequest(doc1.link!) });
  test.eq("The seo title 1", doc1Req.pageMetadata.title);
  test.eq("The meta title", doc1Req.pageMetadata.pageHeading, "should fallback to Meta title, not seoTitle");

  const doc1clink1 = await testfolder.ensureFile("doc1clink1", { publish: true, title: "", type: "platform:filetypes.contentlink", target: new IntExtLink(doc1.id) });
  const doc1clinkreq1 = await createContentPageRequest(doc1clink1, { webRequest: new IncomingWebRequest(doc1clink1.link!) });
  test.eq(true, doc1clinkreq1.isLinkedContent);
  test.eq("doc1clink1", doc1clinkreq1.pageMetadata.title);
  test.eq("", doc1clinkreq1.pageMetadata.pageHeading);
  test.eq(doc1clink1.id, doc1clinkreq1.getInstanceSource("webhare_testsuite:base_test.base_test_props"));
  test.eq(doc1.id, doc1clinkreq1.getInstanceSource("platform:filetypes.richdocument"));

  await testfolder.update({ indexDoc: doc1clink1.id });
  const doc1clink1asIndex = await openFile(doc1clink1.id);
  const doc1clinkreq1asIndex = await createContentPageRequest(doc1clink1asIndex, { webRequest: new IncomingWebRequest(doc1clink1asIndex.link!) });

  test.eq("Folder title", doc1clinkreq1asIndex.pageMetadata.title);
  test.eq("Folder title", doc1clinkreq1asIndex.pageMetadata.pageHeading);

  const doc1clink2 = await testfolder.ensureFile("doc1clink2", { publish: true, title: "Doc1 Clink2", type: "platform:filetypes.contentlink", target: new IntExtLink(doc1.id) });
  await whfsType("webhare_testsuite:base_test.base_test_props").set(doc1clink2.id, { anyField: "Any doc1-clink2" });

  const doc1clink2HS = await testfolderHS.ensureFile("doc1clink2", { publish: true, title: "", type: "platform:filetypes.contentlink", target: new IntExtLink(doc1HS.id) });
  await whfsType("webhare_testsuite:base_test.base_test_props").set(doc1clink2HS.id, { anyField: "Any doc1-clink2 HS" });

  const doc1clinkreq2 = await createContentPageRequest(doc1clink2, { webRequest: new IncomingWebRequest(doc1clink2.link!) });

  test.eq("Doc1 Clink2", doc1clinkreq2.pageMetadata.title);
  test.eq("Doc1 Clink2", doc1clinkreq2.pageMetadata.pageHeading);

  const doc1clink3 = await testfolder.ensureFile("doc1clink3", { publish: true, type: "platform:filetypes.contentlink", target: new IntExtLink(doc1.id) });
  await whfsType("platform:web.metadata").set(doc1clink3.id, { seoTitle: "Doc1 Clink3 Seo", pageHeading: "Doc1 Clink3 PH" });
  const doc1clinkreq3 = await createContentPageRequest(doc1clink3, { webRequest: new IncomingWebRequest(doc1clink3.link!) });

  test.eq("Doc1 Clink3 Seo", doc1clinkreq3.pageMetadata.title);
  test.eq("Doc1 Clink3 PH", doc1clinkreq3.pageMetadata.pageHeading);

  const doc2 = await testfolder.ensureFile("doc2", { publish: true, title: "", type: "platform:filetypes.markdown" });
  const doc2Req = await createContentPageRequest(doc2, { webRequest: new IncomingWebRequest(doc2.link!) });

  test.eq("doc2", doc2Req.pageMetadata.title);
  test.eq("", doc2Req.pageMetadata.pageHeading);

  await testfolder.update({ indexDoc: doc2.id });
  const doc2AsIndex = await openFile(doc2.id);
  const doc2AsIndexReq = await createContentPageRequest(doc2AsIndex, { webRequest: new IncomingWebRequest(doc2AsIndex.link!) });

  test.eq("Folder title", doc2AsIndexReq.pageMetadata.title);
  test.eq("Folder title", doc2AsIndexReq.pageMetadata.pageHeading);

  const doc3 = await testfolder.ensureFile("doc3", { publish: true, title: "", type: "platform:filetypes.markdown" });
  await whfsType("platform:web.metadata").set(doc3.id, { seoTitle: "The seo title 3" });
  const doc3Req = await createContentPageRequest(doc3, { webRequest: new IncomingWebRequest(doc3.link!) });

  test.eq("The seo title 3", doc3Req.pageMetadata.title);
  test.eq("", doc3Req.pageMetadata.pageHeading);

  await testfolder.update({ indexDoc: doc3.id });
  const doc3AsIndex = await openFile(doc3.id);
  const doc3AsIndexReq = await createContentPageRequest(doc3AsIndex, { webRequest: new IncomingWebRequest(doc3AsIndex.link!) });

  test.eq("The seo title 3", doc3AsIndexReq.pageMetadata.title);
  test.eq("Folder title", doc3AsIndexReq.pageMetadata.pageHeading);

  //TODO test with versions too, they differ from contentlinks

  await commitWork();

  const doc1Preview = await fetchPreviewAsDoc(doc1.id);
  test.eq("Any doc1", doc1Preview.contentDiv?.attributes["data-betatestprops-anyfield"]);
  test.eq("onDraft-doc1", doc1Preview.byId.get("on_draft_string")?.textContent);

  const doc1HSPreview = await fetchPreviewAsDoc(doc1HS.id);
  test.eq("Any doc1 HS", doc1HSPreview.contentDiv?.attributes["data-betatestprops-anyfield"]);
  test.eq("onDraft-doc1 HS", doc1HSPreview.byId.get("on_draft_string")?.textContent);

  const doc1clink2Preview = await fetchPreviewAsDoc(doc1clink2.id);
  test.eq("Any doc1-clink2", doc1clink2Preview.contentDiv?.attributes["data-betatestprops-anyfield"]);
  test.eq("onDraft-doc1", doc1clink2Preview.byId.get("on_draft_string")?.textContent);

  const doc1clink2HSPreview = await fetchPreviewAsDoc(doc1clink2HS.id);
  test.eq("Any doc1-clink2 HS", doc1clink2HSPreview.contentDiv?.attributes["data-betatestprops-anyfield"]);
  test.eq("onDraft-doc1 HS", doc1clink2HSPreview.byId.get("on_draft_string")?.textContent);
}

async function testOpenGraph() {
  await runInWork(async () => {
    //Setup test
    await (await test.getTestSiteHSTemp()).ensureFile("opengraph.html", { data: await ResourceDescriptor.from("<p>Een <b>test</b> pagina</p>") });
  });

  {
    const parsed = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/staticpage");
    test.eq({
      type: "website",
      title: "StaticPage",
      url: /\/TestPages\/StaticPage\/$/
    }, parsed.openGraph);
  }

  {
    const parsed = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/metadata");
    test.eq({
      //url: /\/TestPages\/metadata\/$/, //TODO dynamic pages should probably get a canonical URL too
      type: "website",
      title: "metadata",
      image: {
        url: "https://beta.webhare.net/testpages/metadata/testimage.jpg",
        alt: "Test image",
      },
    }, parsed.openGraph, "Opengraph data should have been merged (siteName/type was global)");
  }

  for (const site of ["webhare_testsuite.testsite", "webhare_testsuite.testsitejs"]) { //The JS part of this test will verify proper transfer of opengraph data from HS to TS
    //test HS giving us readable metadata
    const testSite = await openSite(site);
    await runInWork(async () => (await testSite.openFolder("tmp")).ensureFile("opengraph.html", { data: await ResourceDescriptor.from("<p>Een <b>test</b> pagina</p>"), type: "platform:filetypes.html" }));

    const dynPageWithShareImage = await fetchAsDoc(`site::${site}/testpages/dynamicpage`, { shareimage: "1" });
    test.eq({
      image: {
        url: testSite.webRoot! + "TestPages/rangetestfile.jpeg"
      },
      title: "dynamicpage",
      type: "website"
    }, dynPageWithShareImage.openGraph);

    const dynPageWithShareImage2 = await fetchAsDoc(`site::${site}/testpages/dynamicpage`, { shareimage: "2" });
    test.eq({
      image: {
        url: uri => uri.startsWith(new URL(testSite.webRoot!).origin),  //expect an absolute URL
        width: 1200,
        height: 630,
        type: "image/jpeg"
      },
      title: "dynamicpage",
      type: "website"
    }, dynPageWithShareImage2.openGraph);

    const checkImage2 = await fetchUCLink(dynPageWithShareImage2.openGraph!.image!.url!, "image/jpeg");
    test.eq(false, checkImage2.isFastResult, "ensure we didn't get an image/jpeg just because UC was in a hurry");
    test.eq("image/jpeg", checkImage2.contentType);

    test.eq({
      title: "A share title",
      description: "A share description",
      type: "website"
    }, (await fetchAsDoc(`site::${site}/testpages/dynamicpage`, { sharedescription: "1" })).openGraph);

    test.eq({
      title: "opengraph.html",
      type: "website",
      siteName: "PluginTest"
    }, (await fetchPreviewAsDoc(`site::${site}/tmp/opengraph.html`)).openGraph);

    if (site === "webhare_testsuite.testsitejs") {
      //Test pure TS/TS integration. There's no TS->HS channel for OG data so can't run tests there
      const dynPageWithJSShareImage = await fetchAsDoc(`site::webhare_testsuite.testsitejs/testpages/dynamicpage-js`, { shareimage: "1" });
      test.eq({
        image: {
          url: testSite.webRoot! + "TestPages/rangetestfile.jpeg"
        },
        title: "dynamicpage-js",
        type: "website"
      }, dynPageWithJSShareImage.openGraph);

      const dynPageWithJSShareImage2 = await fetchAsDoc(`site::webhare_testsuite.testsitejs/testpages/dynamicpage-js`, { shareimage: "2" });
      test.eq({
        image: {
          url: uri => uri.startsWith(new URL(testSite.webRoot!).origin),  //expect an absolute URL
          width: 1200,
          height: 630,
          type: "image/jpeg"
        },
        title: "dynamicpage-js",
        type: "website"
      }, dynPageWithJSShareImage2.openGraph);

      const checkImageJS2 = await fetchUCLink(dynPageWithJSShareImage2.openGraph!.image!.url!, "image/jpeg");
      test.eq(false, checkImageJS2.isFastResult, "ensure we didn't get an image/jpeg just because UC was in a hurry");
      test.eq("image/jpeg", checkImageJS2.contentType);
    }
  }
}

// Verifies pageMetadata.translations and the hreflang links. See createTranslationsTestTree for the structure
async function testTranslations() {
  const jsTemp = await test.getTestSiteJSTemp();
  const { enFolder, deFolder, nlFolder, privacy, uwGegevens, untranslated, dutchInEnglish } = await runInWork(() => createTranslationsTestTree(jsTemp), { mutex: translationsMutex });

  ////////////////////////////////////////////////////////////////
  // STORY: pageMetadata.translations lists the page itself, its translations and the fallbacks for missing languages
  const privacyReq = await createContentPageRequest(privacy, { webRequest: new IncomingWebRequest(privacy.link!) });
  test.eq([
    { lang: "de", id: deFolder.id, link: deFolder.link, isFallback: true, isCurrent: false },
    { lang: "en", id: privacy.id, link: privacy.link, isFallback: false, isCurrent: true },
    { lang: "nl", id: uwGegevens.id, link: uwGegevens.link, isFallback: false, isCurrent: false },
  ], privacyReq.pageMetadata.translations);

  ////////////////////////////////////////////////////////////////
  // STORY: Only the real translations get an hreflang link, including the page itself
  test.eq([
    { rel: "alternate", hreflang: "en", href: privacy.link! },
    { rel: "alternate", hreflang: "nl", href: uwGegevens.link! },
  ], (await getAsDoc(privacy.whfsPath)).linkMap.get("alternate"));
  test.eq([
    { rel: "alternate", hreflang: "en", href: privacy.link! },
    { rel: "alternate", hreflang: "nl", href: uwGegevens.link! },
  ], (await getAsDoc(uwGegevens.whfsPath)).linkMap.get("alternate"), "The translation links back");

  ////////////////////////////////////////////////////////////////
  // STORY: A page with only fallbacks gets them in pageMetadata, with its site language as its own, but no hreflang links.
  //        Its own name gives about-nl the site language 'nl', although it's below fallback-en/, which is the fallback
  //        for 'en' itself
  const dutchReq = await createContentPageRequest(dutchInEnglish, { webRequest: new IncomingWebRequest(dutchInEnglish.link!) });
  test.eq([
    { lang: "de", id: deFolder.id, link: deFolder.link, isFallback: true, isCurrent: false },
    { lang: "en", id: enFolder.id, link: enFolder.link, isFallback: true, isCurrent: false },
    { lang: "nl", id: dutchInEnglish.id, link: dutchInEnglish.link, isFallback: false, isCurrent: true },
  ], dutchReq.pageMetadata.translations);
  test.eq(undefined, (await getAsDoc(dutchInEnglish.whfsPath)).linkMap.get("alternate"));

  ////////////////////////////////////////////////////////////////
  // STORY: A page below fallback-en/ has the site language 'en', so it lists itself as that
  const untranslatedReq = await createContentPageRequest(untranslated, { webRequest: new IncomingWebRequest(untranslated.link!) });
  test.eq([
    { lang: "de", id: deFolder.id, link: deFolder.link, isFallback: true, isCurrent: false },
    { lang: "en", id: untranslated.id, link: untranslated.link, isFallback: false, isCurrent: true },
    { lang: "nl", id: nlFolder.id, link: nlFolder.link, isFallback: true, isCurrent: false },
  ], untranslatedReq.pageMetadata.translations);
  test.eq(undefined, (await getAsDoc(untranslated.whfsPath)).linkMap.get("alternate"));

  ////////////////////////////////////////////////////////////////
  // STORY: A page without a site language can't be a translation, even if it has the translation group of others
  const group = await getTranslationGroupOf(privacy.id);
  const noLang = await runInWork(async () => {
    const page = await jsTemp.createFile("metadata-nolang", { type: "platform:filetypes.richdocument", data: null, publish: true });
    await whfsType("platform:web.config").set(page.id, { translationGroup: group });
    return await openFile(page.id);
  });
  const noLangReq = await createContentPageRequest(noLang, { webRequest: new IncomingWebRequest(noLang.link!) });
  test.eq([], noLangReq.pageMetadata.translations);
  test.eq(undefined, (await getAsDoc(noLang.whfsPath)).linkMap.get("alternate"));
  test.eq([
    { rel: "alternate", hreflang: "en", href: privacy.link! },
    { rel: "alternate", hreflang: "nl", href: uwGegevens.link! },
  ], (await getAsDoc(privacy.whfsPath)).linkMap.get("alternate"), "It isn't a translation of the others either");

  ////////////////////////////////////////////////////////////////
  // STORY: A newer member with the same language as an older one isn't a translation, so there's never more than one
  //        hreflang link per language
  const duplicate = await runInWork(async () => {
    const page = await jsTemp.createFile("duplicate-nl", { type: "platform:filetypes.richdocument", data: null, publish: true });
    await whfsType("platform:web.config").set(page.id, { translationGroup: group });
    return await openFile(page.id);
  });
  const duplicateReq = await createContentPageRequest(duplicate, { webRequest: new IncomingWebRequest(duplicate.link!) });
  test.eq([{ lang: "en", id: privacy.id, link: privacy.link, isFallback: false, isCurrent: false }], duplicateReq.pageMetadata.translations);
  test.eq(undefined, (await getAsDoc(duplicate.whfsPath)).linkMap.get("alternate"));

  ////////////////////////////////////////////////////////////////
  // STORY: An index document without translations of its own gets the translations of its folder
  const [enIndex, nlIndex] = await runInWork(async () => {
    const indexes = [];
    for (const folder of [enFolder, nlFolder]) {
      const index = await folder.createFile("index.rtd", { type: "platform:filetypes.richdocument", data: null, publish: true });
      await folder.update({ indexDoc: index.id });
      indexes.push(await openFile(index.id));
    }
    return indexes;
  });
  test.eq([
    { rel: "alternate", hreflang: "en", href: enIndex.link! },
    { rel: "alternate", hreflang: "nl", href: nlIndex.link! },
  ], (await getAsDoc(enIndex.whfsPath)).linkMap.get("alternate"), "fallback-de/ has no index document, so it has no link");

  ////////////////////////////////////////////////////////////////
  // STORY: An unpublished translation gets no hreflang link
  await runInWork(async () => {
    const file = await openFile(uwGegevens.id);
    await file.update({ publish: false });
  });
  test.eq([], (await getAsDoc(privacy.whfsPath)).linkMap.get("alternate") ?? [], "Only the page itself is left, so no links at all");
}

test.runTests([
  test.resetWTS,
  testBreadCrumbs,
  testGTM,
  testPageMetadata,
  testOpenGraph,
  testTranslations,
]);
