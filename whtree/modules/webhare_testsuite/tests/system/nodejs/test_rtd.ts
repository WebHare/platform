import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { buildRTD, buildWidget, IntExtLink, ResourceDescriptor, RichTextDocument, WebHareBlob } from "@webhare/services";
import { buildRTDFromHareScriptRTD, exportAsHareScriptRTD, exportRTDToRawHTML, type HareScriptRTD } from "@webhare/hscompat";
import { beginWork, commitWork, db, rollbackWork, runInWork } from "@webhare/whdb";
import { openFile, whfsType } from "@webhare/whfs";
import { loadlib } from "@webhare/harescript";
import { createWRDTestSchema, getLegacyWRDSchema } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import { buildInstance, type RTDBlock, type RTDInlineItem, type RTDSource, type RTDExport, type Instance } from "@webhare/services/src/richdocument";
import { addMissingScanData, decodeEmbeddedScanData, decodeScanData, isResourceDescriptor, type ExportedResource } from "@webhare/services/src/descriptor";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { fetchUCLink } from "./data/image-fetch";
import { fetchPreviewAsDoc } from "@mod-webhare_testsuite/js/whfs";
import { xmlToJS, type XMLToJSElement } from "@mod-system/js/internal/generation/xmlhelpers";
import { getSignedWHDebugOptions } from "@webhare/router/src/debug";
import { lookupRTDBlockStyle } from "@webhare/services/src/richdocument-styles";
import type { CSPRTDBlockStyle, CSPRTDStructure } from "@webhare/whfs/src/siteprofiles";
import { pick } from "@webhare/std";

// An exportable RTD should always be a valid input source
({} as RTDExport) satisfies RTDSource;

///A resourcedescriptor compare that compares the metadata, including the file name
function compareRDMetadata(expect: unknown, actual: unknown, path: string) {
  if (!isResourceDescriptor(expect) || !isResourceDescriptor(actual))
    return;

  test.eqPartial(expect.getMetadata(), actual.getMetadata(), { path });
  return true;
}

async function verifySimpleRoundTrip(doc: RichTextDocument) {
  const exported = await doc.export();
  const docFromExported = await buildRTD(exported);
  test.eq(doc.blocks, docFromExported.blocks, { onCompare: compareRDMetadata });

  const hs = await exportAsHareScriptRTD(doc);
  const doc2 = await buildRTDFromHareScriptRTD(hs);
  test.eq(doc.blocks, doc2.blocks, { onCompare: compareRDMetadata });
  return hs;
}

const roundTripTests = new Array<{
  hs: HareScriptRTD;
  doc: RichTextDocument;
}>;

function fixTSHSIncompatibilities(data: any) {
  for (const instances of data.instances) {
    if ("creationdate" in instances.data && (!instances.data.creationdate || instances.data.creationdate.getTime() < 0))
      delete instances.data.creationdate;
  }
}

async function verifyRoundTrip(doc: RichTextDocument) {
  const hs = await verifySimpleRoundTrip(doc);
  roundTripTests.push({ hs, doc });

  // Convert instance data members to the correct type HS expects
  fixTSHSIncompatibilities(hs);

  //Test roundtrip through WHFS
  await beginWork();
  const tempfile = await (await test.getTestSiteJSTemp()).ensureFile("roundtrip", { type: "platform:filetypes.richdocument" });
  await whfsType("platform:filetypes.richdocument").set(tempfile.id, { data: doc });
  const doc3 = (await whfsType("platform:filetypes.richdocument").get(tempfile.id)).data as RichTextDocument;
  test.eq(doc.blocks, doc3.blocks, { onCompare: compareRDMetadata });

  //Test roundtrip through HareScript WHFS SetInstanceData
  //FIXME this should also set whfsSettingId and whfsFileId again on instances?
  const hsWHFSType = await loadlib("mod::system/lib/whfs.whlib").openWHFSType("http://www.webhare.net/xmlns/publisher/richdocumentfile");
  await hsWHFSType.setInstanceData(tempfile.id, { data: hs });
  const doc4 = (await whfsType("platform:filetypes.richdocument").get(tempfile.id)).data as RichTextDocument;
  test.eq(doc.blocks, doc4.blocks, { onCompare: compareRDMetadata });

  //Test roundtrip through HareScript WHFS GetInstanceData
  const hsInstance = await hsWHFSType.getInstanceData(tempfile.id);

  if ("data" in hsInstance && "instances" in hsInstance.data) {
    fixTSHSIncompatibilities(hsInstance.data);
  }

  const doc5 = await buildRTDFromHareScriptRTD(hsInstance.data);
  test.eq(doc.blocks, doc5.blocks, { onCompare: compareRDMetadata });

  await rollbackWork();
}

async function verifyWidgetRoundTrip(widget: Instance) {
  const testtype = whfsType("webhare_testsuite:global.generic_test_type");
  test.eq(await widget.export(), await (await buildInstance(await widget.export())).export());

  await beginWork();
  const tempfile = await (await test.getTestSiteJSTemp()).ensureFile("roundtrip", { type: "platform:filetypes.richdocument" });
  await testtype.set(tempfile.id, { anInstance: widget });
  await commitWork();
  // console.log(await widget.export());

  const returnedWidget = (await testtype.get(tempfile.id)).anInstance as Instance;
  // console.log(await returnedWidget.export());
  test.eqPartial(await returnedWidget.export(), await widget.export());
}

async function testReader() {
  const widgetHolder = await (await test.getTestSiteJS()).openFile("/testpages/widgetholder");
  const aboutAFish = await whfsType("platform:filetypes.richdocument").get(widgetHolder.id, { export: true });

  test.eq([
    {
      tag: 'p', items: [{ text: 'indirect html widget:' }]
    }, {
      widget: {
        whfsType: 'http://www.webhare.net/xmlns/webhare_testsuite/rtd/widgetblock',
        data: {
          widgets: ["site::webhare_testsuite.testsitejs/TestPages/htmlwidget"]
        }
      }
    }, {
      tag: 'p',
      items: [{ text: 'indirect jswidget:' }]
    }, {
      widget: {
        whfsType: 'http://www.webhare.net/xmlns/webhare_testsuite/rtd/widgetblock',
        data: {
          widgets: ["site::webhare_testsuite.testsitejs/TestPages/jswidget"]
        }
      }
    }, {
      tag: 'p',
      items: [{ text: 'direct html widget:' }]
    }, {
      widget: {
        whfsType: 'platform:widgets.html',
        data: {
          html: "<b>direct html</b>"
        }
      }
    }, {
      tag: 'p',
      items: [{ text: 'direct jswidget:' }]
    }, {
      widget: {
        whfsType: 'webhare_testsuite:base_test.jswidget1',
        data: {
          field1: "jswidget-direct2"
        }
      }
    }, {
      tag: 'p',
      items: [
        { text: 'Een afbeelding: ' },
        {
          image: {
            file: { base64: /^\/9j/ },
            sourceFile: "site::webhare_testsuite.testsitejs/TestPages/imgeditfile.jpeg",
            extension: '.jpg',
            mediaType: 'image/jpeg',
            width: 428,
            height: 284,
            hash: test.wellKnownHashes.snowbeagleJPG,
            dominantColor: /^#[0-9A-F]{6}$/,
            fileName: 'imagecid-81400' //The test site was exported when a content id was still stored as an image's file name
          },
          alt: 'I&G',
          width: 160,
          height: 120
        }
      ]
    }, {
      tag: "p",
      items: [
        { text: "Een " },
        { text: "externe", link: { externalLink: "https://beta.webhare.net/" }, },
        { text: " en een " },
        { text: "interne", link: { internalLink: "site::webhare_testsuite.testsitejs/TestPages/rangetestfile.jpeg", append: "#dieper" } },
        { text: " link." }
      ]
    }
  ], aboutAFish.data);
}

async function testHSReader() {
  await beginWork();
  const tempBeagleWidgets = await (await test.getTestSiteJSTemp()).ensureFile("beagle-widgets", { type: "platform:filetypes.richdocument" });
  await loadlib("mod::webhare_testsuite/lib/publisher/testsupport.whlib").SetSnowBeagleWidgetTestDoc(tempBeagleWidgets.id);
  await commitWork();

  const docBeagleWidgets = await whfsType("platform:filetypes.richdocument").get(tempBeagleWidgets.id, { export: true });
  test.eq([
    { tag: 'p', items: [{ text: 'indirect html widget:' }] },
    {
      widget: {
        whfsType: 'http://www.webhare.net/xmlns/webhare_testsuite/rtd/widgetblock',
        data: {
          widgets: ['site::webhare_testsuite.testsitejs/TestPages/htmlwidget']
        }
      }
    },
    { tag: 'p', items: [{ text: 'indirect jswidget:' }] },
    {
      widget: {
        whfsType: 'http://www.webhare.net/xmlns/webhare_testsuite/rtd/widgetblock',
        data: {
          widgets: ['site::webhare_testsuite.testsitejs/TestPages/jswidget']
        }
      }
    },
    {
      tag: 'p',
      items: [
        { text: 'Een afbeelding: ' },
        {
          alt: 'I&G',
          width: 160,
          height: 120,
          image: {
            file: { base64: /^\/9j/ },
            sourceFile: 'site::webhare_testsuite.testsitejs/TestPages/imgeditfile.jpeg',
            extension: '.jpg',
            mediaType: 'image/jpeg',
            width: 428,
            height: 284,
            dominantColor: /^#[0-9A-F]{6}$/,
            hash: test.wellKnownHashes.snowbeagleJPG,
            fileName: 'bob.jpg'
          }
        }
      ]
    },
    {
      tag: 'p',
      items: [
        { text: 'Een ' },
        {
          text: 'externe',
          link: { externalLink: 'https://beta.webhare.net/' }
        },
        { text: ' en een ' },
        {
          text: 'interne',
          link: {
            internalLink: 'site::webhare_testsuite.testsitejs/TestPages/rangetestfile.jpeg',
            append: '#dieper'
          }
        },
        { text: ' link.' }
      ]
    }
  ], docBeagleWidgets.data);
}

async function testHSReaderTables() {
  await beginWork();
  const tempBeagleTables = await (await test.getTestSiteJSTemp()).ensureFile("beagle-tables", { type: "platform:filetypes.richdocument" });
  await loadlib("mod::webhare_testsuite/lib/publisher/testsupport.whlib").SetSnowBeagleTabledTestDoc(tempBeagleTables.id);
  await commitWork();

  const docBeagleTables = await whfsType("platform:filetypes.richdocument").get(tempBeagleTables.id, { export: true });
  test.assert(docBeagleTables.data);

  test.eq([
    {
      tag: 'h1',
      items: [
        { text: 'Ik ben      een ' },
        { text: 'heading 1&', bold: true }
      ]
    },
    { tag: 'p', items: [{ text: "\n" }] },
    {
      tag: 'p',
      items: [
        { text: 'Ik ben een ' },
        { text: '<normale>', bold: true },
        { text: ' ' },
        { text: 'b-lex', link: { externalLink: 'http://b-lex.nl/' } },
        { text: ' ' },
        { text: 'paragraaf', italic: true },
        { text: '\nmet een      soft-break. Check deze afbeelding: ' },
        {
          alt: 'I&G',
          width: 160,
          height: 120,
          image: {
            file: { base64: /^\/9j/ },
            extension: '.jpg',
            mediaType: 'image/jpeg',
            width: 428,
            height: 284,
            dominantColor: /^#[0-9A-F]{6}$/,
            hash: test.wellKnownHashes.snowbeagleJPG,
            fileName: 'bob.jpg'
          }
        }
      ]
    },
    {
      tag: 'table',
      caption: "Met een captie!",
      className: "maintable",
      colGroups: [
        { cols: [{ width: 25 }, { width: 45 }] }
      ],
      rowGroups: [{
        rows: [{
          cells: [
            {
              scope: "col",
              cellItems: [{
                tag: 'p',
                items: [{ text: "Cell 1 para 1" }]
              }, {
                tag: 'p',
                items: [{ text: "Cell 1 para 2" }]
              }]
            },
            {
              scope: "col",
              className: "cell2",
              cellItems: [{
                tag: 'p',
                items: [{ text: "Cell 2 para 1" }]
              }]
            }

          ]
        }, {
          cells: [
            {
              rowSpan: 2,
              className: "cell1",
              cellItems: [{
                tag: 'p',
                items: [{ text: "Cell 3" }]
              }]
            },
            {
              cellItems: [{
                tag: 'p',
                items: [{ text: "Cell 4" }]
              }]
            }
          ]
        }, {
          cells: [
            {
              cellItems: [{
                tag: 'p',
                items: [{ text: "Next to the rowspan 2" }]
              }]
            }
          ]
        }, {
          cells: [
            {
              colSpan: 2,
              cellItems: [{
                tag: 'p',
                items: [{ text: "Colspan 2" }]
              }]
            }
          ]
        }]
      }]
    }
  ], docBeagleTables.data);

  await verifySimpleRoundTrip(await buildRTD(docBeagleTables.data));
}

async function testBuilder() {
  // eslint-disable-next-line no-constant-condition -- TS API type tests
  if (false) {
    ({ text: "A text", bold: true }) satisfies RTDInlineItem;
    ///@ts-expect-error kabooya is not valid
    ({ text: "A text", bold: true, kabooya: true }) satisfies RTDInlineItem;
    ({ text: "text-me", link: new IntExtLink("https://webhare.dev/") }) satisfies RTDInlineItem;
    ({ text: "text-me", link: new IntExtLink(16), target: "_blank" }) satisfies RTDInlineItem;
    ({ text: "text-me", target: "_blank" }) satisfies RTDInlineItem;
  }

  {
    const emptydoc = new RichTextDocument;
    test.eq(emptydoc.blocks, (await buildRTD([])).blocks);
    test.eq(null, await exportRTDToRawHTML(emptydoc));
    test.assert(emptydoc.isEmpty());
    await verifySimpleRoundTrip(emptydoc); //verifyRoundTrip doesn't support 'null' documents
  }

  {
    const doc = await buildRTD([
      { h1: ["Heading 1"] },
      { h6: ["Heading 6"] },
      { tag: "p", items: [] }, //empty line without items
      { "p.superpara": [{ text: "Hi <> everybody!" }] },
      { "p.normal": [{ text: "default p" }] },
      { "div.mycustomstyle": [{ text: "custom div" }] }, //RTD types can set containertag="div" for a block style
      { div: [{ text: "default div" }] }
    ]);
    test.assert(!doc.isEmpty());

    test.eq([
      { tag: "h1", items: [{ text: "Heading 1" }] },
      { tag: "h6", items: [{ text: "Heading 6" }] },
      { tag: "p", items: [] }, //empty line
      { tag: "p", className: "superpara", items: [{ text: "Hi <> everybody!" }] },
      { tag: "p", items: [{ text: "default p" }] },
      { tag: "div", className: "mycustomstyle", items: [{ text: "custom div" }] },
      { tag: "div", items: [{ text: "default div" }] }
    ], doc.blocks);
    //<br data-wh-rte="bogus"/> is required by the current RTD in fully empty paragraphs
    test.eq('<html><body><h1 class="heading1">Heading 1</h1><h6 class="heading6">Heading 6</h6><p class="normal"><br data-wh-rte="bogus"/></p><p class="superpara">Hi &lt;&gt; everybody!</p><p class="normal">default p</p><div class="mycustomstyle">custom div</div><div class="normal">default div</div></body></html>', await exportRTDToRawHTML(doc));

    await verifyRoundTrip(doc);
  }

  { //test a RTD with *only* images (as either link or instance will trigger a WHFS spillover of the actual RTD data)}
    //TODO have WRD/RTD builder fill in the missing metadata for us instead of providing all the get* options
    const fish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getHash: true, getImageMetadata: true, getDominantColor: true });
    const doc = await buildRTD([{ p: ["Dit is een test met image: ", { image: fish }] }]);
    test.assert(!doc.isEmpty());

    test.eq(/<html><body><p class="normal">Dit is een test met image: <img class="wh-rtd__img" src="cid:.*"/, await exportRTDToRawHTML(doc));
    await verifyRoundTrip(doc);
  }

  { //test a RTD with *only* images AND a source object reference
    const fish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getHash: true, getImageMetadata: true, getDominantColor: true, sourceFile: (await openFile("site::webhare_testsuite.testsitejs/TestPages/imgeditfile.jpeg")).id });
    const doc = await buildRTD([{ p: ["Dit is een test met image: ", { image: fish }] }]);
    test.assert(!doc.isEmpty());

    test.eq(/<html><body><p class="normal">Dit is een test met image: <img class="wh-rtd__img" src="cid:.*"/, await exportRTDToRawHTML(doc));
    await verifyRoundTrip(doc);
  }

  { //even shorter Build format
    const doc = await buildRTD([
      { "p": "Line 1" },
      //we're still going to retry a blocklevel tag .. having to do a `p:` doesn't seem that bad and otherwise we really start making it ambiguous?
    ]);

    test.eq([{ tag: "p", items: [{ text: "Line 1" }] }], doc.blocks);
    await verifyRoundTrip(doc);
  }

  { //test the inline tags
    const doc = await buildRTD([
      {
        "p": [
          { text: "b", bold: true },
          { text: "i", italic: true },
          { text: "u", underline: true },
          { text: "sup", superScript: true },
          { text: "sub", subScript: true },
          { text: "strikeThrough", strikeThrough: true },
        ],
      }, {
        "p": [
          "we have... ",
          { text: "all of them", bold: true, italic: true, underline: true, superScript: true, subScript: true, strikeThrough: true }
        ]
      }, {
        tag: "ul",
        listItems: [
          { li: [{ items: ["item", { text: "1", bold: true }] }] },
          { li: [{ items: ["item 2"] }] },
        ]
      }
    ]);

    test.eq(`<html><body><p class="normal"><b>b</b><i>i</i><u>u</u><sup>sup</sup><sub>sub</sub><strike>strikeThrough</strike></p><p class="normal">we have... <i><b><u><strike><sub><sup>all of them</sup></sub></strike></u></b></i></p><ul class="unordered"><li>item<b>1</b></li><li>item 2</li></ul></body></html>`, await exportRTDToRawHTML(doc));
    await verifyRoundTrip(doc);
  }

  { //test a-href merging (can't roundtrip that as it's fixed by the parser)
    const doc = await buildRTD([
      {
        "p": [
          { text: "This is a " },
          { text: "hyper", link: "https://webhare.dev/" },
          { text: "link", link: "https://webhare.dev/" },
          { text: "y", link: "https://webhare.dev/", bold: true }
        ]
      }
    ]);

    test.eq(`<html><body>`
      + `<p class="normal">This is a <a href="https://webhare.dev/">hyperlink<b>y</b></a></p>`
      + `</body></html>`, await exportRTDToRawHTML(doc));
  }

  { //test a-href and not being broken up by substyle changes
    const doc = await buildRTD([
      {
        "p": [
          { text: "This is a " },
          { text: "hyperlink", link: "https://webhare.dev/" },
          { text: "y", link: "https://webhare.dev/2" },
          { text: "thing", bold: true, link: "https://webhare.dev/2" },
          { text: "y", link: "https://webhare.dev/2" },
          { text: "doo", italic: true, link: "https://webhare.dev/2" },
          { text: "dle", italic: true },
        ]
      }, {
        "p": [
          { text: "This is a " },
          { text: "new window", link: "https://webhare.dev/", target: "_blank" },
          { text: "-link", link: "https://webhare.dev/" }
        ]
      }
    ]);

    test.eq(`<html><body>`
      + `<p class="normal">This is a <a href="https://webhare.dev/">hyperlink</a><a href="https://webhare.dev/2">y<b>thing</b>y<i>doo</i></a><i>dle</i></p>`
      + `<p class="normal">This is a <a href="https://webhare.dev/" target="_blank">new window</a><a href="https://webhare.dev/">-link</a></p>`
      + `</body></html>`, await exportRTDToRawHTML(doc));
    await verifyRoundTrip(doc);
  }

  { //test images
    const testsitejs = await test.getTestSiteJS();
    const imgEditFile = await testsitejs.openFile("/testpages/imgeditfile.jpeg");
    const goldFish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { sourceFile: imgEditFile.id, getHash: true, getImageMetadata: true, getDominantColor: true });
    const doc = await buildRTD([
      {
        "h2": [
          "This is an image: ",
          {
            image: goldFish,
            width: 240,
            height: 120,
            alt: "Goudvis"
          }
        ]
      }, {
        "p": [
          "This is a linked image: ",
          {
            image: goldFish,
            width: 240,
            height: 120,
            alt: "Goudvis 2",
            float: "left",
            link: new IntExtLink(imgEditFile.id, { append: "#test" })
          }
        ]
      }, {
        "p": [
          "This is an external image: ",
          {
            externalImage: "https://www.webhare.dev/media/webhare.png",
            width: 128,
            height: 128,
            float: "right",
            alt: "External Hare",
          }
        ]
      }
    ]);

    test.eq([
      {
        tag: "h2",
        items: [
          { text: "This is an image: " },
          {
            alt: "Goudvis",
            height: 120,
            image: (ex: ExportedResource) => Boolean("base64" in ex.file && ex.file.base64 && ex.hash === 'aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY'),
            width: 240
          }
        ],
      }, {
        tag: "p",
        items: [
          { text: "This is a linked image: " },
          {
            alt: "Goudvis 2",
            float: "left",
            height: 120,
            width: 240,
            image: (ex: ExportedResource) => Boolean("base64" in ex.file && ex.file.base64 && ex.hash === 'aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY'),
            link: { internalLink: 'site::webhare_testsuite.testsitejs/TestPages/imgeditfile.jpeg', append: "#test" }
          }
        ]
      }, {
        tag: "p",
        items: [
          { text: "This is an external image: " },
          {
            externalImage: "https://www.webhare.dev/media/webhare.png",
            width: 128,
            height: 128,
            float: "right",
            alt: "External Hare",
          }
        ]
      }
    ], await doc.export());

    test.eqPartial({
      image: (res: ResourceDescriptor): boolean => res.hash === 'aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY',
      width: 240,
      height: 120,
      alt: "Goudvis"

    }, (doc.blocks[0] as any).items[1]);

    await verifyRoundTrip(doc);
  }

  // test list
  {
    const doc = await buildRTD([
      {
        tag: "ul",
        listItems: [
          {
            li: [
              {
                items: [{ text: "Item 1" }]
              }
            ]
          }, {
            li: [
              {
                items: [{ text: "Item 2" }]
              }, {
                tag: "ol",
                listItems: [
                  {
                    li: [{ items: [{ text: "Item 3" }] }]
                  }, {
                    li: [{ items: [{ text: "Item 4" }] }]
                  }
                ]
              }
            ]
          }
        ]
      }, {
        tag: "ol",
        className: "mylist",
        listItems: [{ li: [{ items: ["Ordered Item 1"] }] }]
      }
    ]);

    test.eq(`<html><body>`
      + `<ul class="unordered"><li>Item 1</li><li>Item 2<ol class="ordered"><li>Item 3</li><li>Item 4</li></ol></li></ul>`
      + `<ol class="mylist"><li>Ordered Item 1</li></ol>`
      + `</body></html>`, await exportRTDToRawHTML(doc));
    await verifyRoundTrip(doc);
  }
}

async function testTableColGroups() {
  const rowGroups = [
    {
      rows: [
        { cells: [{ cellItems: [{ p: "R1C1" }] }, { cellItems: [{ p: "R1C2" }] }] },
        { cells: [{ cellItems: [{ p: "R2C1" }] }, { cellItems: [{ p: "R2C2" }] }] }
      ]
    }
  ];
  const expectHead = '<html><body><table class="table wh-rtd__table">';
  const expectTail = '<tbody>'
    + '<tr><td class="wh-rtd__tablecell"><p class="normal">R1C1</p></td><td class="wh-rtd__tablecell"><p class="normal">R1C2</p></td></tr>'
    + '<tr><td class="wh-rtd__tablecell"><p class="normal">R2C1</p></td><td class="wh-rtd__tablecell"><p class="normal">R2C2</p></td></tr>'
    + '</tbody></table></body></html>';
  const expectCols = '<colgroup class="wh-tableeditor-colgroup"><col style="width: 50px;"/><col style="width: 70px;"/></colgroup>';

  ////////////////////////////////////////////////////////////////
  // STORY: The stored HTML of a table with one column group doesn't change, as it's compared with existing documents
  const single = await buildRTD([{ tag: "table", colGroups: [{ cols: [{ width: 50 }, { width: 70 }] }], rowGroups }]);
  test.eq(expectHead + expectCols + expectTail, await exportRTDToRawHTML(single));
  await verifyRoundTrip(single);

  const noCols = await buildRTD([{ tag: "table", colGroups: [{ cols: [] }], rowGroups }]);
  test.eq(expectHead + '<colgroup class="wh-tableeditor-colgroup"></colgroup>' + expectTail, await exportRTDToRawHTML(noCols));
  await verifyRoundTrip(noCols);

  ////////////////////////////////////////////////////////////////
  // STORY: A table without column groups keeps its rows
  const noGroups = await buildRTD([{ tag: "table", colGroups: [], rowGroups }]);
  test.eq(expectHead + expectTail, await exportRTDToRawHTML(noGroups));
  //The importer always creates a column group
  test.eq(noCols.blocks, (await buildRTDFromHareScriptRTD(await exportAsHareScriptRTD(noGroups))).blocks);

  ////////////////////////////////////////////////////////////////
  // STORY: Multiple column groups are stored as one, keeping all column widths and without repeating the rows
  const multipleGroups = await buildRTD([{ tag: "table", colGroups: [{ cols: [{ width: 50 }] }, { cols: [{ width: 70 }] }], rowGroups }]);
  test.eq(expectHead + expectCols + expectTail, await exportRTDToRawHTML(multipleGroups));
  test.eq(single.blocks, (await buildRTDFromHareScriptRTD(await exportAsHareScriptRTD(multipleGroups))).blocks);

  //A group without columns covers one column, so the width after it still applies to the second column
  const emptyFirstGroup = await buildRTD([{ tag: "table", colGroups: [{ cols: [] }, { cols: [{ width: 70 }] }], rowGroups }]);
  test.eq(expectHead + '<colgroup class="wh-tableeditor-colgroup"><col/><col style="width: 70px;"/></colgroup>' + expectTail, await exportRTDToRawHTML(emptyFirstGroup));
  test.eqPartial([{ colGroups: [{ cols: [{ width: 0 }, { width: 70 }] }] }], (await buildRTDFromHareScriptRTD(await exportAsHareScriptRTD(emptyFirstGroup))).blocks);
}

async function testBuildWHFSInstance() {
  const htmlwidget = await buildInstance({ whfsType: "platform:widgets.html", data: { html: "<b>BOLD</b> HTML" } });
  test.eq("platform:widgets.html", htmlwidget.whfsType);
  test.eq({ html: "<b>BOLD</b> HTML" }, htmlwidget.data);

  await verifyWidgetRoundTrip(htmlwidget);

  const twocolwidget = await buildInstance({
    whfsType: "http://www.webhare.net/xmlns/publisher/widgets/twocolumns",
    data: {
      rtdleft: await buildRTD([{ "p": ["Left column"] }]),
      rtdright: [{ items: [{ text: "Right column" }], tag: "p" }] satisfies RTDBlock[]
    }
  });

  test.eq("http://www.webhare.net/xmlns/publisher/widgets/twocolumns", twocolwidget.whfsType);
  test.eq([{ items: [{ text: "Left column" }], tag: "p" }], (twocolwidget.data.rtdleft as RichTextDocument).blocks);
  test.eq([{ items: [{ text: "Right column" }], tag: "p" }], (twocolwidget.data.rtdright as RichTextDocument).blocks);

  test.eqPartial({
    whfsType: "http://www.webhare.net/xmlns/publisher/widgets/twocolumns",
    data: {
      rtdleft: [{ items: [{ text: "Left column" }], tag: "p" }],
      rtdright: [{ items: [{ text: "Right column" }], tag: "p" }] satisfies RTDBlock[]
    }
  }, await twocolwidget.export());

  await verifyWidgetRoundTrip(twocolwidget);

  const testsitejs = await test.getTestSiteJS();
  const imgEditFile = await testsitejs.openFile("/testpages/imgeditfile.jpeg");

  const genericWidget = await buildInstance({
    whfsType: "webhare_testsuite:global.generic_test_type",
    data: {
      myLink: new IntExtLink(imgEditFile.id, { append: "#test" }),
    }
  });

  test.eq({
    whfsType: "webhare_testsuite:global.generic_test_type",
    data: {
      myLink: { internalLink: 'site::webhare_testsuite.testsitejs/TestPages/imgeditfile.jpeg', append: "#test" }
    }
  }, await genericWidget.export());

  await verifyWidgetRoundTrip(genericWidget);

  const tinyPng = await ResourceDescriptor.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVR4AWNgAAAAAgABc3UBGAAAAABJRU5ErkJggg==", "base64"), { sourceFile: imgEditFile.id, getHash: true, getImageMetadata: true, getDominantColor: true });
  const goldfish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { sourceFile: imgEditFile.id, getHash: true, getImageMetadata: true, getDominantColor: true });

  const videowidget = await buildInstance({
    whfsType: "platform:widgets.video",
    data: {
      thumbnail: tinyPng
    }
  });

  test.eq({
    whfsType: "platform:widgets.video",
    data: {
      thumbnail: {
        file: {
          base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVR4AWNgAAAAAgABc3UBGAAAAABJRU5ErkJggg=="
        },
        sourceFile: `site::${testsitejs.name}/TestPages/imgeditfile.jpeg`,
        hash: "g2xejJS3S-eEVhIlKLsqRLTPYbOSLyEeK65b8yf5Xwk",
        extension: ".png",
        mediaType: "image/png",
        width: 1,
        height: 1,
        dominantColor: /^#.*$/
      }
    }
  }, await videowidget.export());

  await verifyWidgetRoundTrip(videowidget);

  const realVideowidget = await buildInstance({
    whfsType: "platform:widgets.video",
    data: {
      thumbnail: goldfish
    }
  });
  test.eqPartial({
    whfsType: "platform:widgets.video",
    data: {
      thumbnail: {
        file: {
          base64: /^iVBO/ //base64 of goudvis
        },
        sourceFile: `site::${testsitejs.name}/TestPages/imgeditfile.jpeg`,
        hash: "aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY",
        width: 385,
      }
    }
  }, await realVideowidget.export());

  await verifyWidgetRoundTrip(realVideowidget);
}

async function testBuildingRTDsWithInstances() {
  const testsitejs = await test.getTestSiteJS();
  const imgEditFile = await testsitejs.openFile("/testpages/imgeditfile.jpeg");
  const goldfish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { sourceFile: imgEditFile.id, getHash: true, getImageMetadata: true, getDominantColor: true });

  {
    const doc = await buildRTD([
      {
        "p": [
          { text: "Bold", bold: true },
          ", ",
          { text: "Italic", italic: true },
          ", ",
          { text: "Underline", underline: true },
          ", ", //keeping *one* buildWidget until all module users have removed it
          { inlineWidget: await buildWidget("http://www.webhare.net/xmlns/publisher/formmergefield", { fieldname: "bu_field" }), bold: true, underline: true }
        ]
      }, {
        "widget": await buildInstance({ whfsType: "platform:widgets.html", data: { html: "<b>BOLD</b> HTML" } })
      }, {
        "widget": await buildInstance({
          whfsType: "http://www.webhare.net/xmlns/publisher/embedvideo",
          data: {
            thumbnail: goldfish
          }
        })
      }, {
        "widget": await buildInstance({
          whfsType: "webhare_testsuite:global.generic_test_type",
          data: {
            aFloat: 2.5,
            aDateTime: new Date("2024-01-01T12:34:56Z"),
            aDay: new Date("2024-01-02"),
            myWhfsRef: imgEditFile.id,
            myWhfsRefArray: []
          }
        })
      }
    ]);

    test.eq([
      {
        tag: "p",
        items: [
          { text: "Bold", bold: true },
          { text: ", " },
          { text: "Italic", italic: true },
          { text: ", " },
          { text: "Underline", underline: true },
          { text: ", " },
          { inlineWidget: test.expectInstance("platform:widgets.mergefield", { fieldname: "bu_field" }), bold: true, underline: true }
        ]
      }, {
        widget: test.expectInstance("platform:widgets.html", { html: "<b>BOLD</b> HTML" })
      }, {
        widget: test.expectInstance("platform:widgets.video", {
          thumbnail: (eGR) => isResourceDescriptor(eGR) && eGR.sourceFile === imgEditFile.id && eGR.hash === "aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY" && eGR.width === 385
        }, { partial: true })
      }, {
        widget: test.expectInstance("webhare_testsuite:global.generic_test_type", {
          aFloat: 2.5
        }, { partial: true })
      }
    ], doc.blocks);

    test.eq([
      {
        tag: "p",
        items: [
          { text: "Bold", bold: true },
          { text: ", " },
          { text: "Italic", italic: true },
          { text: ", " },
          { text: "Underline", underline: true },
          { text: ", " },
          {
            inlineWidget: {
              whfsType: "platform:widgets.mergefield",
              data: {
                fieldname: "bu_field"
              }
            },
            bold: true,
            underline: true
          }
        ]
      }, {
        widget: {
          whfsType: "platform:widgets.html",
          data: {
            html: "<b>BOLD</b> HTML"
          }
        }
      }, {
        widget: w => Boolean(test.eqPartial({
          whfsType: "platform:widgets.video",
          data: {
            thumbnail: {
              file: {
                base64: /^iVBO/ //base64 of goudvis
              },
              sourceFile: `site::${testsitejs.name}/TestPages/imgeditfile.jpeg`,
              hash: "aO16Z_3lvnP2CfebK-8DUPpm-1Va6ppSF0RtPPctxUY",
              width: 385
            }
          }
        }, w))
      }, {
        widget: w => Boolean(test.eqPartial({
          whfsType: "webhare_testsuite:global.generic_test_type",
          data: {
            aFloat: 2.5
          }
        }, w))
      }
    ], await doc.export());

    test.eq(/^<html><body><p class="normal"><b>Bold<\/b>, <i>Italic<\/i>, <u>Underline<\/u>, <b><u><span class="wh-rtd-embeddedobject" data-instanceid=".*"><\/span><\/u><\/b><\/p><div class="wh-rtd-embeddedobject" data-instanceid=".*"><\/div><\/body><\/html>$/, await exportRTDToRawHTML(doc));
    await verifyRoundTrip(doc);

    //Now put that doc into a widget so we can build an Instance containing a Doc containing a Widget containing a Resource
    const twocolwidget = await buildInstance({
      whfsType: "http://www.webhare.net/xmlns/publisher/widgets/twocolumns",
      data: {
        rtdleft: await buildRTD([{ "p": ["Left column"] }]),
        rtdright: doc
      }
    });

    await verifyWidgetRoundTrip(twocolwidget);
  }

  {
    //Verify that we catch broken whfs types
    //@ts-expect-error -- Verify that we catch broken whfs types (string is allowed, but not arbitrary constant strings)
    await test.throws(/No such type/, () => buildInstance({ whfsType: "http://www.webhare.net/nosuchtype" }));
    //@ts-expect-error -- Verify that we signal extra data members in constants
    await test.throws(/Trying to set a value for the non-existing cell 'blah'/, () => buildInstance({ whfsType: "http://www.webhare.net/xmlns/publisher/formmergefield", data: { blah: "bu_field" } }));
    const instanceDataWithExtraProperty = { whfsType: "http://www.webhare.net/xmlns/publisher/formmergefield" as const, data: { fieldname: "bu_field", blah: "extra" } };
    //@ts-expect-error -- Verify that we signal extra data members in variables
    await test.throws(/Trying to set a value for the non-existing cell 'blah'/, () => buildInstance(instanceDataWithExtraProperty));
  }


  {  //Build a RTD containing a RTD

    function verifyWidget(d: RichTextDocument) {
      test.eqPartial([
        {
          "widget": test.expectInstance("http://www.webhare.net/xmlns/publisher/widgets/twocolumns", {}, { partial: true })
        }
      ], d.blocks);

      test.assert('widget' in d.blocks[0]);
      const widget = d.blocks[0].widget.data as { rtdleft: RichTextDocument | null; rtdright: RichTextDocument | null };
      test.eq([{ tag: "p", items: [{ text: "Left column" }] }], widget.rtdleft?.blocks);
      test.eq(null, widget.rtdright);
    }

    const doc = await buildRTD([
      {
        "widget": await buildInstance({
          whfsType: "http://www.webhare.net/xmlns/publisher/widgets/twocolumns",
          data: {
            rtdleft: await buildRTD([{ "p": ["Left column"] }]),
            rtdright: null,
          }
        })
      }
    ]);

    test.eq([
      {
        widget: {
          whfsType: "http://www.webhare.net/xmlns/publisher/widgets/twocolumns",
          data: {
            rtdleft: [{ tag: "p", items: [{ text: "Left column" }] }],
          }
        }
      }
    ], await doc.export());

    verifyWidget(doc);
    await verifyRoundTrip(doc);

    const toHS = await exportAsHareScriptRTD(doc);
    test.eqPartial([
      {
        instanceid: /.+/,
        data: {
          whfstype: 'http://www.webhare.net/xmlns/publisher/widgets/twocolumns',
          rtdleft: {
            instances: [], embedded: [], links: []
          }
        }
      }
    ], toHS.instances);

    test.eq(`<html><body><div class="wh-rtd-embeddedobject" data-instanceid="${toHS.instances[0].instanceid}"></div></body></html>`, await toHS.htmltext.text());

    const rawwidget = toHS.instances[0].data as unknown as { rtdleft: HareScriptRTD | null; rtdright: HareScriptRTD | null };
    test.eq('<html><body><p class="normal">Left column</p></body></html>', await rawwidget.rtdleft?.htmltext.text());

    const doc2 = await buildRTDFromHareScriptRTD(toHS);
    verifyWidget(doc2); //can't directly test.eq compare them due to embedded objects
  }
}

async function testImageFileNames() {
  const rtdType = whfsType("platform:filetypes.richdocument");
  const hsWHFSType = await loadlib("mod::system/lib/whfs.whlib").openWHFSType("http://www.webhare.net/xmlns/publisher/richdocumentfile");
  const getImages = (doc: RichTextDocument) => ((doc.blocks[0] as { items: RTDInlineItem[] }).items).filter(item => "image" in item).map(item => item.image as ResourceDescriptor);

  const imgOptions = { getHash: true, getImageMetadata: true, getDominantColor: true };
  const kikker = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { ...imgOptions, fileName: "kikker.png" });
  const vis = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { ...imgOptions, fileName: "vis.png" }); //same image, different name
  const unnamed = await ResourceDescriptor.fromResource("mod::system/web/tests/snowbeagle.jpg", { ...imgOptions, fileName: undefined });
  test.eq(null, unnamed.fileName);

  const doc = await buildRTD([{ p: [{ image: kikker }, " ", { image: unnamed }, " ", { image: vis }, " ", { image: kikker }] }]);

  // Content ids are derived from the image's contents, so they don't differ between exports or servers
  const hs = await exportAsHareScriptRTD(doc);
  const idBase = `img-${kikker.hash!.substring(0, 16)}`;
  const beagleId = `img-${unnamed.hash!.substring(0, 16)}.jpg`;
  test.eq([
    { contentid: `${idBase}-2.png`, filename: "vis.png" },
    { contentid: `${idBase}.png`, filename: "kikker.png" },
    { contentid: beagleId, filename: beagleId }, //HareScript sees the content id as the file name of an image without one
  ].sort((lhs, rhs) => lhs.contentid.localeCompare(rhs.contentid)), hs.embedded.map(embed => pick(embed, ["contentid", "filename"])).sort((lhs, rhs) => lhs.contentid.localeCompare(rhs.contentid)));
  test.eq(hs.embedded.map(_ => _.contentid).sort(), (await exportAsHareScriptRTD(await buildRTD(await doc.export()))).embedded.map(_ => _.contentid).sort(), "A rebuilt document should get the same content ids");
  test.eq(["kikker.png", null, "vis.png", "kikker.png"], getImages(await buildRTDFromHareScriptRTD(hs)).map(_ => _.fileName));

  // Store in WHFS. The content id is stored where other files have their file name ('f'), the file name is stored in 'n'
  await beginWork();
  const tempfile = await (await test.getTestSiteJSTemp()).ensureFile("imagefilenames", { type: "platform:filetypes.richdocument" });
  await rtdType.set(tempfile.id, { data: doc });
  await commitWork();

  const getImageSettings = async () => (await db<PlatformDB>()
    .selectFrom("system.fs_settings")
    .innerJoin("system.fs_instances", "system.fs_instances.id", "system.fs_settings.fs_instance")
    .select(["system.fs_settings.id", "system.fs_settings.setting"])
    .where("system.fs_instances.fs_object", "=", tempfile.id)
    .where("system.fs_settings.ordering", "=", 1)
    .where("system.fs_settings.blobdata", "is not", null)
    .execute()).sort((lhs, rhs) => lhs.setting.localeCompare(rhs.setting));

  const expectSettings = [
    new RegExp(`"f":"${idBase}-2\\.png".*"n":"vis\\.png"`),
    new RegExp(`"f":"${idBase}\\.png".*"n":"kikker\\.png"`),
    new RegExp(`"f":"${beagleId.replace(".", "\\.")}"`),
  ];
  const verifySettings = async () => {
    const settings = (await getImageSettings()).map(_ => _.setting).sort((lhs, rhs) => (lhs.includes('"n":"vis') ? 0 : lhs.includes('"n":"kikker') ? 1 : 2) - (rhs.includes('"n":"vis') ? 0 : rhs.includes('"n":"kikker') ? 1 : 2));
    test.eq(expectSettings, settings);
    test.assert(!settings[2].includes('"n":'), "An image without a file name shouldn't store one");
  };
  await verifySettings();

  const fromWHFS = (await rtdType.get(tempfile.id)).data as RichTextDocument;
  test.eq(["kikker.png", null, "vis.png", "kikker.png"], getImages(fromWHFS).map(_ => _.fileName));

  // HareScript reads the same names, and keeps them (and the content ids) when it stores the document
  const hsInstance = await hsWHFSType.getInstanceData(tempfile.id);
  const expectHSEmbedded = [...hs.embedded].sort((lhs, rhs) => lhs.contentid.localeCompare(rhs.contentid)).map(embed => pick(embed, ["contentid", "filename"]));
  test.eq(expectHSEmbedded, hsInstance.data.embedded.map((embed: { contentid: string; filename: string }) => pick(embed, ["contentid", "filename"])));

  await beginWork();
  await hsWHFSType.setInstanceData(tempfile.id, { data: hsInstance.data });
  await commitWork();
  await verifySettings();
  test.eq(["kikker.png", null, "vis.png", "kikker.png"], getImages((await rtdType.get(tempfile.id)).data as RichTextDocument).map(_ => _.fileName));

  // Storing a document we read back keeps the content ids too
  await beginWork();
  await rtdType.set(tempfile.id, { data: fromWHFS });
  await commitWork();
  await verifySettings();

  // The file name is used in the image's URL, but isn't needed to find the image
  const stored = getImages((await rtdType.get(tempfile.id)).data as RichTextDocument);
  const kikkerLink = stored[0].toResized({ method: "none", format: "keep" }).link;
  test.eq(/\/kikker\.png$/, kikkerLink);
  test.eq(/\/image\.jpg$/, stored[1].toResized({ method: "none", format: "keep" }).link);
  test.eq(/\/vis\.png$/, stored[2].toResized({ method: "none", format: "keep" }).link);
  test.eq(kikker.hash, (await fetchUCLink(kikkerLink, "image/png")).resource.hash);
  test.eq(kikker.hash, (await fetchUCLink(kikkerLink.replace(/\/kikker\.png$/, "/anothername.png"), "image/png")).resource.hash, "The name in the URL shouldn't matter");

  const renderedBefore = await loadlib("mod::publisher/lib/publisher.whlib").GetRichDocumentAsHtmlFragment((await hsWHFSType.getInstanceData(tempfile.id)).data) as WebHareBlob;
  test.eq(/<img[^>]+src="[^"]+\/kikker\.[a-z]+"/, await renderedBefore.text(), "HareScript should render the file name too");

  // Rename an image. Its content id stays and the URL that's already published keeps working
  const toRename = (await rtdType.get(tempfile.id)).data as RichTextDocument;
  const frog = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { ...imgOptions, fileName: "frog.png" });
  const renamedDoc = await buildRTD([{ p: [{ image: frog }, " ", { image: getImages(toRename)[1] }, " ", { image: getImages(toRename)[2] }, " ", { image: frog }] }]);

  await beginWork();
  await rtdType.set(tempfile.id, { data: renamedDoc });
  await commitWork();

  const renamed = getImages((await rtdType.get(tempfile.id)).data as RichTextDocument);
  test.eq(["frog.png", null, "vis.png", "frog.png"], renamed.map(_ => _.fileName));
  const frogLink = renamed[0].toResized({ method: "none", format: "keep" }).link;
  test.eq(/\/frog\.png$/, frogLink);
  test.eq(kikker.hash, (await fetchUCLink(frogLink, "image/png")).resource.hash);
  test.eq(kikker.hash, (await fetchUCLink(kikkerLink, "image/png")).resource.hash, "The URL from before the rename should still work");

  // Images stored before file names were kept have no 'n': they have no file name, and their content id as HareScript filename
  await beginWork();
  for (const setting of await getImageSettings())
    await db<PlatformDB>().updateTable("system.fs_settings").set({ setting: setting.setting.replace(/,?"n":"[^"]*"/, "") }).where("id", "=", setting.id).execute();
  await commitWork();

  test.eq([null, null, null, null], getImages((await rtdType.get(tempfile.id)).data as RichTextDocument).map(_ => _.fileName));
  for (const embed of (await hsWHFSType.getInstanceData(tempfile.id)).data.embedded)
    test.eq(embed.contentid, embed.filename);

  // HareScript makes up 'noname.<ext>' for a file without a name. That isn't a file name: we don't store it, and ignore it where it was stored
  const nonameData = (await hsWHFSType.getInstanceData(tempfile.id)).data;
  await beginWork();
  await hsWHFSType.setInstanceData(tempfile.id, { data: { ...nonameData, embedded: nonameData.embedded.map((embed: { filename: string }) => ({ ...embed, filename: "noname.png" })) } });
  await commitWork();
  for (const setting of await getImageSettings())
    test.assert(!setting.setting.includes('"n":'), `Shouldn't have stored a file name in ${setting.setting}`);

  await beginWork();
  for (const setting of await getImageSettings())
    await db<PlatformDB>().updateTable("system.fs_settings").set({ setting: setting.setting.replace(/^hson:\{/, 'hson:{"n":"noname.png",') }).where("id", "=", setting.id).execute();
  await commitWork();
  for (const setting of await getImageSettings())
    test.assert(setting.setting.includes('"n":"noname.png"'), `Should have added the file name to ${setting.setting}`);

  test.eq([null, null, null, null], getImages((await rtdType.get(tempfile.id)).data as RichTextDocument).map(_ => _.fileName));
  for (const embed of (await hsWHFSType.getInstanceData(tempfile.id)).data.embedded)
    test.eq(embed.contentid, embed.filename);

  // TypeScript doesn't take it from a HareScript document either, and doesn't store it if it's given one
  const nonameHS: HareScriptRTD = { ...nonameData, embedded: nonameData.embedded.map((embed: { filename: string }) => ({ ...embed, filename: "noname.png" })) };
  test.eq([null, null, null, null], getImages(await buildRTDFromHareScriptRTD(nonameHS)).map(_ => _.fileName));

  const nonameImage = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { ...imgOptions, fileName: "noname.png" });
  await beginWork();
  await rtdType.set(tempfile.id, { data: await buildRTD([{ p: [{ image: nonameImage }] }]) });
  await commitWork();
  test.eq(1, (await getImageSettings()).length);
  for (const setting of await getImageSettings())
    test.assert(!setting.setting.includes('"n":'), `TypeScript shouldn't have stored a file name in ${setting.setting}`);
  test.eq([null], getImages((await rtdType.get(tempfile.id)).data as RichTextDocument).map(_ => _.fileName));

  // An embedded image's file name doesn't decide its type, like its content id didn't
  const unknownData = new ResourceDescriptor(WebHareBlob.from("Not an image"), { mediaType: "application/octet-stream", fileName: "manual.pdf", hash: "x" });
  test.eq("application/pdf", decodeScanData(await addMissingScanData(unknownData)).mediaType);
  test.eqPartial({ contentId: "cid-1", metadata: { mediaType: "application/octet-stream", fileName: "manual.pdf" } }, decodeEmbeddedScanData(await addMissingScanData(unknownData, { contentId: "cid-1" })));
}

async function testWRDRoundTrips() {
  console.log("now testing wrd roundtrips.."); //we delayed it so other tests can fail faster as createWRDTestSchema is (still?) slow
  await createWRDTestSchema();
  await beginWork();

  const wrdschema = await getLegacyWRDSchema();
  const testuser = await wrdschema.insert("wrdPerson", { wrdContactEmail: "test_rtd@beta.webhare.net", wrdauthAccountStatus: { status: "active" } });

  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema(wrdschema.tag);
  const hsWRDPersonType = await hsWRDSchema.getType("WRD_PERSON");
  await commitWork();

  for (const { hs, doc } of roundTripTests) {
    //run in works to ensure constraint validation
    await runInWork(async () => {
      await wrdschema.update("wrdPerson", testuser, { richie: doc });
      const { richie } = await wrdschema.getFields("wrdPerson", testuser, ["richie"]);
      test.eq(doc.blocks, richie.blocks, { onCompare: compareRDMetadata });
    });

    await runInWork(async () => {
      //Test roundtrip through HareScript WRD UpdateEntity
      await hsWRDPersonType.UpdateEntity(testuser, { richie: hs });
      const { richie } = await wrdschema.getFields("wrdPerson", testuser, ["richie"]);
      test.eq(doc.blocks, richie.blocks, { onCompare: compareRDMetadata });
    });

    await runInWork(async () => {
      //Test roundtrip through HareScript WRD GetEntityFields
      //FIXME this should also set whfsSettingId and whfsFileId again on instances?
      await wrdschema.update("wrdPerson", testuser, { richie: doc });
      const { richie } = await hsWRDPersonType.getEntityFields(testuser, ["richie"]);

      // Make HS data TS-compatible
      fixTSHSIncompatibilities(richie);

      const richieDoc = await buildRTDFromHareScriptRTD(richie);
      test.eq(doc.blocks, richieDoc.blocks, { onCompare: compareRDMetadata });
    });
  }
}

async function testRegressions() {
  //HTML parser needs to be loose as not everything we find in the database is consistent, we've allowed too many direct writes in the past in HS:
  {
    const htmlWithBadClass = `<html><body><p class="MsoNormal"><span lang="EN-US">The TechMed\nCentre, formerly the Technohal, houses the institute of the same name and\nseveral research groups in the Health area. The building also contains several\nresearch labs and the educational programmes Biomedical Technology, Health\nSciences and Technical Medicine.<p xmlns:o=""></p></span></p></body></html>`;
    const parseResult = await buildRTDFromHareScriptRTD({ htmltext: WebHareBlob.from(htmlWithBadClass), instances: [], embedded: [], links: [] });
    test.eqPartial([
      {
        tag: "p",
        items: [{ text: 'The TechMed Centre, formerly the Technohal, houses the institute of the same name and several research groups in the Health area. The building also contains several research labs and the educational programmes Biomedical Technology, Health Sciences and Technical Medicine.' }]
      }
    ], parseResult.blocks);
  }

  //This wasn't being parsed properly
  {
    const htmlWithUnparsedWidget = `<html><body><div class="-wh-rtd-embeddedobject" data-instanceid="8SOriSRJRu3GUp09y6O8cQ"></div></body></html>`;
    const parseResult = await buildRTDFromHareScriptRTD({
      htmltext: WebHareBlob.from(htmlWithUnparsedWidget), instances: [{
        instanceid: "8SOriSRJRu3GUp09y6O8cQ",
        data: {
          whfstype: "webhare_testsuite:global.generic_test_type",
          aFloat: 2.5,
        }
      }], embedded: [], links: []
    });
    test.eqPartial([
      {
        widget: test.expectInstance("webhare_testsuite:global.generic_test_type", { aFloat: 2.5 }, { partial: true })
      }
    ], parseResult.blocks);
  }
}

async function testRTDOutput() {
  for (const site of ["webhare_testsuite.testsite", "webhare_testsuite.testsitejs"]) {
    ////////////// Tables
    const tabledRTD = await fetchPreviewAsDoc(`site::${site}/testpages/tables`, {
      "wh-debug": getSignedWHDebugOptions({ debugFlags: { "no-minify": true } })
    });
    const table = tabledRTD.body.getElementsByTagName("table")[0];
    test.assert(table);
    // console.dir(xmlToJS(table), { depth: null });
    test.eqPartial({
      ns: 'http://www.w3.org/1999/xhtml',
      tag: 'table',
      attributes: { class: 'wh-rtd__table table' },
      children: [
        {
          tag: 'caption',
          attributes: { class: 'wh-rtd__tablecaption' },
          children: ['table <> caption'],
        },
        {
          tag: 'colgroup',
          attributes: {},
          children: [
            {
              tag: 'col',
              attributes: { style: 'width: 319px;' },
              children: [],
            },
            {
              tag: 'col',
              attributes: { style: 'width: 319px;' },
              children: [],
            },
            {
              tag: 'col',
              attributes: { style: 'width: 319px;' },
              children: [],
            }
          ],
        },
        {
          tag: 'tbody',
          attributes: {},
          children: [
            {
              tag: 'tr',
              attributes: { class: 'wh-rtd--hascolheader' },
              children: [
                {
                  tag: 'td',
                  attributes: { class: 'wh-rtd__tablecell' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R1C1'],
                    }
                  ],
                },
                {
                  tag: 'th',
                  attributes: { class: 'wh-rtd__tablecell', scope: 'col' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R1C2'],
                    }
                  ],
                },
                {
                  tag: 'th',
                  attributes: { class: 'wh-rtd__tablecell', scope: 'col' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R1C3'],
                    }
                  ],
                }
              ],
            },
            {
              tag: 'tr',
              attributes: {},
              children: [
                {
                  tag: 'td',
                  attributes: { class: 'wh-rtd__tablecell' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R2C1'],
                    }
                  ],
                },
                {
                  tag: 'td',
                  attributes: { class: 'wh-rtd__tablecell' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R2C2'],
                    }
                  ],
                },
                {
                  tag: 'td',
                  attributes: { class: 'wh-rtd__tablecell' },
                  children: [
                    {
                      tag: 'a',
                      attributes: { class: 'wh-anchor', id: 'anker' },
                      children: [],
                    },
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R2C3'],
                    }
                  ],
                }
              ],
            },
            {
              tag: 'tr',
              attributes: {},
              children: [
                {
                  tag: 'td',
                  attributes: { class: 'wh-rtd__tablecell', rowspan: '2' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R2D1 rowspan 2'],
                    },
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: [
                        {
                          tag: 'br',
                          attributes: {},
                          children: [],
                        }
                      ],
                    }
                  ],
                },
                {
                  tag: 'td',
                  attributes: { class: 'wh-rtd__tablecell cell1', colspan: '2' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['R2D2 colspan 2'],
                    },
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['cell1 styles'],
                    }
                  ],
                }
              ],
            },
            {
              tag: 'tr',
              attributes: {},
              children: [
                {
                  tag: 'td',
                  attributes: { class: 'wh-rtd__tablecell cell2', colspan: '2' },
                  children: [
                    {
                      tag: 'p',
                      attributes: { class: 'normal' },
                      children: ['cell2 styled'],
                    }
                  ],
                }
              ],
            }
          ],
        }
      ],
    }, xmlToJS(table));

    test.eqPartial({
      tag: "div",
      attributes: {
        class: "wh-rtd__tablewrap table",
      },
      children: [{
        tag: "table"
      }]
    }, xmlToJS(table.parentElement!));


    ////////////// Lists
    const listedRTD = await fetchPreviewAsDoc(`site::${site}/testpages/lists`);
    // console.dir(xmlToJS(listedRTD.body), { depth: null });
    test.eqPartial([
      {
        ns: 'http://www.w3.org/1999/xhtml',
        tag: 'p',
        attributes: { class: 'normal' },
        children: ['Test list'],
      },
      {
        ns: 'http://www.w3.org/1999/xhtml',
        tag: 'ul',
        attributes: { class: 'unordered' },
        children: [
          {
            ns: 'http://www.w3.org/1999/xhtml',
            tag: 'li',
            attributes: {},
            children: ['simple'],
          },
          {
            ns: 'http://www.w3.org/1999/xhtml',
            tag: 'li',
            attributes: {},
            children: [
              'bullet',
              {
                ns: 'http://www.w3.org/1999/xhtml',
                tag: 'ul',
                attributes: {},
                children: [
                  {
                    ns: 'http://www.w3.org/1999/xhtml',
                    tag: 'li',
                    attributes: {},
                    children: [
                      'deeper bullet',
                      {
                        ns: 'http://www.w3.org/1999/xhtml',
                        tag: 'ul',
                        attributes: {},
                        children: [
                          {
                            ns: 'http://www.w3.org/1999/xhtml',
                            tag: 'li',
                            attributes: {},
                            children: ['deepest bullet'],
                          }
                        ],
                      }
                    ],
                  }
                ],
              }
            ],
          }
        ],
      },
      {
        ns: 'http://www.w3.org/1999/xhtml',
        tag: 'ol',
        attributes: { class: 'ordered' },
        children: [
          {
            ns: 'http://www.w3.org/1999/xhtml',
            tag: 'li',
            attributes: {},
            children: [
              'numbered list',
              {
                ns: 'http://www.w3.org/1999/xhtml',
                tag: 'ol',
                attributes: {},
                children: [
                  {
                    ns: 'http://www.w3.org/1999/xhtml',
                    tag: 'li',
                    attributes: {},
                    children: ['level 2 (so number 1.1)'],
                  }
                ],
              }
            ],
          }
        ],
      }
    ], listedRTD.contentElements);

    ////////////// Images
    const imageRTD = await fetchPreviewAsDoc(`site::${site}/testpages/images`);
    // console.dir(xmlToJS(listedRTD.body), { depth: null });
    test.eqPartial([
      {
        ns: 'http://www.w3.org/1999/xhtml',
        tag: 'p',
        attributes: { class: 'normal' },
        children: [
          {
            tag: 'img',
            attributes: {
              class: 'wh-rtd__img wh-rtd__img--floatleft',
              width: "240",
              height: /^14[78]$/ //slight rounding differencea between HS/TS
            },
          }, "Next to a floating image"
        ]
      }
    ], imageRTD.contentElements);
  }
}

//The renderer gives a block the tag and class of its block style in the RTD type. Verify we find the same block styles as LookupStyle in structuredef.whlib
function testRTDBlockStyleLookup() {
  const baseStyle: Omit<CSPRTDBlockStyle, "tag" | "containertag"> = { type: "text", textstyles: [], tabledefaultblockstyle: "", hidden: false, title: "", importfrom: [], nextblockstyle: "", allowstyles: [] };
  const structure: CSPRTDStructure = {
    blockstyles: [
      { ...baseStyle, tag: "HEADING2", containertag: "h2" },
      { ...baseStyle, tag: "NORMAL", containertag: "p" },
      { ...baseStyle, tag: "MYCUSTOMSTYLE", containertag: "div" },
      { ...baseStyle, tag: "CONTENTTAB", containertag: "p", importfrom: ["h2.tab"] },
      { ...baseStyle, tag: "UNORDERED", containertag: "ul" },
      { ...baseStyle, tag: "FANCYLIST", containertag: "ol" },
      { ...baseStyle, type: "table", tag: "MYTABLE", containertag: "table" }
    ],
    cellstyles: [],
    defaultblockstyle: "NORMAL",
    contentareawidth: "",
    tag_b: "b",
    tag_i: "i"
  };

  ////////////////////////////////////////////////////////////////
  // STORY: A block matches the block style named by its class, whatever its stored tag
  test.eq("MYCUSTOMSTYLE", lookupRTDBlockStyle(structure, "p", "mycustomstyle")?.tag);
  test.eq("MYCUSTOMSTYLE", lookupRTDBlockStyle(structure, "div", "mycustomstyle")?.tag);
  test.eq("NORMAL", lookupRTDBlockStyle(structure, "div", "normal")?.tag);
  test.eq("MYCUSTOMSTYLE", lookupRTDBlockStyle(structure, "P", "other MyCustomStyle")?.tag, "Tags and classes are case insensitive and any of the classes can match");

  ////////////////////////////////////////////////////////////////
  // STORY: Blocks without a matching class fall back to a style for their tag (headings and lists) or the default style
  test.eq("NORMAL", lookupRTDBlockStyle(structure, "p", "unknownstyle")?.tag);
  test.eq("HEADING2", lookupRTDBlockStyle(structure, "h2", "unknownstyle")?.tag);
  test.eq("NORMAL", lookupRTDBlockStyle(structure, "h3", "unknownstyle")?.tag, "There is no h3 style, so the heading becomes a normal paragraph");
  test.eq("FANCYLIST", lookupRTDBlockStyle(structure, "ol", "")?.tag);
  test.eq("MYTABLE", lookupRTDBlockStyle(structure, "table", "unknownstyle")?.tag);
  test.eq(null, lookupRTDBlockStyle(structure, "span", "mystyle"), "Inline elements don't fall back to the default style");

  ////////////////////////////////////////////////////////////////
  // STORY: A class can't turn a paragraph into a list or a table (or vv), but importfrom can
  test.eq("NORMAL", lookupRTDBlockStyle(structure, "p", "unordered")?.tag);
  test.eq("FANCYLIST", lookupRTDBlockStyle(structure, "ul", "fancylist")?.tag);
  test.eq("NORMAL", lookupRTDBlockStyle(structure, "p", "mytable")?.tag);
  test.eq("CONTENTTAB", lookupRTDBlockStyle(structure, "h2", "tab")?.tag, "importfrom has priority over matching the tag");
  test.eq("HEADING2", lookupRTDBlockStyle(structure, "h2", "")?.tag, "importfrom requires all classes of the selector");
}

//HareScript and TypeScript webdesigns should both render blocks using the tag and class of their block style in the RTD type
async function testRTDOutputBlockStyles() {
  //Both temp folders use the basetestjs RTD type for files named *blockstyles*. It has a MYCUSTOMSTYLE style using a div
  const rtd = await buildRTD([
    { "p.mycustomstyle": "Stored as p" },
    { "div.mycustomstyle": "Stored as div" },
    { div: "Default div" },
    { "p.unknownstyle": "Unknown class" },
    { "h3.unknownstyle": "Heading with unknown class" },
    { "h2.heading3": "Heading with the class of another heading" }
  ]);

  for (const tmp of [await test.getTestSiteHSTemp(), await test.getTestSiteJSTemp()]) {
    await beginWork();
    const file = await tmp.ensureFile("blockstyles.rtd", { type: "platform:filetypes.richdocument" });
    await whfsType("platform:filetypes.richdocument").set(file.id, { data: rtd });
    await commitWork();

    const preview = await fetchPreviewAsDoc(file.id);
    test.eq([
      { tag: "div", attributes: { class: "mycustomstyle" }, children: ["Stored as p"] },
      { tag: "div", attributes: { class: "mycustomstyle" }, children: ["Stored as div"] },
      { tag: "p", attributes: { class: "normal" }, children: ["Default div"] },
      { tag: "p", attributes: { class: "normal" }, children: ["Unknown class"] },
      { tag: "h3", attributes: { class: "heading3" }, children: ["Heading with unknown class"] },
      { tag: "h3", attributes: { class: "heading3" }, children: ["Heading with the class of another heading"] }
    ], preview.contentElements.map(el => typeof el === "object" ? pick(el, ["tag", "attributes", "children"]) : el), tmp.whfsPath);
  }
}

//HareScript and TypeScript webdesigns should both leave out the text styles, links and images a block style doesn't allow
async function testRTDOutputTextStyles() {
  //Summarize rendered HTML as tags, classes and text, so we can compare HS and TS output (which differ in attribute quoting and image URLs)
  function summarize(node: XMLToJSElement | string): string {
    if (typeof node === "string")
      return node;
    const className = node.attributes.class ? `.${node.attributes.class}` : "";
    return `<${node.tag}${className}>${node.children.map(summarize).join("")}</${node.tag}>`;
  }

  const fish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png", { getHash: true, getImageMetadata: true, getDominantColor: true });
  const allStyles = [
    { text: "B", bold: true },
    { text: "I", italic: true },
    { text: "U", underline: true },
    { text: "S", strikeThrough: true },
    { text: "SUB", subScript: true },
    { text: "SUP", superScript: true },
    { text: "L", link: new IntExtLink("https://example.com/") },
    { image: fish, alt: "ALT" }
  ];

  //In the basetestjs RTD type NORMAL allows all of these, HEADING2 only 'i u', MYCUSTOMSTYLE 'b i u' and UNORDERED none at all
  const rtd = await buildRTD([
    { "p.normal": allStyles },
    { "h2.heading2": allStyles },
    { "div.mycustomstyle": allStyles },
    { tag: "ul", listItems: [{ li: [{ items: [{ text: "LB", bold: true }, { text: "LI", italic: true }] }] }] }
  ]);

  for (const tmp of [await test.getTestSiteHSTemp(), await test.getTestSiteJSTemp()]) {
    await beginWork();
    const file = await tmp.ensureFile("textstyles-blockstyles.rtd", { type: "platform:filetypes.richdocument" });
    await whfsType("platform:filetypes.richdocument").set(file.id, { data: rtd });
    await commitWork();

    const preview = await fetchPreviewAsDoc(file.id);
    test.eq([
      `<p.normal><b>B</b><i>I</i><u>U</u><strike>S</strike><sub>SUB</sub><sup>SUP</sup><a>L</a><img.wh-rtd__img></img></p>`,
      `<h2.heading2>B<i>I</i><u>U</u>SSUBSUPLALT</h2>`,
      `<div.mycustomstyle><b>B</b><i>I</i><u>U</u>SSUBSUPLALT</div>`,
      `<ul.unordered><li>LBLI</li></ul>`
    ], preview.contentElements.map(summarize), tmp.whfsPath);
  }
}

async function testExcerpt() {
  test.eq("", new RichTextDocument().getExcerpt());
  test.eq("", new RichTextDocument().getExcerpt({ maxLength: 10 }));
  test.eq("", (await buildRTD([{ p: " \n\t " }, { p: "" }])).getExcerpt());
  const paragraphs = await buildRTD([{ h2: "Heading" }, { p: "First paragraph" }, { p: "Second paragraph" }]);
  test.eq("Heading\nFirst paragraph\nSecond paragraph", paragraphs.getExcerpt());
  test.eq("Heading\nFirst", paragraphs.getExcerpt({ maxLength: 13 }));

  const widget = await buildInstance({ whfsType: "platform:widgets.html", data: { html: "<b>Widget text</b>" } });
  const doc = await buildRTD([
    { h1: "  Heading\n" },
    {
      p: [
        "A ",
        { text: "styled", bold: true },
        { text: " link", link: "https://example.com/" },
        " with <literal> & text.",
        { externalImage: "https://example.com/image.png", alt: "Image text" },
        { inlineWidget: widget }
      ]
    },
    { widget },
    {
      tag: "ul",
      listItems: [
        {
          li: [
            { items: ["First", { text: " item", italic: true }] },
            { tag: "ol", listItems: [{ li: [{ items: ["Nested\titem"] }] }] }
          ]
        },
        { li: [{ p: "Second item" }, { p: "Another paragraph" }] }
      ]
    },
    {
      tag: "table",
      caption: "Table caption",
      colGroups: [{ cols: [{ width: 50 }, { width: 50 }] }],
      rowGroups: [
        {
          rows: [
            {
              cells: [
                { cellItems: [{ p: "First cell" }, { p: "More cell text" }] },
                { cellItems: [{ tag: "ul", listItems: [{ li: [{ items: ["Cell list"] }] }] }] }
              ]
            },
            { cells: [{ cellItems: [{ p: "Next row" }] }] }
          ]
        },
        { rows: [{ cells: [{ cellItems: [{ p: "Last group" }] }] }] }
      ]
    },
    { p: "  End.  " }
  ]);
  const expected = "Heading\nA styled link with <literal> & text.\nFirst item\nNested item\nSecond item\nAnother paragraph\nTable caption\nFirst cell\nMore cell text\nCell list\nNext row\nLast group\nEnd.";
  test.eq(expected, doc.getExcerpt());
  test.eq(expected, doc.getExcerpt({}));
  test.eq("", doc.getExcerpt({ maxLength: 0 }));
  test.eq("H", doc.getExcerpt({ maxLength: 1 }));
  test.eq("Heading", doc.getExcerpt({ maxLength: 8 }));
  test.eq(expected, doc.getExcerpt({ maxLength: expected.length }));
  test.eq(expected, doc.getExcerpt({ maxLength: expected.length + 10 }));
  for (let maxLength = 0; maxLength <= expected.length + 1; ++maxLength) {
    const excerpt = doc.getExcerpt({ maxLength });
    test.eq(expected.slice(0, maxLength).trimEnd(), excerpt);
    test.assert(excerpt.length <= maxLength);
  }

  const unicodeDoc = await buildRTD([{ p: "A\u{1F600}B" }]);
  test.eq("A", unicodeDoc.getExcerpt({ maxLength: 2 }));
  test.eq("A\u{1F600}", unicodeDoc.getExcerpt({ maxLength: 3 }));
  test.eq("A\u{1F600}B", unicodeDoc.getExcerpt());
  for (const maxLength of [-1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])
    test.throws(/maxLength must be a non-negative safe integer/, () => doc.getExcerpt({ maxLength }));

  const mediaDoc = await buildRTD([
    { widget },
    { p: [{ inlineWidget: widget }, { externalImage: "https://example.com/image.png", alt: "Image text" }] }
  ]);
  test.eq("", mediaDoc.getExcerpt());
}

test.runTests(
  [
    testExcerpt,
    testReader,
    testHSReader,
    testHSReaderTables,
    testBuilder,
    testTableColGroups,
    testBuildWHFSInstance,
    testBuildingRTDsWithInstances,
    testImageFileNames,
    testWRDRoundTrips,
    testRegressions,
    testRTDOutput,
    testRTDBlockStyleLookup,
    testRTDOutputBlockStyles,
    testRTDOutputTextStyles
  ]);
