import { type LookupUsernameParameters, type AuthCustomizer, type OpenIdAuthenticationParameters, type IsAllowedToLoginParameters, type LoginDeniedInfo, fetchUserInfo } from "@webhare/auth";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { runInWork } from "@webhare/whdb";
import type { NavigateInstruction } from "@webhare/env";
import { backendConfig } from "@webhare/services";

export class MultisiteCustomizer implements AuthCustomizer {
  async lookupUsername(params: LookupUsernameParameters): Promise<number | null> {
    if (!params.site)
      return null;

    const jsAuthSchema = wrd<WRDSchemaLike["webhare_testsuite:jsschema"]>("webhare_testsuite:testschema");
    const match = await jsAuthSchema.query("wrdPerson").where("multisite", "=", `site${params.site || ""}`).select("wrdId").execute();
    return match[0] || null;
  }
}


export class OIDCTestCustomizer implements AuthCustomizer {
  async isAllowedToLogin(params: IsAllowedToLoginParameters): Promise<LoginDeniedInfo | null> {
    const { whuserComment } = await wrd<WRDSchemaLike["wrd:testschema"]>("webhare_testsuite:oidc-sp").getFields("wrdPerson", params.user, ["whuserComment"]);
    return whuserComment === "DENYME" ? { code: "require-external-login", error: "you're DENYME" } : null;
  }

  async processOpenIdAuth(params: OpenIdAuthenticationParameters): Promise<number | null | LoginDeniedInfo | NavigateInstruction> {
    if (!params.jwtPayload?.testfw_email)
      throw new Error("No testfw_email in payload");
    if (!params.provider)
      throw new Error("No provider set");

    if (params.jwtPayload.testfw_lastname === "BLOCKME")
      return { code: "account-disabled", error: "you're BLOCKME" };
    if (params.jwtPayload.testfw_lastname === "REDIRECTME")
      return { type: "redirect", url: backendConfig.backendURL + "/redirected-away" };

    if (params.jwtPayload.testfw_lastname === "UNKNOWNME")
      return null; //fall back to the normal lookup, which won't find this user
    if (params.jwtPayload.testfw_lastname === "NOACCOUNTME")
      return params.provider; //an entity in the right schema, but not an account

    const schemaSP = wrd<WRDSchemaLike["wrd:testschema"]>("webhare_testsuite:oidc-sp");
    const matchUser = await schemaSP.search("wrdPerson", "wrdContactEmail", params.jwtPayload.testfw_email);
    if (matchUser) {
      return matchUser;
    }

    const userInfo = await fetchUserInfo(params.wrdSchema, params.provider, params.accessToken!);
    if (userInfo.family_name !== params.jwtPayload.testfw_lastname)
      throw new Error(`Userinfo endpoint did not return expected data - family_name = ${userInfo.family_name}, expected ${params.jwtPayload.testfw_lastname}`);

    return await runInWork(async () => {
      const [autounit] = await schemaSP.upsert("whuserUnit", { wrdTag: "AUTOUNIT" }, { wrdTitle: "OIDC Auto added users" });
      return await schemaSP.insert("wrdPerson", {
        wrdFirstName: params.jwtPayload!.testfw_firstname,
        wrdLastName: params.jwtPayload!.testfw_lastname + " (OIDC)",
        wrdContactEmail: params.jwtPayload!.testfw_email,
        whuserUnit: autounit,
        wrdauthAccountStatus: { status: "active" },
        whuserComment: params.finalURL
      });
    });
  }
}
