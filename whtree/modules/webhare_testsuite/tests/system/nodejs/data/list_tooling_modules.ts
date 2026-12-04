/* Import the data packages as an application would and print which development tooling modules got loaded.
   Invoked by test_import_cost.ts in a separate process, because the test runner itself may load tooling */

import "@webhare/whdb";
import "@webhare/wrd";
import "@webhare/whfs";

const tooling = ["/node_modules/typescript/", "/node_modules/prettier/", "/node_modules/@redocly/"];
console.log(JSON.stringify(Object.keys(require.cache).filter(module => tooling.some(part => module.includes(part)))));
