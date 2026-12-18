import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { resolveLoginPageURL } from "@webhare/auth/src/support";

// Resolving the loginPage setting follows the HareScript wrdauth plugin's rules
async function testResolveLoginPage() {
  const testsite = await test.getTestSiteJS();
  const othersite = await test.getTestSiteHS();
  const origin = new URL(testsite.webRoot).origin;

  ////////////////////////////////////////////////////////////////
  // STORY: currentsite:: is relative to the site's webroot and always ends with a slash
  test.eq(testsite.webRoot + "portal1/", await resolveLoginPageURL("currentsite::/portal1/", testsite.webRoot));
  test.eq(testsite.webRoot + "testpages/wrdauthtest-router/", await resolveLoginPageURL("currentsite::/testpages/wrdauthtest-router", testsite.webRoot));
  test.eq(testsite.webRoot + "portal1/", await resolveLoginPageURL("currentsite::portal1", testsite.webRoot));
  test.eq(testsite.webRoot, await resolveLoginPageURL("currentsite::/", testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPageURL("currentsite::/../portal1/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: site:: points into another site
  test.eq(othersite.webRoot + "portal1/", await resolveLoginPageURL(`site::${othersite.name}/portal1/`, testsite.webRoot));
  test.eq(othersite.webRoot, await resolveLoginPageURL(`site::${othersite.name}/`, testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPageURL(`site::${othersite.name}`, testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPageURL(`site::${othersite.name}/../portal1/`, testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPageURL(`site::${othersite.name}/https://www.example.net/login/`, testsite.webRoot));
  await test.throws(/webhare_testsuite.no-such-site/, resolveLoginPageURL("site::webhare_testsuite.no-such-site/portal1/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: an absolute path is relative to the server, not the site
  test.eq(origin + "/login/", await resolveLoginPageURL("/login/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: anything else is rejected
  await test.throws(/No loginPage configured/, resolveLoginPageURL("", testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPageURL("portal1/", testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPageURL("https://www.example.net/login/", testsite.webRoot));
}

test.runTests([testResolveLoginPage]);
