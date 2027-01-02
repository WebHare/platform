/// @ts-nocheck -- Bulk rename to enable TypeScript validation

import * as test from "@mod-tollium/js/testframework";
import * as rtetest from "@mod-tollium/js/testframework-rte";

test.runTests(
  [
    'Load structured RTE page',
    async function () {
      await test.load('/.webhare_testsuite/tests/pages/rte/?editor=structured');
    },
    {
      name: "simulate paste",
      test: async function () {
        const win = test.getWin();
        const rte = win.rte.getEditor();
        const body = rte.getBody();
        body.focus();

        test.subtest("chrome/ff/edge html paste");

        // replace 'Kop', the chrome/safari/edge way
        rtetest.setRTESelection(win, rte, { startContainer: body, startOffset: 0, endContainer: body, endOffset: 1 });
        await test.sleep(1);
        await test.sleep(10);

        await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
          {
            typesdata: { "text/html": "<span>paste_1<span>" },
            files: [],
            items: []
          }), { waits: 'ui' });

        test.eq("paste_1", body.firstElementChild.textContent);

        // Safari paste doesn't give a 'text/html' type, so test the fallback handler using browser paste
        test.subtest("safari html paste");

        // replace 'Kop'
        rtetest.setRTESelection(win, rte, { startContainer: body, startOffset: 0, endContainer: body, endOffset: 1 });
        await test.sleep(1);

        await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
          {
            typesdata: { "text/plain": "paste_2" },
            files: [],
            items: []
          }), { waits: 'ui' });

        test.eq("paste_2", body.firstElementChild.textContent);
      }
    },
    "Empty paragraph handling",
    async function () {
      const rte = test.getWin().rte.getEditor();
      rtetest.setStructuredContent(test.getWin(),
        `<p class="normal">(*0*)(*1*)<br data-wh-rte="bogus"></p>` +
        `<p class="normal">"a"</p>`);

      await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
        {
          typesdata: { "text/html": `<meta charset='utf-8'><p class="normal" style="box-sizing: border-box; padding: 0px; margin: 0px; font-weight: 400; color: rgb(0, 0, 0); font-family: Arial, sans-serif; font-size: 13.3333px; font-style: normal; font-variant-ligatures: normal; font-variant-caps: normal; letter-spacing: normal; orphans: 2; text-align: -webkit-left; text-indent: 0px; text-transform: none; white-space: normal; widows: 2; word-spacing: 0px; -webkit-text-stroke-width: 0px; background-color: rgb(255, 255, 255); text-decoration-thickness: initial; text-decoration-style: initial; text-decoration-color: initial;"><br class="Apple-interchange-newline"><br data-wh-rte="bogus" style="box-sizing: border-box;"></p><br class="Apple-interchange-newline">` },
          files: [],
          items: []
        }), { waits: 1 });

      rtetest.testEqSelHTMLEx(test.getWin(),
        `<p class="normal"><br data-wh-rte="bogus"></p>` +
        `<p class="normal">"(*0*)(*1*)a"</p>`);

      rtetest.setStructuredContent(test.getWin(),
        `<p class="normal">(*0*)(*1*)<br data-wh-rte="bogus"></p>` +
        `<p class="normal">"a"</p>`);

      await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
        {
          typesdata: { "text/html": `<meta charset="utf-8"><p class="normal" style="box-sizing: border-box; padding: 0px; margin: 0px; font-weight: 400; color: rgb(0, 0, 0); font-family: Arial, sans-serif; font-size: 13.3333px; font-style: normal; font-variant-ligatures: normal; font-variant-caps: normal; letter-spacing: normal; orphans: 2; text-align: -webkit-left; text-indent: 0px; text-transform: none; white-space: normal; widows: 2; word-spacing: 0px; -webkit-text-stroke-width: 0px; background-color: rgb(255, 255, 255); text-decoration-thickness: initial; text-decoration-style: initial; text-decoration-color: initial;">1</p><p class="normal" style="box-sizing: border-box; padding: 0px; margin: 0px; font-weight: 400; color: rgb(0, 0, 0); font-family: Arial, sans-serif; font-size: 13.3333px; font-style: normal; font-variant-ligatures: normal; font-variant-caps: normal; letter-spacing: normal; orphans: 2; text-align: -webkit-left; text-indent: 0px; text-transform: none; white-space: normal; widows: 2; word-spacing: 0px; -webkit-text-stroke-width: 0px; background-color: rgb(255, 255, 255); text-decoration-thickness: initial; text-decoration-style: initial; text-decoration-color: initial;"><br data-wh-rte="bogus" style="box-sizing: border-box;"></p><p class="normal" style="box-sizing: border-box; padding: 0px; margin: 0px; font-weight: 400; color: rgb(0, 0, 0); font-family: Arial, sans-serif; font-size: 13.3333px; font-style: normal; font-variant-ligatures: normal; font-variant-caps: normal; letter-spacing: normal; orphans: 2; text-align: -webkit-left; text-indent: 0px; text-transform: none; white-space: normal; widows: 2; word-spacing: 0px; -webkit-text-stroke-width: 0px; background-color: rgb(255, 255, 255); text-decoration-thickness: initial; text-decoration-style: initial; text-decoration-color: initial;">2</p><br class="Apple-interchange-newline">` },
          files: [],
          items: []
        }), { waits: 1 });

      rtetest.testEqSelHTMLEx(test.getWin(),
        `<p class="normal">"1"</p>` +
        `<p class="normal"><br data-wh-rte="bogus"></p>` +
        `<p class="normal">"2(*0*)(*1*)"</p>` +
        `<p class="normal">"a"</p>`);
    },
    "Pasted HTML must stay inert",
    async function () {
      const win = test.getWin();
      const rte = win.rte.getEditor();
      rte.getBody().focus();

      test.subtest("event handlers in pasted HTML must not run");
      {
        //An image that fails to load without needing the network. Parsing it in the editor's document would fire its onerror
        const brokenimg = "data:image/png;base64,AAAA";
        win.__rtepastexss = false;

        rtetest.setStructuredContent(win, `<p class="normal">(*0*)(*1*)<br data-wh-rte="bogus"></p>`);
        await rtetest.paste(rte,
          {
            typesdata: { "text/html": `<p class="normal">before<img src="${brokenimg}" onerror="window.__rtepastexss = true">after</p>` },
            files: [],
            items: []
          });

        //Wait for an image we start loading after the paste to fail: the pasted image would have failed by then too
        await new Promise(resolve => {
          const probe = new win.Image;
          probe.onerror = resolve;
          probe.src = brokenimg;
        });
        await test.wait('ui'); //the paste tries to import the image, and removes it when that fails

        test.eq(false, win.__rtepastexss, "The onerror handler of a pasted image should never run");
        test.eq(null, rte.getBody().querySelector("[onerror]"));
        test.eq("beforeafter", rte.getBody().textContent);
      }

      test.subtest("only the body of a pasted document is used");
      {
        rtetest.setStructuredContent(win, `<p class="normal">(*0*)(*1*)<br data-wh-rte="bogus"></p>`);
        await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
          {
            typesdata: { "text/html": `<html><head><title>pastetitle</title><style>p { color: red; }</style></head><body><p class="normal">pastebody</p></body></html>` },
            files: [],
            items: []
          }), { waits: 1 });

        rtetest.testEqSelHTMLEx(win, `<p class="normal">"pastebody(*0*)(*1*)"</p>`);
      }
    },
    "Paste in list",
    async function () {
      const rte = test.getWin().rte.getEditor();
      const body = rte.getBody();
      body.focus();

      // Paste at empty li at end of list
      {
        rtetest.setStructuredContent(test.getWin(),
          `<p class="normal">"1"</p><ul class="unordered"><li>"a"</li><li>"(*0*)(*1*)"<br data-wh-rte="bogus"></li>`);

        await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
          {
            typesdata: { "text/html": `<p class="normal">aaa</p><br class="Apple-interchange-newline">` },
            files: [],
            items: []
          }), { waits: 1 });

        rtetest.testEqSelHTMLEx(test.getWin(),
          `<p class="normal">"1"</p><ul class="unordered"><li>"a"</li><li>"aaa(*0*)(*1*)"</li>`);
      }

      // Paste at empty li inside of list
      {
        rtetest.setStructuredContent(test.getWin(),
          `<p class="normal">"1"</p><ul class="unordered"><li>"a"</li><li>"(*0*)(*1*)"<br data-wh-rte="bogus"></li><li>"bbb"</li>`);

        await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
          {
            typesdata: { "text/html": `<p class="normal">aaa</p><p><br></p>` },
            files: [],
            items: []
          }), { waits: 1 });
        rtetest.testEqSelHTMLEx(test.getWin(),
          `<p class="normal">"1"</p><ul class="unordered"><li>"a"</li><li>"aaa"<br data-wh-rte="bogus"></li><li>(*0*)(*1*)<br data-wh-rte="bogus"></li><li>"bbb"</li></ul>`);
      }
    },
    "Undo and redo of a pasted image and its upload",
    async function () {
      const win = test.getWin();
      const rte = win.rte.getEditor();
      const body = rte.getBody();
      body.focus();

      const canvas = document.createElement("canvas");
      canvas.width = 20;
      canvas.height = 10;
      canvas.getContext("2d")!.fillRect(0, 0, 10, 10);
      const file = new File([await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"))], "image.png", { type: "image/png" });
      const finalurl = URL.createObjectURL(file);

      //We decide when the upload of the pasted image finishes
      let upload: PromiseWithResolvers<string>;
      const saveOnUploadImage = rte.options.onUploadImage;
      rte.options.onUploadImage = () => upload.promise;

      /// Paste an image and wait for the paste itself (but not the upload) to be done
      async function pasteImage() {
        rtetest.setStructuredContent(win, `<p class="normal">"Image(*0*)(*1*)here"</p>`);
        upload = Promise.withResolvers<string>();
        await rtetest.paste(rte, {
          typesdata: { "text/html": `<img src="https://nonexistent.invalid/logo.png" style="width: 20px; height: 10px">` },
          files: [file]
        });
        await test.wait(() => rte.undostack.at(-1)?.finished);
        await test.sleep(1); //wait for the undo stack to update
        test.eq(1, body.querySelectorAll("img").length);
        test.eq(1, body.querySelectorAll("img.wh-rtd__img--uploading").length);
      }

      async function undo() {
        test.getDoc().execCommand("undo");
        await test.sleep(1);
      }

      async function redo() {
        test.getDoc().execCommand("redo");
        await test.sleep(5);
      }

      function testFinalImage() {
        test.eq(1, body.querySelectorAll("img").length);
        test.eq(0, body.querySelectorAll("img.wh-rtd__img--uploading").length, "The image should not be shown as uploading");
        test.eq(finalurl, body.querySelector("img").src);
        test.eq(false, body.querySelector("img").hasAttribute("width"));
        test.eq(false, body.querySelector("img").hasAttribute("height"));
        test.assert(!rte.getValue().includes("data:"), "The value should not contain the upload placeholder");
        test.assert(!rte.getValue().includes("wh-rtd__img--uploading"));
      }

      try {
        test.subtest("undo and redo after the upload");
        await pasteImage();
        upload.resolve(finalurl);
        await test.wait("ui");
        testFinalImage();
        await undo();
        test.eq(0, body.querySelectorAll("img").length);
        await redo();
        testFinalImage();

        test.subtest("undo during the upload, redo after it");
        await pasteImage();
        await undo();
        test.eq(0, body.querySelectorAll("img").length);
        upload.resolve(finalurl);
        await test.wait("ui");
        test.eq(0, body.querySelectorAll("img").length);
        await redo();
        testFinalImage();
        await undo();
        test.eq(0, body.querySelectorAll("img").length);
        await redo();
        testFinalImage();

        test.subtest("undo and redo during the upload");
        await pasteImage();
        await undo();
        test.eq(0, body.querySelectorAll("img").length);
        await redo();
        test.eq(1, body.querySelectorAll("img.wh-rtd__img--uploading").length);
        upload.resolve(finalurl);
        await test.wait("ui");
        testFinalImage();

        test.subtest("the upload finishes while another change is being recorded");
        await pasteImage();
        {
          using undolock = rte.getUndoLock();
          void undolock;
          rte.executeSoftEnter();
          upload.resolve(finalurl);
          await test.wait("ui");
          testFinalImage();
        }
        await test.sleep(1); //wait for the undo stack to update
        test.eq(1, body.querySelectorAll("br:not([data-wh-rte])").length);
        await undo();
        test.eq(0, body.querySelectorAll("br:not([data-wh-rte])").length);
        testFinalImage();
        await redo();
        test.eq(1, body.querySelectorAll("br:not([data-wh-rte])").length);
        testFinalImage();

        test.subtest("undo of a change to the image that was made during the upload");
        await pasteImage();
        {
          using undolock = rte.getUndoLock();
          void undolock;
          //what the image properties dialog does
          body.querySelector("img").className = "wh-rtd__img wh-rtd__img--floatleft";
          body.querySelector("img").setAttribute("width", "40");
          body.querySelector("img").setAttribute("height", "20");
        }
        await test.sleep(1); //wait for the undo stack to update
        upload.resolve(finalurl);
        await test.wait("ui");
        await undo(); //restores the class and dimensions the image had during the upload, so they have to be removed again
        test.eq(1, body.querySelectorAll("img").length, "An uploaded image should not be removed as if its upload had failed");
        testFinalImage();
        await redo(); //restores the dimensions set during the upload, which the upload dropped
        testFinalImage();
        test.assert(body.querySelector("img").classList.contains("wh-rtd__img--floatleft"));

        test.subtest("undo of changes to the image during the upload that go back to an intermediate value");
        await pasteImage();
        for (const width of ["40", "50"]) {
          using undolock = rte.getUndoLock();
          void undolock;
          body.querySelector("img").setAttribute("width", width);
        }
        await test.sleep(1); //wait for the undo stack to update
        upload.resolve(finalurl);
        await test.wait("ui");
        await undo(); //restores width 40, which was neither the placeholder's width nor the one when the upload finished
        testFinalImage();
        await undo();
        testFinalImage();
        await redo();
        testFinalImage();
        await redo();
        testFinalImage();

        test.subtest("dimensions set after the upload are kept by undo and redo");
        {
          using undolock = rte.getUndoLock();
          void undolock;
          body.querySelector("img").setAttribute("width", "30");
        }
        await test.sleep(1); //wait for the undo stack to update
        await undo();
        testFinalImage();
        await redo();
        test.eq("30", body.querySelector("img").getAttribute("width"));

        test.subtest("dimensions set after the upload equal to the ones it dropped are kept by undo and redo");
        {
          using undolock = rte.getUndoLock();
          void undolock;
          body.querySelector("img").setAttribute("width", "40"); //set during the upload in an earlier subtest, and dropped by it
        }
        await test.sleep(1); //wait for the undo stack to update
        {
          using undolock = rte.getUndoLock();
          void undolock;
          rte.executeSoftEnter();
        }
        await test.sleep(1); //wait for the undo stack to update
        await undo();
        test.eq("40", body.querySelector("img").getAttribute("width"));
        await redo();
        test.eq("40", body.querySelector("img").getAttribute("width"));
        await undo();
        await undo();
        test.eq("30", body.querySelector("img").getAttribute("width"));
        await redo();
        test.eq("40", body.querySelector("img").getAttribute("width"));

        test.subtest("the upload fails while the paste is undone");
        await pasteImage();
        await undo();
        upload.reject(new Error("Upload failed"));
        await test.wait("ui");
        await redo();
        test.eq(0, body.querySelectorAll("img").length, "The placeholder of a failed upload should not come back");
        test.eq("Imagehere", body.textContent);

        test.subtest("an image inserted with the toolbar button");
        rtetest.setStructuredContent(win, `<p class="normal">"Image(*0*)(*1*)here"</p>`);
        upload = Promise.withResolvers<string>();
        const placeholder = rte._createImageDownloadNode();
        rte.replaceSelectionWithNode(placeholder, true);
        const uploaded = rte.uploadImageToServer(file, "image.png", placeholder);
        await test.sleep(1); //wait for the undo stack to update
        await undo();
        test.eq(0, body.querySelectorAll("img").length);
        await redo();
        test.eq(1, body.querySelectorAll("img.wh-rtd__img--uploading").length, "Still uploading, so the placeholder should be back");
        {
          using undolock = rte.getUndoLock();
          void undolock;
          body.querySelector("p").lastChild.nodeValue = "there";
          upload.resolve(finalurl);
          await uploaded;
        }
        await test.sleep(1); //wait for the undo stack to update
        test.eq("Imagethere", body.textContent);
        await undo();
        test.eq("Imagehere", body.textContent);
        testFinalImage();

        rtetest.setStructuredContent(win, `<p class="normal">"Image(*0*)(*1*)here"</p>`);
        upload = Promise.withResolvers<string>();
        const failedplaceholder = rte._createImageDownloadNode();
        rte.replaceSelectionWithNode(failedplaceholder, true);
        const failed = rte.uploadImageToServer(file, "image.png", failedplaceholder);
        await test.sleep(1); //wait for the undo stack to update
        await undo();
        upload.reject(new Error("Upload failed"));
        await test.throws(/Upload failed/, failed);
        await redo();
        test.eq(0, body.querySelectorAll("img").length, "The placeholder of a failed upload should not come back");
      } finally {
        rte.options.onUploadImage = saveOnUploadImage;
      }
    },

    "Paste lists",
    async function () {
      await test.load('/.webhare_testsuite/tests/pages/rte/?editor=structured-all-links');
      const rte = test.getWin().rte.getEditor();
      const body = rte.getBody();
      body.focus();

      // Paste a list full of hyperlinks
      {
        rtetest.setStructuredContent(test.getWin(),
          `<p class="normal">(*0*)(*1*)<br data-wh-rte="bogus"></p>`);

        await rtetest.runWithUndo(rte, () => rtetest.paste(rte,
          {
            typesdata: { "text/html": `<ul><li><a href="https://www.example.nl">Studentenstatuut</a><ul class="unordered"><li>test</li></ul></li></ul>` },
            files: [],
            items: []
          }), { waits: 1 });

        rtetest.testEqSelHTMLEx(test.getWin(),
          `<ul class="unordered"><li><a href="https://www.example.nl">"Studentenstatuut"</a><ul class="unordered"><li>"test(*0*)(*1*)"</li></ul></li></ul>`);
      }
    },
    "Copy test within styling nodes",
    async function () {
      await test.load('/.webhare_testsuite/tests/pages/rte/?editor=structured');

      // setup styled content with selection inside of it
      rtetest.setStructuredContent(test.getWin(),
        `<p class="normal"><a href="http://example.com"><i><b><u><strike><sup>"a(*0*)b(*1*)c"</sup></strike></u></b></i></a></p>`);

      const rte = test.getWin().rte.getEditor() as StructuredEditor;
      rte.getBody().focus();

      const transfer = await rtetest.copy(rte);

      // clear the document and paste the copied content back in
      rtetest.setStructuredContent(test.getWin(), `<p class="normal">"(*0*)(*1*)"<br data-wh-rte="bogus"></p>`);
      await rtetest.paste(rte, transfer);

      rtetest.testEqSelHTMLEx(test.getWin(),
        `<p class="normal"><a href="http://example.com"><i><b><u><strike><sup>"b(*0*)(*1*)"</sup></strike></u></b></i></a></p>`);
    }
  ]);
