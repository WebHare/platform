/* Lets ESLint reuse the TypeScript program built by checkUsingTSC instead of having typescript-eslint build a
   second program for the same tsconfig. A full platform program takes several GBs, so building it twice in one
   checkmodule job is a big part of its memory use. Only kept while a caller (eg checkmodule) asks for it. */

import type ts from "typescript";

const sharedPrograms = new Map<string, Promise<ts.Program | null>>();
let keepPrograms = false;

/** Start keeping programs built by checkUsingTSC so ESLint can reuse them */
export function startSharingTSPrograms() {
  keepPrograms = true;
}

/** Stop keeping programs and release the ones kept so far */
export function stopSharingTSPrograms() {
  keepPrograms = false;
  sharedPrograms.clear();
}

/** Register the (future) program for a tsconfig file, if sharing is enabled
    @param projectFile - Path to the tsconfig.json file
    @param program - Promise resolving to the program, or null if building it failed
*/
export function registerSharedTSProgram(projectFile: string, program: Promise<ts.Program | null>) {
  if (keepPrograms)
    sharedPrograms.set(projectFile, program);
}

/** Get the program registered for a tsconfig file
    @param projectFile - Path to the tsconfig.json file
    @returns The program, or null if none was registered (or building it failed)
*/
export async function getSharedTSProgram(projectFile: string): Promise<ts.Program | null> {
  return await sharedPrograms.get(projectFile) ?? null;
}
