import * as test from "@mod-tollium/js/testframework";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";
import * as rtetest from "@mod-tollium/js/testframework-rte";
import type StructuredEditor from "@mod-tollium/web/ui/components/richeditor/internal/structurededitor";

function getFontFamily(node: HTMLElement) {
  return test.getWin().getComputedStyle(node).fontFamily;
}

function isMarkerFontLoaded() {
  return [...test.getDoc().fonts].some(font => font.family.includes("wh-rtd-markers") && font.status === "loaded");
}

// 'Show formatting' puts a font that shows non-breaking spaces and soft hyphens in front of the editor's own fonts
async function testMarkerFont() {
  await tt.loadWTSTestScreen("tests/richdoc.main");
  test.clickTolliumLabel("Tab with Structured RTE");

  const rtenode = test.compByName("structured");
  const editor = rtetest.getRTE(test.getWin(), "structured").getEditor();
  editor.setContentsHTML('<h2 class="heading2">A&nbsp;heading</h2><p class="normal">10&nbsp;km in a <b>bold&nbsp;text</b> and <a href="https://www.example.com/">a&nbsp;link</a></p>');

  //Fonts set in ways that need care when they're copied: an important rule in a @media, a selector list with a pseudo-element, a nested rule whose parent is outside the editor,
  //a 'font' shorthand with a variable that holds the whole shorthand (as most RTD styles have) and is declared again inside the editor (for the paragraph), with a var() in the place of the font-family
  const extraStyle = test.getDoc().createElement("style");
  extraStyle.textContent = `
    @media all { .wh-rtd__body h2.heading2 { font-family: Georgia, serif !important; } }
    .wh-rtd__body p.normal, .wh-rtd__body p.normal::first-line { font-family: Verdana, sans-serif !important; }
    .wh-rtd__stylescope { & p.normal b, .nosuchclass { font-family: "Courier New"; } }
    .wh-rtd__body { --wts-link-family: Impact; --wts-link-font: 13px var(--wts-link-family, Tahoma), sans-serif; }
    .wh-rtd__body p.normal { --wts-link-font: 13px var(--wts-link-family, Tahoma), Arial; }
    .wh-rtd__body p.normal a { font: var(--wts-link-font); }`;
  test.getDoc().head.append(extraStyle);

  const heading = test.qR(editor.getBody(), "h2");
  const paragraph = test.qR(editor.getBody(), "p");
  const headingFont = getFontFamily(heading);
  const paragraphFont = getFontFamily(paragraph);
  const boldFont = getFontFamily(test.qR(paragraph, "b"));
  const link = test.qR(paragraph, "a");
  const linkFont = getFontFamily(link);
  test.eq("Georgia, serif", headingFont);
  test.eq("Verdana, sans-serif", paragraphFont);
  test.eq(`"Courier New"`, boldFont);
  test.eq("Impact, Arial", linkFont);
  test.eq(false, headingFont.includes("wh-rtd-markers"));
  test.eq(false, paragraphFont.includes("wh-rtd-markers"));
  test.eq(false, isMarkerFontLoaded(), "The marker font shouldn't be downloaded as long as it isn't used");

  ////////////////////////////////////////////////////////////////
  // STORY: Showing the formatting adds the marker font, and keeps the fonts that were there
  test.click(test.qR(rtenode, ".wh-rtd-button[data-button=action-showformatting]"));
  test.eq(`wh-rtd-markers, ${headingFont}`, getFontFamily(heading));
  test.eq(`wh-rtd-markers, ${paragraphFont}`, getFontFamily(paragraph));
  test.eq(`wh-rtd-markers, ${boldFont}`, getFontFamily(test.qR(paragraph, "b")));
  test.eq(`wh-rtd-markers, ${linkFont}`, getFontFamily(link));
  await test.wait(isMarkerFontLoaded, "The non-breaking spaces should be drawn using the marker font");

  ////////////////////////////////////////////////////////////////
  // STORY: Content that's added while the formatting is shown gets the marker font too
  editor.setContentsHTML('<p class="normal">Another&nbsp;text</p>');
  test.eq(`wh-rtd-markers, ${paragraphFont}`, getFontFamily(test.qR(editor.getBody(), "p")));

  ////////////////////////////////////////////////////////////////
  // STORY: Hiding the formatting restores the fonts
  test.click(test.qR(rtenode, ".wh-rtd-button[data-button=action-showformatting]"));
  test.eq(paragraphFont, getFontFamily(test.qR(editor.getBody(), "p")));
}

// Ctrl+Shift+Space types a non-breaking space
async function testNonBreakingSpaceKey() {
  const editor = rtetest.getRTE(test.getWin(), "structured").getEditor() as StructuredEditor;
  editor.getBody().focus();

  ////////////////////////////////////////////////////////////////
  // STORY: The key inserts a non-breaking space at the cursor
  rtetest.setStructuredContent(editor, '<p class="normal">"10(*0*)km"</p>');
  await rtetest.runWithUndo(editor, async () => { await test.pressKey(" ", { ctrlKey: true, shiftKey: true }); });
  let range = editor.getSelectionRange();
  rtetest.testEqHTMLEx(undefined, '<p class="normal">"10\u00A0(*0*)(*1*)km"</p>', editor.getBody(), [range.start, range.end]);

  ////////////////////////////////////////////////////////////////
  // STORY: The key replaces the selection
  rtetest.setStructuredContent(editor, '<p class="normal">"10(*0*) or so (*1*)km"</p>');
  await rtetest.runWithUndo(editor, async () => { await test.pressKey(" ", { ctrlKey: true, shiftKey: true }); });
  range = editor.getSelectionRange();
  rtetest.testEqHTMLEx(undefined, '<p class="normal">"10\u00A0(*0*)(*1*)km"</p>', editor.getBody(), [range.start, range.end]);

  ////////////////////////////////////////////////////////////////
  // STORY: The key does nothing in a read-only editor
  editor.setReadonly(true);
  editor.getBody().focus();
  await test.pressKey(" ", { ctrlKey: true, shiftKey: true });
  test.eq("10\u00A0km", editor.getBody().textContent);
  editor.setReadonly(false);
}

test.runTests([
  testMarkerFont,
  testNonBreakingSpaceKey
]);
