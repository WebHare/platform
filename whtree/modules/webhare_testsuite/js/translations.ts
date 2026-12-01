/* Helpers for testing translations (language versions) */

import { updateTranslations, type WHFSFolder } from "@webhare/whfs";

async function createPublishedPage(folder: WHFSFolder, name: string) {
  return await folder.createFile(name, { type: "platform:filetypes.richdocument", title: name, data: null, publish: true });
}

/** Create a tree of translated folders and pages. The caller must be in work holding the translations mutex.
 *
 * The structure, with the stored alternateLanguages of each object:
 *
 * ```
 *   <parent>/
 *   ├── fallback-en/                 de: fallback-de/   nl: fallback-nl/
 *   │   └── deep/                    -
 *   │       ├── privacy              nl: fallback-nl/uw-gegevens
 *   │       ├── untranslated         -
 *   │       └── about-nl             -                (site language 'nl' because of its name)
 *   ├── fallback-de/                 en: fallback-en/   nl: fallback-nl/
 *   └── fallback-nl/                 en: fallback-en/   de: fallback-de/
 *       └── uw-gegevens              en: fallback-en/deep/privacy
 * ```
 *
 * So privacy has a real NL translation (uw-gegevens), but for DE it has to fall back to the closest parent folder
 * with a DE translation: fallback-de/.
 *
 * @param parent - Folder to create the tree in. The '*-nl*' rule for the site language 'nl' is in the siteprofile of
 *   the JS test site
 * @returns The created objects by name
 */
export async function createTranslationsTestTree(parent: WHFSFolder) {
  const [enFolder, deFolder, nlFolder] = [await parent.createFolder("fallback-en"), await parent.createFolder("fallback-de"), await parent.createFolder("fallback-nl")];
  const deep = await enFolder.createFolder("deep");
  const privacy = await createPublishedPage(deep, "privacy");
  const uwGegevens = await createPublishedPage(nlFolder, "uw-gegevens");
  const untranslated = await createPublishedPage(deep, "untranslated");
  const dutchInEnglish = await createPublishedPage(deep, "about-nl");

  await updateTranslations(enFolder.id, { en: enFolder.id, de: deFolder.id, nl: nlFolder.id });
  await updateTranslations(privacy.id, { en: privacy.id, nl: uwGegevens.id });

  return { enFolder, deFolder, nlFolder, deep, privacy, uwGegevens, untranslated, dutchInEnglish };
}
