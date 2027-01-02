import * as test from "@mod-webhare_testsuite/js/wts-backend";
import * as whdb from "@webhare/whdb";
import * as whfs from "@webhare/whfs";
import { getApplyTesterForMockedObject, getApplyTesterForObject, getApplyTesterForURL, getWRDPlugindata } from "@webhare/whfs/src/applytester";

async function getApplyTester(path: string) {
  return await getApplyTesterForObject(await whfs.openFile(path));
}

async function getMyCustomNodesThroughYaml(obj: whfs.WHFSObject): Promise<string> {
  const tester = await getApplyTesterForObject(obj);
  const rows = await tester.getPluginSettings("webhareTestsuite:testYaml");
  return rows.map(_ => _.dataAttribute).join(",");
}

async function testBeforeSite() { //port of HS TestBeforeSite
  await whdb.beginWork();
  const rootFile = await (await whfs.openFolder("/", { allowRoot: true })).createFile("subfile");
  const rootFileTester = await getApplyTesterForObject(rootFile);
  test.eq([
    {
      source: {
        siteProfile: 'mod::webhare_testsuite/data/webhare_testsuite.siteprl.xml'
      }, dataAttribute: "applytest-megaglobal"
    }
  ], await rootFileTester.getPluginSettings("webhareTestsuite:testYaml"));
  await whdb.rollbackWork();

  await whdb.beginWork();

  const siteroot2 = await (await test.getWHFSTestRoot()).ensureFolder("webhare_testsuite.site2");
  const aSystemFolder = await (await test.getTestSiteHSTemp()).createFolder("systemfolder", { type: "platform:foldertypes.system" });
  const aSlotsFolder = await aSystemFolder.createFolder("slotsfolder", { type: "platform:contentlibraries.slots" });
  const aBeaconFolder = await aSlotsFolder.createFolder("beaconsfolder", { type: "platform:contentlibraries.beacons" });
  const subFile = await aBeaconFolder.createFile("subfile");

  await whdb.commitWork();

  const siteroot2Tester = await getApplyTesterForObject(siteroot2);
  test.eq([
    {
      source: {
        siteProfile: 'mod::webhare_testsuite/data/webhare_testsuite.siteprl.xml'
      }, dataAttribute: "applytest-megaglobal"
    },
    {
      source: {
        siteProfile: 'mod::webhare_testsuite/data/webhare_testsuite.siteprl.xml'
      }, dataAttribute: "applytest-whfspath"
    }
  ], await siteroot2Tester.getPluginSettings("webhareTestsuite:testYaml"));

  test.eq(null, siteroot2.parentSite);
  test.eq('/webhare-tests/webhare_testsuite.testfolder/webhare_testsuite.site2/', siteroot2.whfsPath);
  test.eq("applytest-megaglobal,applytest-whfspath", await getMyCustomNodesThroughYaml(siteroot2));
  // test.eq("intercept-whfspath,intercept-megaglobal", GetMyIntercepts(siteroot2.id));

  test.eq("applytest-megaglobal,parentmask-tmp,parentregex-tmp,is-system-folder", await getMyCustomNodesThroughYaml(aSystemFolder));
  test.eq("applytest-megaglobal,in-system-folder,is-slots-folder", await getMyCustomNodesThroughYaml(aSlotsFolder));
  test.eq("applytest-megaglobal,in-system-folder,in-slots-folder,is-beacons-folder", await getMyCustomNodesThroughYaml(aBeaconFolder));
  test.eq("applytest-megaglobal,in-system-folder,in-slots-folder,in-beacons-folder", await getMyCustomNodesThroughYaml(subFile));

  const dynamicOverrideJsTester = await getApplyTesterForObject(await whfs.openFile("site::webhare_testsuite.testsitejs/testpages/dynamicpage-override-js"));
  test.eqPartial({
    onRenderContent: "mod::webhare_testsuite/webdesigns/basetestjs/pages/jsrendered.ts#renderDynamicPage",
    dynamicExecution: { //verify all HS info is reset so we can't accidentally use it anywhere once a onRenderContent is discovered
      routerfunction: "",
      startmacro: "",
      webpageobjectname: ""
    }
  }, await dynamicOverrideJsTester.getObjRenderInfo());
}

async function testSiteProfiles() {
  const markdownfile = await whfs.openFile("site::webhare_testsuite.testsite/testpages/markdownpage");
  test.eq("platform:filetypes.markdown", markdownfile.type);

  const publicationsettings = await (await getApplyTesterForObject(markdownfile)).getWebDesignInfo();
  test.eq("mod::webhare_testsuite/webdesigns/basetest/lib/basetest.whlib#BaseTestDesign", publicationsettings.objectName);

  test.eq("en", await (await getApplyTester("site::webhare_testsuite.testsitejs/testpages/markdownpage")).getSiteLanguage(), "Undefined falls back to 'en'");
  test.eq("ps-AF", await (await getApplyTester("site::webhare_testsuite.testsitejs/testpages/staticpage-ps-af")).getSiteLanguage());
  test.eq(null, await (await getApplyTester("site::webhare_testsuite.testsitejs/testpages/markdownpage")).getSiteLanguage({ allowMissing: true }), "allowMissing returns null instead of 'en'");
  test.eq("ps-AF", await (await getApplyTester("site::webhare_testsuite.testsitejs/testpages/staticpage-ps-af")).getSiteLanguage({ allowMissing: true }));

  {
    const emptyfolder = await (await test.getTestSiteJS()).openFolder("testsuiteportal/empty folder");
    test.eq([], await emptyfolder.list());
    test.eq(null, emptyfolder.link);
    test.eq((await test.getTestSiteJS()).webRoot + "testsuiteportal/empty%20folder/", await emptyfolder.getBaseURL());

    const tester = await getApplyTesterForURL((await emptyfolder.getBaseURL())!);
    test.assert(tester);
    test.eqPartial({ wrdSchema: "webhare_testsuite:testschema" }, await tester.getWRDAuth());
  }

  const testsitefile = await whfs.openFile("site::webhare_testsuite.testsitejs/staticlogin/login");
  const wrdauth = await (await getApplyTesterForObject(testsitefile)).getWRDAuth();
  test.eq("webhare_testsuite:testschema", wrdauth.wrdSchema);
  test.eq("currentsite::/portal1/", wrdauth.loginPage);
  test.eq("webharelogin-wrdauthjs", wrdauth.cookieName);
  test.eq('mod::webhare_testsuite/webdesigns/basetestjs/webdesign/auth.ts#TestAuthCustomizer', wrdauth.customizer);

  const designinfo = await (await getApplyTesterForObject(testsitefile)).getWebDesignInfo();
  const designAuthPlugin = designinfo.plugins.find(_ => _.namespace === "http://www.webhare.net/xmlns/wrd" && _.name === "wrdauth");
  test.eqPartial({
    datas:
      [{ cookieName: "webharelogin-wrdauthjs", source: { siteProfile: "mod::webhare_testsuite/webdesigns/basetestjs/basetestjs.siteprl.xml" } }]
  }, designAuthPlugin);

  const wrdauthFromMock = await (await getApplyTesterForMockedObject(await testsitefile.openParent(), true, testsitefile.type)).getWRDAuth();
  test.eq(wrdauth, wrdauthFromMock);

  const testsite = await test.getTestSiteHS();
  const testobj = await testsite.openFolder("testpages");

  { //[siteslug] and [sitename] are expanded like HareScript does. The siteprofile applies these to folders in tmp
    const tmpfolder = await testsite.openFolder("tmp");
    const siteslug = testsite.name.replaceAll(" ", "-").toLowerCase();
    test.eqPartial({ wrdSchema: `webhare_testsuite:${siteslug}`, cookieName: `webharelogin-${siteslug}` },
      await (await getApplyTesterForMockedObject(tmpfolder, true, "platform:foldertypes.default", "testfolder-for-siteslug")).getWRDAuth());
    test.eqPartial({ wrdSchema: `webhare_testsuite:${testsite.name}` },
      await (await getApplyTesterForMockedObject(tmpfolder, true, "platform:foldertypes.default", "testfolder-for-sitename")).getWRDAuth());
    //HareScript only lowercases A-Z
    test.eqPartial({ wrdSchema: "webhare_testsuite:École-site" },
      getWRDPlugindata([{ source: { siteProfile: "mod::webhare_testsuite/data/webhare_testsuite.siteprl.xml" }, wrdSchema: "webhare_testsuite:[siteslug]" }], "École Site"));
  }

  await whdb.beginWork();
  await whfs.whfsType("webhare_testsuite:base_test.site_settings").set(testsite.id, { mode: "", setting: "", when: null });
  await whdb.commitWork();

  await whdb.beginWork();
  {
    const tester = await getApplyTesterForObject(testobj);
    test.eq(null, await tester.getUserData("webhare_testsuite:setting"));
  }

  await whfs.whfsType("webhare_testsuite:base_test.site_settings").set(testsite.id, { mode: "blue" });
  await whdb.commitWork();

  {
    const tester = await getApplyTesterForObject(testobj);
    test.eq({ dogName: "bluey", isDateSet: false }, await tester.getUserData("webhare_testsuite:setting"));
  }

  await whdb.beginWork();
  await whfs.whfsType("webhare_testsuite:base_test.site_settings").set(testsite.id, { setting: "red", when: new Date("2024-01-01") });
  await whdb.commitWork();

  {
    const tester = await getApplyTesterForObject(testobj);
    test.eq({ dogName: "bluey", sisterName: "bingo" }, await tester.getUserData("webhare_testsuite:setting"));
    test.eq(false, tester.isMocked());
    test.eq("/TestPages/", testobj.sitePath);
    test.eq({ nameIsTestpage: true }, await tester.getUserData("webhare_testsuite:nameinfo"));
  }

  {
    //If we recycle a file the applytester should see throufg hthis
    await whdb.beginWork();
    await testobj.recycle();
    const tester = await getApplyTesterForObject(await whfs.openFolder(testobj.id, { allowHistoric: true }));
    test.eq(true, tester.isMocked());

    test.eq({ nameIsTestpage: true }, await tester.getUserData("webhare_testsuite:nameinfo"));
    test.eq({ dogName: "bluey", sisterName: "bingo" }, await tester.getUserData("webhare_testsuite:setting")); //not sure if we need t oreload
    await whdb.rollbackWork();
  }

  {
    //Widget settings
    const tester = await getApplyTesterForObject(testobj);
    test.eq({
      renderHS: "mod::webhare_testsuite/webdesigns/basetest/lib/basetest.whlib#Level2Widget",
      onRenderWidget: ""
    }, await tester.getWidgetSettings("http://www.webhare.net/xmlns/webhare_testsuite/rtd/embedlvl2"));
    test.eq({
      renderHS: "",
      onRenderWidget: "mod::webhare_testsuite/webdesigns/basetestjs/webdesign/webdesign.ts#renderJSWidget1"
    }, await tester.getWidgetSettings("webhare_testsuite:base_test.jswidget1"));

    await whdb.beginWork();
    const dummyfile = await (await test.getTestSiteHSTemp()).createFile('override-widget-search');
    const dummytester = await getApplyTesterForObject(dummyfile);

    test.eq({
      renderHS: "mod::webhare_testsuite/webdesigns/basetest/lib/basetest.whlib#Level2Widget_OverrideSearch",
      onRenderWidget: ""
    }, await dummytester.getWidgetSettings("http://www.webhare.net/xmlns/webhare_testsuite/rtd/embedlvl2"));

    await whdb.rollbackWork();
  }

  {
    //Experiments
    const tester = await getApplyTesterForMockedObject(await test.getTestSiteJSTemp(), false, "platform:filetypes.richdocument", "test-rtd-scheduling");
    test.eqPartial([{ editdocScheduling: true }], await tester.getPluginSettings("experiments"));
  }
}

async function testSiteUpdates() {
  const testsitehs = await test.getTestSiteHS();
  const testsitejs = await test.getTestSiteJS();
  const testerhs = await getApplyTesterForObject(await testsitehs.openFolder("."));
  const tester = await getApplyTesterForObject(await testsitejs.openFolder("."));

  test.eq(null, await tester.getUserData("webhare_testsuite:blub"));
  test.eq(null, await tester.getUserData("webhare_testsuite:setting"));
  test.eq(null, await tester.getUserData("webhare_testsuite:featurewildcard"));
  test.eq(null, await tester.getUserData("webhare_testsuite:featureregex"));

  await whdb.beginWork();
  await testsitehs.update({ webFeatures: [], webDesign: "publisher:nodesign" });
  await testsitejs.update({ webFeatures: [], webDesign: "publisher:nodesign" });
  test.eq(null, await testsitejs.getWebFeatures());
  test.eq("publisher:nodesign", await testsitejs.getWebDesign());
  test.eq(null, await testerhs.getUserData("webhare_testsuite:webfeatures"));

  await testsitehs.update({ webFeatures: ["webhare_testsuite:testfeature"], webDesign: "webhare_testsuite:basetest" });
  await testsitejs.update({ webFeatures: ["webhare_testsuite:testfeature"], webDesign: "webhare_testsuite:basetestjs" });
  test.eq(["webhare_testsuite:testfeature"], await testsitejs.getWebFeatures());
  test.eq("webhare_testsuite:basetestjs", await testsitejs.getWebDesign());
  test.eq({ feature: "webhare_testsuite:testfeature" }, await testerhs.getUserData("webhare_testsuite:webfeatures"));

  await whdb.commitWork();

  const tester2 = await getApplyTesterForObject(await testsitejs.openFolder("."));
  test.eq({ fish: true }, await tester2.getUserData("webhare_testsuite:blub"));
  test.eq({ hasTestFeature: true }, await tester2.getUserData("webhare_testsuite:setting"));
  test.eq({ matched: true }, await tester2.getUserData("webhare_testsuite:featurewildcard"));
  test.eq({ matched: true }, await tester2.getUserData("webhare_testsuite:featureregex"));
  test.eq(null, await tester2.getUserData("webhare_testsuite:featurenomatch"));
}


test.runTests([
  test.resetWTS,
  testBeforeSite,
  testSiteProfiles,
  testSiteUpdates,
]);
