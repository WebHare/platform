/* User management for `wh user`, the test users library and the user management application. Not exported through @webhare/auth (yet) */

import { loadlib } from "@webhare/harescript/src/contextvm";
import type { HSVMObject } from "@webhare/harescript/src/harescript";
import { convertWaitPeriodToDate, isValidEmail, type WaitPeriod } from "@webhare/std";
import { readRegistryKey } from "@webhare/services";
import { runInWork } from "@webhare/whdb";
import { lookupURL, openSite } from "@webhare/whfs";
import { getApplyTesterForURL } from "@webhare/whfs/src/applytester";
import { AuthenticationSettings, type AnyWRDSchema, type WRDSchemaLike, type WRDSchemaType } from "@webhare/wrd";
import type { SchemaTypeDefinition } from "@webhare/wrd/src/types";
import type { WRDAuthAccountStatus } from "./auth";
import { getAuditContext, writeAuthAuditEvent, type AuthAuditContext } from "./audit";
import { IdentityProvider, type WRDAuthSettings } from "./identity";
import { getAuthSettings } from "./settings";
import { prepAuthForURL, resolveLoginPageURL } from "./support";
import { ensureAuthObject, getAuthorizationInterface } from "./userrights";

/** wrdTag of the unit that receives new users if no unit is specified */
export const defaultUnitTag = "WHUSER_DEFAULTUNIT";
/** Title given to the default unit when it's created */
const defaultUnitTitle = "Users";

/** Expected failures (unknown user, unit or schema setup) that callers can report without a stack trace */
export class UserManagementError extends Error {
}

type UserMgmtSchema = WRDSchemaType<WRDSchemaLike["system:usermgmt"]>;

/** The usermgmt types (units, roles) of a schema containing users */
function getUserMgmtSchema<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>): UserMgmtSchema {
  return wrdSchema as unknown as UserMgmtSchema;
}

/** Untyped access to a schema containing users, as the attributes of its account type depend on the schema */
function getAnySchema<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>): AnyWRDSchema {
  return wrdSchema as unknown as AnyWRDSchema;
}

/** Authentication settings of a schema containing users */
export type UserAuthSettings = WRDAuthSettings & { loginAttribute: string };

/** Get the authentication settings of a schema containing users
 * @param wrdSchema - Schema containing the users
 * @throws UserManagementError if the schema doesn't exist or isn't configured for logins
 */
export async function getUserAuthSettings<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>): Promise<UserAuthSettings> {
  if (!await wrdSchema.exists())
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' does not exist`);

  const authSettings = await getAuthSettings(wrdSchema);
  if (!authSettings)
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' is not configured for authentication`);
  if (!authSettings.loginAttribute)
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' has no login attribute`);
  return { ...authSettings, loginAttribute: authSettings.loginAttribute };
}

/** The password attribute, if it stores authentication settings */
function getPasswordAttribute(authSettings: WRDAuthSettings): string | null {
  return authSettings.passwordIsAuthSettings ? authSettings.passwordAttribute : null;
}

/** Description of a user, safe to show (no password hashes or TOTP secrets) */
export interface UserDescription {
  wrdId: number;
  wrdGuid: string;
  login: string;
  /** Email address, if the schema has a separate email attribute. Otherwise the login is the email address (or there's none) */
  email: string | null;
  unit: { wrdId: number; wrdTag: string; wrdTitle: string } | null;
  accountStatus: WRDAuthAccountStatus["status"] | null;
  language: string | null;
  wrdCreated: Temporal.Instant | null;
  wrdClosed: Temporal.Instant | null;
  has2FA: boolean;
  lastPasswordChange: Temporal.Instant | null;
}

async function findByLogin<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, authSettings: UserAuthSettings, login: string, historyMode: "now" | "all"): Promise<number | null> {
  const matches = await getAnySchema(wrdSchema).query(authSettings.accountType)
    .select("wrdId")
    .where(authSettings.loginAttribute, "=", login, { matchCase: false })
    .historyMode(historyMode)
    .execute() as number[];
  if (matches.length > 1)
    throw new UserManagementError(`Multiple users have login '${login}' in schema '${wrdSchema.tag}'`);
  return matches[0] ?? null;
}

/** Find a user
 * @param wrdSchema - Schema to search
 * @param spec - The user's login, wrdId or wrdGuid
 * @returns The user's wrdId, or null if no current user matches
 * @throws If the spec matches one user by wrdId or wrdGuid and another by login
 */
export async function findUser<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, spec: string): Promise<number | null> {
  const authSettings = await getUserAuthSettings(wrdSchema);
  if (!spec.trim())
    return null; //WRD would match an empty login with users that have no login at all
  const byLogin = await findByLogin(wrdSchema, authSettings, spec, "now");
  const isId = /^[1-9]\d*$/.test(spec); //No leading zeros: '0012' can only be a login, not user #12
  if (!isId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(spec))
    return byLogin;

  const [byId] = await getAnySchema(wrdSchema).query(authSettings.accountType)
    .select("wrdId")
    .where(isId ? "wrdId" : "wrdGuid", "=", isId ? parseInt(spec) : spec.toLowerCase())
    .execute() as number[];
  /* Logins needn't be email addresses (eg. employee numbers), so a login can look like the id of another user. Don't
     pick one: these users are about to have their password reset or 2FA disabled */
  if (byId && byLogin && byId !== byLogin)
    throw new UserManagementError(`'${spec}' is the login of user #${byLogin} and the id of user #${byId} in schema '${wrdSchema.tag}'. Specify the user by its wrdGuid`);
  return byId ?? byLogin;
}

/** Find a user, throwing if it doesn't exist
 * @param wrdSchema - Schema to search
 * @param spec - The user's login, wrdId or wrdGuid
 * @returns The user's wrdId
 */
export async function getUser<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, spec: string): Promise<number> {
  const userId = await findUser(wrdSchema, spec);
  if (!userId)
    throw new UserManagementError(`No user '${spec}' in schema '${wrdSchema.tag}'`);
  return userId;
}

async function getAuthenticationSettings<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, authSettings: UserAuthSettings, userId: number): Promise<AuthenticationSettings | null> {
  const passwordAttribute = getPasswordAttribute(authSettings);
  if (!passwordAttribute)
    return null;
  return await getAnySchema(wrdSchema).getFields(authSettings.accountType, userId, passwordAttribute, { historyMode: "all" }) as AuthenticationSettings | null;
}

async function hasAttribute<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, type: string, tag: string): Promise<boolean> {
  return (await getAnySchema(wrdSchema).getType(type).listAttributes()).some(_ => _.tag === tag);
}

/** Get a user's language, if the schema stores one */
async function getUserLanguage<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, userId: number): Promise<string | null> {
  const authSettings = await getAuthSettings(wrdSchema);
  if (!authSettings)
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' is not configured for authentication`);
  if (!await hasAttribute(wrdSchema, authSettings.accountType, "wrdLanguage"))
    return null;
  return await getAnySchema(wrdSchema).getFields(authSettings.accountType, userId, "wrdLanguage", { historyMode: "all" }) as string || null;
}

/** Describe a user
 * @param wrdSchema - Schema containing the user
 * @param userId - The user's wrdId
 */
export async function describeUser<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, userId: number): Promise<UserDescription> {
  const authSettings = await getUserAuthSettings(wrdSchema);
  const user = await getAnySchema(wrdSchema).getFields(authSettings.accountType, userId, {
    wrdId: "wrdId",
    wrdGuid: "wrdGuid",
    wrdCreated: "wrdCreated",
    wrdClosed: "wrdClosed",
    login: authSettings.loginAttribute,
    ...(authSettings.emailAttribute ? { email: authSettings.emailAttribute } : {}),
    ...(authSettings.hasWhuserUnit ? { unit: "whuserUnit" } : {}),
    ...(authSettings.hasAccountStatus ? { accountStatus: "wrdauthAccountStatus" } : {}),
    ...(await hasAttribute(wrdSchema, authSettings.accountType, "wrdLanguage") ? { language: "wrdLanguage" } : {}),
  }, { historyMode: "all" }) as {
    wrdId: number;
    wrdGuid: string;
    wrdCreated: Temporal.Instant | null;
    wrdClosed: Temporal.Instant | null;
    login: string;
    email?: string;
    unit?: number | null;
    accountStatus?: WRDAuthAccountStatus | null;
    language?: string;
  };

  const unit = user.unit ? await getUserMgmtSchema(wrdSchema).getFields("whuserUnit", user.unit, ["wrdId", "wrdTag", "wrdTitle"], { historyMode: "all" }) : null;
  const authenticationSettings = await getAuthenticationSettings(wrdSchema, authSettings, userId);
  return {
    wrdId: user.wrdId,
    wrdGuid: user.wrdGuid,
    login: user.login,
    email: user.email || null,
    unit,
    accountStatus: user.accountStatus?.status ?? null,
    language: user.language || null,
    wrdCreated: user.wrdCreated,
    wrdClosed: user.wrdClosed,
    has2FA: authenticationSettings?.hasTOTP() ?? false,
    lastPasswordChange: authenticationSettings?.getLastPasswordChange() ?? null
  };
}

/** Look up a unit or role by wrdTag or title (case insensitive) */
async function lookupByTagOrTitle<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, type: "whuserUnit" | "whuserRole", spec: string): Promise<number> {
  const what = type === "whuserUnit" ? "unit" : "role";
  if (!spec.trim())
    throw new UserManagementError(`The ${what} to look up cannot be empty`); //WRD would match an empty tag with all units or roles without a tag
  const userMgmtSchema = getUserMgmtSchema(wrdSchema);
  const matches = new Set([
    ...await userMgmtSchema.query(type).where("wrdTag", "=", spec).select("wrdId").execute(),
    ...await userMgmtSchema.query(type).where("wrdTitle", "=", spec, { matchCase: false }).select("wrdId").execute()
  ]);
  if (matches.size === 0)
    throw new UserManagementError(`No ${what} with tag or title '${spec}' in schema '${wrdSchema.tag}'`);
  if (matches.size > 1)
    throw new UserManagementError(`Multiple ${what}s match '${spec}' in schema '${wrdSchema.tag}'`);
  return [...matches][0];
}

export interface GrantOptions {
  /** Global rights to grant, eg. system:sysop */
  rights?: string[];
  /** Roles to grant, by wrdTag or title */
  roles?: string[];
  /** Allow the user to grant the rights to others. Doesn't apply to roles */
  withGrantOption?: boolean;
  /** Comment stored with the grants */
  comment: string;
}

/** Set up the authorization objects of a user created through the WRD API, and grant it rights and roles. Requires open
 *  work, and a schema with units
 * @param wrdSchema - Schema containing the user
 * @param userId - The user's wrdId
 * @param options - Rights and roles to grant
 */
export async function setupUserAuthorization<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, userId: number, options: GrantOptions): Promise<void> {
  //Look up the roles first so we can fail before granting anything
  const roleIds: number[] = [];
  for (const role of options.roles ?? [])
    roleIds.push(await lookupByTagOrTitle(wrdSchema, "whuserRole", role));

  await ensureAuthObject(getAuthorizationInterface(userId));

  /* We created the user (and maybe its unit) through the raw WRD API, which doesn't build the authorization objects the
     usermgmt UI needs. Sync them (both the user and its unit) so eg. New User/New Role stay enabled on the unit */
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema(wrdSchema.tag);
  const userApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  await userApi.SyncUserAfterUpdate(userId);
  if (!options.rights?.length && !roleIds.length)
    return;

  /* There's no TS API to grant rights and roles yet, so we use the HareScript APIs. We grant as the override user
     (which is created at startup and always has system:sysop) as granting roles requires system:manageroles */
  const grantor = await loadlib("mod::system/lib/internal/backend/users.whlib").EnsureCreatedMagicSysop("<overrideuser>");
  const grantee = await userApi.GetUser(userId);

  for (const right of options.rights ?? [])
    await grantor.UpdateGrant("grant", right, 0, grantee, { comment: options.comment, ...(options.withGrantOption ? { withgrantoption: true } : {}) });

  for (const roleId of roleIds) {
    const roleAuthObjectId = await (await userApi.GetRole(roleId) as HSVMObject).$get<number>("authobjectid");
    if (!roleAuthObjectId)
      throw new Error(`Role #${roleId} has no corresponding authobject`);
    await grantor.UpdateRoleGrant("grant", roleAuthObjectId, grantee, { comment: options.comment });
  }
}

/** Ensure the default unit for new users exists. Requires open work
 * @returns The id of the default unit
 */
export async function ensureDefaultUnit<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>): Promise<number> {
  const userMgmtSchema = getUserMgmtSchema(wrdSchema);
  const unitId = await userMgmtSchema.search("whuserUnit", "wrdTag", defaultUnitTag);
  if (unitId)
    return unitId;

  //A closed unit still holds the tag. Don't reopen it, an admin closed it for a reason
  if (await userMgmtSchema.search("whuserUnit", "wrdTag", defaultUnitTag, { historyMode: "all" }))
    throw new UserManagementError(`The unit tagged ${defaultUnitTag} in schema '${wrdSchema.tag}' is closed. Specify the unit to use, or reopen it`);

  /* Units with the same parent must have different titles (the HareScript user API enforces this). Don't guess whether
     an existing 'Users' unit (eg. created by an older `wh users adduser`) may receive new users */
  const sameTitle = await userMgmtSchema.query("whuserUnit")
    .select("wrdId")
    .where("wrdLeftEntity", "=", null)
    .where("wrdTitle", "=", defaultUnitTitle, { matchCase: false })
    .execute();
  if (sameTitle.length)
    throw new UserManagementError(`Schema '${wrdSchema.tag}' already has a unit '${defaultUnitTitle}' that isn't tagged ${defaultUnitTag}. Specify the unit to use, or give the unit that should receive new users the tag ${defaultUnitTag}`);

  return await userMgmtSchema.insert("whuserUnit", { wrdTag: defaultUnitTag, wrdTitle: defaultUnitTitle });
}

export interface CreateUserOptions {
  /** Initial password. Without a password the user can't log in until it's set (eg. with a password reset link) */
  password?: string;
  /** Unit to place the user in, by wrdTag or title. Defaults to the default unit (tagged WHUSER_DEFAULTUNIT) */
  unit?: string;
  /** Grant the user system:sysop (with grant option) */
  sysop?: boolean;
  /** Information about the source and actors of this request, for the audit log */
  authAuditContext?: AuthAuditContext;
}

/** Create a user
 * @param wrdSchema - Schema to create the user in
 * @param login - Login name. If it's an email address and the schema has a separate email attribute, the email address is set too
 * @param options - Password, unit and rights for the new user
 * @returns The new user's wrdId
 */
export async function createUser<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, login: string, options?: CreateUserOptions): Promise<number> {
  const authSettings = await getUserAuthSettings(wrdSchema);
  const anySchema = getAnySchema(wrdSchema);
  const attrs = await anySchema.getType(authSettings.accountType).listAttributes();
  const passwordAttribute = getPasswordAttribute(authSettings);
  //The attribute we copy the login to, if it's an email address
  const emailAttr = authSettings.emailAttribute && authSettings.emailAttribute !== authSettings.loginAttribute ? attrs.find(_ => _.tag === authSettings.emailAttribute) : undefined;

  login = login.trim();
  if (!login)
    throw new UserManagementError(`The login name cannot be empty`);
  if (attrs.some(_ => _.tag === authSettings.loginAttribute && _.attributeType === "email") && !isValidEmail(login))
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' uses email addresses to log in, and '${login}' isn't a valid email address`);
  //Rights and roles are managed through units, so a schema without units can't grant them
  if (!authSettings.hasWhuserUnit && (options?.unit !== undefined || options?.sysop))
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' has no units, so its users cannot be placed in a unit or be granted rights`);
  if (options?.password !== undefined && !passwordAttribute)
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' does not store passwords as authentication settings`);

  let authenticationSettings: AuthenticationSettings | undefined;
  if (options?.password !== undefined) {
    authenticationSettings = new AuthenticationSettings;
    await authenticationSettings.updatePassword(options.password);
  }

  const rights = options?.sysop ? ["system:sysop"] : [];

  /* Hold the usermgmt mutex (the same one the HareScript userApi->Create* takes) for the whole transaction so concurrent
     creations can't create the same login or default unit twice */
  return await runInWork(async () => {
    if (await findByLogin(wrdSchema, authSettings, login, "now"))
      throw new UserManagementError(`A user with login '${login}' already exists in schema '${wrdSchema.tag}'`);
    //Never reuse the login of a closed user that's still retained, although WRD (and the email check below) would allow it
    const closedUsers = await anySchema.query(authSettings.accountType)
      .select("wrdId")
      .where(authSettings.loginAttribute, "=", login, { matchCase: false })
      .historyMode("all")
      .execute();
    if (closedUsers.length)
      throw new UserManagementError(`A closed user with login '${login}' already exists in schema '${wrdSchema.tag}'. The logins of closed users can't be reused`);

    //Check the email attribute we copy the login to, so these fail with an explanation instead of a WRD validation error
    const setEmail = Boolean(emailAttr && isValidEmail(login));
    if (emailAttr?.isRequired && !setEmail)
      throw new UserManagementError(`WRD schema '${wrdSchema.tag}' requires an email address, and '${login}' isn't a valid email address`);
    if (setEmail && emailAttr!.isUnique) {
      const sameEmail = await anySchema.query(authSettings.accountType)
        .select("wrdId")
        .where(emailAttr!.tag, "=", login, { matchCase: false })
        .execute(); //Only current users: WRD frees a unique value when its entity is closed, so closed users don't block it
      if (sameEmail.length)
        throw new UserManagementError(`A user with email address '${login}' already exists in schema '${wrdSchema.tag}'`);
    }

    const unitId = authSettings.hasWhuserUnit ? options?.unit !== undefined ? await lookupByTagOrTitle(wrdSchema, "whuserUnit", options.unit) : await ensureDefaultUnit(wrdSchema) : null;
    const wrdId = await anySchema.insert(authSettings.accountType, {
      [authSettings.loginAttribute]: login,
      ...(setEmail ? { [emailAttr!.tag]: login } : {}),
      ...(authenticationSettings ? { [passwordAttribute!]: authenticationSettings } : {}),
      ...(unitId ? { whuserUnit: unitId } : {}),
      ...(authSettings.hasAccountStatus ? { wrdauthAccountStatus: { status: "active", since: Temporal.Now.instant() } } : {})
    });

    if (unitId)
      await setupUserAuthorization(wrdSchema, wrdId, { rights, withGrantOption: true, comment: "Granted when the user was created" });

    await writeAuthAuditEvent(wrdSchema, {
      type: "platform:createuser",
      entity: wrdId,
      entityLogin: login,
      data: { unit: unitId, rights },
      ...(options?.authAuditContext ?? getAuditContext())
    });

    return wrdId;
  }, { mutex: "wrd:usermgmt" });
}

/** Disable a user's two-factor authentication (TOTP), including its backup codes
 * @param wrdSchema - Schema containing the user
 * @param userId - The user's wrdId
 * @param options - Audit context
 */
export async function disableSecondFactor<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, userId: number, options?: { authAuditContext?: AuthAuditContext }): Promise<void> {
  const authSettings = await getUserAuthSettings(wrdSchema);
  //Hold the mutex the login pages take to validate a second factor, so a concurrent login can't write back the TOTP we're removing
  await runInWork(async () => {
    const authenticationSettings = await getAuthenticationSettings(wrdSchema, authSettings, userId);
    if (!authenticationSettings?.hasTOTP()) {
      const login = await getAnySchema(wrdSchema).getFields(authSettings.accountType, userId, authSettings.loginAttribute, { historyMode: "all" }) as string;
      throw new UserManagementError(`User '${login}' has no two-factor authentication set up`);
    }

    authenticationSettings.clearTOTP();
    await getAnySchema(wrdSchema).update(authSettings.accountType, userId, { [getPasswordAttribute(authSettings)!]: authenticationSettings });
    await writeAuthAuditEvent(wrdSchema, {
      type: "platform:secondfactor.disabled",
      entity: userId,
      ...(options?.authAuditContext ?? getAuditContext())
    });
  }, { mutex: `wrd:auth.2fa.${userId}` });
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

/** Create a link with which a user can set a new password, for `wh user reset-password` and the 'Get reset link' action
 *  in the user management application. The link points to the login page of the site at siteURL (or to siteURL itself
 *  if the site has no login page), in the user's language
 * @param wrdSchema - Schema containing the user
 * @param userId - The user's wrdId
 * @param siteURL - URL of a page on the site that should handle the password reset. Its wrdauth configuration must use the user's schema
 * @param options - Expiry, verification code and audit context
 * @returns The link, the verification code (if requested) and when the link expires
 */
export async function createPasswordResetLink<S extends SchemaTypeDefinition>(wrdSchema: WRDSchemaType<S>, userId: number, siteURL: string, options?: PasswordResetLinkOptions): Promise<{ link: string; verifier: string | null; expires: Temporal.Instant }> {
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
