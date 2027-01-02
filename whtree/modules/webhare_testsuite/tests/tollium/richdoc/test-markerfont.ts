/* Tests the parts of the RTD's marker font (shown by 'show formatting') that don't need a browser */

import * as test from "@webhare/test-backend";
import { splitSelectorList } from "@mod-tollium/web/ui/components/richeditor/internal/markerfont";

function testSplitSelectorList() {
  // A single selector, with the whitespace around it removed
  test.eq(["p.normal"], splitSelectorList("p.normal"));
  test.eq(["p.normal b"], splitSelectorList("  p.normal b\n"));

  // Splits at every top level comma, removing the whitespace around the selectors
  test.eq(["h1", "h2", ".wh-rtd__body p.normal"], splitSelectorList("h1,h2 ,\n  .wh-rtd__body p.normal"));
  test.eq(["p", "p::first-line"], splitSelectorList("p, p::first-line"));

  // Commas inside parentheses, also nested ones, are part of their selector
  test.eq([":is(h1, h2) b", "p"], splitSelectorList(":is(h1, h2) b, p"));
  test.eq([":not(:is(h1, h2), h3)", "p"], splitSelectorList(":not(:is(h1, h2), h3), p"));
  test.eq(["li:nth-child(2n+1 of .a, .b)", "td"], splitSelectorList("li:nth-child(2n+1 of .a, .b), td"));
  test.eq([":where(.wh-rtd-formatting, .wh-rtd-formatting *)"], splitSelectorList(":where(.wh-rtd-formatting, .wh-rtd-formatting *)"));

  // Commas inside attribute selectors are part of their selector
  test.eq(["[data-x=a\\,b]", "p"], splitSelectorList("[data-x=a\\,b], p"));
  test.eq(['[title="a, b"]', "p"], splitSelectorList('[title="a, b"], p'));
  test.eq(["[title='a, b']", "p"], splitSelectorList("[title='a, b'], p"));

  // Inside a string, brackets, parentheses and the other quote are text
  test.eq(['[title="(a, ["]', "p"], splitSelectorList('[title="(a, ["], p'));
  test.eq(['[title=")"]', "p"], splitSelectorList('[title=")"], p'));
  test.eq([`[title="it's, ok"]`, "p"], splitSelectorList(`[title="it's, ok"], p`));
  test.eq([`[title='say "a, b"']`, "p"], splitSelectorList(`[title='say "a, b"'], p`));

  // An escaped quote doesn't end a string
  test.eq([`[title='it\\'s, ok']`, "p"], splitSelectorList(`[title='it\\'s, ok'], p`));
  test.eq([`[title="a\\", b"]`, "p"], splitSelectorList(`[title="a\\", b"], p`));

  // Escaped characters outside a string are part of the selector, also commas, parentheses and quotes
  test.eq([".a\\,b", "p"], splitSelectorList(".a\\,b, p"));
  test.eq([".a\\(b", "p"], splitSelectorList(".a\\(b, p"));
  test.eq([".a\\)b", "p"], splitSelectorList(".a\\)b, p"));
  test.eq([".a\\'b", "p"], splitSelectorList(".a\\'b, p"));
  test.eq([".a\\\\", "p"], splitSelectorList(".a\\\\, p")); //an escaped backslash doesn't escape the comma after it
}

test.runTests([testSplitSelectorList]);
