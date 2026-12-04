import * as test from "@webhare/test-backend";
import { backendConfig } from "@webhare/services";
import { execFileSync } from "node:child_process";

function testDataPackagesLoadNoDevelopmentTooling() {
  /* Importing @webhare/wrd used to load the code generators and through them the TypeScript compiler and prettier,
     because the WRD schema importer took TrackedYAML from devsupport/validation instead of devsupport/yaml */
  const output = execFileSync(backendConfig.installationRoot + "bin/wh", ["run", __dirname + "/data/list_tooling_modules.ts"], { encoding: "utf8" });
  test.eq([], JSON.parse(output.trim().split("\n").at(-1)!));
}

test.runTests([testDataPackagesLoadNoDevelopmentTooling]);
