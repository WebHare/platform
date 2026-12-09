import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { resolveLoginPage } from "@mod-platform/js/auth/requirelogin";

// Resolving the loginPage setting follows the HareScript wrdauth plugin's rules
async function testResolveLoginPage() {
  const testsite = await test.getTestSiteJS();
  const othersite = await test.getTestSiteHS();
  const origin = new URL(testsite.webRoot).origin;

  ////////////////////////////////////////////////////////////////
  // STORY: currentsite:: is relative to the site's webroot and always ends with a slash
  test.eq(testsite.webRoot + "portal1/", await resolveLoginPage("currentsite::/portal1/", testsite.webRoot));
  test.eq(testsite.webRoot + "testpages/wrdauthtest-router/", await resolveLoginPage("currentsite::/testpages/wrdauthtest-router", testsite.webRoot));
  test.eq(testsite.webRoot + "portal1/", await resolveLoginPage("currentsite::portal1", testsite.webRoot));
  test.eq(testsite.webRoot, await resolveLoginPage("currentsite::/", testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPage("currentsite::/../portal1/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: site:: points into another site
  test.eq(othersite.webRoot + "portal1/", await resolveLoginPage(`site::${othersite.name}/portal1/`, testsite.webRoot));
  test.eq(othersite.webRoot, await resolveLoginPage(`site::${othersite.name}/`, testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPage(`site::${othersite.name}`, testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPage(`site::${othersite.name}/../portal1/`, testsite.webRoot));
  await test.throws(/Invalid path/, resolveLoginPage(`site::${othersite.name}/https://www.example.net/login/`, testsite.webRoot));
  await test.throws(/webhare_testsuite.no-such-site/, resolveLoginPage("site::webhare_testsuite.no-such-site/portal1/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: an absolute path is relative to the server, not the site
  test.eq(origin + "/login/", await resolveLoginPage("/login/", testsite.webRoot));

  ////////////////////////////////////////////////////////////////
  // STORY: anything else is rejected
  await test.throws(/No loginPage configured/, resolveLoginPage("", testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPage("portal1/", testsite.webRoot));
  await test.throws(/Invalid loginPage/, resolveLoginPage("https://www.example.net/login/", testsite.webRoot));
}

test.runTests([testResolveLoginPage]);
