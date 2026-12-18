import * as test from "@webhare/test-backend";
import { installTestModule } from "@mod-webhare_testsuite/js/config/testhelpers";
import { beginWork, commitWork } from "@webhare/whdb";
import { backendConfig, deleteRegistryKey, readRegistryKey, writeRegistryKey } from "@webhare/services";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function testPostStartScripts() {
  await beginWork();
  await writeRegistryKey("webhare_testsuite:tests.response", "");
  await deleteRegistryKey("system:servicemanager.runonce.webhare_testsuite_moduletest:poststart_task", { acceptInvalidKeyNames: true });
  await commitWork();

  await installTestModule("webhare_testsuite_moduletest", {
    "moduledefinition.xml": `<?xml version="1.0"?>
<module xmlns="http://www.webhare.net/xmlns/system/moduledefinition">
  <meta>
    <version>0.0.1</version>
  </meta>
  <servicemanager>
    <runonce script="scripts/runonce/poststart_task.ts" tag="poststart_task" when="poststart" />
  </servicemanager>
</module>`,
    "scripts/runonce/poststart_task.ts": `
import { beginWork, commitWork } from "@webhare/whdb";
import { writeRegistryKey } from "@webhare/services";

async function writeKey() {
  console.log("running webhare_testsuite_moduletest poststart script");
  await beginWork();
  await writeRegistryKey("webhare_testsuite:tests.response", "poststart script ran");
  await commitWork();
}
void writeKey();
`,
  });

  await test.wait(async () => await readRegistryKey("webhare_testsuite:tests.response") === "poststart script ran");
}

async function testModuleGet() {
  const moduleName = "webhare_testsuite_moduleget";
  await beginWork();
  await writeRegistryKey("webhare_testsuite:tests.response", "");
  await deleteRegistryKey("system:servicemanager.runonce.webhare_testsuite_moduleget:poststart_task", { acceptInvalidKeyNames: true });
  await commitWork();

  //Clean up what an earlier run may have left behind. test.reset removed the module if it was still registered
  const repoDir = join(tmpdir(), "wh-module-get-test", "testowner", `${moduleName}.git`);
  const installedOwnerDir = `${backendConfig.dataRoot}installedmodules/testowner`;
  rmSync(join(tmpdir(), "wh-module-get-test"), { recursive: true, force: true });
  rmSync(installedOwnerDir, { recursive: true, force: true });

  //Create a local git repo containing a module. wh module get derives the module name from the last two path components
  mkdirSync(join(repoDir, "scripts/runonce"), { recursive: true });
  writeFileSync(join(repoDir, "moduledefinition.xml"), `<?xml version="1.0"?>
<module xmlns="http://www.webhare.net/xmlns/system/moduledefinition">
  <meta>
    <version>0.0.1</version>
  </meta>
  <servicemanager>
    <runonce script="scripts/runonce/poststart_task.ts" tag="poststart_task" when="poststart" />
  </servicemanager>
</module>`);
  writeFileSync(join(repoDir, "scripts/runonce/poststart_task.ts"), `
import { beginWork, commitWork } from "@webhare/whdb";
import { writeRegistryKey } from "@webhare/services";

async function writeKey() {
  await beginWork();
  await writeRegistryKey("webhare_testsuite:tests.response", "module get poststart ran");
  await commitWork();
}
void writeKey();
`);
  const git = (...args: string[]) => {
    const res = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.net", ...args], { cwd: repoDir, encoding: "utf-8" });
    test.eq(0, res.status, `git ${args.join(" ")} failed: ${res.stderr}`);
  };
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "Initial commit");

  //Always clone into installedmodules (where we clean up), even if the developer has WEBHARE_GITMODULES set
  const getResult = spawnSync(`${backendConfig.installationRoot}bin/wh`, ["module", "get", repoDir], {
    encoding: "utf-8",
    env: { ...process.env, WEBHARE_GITMODULES: undefined }
  });
  test.eq(0, getResult.status, `wh module get failed: ${getResult.stdout}${getResult.stderr}`);

  await test.wait(() => Boolean(backendConfig.module[moduleName]));
  await test.wait(async () => await readRegistryKey("webhare_testsuite:tests.response") === "module get poststart ran");
}

test.runTests([
  test.reset,
  testPostStartScripts,
  testModuleGet,
]);
