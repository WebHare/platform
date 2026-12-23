import { prepareUpload } from '@webhare/test-frontend';
import * as test from '@mod-system/js/wh/testframework';
import { getFormData, type FormFileValue } from '@webhare/forms';
import { getFormService } from '@webhare/forms/src/formservice';

function getUploadField() { //get the replament field, not the original input
  return test.qR('#rtdtest-file').shadowRoot!;
}
function getUploadField2() { //get the replament field, not the original input
  return test.qR('#rtdtest-file2').shadowRoot!;
}

interface RTDForm {
  file: FormFileValue[];
  file2: FormFileValue[];
  files: FormFileValue[];
  img: FormFileValue[];
  imgs: FormFileValue[];
}

/** Set the limits on uploads and wait until the server applies them to a field of the current page
 * @param limits - The limits, omit them for the defaults
 * @param field - Where a file would be in the form's value
 * @param refused - The refusal we expect for a file of 2 MB, null if it should be accepted */
async function setUploadLimits(limits: { reservegb?: number; maxfilesize?: number }, field: string, refused: string | null) {
  await test.invoke('mod::webhare_testsuite/lib/internal/testsite.whlib#SetUploadLimits', limits);
  const target = { target: test.qR<HTMLElement>('form[data-wh-form-target]').dataset.whFormTarget!, url: test.getWin().location.pathname.substring(1), field };
  await test.wait(async () => {
    const response = await getFormService().requestUpload(target, { files: [{ name: "limit.bin", size: 2 * 1024 * 1024, type: "application/octet-stream" }] });
    return ("refused" in response ? response.refused : null) === refused;
  });
}

/** Submit the form, which should fail because of an upload
 * @returns The message at the field and the detail of the wh:form-failed event */
async function submitWithFailingUpload(fieldName: string) {
  const form = test.qR<HTMLFormElement>('form[data-wh-form-target]');
  const events: Array<{ type: string; errors: unknown }> = [];
  const listener = (evt: Event) => void events.push({ type: evt.type, errors: (evt as CustomEvent<{ errors: unknown }>).detail.errors });
  for (const type of ["wh:form-failed", "wh:form-exception", "wh:form-submitted"])
    form.addEventListener(type, listener);

  test.click(test.qR(form, '[type=submit]'));
  await test.waitForUI();

  for (const type of ["wh:form-failed", "wh:form-exception", "wh:form-submitted"])
    form.removeEventListener(type, listener);

  const group = test.qR(form, `[name="${fieldName}"]`).closest<HTMLElement>(".wh-form__fieldgroup")!;
  test.assert(group.classList.contains('wh-form__fieldgroup--error'), 'field should be in error');
  return { message: test.qR(group, ".wh-form__error").textContent, events };
}

test.runTests(
  [
    async function () {
      await test.invoke('mod::webhare_testsuite/lib/internal/testsite.whlib#SnoozeRateLimits');
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&mode=writeonly'); //writeonly: dont read any existing state on first render, or earlier tests will interfere
    },
    'Set file',
    async function () {
      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/mytestfile.txt']);
      test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();
    },
    {
      test: async function () {
        const filenameinput = test.qR(getUploadField(), '.file__name');
        test.eq('mytestfile.txt', filenameinput.value, 'should be a file present');
        test.assert(test.canClick(test.qR(getUploadField(), '.file__deletebutton')), 'no delete button');

        //form field API
        const formdata = getFormData<RTDForm>(test.qR('#rtdform'));
        test.eq('mytestfile.txt', formdata.file[0].fileName);
        test.eq('This is a test.\n', await formdata.file[0].file?.text());

        test.click('#submitbutton');
        await test.waitForUI();
      }
    },
    {
      test: function () {
        const serverreponse = JSON.parse(test.qR('#rtdformresponse').textContent!);
        test.eq('.txt', serverreponse.file.extension);
        test.eq('text/plain', serverreponse.file.mimetype);
      }
    },
    {
      name: 'Verify reloaded file',
      test: async function () {
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte');
        const filenameinput = test.qR(getUploadField(), '.file__name');
        test.eq('mytestfile.txt', filenameinput.value, 'should be a file present');
        //save loaded image again
        test.click('#submitbutton');
        await test.waitForUI();
      }
    },
    {
      name: 'Verify re-reloaded file',
      test: async function () {
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte');
        const filenameinput = test.qR(getUploadField(), '.file__name');
        test.eq('mytestfile.txt', filenameinput.value, 'should be a file present');

        await test.waitForTransitionToTrue({
          test: () => !test.qS(getUploadField(), '.file:not(.file--placeholder) .file__name'),
          run: () => test.click(test.qR(getUploadField(), '.file__deletebutton'))
        }, 'should be no more file present after delete');
        test.assert(!test.qS(getUploadField(), '.file__deletebutton'), 'delete button still present');
      }
    },

    "test limited allowed types",
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&accept=image/gif,image/jpeg');
      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/mytestfile.txt']);
      test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      const filegroup = test.qR('#rtdtest-file').closest('.wh-form__fieldgroup')!;
      test.assert(filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be in error');
      test.eq("Dit bestandstype is niet toegestaan", test.qR(filegroup, ".wh-form__error").textContent);

      //uploading proper file should fix it
      prepareUpload(['/tests/flipped_and_180.jpg']);

      test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      test.assert(!filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be ok!');
    },

    "test limited allowed types with custom error",
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&accept=image/gif,image/jpeg&accepterror=snap+ik+niet');
      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/mytestfile.txt']);
      test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      const filegroup = test.qR('#rtdtest-file').closest('.wh-form__fieldgroup');
      test.assert(filegroup?.classList.contains('wh-form__fieldgroup--error'), 'field should be in error');
      test.eq("snap ik niet", test.qR(filegroup!, ".wh-form__error").textContent);
    },

    "test maximum file size",
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&maxfilesize=1');
      prepareUpload([new File([new Uint8Array(1024 * 1024 + 1)], "toolarge.bin", { type: "application/octet-stream" })]);
      test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      const filegroup = test.qR('#rtdtest-file').closest('.wh-form__fieldgroup')!;
      test.assert(filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be in error');
      test.eq("Dit bestand is te groot, maximaal 1 MB is toegestaan", test.qR(filegroup, ".wh-form__error").textContent);
      test.assert(!test.qS(getUploadField(), '.file:not(.file--placeholder) .file__name'), 'the file should not have been added');

      //a file of exactly the limit is fine
      prepareUpload([new File([new Uint8Array(1024 * 1024)], "justright.bin", { type: "application/octet-stream" })]);
      test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      test.assert(!filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be ok!');
      test.eq('justright.bin', test.qR(getUploadField(), '.file__name').value);

      test.click('#submitbutton');
      await test.waitForUI();
      test.eq('justright.bin', JSON.parse(test.qR('#rtdformresponse').textContent!).file.filename);
    },

    "explain why the server refuses an upload",
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&mode=writeonly');
      prepareUpload([new File([new Uint8Array(1024 * 1024 + 1)], "refused.bin", { type: "application/octet-stream" })]);
      test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      try {
        //No disk has this much space, so the server has no space left for uploads
        await setUploadLimits({ reservegb: 1_000_000 }, "file.0.file", "disk-space");
        const message = "We kunnen op dit moment geen bestanden ontvangen. Probeer het later opnieuw.";
        test.eq({
          message,
          events: [{ type: "wh:form-failed", errors: [{ name: "file", message, metadata: { code: "disk-space" } }] }]
        }, await submitWithFailingUpload("file"));

        //The message should remain when the visitor moves on to another field
        test.qR(test.qR('form[data-wh-form-target]'), '#submitbutton').focus();
        await test.waitForUI();
        test.eq(message, test.qR('[data-wh-form-group-for=file] .wh-form__error').textContent);
        test.assert(test.qR('[data-wh-form-group-for=file]').classList.contains('wh-form__fieldgroup--error'));

        //The limit was lowered after the page was loaded
        await setUploadLimits({ maxfilesize: 1 }, "file.0.file", "file-too-large");
        test.eq("Dit bestand is te groot, maximaal 1 MB is toegestaan", (await submitWithFailingUpload("file")).message);
      } finally {
        await setUploadLimits({}, "file.0.file", null);
      }
    },

    "explain an upload that fails",
    async function () { //still the same page and file
      const win = test.getWin() as Window & typeof globalThis;

      //We can't control how much space is left, so simulate the server's answer
      const originalFetch = win.fetch;
      win.fetch = async (...args) => String(args[1]?.body).includes('"requestUpload"')
        ? win.Response.json({ id: JSON.parse(String(args[1]?.body)).id, error: null, result: { refused: "upload-too-large" } })
        : await originalFetch.apply(win, args);
      try {
        test.eq("Deze upload is te groot om op dit moment te ontvangen. Probeer een kleiner bestand.", (await submitWithFailingUpload("file")).message);
      } finally {
        win.fetch = originalFetch;
      }

      //The server accepts the upload, but not its data
      const originalXHR = win.XMLHttpRequest;
      try {
        win.XMLHttpRequest = class extends originalXHR { get status() { return 507; } };
        test.eq("We kunnen op dit moment geen bestanden ontvangen. Probeer het later opnieuw.", (await submitWithFailingUpload("file")).message);
        win.XMLHttpRequest = class extends originalXHR { get status() { return 400; } };
        test.eq("Het bestand kon niet geüpload worden. Probeer het opnieuw.", (await submitWithFailingUpload("file")).message);
      } finally {
        win.XMLHttpRequest = originalXHR;
      }

      //None of these errors should prevent submitting the form again, without changing the field
      test.click('#submitbutton');
      await test.waitForUI();
      test.assert(!test.qR('[data-wh-form-group-for=file]').classList.contains('wh-form__fieldgroup--error'), 'field should be ok!');
      test.eq('refused.bin', JSON.parse(test.qR('#rtdformresponse').textContent!).file.filename);
    },

    "explain a refused upload in an array row",
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?array=1');
      test.fill("input[name=text]", "not array");

      //Remove the first row, so the position of the other rows no longer matches the number in the names of their fields
      const addButton = "[data-wh-form-group-for=contacts] .wh-form__arrayadd";
      test.click(addButton);
      test.click(addButton);
      test.click(test.qSA(".wh-form__arraydelete")[0]);
      test.click(addButton);
      const rows = test.qSA(".wh-form__arrayrow");
      test.eq(2, rows.length);
      for (const row of rows)
        test.fill(test.qR(row, "input[type=text]"), "array name");

      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/mytestfile.txt']);
      test.click(test.qR(test.qR(rows[1], "wh-fileedit").shadowRoot!, '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      try {
        await setUploadLimits({ reservegb: 1_000_000 }, "contacts.0.upload.0.file", "disk-space");
        const { message, events } = await submitWithFailingUpload("contacts.2.upload");
        test.eq("We kunnen op dit moment geen bestanden ontvangen. Probeer het later opnieuw.", message);
        test.eqPartial([{ type: "wh:form-failed", errors: [{ name: "contacts.2.upload" }] }], events);
        test.eq(1, test.qSA(".wh-form__fieldgroup--error").length, "only that field should be in error");
      } finally {
        await setUploadLimits({}, "contacts.0.upload.0.file", null);
      }

      test.click("button[type=submit]");
      await test.waitForUI();
      test.eq("mytestfile.txt", JSON.parse(test.qR("#dynamicformsubmitresponse").textContent!).value.contacts[1].upload.filename);
    },

    {
      name: 'Test validation button',
      test: async function () {
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&filerequired=1');
        test.click('.validatebutton');
        await test.waitForUI();

        const filegroup = test.qR('#rtdtest-file').closest('.wh-form__fieldgroup')!;
        test.assert(filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be in error');

        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/mytestfile.txt']);
        test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
        await test.waitForUI();

        test.assert(!filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be out of error');
      }
    },
    {
      name: 'Test error handling',
      test: async function () {
        await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&filerequired=1');
        test.click('#submitbutton');
        await test.waitForUI();

        const filegroup = test.qR('#rtdtest-file').closest('.wh-form__fieldgroup')!;
        test.assert(filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be in error');

        //upload an image
        prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/mytestfile.txt']);
        test.click(test.qR(getUploadField(), '.wh-form__uploadfieldselect'));
        await test.waitForUI();

        test.assert(!filegroup.classList.contains('wh-form__fieldgroup--error'), 'field should be out of error');
      }
    },

    //Removed 'Test disable (for all fields, not just upload)' -- too much white box and not adding much now that required/disabled are not mapped to separate data-wh-form- attributes

    "Test uploading file through initially invisible field",
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1');

      test.click('#rtdtest-showfile2');
      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/mytestfile.txt']);
      test.click(test.qR(getUploadField2(), '.wh-form__uploadfieldselect'));
      await test.waitForUI();

      test.click('#submitbutton');
      await test.waitForUI();

      const serverreponse = JSON.parse(test.qR('#rtdformresponse').textContent!);
      test.eq('text/plain', serverreponse.file2.mimetype);
      test.eq('mytestfile.txt', serverreponse.file2.filename);
    },

    'Test multi file',
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&mode=writeonly'); //drop stored data
      const filesCompRoot = test.qR('#rtdtest-files').shadowRoot!;
      prepareUpload(['/tollium_todd.res/webhare_testsuite/tollium/portrait_8.jpg']);
      test.qR(filesCompRoot, '.file--placeholder').click();
      await test.waitForUI();

      prepareUpload(["/tollium_todd.res/webhare_testsuite/tollium/landscape_4.jpg"]);
      test.qR(filesCompRoot, '.file--placeholder').click();
      await test.waitForUI();

      const formdata = getFormData<RTDForm>(test.qR('#rtdform'));
      test.eqPartial({
        files: [{ fileName: "portrait_8.jpg" }, { fileName: "landscape_4.jpg" },]
      }, formdata);

      test.click('#submitbutton');
      await test.waitForUI();

      {
        const serverreponse = JSON.parse(test.qR('#rtdformresponse').textContent || '');
        test.eqPartial({
          files: [{ filename: "portrait_8.jpg" }, { filename: "landscape_4.jpg" },]
        }, serverreponse);
      }
    },


    'Initially disabled upload',
    async function () {
      await test.load(test.getTestSiteRoot() + 'testpages/formtest/?rtd=1&store=testrte&disabled=1');
      test.assert(test.qR('[data-wh-form-group-for=file] wh-fileedit').disabled);
    }
  ]);
