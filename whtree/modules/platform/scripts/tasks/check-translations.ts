// @webhare/cli: Weekly task that reports translation groups with more than one member with the same language, or with both folders and files

import { runCli } from "@webhare/cli";
import { runCheckTranslations } from "@mod-platform/js/whfs/check-translations";

runCli({
  async main() {
    if (!await runCheckTranslations({}))
      process.exitCode = 1;
  }
});
