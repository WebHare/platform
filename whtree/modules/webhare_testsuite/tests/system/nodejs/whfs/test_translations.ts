import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { beginWork, commitWork, db, rollbackWork, runInWork } from "@webhare/whdb";
import { getTranslations, openFile, openFileOrFolder, openFolder, planTranslations, setTranslations, translationsMutex, whfsType, type WHFSFolder } from "@webhare/whfs";
import { openWorkflowManager } from "@webhare/whfs/src/workflow";
import { checkTranslations, getParentChain, getSiteLang, getTranslationGroup, getTranslationsAndOwnLanguage } from "@webhare/whfs/src/translations";
import { isQueuedForPublication } from "@webhare/whfs/src/support";
import { generateRandomId, isLikeRandomId } from "@webhare/std";
import { spawnSync } from "node:child_process";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { loadlib } from "@webhare/harescript";
import { createTranslationsTestTree } from "@mod-webhare_testsuite/js/translations";
import { applyTranslationChanges, checkTranslationChanges } from "@mod-publisher/tolliumapps/objectprops/translations";

/** Get the stored translation group of an object ("" if none) */
async function getStoredGroup(id: number): Promise<string> {
  return (await whfsType("platform:web.config").get(id)).translationGroup;
}

/** Store a translation group directly, bypassing setTranslations, to set up special cases */
async function setStoredGroup(id: number, group: string) {
  await whfsType("platform:web.config").set(id, { translationGroup: group }, { isVisibleEdit: false });
}

async function getGroup(id: number) {
  return (await getTranslations(id)).map(({ lang, id: member }) => ({ lang, id: member }));
}

type ModificationInfo = { modified: string; modifiedBy: unknown };

async function getModificationInfo(id: number): Promise<ModificationInfo> {
  const obj = await openFileOrFolder(id);
  return { modified: obj.modified.toString(), modifiedBy: obj.modifiedBy };
}

async function createPage(folder: WHFSFolder, name: string) {
  return await folder.createFile(name, { type: "platform:filetypes.richdocument", title: name, data: null });
}

async function isQueued(id: number) {
  const row = await db<PlatformDB>().selectFrom("system.fs_objects").select("published").where("id", "=", id).executeTakeFirstOrThrow();
  return isQueuedForPublication(row.published);
}

// Verifies that setTranslations maintains the translation groups. The test siteprofile gives pages in the tmp folders
// the site language of their name suffix (eg. 'translations-nl' has site language 'nl')
async function testSetTranslations() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const hsTemp = await test.getTestSiteHSTemp();
  const nl = await createPage(jsTemp, "translations-nl");
  const en = await createPage(jsTemp, "translations-en");
  const de = await createPage(jsTemp, "translations-de");
  const fr = await createPage(jsTemp, "translations-fr");
  const nlFolder = await jsTemp.createFolder("translations-folder-nl");
  const enFolder = await jsTemp.createFolder("translations-folder-en");
  const es = await createPage(hsTemp, "translations-es");
  const siteLangGB = await createPage(jsTemp, "sitelang-en-gb"); //'*-en-gb' gets 'en-GB'
  const siteLangGB2 = await createPage(jsTemp, "sitelang-second-en-gb");
  const siteLangUS = await createPage(jsTemp, "sitelang-en-us"); //the test siteprofile gives it 'en-us', not canonical
  const noLang = await createPage(jsTemp, "translations-nolang");
  await commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: The mutex is required
  await beginWork();
  await test.throws(/platform:whfs.translations/, setTranslations(nl.id, { en: en.id }));
  await rollbackWork();
  await beginWork({ mutex: translationsMutex });

  test.eq([], await getTranslations(nl.id));
  await test.throws(/No such file or folder/, setTranslations(nl.id, { en: 999999999 }));
  await test.throws(/No such file or folder/, setTranslations(999999999, { en: en.id }));
  await test.throws(/No such file or folder/, getTranslations(999999999));

  ////////////////////////////////////////////////////////////////
  // STORY: Invalid arguments
  await test.throws(/can't be the translation for both 'en' and 'de'/, setTranslations(nl.id, { en: en.id, de: en.id }));
  for (const badLang of ["", "EN", "en-us", "en_US"])
    await test.throws(/Invalid language code/, setTranslations(nl.id, { [badLang]: en.id }), `Language code '${badLang}' should be rejected`);
  await test.throws(/is the language of the object itself/, setTranslations(nl.id, { nl: de.id }));
  test.eq([], await getTranslations(nl.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Only objects with a site language can have translations or be one
  await test.throws(/no-site-language/, setTranslations(noLang.id, { en: en.id }));
  await test.throws(/no-site-language/, setTranslations(nl.id, { fr: noLang.id }));

  ////////////////////////////////////////////////////////////////
  // STORY: The site language of a translation must be its language, or a more specific variant of it
  await test.throws(/site language 'en'.*translation for 'fr'.*language-mismatch/, setTranslations(nl.id, { fr: en.id }));
  await test.throws(/language-mismatch/, setTranslations(nl.id, { "en-GB": en.id }), "An 'en' page can't be the 'en-GB' version");
  await test.throws(/site language 'en-GB'.*already has/, setTranslations(nl.id, { en: siteLangGB.id, "en-GB": siteLangGB2.id }), "Two objects can't have the same site language");
  test.eq([], await getTranslations(nl.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Files only have files as translations, folders only folders
  await test.throws(/is a folder, so it can't be the translation of a file/, setTranslations(nl.id, { en: enFolder.id }));
  await test.throws(/is a file, so it can't be the translation of a folder/, setTranslations(nlFolder.id, { en: en.id }));
  test.eqPartial({ problems: [{ code: "invalid-argument", lang: "en", id: enFolder.id }] }, await planTranslations(nl.id, { en: enFolder.id, de: de.id }));
  test.eq([], await getTranslations(nl.id));
  test.assert(await setTranslations(nlFolder.id, { en: enFolder.id }));
  test.eq([{ lang: "en", id: enFolder.id }], await getGroup(nlFolder.id));
  await test.throws(/is a folder/, setTranslations(de.id, { nl: nlFolder.id }), "A file can't join a group of folders");

  ////////////////////////////////////////////////////////////////
  // STORY: Start a group across sites. A link to the object itself is ignored
  const group = await setTranslations(nl.id, { nl: nl.id, en: en.id, es: es.id });
  test.assert(group && isLikeRandomId(group));
  test.eq(group, await getStoredGroup(nl.id));
  test.eq(group, await getStoredGroup(en.id));
  test.eq([{ lang: "en", id: en.id, link: en.link, isFallback: false }, { lang: "es", id: es.id, link: es.link, isFallback: false }], await getTranslations(nl.id));
  test.eq([{ lang: "es", id: es.id }, { lang: "nl", id: nl.id }], await getGroup(en.id));
  test.eq({ group, ownLang: "nl", members: [{ id: en.id, lang: "en", path: en.whfsPath }, { id: es.id, lang: "es", path: es.whfsPath }, { id: nl.id, lang: "nl", path: nl.whfsPath }], duplicates: [] }, await getTranslationGroup(nl.id));
  test.eq(group, await setTranslations(nl.id, { en: en.id, es: es.id }), "Nothing changes");
  await commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: Joining a group only changes the object itself, visibly
  const beforeJoin = new Map<number, ModificationInfo>();
  for (const obj of [nl, en, es])
    beforeJoin.set(obj.id, await getModificationInfo(obj.id));
  await test.sleep(5);
  await beginWork({ mutex: translationsMutex });
  test.eqPartial({ problems: [], join: [{ id: de.id }], leave: [] }, await planTranslations(de.id, { en: en.id, es: es.id, nl: nl.id }));
  test.eq(group, await setTranslations(de.id, { en: en.id, es: es.id, nl: nl.id }));
  await commitWork();
  for (const obj of [nl, en, es])
    test.eq(beforeJoin.get(obj.id)!, await getModificationInfo(obj.id), `#${obj.id} '${obj.name}' should not be modified`);
  await beginWork({ mutex: translationsMutex });
  test.eq([{ lang: "de", id: de.id }, { lang: "en", id: en.id }, { lang: "es", id: es.id }], await getGroup(nl.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Objects without a group join ours, members we leave out leave the group
  test.eqPartial({ problems: [], join: [{ id: fr.id }], leave: [{ id: de.id }, { id: es.id }] }, await planTranslations(nl.id, { en: en.id, fr: fr.id }));
  test.eq(group, await setTranslations(nl.id, { en: en.id, fr: fr.id }));
  test.eq([{ lang: "en", id: en.id }, { lang: "fr", id: fr.id }], await getGroup(nl.id));
  test.eq("", await getStoredGroup(de.id));
  test.eq([], await getGroup(de.id));

  ////////////////////////////////////////////////////////////////
  // STORY: An 'en-GB' page can be the 'en' version. A site language that isn't in its canonical casing is normalised
  test.eqPartial({ join: [{ id: de.id, lang: "de" }, { id: siteLangGB.id, lang: "en-GB" }] }, await planTranslations(de.id, { en: siteLangGB.id }), "join reports the site language too");
  await setTranslations(de.id, { en: siteLangGB.id });
  test.eq([{ lang: "en-GB", id: siteLangGB.id }], await getGroup(de.id), "Its language is its site language");
  test.eq("en-US", await getSiteLang(siteLangUS.id));
  await setTranslations(de.id, { en: siteLangUS.id });
  test.eq([{ lang: "en-US", id: siteLangUS.id }], await getGroup(de.id));
  test.eq([], await getGroup(siteLangGB.id), "siteLangGB left the group");

  ////////////////////////////////////////////////////////////////
  // STORY: Switching to another group: the object joins the group of its translations, its old group stays together
  const deGroup = await getStoredGroup(de.id);
  test.eqPartial({ problems: [], join: [{ id: nl.id }], leave: [] }, await planTranslations(nl.id, { de: de.id, "en-US": siteLangUS.id }));
  test.eq(deGroup, await setTranslations(nl.id, { de: de.id, "en-US": siteLangUS.id }));
  test.eq([{ lang: "de", id: de.id }, { lang: "en-US", id: siteLangUS.id }], await getGroup(nl.id));
  test.eq([{ lang: "fr", id: fr.id }], await getGroup(en.id), "The old group stays together");

  ////////////////////////////////////////////////////////////////
  // STORY: Translations from different groups can't be combined
  test.eqPartial({ problems: [{ code: "in-other-group" }] }, await planTranslations(es.id, { de: de.id, fr: fr.id }));
  await test.throws(/in-other-group/, setTranslations(es.id, { de: de.id, fr: fr.id }));

  ////////////////////////////////////////////////////////////////
  // STORY: Joining a group that has a member in our own language takes that member out
  const nl2 = await createPage(jsTemp, "translations-second-nl");
  test.eqPartial({ problems: [], join: [{ id: nl2.id }], leave: [{ id: nl.id }] }, await planTranslations(nl2.id, { de: de.id, "en-US": siteLangUS.id }));
  await setTranslations(nl2.id, { de: de.id, "en-US": siteLangUS.id });
  test.eq([{ lang: "en-US", id: siteLangUS.id }, { lang: "nl", id: nl2.id }], await getGroup(de.id));
  test.eq("", await getStoredGroup(nl.id));

  ////////////////////////////////////////////////////////////////
  // STORY: No links: leave the group, the others stay together
  test.eqPartial({ join: [], leave: [{ id: nl2.id }] }, await planTranslations(nl2.id, {}));
  test.eq(null, await setTranslations(nl2.id, {}));
  test.eq([{ lang: "en-US", id: siteLangUS.id }], await getGroup(de.id));
  test.eq(null, await setTranslations(noLang.id, {}), "Leaving works without a site language too");

  ////////////////////////////////////////////////////////////////
  // STORY: Checking a new object, with the language it will have
  test.eqPartial({ problems: [], join: [{ id: 0, lang: "it" }], leave: [] }, await planTranslations(0, { de: de.id, "en-US": siteLangUS.id }, { ownLang: "it", isFolder: false }));
  test.eqPartial({ problems: [{ code: "no-site-language" }] }, await planTranslations(0, { de: de.id }, { isFolder: false }));
  test.eqPartial({ problems: [{ code: "invalid-argument", id: de.id }] }, await planTranslations(0, { de: de.id }, { ownLang: "it", isFolder: true }), "A new folder can't link to a file");
  await test.throws(/isFolder/, planTranslations(0, { de: de.id }, { ownLang: "it" }));
  await commitWork();
}

// Verifies the oldest member wins if a group has more than one member with the same language
async function testDuplicates() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const a = await createPage(jsTemp, "duplicates-a-nl");
  const b = await createPage(jsTemp, "duplicates-b-en");
  const group = (await setTranslations(a.id, { en: b.id }))!;
  const c = await createPage(jsTemp, "duplicates-c-en");
  await setStoredGroup(c.id, group); //eg. c was moved into a place with site language 'en'

  test.eq([{ lang: "en", id: b.id }], await getGroup(a.id), "b is older than c");
  test.eq([{ lang: "nl", id: a.id }], await getGroup(c.id));
  test.eqPartial({ members: [{ id: b.id }, { id: a.id }], duplicates: [{ id: c.id, lang: "en" }] }, await getTranslationGroup(a.id));

  //Older by creation date, even if the id is higher
  await db<PlatformDB>().updateTable("system.fs_objects").set({ creationdate: new Date(Date.now() - 86400_000) }).where("id", "=", c.id).execute();
  test.eq([{ lang: "en", id: c.id }], await getGroup(a.id), "c is older now");

  ////////////////////////////////////////////////////////////////
  // STORY: Setting the translations resolves it: the duplicate leaves
  test.eqPartial({ leave: [{ id: b.id }] }, await planTranslations(a.id, { en: c.id }));
  await setTranslations(a.id, { en: c.id });
  test.eq("", await getStoredGroup(b.id));
  test.eqPartial({ duplicates: [] }, await getTranslationGroup(a.id));
  await commitWork();
}

// Verifies that objects in the recycle bin and snapshots aren't members of a group
async function testRecycledAndSnapshots() {
  await beginWork({ mutex: translationsMutex });
  const hsTemp = await test.getTestSiteHSTemp();
  const x = await createPage(hsTemp, "snapshot-x-nl");
  const y = await createPage(hsTemp, "snapshot-y-en");
  const z = await createPage(hsTemp, "snapshot-z-de");
  const group = (await setTranslations(x.id, { en: y.id, de: z.id }))!;

  ////////////////////////////////////////////////////////////////
  // STORY: A recycled member isn't a translation, but keeps its group
  await (await openFile(z.id)).recycle();
  test.eq([{ lang: "en", id: y.id }], await getGroup(x.id));
  test.eq([], await getTranslations(z.id));
  test.eq(group, await getStoredGroup(z.id));
  test.eqPartial({ problems: [{ code: "object-not-found", id: z.id }] }, await planTranslations(x.id, { en: y.id, de: z.id }), "It can't be linked");
  await test.throws(/No such file or folder/, setTranslations(z.id, { en: y.id }));
  test.eqPartial({ join: [], leave: [] }, await planTranslations(x.id, { en: y.id }), "Leaving it out doesn't change it");
  await commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: Restoring a member makes it a member again, unless its group got another page in its language meanwhile
  const restoreWHFSObjects = loadlib("mod::publisher/lib/internal/actions.whlib").RestoreWHFSObjects;
  const w = await runInWork(() => createPage(hsTemp, "snapshot-w-fr"));
  await runInWork(async () => {
    await setTranslations(x.id, { en: y.id, fr: w.id });
    await (await openFile(w.id)).recycle();
  }, { mutex: translationsMutex });
  await runInWork(() => restoreWHFSObjects([w.id]));
  test.eq([{ lang: "en", id: y.id }, { lang: "fr", id: w.id }], await getGroup(x.id));

  const z2 = await runInWork(() => createPage(hsTemp, "snapshot-z2-de"));
  await runInWork(() => setTranslations(x.id, { en: y.id, fr: w.id, de: z2.id }), { mutex: translationsMutex });
  await runInWork(() => restoreWHFSObjects([z.id]));
  test.eq("", await getStoredGroup(z.id), "z leaves the group: z2 is its 'de' version now");
  test.eq([{ lang: "de", id: z2.id }, { lang: "en", id: y.id }, { lang: "fr", id: w.id }], await getGroup(x.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Restoring a folder does the same for the objects inside it
  const { folder, v, inFolderDE, inFolderIT } = await runInWork(async () => {
    const newFolder = await hsTemp.createFolder("snapshot-folder-de");
    return { folder: newFolder, v: await createPage(hsTemp, "snapshot-v-nl"), inFolderDE: await createPage(newFolder, "snapshot-de"), inFolderIT: await createPage(newFolder, "snapshot-it") };
  });
  await runInWork(async () => {
    await setTranslations(v.id, { de: inFolderDE.id, it: inFolderIT.id });
    await folder.recycle();
  }, { mutex: translationsMutex });
  const v2 = await runInWork(() => createPage(hsTemp, "snapshot-v2-de"));
  await runInWork(() => setTranslations(v.id, { de: v2.id }), { mutex: translationsMutex });
  await runInWork(() => restoreWHFSObjects([folder.id]));
  test.eq("", await getStoredGroup(inFolderDE.id), "inFolderDE leaves the group: v2 is its 'de' version now");
  test.eq([{ lang: "de", id: v2.id }, { lang: "it", id: inFolderIT.id }], await getGroup(v.id), "inFolderIT is a member again");
  await beginWork({ mutex: translationsMutex });

  ////////////////////////////////////////////////////////////////
  // STORY: Snapshots have a copy of the group, but aren't language versions
  const workflow = await openWorkflowManager(x.id, { workflowTypes: ["webhare_testsuite:global.type_clone_ondraft"], assumeWriteAccess: true });
  await workflow.set("webhare_testsuite:global.type_clone_ondraft", { onDraftString: "Updated" });
  await workflow.save({ finalize: true });
  const snapshots = (await (await openFile(x.id)).listHistory()).map(entry => entry.snapshot).filter(snapshot => snapshot !== null);
  test.assert(snapshots.length, "Expected a snapshot of x");
  for (const snapshot of snapshots) {
    test.eq(group, await getStoredGroup(snapshot), "The snapshot has a copy of the group of x");
    test.eq([], await getTranslations(snapshot), "A snapshot isn't a language version");
  }
  test.eq([{ lang: "de", id: z2.id }, { lang: "en", id: y.id }, { lang: "fr", id: w.id }], await getGroup(x.id), "The snapshots aren't members");
  await commitWork();
}

async function testRepublishMembers() {
  await beginWork();
  const jsTemp = await test.getTestSiteJSTemp();
  const createPublishedPage = (folder: WHFSFolder, name: string) => folder.createFile(name, { type: "platform:filetypes.richdocument", title: name, data: null, publish: true });
  const [a, b, c] = [await createPublishedPage(jsTemp, "republish-a-en"), await createPublishedPage(jsTemp, "republish-b-nl"), await createPublishedPage(jsTemp, "republish-c-fr")];
  const [folderA, folderB] = [await jsTemp.createFolder("republish-folder-a-en"), await jsTemp.createFolder("republish-folder-b-nl")];
  const [indexA, indexB] = [await createPublishedPage(folderA, "index"), await createPublishedPage(folderB, "index")];
  await folderA.update({ indexDoc: indexA.id });
  await folderB.update({ indexDoc: indexB.id });
  await commitWork();
  await test.waitForPublishCompletion(jsTemp.id);
  test.eq(false, await isQueued(b.id));
  test.eq(false, await isQueued(indexA.id));
  test.eq(false, await isQueued(indexB.id));

  await beginWork({ mutex: translationsMutex });
  await setTranslations(a.id, { nl: b.id });
  test.eq(true, await isQueued(b.id), "The other page is republished");
  const unpublished = await createPage(jsTemp, "republish-unpublished-de");
  await setTranslations(a.id, { nl: b.id, de: unpublished.id });
  test.assert(b.link);
  test.eq([{ lang: "de", id: unpublished.id, link: null }, { lang: "nl", id: b.id, link: b.link }],
    (await getTranslations(a.id)).map(({ lang, id, link }) => ({ lang, id, link })), "An unpublished page has no link");
  await setTranslations(folderA.id, { nl: folderB.id });
  test.eq(true, await isQueued(indexB.id), "The index of the other folder is republished");
  test.eq(true, await isQueued(indexA.id), "The index of the folder itself is republished too");
  await commitWork();
  await test.waitForPublishCompletion(jsTemp.id);

  ////////////////////////////////////////////////////////////////
  // STORY: The object itself is republished too if only others leave (or join) its group
  test.eq(false, await isQueued(a.id));
  await beginWork({ mutex: translationsMutex });
  await setTranslations(a.id, { nl: b.id });
  test.eq(true, await isQueued(a.id), "a loses its link to the unpublished page");
  await commitWork();
  await test.waitForPublishCompletion(jsTemp.id);

  ////////////////////////////////////////////////////////////////
  // STORY: Joining a group republishes its members, and leaving one republishes the members left behind
  test.eq(false, await isQueued(b.id));
  await beginWork({ mutex: translationsMutex });
  await setTranslations(c.id, { en: a.id, nl: b.id });
  test.eq(true, await isQueued(b.id), "b gets a link to c");
  await commitWork();
  await test.waitForPublishCompletion(jsTemp.id);
  await beginWork({ mutex: translationsMutex });
  await setTranslations(c.id, {});
  test.eq(true, await isQueued(a.id), "a loses its link to c");
  await commitWork();
  await test.waitForPublishCompletion(jsTemp.id);
}

// Verifies that getTranslations with fallback adds the translations of parent folders for the missing languages.
// See createTranslationsTestTree for the structure
async function testFallback() {
  await beginWork({ mutex: translationsMutex });
  const { enFolder, deFolder, nlFolder, deep, privacy, uwGegevens, untranslated, dutchInEnglish } = await createTranslationsTestTree(await test.getTestSiteJSTemp());

  ////////////////////////////////////////////////////////////////
  // STORY: Without fallback, only the translations of the page itself are returned
  test.eq([{ lang: "nl", id: uwGegevens.id, link: uwGegevens.link, isFallback: false }], await getTranslations(privacy.id));

  ////////////////////////////////////////////////////////////////
  // STORY: With fallback, missing languages are filled in by the closest parent folder with translations
  test.eq([
    { lang: "de", id: deFolder.id, link: deFolder.link, isFallback: true },
    { lang: "nl", id: uwGegevens.id, link: uwGegevens.link, isFallback: false },
  ], await getTranslations(privacy.id, { fallback: true }));
  test.eq([
    { lang: "de", id: deFolder.id, link: deFolder.link, isFallback: true },
    { lang: "nl", id: nlFolder.id, link: nlFolder.link, isFallback: true },
  ], await getTranslations(untranslated.id, { fallback: true }));

  ////////////////////////////////////////////////////////////////
  // STORY: The closest parent folder wins
  const deDeep = await deFolder.createFolder("tief");
  await setTranslations(deep.id, { de: deDeep.id });
  test.eq([
    { lang: "de", id: deDeep.id, link: deDeep.link, isFallback: true },
    { lang: "nl", id: uwGegevens.id, link: uwGegevens.link, isFallback: false },
  ], await getTranslations(privacy.id, { fallback: true }));

  ////////////////////////////////////////////////////////////////
  // STORY: No fallback for the language of the page itself (here: its site language). The parent folder itself is the
  // fallback for its own language
  test.eq([
    { lang: "de", id: deDeep.id, link: deDeep.link, isFallback: true },
    { lang: "en", id: deep.id, link: deep.link, isFallback: true },
  ], await getTranslations(dutchInEnglish.id, { fallback: true }));
  test.eq(["de", "nl"], (await getTranslations(enFolder.id, { fallback: true })).map(translation => translation.lang));
  await commitWork();

  test.eq([deep.id, enFolder.id, ...await getParentChain(enFolder.id)], await getParentChain(privacy.id));
  test.eq([], await getParentChain(999999999));

  ////////////////////////////////////////////////////////////////
  // STORY: Page rendering caches the site languages, until an object or one of its folders is renamed or moved
  const getCachedLangs = async () => (await getTranslationsAndOwnLanguage(privacy.id, { cacheSiteLangs: true })).translations.map(translation => translation.lang);
  test.eq(["nl"], await getCachedLangs());
  await beginWork();
  await (await openFolder(nlFolder.id)).update({ name: "fallback-fr" });
  await commitWork();
  await test.wait(async () => JSON.stringify(await getCachedLangs()) === JSON.stringify(["fr"]));
}

// Verifies that the object properties apply only what they checked (and the user confirmed)
async function testObjectPropsApply() {
  await beginWork();
  const jsTemp = await test.getTestSiteJSTemp();
  const [a, b, c] = [await createPage(jsTemp, "apply-a-nl"), await createPage(jsTemp, "apply-b-en"), await createPage(jsTemp, "apply-c-de")];
  await commitWork();

  const links = [{ lang: "en", id: b.id }];
  const check = await checkTranslationChanges(a.id, links);
  test.eqPartial({ problems: [], joining: [{ id: a.id }, { id: b.id }], leaving: [] }, check);
  const checked = { joining: check.joining.map(obj => obj.id), leaving: check.leaving.map(obj => obj.id) };

  ////////////////////////////////////////////////////////////////
  // STORY: Someone else changes the translations in the meantime: nothing is applied
  await runInWork(() => setTranslations(b.id, { de: c.id }), { mutex: translationsMutex });
  await test.throws(/changed these translations in the meantime/, applyTranslationChanges(a.id, links, { checked }));
  test.eq([], await getGroup(a.id));

  const recheck = await checkTranslationChanges(a.id, links);
  test.eqPartial({ problems: [], joining: [{ id: a.id }], leaving: [{ id: c.id }] }, recheck, "Saving this now takes c out");

  ////////////////////////////////////////////////////////////////
  // STORY: A new object is checked as id 0, which applying maps to the created object
  const newLinks = [{ lang: "en", id: b.id }, { lang: "de", id: c.id }];
  const newCheck = await checkTranslationChanges(0, newLinks, { ownLang: "fr", isFolder: false });
  test.eqPartial({ problems: [], joining: [{ id: 0, lang: "fr" }], leaving: [] }, newCheck);
  const d = await runInWork(() => createPage(jsTemp, "apply-d-fr"));
  await applyTranslationChanges(d.id, newLinks, { checked: { joining: newCheck.joining.map(obj => obj.id), leaving: [] } });
  test.eq([{ lang: "de", id: c.id }, { lang: "en", id: b.id }], await getGroup(d.id));
}

// Verifies that checkTranslations (wh whfs check-translations) reports duplicate languages, splits groups with both
// folders and files and clears unused groups
async function testCheckTranslations() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const [a, b, c, d, e] = [await createPage(jsTemp, "check-a-nl"), await createPage(jsTemp, "check-b-en"), await createPage(jsTemp, "check-c-en"), await createPage(jsTemp, "check-d-nolang"), await createPage(jsTemp, "check-e-de")];
  const group = (await setTranslations(a.id, { en: b.id }))!;
  await setStoredGroup(c.id, group); //c is newer than b, so b is the 'en' translation
  await setStoredGroup(d.id, group);
  const aloneGroup = generateRandomId();
  await setStoredGroup(e.id, aloneGroup);
  //A group with a member in the recycle bin isn't alone (restoring it works), nor is one without a site language left
  const [f, g, h, i] = [await createPage(jsTemp, "check-f-fr"), await createPage(jsTemp, "check-g-it"), await createPage(jsTemp, "check-h-es"), await createPage(jsTemp, "check-i-nolang")];
  const recycledGroup = (await setTranslations(f.id, { it: g.id }))!;
  await (await openFile(g.id)).recycle();
  const halfGroup = generateRandomId();
  await setStoredGroup(h.id, halfGroup);
  await setStoredGroup(i.id, halfGroup);
  //Groups with both folders and files (setTranslations refuses that, but earlier builds of this feature allowed it): two of each, and
  //two folders with one file
  const [j, k, l, m] = [await jsTemp.createFolder("check-folder-j-nl"), await jsTemp.createFolder("check-folder-k-en"), await createPage(jsTemp, "check-l-nl"), await createPage(jsTemp, "check-m-en")];
  const mixedGroup = generateRandomId();
  for (const obj of [j, k, l, m])
    await setStoredGroup(obj.id, mixedGroup);
  const [n, o, p] = [await jsTemp.createFolder("check-folder-n-nl"), await jsTemp.createFolder("check-folder-o-en"), await createPage(jsTemp, "check-p-de")];
  const mixedSingleGroup = generateRandomId();
  for (const obj of [n, o, p])
    await setStoredGroup(obj.id, mixedSingleGroup);
  await commitWork();

  const getOurIssues = async () => (await checkTranslations()).filter(issue => [group, aloneGroup, recycledGroup, halfGroup, mixedGroup, mixedSingleGroup].includes(issue.group)).sort((x, y) => x.type.localeCompare(y.type) || x.ids[0] - y.ids[0]);
  test.eqPartial([
    { type: "alone", group: aloneGroup, ids: [e.id], fixed: false },
    { type: "alone", group: halfGroup, ids: [h.id], fixed: false },
    { type: "duplicateLang", group, lang: "en", kept: b.id, ids: [c.id], fixed: false },
    { type: "mixedKinds", group: mixedGroup, ids: [l.id, m.id], fixed: false },
    { type: "mixedKinds", group: mixedSingleGroup, ids: [p.id], fixed: false },
    { type: "noSiteLang", group, ids: [d.id], fixed: false },
    { type: "noSiteLang", group: halfGroup, ids: [i.id], fixed: false },
  ], await getOurIssues());

  ////////////////////////////////////////////////////////////////
  // STORY: The CLI reports a duplicate language on stderr and fails
  const cli = spawnSync("wh", ["whfs", "check-translations"], { shell: false, encoding: "utf-8" });
  test.eq(1, cli.status);
  test.eq(new RegExp(`'${group}' has more than one member with language 'en': #${b.id} '.*check-b-en' is used, ignored: #${c.id}`), cli.stderr);
  test.eq(new RegExp(`Unused translation group '${aloneGroup}' of #${e.id}`), cli.stdout);
  test.eq(new RegExp(`'${mixedGroup}' has both folders and files.*#${l.id} '.*check-l-nl', #${m.id}`), cli.stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: Fixing clears the unused groups, but leaves the duplicate for someone to decide
  await beginWork();
  await test.throws(/platform:whfs.translations/, checkTranslations({ fix: true }));
  await rollbackWork();
  const fixed = await runInWork(() => checkTranslations({ fix: true }), { mutex: translationsMutex });
  test.eq("", await getStoredGroup(d.id));
  test.eq("", await getStoredGroup(e.id));
  test.eq("", await getStoredGroup(h.id));
  test.eq("", await getStoredGroup(i.id));
  test.eq(group, await getStoredGroup(c.id));
  test.eq(recycledGroup, await getStoredGroup(f.id));
  test.eqPartial([{ type: "duplicateLang", ids: [c.id] }], await getOurIssues());

  ////////////////////////////////////////////////////////////////
  // STORY: Fixing splits the groups with both folders and files: the folders keep it, the files get their own group
  const newGroup = await getStoredGroup(l.id);
  test.assert(isLikeRandomId(newGroup) && newGroup !== mixedGroup);
  test.eqPartial([{ type: "mixedKinds", newGroup, ids: [l.id, m.id], fixed: true }], fixed.filter(issue => issue.group === mixedGroup));
  test.eq([{ lang: "en", id: k.id }], await getGroup(j.id));
  test.eq([{ lang: "en", id: m.id }], await getGroup(l.id));
  test.eq([{ lang: "en", id: o.id }], await getGroup(n.id));
  test.eq("", await getStoredGroup(p.id), "A single file gets no group");
  test.eq([], await getGroup(p.id));

  await runInWork(() => setTranslations(a.id, { en: b.id }), { mutex: translationsMutex });
  test.eq([], await getOurIssues(), "Setting the translations takes c out");
}

test.runTests([
  test.resetWTS,
  testSetTranslations,
  testDuplicates,
  testRecycledAndSnapshots,
  testRepublishMembers,
  testFallback,
  testObjectPropsApply,
  testCheckTranslations,
]);
