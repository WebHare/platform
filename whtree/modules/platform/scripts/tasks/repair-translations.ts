// @webhare/cli: Weekly task that fills in missing links between translations and reports conflicts

import { runCli } from "@webhare/cli";
import { runRepairTranslations } from "@mod-platform/js/whfs/repair-translations";

runCli({
  async main() {
    if (!await runRepairTranslations({}))
      process.exitCode = 1;
  }
});
