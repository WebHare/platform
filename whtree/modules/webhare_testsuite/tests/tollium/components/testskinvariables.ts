import * as test from "@webhare/test-frontend";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";

async function loadScreenWithVariable(testscreen: string, name: string, color: string) {
  await tt.loadWTSTestScreen(testscreen);
  test.getDoc().documentElement.style.setProperty(name, color);
}

function getBackground(node: Element) {
  return getComputedStyle(node).backgroundColor;
}

test.runTests([
  async function testShellVariables() {
    await loadScreenWithVariable("tests/basecomponents.windowtest", "--tollium-background-apps", "rgb(255, 0, 0)");
    test.eq("rgb(255, 0, 0)", getBackground(test.qR(".wh-shell__root")));
    test.eq("rgb(255, 0, 0)", getBackground(test.qR(".t-apptab--dashboard")));

    test.getDoc().documentElement.style.setProperty("--tollium-appbar-tab-color", "rgb(0, 0, 255)");
    test.eq("rgb(0, 0, 255)", getComputedStyle(test.qR(".t-apptab--activeapp")).color);
  },

  async function testBackgroundVariables() {
    await loadScreenWithVariable("tests/basecomponents.windowtest", "--tollium-background-footer", "rgb(255, 0, 0)");
    test.eq("rgb(255, 0, 0)", getBackground(test.qR("t-panel.isfooter"))); //in the subwindow that windowtest opens

    await loadScreenWithVariable("tests/lists.basetest", "--tollium-background-shaded", "rgb(255, 0, 0)");
    test.eq("rgb(255, 0, 0)", getBackground(tt.comp("staticlist").node));
  },

  async function testBlurredSelection() {
    await loadScreenWithVariable("tests/tables.selectiontest", "--tollium-background-blurred", "rgb(255, 0, 0)");
    test.click(tt.comp("list").querySelector(".listrow")!);
    test.click(tt.comp("info").querySelector("textarea")!); //takes the focus from the list
    await test.waitForUI();
    test.eq("rgb(255, 0, 0)", getBackground(tt.comp("list").querySelector(".wh-list__row--selected")!));
    test.eq("rgb(255, 0, 0)", getBackground(tt.comp("tbl").querySelector(".todd-table__cell--selected")!));
  }
]);
