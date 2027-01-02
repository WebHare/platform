import * as test from '@mod-system/js/wh/testframework';
import { loadImage } from '@webhare/dompack';
import { prepareUpload } from '@webhare/test-frontend';
import { getFormData, type FormFileValue, type ImgEditElement } from '@webhare/forms';

interface RTDForm {
  file: FormFileValue[];
  file2: FormFileValue[];
  files: FormFileValue[];
  img: FormFileValue[];
  imgs: FormFileValue[];
}

test.runTests(
  [
    async function () {
      await test.invoke('mod::webhare_testsuite/lib/internal/testsite.whlib#SnoozeRateLimits');
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&mode=writeonly'); //writeonly: dont read any existing state on first render, or earlier tests will interfere
    },

    'Reset image',
    async function () {
      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']);
      test.click('#rtdtest-img');
      await test.waitForUI();
    },
    {
      test: async function () {
        const imgCompRoot = test.qR('#rtdtest-img').shadowRoot;
        test.assert(imgCompRoot);
        test.assert(imgCompRoot.querySelector('img'), 'no image present');
        test.assert(imgCompRoot.querySelector('.image__deletebutton'), 'no delete button');
        const imgurl = imgCompRoot.querySelector('img')?.src;
        test.assert(imgurl, 'no image url');
        const imginfo = await loadImage(imgurl);
        test.eq(450, Math.floor(imginfo.naturalWidth)); //should be portrait even though we uploaded landscape

        //styling hooks: the filled state, parts and the (by default hidden) filename
        test.assert(test.qR('#rtdtest-img').matches(':state(filled)'), 'should be in filled state');
        test.eq('image filled', imgCompRoot.querySelector('.image:not(.image--placeholder)')?.getAttribute('part'));
        test.eq('thumbnail', imgCompRoot.querySelector('img')?.getAttribute('part'));
        const filename = test.qR(imgCompRoot, '[part=filename]');
        test.eq('portrait_8.jpg', filename.textContent);
        test.eq('none', getComputedStyle(filename).display, 'filename should be hidden by default');

        test.click('#submitbutton');
        await test.waitForUI();
      }
    },
    {
      test: function () {
        const serverreponse = JSON.parse(test.qR('#rtdformresponse').textContent || '');
        test.eq('.jpg', serverreponse.img.extension);
        test.eq(450, serverreponse.img.width);
        test.eq(0, serverreponse.img.rotation);
      }
    },
    {
      name: 'Verify reloaded image',
      test: async function () {
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte');

        const imgCompRoot = test.qR('#rtdtest-img').shadowRoot;
        test.assert(imgCompRoot);
        test.assert(imgCompRoot.querySelector('img'), 'no image present #2');
        test.assert(test.qR('#rtdtest-img').matches(':state(filled)'), 'a prefilled field should be in filled state');
        //a prefilled value comes with the fileName stored by the server (the test page stores it as 'testrte.img')
        const prefilledName = (test.qR('#rtdtest-img') as ImgEditElement).value[0].fileName;
        test.assert(prefilledName, 'the server should have sent a fileName');
        test.eq(prefilledName, test.qR(imgCompRoot, '[part=filename]').textContent);
        const imgurl = imgCompRoot.querySelector('img')?.src;
        test.assert(imgurl, 'no image url');
        const imginfo = await loadImage(imgurl);
        test.eq(450, Math.floor(imginfo.naturalWidth)); //should be portrait even though we uploaded landscape
        //save loaded image again
        test.click('#submitbutton');
        await test.waitForUI();
      }
    },
    {
      name: 'Filename for a link without fileName',
      test: function () {
        //not submitted, the next step reloads the page
        const imgedit = test.qR('#rtdtest-img') as ImgEditElement;
        const imgCompRoot = imgedit.shadowRoot!;

        //falls back to the decoded last segment of an http(s) link
        imgedit.value = [{ fileName: '', file: null, link: test.getTestSiteRoot() + 'images/my%20photo.jpg' }];
        test.eq('my photo.jpg', test.qR(imgCompRoot, '[part=filename]').textContent);

        //but not for other links, the 'path' of a data: URL isn't a name
        imgedit.value = [{ fileName: '', file: null, link: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }];
        test.eq('', test.qR(imgCompRoot, '[part=filename]').textContent);
      }
    },
    {
      name: 'Verify re-reloaded image',
      test: async function () {
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte');

        //wait for image to load
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte');

        const imgCompRoot = test.qR('#rtdtest-img').shadowRoot;
        test.assert(imgCompRoot);
        test.assert(imgCompRoot.querySelector('img'), 'no image present #3');
        test.assert(imgCompRoot.querySelector('.image__deletebutton'), 'no delete button');

        test.click('#rtdtest-enablefields');
        test.assert(!test.qR('#rtdtest-enablefields').checked, "enablefields should have been unchecked now");
        test.assert(!test.canClick(test.qR(imgCompRoot, '.image__deletebutton')));

        test.assert(test.qR("#rtdtest-img").hasAttribute("disabled"));
        test.click('#rtdtest-enablefields');

        test.assert(test.qR('#rtdtest-enablefields').checked, "enablefields should have been re-enabled now");

        test.assert(!test.qR("#rtdtest-img").hasAttribute("disabled"));

        await test.waitForTransitionToTrue({
          test: () => !test.qS(imgCompRoot, 'img'),
          run: () => test.click(test.qR(imgCompRoot, '.image__deletebutton'))
        }, 'image should have gone away after clicking delete');
        test.assert(!test.qS(imgCompRoot, '.image__deletebutton'), 'delete button still present');
        test.assert(!test.qR('#rtdtest-img').matches(':state(filled)'), 'should no longer be in filled state');

        //the placeholder has a (by default hidden) select button that isn't a separate tab stop
        const placeholder = test.qR(imgCompRoot, '.image--placeholder');
        test.eq('button', placeholder.role);
        test.eq('explain', test.qR(placeholder, '.image__explain').getAttribute('part'));
        const selectbutton = test.qR(placeholder, '[part~=selectbutton]');
        test.eq(-1, selectbutton.tabIndex);
        test.eq('none', getComputedStyle(selectbutton).display, 'select button should be hidden by default');
      }
    },
    {
      name: 'Upload using the keyboard',
      test: async function () {
        const imgCompRoot = test.qR('#rtdtest-img').shadowRoot!;
        test.qR(imgCompRoot, '.image--placeholder').focus();
        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/landscape_4.jpg']);
        await test.pressKey('Enter');
        await test.waitForUI();
        test.assert(imgCompRoot.querySelector('img'), 'enter on the placeholder should have uploaded an image');
        test.assert(test.qR('#rtdtest-img').matches(':state(filled)'));

        //space works too
        test.click(test.qR(imgCompRoot, '.image__deletebutton'));
        test.assert(!imgCompRoot.querySelector('img'), 'image should be gone after delete');
        test.qR(imgCompRoot, '.image--placeholder').focus();
        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/landscape_4.jpg']);
        await test.pressKey(' ');
        await test.waitForUI();
        test.assert(imgCompRoot.querySelector('img'), 'space on the placeholder should have uploaded an image');
      }
    },
    {
      name: 'Test error handling',
      test: async function () {
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&imgrequired=1');
        const imgCompRoot = test.qR('#rtdtest-img').shadowRoot!;
        test.focus('#rtdtest-img');
        test.click(test.qR(imgCompRoot, '.image__deletebutton')); //kill image
        test.click('#submitbutton'); //image should be removed. submit
        await test.waitForUI();

        const imggroup = test.qR('#rtdtest-img').closest('.wh-form__fieldgroup');
        test.assert(imggroup);
        test.assert(imggroup.classList.contains('wh-form__fieldgroup--error'), 'field should be in error');

        //upload a small image that's too small
        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/logo.png']);
        test.click('#rtdtest-img');
        await test.waitForUI();
        test.assert(imggroup.classList.contains('wh-form__fieldgroup--error'), 'field should still be in error');

        //dynamically remove the min width constraint
        test.qR('#rtdtest-img').setAttribute("min-width", "0");
        //re-upload to trigger revalidation
        test.click(test.qR(imgCompRoot, '.image__deletebutton')); //kill image
        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/logo.png']);
        test.click('#rtdtest-img');
        await test.waitForUI();
        test.assert(!imggroup.classList.contains('wh-form__fieldgroup--error'), 'field should be out of error');

        //dynamically set a max height constraint
        test.qR('#rtdtest-img').setAttribute("max-height", "500");
        //upload portrait image that's too high
        test.click(test.qR(imgCompRoot, '.image__deletebutton')); //kill image
        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']);
        test.click('#rtdtest-img');
        await test.waitForUI();
        test.assert(imggroup.classList.contains('wh-form__fieldgroup--error'), 'field should be in error again');

        //upload landscape image
        test.click(test.qR(imgCompRoot, '.image__deletebutton')); //kill image
        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/landscape_4.jpg']);
        test.click('#rtdtest-img');
        await test.waitForUI();

        test.assert(!imggroup.classList.contains('wh-form__fieldgroup--error'), 'field should finally be out of error');
      }
    },

    'Test multi image',
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&mode=writeonly'); //drop stored data
      const imgsCompRoot = test.qR('#rtdtest-imgs').shadowRoot!;
      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']);
      test.qR(imgsCompRoot, '.image--placeholder').click();
      await test.waitForUI();

      prepareUpload(["/tollium_todd.res/webhare_testsuite/tollium/landscape_4.jpg"]);
      test.qR(imgsCompRoot, '.image--placeholder').click();
      await test.waitForUI();

      const formdata = getFormData<RTDForm>(test.qR('#rtdform'));
      test.eqPartial({
        imgs: [{ fileName: "portrait_8.jpg" }, { fileName: "landscape_4.jpg" },]
      }, formdata);

      test.click('#submitbutton');
      await test.waitForUI();

      {
        const serverreponse = JSON.parse(test.qR('#rtdformresponse').textContent || '');
        test.eqPartial({
          imgs: [{ filename: "portrait_8.jpg" }, { filename: "landscape_4.jpg" },]
        }, serverreponse);
      }
    },

    'Initially disabled imgedit',
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&disabled=1');
      test.assert(test.qS('[data-wh-form-group-for=img] .wh-form__imgedit[disabled]'));
    }
  ]);
