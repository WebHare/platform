import * as test from "@webhare/test-frontend";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";

const skinColor = "rgb(255, 0, 0)";

function getBorderColor(node: HTMLElement) {
  return getComputedStyle(node).borderBottomColor;
}

test.runTests([
  async function testBorderColorVariable() {
    await tt.loadWTSTestScreen("tests/basecomponents.focustest");
    test.getDoc().documentElement.style.setProperty("--tollium-border-color", skinColor);

    const closebutton = tt.comp("closebutton").node;
    test.eq(skinColor, getBorderColor(closebutton), "button");
    test.eq(skinColor, getBorderColor(tt.comp("list").querySelector(".listheader")!), "list header");

    closebutton.focus(); //the checkbox starts focused, which has its own border color
    test.eq(skinColor, getBorderColor(tt.comp("box!heading!cbox").node), "checkbox");
    test.eq(skinColor, getBorderColor(tt.comp("textedit").querySelector(".t-textedit__field")!), "textedit");
    test.eq(skinColor, getBorderColor(tt.comp("textarea").querySelector("textarea")!), "textarea");
  }
]);
