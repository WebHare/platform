// @webhare/cli: List running Tollium applications
import { runCli } from "@webhare/cli";
import { openBackendService } from "@webhare/services";
import { formatTable } from "@mod-platform/js/cli/output";

runCli({
  description: "List the Tollium applications running on this server, as reported by the tollium:apps service",
  flags: {
    "json": "Output as JSON"
  },
  async main({ opts }) {
    using service = await openBackendService("tollium:apps");
    const apps = await service.listApps();
    if (opts.json) {
      console.log(JSON.stringify(apps.map(app => ({
        appId: app.appid,
        app: app.app,
        frontendId: app.frontendid,
        starterId: app.starterid,
        user: app.user ? { login: app.user.login, realName: app.user.realname, wrdEntityId: app.user.wrdentityid, authObjectId: app.user.authobjectid } : null,
        browser: app.browser,
        remoteIp: app.remoteip,
        started: app.started,
        lastActivity: app.lastactivity,
        expires: app.expires
      })), null, 2));
      return;
    }

    console.log(formatTable(apps.map(app => ({
      appId: app.appid,
      app: app.app,
      user: app.user?.login ?? "",
      started: app.started,
      lastActivity: app.lastactivity ?? "",
      remoteIp: app.remoteip,
      browser: app.browser,
      starterId: app.starterid
    }))));
  }
});
