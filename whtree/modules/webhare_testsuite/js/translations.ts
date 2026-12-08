/* Helpers for testing translations (language versions) */

import { runInWork } from "@webhare/whdb";
import { setTranslations, translationsMutex, type WHFSFolder } from "@webhare/whfs";

async function createPublishedPage(folder: WHFSFolder, name: string) {
  return await folder.createFile(name, { type: "platform:filetypes.richdocument", title: name, data: null, publish: true });
}

/** Create a tree of translated folders and pages. The caller must be in work holding the translations mutex.
 *
 * The structure, with the translation groups:
 *
 * ```
 *   <parent>/
 *   ├── fallback-en/                 group A
 *   │   └── deep/                    -
 *   │       ├── privacy              group B
 *   │       ├── untranslated         -
 *   │       └── about-nl             -                (site language 'nl' because of its own name)
 *   ├── fallback-de/                 group A
 *   └── fallback-nl/                 group A
 *       └── uw-gegevens              group B
 * ```
 *
 * So privacy has a real NL translation (uw-gegevens), but for DE it has to fall back to the closest parent folder
 * with a DE translation: fallback-de/.
 *
 * Everything in fallback-xx/ gets the site language xx from the siteprofile of the JS test site, unless its own name
 * ends in another language suffix (about-nl).
 *
 * @param parent - Folder to create the tree in: the tmp folder of the JS test site, which has the language rules
 * @returns The created objects by name
 */
export async function createTranslationsTestTree(parent: WHFSFolder) {
  const [enFolder, deFolder, nlFolder] = [await parent.createFolder("fallback-en"), await parent.createFolder("fallback-de"), await parent.createFolder("fallback-nl")];
  const deep = await enFolder.createFolder("deep");
  const privacy = await createPublishedPage(deep, "privacy");
  const uwGegevens = await createPublishedPage(nlFolder, "uw-gegevens");
  const untranslated = await createPublishedPage(deep, "untranslated");
  const dutchInEnglish = await createPublishedPage(deep, "about-nl");

  await setTranslations(enFolder.id, { de: deFolder.id, nl: nlFolder.id });
  await setTranslations(privacy.id, { nl: uwGegevens.id });

  return { enFolder, deFolder, nlFolder, deep, privacy, uwGegevens, untranslated, dutchInEnglish };
}

/** Set the translations of an object in its own work (eg. for HareScript tests, through CallJS) */
export async function linkTranslations(id: number, links: Record<string, number>) {
  await runInWork(() => setTranslations(id, links), { mutex: translationsMutex });
}
