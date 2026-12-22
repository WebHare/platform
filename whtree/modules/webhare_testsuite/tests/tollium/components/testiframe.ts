/* eslint-disable */

import * as test from "@mod-tollium/js/testframework";
import * as tt from '@mod-webhare_testsuite/js/tolliumtest-wts';
import { loadImage } from "@webhare/dompack";
import { isTruthy } from "@webhare/std";

let lasttextareavalue = '';

test.runTests(
  [
    async function () {
      await tt.loadWTSTestScreen("tests/basecomponents.iframetest");
    },

    {
      name: 'iframeloadwait',
      test: async function () {
        lasttextareavalue = test.qSA('textarea')[0].value;
        //var iframe = test.qSA('iframe')[0];
        test.click(test.getMenu(['I00']));
        await test.wait(function () { return test.qSA('textarea')[0].value !== lasttextareavalue; });
      }
    },

    'iframeinitialcall',
    async function () {
      const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
      const calls = iframe.contentWindow!.document.querySelector<HTMLInputElement>('#calls')!;
      test.eq('func1 1 test\n', calls.value);

      const textarea = test.qSA('textarea')[0];
      test.eq('{"args":[1,"test"],"type":"receivedcall"}', textarea.value.trim());

      test.click(test.getMenu(['I04']));
      await new Promise(resolve => iframe.contentWindow!.addEventListener('message', resolve, { once: true }));
      await test.waitUI();
    },

    {
      name: 'serverdataupdate',
      test: async function ()//, callback)
      {
        const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
        const data = iframe.contentWindow!.document.querySelector<HTMLInputElement>('#data')!;
        test.eq('datab', data.value);
        //win.addEvent('message:once', callback);

        // execute 'add a' action
        iframe.contentWindow!.document.getElementById('adda')!.click();
        test.eq('databa', data.value); //this simply tests if the iframe processed its click correctly
        console.log('should start ui wait');
        //100msec as we have no good wait to 'wait' for the postmessage. a less racy alternative would continously press I04 and see if the data is there yet
        await test.sleep(100);
        await test.waitForUI();
      }
    },

    'clientdataupdate_prepare',
    async function () {
      const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];

      // Add 'b' to iframe data
      test.click(test.getMenu(['I04']));
      await new Promise(resolve => iframe.contentWindow!.addEventListener('message', resolve, { once: true }));
      await test.waitUI();
    },

    {
      name: 'clientdataupdate',
      test: async function () {
        const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
        const data = iframe.contentWindow!.document.querySelector<HTMLInputElement>('#data')!;
        test.eq('databab', data.value);

        // SetHTMLContent
        test.click(test.getMenu(['I01']));
        await test.waitForUI();
        await test.wait(() => {
          const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
          const source = iframe.contentWindow!.document.getElementById('source');
          return source && source.dataset.source === 'htmlcontent2';
        });
      }
    },

    {
      name: 'iframehtmlcontent',
      test: async function () {
        const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];

        // Test html content
        const sourceElement = iframe.contentWindow!.document.querySelector<HTMLElement>('#source')!;
        test.eq('htmlcontent2', sourceElement.dataset.source);
        const imgpreload = await loadImage(iframe.contentWindow!.document.querySelector<HTMLImageElement>('#image')!.src);
        test.eq(428, imgpreload.naturalWidth);

        // Do a JS call outside of loading stage
        test.click(test.getMenu(['I03']));
        await test.sleep(100);
        await test.waitForUI();
      }
    },

    {
      name: 'normalcall',
      test: function () {
        // Test if call was handled properly
        const textarea = test.qSA('textarea')[0];
        test.eq('{"args":[1,"test"],"type":"receivedcall"}\n' +
          'data:data\n' +
          'data:databa\n' +
          '{"args":[3,"test"],"type":"receivedcall"}', textarea.value.trim());
      }
    },

    "contextmenu",
    async function () {
      const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
      const showMenuButton = test.qR(iframe.contentWindow!.document, 'button');

      test.assert(!await test.findElement(["ul.wh-menu:popover-open li", /T01/]));
      test.click(showMenuButton);
      // Ensure menuitem T01 is visible
      const menuItem = await test.waitForElement(["ul.wh-menu:popover-open", /T01/]);
    },

    "iframe blobcontent",
    async function () {
      // Next test: go to blob content
      test.click(test.getMenu(['I02']));

      //wait for blobcontent4 to appear
      const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
      await test.wait(() => iframe.contentWindow!.document.getElementById('source')
        && iframe.contentWindow!.document.getElementById('source')!.dataset.source === 'blobcontent4');

      const imgpreload = await loadImage(iframe.contentWindow!.document.querySelector<HTMLImageElement>('#image')!.src);
      test.eq(428, imgpreload.naturalWidth);

      //next tes: grab links
      test.click(test.getMenu(['I05']));
      await test.waitForUI();
    },

    {
      name: 'clicklink',
      test: async function () {
        const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
        //wait for us to have intercepted the click handler
        await test.wait(() => iframe.contentWindow && "whIframeAttached" in iframe.contentWindow);

        const iframdoc = iframe.contentWindow!.document;
        iframdoc.getElementById('link')?.click();
        await test.waitForUI();
      }
    },

    {
      name: 'clicklink verify',
      test: function () {
        const textarea = test.qSA('textarea')[0];
        test.eq('{"args":[1,"test"],"type":"receivedcall"}\n' +
          'data:data\n' +
          'data:databa\n' +
          '{"args":[3,"test"],"type":"receivedcall"}\n' +
          'click:http://www.webhare.dev/', textarea.value.trim());
      }
    },

    {
      name: 'postmessage',
      test: async function () {
        test.click(test.getMenu(['I06'])); //postmessage
        await test.waitForUI();

        const result = await test.wait(() => test.compByName('callbacks').querySelector('textarea').value);
        const origin = test.getWin().location.origin;
        test.eq(`message:{"question":1764}\norigin:${origin}`, result);
      }
    },
    {
      name: 'postrequest',
      test: async function () {
        test.click(test.getMenu(['I07'])); //postrequest
        await test.waitForUI();

        await test.wait(function () { return Boolean(test.compByName('callbacks').querySelector('textarea').value); });

        const result = test.compByName('callbacks').querySelector('textarea').value;
        test.eq(`response:{"response":1764}`, result);
      }
    },

    "verify x-webhare:placeholder works",
    async function () {
      test.click(test.getMenu(['I09', 'IA04'])); //sets the placeholder
      await test.waitForUI();

      //now see if the rabbit-placeholder is loading into the iframe, ensuring nopreview is not a 404
      const bgDiv = await test.waitForElement([tt.comp("iframe").node, "iframe", "#bg"]);
      test.eq(/^url\(".*rabbit-placeholder.png"\)$/, getComputedStyle(bgDiv).backgroundImage);
      const img = await loadImage(getComputedStyle(bgDiv).backgroundImage.slice(5, -2));
      test.eq(411, img.naturalWidth);
    },

    {
      name: 'assetpack',
      test: async function () {
        test.compByName('callbacks').querySelector('textarea').value = '';
        test.click(test.getMenu(['I08', 'IA01'])); //testassetpack

        async function waitForLine(lineNum: number) {
          const line = await test.wait(() => test.compByName('callbacks').querySelector('textarea').value?.split('\n')[lineNum]);
          return JSON.parse(line);
        }

        test.eq({ greeting: { g: "Hello from the iframe!", initcount: 1, initinfo: "Hi Frame!" } }, await waitForLine(0));
        test.eq({ multiplied: { n: 1764 } }, await waitForLine(1));

        test.click(test.getMenu(['I08', 'IA02'])); //create image
        test.eq({ greeting: { g: "Hello from the iframe!", initcount: 2, initinfo: "another greeting" } }, await waitForLine(2));

        test.click(test.getMenu(['I08', 'IA03'])); //create image
        test.eqPartial({ imagedetails: { height: 16, width: 16, src: /^data:image\/svg\+xml;base64,/ } }, await waitForLine(3));

        //test iframe reload, should reinit with new init settings
        const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
        iframe.contentWindow!.location.reload();
        test.eq({ greeting: { g: "Hello from the iframe!", initcount: 1, initinfo: "another greeting" } }, await waitForLine(4));

        test.focus(test.compByName("input").querySelector("input"));
        await test.wait("ui");
        // The test action should be disabled if the iframe input doesn't have focus
        test.assert(test.compByName("testbutton").classList.contains("todd--disabled"), "test action should be disabled");

        const focusNode = iframe.contentWindow!.document.querySelector("span.focusnode")! as HTMLElement;
        test.focus(focusNode);
        await test.wait("ui");
        await new Promise(resolve => setTimeout(resolve, 1));
        test.assert(!test.compByName("testbutton").classList.contains("todd--disabled"), "test action should be enabled");
        // The iframe input now has focus, so the test action should no longer be disabled
        // (In 5.6 the frame focus code would steal the focus back from the iframe)
        test.clickTolliumButton("IA04");
        await test.wait("ui");
        // The test action should display a 'not implemented' message with a 'information' icon
        test.assert(test.qR(`img[data-toddimg^="tollium:messageboxes/information"]`), "'not implemented' message box should be visible");
        // Close the message
        test.clickTolliumButton("OK");
        await test.wait("ui");
        await new Promise(resolve => setTimeout(resolve, 1));
        test.assert(!test.compByName("testbutton").classList.contains("todd--disabled"), "test action should still be enabled");
        // The iframe should regain focus, run the test action again
        test.clickTolliumButton("IA04");
        await test.wait("ui");
        // The test action should display a 'not implemented' message with a 'information' icon
        test.assert(test.qR(`img[data-toddimg^="tollium:messageboxes/information"]`), "'not implemented' message box should be visible again");
        test.clickTolliumButton("OK");

        // Click the 'Confirm' button, which should display a confirm dialog within Tollium (outside of the iframe)
        test.click(iframe.contentWindow!.document.querySelector("button.confirmnode")!);
        // The button that was clicked will be displayed in the focus node
        await test.wait("ui");
        test.clickToddButton("Yes");
        await test.wait(() => focusNode.innerText === "yes");
      }
    },

    {
      name: 'assetpack contextmenu',
      test: async function () {
        const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
        const focusNode = iframe.contentWindow!.document.querySelector("span.focusnode")! as HTMLElement;

        async function openContextMenu() {
          test.focus(focusNode);
          test.eq(focusNode, iframe.contentDocument!.activeElement);
          test.eq(iframe, test.getDoc().activeElement, "the iframe should have focus before opening the menu");
          await test.wait(() => !test.compByName("testbutton").classList.contains("todd--disabled"), "test action should be enabled when the iframe has focus");

          const rect = focusNode.getBoundingClientRect();
          focusNode.dispatchEvent(new (iframe.contentWindow as typeof window).MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2
          }));
          await test.wait(() => test.getOpenMenuItem("T02"), "context menu should open");
          await new Promise(resolve => setTimeout(resolve, 50)); //give a (wrong) blur and selection change time to arrive

          // The iframe keeps the focus while the menu is open, so its selection stays and T02, which depends on it, is enabled
          test.eq(iframe, test.getDoc().activeElement, "the iframe should keep the focus while the menu is open");
          test.eq(focusNode, iframe.contentDocument!.activeElement, "the iframe's focused element should keep the focus while the menu is open");
          test.assert(!test.getOpenMenuItem("T02")!.classList.contains("disabled"), "T02 depends on the iframe selection and should be enabled");
        }

        async function expectFocusRestored() {
          await test.wait(() => !test.getOpenMenu(), "context menu should close");
          await test.wait(() => test.getDoc().activeElement === iframe, "the iframe should have focus again after the menu closed");
          //The guest restores its own focus asynchronously: the host asks it to (through postMessage) when the iframe gets the focus
          await test.wait(() => iframe.contentDocument!.activeElement === focusNode, "the iframe's focused element should have focus again after the menu closed");
          /* Running an action from the menu locks (and inerts) the screen, so the iframe loses the focus until the server
             responds and its focusNode reports an empty selection. It reports the selection again when it gets the focus
             back, but asynchronously (through postMessage), so wait for the action to be enabled */
          await test.wait(() => !test.compByName("testbutton").classList.contains("todd--disabled"), "test action should be enabled again after the menu closed");
        }

        // Escape closes the menu, focus should return to the iframe
        await openContextMenu();
        await test.pressKey("Escape");
        await expectFocusRestored();

        // Select T02 with the keyboard
        await openContextMenu();
        await test.pressKey("ArrowDown");
        await test.pressKey("ArrowDown");
        test.eq(/T02/, test.getOpenMenu()?.querySelector("li.selected")?.textContent ?? "(no selection)", "T02 should be selected");
        await test.pressKey("Enter");
        await test.wait(() => test.compByName('callbacks').querySelector('textarea').value.includes('"contextaction":true'), "T02 should run after selecting it with the keyboard");
        await expectFocusRestored();

        // A click in the iframe closes the menu
        await openContextMenu();
        test.click(focusNode);
        await expectFocusRestored();

        // Select T02 with the mouse
        await openContextMenu();
        test.click(test.getOpenMenuItem("T02")!);
        await test.wait(() => test.compByName('callbacks').querySelector('textarea').value.split('"contextaction":true').length === 3, "T02 should run after clicking it");
        await expectFocusRestored();
      }
    },

    {
      name: 'iframe in contents',
      test: async function () {
        await test.load(test.getTestScreen('tests/basecomponents.iframetestincontents'));
        const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
        return Boolean(iframe.contentWindow!.document.querySelector('#source, .wh-errorinfo'));
      }
    },

    "iframe in contents contextmenu",
    async function () {
      // The iframe is in an embedded screen, so its menu is named after that screen, not the frame's screen
      const iframe = test.qSA<HTMLIFrameElement>('iframe')[0];
      //the button's click handler is added on load
      const showMenu = await test.wait(() => iframe.contentDocument?.readyState === "complete" && iframe.contentDocument.getElementById('showmenu'), "show menu button should appear");
      test.click(showMenu);
      test.eq(iframe, test.getDoc().activeElement, "clicking the button should focus the iframe");
      await test.wait(() => test.getOpenMenuItem("T01"), "context menu should open");

      // This page doesn't use @webhare/tollium-iframe-api, so the menu takes the focus to get the keyboard, and gives it back
      test.assert(test.getDoc().activeElement !== iframe, "the menu should have taken the focus from the iframe");
      await test.pressKey("Escape");
      await test.wait(() => !test.getOpenMenu(), "context menu should close");
      test.eq(iframe, test.getDoc().activeElement, "the iframe should have focus again after the menu closed");
    }
  ]);
