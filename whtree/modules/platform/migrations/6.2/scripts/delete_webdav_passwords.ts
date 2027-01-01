import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { runCli } from "@webhare/cli";
import { deleteRegistryKey } from "@webhare/services";
import { db, runInWork } from "@webhare/whdb";

/* GetWebdavOpenInfo, which has been removed, kept a readable copy of the app password it created in the registry of the user.
   Nothing uses these copies anymore */
runCli({
  async main() {
    await runInWork(async () => {
      const keys = await db<PlatformDB>()
        .selectFrom("system.flatregistry")
        .select("name")
        .where("name", "like", "<wrd:%>.system.webhareconnect.webdavpassword")
        .execute();
      for (const key of keys)
        await deleteRegistryKey(key.name);
    });
  }
});
