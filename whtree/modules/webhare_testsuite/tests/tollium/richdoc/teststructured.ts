import * as test from "@mod-tollium/js/testframework";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";
import * as rtetest from "@mod-tollium/js/testframework-rte";
import { encodeString } from "@webhare/std";
import { prepareUpload } from '@webhare/test-frontend';
import type StructuredEditor from '@mod-tollium/web/ui/components/richeditor/internal/structurededitor';

let instanceref = ""; // instance ref at the frontend side
let instanceid = ""; // instance id at the backend site


async function setRawHTML(code: string) {
  test.clickTolliumButton("Edit raw html");
  await test.wait("ui");
  test.compByName('code').querySelector('textarea').value = code;
  test.clickTolliumButton("OK");
  await test.wait("ui");
}

test.runTests(
  [
    async function () {
      await tt.loadWTSTestScreen("tests/richdoc.main");
    },

    {
      name: 'structured-rte',
      test: async function () {
        test.clickTolliumLabel("Tab with Structured RTE");

        const toddrte = test.compByName('structured');
        test.eq('Heading 2', toddrte.querySelector('.wh-rtd__toolbarstyle').selectedOptions[0].textContent);

        const rte = rtetest.getRTE(test.getWin(), 'structured');
        test.eq("rgb(255, 255, 255)", getComputedStyle(rte.getBody()).backgroundColor);

        const h2 = rte.qR('h2');
        test.eq('Verdana', getComputedStyle(h2).fontFamily);
        test.eq('rgb(17, 17, 17)', getComputedStyle(h2).color);

        // Must have an instance
        instanceref = test.qS(rte.editnode, '.wh-rtd-embeddedobject')!.dataset.instanceref || '';
        test.assert(instanceref !== '');

        //select the paragraph
        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: h2.nextSibling!.firstChild!,
            startOffset: 5,
            endContainer: h2.nextSibling!.firstChild!,
            endOffset: 5
          });

        //proper select value?
        test.eq('Normal', toddrte.querySelector('.wh-rtd__toolbarstyle').selectedOptions[0].textContent);

        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: h2.firstChild!,
            startOffset: 5,
            endContainer: h2.firstChild!,
            endOffset: 5
          });

        //proper select value?
        test.eq('Heading 2', toddrte.querySelector('.wh-rtd__toolbarstyle').selectedOptions[0].textContent);

        //convert to Normal
        await rtetest.runWithUndo(rte.getEditor(), () => test.fill(toddrte.querySelector('.wh-rtd__toolbarstyle'), 'NORMAL'));

        //request raw version
        test.clickTolliumButton("Edit raw html");
        await test.waitForUI();
      }
    },
    {
      name: 'verify-normal',
      test: async function () {
        const rawcode = rtetest.getRawHTMLCode(test.getWin());

        // The raw code has an instanceid. Replace that with our instanceref for the compare
        instanceid = /data-instanceid="([^"]*)"/.exec(rawcode)![1];
        const comparecode = rawcode.replace('data-instanceid="' + instanceid, 'data-instanceref="' + encodeString(instanceref, 'attribute'));

        test.eqHTML('<p class="normal">This docs opens with a heading2. It should be selected in the Pulldown!</p><p class="normal">Hier is een image!<img class="wh-rtd__img" height="26" src="cid:SRCEMBED-4tE8e-B6Eig" width="27"></p>'
          + '<div class="wh-rtd-embeddedobject" data-instanceref="' + encodeString(instanceref, 'attribute') + '"></div>'
          + '<p class="normal">And an inline object in <span class="wh-rtd-embeddedobject" data-instanceid="inlineobj-Cw-usGy9kO-g"></span> of the paragraph</p>',
          comparecode);

        // use the original rawcode for modification
        test.fill(rtetest.getRawHTMLTextArea(test.getWin()), rawcode.split('be selected').join('no longer be selected'));
        test.clickTolliumButton("OK");
        await test.waitForUI();
      }
    },
    {
      name: 'rewrite', //rewrite it, to ensure the server is preserving its cid:
      test: async function () {
        test.clickTolliumButton("Rewrite");
        await test.waitForUI();
      }
    },
    {
      name: 'rewrite.2',
      test: async function () {
        test.clickTolliumButton("Edit raw html");
        await test.waitForUI();
      }
    },
    {
      name: 'rewrite.3',
      test: async function () {
        const rawcode = rtetest.getRawHTMLCode(test.getWin());

        // Instance id should not have changed on the backend site
        test.assert(rawcode.indexOf(instanceid) !== -1);

        const comparecode = rawcode.replace('data-instanceid="' + instanceid, 'data-instanceref="' + encodeString(instanceref, 'attribute'));
        test.eqHTML('<p class="normal">This docs opens with a heading2. It should no longer be selected in the Pulldown!</p><p class="normal">Hier is een image!<img class="wh-rtd__img" height="26" src="cid:SRCEMBED-4tE8e-B6Eig" width="27"></p>'
          + '<div class="wh-rtd-embeddedobject" data-instanceref="' + encodeString(instanceref, 'attribute') + '"></div>'
          + '<p class="normal">And an inline object in <span class="wh-rtd-embeddedobject" data-instanceid="inlineobj-Cw-usGy9kO-g"></span> of the paragraph</p>', comparecode);

        test.getCurrentScreen().clickCloser();
        await test.waitForUI();
      }
    },

    "Paste image from data url",
    async function () {
      //remove existing images RTE first
      const rte = rtetest.getRTE(test.getWin(), 'structured');
      rte.qSA<HTMLImageElement>('img').forEach(img => img.parentNode!.removeChild(img));

      const imgpaste = document.createElement("div");
      const logoasdata = "data:image/png;base64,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";
      imgpaste.innerHTML = `<img src="${logoasdata}" width="27" height="13"/>`;
      rte.getEditor().selectNodeOuter(rte.qSA('p')[0]);
      rte.getEditor()._pasteContent(imgpaste); //FIXME white box test...
      test.eq(1, rte.qSA("img").length);
      await test.wait("ui");

      test.clickTolliumButton("Edit raw html");
      await test.wait("ui");

      const code = rtetest.getRawHTMLCode(test.getWin());
      test.assert(code.indexOf('src="cid:') !== -1); //should contain a cid: and not a pending loader  (ADDME better test possible whether the image actually transferred?)
      test.getCurrentScreen().clickCloser();
      await test.wait("ui");
    },

    "Paste image from HTTP url",
    async function () {
      const rte = rtetest.getRTE(test.getWin(), 'structured');
      const imgpaste = document.createElement("div");
      imgpaste.innerHTML = '<img src="/tollium_todd.res/webhare_testsuite/tollium/logo.png" width="27" height="13"/>';
      rte.getEditor().selectNodeOuter(rte.qSA('p')[0]);
      rte.getEditor()._pasteContent(imgpaste); //FIXME white box test...
      await test.wait("ui");

      test.eq(1, rte.qSA("img").length);
      test.assert(!rte.qR("img").hasAttribute("width"), "images without explicit width/height settings shouldn't have width/height");
      test.assert(!rte.qR("img").hasAttribute("height"), "images without explicit width/height settings shouldn't have width/height");

      test.clickTolliumButton("Edit raw html");
      await test.wait("ui");

      const code = rtetest.getRawHTMLCode(test.getWin());
      test.assert(code.indexOf('src="cid:') !== -1); //should contain a cid: and not a pending loader  (ADDME better test possible whether the image actually transferred?)
      test.getCurrentScreen().clickCloser();
      await test.wait("ui");
    },

    {
      name: 'imageprops',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        rte.getEditor().selectNodeOuter(rte.qSA('img')[0]);
        test.click(test.compByName('structured').querySelector('.wh-rtd-button[data-button=action-properties]'));
        await test.wait("ui");

        test.subtest("checkimageprops");
        //verify 'original dimensions' by simply setting aspect ratio back to "ON". should restore the 27x26 range
        test.eq(false, test.compByName('overridedimensions!cbox').checked);
        test.eq('26', test.compByName('height').querySelector('input').value);
        test.eq('27', test.compByName('width').querySelector('input').value);

        test.clickTolliumButton("OK");
        await test.waitForUI();

        //Now try a doubleclick to open the dialog
        test.click(rte.qSA('img')[0]);
        test.click(rte.qSA('img')[0]);
        await test.waitForUI();

        test.setTodd('overridedimensions!cbox', true);
        await test.wait("ui");
        test.setTodd('height', '13');

        test.subtest("checkimageprops2");
        await test.wait(() => test.compByName('width').querySelector('input').value === "14"); //Wait for width to be updated

        test.clickTolliumLabel('Hyperlink');
        test.clickTolliumLabel('External link');
        await test.wait("ui");

        test.subtest("sethyperlink-external");

        const textfield = test.getTolliumLabel("External link").closest('.form')!.querySelector('input[type=text]')!;
        test.fill(textfield, "http://b-lex.nl/");
        test.setTodd('alttext', "Alty!");
        test.clickTolliumButton("OK");
        await test.wait("ui");

        test.subtest("verifyhyperlink-external");
        const imgnode = rte.qSA<HTMLImageElement>('img')[0];
        test.eq(13, imgnode.height);
        test.eq("13", imgnode.getAttribute("height"));
        test.eq("A", imgnode.parentElement?.nodeName.toUpperCase());
        test.eq("http://b-lex.nl/", imgnode.parentElement?.getAttribute("href"));
        test.eq("Alty!", imgnode.getAttribute("alt"));
      }
    },

    //reopen the properties to verify and unset 'overridedimensions'
    {
      name: 'openimageprops-2',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');

        test.click(test.compByName('structured').querySelector('.wh-rtd-button[data-button=action-properties]'));
        await test.wait("ui");

        test.subtest("checkimageprops");
        test.eq('13', test.compByName('height').querySelector('input').value);
        test.eq(true, test.compByName('overridedimensions!cbox').checked);
        test.eq("Alty!", test.compByName('alttext').querySelector('textarea').value);
        test.setTodd('alttext', '');
        test.setTodd('overridedimensions!cbox', false);
        await test.waitForUI();

        test.clickTolliumLabel('Hyperlink');
        const textfield = test.getTolliumLabel("External link").closest('.form')!.querySelector('input[type=text]')! as HTMLInputElement;
        test.eq("http://b-lex.nl/", textfield.value);

        test.subtest("url update");
        test.fill(textfield, "http://b-lex.nl/nieuws/");
        test.clickTolliumButton("OK");
        await test.wait("ui");

        test.subtest("checkimageprops");
        const imgnode = rte.qSA('img')[0];
        test.eq(null, imgnode.getAttribute("height"));
        test.eq(null, imgnode.getAttribute("width"));
        test.eq("A", imgnode.parentElement?.nodeName.toUpperCase());
        test.eq("http://b-lex.nl/nieuws/", imgnode.parentElement?.getAttribute("href"));
        test.assert(!imgnode.getAttribute("alt"));
        await test.waitForUI();
      }
    },

    //create a simple hyperlink
    {
      name: 'createlink',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        const mypara = rte.qSA('p')[1];
        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: mypara.firstChild!,
            startOffset: 0,
            endContainer: mypara.firstChild!,
            endOffset: 4
          });
        test.click(test.compByName('structured').querySelector('.wh-rtd-button[data-button=a-href]'));
        await test.waitForUI();
      }
    },
    {
      name: 'createlink-enterit',
      test: async function () {
        const textfield = test.getTolliumLabel("External link").closest('.form')!.querySelector('input[type=text]')!;
        test.fill(textfield, "http://webhare.net/");
        test.clickTolliumButton("OK");
        await test.waitForUI();
      }
    },
    {
      name: 'createlink-verify',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        const anode = rte.qSA<HTMLAnchorElement>('a')[1];
        test.eq("http://webhare.net/", anode.href);
        test.assert(!anode.hasAttribute("target"));
        test.eq("Hier", anode.firstChild?.nodeValue);
        test.click(test.compByName('structured').querySelector('.wh-rtd-button[data-button=action-properties]'));
        await test.waitForUI();
      }
    },
    {
      name: 'createlink-verifyprops',
      test: async function () {
        const textfield = test.getTolliumLabel("External link").closest('.form')!.querySelector('input[type=text]')! as HTMLInputElement;
        test.eq("http://webhare.net/", textfield.value);
        test.getCurrentScreen().clickCloser();
        await test.waitForUI();
      }
    },

    {
      name: 'imagebuttontest',
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        const textnode = rte.qSA("a")[1].nextSibling;
        rtetest.setRTESelection(test.getWin(), rte.getEditor(),
          {
            startContainer: textnode!,
            startOffset: 5,
            endContainer: textnode!,
            endOffset: 10
          });

        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/logo.png']);

        //        test.prepareNextUpload(win, 'logo.png', new $wh.URL(location.href).resolveToAbsoluteURL('/tollium_todd.res/webhare_testsuite/tollium/logo.png'));
        test.click(test.compByName('structured').querySelector('.wh-rtd-button[data-button=img]'));
        await test.waitForUI();
      }
    },
    {
      name: 'imagebuttontest-verify',
      test: async function () {
        // Image should be selected
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        const selection = rte.getEditor().getSelectionRange();
        test.eq(1, selection.querySelectorAll("img").length);
        test.eq(0, rte.qSA(".wh-rtd__img--uploading").length, "The uploaded image should no longer be marked as uploading");
        tt.comp(":Rewrite").click();
        await test.waitForUI();
      }
    },

    {
      name: 'dirtytest-testnotdirty',
      test: function () {
        test.eq('NO', test.compByName('dirty').querySelector('input').value);
      }
    },

    {
      name: 'append-paragraph',
      test: async function () {
        const rtenode = test.compByName('structured');

        //remove last paragraph with the inline block, as we need the lat para to be a block element for this test
        const body = rtenode.querySelector(".wh-rtd-editor-bodynode");
        body.removeChild(body.lastElementChild);

        const htmlnode = rtenode.querySelector(".wh-rtd-editor-htmlnode");
        test.click(htmlnode, { y: "99%" });
        await test.sleep(1);

        test.eq("p", body.lastElementChild.nodeName.toLowerCase());
        const firstp = body.lastElementChild;

        const rte = rtetest.getRTE(test.getWin(), 'structured');
        rte.getEditor().insertTable(2, 2);

        test.click(htmlnode);
        await test.sleep(1);

        // new p?
        test.eq("p", body.lastElementChild.nodeName.toLowerCase());
        test.assert(body.lastElementChild !== firstp);
        await test.waitForUI(); //give dirty event time to process
      }
    },

    {
      name: 'dirtytest-testdirty', //should be dirty after appending paragraph
      test: function () {
        test.eq('YES', test.compByName('dirty').querySelector('input').value);
      }
    },

    {
      name: "Test dirtyness regression",
      test: async function () {
        // a document that was changed and than reverted, and then undirties from the backend
        // was still marked as dirty in the rte - but not signalled anymore, so further edits
        // would not cause dirtyness in the backend

        const rtenode = test.compByName('structured');
        const body = rtenode.querySelector(".wh-rtd-editor-bodynode");

        body.querySelector("a").textContent = "Dirtytest1";
        const rte = rtetest.getRTE(test.getWin(), 'structured');
        rte._gotStateChange();
        test.click(test.compByName('undirtybutton'));
        await test.wait("ui");
        test.eq('NO', test.compByName('dirty').querySelector('input').value);

        // change and reset to original value
        body.querySelector("a").textContent = "Dirtytest2";
        rte._gotStateChange();
        await test.sleep(1); //need to give mutationobserver a chance to run
        body.querySelector("a").textContent = "Dirtytest1";
        rte._gotStateChange();
        await test.wait("ui");
        test.eq('YES', test.compByName('dirty').querySelector('input').value);

        test.click(test.compByName('undirtybutton'));
        await test.wait("ui");
        test.eq('NO', test.compByName('dirty').querySelector('input').value);

        // change again, should be dirty
        body.querySelector("a").textContent = "Hier4";
        rte._gotStateChange();
        await test.wait("ui");
        test.eq('YES', test.compByName('dirty').querySelector('input').value);
      }
    },

    "Test another dirtyness regression",
    async function () {
      /* when
         - making a simple change
         - forcing undirty
         - sending the original version from the server to the client

         the client may ignore this revert */

      //load up simple enough content to trigger the RTE 'unchanged content' optimization
      await setRawHTML(`<html><body><h2 class="heading2">test changes</h2></body</html>`);

      //make a trivial change, verify dirty state flips
      test.eq('NO', test.compByName('dirty').querySelector('input').value);
      let body = test.compByName('structured').querySelector(".wh-rtd-editor-bodynode");
      body.querySelector("h2").textContent = "another change";

      const rte = rtetest.getRTE(test.getWin(), 'structured');
      rte._gotStateChange();

      await test.wait("ui");
      test.eq('YES', test.compByName('dirty').querySelector('input').value);

      //force undirty
      test.clickTolliumButton("Undirty");
      await test.wait("ui");
      test.eq('NO', test.compByName('dirty').querySelector('input').value);

      //reload the initial value
      await setRawHTML(`<html><body><h2 class="heading2">test changes</h2></body</html>`);

      //did the RTE pick this up?
      body = test.compByName('structured').querySelector(".wh-rtd-editor-bodynode");
      test.eq("test changes", body.querySelector("h2").textContent);
      test.eq('NO', test.compByName('dirty').querySelector('input').value);
    },

    "Test another dirtyness regression",
    async function () {
      test.clickTolliumButton("Rewrite");
      await test.wait("ui");
      test.clickTolliumButton("Rewrite");
      await test.wait("ui");

      const rtenode = test.compByName('structured');
      const body = rtenode.querySelector(".wh-rtd-editor-bodynode");
      body.appendChild(body.ownerDocument.createTextNode("Dirtytest3"));

      const rte = rtetest.getRTE(test.getWin(), 'structured');
      rte._gotStateChange();

      await test.wait("ui");
      test.eq('YES', test.compByName('dirty').querySelector('input').value);
    },

    {
      name: "Test image copypaste within document",
      test: async function () {
        const rte = rtetest.getRTE(test.getWin(), 'structured');

        const rtenode = test.compByName('structured');
        const bodynode = rtenode.querySelector(".wh-rtd-editor-bodynode");
        const imgpaste = document.createElement("div");
        imgpaste.innerHTML = '<img src="/tollium_todd.res/webhare_testsuite/tollium/logo.png" width="27" height="13"/>';
        rte.getEditor().selectNodeInner(bodynode);
        rte.getEditor()._pasteContent(imgpaste); //FIXME white box test...
        await test.wait("ui");

        // Immediately copy the image
        const src = test.qR(rte.editnode, 'img').src;
        const imgpaste2 = document.createElement("div");
        imgpaste2.innerHTML = `<img src="${src}" width="27" height="13"/>`;
        rte.getEditor()._pasteContent(imgpaste2); //FIXME white box test...
        await test.wait("ui");

        // test stability of image sources
        const imgs = test.qSA(rte.editnode, 'img');
        test.eq(2, imgs.length);
        test.eq(src, imgs[0].src);
        test.eq(src, imgs[1].src);
      }
    },

    "Test insert image",
    async function () {
      test.click(test.getMenu(['M01', 'A04']));
      await test.waitForUI();

      const rte = rtetest.getRTE(test.getWin(), 'structured');
      const selection = rte.getEditor().getSelectionRange();
      const img = selection.querySelectorAll("img")[0] as HTMLImageElement;
      test.assert(img);
      test.eq('428', img.getAttribute("width"));
      test.eq('284', img.getAttribute("height"));
    },

    "Test RTE with failing CSS loads",
    async function () {
      await tt.loadWTSTestScreen('tests/richdoc.main,loadfailingcss');
      await test.wait("ui");

      // should be visible
      test.clickTolliumLabel("Tab with Structured RTE");
    },

    "Test empty value returned after emptying, sending form state, and then restoring",
    async function () {
      /* this tests that RTE doesn't return wrong content after modifying the RTE and then restoring
         to the initial set content. The RTE compares the current content to the backend-set value (after rewrite)
         and returns the original content in that case. Dirtying resets the original content string - but the test if the
         content was the same as the original content didn't check for that and happily returned null.
      */
      test.clickTolliumLabel("Tab with Structured RTE");
      test.clickTolliumButton("Edit raw html");
      await test.wait("ui");
      rtetest.getRawHTMLTextArea(test.getWin()).value = `test`; // intentionally non-html!
      test.clickTolliumButton("OK");
      await test.wait("ui");

      const rte = rtetest.getRTE(test.getWin(), 'structured');

      const rtenode = test.compByName('structured');
      const body = rtenode.querySelector(".wh-rtd-editor-bodynode");
      body.querySelector("p").textContent = "testchange";
      rte._gotStateChange();
      await test.wait(() => test.compByName('dirty').querySelector('input').value === "YES");

      body.querySelector("p").textContent = "test";
      rte._gotStateChange();

      test.clickTolliumButton("Edit raw html");
      await test.wait("ui");
      test.eq(`<html><body><p class="normal">test</p></body>`, rtetest.getRawHTMLCode(test.getWin()));
      test.clickTolliumButton("Cancel");
      await test.wait("ui");
    },

    "Reject unusable pasted images",
    async function () {
      const rte = rtetest.getRTE(test.getWin(), 'structured');
      rtetest.setStructuredContent(rte.getEditor() as StructuredEditor, '<p class="normal">"Image(*0*)here"</p>');

      const imgpaste = document.createElement("div");
      imgpaste.innerHTML = `<img src="data:text/html;base64,${btoa("<b>not an image</b>")}">`
        + `<img src="data:image/png;base64,${btoa("not a png")}">`
        + `<img src="/tollium_todd.res/webhare_testsuite/tollium/nonexistent.png">`
        + `<img src="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png">`;
      rte.getEditor()._pasteContent(imgpaste); //FIXME white box test...
      await test.wait(() => !rte.qS(".wh-rtd__img--uploading"));
      await test.wait("ui");

      test.eq(0, rte.qSA("img").length, "None of these images should have been imported");
    },

    "Paste image from clipboard file",
    async function () {
      const rte = rtetest.getRTE(test.getWin(), 'structured');
      const editor = rte.getEditor() as StructuredEditor;

      const canvas = document.createElement("canvas");
      canvas.width = 20;
      canvas.height = 10;
      canvas.getContext("2d")!.fillRect(0, 0, 10, 10);
      const webp = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp"));
      test.eq("image/webp", webp?.type);

      for (const file of [
        new File([await (await fetch("/tollium_todd.res/webhare_testsuite/tollium/logo.png")).blob()], "image.png", { type: "image/png" }),
        new File([webp!], "image.webp", { type: "image/webp" })
      ]) {
        rtetest.setStructuredContent(editor, '<p class="normal">"Image(*0*)here"</p>');

        //'Copy image' offers the image's remote URL and the image itself. The remote URL can't be downloaded, so we must use the file
        await rtetest.paste(editor, {
          typesdata: { "text/html": `<img src="https://nonexistent.invalid/logo.png" style="width: 20px; height: 10px">` },
          files: [file]
        });
        await test.wait(() => !rte.qS(".wh-rtd__img--uploading"));
        await test.wait("ui");

        test.eq(1, rte.qSA("img").length, `Pasting ${file.type}`);
        test.assert(!rte.qR<HTMLImageElement>("img").src.startsWith("blob:"), "Image should have been uploaded");

        test.clickTolliumButton("Edit raw html");
        await test.wait("ui");
        test.assert(rtetest.getRawHTMLCode(test.getWin()).includes('src="cid:'));
        test.getCurrentScreen().clickCloser();
        await test.wait("ui");
      }
    },

    "Ignore clipboard rendering of pasted content",
    async function () {
      const rte = rtetest.getRTE(test.getWin(), 'structured');
      const editor = rte.getEditor() as StructuredEditor;
      rtetest.setStructuredContent(editor, '<p class="normal">"Start(*0*)"</p>');

      //Word offers the HTML (with a local image URL) and a rendering of the whole selection. That rendering must not replace the image
      const rendering = new File([await (await fetch("/tollium_todd.res/webhare_testsuite/tollium/logo.png")).blob()], "image.png", { type: "image/png" });
      await rtetest.paste(editor, {
        typesdata: { "text/html": `<p>Word text <img src="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png"></p>` },
        files: [rendering]
      });
      await test.wait(() => !rte.qS(".wh-rtd__img--uploading"));
      await test.wait("ui");

      test.eq(0, rte.qSA("img").length, "The rendering should not have been used for the unusable local image");
      test.eq(/Word text/, rte.getBody().textContent);

      //If just the picture was copied, the rendering is that picture. Word still wraps it in a paragraph
      rtetest.setStructuredContent(editor, '<p class="normal">"Start(*0*)"</p>');
      await rtetest.paste(editor, {
        typesdata: { "text/html": `<p class=MsoNormal><span lang=NL><img width=20 height=10 src="file:///C:/Users/someone/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png"></span><o:p></o:p></p>` },
        files: [rendering]
      });
      await test.wait(() => !rte.qS(".wh-rtd__img--uploading"));
      await test.wait("ui");

      test.eq(1, rte.qSA("img").length, "A single copied picture should use the clipboard image");
      test.assert(!rte.qR<HTMLImageElement>("img").src.startsWith("blob:"), "Image should have been uploaded");
    },

    "Paste percent-encoded image data URL",
    async function () {
      const rte = rtetest.getRTE(test.getWin(), 'structured');
      rtetest.setStructuredContent(rte.getEditor() as StructuredEditor, '<p class="normal">"Image(*0*)here"</p>');

      //a non-base64 data URL containing bytes that aren't valid UTF-8 (eg. the PNG signature's %89)
      const logo = new Uint8Array(await (await fetch("/tollium_todd.res/webhare_testsuite/tollium/logo.png")).arrayBuffer());
      const imgpaste = document.createElement("div");
      imgpaste.innerHTML = `<img src="data:image/png,${Array.from(logo, byte => "%" + byte.toString(16).padStart(2, "0")).join("")}">`;
      rte.getEditor()._pasteContent(imgpaste); //FIXME white box test...
      await test.wait(() => !rte.qS(".wh-rtd__img--uploading"));
      await test.wait("ui");

      test.eq(1, rte.qSA("img").length);
      test.assert(!rte.qR<HTMLImageElement>("img").src.startsWith("data:"), "Image should have been uploaded");
    },

    // ADDME: test dirtying via keyboard interaction (selenium!), editing blocks, some mouse interaction stuff
  ]);
