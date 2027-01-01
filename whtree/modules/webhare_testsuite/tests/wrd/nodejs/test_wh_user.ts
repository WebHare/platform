import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { getAuthorizationInterface } from "@webhare/auth";
import { IdentityProvider } from "@webhare/auth/src/identity";
import { defaultUnitTag } from "@webhare/auth/src/users";
import { loadlib } from "@webhare/harescript/src/contextvm";
import { toResourcePath } from "@webhare/services";
import { throwError } from "@webhare/std";
import { runInWork } from "@webhare/whdb";
import { AuthenticationSettings, createSchema, wrd, type WRDSchemaLike } from "@webhare/wrd";
import { YAML } from "@webhare/deps";
import { spawnSync } from "node:child_process";

//The JS testsite logs in using this schema, so we can test password reset links against it
const schema = "webhare_testsuite:testschema";
const testSchema = wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>(schema);
//A schema only used for website logins, without units (and therefore without rights)
const noUnitsSchema = "webhare_testsuite:nounits";
//A schema whose logins aren't email addresses
const freeLoginsSchema = "webhare_testsuite:freelogins";
//A schema with a 'Users' unit that isn't tagged as the default unit (eg. created by an older `wh users adduser`)
const untaggedUnitSchema = "webhare_testsuite:untaggedunit";

/** Run wh user, returning its exit code, output and the parsed JSON output (if it succeeded) */
function whUser(args: string[], options?: { input?: string }) {
  const result = spawnSync("wh", ["user", ...args], { shell: false, encoding: "utf-8", input: options?.input, stdio: ["pipe", "pipe", "pipe"] });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: result.status === 0 && args.includes("--json") ? JSON.parse(result.stdout) as any : null
  };
}

async function setup() {
  await test.resetWTS();
  await runInWork(async () => {
    await createSchema(schema, { schemaDefinitionResource: toResourcePath(__dirname + "/data/usermgmt_oidc.wrdschema.xml") });
    //Units need HareScript-created authobjects so use the userapi
    const userApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(await loadlib("mod::wrd/lib/api.whlib").OpenWRDSchema(schema));
    await userApi.CreateUnit({ wrd_title: "Second unit", wrd_tag: "SECOND_UNIT" });

    await createSchema(noUnitsSchema, { schemaDefinitionResource: toResourcePath(__dirname + "/data/nounits.wrdschema.xml") });

    await createSchema(freeLoginsSchema, { schemaDefinitionResource: toResourcePath(__dirname + "/data/freelogins.wrdschema.xml") });

    await createSchema(untaggedUnitSchema, { schemaDefinitionResource: toResourcePath(__dirname + "/data/usermgmt_oidc.wrdschema.xml") });
    const untaggedUserApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(await loadlib("mod::wrd/lib/api.whlib").OpenWRDSchema(untaggedUnitSchema));
    await untaggedUserApi.CreateUnit({ wrd_title: "Users" });
  });
}

// Verifies creating users with wh user add and describing them with wh user get
async function testAddAndGet() {
  const start = Temporal.Now.instant();

  ////////////////////////////////////////////////////////////////
  // STORY: A new user is placed in the default unit, which is created on first use
  const added = whUser(["add", "--json", "--schema", schema, "first@beta.webhare.net"]);
  test.eq(0, added.status, added.stderr);
  test.eqPartial({
    login: "first@beta.webhare.net",
    email: "first@beta.webhare.net",
    unit: { wrdTag: defaultUnitTag, wrdTitle: "Users" },
    accountStatus: "active",
    wrdClosed: null,
    has2FA: false,
    lastPasswordChange: null
  }, added.json);
  test.eq(added.json.wrdGuid, await testSchema.getFields("wrdPerson", added.json.wrdId, "wrdGuid"));
  test.eqPartial({ data: { unit: added.json.unit.wrdId, rights: [] } }, await test.getLastAuthAuditEvent(testSchema, { type: "platform:createuser", since: start }));

  ////////////////////////////////////////////////////////////////
  // STORY: wh user get returns the same description, by login (case insensitive), wrdId and wrdGuid
  for (const spec of ["first@beta.webhare.net", "FIRST@beta.webhare.net", String(added.json.wrdId), added.json.wrdGuid])
    test.eq(added.json, whUser(["get", "--json", "--schema", schema, spec]).json, `Looking up '${spec}'`);

  const asYAML = whUser(["get", "--schema", schema, "first@beta.webhare.net"]);
  test.eq(0, asYAML.status);
  test.eq(added.json, YAML.parse(asYAML.stdout));

  const missing = whUser(["get", "--schema", schema, "nobody@beta.webhare.net"]);
  test.eq(1, missing.status);
  test.eq(/No user 'nobody@beta.webhare.net'/, missing.stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: The default unit is reused, and logins can't be reused
  const second = whUser(["add", "--json", "--schema", schema, "second@beta.webhare.net"]);
  test.eq(added.json.unit, second.json.unit);
  test.eq(1, (await testSchema.query("whuserUnit").select("wrdId").where("wrdTag", "=", defaultUnitTag).execute()).length);

  const duplicate = whUser(["add", "--schema", schema, "First@beta.webhare.net"]);
  test.eq(1, duplicate.status);
  test.eq(/already exists/, duplicate.stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: A closed user's login isn't reused either
  await runInWork(() => testSchema.close("wrdPerson", second.json.wrdId));
  test.eq(1, whUser(["get", "--schema", schema, "second@beta.webhare.net"]).status, "Closed users aren't found");
  test.eq(/already exists/, whUser(["add", "--schema", schema, "second@beta.webhare.net"]).stderr);
}

// Verifies looking up users whose login looks like the wrdId of another user
async function testNumericLogins() {
  const first = whUser(["add", "--json", "--schema", freeLoginsSchema, "first"]);
  test.eq(0, first.status, first.stderr);
  const lookalike = whUser(["add", "--json", "--schema", freeLoginsSchema, String(first.json.wrdId)]);
  test.eq(0, lookalike.status, lookalike.stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: A spec that is both a wrdId and the login of another user is refused rather than guessed
  const ambiguous = whUser(["get", "--json", "--schema", freeLoginsSchema, String(first.json.wrdId)]);
  test.eq(1, ambiguous.status);
  test.eq(/is the login of user #\d+ and the id of user #\d+/, ambiguous.stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: The wrdGuid still finds either user, and a numeric login without a matching wrdId finds its user
  test.eq(first.json.wrdId, whUser(["get", "--json", "--schema", freeLoginsSchema, first.json.wrdGuid]).json.wrdId);
  test.eq(lookalike.json.wrdId, whUser(["get", "--json", "--schema", freeLoginsSchema, lookalike.json.wrdGuid]).json.wrdId);
  test.eq(String(first.json.wrdId), whUser(["get", "--json", "--schema", freeLoginsSchema, String(lookalike.json.wrdId)]).json.login, "The wrdId of the lookalike is nobody's login");

  ////////////////////////////////////////////////////////////////
  // STORY: A login that is an email address is also stored as the email address, which must be unique too
  test.eq("mail@beta.webhare.net", whUser(["add", "--json", "--schema", freeLoginsSchema, "mail@beta.webhare.net"]).json.email);
  const employeeId = await runInWork(() => wrd<"*">(freeLoginsSchema).insert("wrdPerson", { login: "employee1", contactEmail: "shared@beta.webhare.net" }));
  const sameEmail = whUser(["add", "--schema", freeLoginsSchema, "shared@beta.webhare.net"]);
  test.eq(1, sameEmail.status);
  test.eq(/^Error: A user with email address 'shared@beta.webhare.net' already exists in schema 'webhare_testsuite:freelogins'\n$/, sameEmail.stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: Like WRD itself, a closed user's email address can be used again (unlike its login)
  await runInWork(() => wrd<"*">(freeLoginsSchema).close("wrdPerson", employeeId));
  const reusedEmail = whUser(["add", "--json", "--schema", freeLoginsSchema, "shared@beta.webhare.net"]);
  test.eq(0, reusedEmail.status, reusedEmail.stderr);
  test.eq("shared@beta.webhare.net", reusedEmail.json.email);
}

// Verifies the --unit, --sysop and password options of wh user add
async function testAddOptions() {
  ////////////////////////////////////////////////////////////////
  // STORY: --unit selects a unit by tag or by title
  test.eq("SECOND_UNIT", whUser(["add", "--json", "--schema", schema, "--unit", "SECOND_UNIT", "unit1@beta.webhare.net"]).json.unit.wrdTag);
  test.eq("SECOND_UNIT", whUser(["add", "--json", "--schema", schema, "--unit", "second unit", "unit2@beta.webhare.net"]).json.unit.wrdTag);

  const badUnit = whUser(["add", "--schema", schema, "--unit", "NO_SUCH_UNIT", "unit3@beta.webhare.net"]);
  test.eq(1, badUnit.status);
  test.eq(/No unit with tag or title 'NO_SUCH_UNIT'/, badUnit.stderr);
  test.eq(1, whUser(["get", "--schema", schema, "unit3@beta.webhare.net"]).status, "Nothing should be created for a bad unit");

  ////////////////////////////////////////////////////////////////
  // STORY: --sysop grants system:sysop
  const sysop = whUser(["add", "--json", "--schema", schema, "--sysop", "sysop@beta.webhare.net"]);
  test.eq(0, sysop.status, sysop.stderr);
  test.eq(true, await getAuthorizationInterface(sysop.json.wrdId).hasRight("system:sysop"));
  test.eqPartial({ data: { rights: ["system:sysop"] } }, await test.getLastAuthAuditEvent(testSchema, { type: "platform:createuser" }));
  test.eq(false, await getAuthorizationInterface(whUser(["add", "--json", "--schema", schema, "nosysop@beta.webhare.net"]).json.wrdId).hasRight("system:sysop"));

  ////////////////////////////////////////////////////////////////
  // STORY: The password can be passed as an option or through stdin
  const idp = new IdentityProvider(testSchema);
  const withPassword = whUser(["add", "--json", "--schema", schema, "--password", "secret-option", "password1@beta.webhare.net"]);
  test.eq(true, await idp.verifyPassword(withPassword.json.wrdId, "secret-option"));
  test.assert(withPassword.json.lastPasswordChange);

  const withStdin = whUser(["add", "--json", "--schema", schema, "--password-stdin", "password2@beta.webhare.net"], { input: "secret-stdin\n" });
  test.eq(true, await idp.verifyPassword(withStdin.json.wrdId, "secret-stdin"), "The trailing newline should be stripped");

  test.eq(/either --password or --password-stdin/, whUser(["add", "--schema", schema, "--password", "x", "--password-stdin", "password3@beta.webhare.net"], { input: "y" }).stderr);
  test.eq(/cannot be empty/, whUser(["add", "--schema", schema, "--password-stdin", "password3@beta.webhare.net"], { input: "\n" }).stderr);
  test.eq(1, whUser(["get", "--schema", schema, "password3@beta.webhare.net"]).status);

  ////////////////////////////////////////////////////////////////
  // STORY: Schemas without units can't place users in units or grant rights
  const noUnits = whUser(["add", "--json", "--schema", noUnitsSchema, "nounits@beta.webhare.net"]);
  test.eq(0, noUnits.status, noUnits.stderr);
  test.eq(null, noUnits.json.unit);
  test.eq(/has no units/, whUser(["add", "--schema", noUnitsSchema, "--sysop", "nounits2@beta.webhare.net"]).stderr);
  test.eq(/has no units/, whUser(["add", "--schema", noUnitsSchema, "--unit", "SECOND_UNIT", "nounits2@beta.webhare.net"]).stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: An existing untagged 'Users' unit isn't replaced by a second default unit
  const untagged = whUser(["add", "--schema", untaggedUnitSchema, "untagged@beta.webhare.net"]);
  test.eq(1, untagged.status);
  test.eq(/already has a unit 'Users' that isn't tagged WHUSER_DEFAULTUNIT/, untagged.stderr);
  test.eq(0, (await wrd<WRDSchemaLike["webhare_testsuite:oidcschema"]>(untaggedUnitSchema).query("whuserUnit").select("wrdId").where("wrdTag", "=", defaultUnitTag).execute()).length);
  test.eqPartial({ unit: { wrdTitle: "Users", wrdTag: "" } }, whUser(["add", "--json", "--schema", untaggedUnitSchema, "--unit", "Users", "untagged@beta.webhare.net"]).json);

  ////////////////////////////////////////////////////////////////
  // STORY: Invalid logins are reported without a stack trace
  const badLogin = whUser(["add", "--schema", schema, "not an email"]);
  test.eq(1, badLogin.status);
  test.eq(/^Error: WRD schema 'webhare_testsuite:testschema' uses email addresses to log in, and 'not an email' isn't a valid email address\n$/, badLogin.stderr);
}

// Verifies disabling two-factor authentication with wh user disable-2fa
async function testDisable2FA() {
  const start = Temporal.Now.instant();
  const userId = whUser(["add", "--json", "--schema", schema, "--password", "secret", "totp@beta.webhare.net"]).json.wrdId;

  ////////////////////////////////////////////////////////////////
  // STORY: Disabling 2FA removes the TOTP setup but keeps the password
  await runInWork(async () => {
    const settings = await testSchema.getFields("wrdPerson", userId, "whuserPassword") ?? throwError("Expected a password");
    const exported = settings.export();
    await testSchema.update("wrdPerson", userId, {
      whuserPassword: AuthenticationSettings.import({ ...exported, totp: { url: "otpauth://totp/test?secret=JBSWY3DPEHPK3PXP", backupCodes: [{ code: "ABCD1234", used: null }], locked: null } })
    });
  });
  test.eq(true, whUser(["get", "--json", "--schema", schema, "totp@beta.webhare.net"]).json.has2FA);

  const disabled = whUser(["disable-2fa", "--json", "--schema", schema, "totp@beta.webhare.net"]);
  test.eq(0, disabled.status, disabled.stderr);
  test.eq(false, disabled.json.has2FA);
  test.eq(false, (await testSchema.getFields("wrdPerson", userId, "whuserPassword"))?.hasTOTP());
  test.eq(true, await new IdentityProvider(testSchema).verifyPassword(userId, "secret"));
  test.eqPartial({ entity: userId, entityLogin: "totp@beta.webhare.net" }, await test.getLastAuthAuditEvent(testSchema, { type: "platform:secondfactor.disabled", since: start }));

  ////////////////////////////////////////////////////////////////
  // STORY: Disabling 2FA for a user without 2FA fails
  const again = whUser(["disable-2fa", "--schema", schema, "totp@beta.webhare.net"]);
  test.eq(1, again.status);
  test.eq(/User 'totp@beta.webhare.net' has no two-factor authentication/, again.stderr);
}

// Verifies password reset links created by wh user reset-password
async function testResetPassword() {
  const url = (await test.getTestSiteJS()).webRoot ?? throwError("No webroot for JS testsite");
  const idp = new IdentityProvider(testSchema);
  const userId = whUser(["add", "--json", "--schema", schema, "reset@beta.webhare.net"]).json.wrdId;
  await runInWork(() => testSchema.update("wrdPerson", userId, { wrdLanguage: "nl" }));

  ////////////////////////////////////////////////////////////////
  // STORY: The link points to the page given, in the user's language, and is accepted by the reset flow
  const start = Temporal.Now.instant();
  const reset = whUser(["reset-password", "--json", "--url", url, "reset@beta.webhare.net"]);
  test.eq(0, reset.status, reset.stderr);
  const link = new URL(reset.json.link);
  test.eq(new URL(url).origin, link.origin, "The link should point to the site's login page");
  test.eq("nl", link.searchParams.get("lang"));
  test.eq(null, reset.json.verifier);
  test.eqPartial({ result: "ok", user: userId }, await idp.verifyPasswordReset(link.searchParams.get("_ed")!, null));
  test.eqPartial({ entity: userId }, await test.getLastAuthAuditEvent(testSchema, { type: "platform:resetpassword", since: start }));

  const expectExpiry = Temporal.Now.instant().add({ hours: 72 });
  test.assert(Math.abs(Temporal.Instant.from(reset.json.expires).until(expectExpiry).total("seconds")) < 60, "The link should expire in 3 days by default");

  ////////////////////////////////////////////////////////////////
  // STORY: --with-code requires the verification code, --expires sets the expiry
  const withCode = whUser(["reset-password", "--json", "--url", url, "--with-code", "--expires", "PT2H", "reset@beta.webhare.net"]);
  test.eq(0, withCode.status, withCode.stderr);
  test.eq(/^VC[0-9A-F]+$/, withCode.json.verifier);
  const tok = new URL(withCode.json.link).searchParams.get("_ed")!;
  test.eqPartial({ result: "badverifier" }, await idp.verifyPasswordReset(tok, "VC000000"));
  test.eqPartial({ result: "ok" }, await idp.verifyPasswordReset(tok, withCode.json.verifier));
  test.assert(Math.abs(Temporal.Instant.from(withCode.json.expires).until(Temporal.Now.instant().add({ hours: 2 })).total("seconds")) < 60);

  test.eq(/Invalid duration 'soon'/, whUser(["reset-password", "--url", url, "--expires", "soon", "reset@beta.webhare.net"]).stderr);
  test.eq(/Invalid duration 'PT1.5H'/, whUser(["reset-password", "--url", url, "--expires", "PT1.5H", "reset@beta.webhare.net"]).stderr, "Fractions aren't supported");
  test.eq(/must be positive/, whUser(["reset-password", "--url", url, "--expires", "-P1D", "reset@beta.webhare.net"]).stderr);
  test.eq(/must expire in the future/, whUser(["reset-password", "--url", url, "--expires", "PT0S", "reset@beta.webhare.net"]).stderr);
  test.eq(/--expires cannot be empty/, whUser(["reset-password", "--url", url, "--expires", "", "reset@beta.webhare.net"]).stderr);

  ////////////////////////////////////////////////////////////////
  // STORY: Without --url only the primary schema can be used, and the URL must use the schema for logins
  test.eq(/Specify the URL of a page that uses WRD schema 'webhare_testsuite:testschema'/, whUser(["reset-password", "--schema", schema, "reset@beta.webhare.net"]).stderr);
  test.eq(/uses WRD schema 'webhare_testsuite:testschema' for logins, not 'webhare_testsuite:nounits'/, whUser(["reset-password", "--schema", noUnitsSchema, "--url", url, "nounits@beta.webhare.net"]).stderr, "Use a user that exists in the schema, or the lookup fails first");
  test.eq(/^Error: Cannot reset passwords at 'https:\/\/elsewhere.example.net\/': it isn't hosted by this WebHare\n$/, whUser(["reset-password", "--schema", schema, "--url", "https://elsewhere.example.net/", "reset@beta.webhare.net"]).stderr);
  test.eq(/^Error: Cannot reset passwords at 'https:\/\/elsewhere.example.net\/': it isn't hosted by this WebHare\n$/, whUser(["reset-password", "--url", "https://elsewhere.example.net/", "reset@beta.webhare.net"]).stderr, "Without --schema, the URL should be checked before looking up the user in the primary schema");
  test.eq(/^Error: Cannot reset passwords at 'not a url': it isn't a valid URL\n$/, whUser(["reset-password", "--url", "not a url", "reset@beta.webhare.net"]).stderr);
}

// Verifies that a closed default unit isn't replaced by a new one. Runs last, as it closes the default unit
async function testClosedDefaultUnit() {
  const unitId = await testSchema.search("whuserUnit", "wrdTag", defaultUnitTag) ?? throwError("Expected the default unit to exist");
  await runInWork(() => testSchema.close("whuserUnit", unitId));

  const added = whUser(["add", "--schema", schema, "closedunit@beta.webhare.net"]);
  test.eq(1, added.status);
  test.eq(/^Error: The unit tagged WHUSER_DEFAULTUNIT in schema 'webhare_testsuite:testschema' is closed/, added.stderr);
  test.eq(1, whUser(["get", "--schema", schema, "closedunit@beta.webhare.net"]).status, "Nothing should be created");
  test.eq([unitId], await testSchema.query("whuserUnit").select("wrdId").where("wrdTag", "=", defaultUnitTag).historyMode("all").execute());
}

test.runTests([
  setup,
  testAddAndGet,
  testNumericLogins,
  testAddOptions,
  testDisable2FA,
  testResetPassword,
  testClosedDefaultUnit
]);
