
import { litty, type Litty } from "@webhare/litty";
import type { PagePluginFunction, PagePluginInit, PagePluginRequest } from "@webhare/router";
import { stringify } from "@webhare/std";
import { parseYamlPluginConfig } from "@webhare/whfs/src/applytester";

declare module "@webhare/frontend" {
  interface FrontendDataTypes {
    "socialite:gtm": {
      /** Account ID, usually GTM-XXXXXX */
      a: string;
      /** True if GTM is manually activated */
      m: boolean;
    };
  }
}

interface GTMPluginData {
  account: string;
  integration: "script" | "assetpack";
  launch: "pagerender" | "manual";
}

function printDataLayerPushes(hookdata: GTMPluginData, response: PagePluginRequest): Litty {
  if (!response.pageMetadata.dataLayer.length)
    return litty``;

  const pushes = response.pageMetadata.dataLayer.map(entry => stringify(entry, { target: "script" })).join(",");
  return litty`<script>window.dataLayer.push(${pushes})</script>`;
}

//wn-socialite-gtm pushes doesn't violate CSP .. but is not allowed in the <head> being a custom element,
function printInertPushes(hookdata: GTMPluginData, response: PagePluginRequest): Litty {
  if (!response.pageMetadata.dataLayer.length)
    return litty``;

  return litty`<wh-socialite-gtm push="${JSON.stringify(response.pageMetadata.dataLayer)}"></wh-socialite-gtm>`;
}

export function hookComposer(init: PagePluginInit, response: PagePluginRequest) {
  const hookdata = parseYamlPluginConfig<GTMPluginData>(init.settings);
  if (hookdata.account) {

    if (!hookdata.account.match(/^GTM-[A-Z0-9]{5}[A-Z0-9]*/))
      throw new Error("Invalid GTM account: " + hookdata.account);

    //FIXME skip the tags (but not any wh-socialite-datalayer nodes?) if webdesign->ispreviewpage

    //TODO implement all of gtmplugin.whlib
    //TODO stop calling ourselves socialite
    if (hookdata.integration === 'script' && hookdata.launch === 'pagerender') {
      //adding us as a simple script. our own JS has no control over when we get loaded but we follow the official install code:
      //https://support.google.com/tagmanager/answer/14847097
      response.insertAt("dependencies-top",
        litty`<script async src="https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(hookdata.account)}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());</script>`);
    } else {
      response.setFrontendData("socialite:gtm", { a: hookdata.account, m: hookdata.launch === 'manual' });
    }
  }

  //Even if no account is configured we'll still process dataLayer pushes. We'll assume you've set up your own integration
  const useScriptPush = hookdata.integration === 'script' && hookdata.launch === 'pagerender';
  if (useScriptPush)
    response.insertAt("dependencies-bottom", () => printDataLayerPushes(hookdata, response));
  else
    response.insertAt("body-bottom", () => printInertPushes(hookdata, response));
}

//validate signatures
hookComposer satisfies PagePluginFunction;
