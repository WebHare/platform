import * as test from '@webhare/test-frontend';

export function forceResetConsent() {
  test.getDoc().cookie = "webhare-testsuite-consent=;path=/";
}

//The GTM install code initializes with gtag('js', ...). The GA4 snippet does too, but also configures its account
function isGTMSnippet(script: string) {
  return script.includes("gtag('js'") && !script.includes("gtag('config'");
}

//The GTM script as the publisher inserts it for the testsuite's container
const gtmScriptURL = "https://www.googletagmanager.com/gtm.js?id=GTM-TN7QQM";

export function checkForGTM(opts: { remote?: 1; snippet?: 1 }) {
  try {
    test.eq(0, test.qSA("script[src*='gtm.tn7qqm.js']").length, `gtm.tn7qqm.js should NOT be loaded`);
    //Match the exact URL we insert: Google's own tag may add extra gtm.js loads for the same container (eg. with is_td=1) at an unpredictable moment
    test.eq(opts.remote ? 1 : 0, test.qSA(`script[src='${gtmScriptURL}']`).length, `${gtmScriptURL} should ${opts.remote ? '' : 'NOT '}be loaded`);
    test.eq(opts.snippet ? 1 : 0, test.qSA("script:not([src])").filter(n => isGTMSnippet(n.textContent || "")).length, `GTM snippet should ${opts.snippet ? '' : 'NOT '}be present`);
    test.eq(0, test.qSA("noscript").filter(n => n.textContent?.includes("googletagmanager.com/ns.html")).length, `GTM noscript iframe should NOT be present`);
  } catch (e) {
    console.log("GTM check failed, current scripts:", JSON.stringify(Array.from(test.qSA("script")).map(s => s.src)));
    console.log(e);
    throw e;
  }
}
