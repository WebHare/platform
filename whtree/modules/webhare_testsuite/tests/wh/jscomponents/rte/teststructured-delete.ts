/// @ts-nocheck -- Bulk rename to enable TypeScript validation

import * as test from "@mod-tollium/js/testframework";
import * as rtetest from "@mod-tollium/js/testframework-rte";
import * as domlevel from "@mod-tollium/web/ui/components/richeditor/internal/domlevel";

test.runTests(
  [
    'Load structured RTE page',
    async function () {
      await test.load('/.webhare_testsuite/tests/pages/rte/?editor=structured');
    },

    /* test scenario's

       delete normal character within text - no selection
       delete selection within text
       delete selection extending to next p
       delete selection extending to next li
       delete selection over embedded object, table

       delete before end of paragraph - no selection
         - with next normal paragraph
         - with next list (combine with contents of first list node)
         - with next table (don't do anything)
         - with next embedded object (don't do anything)
         - within empty paragraph
         - within empty li
         - within empty table cell
         - at last paragraph

       backspace normal character - no selection
       backspace selection within text
       backspace selection extending to previous p
       backspace selection extending to previous li
       backspace selection over embbedded object, table

       backspace at start of paragraph - no selection
         - with previous normal paragraph
         - with previous list (combine with contents of first list node)
         - with previous table (don't do anything)
         - with previous embedded object (don't do anything)
         - within empty paragraph
         - within empty li
         - within empty table cell
         - at first paragraph
    */
    {
      test: async () => {
        const win = test.getWin();
        const rte = win.rte.getEditor();

        rte.getBody().focus();
        await test.sleep(1);

        const embeddedObject = (instanceid: string) => `<div class="wh-rtd-embeddedobject" data-instanceid="${instanceid}" data-innerhtml-contents='"Ik ben niet editbaar:${instanceid}"'></div>`;
        const countEmbeddedObjects = () => rte.getBody().querySelectorAll(":scope > .wh-rtd-embeddedobject").length;
        /// Describes the (collapsed) cursor position as a path from the body, eg. 'body-0-1': offset 1 in the first child of the body
        const describeCursor = () => {
          const range = rte.getSelectionRange();
          test.assert(range.isCollapsed());
          const path = [range.start.offset];
          for (let node = range.start.element; node !== rte.getBody(); node = node.parentNode)
            path.unshift([...node.parentNode.childNodes].indexOf(node));
          return ["body", ...path].join("-");
        };

        test.subtest("Delete selected character");
        rtetest.setStructuredContent(win, '<p class="normal">"a(*0*)b(*1*)c"</p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("ac", rte.getBody().textContent);

        test.subtest("Backspace selected character");
        rtetest.setStructuredContent(win, '<p class="normal">"a(*0*)b(*1*)c"</p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq("ac", rte.getBody().textContent);

        // word/line delete - not implemented yet
        /*        test.subtest("Delete rest of word");
                rtetest.setStructuredContent(win, '<p class="normal">"a(*0*)bc def ghi"</p>');
                await rtetest.runWithUndo(rte, () => test.pressKey("Ctrl+Delete"));
                test.eq("a def ghi", rte.getBody().textContent);

                test.subtest("Delete next word");
                rtetest.setStructuredContent(win, '<p class="normal">"a(*0*) bc def ghi"</p>');
                await rtetest.runWithUndo(rte, () => test.pressKey("Ctrl+Delete"));
                test.eq("a def ghi", rte.getBody().textContent);

                test.subtest("Delete rest of line");
                rtetest.setStructuredContent(win, '<p class="normal">"a(*0*)bc def ghi"<br>"jkl"</p>');
                await rtetest.runWithUndo(rte, () => test.pressKey("Ctrl+Shift+Delete"));
                test.eq("ajkl", rte.getBody().textContent);
        */
        test.subtest("Delete spanning two paragraphs");
        rtetest.setStructuredContent(win, '<p class="normal">"a(*0*)b"</p><p class="normal">"d(*1*)e"</p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("ae", rte.getBody().querySelector("p").textContent);

        test.subtest("Delete spanning p and li");
        rtetest.setStructuredContent(win, '<p class="normal">"a(*0*)b"</p><ol class="ordered"><li>"d(*1*)e"</li></ol>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("ae", rte.getBody().querySelector("p").textContent);

        test.subtest("Delete at empty only paragraph");
        rtetest.setStructuredContent(win, '<p class="normal">"(*0*)"<br data-wh-rte="bogus"></p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("", rte.getBody().querySelector("p").textContent); // crashes if no p :-)

        test.subtest("Delete at last paragraph");
        rtetest.setStructuredContent(win, '<p class="normal">"a"</p><p class="normal">"(*0*)"<br data-wh-rte="bogus"></p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("a", rte.getBody().querySelector("p").textContent);
        test.eq(null, rte.getBody().querySelector("p + p"));

        // in empty p - delete p and goto next paragraph
        test.subtest("Delete in empty paragraph");
        rtetest.setStructuredContent(win, '<p class="normal">"(*0*)"<br data-wh-rte="bogus"></p><p class="mystyle">"ab"</p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("mystyle", rte.getBody().querySelector("p").className);
        test.eq("ab", rte.getBody().querySelector("p").textContent);

        // in list with one empty li - delete list
        test.subtest("Delete in only empty li");
        rtetest.setStructuredContent(win, '<ol class="ordered"><li>"(*0*)"<br data-wh-rte="bogus"></li></ol><p class="normal">"1"</p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq(null, rte.getBody().querySelector("li"));
        test.eq("1", rte.getBody().querySelector("p").textContent);

        // in empty li with next li - delete li
        test.subtest("Delete in empty li with next li");
        rtetest.setStructuredContent(win, '<ol class="ordered"><li>"(*0*)"<br data-wh-rte="bogus"></li><li>"1"</li></ol>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("1", rte.getBody().querySelector("li").textContent);

        test.subtest("Delete within table");
        // no verify because table structure is quite complicated
        rtetest.setStructuredContent(win, '<table><tr><td><p class="mystyle">"(*0*)ab"</p></td></tr></tbody></table>', { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("b", rte.getBody().querySelector("p").textContent);
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("", rte.getBody().querySelector("p").textContent);
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("", rte.getBody().querySelector("p").textContent);

        test.subtest("Delete before table"); // should be ignored
        // no verify because table structure is quite complicated
        rtetest.setStructuredContent(win, '<p class="normal">"a(*0*)"</p><table><tr><td><p class="mystyle">"b"</p></td></tr></tbody></table>', { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("a", rte.getBody().querySelector("p").textContent);
        test.eq("b", rte.getBody().querySelector("table").textContent);

        test.subtest("Delete before embedded object");
        // no verify because embedded object structure is quite complicated
        rtetest.setStructuredContent(win, `<p class="normal">"a(*0*)"<br></p><div class="wh-rtd-embeddedobject" data-instanceid="test456" data-innerhtml-contents='"Ik ben niet editbaar:test456"'></div>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("Ik ben niet editbaar:test456", rte.getBody().querySelector("div").textContent); // embedded object is not deleted

        test.subtest("Delete whitespace replacement");
        rtetest.setStructuredContent(win, '<p class="normal">"a (*0*)b(*1*) c"</p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("a \u00a0c", rte.getBody().querySelector("p").textContent);

        test.subtest("Backspace after empty line");
        rtetest.setStructuredContent(win, '<p class="normal">"a"</p><p class="normal">" "<br>" "</p><p class="normal">"(*0*)(*1*)b"</p>');
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq(2, rte.getBody().childNodes.length);

        // Delete in list just before embedded object removed the div around the embedded object
        test.subtest("Delete in list before embedded object");
        rtetest.setStructuredContent(win, `<ol class="ordered"><li>"a(*0*)"</li></ol><div class="wh-rtd-embeddedobject" data-instanceid="test456" data-innerhtml-contents='"Ik ben niet editbaar:test456"'></div>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq("Ik ben niet editbaar:test456", rte.getBody().querySelector("div").textContent); // embedded object is not deleted

        // Backspace in list just after embedded object removed list, left text at root
        test.subtest("Backspace in list after embedded object");
        rtetest.setStructuredContent(win, `<div class="wh-rtd-embeddedobject" data-instanceid="test456" data-innerhtml-contents='"Ik ben niet editbaar:test456"'></div><ol class="ordered"><li>"(*0*)a"</li></ol>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.assert(rte.getBody().querySelector("li")); // should not delete the li

        // Backspace in empty paragraph after empty paragraph and embedded object caused wrong cursor pos in chrome
        test.subtest("Backspace in list after embedded object");
        rtetest.setStructuredContent(win, `<p class="normal">"a"</p><p class="normal"><br data-wh-rte="bogus"></p><div class="wh-rtd-embeddedobject" data-instanceid="test456" data-innerhtml-contents='"Ik ben niet editbaar:test456"'></div><p class="normal">(*0*)<br data-wh-rte="bogus"></p>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq("body-1-0", describeCursor()); // should be placed in the empty paragraph, not next to the embedded object
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq(0, rte.getBody().querySelectorAll("p div").length); // should not merge the contents of the embedded object
        test.eq(1, countEmbeddedObjects()); // and should not delete the embedded object either
        test.eq(1, rte.getBody().querySelectorAll("p").length); // but the other empty paragraph
        test.eq("body-0-0-1", describeCursor()); // placing the cursor after the 'a'

        // Backspace/delete in an empty paragraph between embedded objects left the cursor between those objects, the next backspace/delete then removed one
        test.subtest("Backspace in empty paragraph between embedded objects");
        rtetest.setStructuredContent(win, `<p class="normal">"a"</p>${embeddedObject("test1")}<p class="normal">(*0*)<br data-wh-rte="bogus"></p>${embeddedObject("test2")}<p class="normal">"b"</p>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq(2, countEmbeddedObjects());
        test.eq(2, rte.getBody().querySelectorAll("p").length);
        test.eq("body-0-0-1", describeCursor()); // after the 'a'
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq(2, countEmbeddedObjects());
        test.eq("b", rte.getBody().textContent.replace(/Ik ben niet editbaar:test\d/g, ""));

        test.subtest("Delete in empty paragraph between embedded objects");
        rtetest.setStructuredContent(win, `<p class="normal">"a"</p>${embeddedObject("test1")}<p class="normal">(*0*)<br data-wh-rte="bogus"></p>${embeddedObject("test2")}<p class="normal">"b"</p>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq(2, countEmbeddedObjects());
        test.eq(2, rte.getBody().querySelectorAll("p").length);
        test.eq("body-3-0-0", describeCursor()); // before the 'b'
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq(2, countEmbeddedObjects());
        test.eq("a", rte.getBody().textContent.replace(/Ik ben niet editbaar:test\d/g, ""));

        test.subtest("Backspace and delete with the cursor between embedded objects");
        for (const key of ["Backspace", "Delete"]) {
          rtetest.setStructuredContent(win, `<p class="normal">"a"</p>${embeddedObject("test1")}${embeddedObject("test2")}<p class="normal">"b"</p>`, { verify: false });
          rte.setCursorAtLocator(new domlevel.Locator(rte.getBody(), 2));
          test.eq("body-2", describeCursor());
          await rtetest.runWithUndo(rte, () => test.pressKey(key));
          test.eq(2, countEmbeddedObjects(), `${key} between embedded objects should not delete one`);
          test.eq("ab", rte.getBody().textContent.replace(/Ik ben niet editbaar:test\d/g, ""));
        }

        const describeCursorInCell = () => {
          const range = rte.getSelectionRange();
          test.assert(range.isCollapsed());
          return { inCell: Boolean(range.start.element.parentElement?.closest("td")), text: range.start.element.textContent, offset: range.start.offset };
        };
        // The cursor should also be placed in a table on the other side of the removed empty paragraph, not at body level next to the embedded object
        test.subtest("Delete in empty paragraph between embedded object and table");
        rtetest.setStructuredContent(win, `<p class="normal">"a"</p>${embeddedObject("test1")}<p class="normal">(*0*)<br data-wh-rte="bogus"></p><table><tbody><tr><td><p class="normal">"b"</p></td></tr></tbody></table>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq(1, countEmbeddedObjects());
        test.eq({ inCell: true, text: "b", offset: 0 }, describeCursorInCell()); // before the 'b' in the table
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        test.eq(1, countEmbeddedObjects());
        test.eq(1, rte.getBody().querySelectorAll("table").length);
        test.eq("a", rte.getBody().textContent.replace(/Ik ben niet editbaar:test\d/g, ""));

        test.subtest("Backspace in empty paragraph between table and embedded object");
        rtetest.setStructuredContent(win, `<table><tbody><tr><td><p class="normal">"b"</p></td></tr></tbody></table><p class="normal">(*0*)<br data-wh-rte="bogus"></p>${embeddedObject("test1")}<p class="normal">"a"</p>`, { verify: false });
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq(1, countEmbeddedObjects());
        test.eq({ inCell: true, text: "b", offset: 1 }, describeCursorInCell()); // after the 'b' in the table
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        test.eq(1, countEmbeddedObjects());
        test.eq(1, rte.getBody().querySelectorAll("table").length);
        test.eq("a", rte.getBody().textContent.replace(/Ik ben niet editbaar:test\d/g, ""));

        // Backspace in at start of block after empty paragraph should just delete the previous paragraph
        test.subtest("Backspace in list after empty paragraph");
        rtetest.setStructuredContent(win, `<p class="normal">"a"</p><p class="normal"><br data-wh-rte="bogus"></p><p class="mystyle">"(*0*)(*1*)ab"</p>`);
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        rtetest.testEqSelHTMLEx(win, `<p class="normal">"a"</p><p class="mystyle">"(*0*)(*1*)ab"</p>`);

        // Backspace in at start of block after list ending in empty li should just delete the empty li
        test.subtest("Backspace in list after empty li");
        rtetest.setStructuredContent(win, `<p class="normal">"a"</p><ul class="unordered"><li>"aaa"</li><li><br data-wh-rte="bogus"></li></ul><p class="mystyle">"(*0*)(*1*)ab"</p>`);
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        rtetest.testEqSelHTMLEx(win, `<p class="normal">"a"</p><ul class="unordered"><li>"aaa"</li></ul><p class="mystyle">"(*0*)(*1*)ab"</p>`);

        // Backspace in at start of block after list with only one empty li should delete the whole list
        test.subtest("Backspace in single-item list after empty li");
        rtetest.setStructuredContent(win, `<p class="normal">"a"</p><ul class="unordered"><li><br data-wh-rte="bogus"></li></ul><p class="mystyle">"(*0*)(*1*)ab"</p>`);
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        rtetest.testEqSelHTMLEx(win, `<p class="normal">"a"</p><p class="mystyle">"(*0*)(*1*)ab"</p>`);

        // Backspace after last character before nested list should not merge the current line with the nested list
        test.subtest("Backspace after last character before nested list");
        rtetest.setStructuredContent(win, `<ul class="unordered"><li>"ab(*0*)(*1*)"<ol class="ordered"><li>"c"</li><li>"d"</li></ol></li></ul>`);
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        rtetest.testEqSelHTMLEx(win, `<ul class="unordered"><li>"a(*0*)(*1*)"<ol class="ordered"><li>"c"</li><li>"d"</li></ol></li></ul>`);

        // Delete before the last character before nested list should not merge the current line with the nested list
        test.subtest("Delete before last character before nested list");
        rtetest.setStructuredContent(win, `<ul class="unordered"><li>"a(*0*)(*1*)b"<ol class="ordered"><li>"c"</li><li>"d"</li></ol></li></ul>`);
        await rtetest.runWithUndo(rte, () => test.pressKey("Delete"));
        rtetest.testEqSelHTMLEx(win, `<ul class="unordered"><li>"a(*0*)(*1*)"<ol class="ordered"><li>"c"</li><li>"d"</li></ol></li></ul>`);

        // Backspace in empty document with only one <li>
        test.subtest("Backspace on document with only one <li>");
        rtetest.setStructuredContent(win, `<ul class="unordered"><li>"(*0*)(*1*)"<br data-wh-rte="bogus"></li></ul>`);
        await rtetest.runWithUndo(rte, () => test.pressKey("Backspace"));
        rtetest.testEqSelHTMLEx(win, `<p class="normal">(*0*)(*1*)<br data-wh-rte="bogus"></p>`);

      }
    }
  ]);
