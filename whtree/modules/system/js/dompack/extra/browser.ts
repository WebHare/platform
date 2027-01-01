import { getBrowser } from "@webhare/dompack/src/browser";

export { parseUserAgent, type UserAgentInfo } from "@webhare/dompack/src/browser";

/** @deprecated Use getBrowser().name from \@webhare/dompack */
export function getName() {
  return getBrowser().name;
}
/** @deprecated Use getBrowser().version from \@webhare/dompack */
export function getVersion() {
  return getBrowser().version;
}
/** @deprecated Use getBrowser().platform from \@webhare/dompack */
export function getPlatform() {
  return getBrowser().platform;
}
/** @deprecated Use getBrowser().device from \@webhare/dompack */
export function getDevice() {
  return getBrowser().device;
}
/** @deprecated Use getBrowser().triplet from \@webhare/dompack */
export function getTriplet() {
  return getBrowser().triplet;
}
