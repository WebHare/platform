/* eslint-disable */
/// @ts-nocheck -- Bulk rename to enable TypeScript validation

import * as test from "@mod-tollium/js/testframework";
import * as tt from '@mod-webhare_testsuite/js/tolliumtest-wts';

test.runTests(
  [
    async function () {
      await tt.loadWTSTestScreen("tests/basecomponents.imagetest");
    },

    {
      name: 'emptyimg',
      test: async function () {
        const img = test.compByName('image').querySelector('img,canvas');

        test.eq(300, img.naturalWidth);
        test.eq(300, img.naturalHeight);
        test.assert(img.closest('.t-image--clickable'));
        test.assert(!test.compByName('image').classList.contains('todd--disabled'));
        test.eq("0.75", getComputedStyle(img).opacity);

        // Update placeholder
        test.click(test.getMenu(['I01']));
        await test.waitForUI();
      }
    },

    {
      name: 'updatedplaceholder',
      test: async function () {
        const img = test.compByName('image').querySelector('img,canvas');

        //the placeholder is an IXO with several layers, which tollium composes into an SVG declared at a multiple of its size
        test.assert(img.src.startsWith("data:image/svg+xml"), "placeholder should have been composed into an SVG");
        test.assert(img.naturalWidth >= 100 * window.devicePixelRatio, `natural width ${img.naturalWidth} is too small for a sharp image`);
        test.assert(img.naturalHeight >= 100 * window.devicePixelRatio, `natural height ${img.naturalHeight} is too small for a sharp image`);
        test.click(test.getMenu(['I03']));
        await test.waitForUI();
      }
    },

    {
      name: 'imagebysrc',
      test: async function () {
        const img = test.compByName('image').querySelector('img');

        test.eq(1024, img.naturalWidth);
        test.eq(768, img.naturalHeight);
        //verify aspect ratio properly applied: as this is a 100by100 image, we expact acutal image width to be 100 by 75
        test.eq(100, img.offsetWidth);
        test.eq(75, img.offsetHeight);

        test.sendMouseGesture([
          { el: img, down: 0, x: 9, y: 15 },
          { el: img, up: 0, x: 9, y: 15 }
        ]);
        await test.waitForUI();
      }
    },

    {
      name: 'topclick',
      test: async function () {
        /* click coordinates are supposed to scale back to the original image
            x=9, 9/100*1024= 92,16
            y=15, 15/75*768 = 153,6 */

        const textarea = test.compByName('log').querySelector('textarea');
        test.eq('action\ncallback 92 154', textarea.value);

        test.click(test.getMenu(['I05']));
        await test.waitForUI();
      }
    },

    {
      name: 'preparesecondtopclick',
      test: async function () {
        test.assert(test.compByName('image').classList.contains('todd--disabled'), "Expected image to be disabled after I05 changed the action");
        const img = test.compByName('image').querySelector('img');
        test.sendMouseGesture([
          { el: img, down: 0, x: 9, y: 15 },
          { el: img, up: 0, x: 9, y: 15 }
        ]);
        await test.waitForUI();
      }
    },

    {
      name: 'bottomclick',
      test: async function (doc) {
        let textarea = test.compByName('log').querySelector('textarea');
        test.eq('action\ncallback 92 154\ncallback2 92 154', textarea.value);

        const img = test.compByName('image').querySelector('img');
        test.click(test.compByName('action2checkbox'));
        const focused_pre_click = doc.activeElement;
        test.sendMouseGesture([
          { el: img, down: 0, x: 98, y: 70 },
          { el: img, up: 0, x: 98, y: 70 }
        ]);

        test.eq(focused_pre_click, doc.activeElement, "Click on image with action shouldn't change focus");

        await test.waitForUI();
        test.assert(!test.compByName('image').classList.contains('todd--disabled'));
        textarea = test.compByName('log').querySelector('textarea');
        test.eq('action\ncallback 92 154\ncallback2 92 154\naction2\ncallback2 1004 717', textarea.value);

        // Clear action
        test.click(test.getMenu(['I06']));
        await test.waitForUI();
      }
    },

    {
      name: 'preparebottomclickwithoutaction',
      test: async function () {
        test.assert(!test.compByName('image').classList.contains('todd--disabled'), 'removing action should unlink image from disabling-by-action');
        test.click(test.compByName('action2checkbox'));

        const img = test.compByName('image').querySelector('img');
        test.sendMouseGesture([
          { el: img, down: 0, x: 98, y: 70 },
          { el: img, up: 0, x: 98, y: 70 }
        ]);
        await test.waitForUI();
      }
    },

    {
      name: 'bottomclickwithoutaction',
      test: async function () {
        const textarea = test.compByName('log').querySelector('textarea');
        test.eq('action\ncallback 92 154\ncallback2 92 154\naction2\ncallback2 1004 717\ncallback2 1004 717', textarea.value);

        const img = test.compByName('image');
        test.assert(img.classList.contains('t-image--clickable'));

        // Clear onclick
        test.click(test.getMenu(['I07']));
        await test.waitForUI();
      }
    },

    {
      name: 'bottomclickwithoutanycallbacks',
      test: function () {
        const textarea = test.compByName('log').querySelector('textarea');
        test.eq('action\ncallback 92 154\ncallback2 92 154\naction2\ncallback2 1004 717\ncallback2 1004 717', textarea.value);

        const img = test.compByName('image');
        test.assert(!img.classList.contains('t-image--clickable'));
      }
    }

  ]);
