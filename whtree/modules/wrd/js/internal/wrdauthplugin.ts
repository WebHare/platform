import { getCookieBasedUser } from "@webhare/auth/src/authfrontend";
import { getAuthSettings } from "@webhare/auth/src/support";
import { createRedirectResponse, type PagePluginRequest, type PagePluginInit, type PagePluginFunction, type WebResponse } from "@webhare/router";
import type { CPageRequest } from "@webhare/router/src/siterequest";
import { getWRDPlugindata } from "@webhare/whfs/src/applytester";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { checkLoginRequired, type LoginRequirement } from "@mod-platform/js/auth/requirelogin";

/** The API of the wrdauth page plugin, returned by `getPlugin("platform:wrdauth")` after `initializePlugins()`.
 * Except for getLogoutLink and getWittyData, its methods look at the current visitor and can only be used when
 * rendering a dynamic page.
 */
class WRDAuthPluginAPI {
  private state: Awaited<ReturnType<typeof WRDAuthPluginAPI.prototype.getDynamicState>> | null = null;
  private req: PagePluginRequest;

  constructor(req: PagePluginRequest) {
    this.req = req;

  }

  private async getDynamicState() {
    if (!this.req.webRequest)
      throw new Error(`Logged in state can only be requested for dynamic page requests`);

    const settings = await (this.req as CPageRequest)._applyTester.getWRDAuth();
    const wrdSchema = settings.wrdSchema ? wrd<WRDSchemaLike["wrd:idp"]>(settings.wrdSchema) : null;
    const user = wrdSchema && settings.cookieName ? await getCookieBasedUser(this.req.webRequest, wrdSchema, settings) : null;

    return {
      settings,
      user,
      wrdSchema
    };
  }

  /** Check whether the visitor is logged in.
   * @returns True if the request carries a valid login cookie for the site's wrdauth settings
   */
  async isLoggedIn(): Promise<boolean> {
    this.state ||= await this.getDynamicState();
    return this.state.user !== null;
  }

  /** Get the logged in user.
   * @returns The id of the logged in WRD entity, or null if the visitor isn't logged in
   */
  async getUser(): Promise<number | null> {
    this.state ||= await this.getDynamicState();
    return this.state.user?.user || null;
  }

  /** Get the login name of the logged in user.
   * @returns The value of the schema's login attribute (eg. the email address) for the logged in user, or null if the
   *   visitor isn't logged in or the schema has no auth settings
   */
  async getLoginName(): Promise<string | null> {
    this.state ||= await this.getDynamicState();
    if (this.state.user && this.state.wrdSchema) {
      const authsettings = await getAuthSettings(this.state.wrdSchema);
      if (authsettings) {
        //using wrdLastName as we just need a stringfield.
        const ent = await this.state.wrdSchema.getFields(authsettings.accountType as "wrdPerson", this.state.user.user, [authsettings.loginAttribute as "wrdLastName"]);
        return ent[authsettings.loginAttribute as "wrdLastName"];
      }
    }
    return null;
  }

  /** Get the claims of the logged in user's access token.
   * @returns The decoded payload of the access token, or an empty array if the visitor isn't logged in
   */
  async getClaims() {
    this.state ||= await this.getDynamicState();
    return this.state.user?.claims || [];
  }

  /** Check whether the page can be shown to the visitor or the visitor needs to log in first. The page must be dynamic.
   * Use requireUser unless you need to handle the login redirect yourself.
   * @returns The id of the logged in user (`userId`), or where to send the visitor to log in (`navigateTo`)
   */
  async checkUser(): Promise<LoginRequirement> {
    if (!this.req.webRequest)
      throw new Error(`checkUser can only be used on dynamic pages`);
    if (!this.req.targetSite.webRoot)
      throw new Error(`checkUser requires the site to be published`);

    this.state ||= await this.getDynamicState();
    if (!this.state.wrdSchema)
      throw new Error(`checkUser requires a WRD schema in the wrdauth settings`);

    return await checkLoginRequired(this.req.webRequest.url, await this.getUser(), this.state.settings, this.req.targetSite.webRoot);
  }

  /** Require a logged in user, sending the visitor to the login page if needed. The page must be dynamic.
   * @returns The id of the logged in user, or a response (a redirect to the login page) that the page must return
   * @example
   * ```ts
   * const user = await auth.requireUser();
   * if (typeof user !== "number")
   *   return user;
   * ```
   */
  async requireUser(): Promise<number | WebResponse> {
    const result = await this.checkUser();
    return "userId" in result ? result.userId : createRedirectResponse(result.navigateTo);
  }

  /** Get a link that logs out the visitor and returns to the current page.
   * @returns A root-relative URL to the logout handler (/.wh/auth/logout)
   */
  getLogoutLink() {
    const baseurl = this.req.webRequest?.url ?? this.req.targetObject?.link ?? this.req.targetSite.webRoot;
    const pathname = new URL(baseurl).pathname;
    return "/.wh/auth/logout?pathname=" + encodeURIComponent(pathname.substring(1));
  }

  /** Get the data the plugin offers to (Witty) page templates.
   * @returns The plugin's template data, currently only `logoutLink` (see getLogoutLink)
   */
  async getWittyData() {
    return {
      // RETURN [ isloggedin := this->HasFailed() ? FALSE : this->IsLoggedin()
      //   , logoutlink := this->GetLogoutLink()
      logoutLink: this.getLogoutLink()
    };
  }
}

export function hookComposer(init: PagePluginInit, response: PagePluginRequest) {
  const plugindata = getWRDPlugindata(init.settings);
  response.setFrontendData("wrd:auth", { cookiename: plugindata.cookieName });
  response.addPlugin("platform:wrdauth", new WRDAuthPluginAPI(response));
}

export type { WRDAuthPluginAPI };

//validate signatures
hookComposer satisfies PagePluginFunction;
