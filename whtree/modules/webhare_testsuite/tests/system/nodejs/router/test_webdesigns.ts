import * as test from "@mod-webhare_testsuite/js/wts-backend.ts";
import * as whfs from "@webhare/whfs";
import { createContentPageRequest, type WebResponse } from "@webhare/router";
import { coreWebHareRouter } from "@webhare/router/src/corerouter";
import { captureJSPage } from "@mod-publisher/js/internal/capturejsdesign";
import { IncomingWebRequest } from "@webhare/router/src/request";
import { renderContentPage } from "@webhare/router/src/siterequest";
import { CodeContext } from "@webhare/services/src/codecontexts";
import { getTidLanguage } from "@webhare/gettid";
import { parseDocAsXML } from "@mod-system/js/internal/generation/xmlhelpers";
import { litty, littyToString } from "@webhare/litty";
import { backendConfig, buildInstance, buildRTD, buildWidget, IntExtLink, ResourceDescriptor } from "@webhare/services";
import type { } from "@mod-publisher/js/internal/plugins/gtmplugin.ts"; //make config["socialite:gtm"] work
import { parseResponse, getWHConfig, getAsDoc, fetchPreviewAsDoc } from "@mod-webhare_testsuite/js/whfs";
import { loadlib } from "@webhare/harescript";
import { getTestSiteJS } from "@mod-webhare_testsuite/js/wts-backend.ts";
import { openSite } from "@webhare/whfs";
import { beginWork, commitWork, runInWork } from "@webhare/whdb";
import { getAssetBase } from "@webhare/env";
import { createHash } from "node:crypto";

async function verifyMarkdownResponse(markdowndoc: whfs.WHFSObject, response: WebResponse) {
  const doc = parseDocAsXML(await response.text(), "text/html", { rewriteHTML: true });
  test.eq(markdowndoc.whfsPath, doc.getElementById("whfspath")?.textContent, "Expect our whfspath to be in the source");

  const contentdiv = doc.getElementById("content");
  test.eq("Markdown file", contentdiv?.getElementsByTagName("h2")[0]?.textContent);
  test.eq("heading2", contentdiv?.getElementsByTagName("h2")[0]?.getAttribute("class"));
  const firstpara = contentdiv?.getElementsByTagName("p")[0];
  test.assert(firstpara);
  test.eq("This is a commonmark marked down file with a JS link.", firstpara.textContent);
  const firstlink = firstpara.getElementsByTagName("a")[0];
  test.eq('javascript:alert(%22HI%22)', firstlink.getAttribute("href"));
  test.eq('JS link', firstlink.textContent);
  test.eq("commonmark", firstpara.getElementsByTagName("code")[0]?.textContent);
  test.eq("normal", firstpara.getAttribute("class"));
  //FIXME also ensure proper classes on table and tr/td!
  test.eq("baz", contentdiv?.getElementsByTagName("td")[0]?.textContent);
  test.eq("bim", contentdiv?.getElementsByTagName("td")[1]?.textContent);

  const nextpara = contentdiv?.getElementsByTagName("p")[1];
  const nextlink = nextpara.getElementsByTagName("a")[0];
  test.eq('http://example.net/linkify', nextlink.getAttribute("href"));
  test.eq('http://example.net/linkify', nextlink.textContent);
}

//Test SiteResponse. we look a lot like testRouter except that we're not really using the file we open but just need it to bootstrap SiteRequest
async function testPageResponse() {
  // Create a SiteRequest so we have context for a SiteResponse
  const markdowndoc = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/markdownpage");
  const sitereq = await createContentPageRequest(markdowndoc, { webRequest: new IncomingWebRequest(markdowndoc.link!) });
  sitereq.setFrontendData("webhare_testsuite:otherdata", { otherData: 112233 });

  const response: WebResponse = await sitereq.buildWebPage(litty`<p>This is a body!</p>`);
  const responsetext = await response.text();
  const doc = parseDocAsXML(responsetext, 'text/html', { rewriteHTML: true });
  test.eq(markdowndoc.whfsPath, doc.getElementById("whfspath")?.textContent, "Expect our whfspath to be in the source");
  test.eq("en", doc.documentElement?.getAttribute("lang"));
  const whfspath = doc.getElementById("whfspath");
  test.eq("/webhare-tests/webhare_testsuite.testsitejs/TestPages/markdownpage", whfspath?.textContent);

  const contentdiv = doc.getElementById("content");
  test.eq("This is a body!", contentdiv?.getElementsByTagName("p")[0]?.textContent);
  test.eq("text/html;charset=utf-8", response.headers.get("content-type"));

  //Verify the GTM plugin is present
  const config = getWHConfig(doc);
  test.eq({ "a": "GTM-TN7QQM", "m": false }, config["socialite:gtm"]);
  test.eq({ otherData: 112233 }, config["webhare_testsuite:otherdata"]);
  test.eq({ notOurAlarmCode: 424242 }, config["webhare_testsuite:basetestjs"]);

  //Verify the GTM noscript is gone, the current GTM install code no longer has one
  test.assert(!responsetext.includes("googletagmanager.com/ns.html"), "GTM noscript iframe should not be present");

  //Render a widget
  const jsWidget1 = await sitereq.renderWidget(await buildInstance({
    whfsType: "webhare_testsuite:base_test.jswidget1",
    data: { field1: "value1" }
  }));
  test.eq(`<div>value1</div>`, await littyToString(jsWidget1));

  //Preview a HS widget
  const hsWidget = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/hswidget-embed-lvl1");
  test.eqPartial([{ tag: 'div', attributes: { class: "level1widget", "data-whfsfileid": String(hsWidget.id) } }, {}], hsWidget.bodyElements);

  //Regression: the '<b></b>' part was rendered as '[Object object]'
  //Blocks are rendered using their block style in the site's RTD type: basetestjs has no 'intro' style, and uses a div for 'mycustomstyle'
  const richDocument = await sitereq.renderRTD(await buildRTD([
    { h1: ["Heading 1"] },
    { tag: "p", items: [] }, //empty line without items
    { "p.intro": [{ text: "default p with " }, { text: "bold", bold: true }, { text: " text." }] },
    { "div.mycustomstyle": ["custom div"] },
    { "p.mycustomstyle": ["custom p"] }
  ]));
  test.eq(`<h1 class="heading1">Heading 1</h1><p class="normal"><br></p><p class="normal">default p with <b>bold</b> text.</p><div class="mycustomstyle">custom div</div><div class="mycustomstyle">custom p</div>`, await littyToString(richDocument));

  //Regression: images we can't resize (eg SVGs, which have no width/height) threw instead of rendering their alt text like HareScript does
  const svgImage = await ResourceDescriptor.fromResource("mod::webhare_testsuite/web/img/testicon_1.b.svg", { mediaType: "image/svg+xml", getHash: true });
  const svgDocument = await sitereq.renderRTD(await buildRTD([{ p: ["SVG: ", { image: svgImage, alt: "<icon>" }, { image: svgImage }] }]));
  test.eq(`<p class="normal">SVG: &lt;icon&gt;</p>`, await littyToString(svgDocument));
}

//renderRTD uses the page's RTD type unless given an rtdType. RTDs rendered by widgets inside an RTD default to the RTD type of the RTD containing the widget
async function testRenderRTDType() {
  const markdowndoc = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/markdownpage");
  const sitereq = await createContentPageRequest(markdowndoc, { webRequest: new IncomingWebRequest(markdowndoc.link!) });

  //The page uses the basetestjs RTD type which has a HEADING3 style. testrichdoc has no h3 style, so it renders h3s as normal paragraphs
  const testRichDocType = "http://www.webhare.net/xmlns/webhare_testsuite/testrichdoc";
  //An RTD containing a widget with an RTD, containing another widget with an RTD
  const nestedRTD = await buildRTD([
    { "h3.heading3": "Level 1" },
    {
      widget: await buildWidget("webhare_testsuite:base_test.jsrtdwidget", {
        contents: await buildRTD([
          { "h3.heading3": "Level 2" },
          { widget: await buildWidget("webhare_testsuite:base_test.jsrtdwidget", { contents: await buildRTD([{ "h3.heading3": "Level 3" }]) }) }
        ])
      })
    }
  ]);

  ////////////////////////////////////////////////////////////////
  // STORY: Without an rtdType, the RTDs at all levels are rendered with the page's RTD type
  const withPageType = `<h3 class="heading3">Level 1</h3><div class="jsrtdwidget"><h3 class="heading3">Level 2</h3><div class="jsrtdwidget"><h3 class="heading3">Level 3</h3></div></div>`;
  test.eq(withPageType, await littyToString(await sitereq.renderRTD(nestedRTD)));

  ////////////////////////////////////////////////////////////////
  // STORY: An rtdType also applies to the RTDs rendered by the widgets inside the RTD, at every level
  test.eq(`<p class="normal">Level 1</p><div class="jsrtdwidget"><p class="normal">Level 2</p><div class="jsrtdwidget"><p class="normal">Level 3</p></div></div>`,
    await littyToString(await sitereq.renderRTD(nestedRTD, { rtdType: testRichDocType })));

  ////////////////////////////////////////////////////////////////
  // STORY: The rtdType doesn't stick to the request
  test.eq(withPageType, await littyToString(await sitereq.renderRTD(nestedRTD)));
  test.eq(`<div class="jsrtdwidget"><h3 class="heading3">Level 2</h3></div>`,
    await littyToString(await sitereq.renderWidget(await buildWidget("webhare_testsuite:base_test.jsrtdwidget", { contents: await buildRTD([{ "h3.heading3": "Level 2" }]) }))),
    "A widget rendered directly by the page should use the page's RTD type");

  ////////////////////////////////////////////////////////////////
  // STORY: The RTD type's b= and i= settings choose the tags for bold and italic text
  test.eq(`<p class="normal"><strong>B</strong><em>I</em></p>`,
    await littyToString(await sitereq.renderRTD(await buildRTD([{ p: [{ text: "B", bold: true }, { text: "I", italic: true }] }]), { rtdType: "http://www.webhare.net/xmlns/webhare_testsuite/rtd/strong-em" })));
}

async function testPaths() {
  test.eq(null, getAssetBase(), "verify initial state");

  async function verifyImageDoc(expectCDN: boolean) {
    const staticDoc = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/images");
    const smallBob = staticDoc.doc.getElementById("smallbob");
    test.assert(smallBob);

    test.eq(expectCDN ? "https://beta.webhare.net/sub/.wh/mod/webhare_testsuite/public/img/smallbob.jpg" : "/.wh/mod/webhare_testsuite/public/img/smallbob.jpg", smallBob.getAttribute("src"));

    const fish = staticDoc.doc.getElementsByClassName("wh-rtd__img")[0];
    test.eq(expectCDN ? /^https:\/\/beta\.webhare\.net\/sub\/\.wh\/ea\/uc\// : /^\/\.wh\/ea\/uc\//, fish?.getAttribute("src"));
  }

  await verifyImageDoc(false);

  await beginWork();
  const testsite = await openSite("webhare_testsuite.testsitejs");
  test.eq(null, testsite.cdnBaseURL, "should have been cleared by test.reset");

  await test.throws(/must end with a slash/, () => testsite.update({ cdnBaseURL: "" }));
  await test.throws(/must end with a slash/, () => testsite.update({ cdnBaseURL: "https://beta.webhare.net/sub" }));

  await testsite.update({ cdnBaseURL: "https://beta.webhare.net/sub/" });
  test.eq("https://beta.webhare.net/sub/", testsite.cdnBaseURL);
  await commitWork();

  await verifyImageDoc(true);
  test.eq(null, getAssetBase(), "assetbase we see shouldn't have changed");

  await runInWork(() => testsite.update({ cdnBaseURL: null })); // Reset for further tests
}

async function testDynamicPage() {
  {
    const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/dynamicpage-js");
    const fetchResult = await fetch(dynamicPage.link + "?echo=1234");
    const response = parseResponse(await fetchResult.text());
    test.eqPartial([{ tag: "p", textContent: 'renderDynamicPage(echo = 1234)' }], response.contentElements);
    test.eq(/Dynamic request from/, response.doc.getElementById("isdynamicrequest")?.textContent);
  }

  //Verify TestPages/dynamicpage-override-js/ is indeed being handled by JS (it's a SHTML page but being overridden using siteprofiles)
  {
    { //HS site
      const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsite/TestPages/dynamicpage-override-js");
      const fetchResult = await fetch(dynamicPage.link + "?echo=12378");
      const response = parseResponse(await fetchResult.text());
      test.eqPartial([{ tag: "p", textContent: 'renderDynamicPage(echo = 12378)' }], response.contentElements, dynamicPage.link + "?echo=12378");
    }
    { //JS site
      const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsitejs/TestPages/dynamicpage-override-js");
      const fetchResult = await fetch(dynamicPage.link + "?echo=12379");
      const response = parseResponse(await fetchResult.text());
      test.eqPartial([{ tag: "p", textContent: 'renderDynamicPage(echo = 12379)' }], response.contentElements, dynamicPage.link + "?echo=12379");
    }
  }

  //Verify TestPages/dynamicpage-override-js/ can jump into a HS router
  {
    { //HS site
      const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsite/TestPages/dynamicpage-override-js");
      const fetchResult = await fetch(dynamicPage.link + "?echo=12378&hsroute=1");
      const response = parseResponse(await fetchResult.text());
      test.eqPartial([{ tag: "p", textContent: /JSRenderedHSRouter: {.*}/ }], response.contentElements, fetchResult.url);

      const content = JSON.parse((response.contentElements[0] as { textContent: string }).textContent!.substr(20));
      test.eqPartial({
        absolutebaseurl: /webhare_testsuite.testsite\/TestPages\/dynamicpage-override-js\/$/,
        hsroute: 1,
        subpath: "",
        targetobject: "/webhare-tests/webhare_testsuite.testsite/TestPages/dynamicpage-override-js"
      }, content, fetchResult.url);
    }
    { //JS site
      const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsitejs/TestPages/dynamicpage-override-js");
      const fetchResult = await fetch(dynamicPage.link + "?echo=12379&hsroute=17");
      const response = parseResponse(await fetchResult.text());
      test.eqPartial([{ tag: "p", textContent: /JSRenderedHSRouter: {.*}/ }], response.contentElements, fetchResult.url);

      const content = JSON.parse((response.contentElements[0] as { textContent: string }).textContent!.substr(20));
      test.eqPartial({
        absolutebaseurl: /webhare_testsuite.testsitejs\/TestPages\/dynamicpage-override-js\/$/,
        hsroute: 17,
        subpath: "",
        targetobject: "/webhare-tests/webhare_testsuite.testsitejs/TestPages/dynamicpage-override-js"
      }, content, fetchResult.url);
    }
  }

  //Verify TestPages/dynamicpage-override-hs/ is indeed being handled by its new handler (but still a HS one)
  {
    { //HS site
      const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsite/TestPages/dynamicpage-override-hs");
      const fetchResult = await fetch(dynamicPage.link + "?echo=12378");
      const response = parseResponse(await fetchResult.text());
      test.eqPartial([{ attributes: { id: "dynamicpage_override" }, tag: "div", textContent: "This is DynamicPageOverride with echo=12378" }], response.contentElements, dynamicPage.link + "?echo=12378");
    }
    { //JS site
      const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsitejs/TestPages/dynamicpage-override-hs");
      const fetchResult = await fetch(dynamicPage.link + "?echo=12378");
      const response = parseResponse(await fetchResult.text());
      test.eqPartial([
        { attributes: { id: "dynamicpage_override" }, tag: "div", textContent: "This is DynamicPageOverride with echo=12378" },
        { attributes: { id: "dynamicpageinfo" }, tag: "div", textContent: '{"echoWebVar":"12378"}' }
      ], response.contentElements, dynamicPage.link + "?echo=12378");
      test.eq({ echoWebVar: "12378" }, response.config?.["webhare_testsuite:dynamicpagefrontend"]);
    }
  }

  //Verify TestPages/dynfolder is routed properly
  {
    //HS Site
    { //HS site
      const dynamicPage = await whfs.openFolder("site::webhare_testsuite.testsite/TestPages/dynfolder/");
      test.assert(dynamicPage.link, "Folder should have a link since it has an index doc");
      const fetchResult = await fetch(dynamicPage.link);
      const response = parseResponse(await fetchResult.text());
      test.eqPartial({ attributes: { id: "whfspath" }, tag: "div", textContent: "/webhare-tests/webhare_testsuite.testsite/TestPages/dynfolder/index" }, response.bodyElements[1], dynamicPage.link);
    }
    { //JS site
      const dynamicPage = await whfs.openFolder("site::webhare_testsuite.testsitejs/TestPages/dynfolder/");
      test.assert(dynamicPage.link, "Folder should have a link since it has an index doc");
      const fetchResult = await fetch(dynamicPage.link);
      const response = parseResponse(await fetchResult.text());
      test.eqPartial({ attributes: { id: "whfspath" }, tag: "div", textContent: "/webhare-tests/webhare_testsuite.testsitejs/TestPages/dynfolder/index" }, response.bodyElements[1], dynamicPage.link);
    }
  }

  { //Verify the form test renders (testing the RunPageForWHFSId path)
    const formtesturl: string = await loadlib("mod::publisher/lib/internal/forms/hooks.whlib").getFormTestURL((await getTestSiteJS()).id);
    const finalurl = new URL(formtesturl, backendConfig.backendURL).href;
    console.log("Form test URL:", finalurl);
    const fetchResult = parseResponse(await (await fetch(finalurl)).text());
    test.eq(/Basetest title.*Full demo/s, fetchResult.responsetext, "Verifies both the template 'Basetest title' and content 'Full demo' appears");
    test.eq(2, fetchResult.responsetext.split("<html").length, "Response should not contain nested html tags");
  }

  { //Verify the dynrouter works. dynrouter = mod::webhare_testsuite/lib/publisher/testsitedesign.whlib#TestRouter
    const finalurl = (await getTestSiteJS()).webRoot + "testpages/dynrouter/?test=sendwebfile";
    console.log("dynrouter test URL:", finalurl);
    const fetchResult = await fetch(finalurl);
    test.eq("text/plain", fetchResult.headers.get("Content-Type"));
    test.eq("A web file -\u0000- with a null", await fetchResult.text());
    test.eq([/^cookie1=eins/, /^cookie2=zwei/], fetchResult.headers.getSetCookie());
  }

  { //Verify ResetWebResponse only discards what the page itself printed so far
    const finalurl = (await getTestSiteJS()).webRoot + "testpages/dynrouter/?test=reset";
    const text = await (await fetch(finalurl)).text();
    test.eq(/Basetest title.*After reset/s, text, finalurl);
    test.assert(!text.includes("Should be discarded"));
  }

  { //Verify a router can redirect after a static HS page was rendered in the same code context (and so in the same HSVM)
    const staticPage = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/staticpage.html");
    const routerPage = await whfs.openFileOrFolder("site::webhare_testsuite.testsitejs/testpages/dynrouter");
    await using context = new CodeContext("static page and redirect");
    await context.run(async () => {
      test.eq(/HTML CODE/, await (await renderContentPage(staticPage)).text());
      const redirect = await renderContentPage(routerPage, { url: routerPage.link + "?test=redirect" });
      test.eq(303, redirect.status);
      test.eq("https://www.example.net/redirected", redirect.headers.get("location"));
    });
  }

  { //Verify HS RunPageWithContents in a TS design
    const testurl = backendConfig.backendURL + "tollium_todd.res/webhare_testsuite/tests/webdesign.shtml?type=RunPageWithContents";
    const fetchResult = await fetch(testurl);
    test.eq(200, fetchResult.status, "Failed to fetch " + testurl);
    const text = await fetchResult.text();
    test.eq(/Basetest title.*This is RunPageWithContents/s, text, "Verifies both the template 'Basetest title' and content 'This is RunPageWithContents' appears");
    test.eq(2, text.split("<html").length, "Response should not contain nested html tags");
  }
}

/** startMacro pages generate the whole response themselves. Verify they work the same in a HS and a TS webdesign */
async function testDynamicStartMacro() {
  for (const tmp of [await test.getTestSiteHSTemp(), await test.getTestSiteJSTemp()]) {
    await beginWork();
    const page = await tmp.createFile("startmacro", { type: "webhare_testsuite:base_test.startmacro_page", publish: true });
    await commitWork();
    await test.waitForPublishCompletion(tmp.id);
    const link = page.link;
    test.assert(link);

    ////////////////////////////////////////////////////////////////
    // STORY: Printed output and headers are returned, without the webdesign around it
    const getResult = await fetch(link + "?echo=get");
    test.eq(200, getResult.status, link);
    test.eq("application/json", getResult.headers.get("content-type"));
    test.eq("1", getResult.headers.get("x-wts-startmacro"));
    test.eq({ absolutebaseurl: link, subpath: "", append: "?echo=get", method: "GET", echo: "get", scriptid: page.id }, await getResult.json());

    ////////////////////////////////////////////////////////////////
    // STORY: Subpaths and POST variables reach the macro
    const postResult = await fetch(link + "!/sub/path", { method: "POST", body: new URLSearchParams({ echo: "post" }) });
    test.eq({ absolutebaseurl: link, subpath: "!/sub/path", append: "", method: "POST", echo: "post", scriptid: page.id }, await postResult.json());

    ////////////////////////////////////////////////////////////////
    // STORY: The macro controls the status code and can discard or replace its output
    const teapotResult = await fetch(link + "!/teapot");
    test.eq(418, teapotResult.status);
    test.eq("I'm a teapot", await teapotResult.text());

    test.eq("After reset", await (await fetch(link + "!/reset")).text());

    const fileResult = await fetch(link + "!/sendwebfile");
    test.eq("text/plain", fileResult.headers.get("content-type"));
    test.eq("A web file", await fileResult.text());

    const redirectResult = await fetch(link + "!/redirect", { redirect: "manual" });
    test.eq(303, redirectResult.status);
    test.eq(link + "?redirected=1", redirectResult.headers.get("location"));

    test.eq(204, (await fetch(link + "!/nocontent")).status);
    test.eq(304, (await fetch(link + "!/notmodified")).status);

    const forbiddenResult = await fetch(link + "!/forbidden");
    test.eq(403, forbiddenResult.status);
    test.eq("Not allowed", await forbiddenResult.text());

    ////////////////////////////////////////////////////////////////
    // STORY: The macro can read all variables and the raw request body
    const varsResult = await fetch(link + "!/request?a=1", { method: "POST", body: new URLSearchParams({ b: "post" }) });
    test.eq({
      body: "b=post",
      vars: [{ name: "a", value: "1", ispost: false, data: "1" }, { name: "b", value: "post", ispost: true, data: "post" }],
      length: 4
    }, await varsResult.json());

    const bodyResult = await fetch(link + "!/request", { method: "POST", body: "<x>\u20AC</x>", headers: { "content-type": "text/xml" } });
    test.eq({ body: "<x>\u20AC</x>", vars: [], length: 0 }, await bodyResult.json());

    ////////////////////////////////////////////////////////////////
    // STORY: The macro receives uploaded files
    const bigFile = Buffer.alloc(200_000, "0123456789");
    const upload = new FormData;
    upload.append("big", new File([bigFile], "big.bin"));
    upload.append("empty", new File([], "")); //this is what browsers send if no file is selected
    upload.append("field", "a field");
    upload.append("text", new File(["text \u20AC"], "t\u00E9st.txt", { type: "text/plain" }));
    const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex").toUpperCase();
    const uploadResult = await fetch(link + "!/upload", { method: "POST", body: upload });
    test.eq({
      vars: [
        { name: "big", value: "0123456789", valuelength: 4096, filename: "big.bin", ispost: true, hash: hash(bigFile) },
        { name: "empty", value: "", valuelength: 0, filename: "", ispost: true, hash: hash("") },
        { name: "field", value: "a field", valuelength: 7, filename: "", ispost: true, hash: hash("a field") },
        { name: "text", value: "text \u20AC", valuelength: 8, filename: "t\u00E9st.txt", ispost: true, hash: hash("text \u20AC") }
      ],
      value: "text \u20AC",
      filename: "t\u00E9st.txt",
      content: "text \u20AC",
      length: 200_000
    }, await uploadResult.json());

    ////////////////////////////////////////////////////////////////
    // STORY: The macro can run a page that does use the webdesign
    for (const reset of ["", "1"]) {
      const pageText: string = await (await fetch(link + "!/page?reset=" + reset)).text();
      test.eq(/Page run by a startMacro/, pageText);
      test.assert(!pageText.includes("Should be discarded"));
      if (!reset) //resetting a page in a HS webdesign also discards the start of the page
        test.eq(2, pageText.split("<html").length, "Expect the webdesign around the page exactly once");
    }

    ////////////////////////////////////////////////////////////////
    // STORY: Running the webdesign itself isn't supported in a TS webdesign. Expect an error, not a page without its design
    const isTSDesign = tmp.id === (await test.getTestSiteJSTemp()).id;
    const webdesignResult = await fetch(link + "!/webdesign");
    const webdesignText = await webdesignResult.text();
    test.eq(isTSDesign ? 500 : 200, webdesignResult.status);
    test.eq(!isTSDesign, webdesignText.includes("Contents run by a startMacro"));
  }
}

function testIsMinified(text: string) {
  return text.match(/<meta charset="?utf-8"?><title>/);
}

async function testPageResponseApplies() {
  //test various <apply>s and that they affect the webdesign
  const psAfDoc = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/staticpage-ps-af");
  test.eq("ps-AF", psAfDoc.doc.documentElement?.getAttribute("lang"));
  test.eq("width=device-width,initial-scale=1", psAfDoc.metaTags.get("viewport"), "minify step removed the space");
  test.eq("ltr", psAfDoc.doc.documentElement?.getAttribute("dir"));
  test.assert(testIsMinified(psAfDoc.responsetext));
}

async function testPageResponseMarkdown() {
  //above tests skip over the actual page to build. let's actually render one now
  const { doc } = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/markdownpage");
  const contentdiv = doc.getElementById("content");
  test.eq("This is a commonmark marked down file with a JS link.", contentdiv?.getElementsByTagName("p")[0]?.textContent);
}

async function testPageResponsePlainPages() {
  {
    const { doc } = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/staticpage.html");
    const contentdiv = doc.getElementById("content");
    test.eq("HTML CODE", contentdiv?.getElementsByTagName("p")[0].getElementsByTagName("b")[0]?.textContent); //expect <p>b>HTML CODE
  }
  {
    const { doc } = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/contentlisting");
    const contentdiv = doc.getElementById("content");
    test.eq('', contentdiv?.textContent?.trim()); //TODO once we minify should be able to do this without trim ?
  }
}

async function testPageResponseCaptureSubPages() {
  const dynamicPage = await whfs.openFile("site::webhare_testsuite.testsitejs/TestPages/dynamicpage-subpaths");
  const fetchResult = await fetch(dynamicPage.link + "sub%2Bpath/2/3?echo=12379&hsroute=1");
  const response = parseResponse(await fetchResult.text());
  test.eq(dynamicPage.link, response.doc.documentElement?.getAttribute("data-wts-page-root"));
  test.eq("sub+path/2/3", response.doc.documentElement?.getAttribute("data-wts-page-sub-path"));

  test.eqPartial([{ tag: "p", textContent: /JSRenderedHSRouter: {.*}/ }], response.contentElements, fetchResult.url);

  test.eqPartial({
    absolutebaseurl: /webhare_testsuite.testsitejs\/TestPages\/dynamicpage-subpaths\/$/,
    hsroute: 1,
    subpath: "sub%2Bpath/2/3", //HS does *not* decode the subpath
    targetobject: "/webhare-tests/webhare_testsuite.testsitejs/TestPages/dynamicpage-subpaths"
  }, JSON.parse((response.contentElements[0] as { textContent: string }).textContent!.substring(20)), fetchResult.url);

  const rootPagePreview = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/dynamicpage-subpaths", { hsroute: "2" });
  const rootPagePreviewURL = new URL(rootPagePreview.url);
  test.eq(rootPagePreviewURL.origin + rootPagePreviewURL.pathname, rootPagePreview.doc.documentElement?.getAttribute("data-wts-page-root"));
  test.eq("", rootPagePreview.doc.documentElement?.getAttribute("data-wts-page-sub-path"));

  test.eqPartial([{ tag: "p", textContent: /JSRenderedHSRouter: {.*}/ }], rootPagePreview.contentElements, rootPagePreview.url);
  test.eqPartial({
    absolutebaseurl: rootPagePreviewURL.origin + rootPagePreviewURL.pathname,
    hsroute: 2,
    subpath: "",
    targetobject: "/webhare-tests/webhare_testsuite.testsitejs/TestPages/dynamicpage-subpaths"
  }, JSON.parse((rootPagePreview.contentElements[0] as { textContent: string }).textContent!.substring(20)), rootPagePreview.url);

  const subPagePreview = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/dynamicpage-subpaths", { hsroute: "3" }, "s-u-b-p-a-t-h/%2b/1/5");
  const subPagePreviewURL = new URL(subPagePreview.url);
  const subPageExpectPageRoot = subPagePreviewURL.origin + subPagePreviewURL.pathname.split('s-u-b-p-a-t-h')[0];
  test.eq(subPageExpectPageRoot, subPagePreview.doc.documentElement?.getAttribute("data-wts-page-root"));
  test.eq("s-u-b-p-a-t-h/+/1/5", subPagePreview.doc.documentElement?.getAttribute("data-wts-page-sub-path"));

  test.eqPartial([{ tag: "p", textContent: /JSRenderedHSRouter: {.*}/ }], subPagePreview.contentElements, subPagePreview.url);
  test.eqPartial({
    absolutebaseurl: subPageExpectPageRoot,
    hsroute: 3,
    subpath: "s-u-b-p-a-t-h/%2b/1/5", //HS does *not* decode the subpath
    targetobject: "/webhare-tests/webhare_testsuite.testsitejs/TestPages/dynamicpage-subpaths"
  }, JSON.parse((subPagePreview.contentElements[0] as { textContent: string }).textContent!.substring(20)), subPagePreview.url);

  //Go straight to the page object, not the router
  const pageObjectPreview = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/dynamicpage-subpaths", { hsroute: "2", "use": "object" });
  const pageObjectPreviewURL = new URL(pageObjectPreview.url);
  test.eq(pageObjectPreviewURL.origin + pageObjectPreviewURL.pathname, pageObjectPreview.doc.documentElement?.getAttribute("data-wts-page-root"));
  test.eq("", pageObjectPreview.doc.documentElement?.getAttribute("data-wts-page-sub-path"));

  test.eqPartial([{ tag: "p", textContent: /JSRenderedHSRouter: {.*}/ }], pageObjectPreview.contentElements, pageObjectPreview.url);
  test.eqPartial({
    absolutebaseurl: pageObjectPreviewURL.origin + pageObjectPreviewURL.pathname,
    hsroute: 2,
    subpath: "",
    targetobject: "/webhare-tests/webhare_testsuite.testsitejs/TestPages/dynamicpage-subpaths",
    route: "PublicVerifyWebpage"
  }, JSON.parse((pageObjectPreview.contentElements[0] as { textContent: string }).textContent!.substring(20)), pageObjectPreview.url);
}

async function testPageResponseJSRTD() {
  {
    const { contentElements } = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/widgetholder-hs");
    //small differences with the TS output: imgheight rounded down, more stray spaces there
    const expectContent = [
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['indirect html widget:'],
      },
      {
        tag: 'div',
        attributes: { class: 'widgetblockwidget' },
        children: [
          {
            tag: 'div',
            attributes: { class: 'widgetblockwidget__widget' },
            children: [
              {
                tag: 'b',
                attributes: {},
                children: ['htmlwidget'],
              }
            ],
          }
        ],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['indirect jswidget:'],
      },
      {
        tag: 'div',
        attributes: { class: 'widgetblockwidget' },
        children: [
          {
            tag: 'div',
            attributes: { class: 'widgetblockwidget__widget' },
            children: [
              {
                tag: 'div',
                attributes: {},
                children: ['js widget'],
              }
            ],
          }
        ],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['direct html widget:'],
      },
      {
        tag: 'b',
        attributes: {},
        children: ['direct html'],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['direct jswidget:'],
      },
      {
        tag: 'div',
        attributes: {},
        children: ['jswidget-direct2'],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: [
          'Een afbeelding: ',
          {
            tag: 'img',
            attributes: {
              class: 'wh-rtd__img',
              src: /^\/.wh\/ea\/uc\/.*\.*$/,
              alt: 'I&G',
              width: '160',
              height: '106'
            },
            children: [],
          }
        ],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: [
          'Een ',
          {
            tag: 'a',
            attributes: { href: 'https://beta.webhare.net/' },
            children: ['externe'],
          },
          ' en een ',
          {
            tag: 'a',
            attributes: { href: /\/TestPages\/rangetestfile\.jpeg#dieper$/ },
            children: ['interne'],
          },
          ' link.'
        ],
      }
    ] as const;
    test.eqPartial(expectContent, contentElements);

    const { contentElements: fetchedContentElements, doc: fetchedDoc, headers } = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/widgetholder-hs");
    test.eqPartial(expectContent, fetchedContentElements);
    test.assert(fetchedDoc.getElementById("isdynamicrequest") === null); //it's a static page, should not see a webRequest even if using preview
    test.eq(/callJs.*pageRender.*onRenderPage/, headers.get("server-timing"));
  }

  {
    const expectContent = [
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['indirect html widget:'],
      },
      {
        tag: 'div',
        attributes: { class: 'widgetblockwidget' },
        children: [
          {
            tag: 'div',
            attributes: { class: 'widgetblockwidget__widget' },
            children: [
              {
                tag: 'b',
                attributes: {},
                children: ['htmlwidget'],
              }
            ],
          },
          ' '
        ],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['indirect jswidget:'],
      },
      {
        tag: 'div',
        attributes: { class: 'widgetblockwidget' },
        children: [
          {
            tag: 'div',
            attributes: { class: 'widgetblockwidget__widget' },
            children: [
              {
                tag: 'div',
                attributes: {},
                children: ['js widget'],
              }
            ],
          },
          ' '
        ],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['direct html widget:'],
      },
      {
        tag: 'b',
        attributes: {},
        children: ['direct html'],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['direct jswidget:'],
      },
      {
        tag: 'div',
        attributes: {},
        children: ['jswidget-direct2'],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: [
          'Een afbeelding: ',
          {
            tag: 'img',
            attributes: {
              class: 'wh-rtd__img',
              src: /^\/.wh\/ea\/uc\/.*\.*$/,
              alt: 'I&G',
              width: '160',
              height: '107'
            },
            children: [],
          }
        ],
      },
      {
        tag: 'p',
        attributes: { class: 'normal' },
        children: [
          'Een ',
          {
            tag: 'a',
            attributes: { href: 'https://beta.webhare.net/' },
            children: ['externe'],
          },
          ' en een ',
          {
            tag: 'a',
            attributes: { href: /\/TestPages\/rangetestfile\.jpeg#dieper$/ },
            children: ['interne'],
          },
          ' link.'
        ],
      }
    ] as const;

    const { contentElements: contentElementsTSTS, doc: docTSTS, responsetext: unminifiedDoc } = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/widgetholder-ts");
    test.eqPartial(expectContent, contentElementsTSTS);
    test.assert(!testIsMinified(unminifiedDoc));
    test.assert(docTSTS.getElementById("isdynamicrequest") === null); //it's a static page, should not see a webRequest even if using preview

    const { contentElements: contentElementsHSTS } = await fetchPreviewAsDoc("site::webhare_testsuite.testsite/testpages/widgetholder-ts");
    test.eqPartial(expectContent, contentElementsHSTS);

    const { contentElements } = await getAsDoc("site::webhare_testsuite.testsitejs/testpages/widgetholder");
    test.eqPartial(expectContent, contentElements);
  }

  //Test widget preview in testsite (HS renderer)
  const htmlWidgetHSSite = await fetchPreviewAsDoc("site::webhare_testsuite.testsite/testpages/htmlwidget");
  test.eqPartial([{ attributes: {}, children: ["htmlwidget"], tag: "b" }], htmlWidgetHSSite.bodyElements);

  const jsWidgetHSSite = await fetchPreviewAsDoc("site::webhare_testsuite.testsite/testpages/jswidget");
  test.eqPartial([{ attributes: {}, children: ["js widget"], tag: "div" }], jsWidgetHSSite.bodyElements);

  //Test widget preview in testsitejs (JS renderer)
  const htmlWidgetJSSite = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/htmlwidget");
  test.eqPartial([
    { tag: "b", children: ["htmlwidget"] },
    { tag: "script", attributes: { type: "application/ld+json" } }
  ], htmlWidgetJSSite.bodyElements);
  test.eq(["wh-widgetpreview"], htmlWidgetJSSite.htmlClasses);

  const jsWidgetJSSite = await fetchPreviewAsDoc("site::webhare_testsuite.testsitejs/testpages/jswidget");
  test.eqPartial([
    { tag: "div", children: ["js widget"] },
    { tag: "script", attributes: { type: "application/ld+json" } }
  ], jsWidgetJSSite.bodyElements);
  test.eq(["wh-widgetpreview"], jsWidgetJSSite.htmlClasses);
}

//A content link to a rich document renders with the RTD type of the content link's location, as if the document lived there
async function testContentLinkRTDType() {
  //The target gets the basetestjs RTD type, which has a HEADING3 style. The content link gets testrichdoc, which hasn't, so its h3s become normal paragraphs
  //Both RTD types render MYCUSTOMSTYLE as a div
  const rtd = await buildRTD([
    { "div.mycustomstyle": "Custom style" },
    { "h3.heading3": "Heading" }
  ]);

  for (const tmp of [await test.getTestSiteHSTemp(), await test.getTestSiteJSTemp()]) {
    using p1 = test.scopedPrefix(tmp.whfsPath); void (p1);

    await beginWork();
    const target = await tmp.createFile("clinktarget-blockstyles.rtd", { type: "platform:filetypes.richdocument" });
    await whfs.whfsType("platform:filetypes.richdocument").set(target.id, { data: rtd });
    //The content link needs to be published, or the preview shows its own (empty) draft instead of following the link
    const clink = await tmp.createFile("clink-rtdtype-testrichdoc.rtd", { type: "platform:filetypes.contentlink", target: new IntExtLink(target.id), publish: true });
    await commitWork();

    ////////////////////////////////////////////////////////////////
    // STORY: At its own location the target is rendered with its own RTD type
    test.eqPartial([
      { tag: "div", attributes: { class: "mycustomstyle" }, children: ["Custom style"] },
      { tag: "h3", attributes: { class: "heading3" }, children: ["Heading"] }
    ], (await fetchPreviewAsDoc(target.id)).contentElements);

    ////////////////////////////////////////////////////////////////
    // STORY: Through the content link the document is rendered with the RTD type of the content link's location
    test.eqPartial([
      { tag: "div", attributes: { class: "mycustomstyle" }, children: ["Custom style"] },
      { tag: "p", attributes: { class: "normal" }, children: ["Heading"] }
    ], (await fetchPreviewAsDoc(clink.id)).contentElements);
  }
}

async function testPublishedJSSite() {
  //TODO this is a weird edge case, reconsider this file - the file isn't marked as needstemplate so preview etc break too for unrelated reasons
  const jsrendereddoc = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/staticpage-nl-jsrendered.html");
  {
    console.log(`Fetching published version: ${jsrendereddoc.link}`);
    const jsrenderedfetch = await fetch(jsrendereddoc.link!);
    test.assert(jsrenderedfetch.ok);
    const jsresultdoc = parseDocAsXML(await jsrenderedfetch.text(), 'text/html', { rewriteHTML: true });
    test.eq("nl", jsresultdoc.documentElement?.getAttribute("lang"));
    test.eq("Basetest title (from NL language file)", jsresultdoc.getElementById("basetitle")?.textContent);
    test.eq("dutch a&b<c", jsresultdoc.getElementById("gettidtest")?.textContent);
  }
}

async function testCaptureJSRendered() {
  test.eq("en", getTidLanguage(), "pre-condition: no reason for the language to have changed yet");

  //Test capturing a JS Page rendered in a WHLIB design
  const markdowndoc = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/markdownpage");
  const resultpage = await captureJSPage(markdowndoc.id);

  // Note that captureJSPage is designed to be invoked from HareScript therefore it returns a HS Blob
  test.eq(/<html.*data-other-field.*<body.*<div.*id=.?content.*<code>commonmark<\/code>.*<\/div>.*\/body.*\/html/, (await resultpage.body.text()).replaceAll("\n", " "));

  const jsrendereddoc = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/staticpage-nl-jsrendered.html");
  const jsresultpage = await captureJSPage(jsrendereddoc.id);
  const jsresultdoc = parseDocAsXML(await jsresultpage.body.text(), 'text/html', { rewriteHTML: true });
  test.eq("nl", jsresultdoc.documentElement?.getAttribute("lang"));
  test.eq("Basetest title (from NL language file)", jsresultdoc.getElementById("basetitle")?.textContent);
  test.eq("dutch a&b<c", jsresultdoc.getElementById("gettidtest")?.textContent);

  test.eq("test", jsresultdoc.documentElement?.getAttribute("data-test"));
  test.eq("", jsresultdoc.documentElement?.getAttribute("data-other-field"));
  test.eq(null, jsresultdoc.documentElement?.getAttribute("data-nonexisting"));

  test.eq("en", getTidLanguage(), "ensure captureJSPage didn't affect our language");
}

//Unlike testPageResponse the testRouter_... tests actually attempt to render the markdown document *and* go through the path lookup motions
async function testRouter_HSWebDesign() {
  const { port, clientIp, localAddress } = await test.getTestWebserver("webhare_testsuite:basicrouter");
  const markdowndoc = await whfs.openFile("site::webhare_testsuite.testsite/testpages/markdownpage");
  const result = await coreWebHareRouter(port, new IncomingWebRequest(markdowndoc.link!, { clientIp }), localAddress);

  await verifyMarkdownResponse(markdowndoc, result);
}

async function testRouter_JSWebDesign() {
  const { port, clientIp, localAddress } = await test.getTestWebserver("webhare_testsuite:basicrouter");
  const markdowndoc = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/markdownpage");
  const result = await coreWebHareRouter(port, new IncomingWebRequest(markdowndoc.link!, { clientIp }), localAddress);

  await verifyMarkdownResponse(markdowndoc, result);
}

async function testRouter_JSLinkResolving() {
  const { port, clientIp, localAddress } = await test.getTestWebserver("webhare_testsuite:basicrouter");
  const linktypedoc = await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/linktypes");
  const result = await coreWebHareRouter(port, new IncomingWebRequest(linktypedoc.link!, { clientIp }), localAddress);

  const doc = parseDocAsXML(await result.text(), "text/html", { rewriteHTML: true });
  const links = doc.getElementsByTagName("a");
  test.cmp(links.length, ">=", 2);
  test.eq("https://beta.webhare.net/?resolvedby=js&subpath=test-link-resolution&target=%2FTestPages%2Flinktypes", links[0].getAttribute("href"));
  test.eq("https://beta.webhare.net/?resolvedby=js&whfspath=%2Fwebhare-private%2Fwebhare_testsuite%2Fcontent%2Flinktarget.txt", links[1].getAttribute("href"));
}

test.runTests([
  test.reset,
  testPageResponse,
  testRenderRTDType,
  testPaths,
  testDynamicPage,
  testDynamicStartMacro,
  testPageResponseApplies,
  testPageResponseMarkdown,
  testPageResponsePlainPages,
  testPageResponseCaptureSubPages,
  testPageResponseJSRTD,
  testContentLinkRTDType,
  testPublishedJSSite,
  testCaptureJSRendered,
  testRouter_HSWebDesign,
  testRouter_JSWebDesign,
  testRouter_JSLinkResolving,
]);
