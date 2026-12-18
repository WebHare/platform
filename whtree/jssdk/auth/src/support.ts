import type { SchemaTypeDefinition } from "@webhare/wrd/src/types";
import type { WRDSchema, WRDSchemaLike, WRDSchemaType } from "@webhare/wrd";
import { getApplyTesterForObject, getApplyTesterForURL, type WRDAuthPluginSettings } from "@webhare/whfs/src/applytester";
import { getIdCookieName } from "./cookie-support";
import type { ServersideCookieOptions } from "@webhare/dompack/src/cookiebuilder";
import { getSchemaSettings } from "@webhare/wrd/src/settings";
import { updateURL } from "@webhare/std";
import { openFolder, openSite } from "@webhare/whfs";
import { whconstant_whfsid_webharebackend } from "@mod-system/js/internal/webhareconstants";
export { getAuthSettings } from "./settings";

export type WRDAuthLoginSettings = {
  /** Expire normal login after this time (milliseconds) */
  expireLogin: number;
  /** Expire persistent login after this time (milliseconds) */
  expirePersistentLogin: number;
  /** Expire third party login after this time (milliseconds) */
  expireThirdPartyLogin: number;
  /** Round long logins to this time of the day (milliseconds) */
  roundLongLoginsTo: number;
  /** Round long logins in this timezone */
  roundLongLoginsTZ: string;
  /** Minimum duration of sessions when rounding (milliseconds) */
  roundMinDuration: number;
  /** Duration of access tokens handed out over OAuth2 (milliseconds). If not set, falls back to defaultAccessTokenExpiry (7 days) */
  apiTokenDuration?: number;
  /** Act as an OpenID Connect provider (offer openid-configuration metadata, ID tokens and userinfo). Plain OAuth2 doesn't require this */
  openIdServer?: boolean;
};

export const defaultWRDAuthLoginSettings: WRDAuthLoginSettings = {
  expireLogin: 86400 * 1000, // 1 day
  expirePersistentLogin: 30 * 86400 * 1000, //30 days
  expireThirdPartyLogin: 86400 * 1000, // 1 day
  roundLongLoginsTo: 4 * 3600 * 1000, // 4 am (set to -1 to disable rounding)
  roundLongLoginsTZ: "Europe/Amsterdam", // default timezone for rounding
  roundMinDuration: 3 * 3600 * 1000, // sessions last at least 3 hours
};

/** Default duration of API/OAuth2 access tokens if neither the token request nor loginSettings.apiTokenDuration specify one (milliseconds) */
export const defaultAccessTokenExpiry = 7 * 86400 * 1000; // 7 days

export type WRDDynamicRegistrationSettings = {
  /** Is dynamic registration currently enabled for any client. MCP clients can also register when it's disabled (see mcp) */
  enabled: boolean;
  /** Registration of MCP clients, which is available for every schema that has MCP servers */
  mcp?: {
    /** Let MCP clients register themselves. Defaults to true */
    enabled?: boolean;
    /** Redirect URIs (URLPatterns) MCP clients may register in addition to those in mod::platform/data/facts/mcp-clients.yml */
    extraRedirectURIs?: string[];
  };
};

export type WRDDynamicClientRegistration = {
  request: Record<string, unknown>;
  clientIp: string;
  /** Registered as an MCP client while the schema's dynamic registration was disabled. It can only get tokens for the
      schema's MCP servers */
  mcpOnly?: true;
  registrationAccessTokenHash?: string;
};

export type PrepAuthResult = {
  error: string;
} | {
  cookies: {
    idCookie: string;
    ignoreCookies: string[];
    secure: boolean;
    cookieSettings: ServersideCookieOptions;
    cookieName: string;
  };
  settings: WRDAuthPluginSettings & {
    wrdSchema: string;
  };
};

/** Get the tag of the primary user management schema (the one used to log into the WebHare backend) */
export async function getPrimaryUserSchemaTag(): Promise<string> {
  //The wrdAuth settings of the backend site, like GetPrimaryWebhareAuthPlugin in HareScript
  const backend = await getApplyTesterForObject(await openFolder(whconstant_whfsid_webharebackend));
  const wrdSchema = (await backend.getWRDAuth())?.wrdSchema;
  if (!wrdSchema)
    throw new Error("The WebHare backend has no WRD schema for its users");
  return wrdSchema;
}

//We're making this entrypoint explicit to find dangerous paths later (eg these do not consider clientwebserver id which might make URL interpretation complex?)
export async function prepAuthForURL(url: string, cookieName: string | null) {
  const applytester = await getApplyTesterForURL(url);
  if (!applytester)
    throw new Error(`No applytester found for URL ${url}`);

  const settings = await applytester?.getWRDAuth();
  if (!settings?.wrdSchema)
    return { error: "No WRD schema defined for URL " + url };

  return prepAuth({ ...settings, reportedCookieName: cookieName, secureRequest: url.startsWith("https:") });
}

export type WRDAuthPluginSettings_Request = WRDAuthPluginSettings & {
  secureRequest: boolean;
  reportedCookieName: string | null;
};

//TODO Maybe we shouldn't event accept url-as-string at all
export function prepAuth(settings: WRDAuthPluginSettings_Request): PrepAuthResult {
  if (!settings?.wrdSchema)
    return { error: "No WRD schema defined" };
  if (settings.supportObjectName && !settings.customizer)
    return { error: "supportobjectname= is set but customizer= is not. This may imply critical login restrictions/data have not been ported for WH 5.8" };
  if (!settings?.wrdSchema)
    return { error: "Unable to find id token cookie/wrdauth settings" };

  if (settings.reportedCookieName && settings.reportedCookieName !== settings.cookieName)
    return { error: `WRDAUTH: login offered a different cookie name than expected: ${settings.reportedCookieName} instead of ${settings.cookieName}` };

  //FIXME webdesignplugin.whlib rewrites the cookiename if the server is not hosted in port 80/443, our authcode should do so too ?
  const { idCookie, ignoreCookies } = getIdCookieName(settings, settings.secureRequest);

  const cookieSettings: ServersideCookieOptions = {
    httpOnly: true, //XSS protection
    secure: settings.secureRequest, //mirror secure if the request was
    path: "/", //we don't support limiting WRD cookies to subpaths as various helper pages are at /.wh/
    sameSite: !settings.secureRequest && settings.sameSite === "None" ? "Lax" : settings.sameSite, //Browsers reject SameSite=None cookies without Secure
  };

  return {
    cookies: {
      idCookie,
      ignoreCookies,
      secure: settings.secureRequest,
      cookieSettings,
      cookieName: settings.cookieName,
    },
    settings: settings as WRDAuthPluginSettings & { wrdSchema: string }, //as we verified this to be not-null
  };
}

export async function getUserValidationSettings<T extends SchemaTypeDefinition>(wrdschema: WRDSchemaType<T>, unit: number | null): Promise<string> {
  const s = wrdschema as unknown as WRDSchema<WRDSchemaLike["system:usermgmt"]>;

  if (unit) {
    let maxDepth = 16;
    while (unit && --maxDepth > 0) {
      const unitInfo = await s.getFields("whuserUnit", unit, ["wrdLeftEntity", "overridePasswordchecks", "passwordchecks"]);
      if (unitInfo.overridePasswordchecks) {
        return unitInfo.passwordchecks;
      }
      unit = unitInfo.wrdLeftEntity as number | null; //the 'as' resolves the ambiguity TS sees in the loop
    }
  }
  return (await getSchemaSettings(s, ["passwordValidationChecks"])).passwordValidationChecks;
}

export function calculateWRDSessionExpiry(loginSettings: WRDAuthLoginSettings, now: Temporal.Instant, expiryTime: number): Temporal.Instant {
  if (!(expiryTime > 0))
    throw new Error(`Invalid expiry time configured`);

  //First we add the requested expiryTime to the base time
  const expiry = now.add({ milliseconds: expiryTime });
  if (!(loginSettings.roundLongLoginsTo >= 0))
    return expiry;

  /* Rounding is enabled - this is the default!

     If adding expiryTime changes the date, we generally round down to the 'PlainTime' expressed by round_longlogins_to
     so we don't suddenly abort your session X days later at exactly 24 hours of your last login. We try to end a session during
     your likely down time (at 'night') but we have a minimum time to help you in case you log in just before the rounding time
     (because if you login during the minimum time window... you're either on a night owl hacking session or fixing something
     that's broken and we don't want to kick you out at 4am after grumpily logging in at 3:30am.

     This does mean that a session can actually last *longer* than the expiry time as we would now round *up* towards the login time
     one day later */
  const toRound = expiry.add({ milliseconds: loginSettings.roundMinDuration });
  const localizedToRound = toRound.toZonedDateTimeISO(loginSettings.roundLongLoginsTZ);
  const wasNextDay = (localizedToRound.epochMilliseconds - localizedToRound.startOfDay().epochMilliseconds) < loginSettings.roundLongLoginsTo;

  const nightlyTarget = localizedToRound.startOfDay().subtract({ days: wasNextDay ? 1 : 0 }).add({ milliseconds: loginSettings.roundLongLoginsTo });

  return nightlyTarget.epochMilliseconds > now.epochMilliseconds ? nightlyTarget.toInstant() : expiry;
}

export function getAuthPageURL(url: string, vars?: Record<string, string>): URL {
  const parsed = new URL(url);
  return updateURL(parsed.origin + "/.wh/common/authpages/", {
    pathname: parsed.pathname !== '/' ? parsed.pathname.substring(1) : null,
    ...vars
  });
}

/** Joins a path to a URL, eliminating any double slash (similar to NodeJS path.join)
 * @param baseurl - URL to join to
 * @param path - Path to join. May not contain '.' or '..' segments in the path
 * @returns Joined URL, with a single slash between both parts
*/
export function joinURL(baseurl: string, path: string) {
  const pathtoks = path.match(/([^?#]*)(.*)/)!; //this will always return something
  if (pathtoks[1].match(/(\/\/)|:/))
    throw new Error(`Invalid path to merge with: ${path}`);
  //look for any . or .. path segments
  if (("/" + path + "/").match(/\/\.\.?\//))
    throw new Error(`Invalid path to merge with: ${path}`);

  if (baseurl.endsWith("/"))
    baseurl = baseurl.substring(0, baseurl.length - 1);
  return baseurl + (path.startsWith("/") ? path : "/" + path);
}

/** Resolve the loginPage setting of a wrdauth configuration to an absolute URL. Follows the rules of the HareScript
 * wrdauth plugin (ParseRelativePath and __RedirectToLogin):
 * - `currentsite::<path>`: path inside the current site, a trailing slash is added
 * - `site::<sitename>/<path>`: path inside another site
 * - `/<path>`: path on the server hosting the current site
 * @param loginPage - The loginPage setting
 * @param currentWebRoot - Webroot of the site the wrdauth configuration applies to
 * @returns Absolute URL of the login page
 */
export async function resolveLoginPageURL(loginPage: string, currentWebRoot: string): Promise<string> {
  if (!loginPage)
    throw new Error(`No loginPage configured`);

  if (loginPage.startsWith("currentsite::")) {
    const url = joinURL(currentWebRoot, loginPage.substring(13));
    return url.endsWith("/") ? url : url + "/";
  }

  if (loginPage.startsWith("site::")) {
    const targeted = loginPage.match(/^site::([^/]+)\/(.*)$/);
    if (!targeted)
      throw new Error(`Invalid loginPage '${loginPage}'`);

    const site = await openSite(targeted[1]);
    if (!site.webRoot)
      throw new Error(`loginPage '${loginPage}' is not on a published website`);

    return joinURL(site.webRoot, targeted[2]);
  }

  if (loginPage.startsWith("/"))
    return new URL(loginPage, currentWebRoot).href;

  throw new Error(`Invalid loginPage '${loginPage}'`);
}
