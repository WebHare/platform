import * as test from '@mod-tollium/js/testframework';
import { invokeSetupForTestSetup, type TestSetupData } from '@mod-webhare_testsuite/js/wts-testhelpers';
import * as testwrd from "@mod-wrd/js/testframework";

const webroot = test.getTestSiteRoot();
let setupdata: TestSetupData | null = null;

let pietjeguid = '';
let pietje_resetlink = '';
let jantje_resetlink = '';

function getAppInStartMenuByName(name: string) {
  return Array.from(test.qSA('li li')).filter(node => node.textContent === name)[0];
}

function addTransportToLink(link: string) {
  return link + (link.indexOf("?") === -1 ? "?" : "&") + "transport=" + test.getTestArgument(0);
}

test.runTests(
  [
    {
      test: async function () {
        setupdata = await invokeSetupForTestSetup();
      }
    },
    {
      name: "Start backend",
      test: async function () {
        await test.load(webroot + 'portal1/' + setupdata!.overridetoken + "&notifications=0&lang=en&transport=" + test.getTestArgument(0));
        // Also wait for user profile data (applications & such)
        await test.waitForUI();
      }
    },
    {
      name: "Launch usermanagement",
      test: async function () {
        //verify whether we see the Publisher as an option (we need to make sure this selector works, otherwise our test as pietje makes no sense)
        test.click(test.qSA('li li').filter(node => node.textContent?.includes("User Management"))[0]);
        await test.waitForUI();
      }
    },

    {
      name: "Create unit",
      test: async function () {
        test.click(test.qSA('div.listrow').filter(node => node.textContent?.includes("Units"))[0]);
        // Wait for selection update
        await test.waitForUI();
      }
    },
    {
      test: async function () {
        test.clickToddToolbarButton("Add", "New unit");
        await test.waitForUI();
      }
    },
    {
      test: async function () {
        test.setTodd('wrd_title', "Testunit");
        test.clickToddButton('OK');
        await test.waitForUI();
      }
    },
    async function createPietje() {
      test.clickToddToolbarButton("Add", "New user");
      await test.waitForUI();
      test.setTodd('username', "pietje@example.com");
      test.setTodd('wrd_firstname', "Pietje");

      test.click('t-tabs nav *[data-tab$=":advanced"]');
      const guidcomponent = test.compByName('wrd_guid').querySelector('input');
      pietjeguid = guidcomponent.value;
      console.error("Pietje will receive guid: " + pietjeguid);
      test.clickToddButton('OK');
      await test.waitForUI();

      await test.selectListRow('unitcontents!userandrolelist', 'pietje');
      test.click(test.getMenu(['Create password reset link']));
      await test.waitForUI();
      test.clickToddButton('OK');
      await test.waitForUI();
      pietje_resetlink = addTransportToLink(test.getCurrentScreen().getValue("resetlink!previewurl"));
      test.clickToddButton('Close');
      await test.waitForUI();
    },

    async function createJantje() {
      test.clickToddToolbarButton("Add", "New user");
      await test.waitForUI();

      test.setTodd('username', 'jantje@example.com');

      test.clickToddButton('OK');
      await test.waitForUI();

      await test.selectListRow('unitcontents!userandrolelist', 'jantje');
      test.click(test.getMenu(['Create password reset link']));
      await test.waitForUI();
      test.clickToddButton('OK');
      await test.waitForUI();
      jantje_resetlink = addTransportToLink(test.getCurrentScreen().getValue("resetlink!previewurl"));
      test.clickToddButton('Close');
      await test.waitForUI();
    },
    test.testSelectListRow('unitcontents!userandrolelist', 'jantje', { rightclick: true, name: "Select jantje" }),
    {
      test: async function () {
        test.click(test.qSA('.wh-menulist:popover-open li').filter(node => node.textContent?.includes("Grant right"))[0]);
        await test.waitForUI();
      }
    },
    "Select MISC",
    async function () {
      await test.selectListRow('', 'Miscellaneous');
      await test.waitForUI();
    },
    test.testSelectListRow('', 'Sysop', { name: "Select SYSOP" }),
    {
      name: "Confirm user as sysop",
      test: async function () {
        test.clickToddButton("OK");
        await test.wait("ui");
      }
    },

    "Reset password of Pietje",
    async function () {
      await test.load(pietje_resetlink);
      await test.waitForUI();

      // no need to test policy here, leave that to test_loginpasswordchecks
      await testwrd.runPasswordSetForm("pietje@example.com", "xecret");
    },

    "Check passwork link expired after use", //TODO this should move to wrdauthpages tests, not tollium specific anymore
    async function () {
      // test re-use isn't allowed
      await test.load(pietje_resetlink);
      test.eq(/link.*expired/, test.qR("main").textContent);
    },

    "Reset password of Jantje",
    async function () {
      await test.load(jantje_resetlink);
      await testwrd.runPasswordSetForm("jantje@example.com", "xecret2");
    },

    "Login as jantje",
    async function () {
      await test.load(webroot + 'portal1/?lang=en&transport=' + test.getTestArgument(0));
      await testwrd.runLogin('jantje@example.com', 'xecret2');

      test.eq('jantje@example.com', await test.waitForUserDisplayName());
      test.assert(!test.qR('#t-usermenu img').dataset.toddimg?.includes("tollium:users/managers"), "jantje isn't opened as another user");
      test.assert(!test.qR('#t-usermenu').classList.contains("t-usermenu--impersonated"));
      test.assert(getAppInStartMenuByName('Publisher'), "should be able to see the publisher");
      test.assert(test.canClick('#t-usermenu'));
      //jantje has no name, so his login is shown as his name and not repeated below it
      test.click('#t-usermenu');
      test.eq('jantje@example.com', (await test.waitForElement('.t-usermenu__username')).textContent);
      test.assert(!test.qS('.t-usermenu__userlogin'));
      test.assert(!test.qS('.t-usermenu__openinfo'));
      await test.pressKey('Escape');
    },
    {
      name: "login as pietje",
      test: async function () {
        await test.load(webroot + "portal1/?openas=" + pietjeguid + "&lang=en&transport=" + test.getTestArgument(0));
        await test.waitForUI();
      }
    },
    async function () {
      test.assert(test.qS('#t-usermenu:not([hidden])'), 'where is the portal? (looking for pietje)');
      test.eq('Pietje', await test.waitForUserDisplayName());
      test.eq(/tollium:users\/managers/, test.qR('#t-usermenu img').dataset.toddimg, "the avatar should show we're opened as another user");
      test.assert(test.qR('#t-usermenu').classList.contains("t-usermenu--impersonated"), "the avatar should be red when opened as another user");
      test.assert(!getAppInStartMenuByName('Publisher'), "shouldn't be able to see the publisher. openas failed?");

      test.click('#t-usermenu');
      test.eq('pietje@example.com', (await test.waitForElement('.t-usermenu__userlogin')).textContent);
      test.eq(/Pietje/, test.qR('.t-usermenu__openinfo').textContent, "the user menu should say we're opened as another user");
      await test.pressKey('Escape');

      //click personal settings, mostly to check impersonation really worked
      await test.runUserMenuItem("personalsettings");
      await test.wait(() => test.qSA('.t-apptab').length >= 2);
      await test.waitForUI();
      await test.wait(() => test.compByName('fullname'));
      test.eq("Pietje", test.compByName('fullname').textContent);
      test.clickToddButton('OK'); //exit personal settings
      await test.runTolliumLogout();

      //verify logged out (should see login page)
      await test.waitForElement("[name=login]");
    },

    "to the requiresysop page",
    async function () {
      await test.load(webroot + 'portal1/requiresysop/?lang=en&wh-debug=aut');
      //we should get redirected to portal1
      await testwrd.runLogin('pietje@example.com', 'xecret');
    },
    {
      name: 'should be access denied',
      test: function () {
        test.eq("Access denied", test.getDoc().title);
      }
    },
    {
      test: async function () {
        await test.load(webroot + 'portal1/?lang=en&wh-debug=aut');
        await test.waitForUI();
      }
    },
    "logout and become jantje",
    async function () {
      await test.runTolliumLogout();
      //verify logged out (should see login page)
      await test.waitForElement("[name=login]");

      await test.load(webroot + 'portal1/requiresysop/?lang=en&wh-debug=aut');
      await testwrd.runLogin('jantje@example.com', 'xecret2');
      test.assert(test.qS('#success'));

      await test.load(webroot + 'portal1/?lang=en');
      await test.runTolliumLogout();
      await test.waitForElement("[name=login]");
    }
  ]
);
