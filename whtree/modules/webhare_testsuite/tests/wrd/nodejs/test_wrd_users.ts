import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { createUser, describeUser, disableSecondFactor, findUser, getUser } from "@webhare/auth/src/users";
import { lockMutex, toResourcePath } from "@webhare/services";
import { sleep } from "@webhare/std";
import { runInWork } from "@webhare/whdb";
import { AuthenticationSettings, createSchema, wrd } from "@webhare/wrd";

const schema = "webhare_testsuite:optionallogins";
const testSchema = wrd<"*">(schema);

async function setup() {
  await test.resetWTS();
  await runInWork(() => createSchema(schema, { schemaDefinitionResource: toResourcePath(__dirname + "/data/optionallogins.wrdschema.xml") }));
}

// Verifies which specs find a user, and that lookups never guess
async function testFindUser() {
  const userId = await createUser(testSchema, "first");
  const { wrdGuid } = await describeUser(testSchema, userId);
  for (const spec of ["first", "FIRST", String(userId), wrdGuid, wrdGuid.toUpperCase()])
    test.eq(userId, await findUser(testSchema, spec), `Looking up '${spec}'`);

  ////////////////////////////////////////////////////////////////
  // STORY: A number with leading zeros can only be a login, not the wrdId of another user
  const paddedId = `00${userId}`;
  test.eq(null, await findUser(testSchema, paddedId));
  const paddedUserId = await createUser(testSchema, paddedId);
  test.eq(paddedUserId, await findUser(testSchema, paddedId));

  ////////////////////////////////////////////////////////////////
  // STORY: An empty spec doesn't find the user without a login
  await runInWork(() => testSchema.insert("wrdPerson", {}));
  test.eq(null, await findUser(testSchema, ""));
  test.eq(null, await findUser(testSchema, " "));
  await test.throws(/No user '' in schema/, getUser(testSchema, ""));
}

// Verifies disabling two-factor authentication, and who the audit log holds responsible
async function testDisableSecondFactor() {
  const start = Temporal.Now.instant();
  const adminId = await createUser(testSchema, "admin");
  const authAuditContext = { actionBy: adminId, clientIp: "127.0.0.1" };

  const userId = await createUser(testSchema, "totp", { password: "secret", authAuditContext });
  test.eqPartial({ entity: userId, actionBy: adminId, actionByLogin: "admin", clientIp: "127.0.0.1" }, await test.getLastAuthAuditEvent(testSchema, { type: "platform:createuser", since: start }));
  await test.throws(/has no two-factor authentication set up/, disableSecondFactor(testSchema, userId));

  const getSettings = async () => await testSchema.getFields("wrdPerson", userId, "password") as AuthenticationSettings;
  const exported = (await getSettings()).export();
  await runInWork(() => testSchema.update("wrdPerson", userId, {
    password: AuthenticationSettings.import({ ...exported, totp: { url: "otpauth://totp/test?secret=JBSWY3DPEHPK3PXP", backupCodes: [], locked: null } })
  }));

  ////////////////////////////////////////////////////////////////
  // STORY: Disabling waits for a login that's validating the second factor, as that may write back the settings
  let disabling;
  {
    using lock = await lockMutex(`wrd:auth.2fa.${userId}`);
    void lock;
    disabling = disableSecondFactor(testSchema, userId, { authAuditContext });
    test.eq("waiting", await Promise.race([disabling.then(() => "disabled"), sleep(500).then(() => "waiting")]));
    test.eq(true, (await getSettings()).hasTOTP());
  }
  await disabling;

  test.eq(false, (await getSettings()).hasTOTP());
  test.eq(true, await (await getSettings()).verifyPassword("secret"));
  test.eqPartial({ entity: userId, entityLogin: "totp", actionBy: adminId, actionByLogin: "admin", clientIp: "127.0.0.1" }, await test.getLastAuthAuditEvent(testSchema, { type: "platform:secondfactor.disabled", since: start }));
}

test.runTests([
  setup,
  testFindUser,
  testDisableSecondFactor
]);
