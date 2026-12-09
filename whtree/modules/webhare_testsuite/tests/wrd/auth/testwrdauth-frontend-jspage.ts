import { prepareWRDAuthTest } from "@mod-webhare_testsuite/js/wrd/frontendhelpers";
import type { FrontendAuthApi } from "@mod-webhare_testsuite/webdesigns/basetestjs/pages/wrdauthtest";
import { rpc } from "@webhare/rpc";
import { parseTyped } from "@webhare/std";
import * as testwrd from "@mod-wrd/js/testframework";
import * as test from "@webhare/test-frontend";

let setupdata: Awaited<ReturnType<typeof prepareWRDAuthTest>>;

test.runTests([
  async function () {
    setupdata = await prepareWRDAuthTest("js", { js: true, multisite: false, jsPage: true });
  },
  "login",
  async function () {
    test.assert(!test.qR('#isloggedin').checked);
    test.assert(!test.qR('#js_isloggedin').checked);
    test.fill(test.qR('#login'), 'pietje-js@beta.webhare.net');
    test.fill(test.qR('#password'), 'fout');
    test.click(test.qR('#loginbutton'));
    await test.waitForUI();
    test.eq('login failed', test.qR('#status').textContent);
    test.eq(false, test.qR("html").classList.contains("wh-wrdauth--isloggedin"));

    test.assert(!test.qR('#isloggedin').checked);
    test.assert(!test.qR('#js_isloggedin').checked);
    test.fill(test.qR('#password'), 'secret$');
    test.click('#returnto_postlogin');
    test.click(test.qR('#loginbutton'));
    await test.waitForLoad();

    test.eq(true, test.qR("html").classList.contains("wh-wrdauth--isloggedin"));
    test.eq(/\?postlogin$/, test.getWin().location.href, "Expected to be redirected to postlogin page");
    test.assert(test.qR('#isloggedin').checked);
    test.assert(test.qR('#js_isloggedin').checked, "JavaScript isloggedin should be set");
    const frontendAuthApi = test.importExposed<FrontendAuthApi>("frontendAuthApi");
    const userinfo = await frontendAuthApi.validateLoggedinUser();
    test.eqPartial({ user: "Pietje Tester" }, userinfo);
    test.eq("Pietje", test.qR("#js_fullname").value);
    test.eq("1", test.qR("#numsessions").value);
  },
  'click #static',
  async function () {
    test.click("#static");
    await test.waitForLoad();
  },
  "verify static",
  async function () {
    test.assert(test.qR('#js_isloggedin').checked, "Expected to be still logged in");
    test.click(test.qSA('button').filter(button => button.textContent === 'JS Logout')[0]);
    await test.waitForLoad();
  },
  "verify static logout",
  async function () {
    test.assert(!test.qR('#js_isloggedin').checked);
    test.eq('', test.qR('#js_fullname').value);
  },

  "test login and directly to an other page",
  async function () {
    await test.load(setupdata.starturl);
    test.fill('#login', 'pietje-js@beta.webhare.net');
    test.fill('#password', 'secret$');
    test.click('#returnto_staticpage');
    await test.expectLoad(() => test.click('#loginbutton'));
    test.eq(/staticpage-en-gb/, test.getWin().location.href);
    test.assert(test.getDoc().documentElement.classList.contains("wh-wrdauth--isloggedin"), "Expected to be logged in after login and redirect");

    //Links can be tagged to log out
    await test.expectLoad(() => test.click(['a', /Logout to wrdauthtest/]));
    test.eq(/wrdauthtest\/$/, test.getWin().location.href, "Expected to be redirected to wrdauthtest after logout");
    test.assert(!test.qR('#js_isloggedin').checked);
  },

  "requireUser sends the user to the login page and back",
  async function () {
    const requireLoginURL = setupdata.starturl + "?requirelogin=1";
    await test.load(requireLoginURL);
    test.eq(/\/portal1\/\?wrdauth_logincontrol=/, test.getWin().location.href, "Expected to be sent to the login page");

    await testwrd.runLogin('pietje-js@beta.webhare.net', 'secret$');
    test.eq(requireLoginURL, test.getWin().location.href, "Expected to return to the page without the login flow variables");
    test.assert(test.qR('#isloggedin').checked);
    test.eq(String(setupdata.pietjeId), test.qR('#requireduserid').textContent, "requireUser should return the id of the logged in user");
    test.eq(String(setupdata.pietjeId), test.qR('#userid').textContent);

    test.click(test.qSA('button').filter(button => button.textContent === 'JS Logout')[0]);
    await test.waitForLoad();
  },

  "test nav-less login",
  async function () {
    const goto = new URL(setupdata.starturl);
    goto.searchParams.set('navlesslogin', '1');
    await test.load(goto);

    test.eq(false, test.qR("html").classList.contains("wh-wrdauth--isloggedin"));
    test.assert(!test.qR('#isloggedin').checked);
    test.assert(!test.qR('#js_isloggedin').checked);
    test.fill(test.qR('#login'), 'pietje-js@beta.webhare.net');
    test.fill(test.qR('#password'), 'secret$');
    test.click(test.qR('#loginbutton'));

    await test.waitForUI(); //shouldn't actually be navigating

    const resultText = test.qR("#loginform_response").textContent;
    test.assert(resultText, "onNavLessLogin should have filled loginform_response");
    const result = parseTyped(resultText);
    test.eq({ userInfo: { firstName: "Pietje", aDate: new Date("2025-03-18") } }, result);
    test.eq(true, test.qR("html").classList.contains("wh-wrdauth--isloggedin"));

    test.click(test.qSA('button').filter(button => button.textContent === 'JS Logout')[0]);
    await test.waitForLoad();
  },

  "test impersonation/custom claims",
  async function () {
    test.click("#customclaimbutton");
    await test.waitForLoad();
    const allclaims = JSON.parse(test.qR("#allclaims").value!);
    test.eq(true, allclaims["custom.impersonate"]);
    test.eq("Pietje", test.qR("#js_fullname").value);
    test.eq("1", test.qR("#numsessions").value);
  },

  "Test login widget with totp", // login widget uses authservices and not necessarily publisher:forms, and these paths still have significant differences
  async function () {
    await rpc("webhare_testsuite:authtestsupport").updateSchemaSettings({ passwordTotpIssuer: "BetaTeste", passwordValidationChecks: "require2fa" });
    await testwrd.forceLogout();
    await test.load(setupdata.starturl);

    test.click(test.qSA('button').filter(button => button.textContent === 'JS Logout')[0]);
    await test.waitForLoad();

    test.eq(false, test.qR("html").classList.contains("wh-wrdauth--isloggedin"));
    test.assert(!test.qR('#isloggedin').checked);
    test.assert(!test.qR('#js_isloggedin').checked);
    test.fill(test.qR('#login'), 'pietje-js@beta.webhare.net');
    test.fill(test.qR('#password'), 'secret$');
    test.click(test.qR('#loginbutton'));
    await test.waitForLoad();

    const { totpSecret } = await testwrd.run2FAEnrollment();

    test.assert(test.qR('#isloggedin').checked);

    test.click(test.qSA('button').filter(button => button.textContent === 'JS Logout')[0]);
    await test.waitForLoad();

    test.fill(test.qR('#login'), 'pietje-js@beta.webhare.net');
    test.fill(test.qR('#password'), 'secret$');
    test.click(test.qR('#loginbutton'));
    await test.waitForLoad();

    await testwrd.runTotp({ totpSecret });
    test.assert(test.qR('#isloggedin').checked);
  },
]);
