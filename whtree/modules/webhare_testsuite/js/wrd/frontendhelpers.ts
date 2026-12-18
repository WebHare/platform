import type { FrontendAuthApi } from "@mod-webhare_testsuite/webdesigns/basetestjs/pages/wrdauthtest";
import * as test from "@webhare/test-frontend";

/**  */
export async function prepareWRDAuthTest(mailpart: string, options?: {
  /** Test with multisite login */
  multisite?: boolean;
  /** Test JS site */
  js?: boolean;
  /** Test JS page */
  jsPage?: boolean;
  /** Set password requirements */
  passwordValidationChecks?: string[];
  /** User language for user pietje */
  pietje_lang?: string;
}) {
  const starturl = `${test.getTestSiteRoot()}testpages/wrdauthtest${options?.jsPage ? "-jspage" : options?.multisite ? '-multisite' : ''}/`;
  const mailsuffix = `-${mailpart}@beta.webhare.net`;
  const testdata = await test.invoke('mod::webhare_testsuite/lib/internal/testsite.whlib#SetupWRDAuth', starturl, mailsuffix, {
    multisite: Boolean(options?.multisite),
    js: Boolean(options?.js),
    password_validation_checks: options?.passwordValidationChecks,
    pietje_lang: options?.pietje_lang,
  }); //executes TestInvoke_SetupWRDAuth
  await test.load(starturl);

  const frontendAuthApi = test.importExposed<FrontendAuthApi>("frontendAuthApi");

  if (frontendAuthApi.isLoggedIn()) {
    await frontendAuthApi.logout();
    await test.load(starturl);
  }

  return {
    formurl: testdata.url,
    /** Id of the WRD entity for user pietje */
    pietjeId: testdata.pietjeid as number,
    starturl,
    mailsuffix
  };
}
