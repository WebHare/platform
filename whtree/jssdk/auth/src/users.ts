/* User management for the `wh user` command. Not exported through @webhare/auth (yet) */

import { loadlib } from "@webhare/harescript/src/contextvm";
import type { HSVMObject } from "@webhare/harescript/src/harescript";
import { convertWaitPeriodToDate, isValidEmail, updateURL, type WaitPeriod } from "@webhare/std";
import { readRegistryKey } from "@webhare/services";
import { runInWork } from "@webhare/whdb";
import { lookupURL, openSite } from "@webhare/whfs";
import { AuthenticationSettings, wrd, type WRDSchemaLike, type WRDSchemaType } from "@webhare/wrd";
import type { WRDAuthAccountStatus } from "./auth";
import { writeAuthAuditEvent, type AuthAuditContext } from "./audit";
import { IdentityProvider } from "./identity";
import { getAuthSettings } from "./settings";
import { getPrimaryUserSchemaTag, prepAuthForURL, resolveLoginPageURL } from "./support";
import { ensureAuthObject, getAuthorizationInterface } from "./userrights";

/** wrdTag of the unit that receives new users if no unit is specified */
export const defaultUnitTag = "WHUSER_DEFAULTUNIT";
/** Title given to the default unit when it's created */
const defaultUnitTitle = "Users";
/** Lifetime of a password reset link if the site doesn't configure one (like the HareScript wrdauth plugin) */
const defaultResetLinkExpiry = "P3D";

/** Expected failures (unknown user, unit or schema setup) that callers can report without a stack trace */
export class UserManagementError extends Error {
}

type UserMgmtSchema = WRDSchemaType<WRDSchemaLike["system:usermgmt"]>;
type AnyUserSchema = WRDSchemaType<WRDSchemaLike["*"]>;

/** A schema containing users, with the attributes its account type uses for authentication */
export interface UserSchema {
  /** Schema for the usermgmt types (units) */
  wrdSchema: UserMgmtSchema;
  /** Untyped schema for the account type, as its attributes depend on the schema */
  anySchema: AnyUserSchema;
  accountType: string;
  loginAttribute: string;
  /** Whether the login attribute only accepts email addresses */
  loginIsEmailAttribute: boolean;
  emailAttribute: string | null;
  /** The password attribute, if it stores authentication settings */
  passwordAttribute: string | null;
  /** Whether the schema has units. Rights and roles can only be granted in schemas with units */
  hasWhuserUnit: boolean;
  hasAccountStatus: boolean;
  hasLanguage: boolean;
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

/** Open a schema containing users
 * @param schema - Schema to open. Defaults to the primary user management schema
 */
export async function openUserSchema(schema?: string): Promise<UserSchema> {
  const wrdSchema = wrd<WRDSchemaLike["system:usermgmt"]>(schema || await getPrimaryUserSchemaTag());
  if (!await wrdSchema.exists())
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' does not exist`);

  const authsettings = await getAuthSettings(wrdSchema);
  if (!authsettings)
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' is not configured for authentication`);
  if (!authsettings.loginAttribute)
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' has no login attribute`);

  const anySchema = wrd<"*">(wrdSchema.tag);
  const attrs = await anySchema.getType(authsettings.accountType).listAttributes();
  return {
    wrdSchema,
    anySchema,
    accountType: authsettings.accountType,
    loginAttribute: authsettings.loginAttribute,
    loginIsEmailAttribute: attrs.some(_ => _.tag === authsettings.loginAttribute && _.attributeType === "email"),
    emailAttribute: authsettings.emailAttribute,
    passwordAttribute: authsettings.passwordIsAuthSettings ? authsettings.passwordAttribute : null,
    hasWhuserUnit: authsettings.hasWhuserUnit,
    hasAccountStatus: authsettings.hasAccountStatus,
    hasLanguage: attrs.some(_ => _.tag === "wrdLanguage")
  };
}

async function findByLogin(userSchema: UserSchema, login: string, historyMode: "now" | "all"): Promise<number | null> {
  const matches = await userSchema.anySchema.query(userSchema.accountType)
    .select("wrdId")
    .where(userSchema.loginAttribute, "=", login, { matchCase: false })
    .historyMode(historyMode)
    .execute() as number[];
  if (matches.length > 1)
    throw new UserManagementError(`Multiple users have login '${login}' in schema '${userSchema.wrdSchema.tag}'`);
  return matches[0] ?? null;
}

/** Find a user
 * @param userSchema - Schema to search
 * @param spec - The user's login, wrdId or wrdGuid
 * @returns The user's wrdId, or null if no current user matches
 * @throws If the spec matches one user by wrdId or wrdGuid and another by login
 */
export async function findUser(userSchema: UserSchema, spec: string): Promise<number | null> {
  const byLogin = await findByLogin(userSchema, spec, "now");
  const isId = /^\d+$/.test(spec);
  if (!isId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(spec))
    return byLogin;

  const [byId] = await userSchema.anySchema.query(userSchema.accountType)
    .select("wrdId")
    .where(isId ? "wrdId" : "wrdGuid", "=", isId ? parseInt(spec) : spec.toLowerCase())
    .execute() as number[];
  /* Logins needn't be email addresses (eg. employee numbers), so a login can look like the id of another user. Don't
     pick one: these users are about to have their password reset or 2FA disabled */
  if (byId && byLogin && byId !== byLogin)
    throw new UserManagementError(`'${spec}' is the login of user #${byLogin} and the id of user #${byId} in schema '${userSchema.wrdSchema.tag}'. Specify the user by its wrdGuid`);
  return byId ?? byLogin;
}

/** Find a user, throwing if it doesn't exist
 * @param userSchema - Schema to search
 * @param spec - The user's login, wrdId or wrdGuid
 * @returns The user's wrdId
 */
export async function getUser(userSchema: UserSchema, spec: string): Promise<number> {
  const userId = await findUser(userSchema, spec);
  if (!userId)
    throw new UserManagementError(`No user '${spec}' in schema '${userSchema.wrdSchema.tag}'`);
  return userId;
}

async function getAuthenticationSettings(userSchema: UserSchema, userId: number): Promise<AuthenticationSettings | null> {
  if (!userSchema.passwordAttribute)
    return null;
  return await userSchema.anySchema.getFields(userSchema.accountType, userId, userSchema.passwordAttribute, { historyMode: "all" }) as AuthenticationSettings | null;
}

/** Describe a user
 * @param userSchema - Schema containing the user
 * @param userId - The user's wrdId
 */
export async function describeUser(userSchema: UserSchema, userId: number): Promise<UserDescription> {
  const user = await userSchema.anySchema.getFields(userSchema.accountType, userId, {
    wrdId: "wrdId",
    wrdGuid: "wrdGuid",
    wrdCreated: "wrdCreated",
    wrdClosed: "wrdClosed",
    login: userSchema.loginAttribute,
    ...(userSchema.emailAttribute ? { email: userSchema.emailAttribute } : {}),
    ...(userSchema.hasWhuserUnit ? { unit: "whuserUnit" } : {}),
    ...(userSchema.hasAccountStatus ? { accountStatus: "wrdauthAccountStatus" } : {}),
    ...(userSchema.hasLanguage ? { language: "wrdLanguage" } : {}),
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

  const unit = user.unit ? await userSchema.wrdSchema.getFields("whuserUnit", user.unit, ["wrdId", "wrdTag", "wrdTitle"], { historyMode: "all" }) : null;
  const authenticationSettings = await getAuthenticationSettings(userSchema, userId);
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
async function lookupByTagOrTitle(userSchema: UserSchema, type: "whuserUnit" | "whuserRole", spec: string): Promise<number> {
  const what = type === "whuserUnit" ? "unit" : "role";
  const matches = new Set([
    ...await userSchema.wrdSchema.query(type).where("wrdTag", "=", spec).select("wrdId").execute(),
    ...await userSchema.wrdSchema.query(type).where("wrdTitle", "=", spec, { matchCase: false }).select("wrdId").execute()
  ]);
  if (matches.size === 0)
    throw new UserManagementError(`No ${what} with tag or title '${spec}' in schema '${userSchema.wrdSchema.tag}'`);
  if (matches.size > 1)
    throw new UserManagementError(`Multiple ${what}s match '${spec}' in schema '${userSchema.wrdSchema.tag}'`);
  return [...matches][0];
}

export interface GrantOptions {
  /** Global rights to grant, eg. system:sysop */
  rights?: string[];
  /** Roles to grant, by wrdTag or title */
  roles?: string[];
  /** Allow the user to grant the rights to others */
  withGrantOption?: boolean;
  /** Comment stored with the grants */
  comment: string;
}

/** Set up the authorization objects of a user created through the WRD API, and grant it rights and roles. Requires open
 *  work, and a schema with units
 * @param userSchema - Schema containing the user
 * @param userId - The user's wrdId
 * @param options - Rights and roles to grant
 */
export async function setupUserAuthorization(userSchema: UserSchema, userId: number, options: GrantOptions): Promise<void> {
  //Look up the roles first so we can fail before granting anything
  const roleIds: number[] = [];
  for (const role of options.roles ?? [])
    roleIds.push(await lookupByTagOrTitle(userSchema, "whuserRole", role));

  await ensureAuthObject(getAuthorizationInterface(userId));

  /* We created the user (and maybe its unit) through the raw WRD API, which doesn't build the authorization objects the
     usermgmt UI needs. Sync them (both the user and its unit) so eg. New User/New Role stay enabled on the unit */
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema(userSchema.wrdSchema.tag);
  const userApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  await userApi.SyncUserAfterUpdate(userId);
  if (!options.rights?.length && !roleIds.length)
    return;

  /* There's no TS API to grant rights and roles yet, so we use the HareScript APIs. We grant as the override user
     (which is created at startup and always has system:sysop) as granting roles requires system:manageroles */
  const grantor = await loadlib("mod::system/lib/internal/backend/users.whlib").EnsureCreatedMagicSysop("<overrideuser>");
  const grantee = await userApi.GetUser(userId);
  const grantOptions = { comment: options.comment, ...(options.withGrantOption ? { withgrantoption: true } : {}) };

  for (const right of options.rights ?? [])
    await grantor.UpdateGrant("grant", right, 0, grantee, grantOptions);

  for (const roleId of roleIds) {
    const roleAuthObjectId = await (await userApi.GetRole(roleId) as HSVMObject).$get<number>("authobjectid");
    if (!roleAuthObjectId)
      throw new Error(`Role #${roleId} has no corresponding authobject`);
    await grantor.UpdateRoleGrant("grant", roleAuthObjectId, grantee, grantOptions);
  }
}

/** Ensure the default unit for new users exists. Requires open work
 * @returns The id of the default unit
 */
export async function ensureDefaultUnit(userSchema: UserSchema): Promise<number> {
  const unitId = await userSchema.wrdSchema.search("whuserUnit", "wrdTag", defaultUnitTag);
  if (unitId)
    return unitId;

  /* Units with the same parent must have different titles (the HareScript user API enforces this). Don't guess whether
     an existing 'Users' unit (eg. created by an older `wh users adduser`) may receive new users */
  const sameTitle = await userSchema.wrdSchema.query("whuserUnit")
    .select("wrdId")
    .where("wrdLeftEntity", "=", null)
    .where("wrdTitle", "=", defaultUnitTitle, { matchCase: false })
    .execute();
  if (sameTitle.length)
    throw new UserManagementError(`Schema '${userSchema.wrdSchema.tag}' already has a unit '${defaultUnitTitle}' that isn't tagged ${defaultUnitTag}. Specify the unit to use, or give the unit that should receive new users the tag ${defaultUnitTag}`);

  return await userSchema.wrdSchema.insert("whuserUnit", { wrdTag: defaultUnitTag, wrdTitle: defaultUnitTitle });
}

export interface CreateUserOptions {
  /** Initial password. Without a password the user can't log in until it's set (eg. with a password reset link) */
  password?: string;
  /** Unit to place the user in, by wrdTag or title. Defaults to the default unit (tagged WHUSER_DEFAULTUNIT) */
  unit?: string;
  /** Grant the user system:sysop (with grant option) */
  sysop?: boolean;
}

/** Create a user
 * @param userSchema - Schema to create the user in
 * @param login - Login name. If it's an email address and the schema has a separate email attribute, the email address is set too
 * @param options - Password, unit and rights for the new user
 * @returns The new user's wrdId
 */
export async function createUser(userSchema: UserSchema, login: string, options?: CreateUserOptions): Promise<number> {
  const { wrdSchema } = userSchema;
  login = login.trim();
  if (!login)
    throw new UserManagementError(`The login name cannot be empty`);
  if (userSchema.loginIsEmailAttribute && !isValidEmail(login))
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' uses email addresses to log in, and '${login}' isn't a valid email address`);
  //Rights and roles are managed through units, so a schema without units can't grant them
  if (!userSchema.hasWhuserUnit && (options?.unit || options?.sysop))
    throw new UserManagementError(`WRD schema '${wrdSchema.tag}' has no units, so its users cannot be placed in a unit or be granted rights`);
  if (options?.password !== undefined && !userSchema.passwordAttribute)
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
    //Include closed users so we never reuse a login that's still retained
    if (await findByLogin(userSchema, login, "all"))
      throw new UserManagementError(`A user with login '${login}' already exists in schema '${wrdSchema.tag}'`);

    const unitId = userSchema.hasWhuserUnit ? options?.unit ? await lookupByTagOrTitle(userSchema, "whuserUnit", options.unit) : await ensureDefaultUnit(userSchema) : null;
    const wrdId = await userSchema.anySchema.insert(userSchema.accountType, {
      [userSchema.loginAttribute]: login,
      ...(userSchema.emailAttribute && userSchema.emailAttribute !== userSchema.loginAttribute && isValidEmail(login) ? { [userSchema.emailAttribute]: login } : {}),
      ...(authenticationSettings ? { [userSchema.passwordAttribute!]: authenticationSettings } : {}),
      ...(unitId ? { whuserUnit: unitId } : {}),
      ...(userSchema.hasAccountStatus ? { wrdauthAccountStatus: { status: "active", since: Temporal.Now.instant() } } : {})
    });

    if (unitId)
      await setupUserAuthorization(userSchema, wrdId, { rights, withGrantOption: true, comment: "Granted when the user was created" });

    await writeAuthAuditEvent(wrdSchema, {
      type: "platform:createuser",
      entity: wrdId,
      entityLogin: login,
      data: { unit: unitId, rights }
    });

    return wrdId;
  }, { mutex: "wrd:usermgmt" });
}

/** Disable a user's two-factor authentication (TOTP), including its backup codes
 * @param userSchema - Schema containing the user
 * @param userId - The user's wrdId
 */
export async function disableSecondFactor(userSchema: UserSchema, userId: number): Promise<void> {
  await runInWork(async () => {
    const authenticationSettings = await getAuthenticationSettings(userSchema, userId);
    if (!authenticationSettings?.hasTOTP()) {
      const login = await userSchema.anySchema.getFields(userSchema.accountType, userId, userSchema.loginAttribute, { historyMode: "all" }) as string;
      throw new UserManagementError(`User '${login}' has no two-factor authentication set up`);
    }

    authenticationSettings.clearTOTP();
    await userSchema.anySchema.update(userSchema.accountType, userId, { [userSchema.passwordAttribute!]: authenticationSettings });
    await writeAuthAuditEvent(userSchema.wrdSchema, {
      type: "platform:secondfactor.disabled",
      entity: userId
    });
  });
}

export interface PasswordResetLinkOptions {
  /** When the link expires. Defaults to the site's configured passwordResetLifetime, or 3 days */
  expires?: WaitPeriod;
  /** Require a separate verification code, which you should send to the user through a different channel than the link */
  withCode?: boolean;
  /** Information about the source and actors of this request, for the audit log */
  authAuditContext?: AuthAuditContext;
}

/** Create a link with which a user can set a new password, like the 'Get reset link' action in the user management
 *  application. The link points to the login page of the site at siteURL, in the user's language
 * @param userSchema - Schema containing the user
 * @param userId - The user's wrdId
 * @param siteURL - URL of a page on the site that should handle the password reset. Its wrdauth configuration must use the user's schema
 * @param options - Expiry and verification code
 * @returns The link, the verification code (if requested) and when the link expires
 */
export async function createPasswordResetLink(userSchema: UserSchema, userId: number, siteURL: string, options?: PasswordResetLinkOptions): Promise<{ link: string; verifier: string | null; expires: Temporal.Instant }> {
  const prepped = await prepAuthForURL(siteURL, null).catch(() => ({ error: "it isn't hosted by this WebHare" }));
  if ("error" in prepped)
    throw new UserManagementError(`Cannot reset passwords at '${siteURL}': ${prepped.error}`);
  if (prepped.settings.wrdSchema !== userSchema.wrdSchema.tag)
    throw new UserManagementError(`'${siteURL}' uses WRD schema '${prepped.settings.wrdSchema}' for logins, not '${userSchema.wrdSchema.tag}'`);

  //The reset is handled by the login page, if the site has one, like the HareScript wrdauth plugin does
  let targetURL = siteURL;
  if (prepped.settings.loginPage) {
    const siteId = (await lookupURL(new URL(siteURL)))?.site;
    const webRoot = siteId ? (await openSite(siteId)).webRoot : null;
    if (!webRoot)
      throw new UserManagementError(`Cannot find the site containing '${siteURL}'`);
    try {
      targetURL = await resolveLoginPageURL(prepped.settings.loginPage, webRoot);
    } catch (e) {
      throw new UserManagementError(`Cannot find the login page for '${siteURL}': ${(e as Error).message}`);
    }
  }

  //A configured lifetime of 0 means the default, as it does in HareScript
  const now = Temporal.Now.instant();
  const expires = convertWaitPeriodToDate(options?.expires ?? (prepped.settings.passwordResetLifetime ? prepped.settings.passwordResetLifetime * 60_000 : defaultResetLinkExpiry), { relativeTo: now });
  if (Temporal.Instant.compare(expires, now) <= 0)
    throw new UserManagementError(`The password reset link must expire in the future`);

  const result = await new IdentityProvider(userSchema.wrdSchema).createPasswordResetLink(targetURL, userId, {
    expires,
    separateCode: options?.withCode,
    prefix: options?.withCode ? "VC" : undefined,
    selfHosted: true,
    authAuditContext: options?.authAuditContext
  });

  //Open the link in the language of the user. Like the backend, use the default language for new users if they have none
  const language = (await describeUser(userSchema, userId)).language
    || await readRegistryKey("system:userrights.newuserdefaults_language")
    || "en";
  return {
    link: updateURL(result.link, { lang: language }).toString(),
    verifier: result.verifier,
    expires
  };
}
