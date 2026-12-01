// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/env" {
  interface DebugRegistry {
  }
}

import { debugFlags, type DebugFlags, dtapStage, isLive, backendBase, getAssetBase, setAssetBase, getModulePublicAssetBase } from "./envbackend";
import type { DTAPStage } from "./concepts";

export { type NavigateInstruction, navigateTo } from "./navigation";
export { enableFetchDebugging } from "./fetchdebug";
export { addToDebugRegistry } from "./whglobal";
export { updateDebugConfig } from "./envbackend";
export { type DTAPStage, type DebugFlags, dtapStage, debugFlags, isLive, backendBase, getAssetBase, setAssetBase, getModulePublicAssetBase };

//user locale *which Tollium and sites should start to use to define localization, and perhaps gettid too?)
export type UserLocale = {
  /** The language code, eg 'en' including optional country, eg en-US */
  lang: string;
  //TODO regional settings
};

//export deprecated variants
export { dtapstage, islive } from "./envbackend";

/** @deprecated For WH5.4 and up use 'debugFlags' */
export const flags = debugFlags;
