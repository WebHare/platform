import * as test from "@webhare/test-frontend";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";

/** Move the splitter of the 'wrapsplit' split horizontally by the given number of pixels. The screen is laid out again
    when the mouse is released, without a roundtrip to the server, so there's no UI to wait for. */
async function moveSplitter(relx: number) {
  const splitter = test.qR(tt.comp("wrapsplit").node, ":scope > t-split__splitter");
  await test.sendMouseGesture([
    { el: splitter, down: 0 },
    { relx, up: 0, delay: 10 }
  ]);
}

/** Check that the wrapped text doesn't run into the text below it, and return its height */
function getWrappedTextHeight() {
  const wrapped = tt.comp("wrappedtext").node.getBoundingClientRect();
  const below = tt.comp("textbelow").node.getBoundingClientRect();
  test.assert(wrapped.bottom <= below.top, `The wrapped text (bottom at ${wrapped.bottom}) overlaps the text below it (top at ${below.top})`);
  return wrapped.height;
}

test.runTests(
  [
    async function () {
      await tt.loadWTSTestScreen("tests/layout.layouttest,splitwrap");
      await test.waitForUI();
    },

    "Wrapped text grows when its split part is made narrower",
    async function () {
      const initialheight = getWrappedTextHeight();

      await moveSplitter(-150);
      const narrowheight = getWrappedTextHeight();
      test.assert(narrowheight > initialheight, `The wrapped text should have grown (was ${initialheight}, is ${narrowheight})`);

      await moveSplitter(150);
      test.eq(initialheight, getWrappedTextHeight(), "The wrapped text should be back at its original height");
    }
  ]);
