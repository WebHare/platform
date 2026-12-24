import { backendConfig } from "@webhare/services/src/config.ts";
import * as vm from 'node:vm';
import { readFileSync } from "node:fs";
import { defaultDateTime, formatISO8601Date, localizeDate, maxDateTimeTotalMsecs } from "@webhare/hscompat/src/datetime";
import type { HareScriptVM } from "./wasm-hsvm";
import { popWork, runInSeparateWork, stashWork } from "@webhare/whdb/src/impl";
import { stdTypeOf, throwError, toCamelCase, toSnakeCase } from "@webhare/std";
import { updateAuditContext } from "@webhare/auth/src/audit-context";
import { toAuthAuditContext, type HarescriptJSCallContext } from "@webhare/hscompat/src/context";
import { lockMutex as lockServiceMutex, hasMutex as hasServiceMutex } from "@webhare/services/src/mutex";
import { importJSFunction } from "@webhare/services/src/resourcetools";
import type { CallJSOptions } from "@mod-platform/js/nodeservices/calljs";
import { getWHType } from "@webhare/std/src/quacks";
import { runReplacerRecursive } from "@mod-platform/js/nodeservices/nodeipchelper";
import { WebHareMemoryBlob } from "@webhare/services/src/webhareblob";
import { Marshaller } from "@webhare/hscompat/src/hson";
export { fulfillResurrectedPromise } from "./wasm-resurrection";

/* Syscalls are simple APIs for HareScript to reach into JS-native functionality that would otherwise be supplied by
   the C++ baselibs, eg openssl crypto. These APIs are generally pure and JSON based for ease of implementation and
   is used for initial API implementation. Once a syscall is too slow or inefficient, it should use the faster
   externalfunction/dllinterface APIs */

export async function lockMutex(hsvm: HareScriptVM, params: { mutexname: string; wait_until: Date }) {
  if (hsvm.mutexes.some(_ => _?.name === params.mutexname)) //JS is allowed to overlap mutexes in a context due to its async nature, but HS wasn't designed to support it so block it
    throw new Error(`Mutex '${params.mutexname}' has already been locked by this Harescript VM`);

  const mutex = await lockServiceMutex(params.mutexname, { timeout: params.wait_until, __skipNameCheck: true });
  if (!mutex)
    return { status: "timeout" as const };

  const id = hsvm.mutexes.length + 1;
  hsvm.mutexes.push(mutex);
  mutex.onRelease = (oldRef) => {
    if (hsvm.mutexes[id - 1] === oldRef)
      hsvm.mutexes[id - 1] = null;
  };
  return { status: "ok" as const, mutex: hsvm.mutexes.length };
}

export async function unlockMutex(hsvm: HareScriptVM, params: { mutexid: number }) {
  hsvm.mutexes[params.mutexid - 1]?.release();
  return null;
}

export async function hasMutex(_hsvm: HareScriptVM, params: { mutexname: string }) {
  return hasServiceMutex(params.mutexname);
}

export function webHareConfig() {
  return {
    servertype: backendConfig.dtapstage,
    servername: backendConfig.serverName,
    primaryinterfaceurl: backendConfig.backendURL,
    __eventmasks: [
      "system:registry.system.global",
      "system:whfs.sitemeta.16" //site 16 (WebHare backend) tells us where the primaryinterfaceurl is
    ]
  };
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
let executeInlineMap = new Map<string, Function>;

/** Run JavaScript code directly (no TypeScript!) */
export function executeInline(hsvm: HareScriptVM, { func, param }: { func: string; param?: unknown }): Promise<unknown> {
  const compileOptions = {
    contextExtensions: [{ require }]
  };

  const key = (param === undefined ? `1_` : `2_`) + func;
  executeInlineMap ??= new Map;
  let tocall = executeInlineMap.get(key);
  if (!tocall) {
    /* When the keyword "await" is present in the function code, it needs to be run in an async function. For false
       positives, this might result in a somewhat slower execution, but no correctness problems.
    */
    if (func.indexOf("await") !== -1) {
      if (param !== undefined) {
        tocall = vm.compileFunction(`async function wrapper(vm, param) { ${func} }; return wrapper($vm, $param);`, ["$vm", "$param"], compileOptions);
      } else {
        tocall = vm.compileFunction(`async function wrapper(vm) { ${func} }; return wrapper($vm);`, ["$vm"], compileOptions);
      }
    } else {
      if (param !== undefined) {
        tocall = vm.compileFunction(func, ["vm", "param"], compileOptions);
      } else {
        tocall = vm.compileFunction(func, ["vm"], compileOptions);
      }
    }
    executeInlineMap.set(key, tocall);
  }
  return tocall(hsvm, param);
}

export function formatISO8601DateTime(_hsvm: HareScriptVM, params: {
  date: Date; options: {
    dateformat: "year" | "month" | "day" | "empty";
    timeformat: "hours" | "minutes" | "seconds" | "milliseconds" | "empty";
    timezone: string;
    extended: boolean;
  };
}) {
  if (params.date.getTime() <= defaultDateTime.getTime() || params.date.getTime() >= maxDateTimeTotalMsecs)
    return { result: "" };

  return {
    result: formatISO8601Date(params.date, {
      dateFormat: params.options.dateformat,
      timeFormat: params.options.timeformat,
      timeZone: params.options.timezone,
      extended: params.options.extended
    })
  };
}

export function localizeDateTime(_hsvm: HareScriptVM, params: {
  formatstring: string;
  date: Date;
  locale: string;
  timezone: string;
}) {
  if (params.date.getTime() <= defaultDateTime.getTime() || params.date.getTime() >= maxDateTimeTotalMsecs)
    return { result: "" };

  return {
    result: localizeDate(params.formatstring, params.date, params.locale, params.timezone || "UTC")
  };
}

//split off for testing purposes. should probably have a better name and move to some @webhare/... library
let countrycodes: string[] | undefined;
export function getBuiltinCountryList() {
  countrycodes ||= [...Object.keys(JSON.parse(readFileSync(backendConfig.installationRoot + "node_modules/country-list-js/data/iso_alpha_3.json", "utf8")))].sort();
  return countrycodes;
}

//TODO cache the country mapping - allow users to get a subset?
export function getCountryList(hsvm: HareScriptVM, { locales }: { locales: string[] }): Array<Record<string, string>> {
  const regionmaps = locales.map(lang => ({ lang, names: new Intl.DisplayNames(lang, { type: "region" }) }));
  return getBuiltinCountryList().map(code => ({
    code: code,
    ...Object.fromEntries(regionmaps.map(_ => [_.lang, _.names.of(code)]))
  }));
}

/* Source:
  curl https://www.loc.gov/standards/iso639-2/ISO-639-2_utf-8.txt | cut -d'|' -f3|sort|grep '^..$'|jq -c -R -s 'split("\n")[:-1]'
*/
const languagecodes = ["aa", "ab", "ae", "af", "ak", "am", "an", "ar", "as", "av", "ay", "az", "ba", "be", "bg", "bi", "bm", "bn", "bo", "br", "bs", "ca", "ce", "ch", "co", "cr", "cs", "cu", "cv", "cy", "da", "de", "dv", "dz", "ee", "el", "en", "eo", "es", "et", "eu", "fa", "ff", "fi", "fj", "fo", "fr", "fy", "ga", "gd", "gl", "gn", "gu", "gv", "ha", "he", "hi", "ho", "hr", "ht", "hu", "hy", "hz", "ia", "id", "ie", "ig", "ii", "ik", "io", "is", "it", "iu", "ja", "jv", "ka", "kg", "ki", "kj", "kk", "kl", "km", "kn", "ko", "kr", "ks", "ku", "kv", "kw", "ky", "la", "lb", "lg", "li", "ln", "lo", "lt", "lu", "lv", "mg", "mh", "mi", "mk", "ml", "mn", "mr", "ms", "mt", "my", "na", "nb", "nd", "ne", "ng", "nl", "nn", "no", "nr", "nv", "ny", "oc", "oj", "om", "or", "os", "pa", "pi", "pl", "ps", "pt", "qu", "rm", "rn", "ro", "ru", "rw", "sa", "sc", "sd", "se", "sg", "si", "sk", "sl", "sm", "sn", "so", "sq", "sr", "ss", "st", "su", "sv", "sw", "ta", "te", "tg", "th", "ti", "tk", "tl", "tn", "to", "tr", "ts", "tt", "tw", "ty", "ug", "uk", "ur", "uz", "ve", "vi", "vo", "wa", "wo", "xh", "yi", "yo", "za", "zh", "zu"];

export function getLanguageList(hsvm: HareScriptVM, { locales }: { locales: string[] }): Array<Record<string, string>> {
  const regionmaps = locales.map(lang => ({ lang, names: new Intl.DisplayNames(lang, { type: "language" }) }));
  return languagecodes.map(code => ({
    code: code,
    ...Object.fromEntries(regionmaps.map(_ => [_.lang, _.names.of(code)]))
  })).filter(_ => Object.values(_).some(v => v !== undefined));
}

export async function importDescribe(hsvm: HareScriptVM, { name }: { name: string }) {
  return (await hsvm.importedLibs.load(name)).describe();
}

export function importCall(hsvm: HareScriptVM, { name, lib, args }: { lib: string; name: string; args: unknown[] }) {
  const loaded = hsvm.importedLibs.getIfExists(lib) ?? throwError(`Library '${lib}' was not described yet`);
  return loaded.call(name, args);
}

//Find any Files/Blobs and serialize them
async function fixBlobs(hsvm: HareScriptVM, val: unknown) {
  const waiters = new Array<Promise<void>>;
  const retval = runReplacerRecursive(val, (orgValue) => {
    const stdType = stdTypeOf(orgValue);

    if (["File", "Blob"].includes(stdTypeOf(orgValue)) && !getWHType(orgValue)) { //Plain blobs, not WebHareMemoryBlob or WebHareDiskBlob
      //We may eventually build a WASM C++ BlobBase around Blobs so the HSVM can directly use them.
      //Until then, serialize them to a WebHareMemoryBlob here so APIs like generateXLSX are at least somewhat reachable
      const newVal = hsvm.allocateVariable();

      const newWaiter = Promise.withResolvers<void>();
      waiters.push(newWaiter.promise);

      WebHareMemoryBlob.fromBlob(orgValue as Blob).
        then(blob => {
          newVal.setBlob(blob);
          newWaiter.resolve();
        }).catch(e => newWaiter.reject(e)); //transfer the error to the main promise

      return newVal; //Replace the object with a HSVMVar
    }

    if (orgValue instanceof Uint8Array || orgValue instanceof ArrayBuffer || orgValue instanceof Buffer || orgValue[Marshaller])
      return orgValue;

    //keep recursing into plain objects but leave recognized stuff alone
    return stdType === "object" ? undefined : orgValue;
  });

  await Promise.all(waiters); //fills all the vars we created with actual blobs
  return retval;
}

export async function jsCall(hsvm: HareScriptVM, calljs: { lib: string; name: string; args: unknown[]; hscontext: HarescriptJSCallContext; options: CallJSOptions }) {
  const func = await importJSFunction<(...args: unknown[]) => unknown>(`${calljs.lib}#${calljs.name}`);
  if (calljs.hscontext.auth)
    updateAuditContext(toAuthAuditContext(calljs.hscontext.auth));

  const args = calljs.options.camelcase ? toCamelCase(calljs.args) : calljs.args;
  const retval = calljs.options.runinseparatework ? await runInSeparateWork(() => func(...args)) : await func(...args);
  //convert names before fixBlobs: it replaces blobs with HSVM variables, which toSnakeCase would see as objects to convert
  const recodedRetval = calljs.options.camelcase && typeof retval === 'object' ? toSnakeCase(retval) : retval;
  return await fixBlobs(hsvm, recodedRetval); //load blobs into memory as setJSValue is sync
}

export function startSeparatePrimary() {
  stashWork();
}
export function stopSeparatePrimary() {
  // Restore the stashed work, not waiting for the old connection to close
  popWork()?.then(() => { }, () => { });
}

export async function terminateHSVM(_hsvm: HareScriptVM, terminationValue: unknown) {
  _hsvm.terminationValue = terminationValue;
  _hsvm.shutdown();
}
