/// @ts-nocheck -- Bulk rename to enable TypeScript validation

import * as test from "@mod-tollium/js/testframework";
import * as tt from '@mod-webhare_testsuite/js/tolliumtest-wts';
import * as rtetest from "@mod-tollium/js/testframework-rte";

const testblock = test.getTestArgument(0) === 'block';

test.runTests(
  [
    async function () {
      await tt.loadWTSTestScreen("tests/richdoc.main");
    },

    "Test initial objects",
    async function () {
      test.click(test.qSA("nav t-text").filter(node => node.textContent === "Tab with Structured RTE")[0]);
      await test.waitForUI();

      const rte = rtetest.getRTE(test.getWin(), 'structured');
      const inlineobj = rte.getBody().querySelector("span.wh-rtd-embeddedobject .wh-rtd-embeddedobject__preview");
      test.eq("<u>UNDERLINED</u> HTML", inlineobj.textContent);
    },

    {
      name: 'structured-rte',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: rte.qS("p").firstChild,
            startOffset: 0,
            endContainer: rte.qS("p").firstChild,
            endOffset: 4
          });
        test.click(test.getMenu(['M01', testblock ? 'A01' : 'A03']));
        await test.waitForUI();
      }
    },

    {
      name: 'objectprops',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        const selection = rte.getEditor().getSelectionRange();

        test.eq(testblock ? 1 : 0, selection.querySelectorAll("div").filter(el => el.matches(".wh-rtd__preview__htmlcode")).length);
        test.eq(testblock ? 0 : 1, selection.querySelectorAll("span").filter(el => el.matches(".wh-rtd__preview__htmlcode")).length);
        if (testblock) {
          test.eq(2, rte.getBody().querySelectorAll("div.wh-rtd-embeddedobject").length, "Must have two block embedded objects now");
        } else {
          test.eq(1, rte.getBody().querySelectorAll("div.wh-rtd-embeddedobject").length, "Must still have one block object");
          test.eq(2, rte.getBody().querySelectorAll("span.wh-rtd-embeddedobject").length, "And now two inline objects");
        }

        const newobj = rte.getBody().querySelector(".wh-rtd-embeddedobject");
        test.eq('false', newobj.contentEditable);

        test.eq(1, test.getCurrentApp().getNumOpenScreens());
        test.click(test.compByName('structured').querySelector('.wh-rtd-button[data-button=action-properties]'));
        await test.waitForUI();
      }
    },
    {
      name: 'objectprops-settitle',
      test: async function () {
        test.eq(2, test.getCurrentApp().getNumOpenScreens());
        const textfield = test.compByName("fragment1!html").querySelector("textarea");
        test.eq("<u>inserted</u> object", textfield.value);
        test.fill(textfield, "<b>bolded</u> object");
        test.clickTolliumButton("OK");
        await test.waitForUI();
      }
    },
    {
      name: 'objectprops-checktitle',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        const selection = rte.getEditor().getSelectionRange();

        const htmlcode = selection.querySelectorAll(testblock ? "div" : "span").filter(el => el.matches(".wh-rtd__preview__htmlcode"))[0];
        test.assert(htmlcode);
        test.eq("<b>bolded object</b>", htmlcode.textContent);
        test.eq(1, selection.querySelectorAll("*").filter(n => n.classList.contains('wh-rtd-embeddedobject')).length);

        // Store instanceids
        const body = rte.getBody();
        const divs = body.querySelectorAll(".wh-rtd-embeddedobject");
        test.eq(3, divs.length);

        //request raw version
        test.clickTolliumButton("Edit raw html");
        await test.waitForUI();
      }
    },
    {
      name: 'objectprops-checkhtml',
      test: async function () {
        const rawcode = rtetest.getRawHTMLCode(test.getWin());

        const instanceid_regex = /data-instanceid="([^"]*)"/g;
        const id_1 = instanceid_regex.exec(rawcode)[1];
        const id_2 = instanceid_regex.exec(rawcode)[1];

        if (testblock) {
          test.eqHTML(
            '<html><body><h2 class="heading2">This docs opens with a heading2. It should be selected in the Pulldown!</h2>'
            + '<div class="wh-rtd-embeddedobject" data-instanceid="' + id_1 + '"></div>'
            + '<p class="normal">is een image!<img class="wh-rtd__img" height="26" src="cid:SRCEMBED-4tE8e-B6Eig" width="27"/></p>'
            + '<div class="wh-rtd-embeddedobject" data-instanceid="' + id_2 + '"></div>'
            + '<p class="normal">And an inline object in <span class="wh-rtd-embeddedobject" data-instanceid="inlineobj-Cw-usGy9kO-g"></span> of the paragraph</p>'
            + '</body></html>', rawcode);
        } else {
          test.eqHTML(
            '<html><body><h2 class="heading2">This docs opens with a heading2. It should be selected in the Pulldown!</h2>'
            + '<p class="normal"><span class="wh-rtd-embeddedobject" data-instanceid="' + id_1 + '"></span> is een image!<img class="wh-rtd__img" height="26" src="cid:SRCEMBED-4tE8e-B6Eig" width="27"/></p>'
            + '<div class="wh-rtd-embeddedobject" data-instanceid="' + id_2 + '"></div>'
            + '<p class="normal">And an inline object in <span class="wh-rtd-embeddedobject" data-instanceid="inlineobj-Cw-usGy9kO-g"></span> of the paragraph</p>'
            + '</body></html>', rawcode);
        }
        test.clickTolliumButton("OK");
        await test.waitForUI();
      }
    },
    {
      name: 'objectprops-checkhtml',
      test: function () {
        test.eq(1, test.getCurrentApp().getNumOpenScreens());
      }
    },

    //reload so we're not dirty
    async function () {
      await tt.loadWTSTestScreen("tests/richdoc.main");
    },
    {
      name: 'objects-badpaste',
      test: async function () {
        test.clickTolliumLabel("Tab with Structured RTE");
        await test.waitForUI();

        //make sure 'dirty' is still false. note that tollium checkboxes are hard to scan :/
        test.eq('NO', test.compByName('dirty').querySelector('input').value);

        const rte = rtetest.getRTE(test.getWin(), 'structured');
        test.eq(1, rte.qSA('div.wh-rtd-embeddedobject').length);

        const pasteblock = document.createElement("div");
        const firstblock = rte.qS('div.wh-rtd-embeddedobject').cloneNode(true);
        test.assert(firstblock.dataset.instanceref !== '');

        //corrupt the instance ref to make it look like it's from a different source
        firstblock.dataset.instanceref = firstblock.dataset.instanceref.substr(0, 15) + 'gggg' + firstblock.dataset.instanceref.substr(19);
        pasteblock.appendChild(firstblock);

        //paste it!
        rte.focus();
        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: rte.qS("h2").firstChild,
            startOffset: 5,
            endContainer: rte.qS("h2").firstChild,
            endOffset: 10
          });

        await rtetest.runWithUndo(rte.getEditor(), () => test.pasteHTML(pasteblock), { waits: 'ui' });
        await test.waitForUI();
      }
    },
    {
      name: 'objects-badpaste should now be dirty',
      test: function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');

        test.eq('YES', test.compByName('dirty').querySelector('input').value);

        //but we should have only ONE object as the new object was broken...
        test.eq(1, rte.qSA('div.wh-rtd-embeddedobject').length);
      }
    },

    {
      name: 'edit object, test nested embedded objects',
      test: async function () {
        /* throw in a 2column object that will contain embedded widgets  to test proper handling of recursive embedded objects
           (at some point the RTD was rewriting embedded widgetpreviews because they match the same selector) */

        const rte = rtetest.getRTE(test.getWin(), 'structured');
        let embobj = rte.qSA("div.wh-rtd-embeddedobject");
        test.eq(1, embobj.length);

        test.click(test.getMenu(['M01', 'A05']));
        await test.waitForUI();

        embobj = rte.qSA("div.wh-rtd-embeddedobject");
        test.eq(4, embobj.length);

        // create embedded object without instanceid
        const invalidembed3 = document.createElement("div");
        invalidembed3.className = "wh-rtd-embeddedobject";

        const bodynode = rte.getEditor().getBody();
        bodynode.append(invalidembed3);

        // Execute a paste. That removes embedded objects without an instanceref anywhere in the document, and has the server render
        // the pasted ones (existing embedded objects with an instanceref aren't validated again)
        rte.focus();
        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: rte.qS("h2").firstChild,
            startOffset: 0,
            endContainer: rte.qS("h2").firstChild,
            endOffset: 0
          });

        // Paste 2 embedded objects, one with no instanceref, one with invalid ref
        const pasteblock = document.createElement("div");
        pasteblock.textContent = "(pasted)";
        const invalidembed1 = document.createElement("div");
        invalidembed1.className = "wh-rtd-embeddedobject";
        pasteblock.append(invalidembed1);
        const invalidembed2 = document.createElement("div");
        invalidembed2.className = "wh-rtd-embeddedobject";
        invalidembed2.dataset.instanceref = "embedobj:fail2";
        pasteblock.append(invalidembed2);

        test.pasteHTML(pasteblock);

        await test.wait("ui");

        // Shouldn't have touched the nested embedded object, but removed the just pasted elements
        embobj = rte.qSA("div.wh-rtd-embeddedobject");
        test.eq(4, embobj.length);

        // doubleclick should not crash (we used to target the embobj directly for doubleclicks, but that no longer works now since pointer events fix)
        test.assert(!test.canClick(embobj[2]));
        test.click(embobj[0]);
        test.click(embobj[0]);
        await test.wait("ui");
        test.assert(test.compByName('fragment1!rtdleft'));
        test.clickTolliumButton("OK");
        await test.wait("ui");

        test.eq(4, rte.qSA("div.wh-rtd-embeddedobject").length);
        test.assert(rte.qSA("div.wh-rtd-embeddedobject")[0].classList.contains("wh-rtd-embeddedobject--selected"));
        test.eq(1, rte.qSA(".wh-rtd-embeddedobject--selected").length, "ONLY the toplevel embobj should have the selected class..");
      }
    },

    {
      name: 'test select and copy paste objects',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        test.eq(4, rte.qSA("div.wh-rtd-embeddedobject").length);

        const myembobj = rte.qSA("div.wh-rtd-embeddedobject")[0];
        test.click(myembobj);
        test.assert(myembobj.classList.contains("wh-rtd-embeddedobject--selected"));

        //TODO use direct selection for copy, but it doesn't take focus yet

        //Select around element
        const myembobjcode = myembobj.outerHTML;
        rtetest.setStructuredContent(rte, '<p class=normal>"Dit is een paragraaf tekst waar (*0*)HIER(*1*) een object ingevoegd gaat worden"</p>');

        await rtetest.runWithUndo(rte.getEditor(), () => rtetest.paste(rte.getEditor(),
          {
            typesdata: { "text/html": myembobjcode },
            files: [],
            items: []
          }), { waits: 'ui' });

        //Verify no box-in-box
        test.eq(1, rte.qSA("div.wh-rtd-embeddedobject__box").length);
      }
    },

    {
      name: 'pasted embedded objects are rendered by the server',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        const original = rte.qS("div.wh-rtd-embeddedobject");
        const originalpreview = original.querySelector(".wh-rtd-embeddedobject__preview");
        test.assert(originalpreview.textContent);
        const height = Math.round(originalpreview.getBoundingClientRect().height);

        //Copying an embedded object records the size of its preview
        rte.focus();
        rte.getEditor().selectNodeOuter(original);
        const transfer = rtetest.copy(rte.getEditor());
        const copied = new DOMParser().parseFromString(transfer.getData("text/html"), "text/html");
        const copiedobj = copied.querySelector(".wh-rtd-embeddedobject");
        test.assert(copiedobj.dataset.instanceref);
        test.eq(String(height), copiedobj.dataset.whPreviewHeight);

        //The preview and type on the clipboard can't be trusted and should never end up in the RTE
        const evil = `<span class="evil">evil</span>`;
        copiedobj.dataset.innerhtmlContents = evil;
        copiedobj.dataset.widgetTypetext = evil;
        copiedobj.querySelector(".wh-rtd-embeddedobject__preview").innerHTML = evil;
        copiedobj.querySelector(".wh-rtd-embeddedobject__typebox")?.replaceChildren(copied.createRange().createContextualFragment(evil));

        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: rte.qS("p").firstChild,
            startOffset: 0,
            endContainer: rte.qS("p").firstChild,
            endOffset: 0
          });
        await rtetest.paste(rte.getEditor(), { typesdata: { "text/html": copied.body.innerHTML } });

        //Until the server has rendered it, the pasted object shows a placeholder the size of the copied preview
        const placeholder = rte.qS("div.wh-rtd-embeddedobject--placeholder");
        test.assert(placeholder, "Pasted embedded object should show a placeholder until the server has rendered it");
        test.eq(`${height}px`, placeholder.querySelector(".wh-rtd-embeddedobject__preview").style.height);
        test.eq(0, rte.qSA(".evil").length);

        await test.wait("ui");
        test.eq(0, rte.qSA(".wh-rtd-embeddedobject--placeholder").length);
        test.eq(0, rte.qSA(".evil").length);

        //(ignore the embedded objects nested inside the copied object)
        const embobjs = rte.qSA("div.wh-rtd-embeddedobject").filter(embobj => !embobj.parentElement.closest(".wh-rtd-embeddedobject"));
        test.eq(2, embobjs.length);
        for (const embobj of embobjs)
          test.eq(originalpreview.textContent, embobj.querySelector(".wh-rtd-embeddedobject__preview").textContent);
      }
    },

    "Move content by dragging it within the editor",
    async function () {
      const win = test.getWin();
      const rte = rtetest.getRTE(win, 'structured');
      const editor = rte.getEditor();
      const objselector = "div.wh-rtd-embeddedobject"; //earlier steps leave block objects in both modes, inline content is covered by moving text
      const isinternaltype = type => type.startsWith("application/x-webhare-rte-");

      /* Drag the current selection, starting at 'startnode', and drop it at offset 'offset' of text node 'dropnode'. The
         editor moves the content itself, so synthetic events suffice. Returns the drop event */
      function dragAndDrop(startnode, dropnode, offset, { dragstart = true, dataTransfer = new win.DataTransfer } = {}) {
        if (dragstart)
          startnode.dispatchEvent(new win.DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));

        dropnode.parentElement.scrollIntoView({ block: "center" });
        const droprange = win.document.createRange();
        droprange.setStart(dropnode, offset);
        const rect = droprange.getClientRects()[0] ?? droprange.getBoundingClientRect();
        const drop = new win.DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer, clientX: rect.left, clientY: rect.top + rect.height / 2 });
        dropnode.parentElement.dispatchEvent(drop);
        return drop;
      }

      ////////////////////////////////////////////////////////////////
      // STORY: Move an embedded object. It keeps its preview, as it never left the editor
      const objhtml = rte.qS(objselector).outerHTML;
      const previewtext = rte.qS(objselector + " .wh-rtd-embeddedobject__preview").textContent;
      editor.setContentsHTML(`<p class="normal">abc</p>${objhtml}<p class="normal">ghi</p>`);
      test.eq(1, rte.qSA(objselector).filter(node => !node.parentElement.closest(".wh-rtd-embeddedobject")).length);

      const obj = rte.qS(objselector);
      editor.selectNodeOuter(obj);
      await rtetest.runWithUndo(editor, () => {
        const lastpara = rte.qSA("p").find(p => p.textContent === "ghi");
        dragAndDrop(obj.querySelector(".wh-rtd-embeddedobject__preview"), lastpara.firstChild, 1);
      });

      const movedobjs = rte.qSA(objselector).filter(node => !node.parentElement.closest(".wh-rtd-embeddedobject"));
      test.eq(1, movedobjs.length);
      test.eq(previewtext, movedobjs[0].querySelector(".wh-rtd-embeddedobject__preview").textContent);
      test.assert(!movedobjs[0].classList.contains("wh-rtd-embeddedobject--placeholder"), "A moved embedded object should keep its preview");
      test.eq("abc", rte.qS("p").textContent);
      const gpara = rte.qSA("p").find(p => p.textContent.startsWith("g"));
      test.assert(gpara.contains(movedobjs[0]) || (gpara.compareDocumentPosition(movedobjs[0]) & Node.DOCUMENT_POSITION_FOLLOWING), "The embedded object should have moved after the 'g'");

      ////////////////////////////////////////////////////////////////
      // STORY: Dragging an image or link from a preview, without the embedded object selected, isn't an internal drag
      editor.selectNodeInner(rte.qS("p"));
      const transfer = new win.DataTransfer;
      rte.qS(objselector + " .wh-rtd-embeddedobject__preview").dispatchEvent(new win.DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
      test.eq(0, transfer.types.filter(isinternaltype).length);

      ////////////////////////////////////////////////////////////////
      // STORY: Move text into another paragraph
      rtetest.setStructuredContent(editor, '<p class="normal">"(*0*)abc(*1*)def"</p><p class="normal">"ghi"</p>');
      await rtetest.runWithUndo(editor, () => {
        dragAndDrop(rte.qS("p"), rte.qSA("p")[1].firstChild, 1);
      });
      test.eq(["def", "gabchi"], rte.qSA("p").map(p => p.textContent));

      ////////////////////////////////////////////////////////////////
      // STORY: Move an image that isn't selected. Chromium and Safari collapse the selection when the mouse is pressed on it, so the drag doesn't start in the selection
      rtetest.setStructuredContent(editor, '<p class="normal">"a(*0*)bc"<img class="wh-rtd__img" height="50" src="/tests/webhare.png" width="50">"def"</p><p class="normal">"ghi"</p>');
      await rtetest.runWithUndo(editor, () => {
        dragAndDrop(rte.qS("img"), rte.qSA("p")[1].firstChild, 1);
      });
      test.eq(["abcdef", "ghi"], rte.qSA("p").map(p => p.textContent));
      test.eq(1, rte.qSA("img").length);
      test.assert(rte.qSA("p")[1].contains(rte.qS("img")), "The image should have moved into the second paragraph");

      ////////////////////////////////////////////////////////////////
      // STORY: Move text further along in the same paragraph, so the drop point is affected by removing the dragged text
      rtetest.setStructuredContent(editor, '<p class="normal">"(*0*)abc(*1*)defghi"</p>');
      await rtetest.runWithUndo(editor, () => {
        dragAndDrop(rte.qS("p"), rte.qS("p").firstChild, 6);
      });
      test.eq(["defabcghi"], rte.qSA("p").map(p => p.textContent));

      ////////////////////////////////////////////////////////////////
      // STORY: Dropping content onto itself changes nothing
      rtetest.setStructuredContent(editor, '<p class="normal">"a(*0*)bcd(*1*)ef"</p>');
      dragAndDrop(rte.qS("p"), rte.qS("p").firstChild, 2);
      test.eq(["abcdef"], rte.qSA("p").map(p => p.textContent));

      ////////////////////////////////////////////////////////////////
      // STORY: Text dragged from outside the editor is inserted at the drop point, like a paste
      rtetest.setStructuredContent(editor, '<p class="normal">"abc(*0*)def"</p>');
      const plaintext = new win.DataTransfer;
      plaintext.setData("text/plain", "xyz");
      await rtetest.runWithUndo(editor, () => {
        const drop = dragAndDrop(null, rte.qS("p").firstChild, 1, { dragstart: false, dataTransfer: plaintext });
        test.assert(drop.defaultPrevented, "The editor should insert dropped content itself");
      });
      test.eq(["axyz", "bcdef"], rte.qSA("p").map(p => p.textContent)); //like a paste: plain text paste ends each line with a break

      ////////////////////////////////////////////////////////////////
      // STORY: HTML dragged from outside the editor is cleaned up like pasted HTML
      rtetest.setStructuredContent(editor, '<p class="normal">"abc(*0*)def"</p>');
      const external = new win.DataTransfer;
      external.setData("text/html", `<b class="evil" onmouseover="alert(1)">evil</b>`);
      external.setData("text/plain", "evil");
      dragAndDrop(null, rte.qS("p").firstChild, 1, { dragstart: false, dataTransfer: external });
      test.eq(["aevilbcdef"], rte.qSA("p").map(p => p.textContent));
      test.eq(0, rte.qSA(".evil,[onmouseover]").length);
    },

    "Edit an object's properties while a script rewrites the document",
    async function () {
      await tt.loadWTSTestScreen("tests/richdoc.main");
      test.clickTolliumLabel("Tab with Structured RTE");
      await test.waitForUI();

      ////////////////////////////////////////////////////////////////
      // STORY: Open an object's properties, then rewrite the document's HTML while the dialog is open
      const rte = rtetest.getRTE(test.getWin(), 'structured');
      const objselector = testblock ? "div.wh-rtd-embeddedobject" : "span.wh-rtd-embeddedobject";
      const origobj = rte.qS(objselector);
      test.click(origobj.querySelector("[data-rte-subaction=edit]"));
      await test.waitForUI();
      test.eq(2, test.getCurrentApp().getNumOpenScreens());

      //A script or browser extension rewriting the document's HTML (eg. to translate it) recreates every node
      rte.getBody().innerHTML = rte.getBody().innerHTML;
      test.assert(!origobj.isConnected);

      ////////////////////////////////////////////////////////////////
      // STORY: The dialog's result is applied to the object now in the document
      test.fill(test.compByName("fragment1!html").querySelector("textarea"), "<b>after rewrite</b>");
      test.clickTolliumButton("OK");
      await test.waitForUI();

      test.eq(1, test.getCurrentApp().getNumOpenScreens());
      test.eq(1, rte.qSA(objselector).length);
      test.eq("<b>after rewrite</b>", rte.qS(objselector + " .wh-rtd__preview__htmlcode").textContent);

      ////////////////////////////////////////////////////////////////
      // STORY: The editor still accepts changes afterwards
      rtetest.setStructuredContent(rte, '<h2 class="heading2">"(*0*)still editable"</h2>');
      await rtetest.runWithUndo(rte.getEditor(), () => test.pasteHTML("<p>pasted</p>"), { waits: 'ui' });
      test.eq(1, rte.qSA("p").filter(p => p.textContent === "pasted").length);
    }
  ]);
