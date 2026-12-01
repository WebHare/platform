import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { beginWork, commitWork, db, rollbackWork } from "@webhare/whdb";
import { getTranslations, openFile, openFileOrFolder, repairTranslations, translationsMutex, updateTranslations, whfsType, type TranslationRef, type WHFSFolder } from "@webhare/whfs";
import { openWorkflowManager } from "@webhare/whfs/src/workflow";
import { findTranslationsToRepair } from "@webhare/whfs/src/translations";
import { isQueuedForPublication } from "@webhare/whfs/src/support";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { spawnSync } from "node:child_process";
import { applyTranslationChanges, checkTranslationChanges, getTranslationsEditState } from "@mod-publisher/tolliumapps/objectprops/translations";

/** Get the stored (raw) list of translations of an object */
async function getStored(id: number): Promise<Array<{ lang: string; link: number | null }>> {
  return (await whfsType("platform:web.config").get(id)).alternateLanguages;
}

/** Store a list of translations directly, bypassing updateTranslations, to set up broken data */
async function setStored(id: number, refs: TranslationRef[]) {
  await whfsType("platform:web.config").set(id, { alternateLanguages: refs.map(ref => ({ lang: ref.lang, link: ref.id })) });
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

// Verifies that updateTranslations keeps all members of a group linked to each other
async function testUpdateTranslations() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const hsTemp = await test.getTestSiteHSTemp();
  const nl = await createPage(jsTemp, "translations-nl");
  const en = await createPage(jsTemp, "translations-en");
  const de = await createPage(jsTemp, "translations-de");
  const de2 = await createPage(jsTemp, "translations-de2");
  const fr = await jsTemp.createFolder("translations-fr");
  const es = await createPage(hsTemp, "translations-es");
  const other1 = await createPage(jsTemp, "translations-other1");
  const other2 = await createPage(jsTemp, "translations-other2");
  const other3 = await createPage(jsTemp, "translations-other3");
  const siteLangNL = await createPage(jsTemp, "sitelang-nl"); //the testsite siteprofile gives '*-nl*' the site language 'nl'
  const siteLangDE = await createPage(jsTemp, "sitelang-de");

  await commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: The mutex is required
  await beginWork();
  await test.throws(/platform:whfs.translations/, updateTranslations(nl.id, { nl: nl.id, en: en.id }));
  await rollbackWork();
  await beginWork({ mutex: translationsMutex });

  ////////////////////////////////////////////////////////////////
  // STORY: Starting a group requires the language of the page itself, if its site has no language
  test.eq([], await getTranslations(nl.id));
  await test.throws(/language of #\d+ is unknown/, updateTranslations(en.id, { nl: nl.id }));
  await test.throws(/No such file or folder/, updateTranslations(nl.id, { nl: nl.id, en: 999999999 }));
  await test.throws(/No such file or folder/, getTranslations(999999999));

  ////////////////////////////////////////////////////////////////
  // STORY: Without the language of the page itself, its site language is used
  await updateTranslations(siteLangNL.id, { de: siteLangDE.id });
  test.eq([{ lang: "nl", id: siteLangNL.id }], await getGroup(siteLangDE.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Language codes must be BCP 47 language tags in their canonical casing
  for (const badLang of ["", " en", "EN", "en-us", "en_US"])
    await test.throws(/Invalid language code/, updateTranslations(nl.id, { nl: nl.id, [badLang]: en.id }), `Language code '${badLang}' should be rejected`);

  ////////////////////////////////////////////////////////////////
  // STORY: Start a group, and add files and folders across sites. Every member links to all others
  await updateTranslations(nl.id, { nl: nl.id, en: en.id });
  test.eq([{ lang: "en", id: en.id, link: en.link, isFallback: false }], await getTranslations(nl.id));
  test.eq([{ lang: "nl", id: nl.id }], await getGroup(en.id));
  test.eq([{ lang: "nl", link: nl.id }], await getStored(en.id), "A page doesn't store itself");
  await commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: Only the page being changed is updated visibly, syncing the others is silent
  const beforeSync = new Map<number, ModificationInfo>();
  for (const obj of [nl, en, de, fr, es])
    beforeSync.set(obj.id, await getModificationInfo(obj.id));
  await test.sleep(5);
  await beginWork({ mutex: translationsMutex });
  await updateTranslations(en.id, { de: de.id, fr: fr.id, es: es.id });
  await commitWork();
  for (const obj of [nl, de, fr, es])
    test.eq(beforeSync.get(obj.id)!, await getModificationInfo(obj.id), `#${obj.id} '${obj.name}' should not be visibly modified`);
  test.assert((await getModificationInfo(en.id)).modified !== beforeSync.get(en.id)!.modified, "The page being changed is visibly modified");
  await beginWork({ mutex: translationsMutex });

  test.eq([{ lang: "de", id: de.id }, { lang: "en", id: en.id }, { lang: "es", id: es.id }, { lang: "fr", id: fr.id }], await getGroup(nl.id));
  test.eq([{ lang: "de", id: de.id }, { lang: "en", id: en.id }, { lang: "fr", id: fr.id }, { lang: "nl", id: nl.id }], await getGroup(es.id));
  test.eq([{ lang: "de", id: de.id }, { lang: "en", id: en.id }, { lang: "es", id: es.id }, { lang: "nl", id: nl.id }], await getGroup(fr.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Replacing a language removes the old page from the group
  await updateTranslations(nl.id, { de: de2.id });
  test.eq([], await getStored(de.id));
  test.eq([{ lang: "de", id: de2.id }, { lang: "en", id: en.id }, { lang: "es", id: es.id }, { lang: "nl", id: nl.id }], await getGroup(fr.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Changing the language of a page itself
  await updateTranslations(es.id, { "es-ES": es.id });
  test.eq([{ lang: "de", id: de2.id }, { lang: "en", id: en.id }, { lang: "es-ES", id: es.id }, { lang: "fr", id: fr.id }], await getGroup(nl.id));

  ////////////////////////////////////////////////////////////////
  // STORY: A page leaving the group, the rest keep each other
  await updateTranslations(fr.id, { fr: null });
  test.eq([], await getStored(fr.id));
  test.eq([{ lang: "de", id: de2.id }, { lang: "en", id: en.id }, { lang: "es-ES", id: es.id }], await getGroup(nl.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Adding a page that already belongs to another group
  await updateTranslations(other1.id, { nl: other1.id, fr: other2.id });
  await test.throws(/already has translations.*in-other-group/, updateTranslations(nl.id, { fr: other2.id }));
  await updateTranslations(nl.id, { fr: other2.id }, { ifInOtherGroup: "move" });
  test.eq([], await getStored(other1.id), "other1 lost its only translation");

  // Moving a page out of a group with more members keeps the rest of that group together
  await updateTranslations(other1.id, { nl: other1.id, de: other3.id, en: de.id });
  await updateTranslations(nl.id, { pt: de.id }, { ifInOtherGroup: "move" });
  test.eq([{ lang: "de", id: other3.id }], await getGroup(other1.id));
  test.eq([{ lang: "nl", id: other1.id }], await getGroup(other3.id));
  await updateTranslations(nl.id, { pt: null });
  test.eq([{ lang: "de", id: de2.id }, { lang: "en", id: en.id }, { lang: "es-ES", id: es.id }, { lang: "nl", id: nl.id }], await getGroup(other2.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Recycled members are hidden but stay in the group
  await (await openFile(de2.id)).recycle();
  test.eq([{ lang: "en", id: en.id }, { lang: "es-ES", id: es.id }, { lang: "fr", id: other2.id }], await getGroup(nl.id));
  test.eq(4, (await getStored(de2.id)).length, "The recycled page keeps its list");
  test.eq([], (await repairTranslations({ ids: [nl.id] })).updated, "Repair leaves a group with a recycled member alone");
  await test.throws(/No such file or folder/, updateTranslations(nl.id, { it: de2.id }), "A recycled member can't be given another language");

  await updateTranslations(nl.id, { it: de.id }); // updates the recycled member too, so it's correct when restored
  test.eq(true, (await getStored(de2.id)).some(entry => entry.link === de.id));
  await (await openFile(other1.id)).recycle();
  await test.throws(/No such file or folder/, updateTranslations(nl.id, { pt: other1.id }), "Can't add a recycled page");

  ////////////////////////////////////////////////////////////////
  // STORY: Dissolving the group by removing all other members
  await updateTranslations(nl.id, { en: null, "es-ES": null, fr: null, it: null, de: null });
  for (const member of [nl, en, es, other2, de])
    test.eq([], await getStored(member.id));

  await commitWork();
}

// Verifies that repairTranslations fills in missing links and reports (or with force: resolves) conflicts
async function testRepairTranslations() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const pages = [];
  for (const name of "abcdefgklmnopqrst") //create them in order, the 'lowest id' rules depend on it
    pages.push(await createPage(jsTemp, `repair-${name}`));
  const [a, b, c, d, e, f, g, k, l, m, n, o, p, q, r, s, t] = pages;
  //the testsite siteprofile gives '*-nl*' the site language 'nl'
  const [u, v, w, x, y] = [await createPage(jsTemp, "repair-u-nl"), await createPage(jsTemp, "repair-v"), await createPage(jsTemp, "repair-w-nl"), await createPage(jsTemp, "repair-x"), await createPage(jsTemp, "repair-y")];

  // Missing links: c doesn't list anything, b doesn't list c
  await setStored(a.id, [{ lang: "en", id: b.id }, { lang: "de", id: c.id }]);
  await setStored(b.id, [{ lang: "nl", id: a.id }]);
  // Links to deleted objects
  await setStored(d.id, [{ lang: "en", id: e.id }, { lang: "fr", id: f.id }]);
  await setStored(e.id, [{ lang: "nl", id: d.id }, { lang: "fr", id: f.id }]);
  await (await openFile(f.id)).delete();
  // A page listing only itself
  await setStored(g.id, [{ lang: "nl", id: g.id }]);
  // langCollision: k lists both l and m as 'en'
  await setStored(k.id, [{ lang: "en", id: l.id }, { lang: "en", id: m.id }]);
  await setStored(l.id, [{ lang: "nl", id: k.id }]);
  await setStored(m.id, [{ lang: "nl", id: k.id }]);
  // conflictingLang: o is listed as 'en' by n and as 'de' by p
  await setStored(n.id, [{ lang: "en", id: o.id }, { lang: "fr", id: p.id }]);
  await setStored(o.id, [{ lang: "nl", id: n.id }, { lang: "fr", id: p.id }]);
  await setStored(p.id, [{ lang: "nl", id: n.id }, { lang: "de", id: o.id }]);
  // unknownLang: nobody links back to q, and its site has no language
  await setStored(q.id, [{ lang: "en", id: r.id }]);
  // Nobody links back to u, but its site language is 'nl'
  await setStored(u.id, [{ lang: "en", id: v.id }]);
  // unknownLang: nobody links back to w, and its site language 'nl' is already used by y
  await setStored(w.id, [{ lang: "en", id: x.id }, { lang: "nl", id: y.id }]);
  // The same problem, but only in the recycle bin
  await setStored(s.id, [{ lang: "en", id: t.id }]);
  await (await openFile(s.id)).recycle();
  await (await openFile(t.id)).recycle();
  const allIds = [a, b, c, d, e, g, k, n, q, s, u, w].map(obj => obj.id);

  ////////////////////////////////////////////////////////////////
  // STORY: findTranslationsToRepair finds the groups that need repairing (it only reads, so the CLI runs it before
  // starting the work for the actual repair)
  const toRepair = await findTranslationsToRepair();
  for (const obj of [a, b, c, d, g, k, n, q, u, w])
    test.assert(toRepair.includes(obj.id), `#${obj.id} '${obj.name}' should need repairing`);
  test.assert(!toRepair.includes(s.id), "A group with only recycled members doesn't need repairing");

  ////////////////////////////////////////////////////////////////
  // STORY: Without force, obvious problems are fixed and conflicts are only reported
  const result = await repairTranslations({ ids: allIds });
  test.eq([
    { id: b.id, before: [{ lang: "nl", id: a.id }], after: [{ lang: "de", id: c.id }, { lang: "nl", id: a.id }] },
    { id: c.id, before: [], after: [{ lang: "en", id: b.id }, { lang: "nl", id: a.id }] },
    { id: d.id, before: [{ lang: "en", id: e.id }, { lang: "fr", id: null }], after: [{ lang: "en", id: e.id }] },
    { id: e.id, before: [{ lang: "nl", id: d.id }, { lang: "fr", id: null }], after: [{ lang: "nl", id: d.id }] },
    { id: g.id, before: [{ lang: "nl", id: g.id }], after: [] },
    { id: v.id, before: [], after: [{ lang: "nl", id: u.id }] },
  ], result.updated, "a was already correct and conflicted groups are left alone");

  test.eqPartial([
    { type: "langCollision", lang: "en", ids: [l.id, m.id], group: [k.id, l.id, m.id] },
    { type: "conflictingLang", ids: [o.id], group: [n.id, o.id, p.id] },
    { type: "unknownLang", ids: [q.id], group: [q.id, r.id], message: /its site has no language/ },
    { type: "unknownLang", ids: [w.id], group: [w.id, x.id, y.id], message: /site language 'nl' is already used/ },
  ], result.conflicts.toSorted((lhs, rhs) => lhs.group[0] - rhs.group[0]), "Groups with only recycled members are ignored");
  test.eq(true, result.conflicts.every(conflict => !conflict.resolution));
  test.eq([{ lang: "en", link: l.id }, { lang: "en", link: m.id }], await getStored(k.id), "Conflicted groups are not changed");

  test.eq([], (await repairTranslations({ ids: allIds })).updated, "A second run has nothing left to fix");

  ////////////////////////////////////////////////////////////////
  // STORY: Limiting the repair to specific groups
  test.eq(1, (await repairTranslations({ ids: [o.id] })).conflicts.length);

  ////////////////////////////////////////////////////////////////
  // STORY: With force, conflicts are resolved by fixed rules
  const forced = await repairTranslations({ ids: allIds, force: true });
  test.eq(4, forced.conflicts.length);
  test.eq(true, forced.conflicts.every(conflict => conflict.resolution));

  // Collision: tie on claims, the lowest id stays
  test.eq([{ lang: "en", id: l.id }], await getGroup(k.id));
  test.eq([{ lang: "nl", id: k.id }], await getGroup(l.id));
  test.eq([], await getStored(m.id));
  // Conflicting language: tie on claims, the alphabetically first language wins
  test.eq([{ lang: "de", id: o.id }, { lang: "fr", id: p.id }], await getGroup(n.id));
  test.eq([{ lang: "de", id: o.id }, { lang: "nl", id: n.id }], await getGroup(p.id));
  // Unknown language: the page leaves the group
  test.eq([], await getStored(q.id));
  test.eq([], await getStored(w.id));
  test.eq([{ lang: "nl", id: y.id }], await getGroup(x.id));

  test.eq({ updated: [], conflicts: [] }, await repairTranslations({ ids: allIds }));
  await commitWork();
}

// Verifies that updateTranslations follows the links of all members, and refuses to change a group with conflicts
async function testInconsistentGroups() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const [a, b, c, d, e] = [await createPage(jsTemp, "inconsistent-a"), await createPage(jsTemp, "inconsistent-b"), await createPage(jsTemp, "inconsistent-c"), await createPage(jsTemp, "inconsistent-d"), await createPage(jsTemp, "inconsistent-e")];

  // a doesn't list c, but b and c list everyone
  await setStored(a.id, [{ lang: "en", id: b.id }]);
  await setStored(b.id, [{ lang: "nl", id: a.id }, { lang: "de", id: c.id }]);
  await setStored(c.id, [{ lang: "nl", id: a.id }, { lang: "en", id: b.id }]);

  ////////////////////////////////////////////////////////////////
  // STORY: Members that the page itself doesn't list are still part of its group
  await updateTranslations(a.id, { fr: d.id });
  test.eq([{ lang: "de", id: c.id }, { lang: "en", id: b.id }, { lang: "fr", id: d.id }], await getGroup(a.id));
  test.eq([{ lang: "en", id: b.id }, { lang: "fr", id: d.id }, { lang: "nl", id: a.id }], await getGroup(c.id));
  test.eq([{ lang: "de", id: c.id }, { lang: "en", id: b.id }, { lang: "nl", id: a.id }], await getGroup(d.id));

  ////////////////////////////////////////////////////////////////
  // STORY: A group with conflicts must be repaired first. e lists a as 'en', but nobody lists e
  await setStored(e.id, [{ lang: "en", id: a.id }]);
  await test.throws(/inconsistent-translations/, updateTranslations(b.id, { es: null }));
  await test.throws(/inconsistent-translations/, updateTranslations(d.id, { fr: null }));
  test.eq(2, (await repairTranslations({ ids: [b.id], force: true })).conflicts.length);
  await updateTranslations(d.id, { fr: null });
  test.eq([{ lang: "de", id: c.id }, { lang: "en", id: b.id }], await getGroup(a.id));
  test.eq([], await getStored(e.id));
  await commitWork();
}

// Verifies that snapshots, which carry a copy of the translations, are not members of a group
async function testSnapshots() {
  await beginWork({ mutex: translationsMutex });
  const hsTemp = await test.getTestSiteHSTemp();
  const x = await createPage(hsTemp, "snapshot-x");
  const y = await createPage(hsTemp, "snapshot-y");
  const z = await createPage(hsTemp, "snapshot-z");
  await updateTranslations(x.id, { nl: x.id, en: y.id });

  const workflow = await openWorkflowManager(x.id, { workflowTypes: ["webhare_testsuite:global.type_clone_ondraft"], assumeWriteAccess: true });
  await workflow.set("webhare_testsuite:global.type_clone_ondraft", { onDraftString: "Updated" });
  await workflow.save({ finalize: true });
  const snapshots = (await (await openFile(x.id)).listHistory()).map(entry => entry.snapshot).filter(snapshot => snapshot !== null);
  test.assert(snapshots.length, "Expected a snapshot of x");
  for (const snapshot of snapshots)
    test.eq([{ lang: "en", link: y.id }], await getStored(snapshot), "The snapshot has a copy of the translations of x");
  for (const snapshot of snapshots)
    test.eq([], await getTranslations(snapshot), "A snapshot isn't a language version");

  ////////////////////////////////////////////////////////////////
  // STORY: Repair ignores the snapshots
  test.eq({ updated: [], conflicts: [] }, await repairTranslations({ ids: [x.id] }));
  const fullRepair = await repairTranslations();
  test.eq([], fullRepair.updated.filter(update => [x.id, y.id, ...snapshots].includes(update.id)));
  test.eq([], fullRepair.conflicts.filter(conflict => conflict.group.some(member => [x.id, y.id, ...snapshots].includes(member))));

  ////////////////////////////////////////////////////////////////
  // STORY: Updating the group doesn't touch the snapshots
  await updateTranslations(y.id, { de: z.id });
  test.eq([{ lang: "de", id: z.id }, { lang: "nl", id: x.id }], await getGroup(y.id));
  for (const snapshot of snapshots)
    test.eq([{ lang: "en", link: y.id }], await getStored(snapshot));
  await commitWork();
}

// Verifies that moving several pages out of the same group leaves that group consistent
async function testMoveFromOneGroup() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const [en, de, nl, fr] = [await createPage(jsTemp, "move-en"), await createPage(jsTemp, "move-de"), await createPage(jsTemp, "move-nl"), await createPage(jsTemp, "move-fr")];
  await updateTranslations(en.id, { en: en.id, de: de.id, nl: nl.id });

  await updateTranslations(fr.id, { fr: fr.id, en: en.id, de: de.id }, { ifInOtherGroup: "move" });
  test.eq([{ lang: "de", id: de.id }, { lang: "en", id: en.id }], await getGroup(fr.id));
  test.eq([], await getStored(nl.id), "nl is left alone, without links to the pages that moved");
  test.eq({ updated: [], conflicts: [] }, await repairTranslations({ ids: [fr.id, nl.id] }));
  await commitWork();
}

// Verifies that joining another group adds its other members, with their languages
async function testJoinGroup() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const [en, nl, de, fr, x, y] = [await createPage(jsTemp, "join-en"), await createPage(jsTemp, "join-nl"), await createPage(jsTemp, "join-de"), await createPage(jsTemp, "join-fr"), await createPage(jsTemp, "join-x"), await createPage(jsTemp, "join-y")];
  await updateTranslations(en.id, { en: en.id, nl: nl.id });
  await updateTranslations(de.id, { de: de.id, fr: fr.id });
  await updateTranslations(x.id, { de: x.id, it: y.id });

  await updateTranslations(en.id, { de: de.id }, { ifInOtherGroup: "join" });
  test.eq([{ lang: "de", id: de.id }, { lang: "fr", id: fr.id }, { lang: "nl", id: nl.id }], await getGroup(en.id));
  test.eq([{ lang: "de", id: de.id }, { lang: "en", id: en.id }, { lang: "nl", id: nl.id }], await getGroup(fr.id), "fr came along with de");

  await test.throws(/can't join.*'de'/, updateTranslations(en.id, { it: y.id }, { ifInOtherGroup: "join" }), "Both groups have a 'de' page");
  test.eq([{ lang: "de", id: x.id }], await getGroup(y.id), "The other group is left alone");

  // An added object whose language is unknown (nobody lists it and its site has no language) gets it from the change
  const [p, oneWay, target] = [await createPage(jsTemp, "join-p-nl"), await createPage(jsTemp, "join-oneway"), await createPage(jsTemp, "join-target")];
  await setStored(oneWay.id, [{ lang: "fr", id: target.id }]);
  await updateTranslations(p.id, { de: oneWay.id }, { ifInOtherGroup: "join" });
  test.eq([{ lang: "de", id: oneWay.id }, { lang: "fr", id: target.id }], await getGroup(p.id));
  test.eq([{ lang: "fr", id: target.id }, { lang: "nl", id: p.id }], await getGroup(oneWay.id));
  await commitWork();
}

async function isQueued(id: number) {
  const row = await db<PlatformDB>().selectFrom("system.fs_objects").select("published").where("id", "=", id).executeTakeFirstOrThrow();
  return isQueuedForPublication(row.published);
}

// Verifies that the other members of a group are republished (their links changed), without a new modification date
async function testRepublishMembers() {
  await beginWork();
  const jsTemp = await test.getTestSiteJSTemp();
  const createPublishedPage = (folder: WHFSFolder, name: string) => folder.createFile(name, { type: "platform:filetypes.richdocument", title: name, data: null, publish: true });
  const [a, b] = [await createPublishedPage(jsTemp, "republish-a"), await createPublishedPage(jsTemp, "republish-b")];
  const [folderA, folderB] = [await jsTemp.createFolder("republish-folder-a"), await jsTemp.createFolder("republish-folder-b")];
  const [indexA, indexB] = [await createPublishedPage(folderA, "index"), await createPublishedPage(folderB, "index")];
  await folderA.update({ indexDoc: indexA.id });
  await folderB.update({ indexDoc: indexB.id });
  await commitWork();
  await test.waitForPublishCompletion(jsTemp.id);
  test.eq(false, await isQueued(b.id));
  test.eq(false, await isQueued(indexA.id));
  test.eq(false, await isQueued(indexB.id));

  await beginWork({ mutex: translationsMutex });
  await updateTranslations(a.id, { en: a.id, nl: b.id });
  test.eq(true, await isQueued(b.id), "The other page is republished");
  const unpublished = await createPage(jsTemp, "republish-unpublished");
  await updateTranslations(a.id, { de: unpublished.id });
  test.assert(b.link);
  test.eq([{ lang: "de", id: unpublished.id, link: null }, { lang: "nl", id: b.id, link: b.link }],
    (await getTranslations(a.id)).map(({ lang, id, link }) => ({ lang, id, link })), "An unpublished page has no link");
  await updateTranslations(folderA.id, { en: folderA.id, nl: folderB.id });
  test.eq(true, await isQueued(indexB.id), "The index of the other folder is republished");
  test.eq(true, await isQueued(indexA.id), "The index of the folder itself is republished too");
  await commitWork();
  await test.waitForPublishCompletion(jsTemp.id);
}

// Verifies the CLI reports issues on stderr and exits with an error if conflicts remain
async function testRepairCLI() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const x = await createPage(jsTemp, "cli-x");
  const y = await createPage(jsTemp, "cli-y");
  const z = await createPage(jsTemp, "cli-z");
  await setStored(x.id, [{ lang: "en", id: y.id }]);
  await setStored(y.id, [{ lang: "nl", id: x.id }, { lang: "de", id: z.id }]);
  await commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: A dry run reports what it would fix and doesn't change anything
  const dryRun = spawnSync("wh", ["whfs", "repair-translations", "--dry-run", String(x.id)], { shell: false, encoding: "utf-8" });
  test.eq(0, dryRun.status, dryRun.stderr);
  test.eq(/Would update #\d+ '.*cli-x'/, dryRun.stdout);
  test.eq([{ lang: "en", link: y.id }], await getStored(x.id));

  ////////////////////////////////////////////////////////////////
  // STORY: A conflict is logged to stderr and gives an error code
  await beginWork({ mutex: translationsMutex });
  await setStored(z.id, [{ lang: "fr", id: x.id }]);
  await commitWork();

  const conflict = spawnSync("wh", ["whfs", "repair-translations", String(x.id)], { shell: false, encoding: "utf-8" });
  test.eq(1, conflict.status);
  test.eq(/Conflict: #\d+ is listed under different languages/, conflict.stderr);
  test.eq("", conflict.stdout, "Nothing to fix in a conflicted group");

  ////////////////////////////////////////////////////////////////
  // STORY: --force resolves it
  const forced = spawnSync("wh", ["whfs", "repair-translations", "--force", "--json", String(x.id)], { shell: false, encoding: "utf-8" });
  test.eq(0, forced.status, forced.stderr);
  test.eq(/Resolved: /, forced.stderr);
  test.eq(3, JSON.parse(forced.stdout).updated.length);
}

// Verifies that getTranslations with fallback adds the translations of parent folders for the missing languages
//
// The structure in the JS temp folder of the test site, with the stored alternateLanguages of each object:
//
//   jstemp/
//   ├── fallback-en/                 de: fallback-de/   nl: fallback-nl/
//   │   └── deep/                    de: fallback-de/tief/                     (linked in the last stories)
//   │       ├── privacy              nl: fallback-nl/uw-gegevens
//   │       ├── untranslated         -
//   │       └── about-nl             -                (site language 'nl' because of its name)
//   ├── fallback-de/                 en: fallback-en/   nl: fallback-nl/
//   │   └── tief/                    en: fallback-en/deep/                     (linked in the last stories)
//   └── fallback-nl/                 en: fallback-en/   de: fallback-de/
//       └── uw-gegevens              en: fallback-en/deep/privacy
//
// So privacy has a real NL translation (uw-gegevens), but for DE it has to fall back to the closest parent folder
// with a DE translation: fallback-de/, or fallback-de/tief/ once deep/ is linked to it.
async function testFallback() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const [enFolder, deFolder, nlFolder] = [await jsTemp.createFolder("fallback-en"), await jsTemp.createFolder("fallback-de"), await jsTemp.createFolder("fallback-nl")];
  const deep = await enFolder.createFolder("deep");
  const privacy = await createPage(deep, "privacy");
  const uwGegevens = await createPage(nlFolder, "uw-gegevens");
  const untranslated = await createPage(deep, "untranslated");
  const dutchInEnglish = await createPage(deep, "about-nl"); //the testsite siteprofile gives '*-nl*' the site language 'nl'

  await updateTranslations(enFolder.id, { en: enFolder.id, de: deFolder.id, nl: nlFolder.id });
  await updateTranslations(privacy.id, { en: privacy.id, nl: uwGegevens.id });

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
  await updateTranslations(deep.id, { en: deep.id, de: deDeep.id });
  test.eq([
    { lang: "de", id: deDeep.id, link: deDeep.link, isFallback: true },
    { lang: "nl", id: uwGegevens.id, link: uwGegevens.link, isFallback: false },
  ], await getTranslations(privacy.id, { fallback: true }));

  ////////////////////////////////////////////////////////////////
  // STORY: No fallback for the language of the page itself (here: its site language)
  test.eq(["de"], (await getTranslations(dutchInEnglish.id, { fallback: true })).map(translation => translation.lang));

  await commitWork();
}

// Verifies the checks the Translations tab in the object properties does before saving
async function testObjectPropsChecks() {
  await beginWork({ mutex: translationsMutex });
  const jsTemp = await test.getTestSiteJSTemp();
  const [a, b, c, d] = [await createPage(jsTemp, "propschecks-a"), await createPage(jsTemp, "propschecks-b"), await createPage(jsTemp, "propschecks-c"), await createPage(jsTemp, "propschecks-d")];
  await updateTranslations(a.id, { en: a.id, nl: b.id });
  await updateTranslations(c.id, { en: c.id, de: d.id });
  const [f, g] = [await createPage(jsTemp, "propschecks-f"), await createPage(jsTemp, "propschecks-g")];
  await updateTranslations(f.id, { de: f.id, fr: g.id });
  await commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: Linking a page that has no translations yet needs no full access
  test.eq({ needFullAccess: [], inOtherGroup: [], joinConflicts: [] }, await checkTranslationChanges(a.id, [{ lang: "fr", id: (await createPageInWork(jsTemp, "propschecks-e")).id }]));

  ////////////////////////////////////////////////////////////////
  // STORY: Replacing or removing a translation needs full access to the old one
  test.eq([b.id], (await checkTranslationChanges(a.id, [{ lang: "nl", id: 0 }])).needFullAccess.map(obj => obj.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Linking a page from another group joins that group: that needs full access to all its members, and a confirmation
  const joining = await checkTranslationChanges(a.id, [{ lang: "de", id: f.id }]);
  test.eq([f.id, g.id], joining.needFullAccess.map(obj => obj.id));
  test.eq([{ id: f.id, path: f.whfsPath, otherPaths: [g.whfsPath] }], joining.inOtherGroup);
  test.eq([], joining.joinConflicts);

  ////////////////////////////////////////////////////////////////
  // STORY: A group can't be joined if both groups have a page for the same language
  test.eq([{ path: c.whfsPath, lang: "en" }], (await checkTranslationChanges(a.id, [{ lang: "de", id: d.id }])).joinConflicts);

  ////////////////////////////////////////////////////////////////
  // STORY: For a new object the language the dialog determined is checked too, so the conflict is found before saving
  test.eq([{ path: a.whfsPath, lang: "en" }], (await checkTranslationChanges(0, [{ lang: "nl", id: b.id }], { ownLang: "en" })).joinConflicts);
  test.eq([], (await checkTranslationChanges(0, [{ lang: "nl", id: b.id }], { ownLang: "fr" })).joinConflicts);

  ////////////////////////////////////////////////////////////////
  // STORY: A group whose other members are all in the recycle bin still counts as a group
  await beginWork({ mutex: translationsMutex });
  const [x, y, z] = [await createPage(jsTemp, "propschecks-x"), await createPage(jsTemp, "propschecks-y"), await createPage(jsTemp, "propschecks-z")];
  await updateTranslations(x.id, { en: x.id, de: y.id });
  await (await openFile(y.id)).recycle();
  await commitWork();
  test.eq([], await getGroup(x.id), "The recycled member is hidden");
  const recycledGroup = await checkTranslationChanges(z.id, [{ lang: "nl", id: x.id }]);
  test.eq([x.id], recycledGroup.needFullAccess.map(obj => obj.id), "Rights on the site don't apply to the recycle bin, so its members are left out");
  test.eq([x.id], recycledGroup.inOtherGroup.map(obj => obj.id));

  ////////////////////////////////////////////////////////////////
  // STORY: Replacing a member that's in the recycle bin needs no rights on it
  test.eq([], (await checkTranslationChanges(x.id, [{ lang: "de", id: z.id }])).needFullAccess);

  ////////////////////////////////////////////////////////////////
  // STORY: Invalid language codes from the siteprofile are skipped, so the dialog still opens
  const editState = await getTranslationsEditState({ objectId: a.id, parent: jsTemp.id, isFolder: false, type: 0 }, ["en_US", "EN", "nl", "de"], "en");
  test.eq({ ownLang: "en", fields: [{ lang: "nl", title: "Dutch", id: b.id }, { lang: "de", title: "German", id: 0 }] }, editState, "Fields are in the order of the siteprofile");

  ////////////////////////////////////////////////////////////////
  // STORY: Applying runs in its own work, holding the mutex, and refuses if the groups changed since the check
  const toChecked = (check: Awaited<ReturnType<typeof checkTranslationChanges>>) => ({ needFullAccess: check.needFullAccess.map(obj => obj.id), inOtherGroup: check.inOtherGroup.map(obj => obj.id) });
  const checked = toChecked(await checkTranslationChanges(a.id, [{ lang: "de", id: f.id }]));
  await test.throws(/already has translations/, applyTranslationChanges(a.id, [{ lang: "de", id: f.id }], { joinGroups: false, checked }));

  await beginWork({ mutex: translationsMutex });
  const h = await createPage(jsTemp, "propschecks-h");
  await updateTranslations(a.id, { de: h.id }); //someone else links a DE page meanwhile
  await commitWork();
  await test.throws(/changed these translations in the meantime/, applyTranslationChanges(a.id, [{ lang: "de", id: f.id }], { joinGroups: true, checked }));
  test.eq([{ lang: "de", id: h.id }, { lang: "nl", id: b.id }], await getGroup(a.id), "Nothing changed");

  await applyTranslationChanges(a.id, [{ lang: "de", id: f.id }], { joinGroups: true, checked: toChecked(await checkTranslationChanges(a.id, [{ lang: "de", id: f.id }])) });
  test.eq([{ lang: "de", id: f.id }, { lang: "fr", id: g.id }, { lang: "nl", id: b.id }], await getGroup(a.id));
}

async function createPageInWork(folder: WHFSFolder, name: string) {
  await beginWork();
  const page = await createPage(folder, name);
  await commitWork();
  return page;
}

test.runTests([
  test.resetWTS,
  testUpdateTranslations,
  testRepairTranslations,
  testInconsistentGroups,
  testSnapshots,
  testRepairCLI,
  testMoveFromOneGroup,
  testJoinGroup,
  testRepublishMembers,
  testFallback,
  testObjectPropsChecks,
]);
