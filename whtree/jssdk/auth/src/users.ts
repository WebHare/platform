/* User management for the user management application. Not exported through @webhare/auth (yet) */

import { convertWaitPeriodToDate, type WaitPeriod } from "@webhare/std";
import { readRegistryKey } from "@webhare/services";
import { lookupURL, openSite } from "@webhare/whfs";
import { getApplyTesterForURL } from "@webhare/whfs/src/applytester";
import type { AnyWRDSchema, WRDSchemaType } from "@webhare/wrd";
import type { SchemaTypeDefinition } from "@webhare/wrd/src/types";
import type { AuthAuditContext } from "./audit";
import { IdentityProvider } from "./identity";
import { getAuthSettings } from "./settings";
import { prepAuthForURL, resolveLoginPageURL } from "./support";

/** Expected failures (unknown user, unit or schema setup) that callers can report without a stack trace */
export class UserManagementError extends Error {
}

/** Untyped access to a schema containing users, as the attributes of its account type depend on the schema */
function getAnySchema<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>): AnyWRDSchema {
  return wrdSchema as unknown as AnyWRDSchema;
}

/** Get the language of a user, if the account type has a wrdLanguage attribute and it's set */
async function getUserLanguage<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, userId: number): Promise<string | null> {
  const authSettings = await getAuthSettings(wrdSchema);
  if (!authSettings)
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' is not configured for authentication`);

  const anySchema = getAnySchema(wrdSchema);
  if (!(await anySchema.getType(authSettings.accountType).listAttributes()).some(_ => _.tag === "wrdLanguage"))
    return null;
  const user = await anySchema.getFields(authSettings.accountType, userId, { language: "wrdLanguage" }, { historyMode: "all" }) as { language: string } | null;
  return user?.language || null;
}

/** Get the wrdauth settings of the site that should handle password resets at siteURL
 * @param siteURL - URL of a page on the site
 * @throws UserManagementError if the URL isn't hosted by this WebHare or has no usable wrdauth configuration
 */
export async function getPasswordResetSiteSettings(siteURL: string) {
  if (!URL.canParse(siteURL))
    throw new UserManagementError(`Cannot reset passwords at '${siteURL}': it isn't a valid URL`);
  //prepAuthForURL throws if no site hosts the URL. Check that first, so other errors aren't mistaken for this one
  if (!await getApplyTesterForURL(siteURL))
    throw new UserManagementError(`Cannot reset passwords at '${siteURL}': it isn't hosted by this WebHare`);
  const prepped = await prepAuthForURL(siteURL, null);
  if ("error" in prepped)
    throw new UserManagementError(`Cannot reset passwords at '${siteURL}': ${prepped.error}`);
  return prepped.settings;
}

/** Get the URL of the page handling password resets for the site at siteURL: its login page, if it has one, like the
 *  HareScript wrdauth plugin does */
async function getPasswordResetTargetURL(siteURL: string, loginPage: string | null): Promise<string> {
  if (!loginPage)
    return siteURL;

  const siteId = (await lookupURL(new URL(siteURL)))?.site;
  const webRoot = siteId ? (await openSite(siteId)).webRoot : null;
  if (!webRoot)
    throw new UserManagementError(`Cannot find the site containing '${siteURL}'`);
  try {
    const loginPageURL = await resolveLoginPageURL(loginPage, webRoot);
    //HareScript's wrdauth plugin always adds a trailing slash to a currentsite:: login page, so the page doesn't have to redirect (and drop the token)
    return loginPage.startsWith("currentsite::") && !loginPageURL.endsWith("/") ? loginPageURL + "/" : loginPageURL;
  } catch (e) {
    throw new UserManagementError(`Cannot find the login page for '${siteURL}': ${(e as Error).message}`);
  }
}

export interface PasswordResetLinkOptions {
  /** When the link expires. Defaults to the site's configured passwordResetLifetime, or 3 days. Unlike there, 0 doesn't mean the default: it must be in the future */
  expires?: WaitPeriod;
  /** Require a separate verification code, which you should send to the user through a different channel than the link */
  withCode?: boolean;
  /** Information about the source and actors of this request, for the audit log */
  authAuditContext?: AuthAuditContext;
}

/** Create a link with which a user can set a new password, for the 'Get reset link' action in the user management
 *  application. The link points to the login page of the site at siteURL (or to siteURL itself if the site has no
 *  login page), in the user's language
 * @param wrdSchema - Schema containing the user
 * @param userId - The user's wrdId
 * @param siteURL - URL of a page on the site that should handle the password reset. Its wrdauth configuration must use the user's schema
 * @param options - Expiry, verification code and audit context
 * @returns The link and the verification code (if requested)
 */
export async function createPasswordResetLink<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, userId: number, siteURL: string, options?: PasswordResetLinkOptions): Promise<{ link: string; verifier: string | null }> {
  const settings = await getPasswordResetSiteSettings(siteURL);
  if (settings.wrdSchema !== wrdSchema.tag)
    throw new UserManagementError(`'${siteURL}' uses WRD schema '${settings.wrdSchema}' for logins, not '${wrdSchema.tag}'`);

  if (options?.expires !== undefined && convertWaitPeriodToDate(options.expires).getTime() <= Date.now())
    throw new UserManagementError(`The password reset link must expire in the future`);

  //Open the link in the language of the user. Like the backend, use the default language for new users if they have none
  const language = await getUserLanguage(wrdSchema, userId)
    || await readRegistryKey("system:userrights.newuserdefaults_language")
    || "en";

  return await new IdentityProvider(wrdSchema).createPasswordResetLink(await getPasswordResetTargetURL(siteURL, settings.loginPage), userId, {
    //A configured lifetime of 0 means the default, as it does in HareScript
    expires: options?.expires ?? (settings.passwordResetLifetime ?? 0) * 60_000,
    separateCode: options?.withCode,
    prefix: options?.withCode ? "VC" : undefined,
    selfHosted: true,
    lang: language,
    authAuditContext: options?.authAuditContext
  });
}
