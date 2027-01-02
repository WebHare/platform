import { WebHareBlob } from "@webhare/services/src/webhareblob.ts";
import { RichTextDocument, type RTDInlineItem, type RTDSourceBlock, rtdTextStyles, type RTDInlineItems, isValidRTDClassName, type RTDBlock, rtdBlockDefaultClass, type RTDParagraphType, rtdParagraphTypes, type RTDListItems, rtdListTypes, type RTDAnonymousParagraph, type RTDParagraph, type RTDList, type RTDBaseInlineImageItem, type RTDBaseLink, type RTDImageFloat, type RTDBaseTable, type RTDBaseTableCell } from "@webhare/services/src/richdocument";
import { buildInstance, type Instance } from "@webhare/services/src/instance";
import { generateRandomId, nameToSnakeCase, throwError, toSnakeCase, typedEntries } from "@webhare/std";
import { describeWHFSType } from "@webhare/whfs/src/describe";
import type { WHFSTypeMember } from "@webhare/whfs/src/contenttypes";
import { Node, type Element } from "@xmldom/xmldom";
import { elements, parseDocAsXML, parseXSList } from "@mod-system/js/internal/generation/xmlhelpers";
import { IntExtLink } from "@webhare/services/src/intextlink";
import { ResourceDescriptor, isPlaceholderFileName } from "@webhare/services/src/descriptor";
import { CompoundDocument } from "@webhare/services/src/compound-document";
import type { CodecImportMemberType } from "@webhare/whfs/src/codecs";

type BlockItemStack = Pick<RTDInlineItem, "bold" | "italic" | "underline" | "strikeThrough" | "link" | "target">;

export type HareScriptResourceDescriptor = {
  contentid: string;
  mimetype: string;
  data: WebHareBlob;
  width: number;
  height: number;
  hash: string;
  filename: string;
  extension: string;
  rotation: 0;
  mirrored: false;
  refpoint: { x: number; y: number } | null;
  source_fsobject: number;
  dominantcolor: string;
};

export type HareScriptRTD = {
  htmltext: WebHareBlob;
  instances: Array<{
    data: { whfstype: string;[key: string]: unknown };
    instanceid: string;
  }>;
  embedded: HareScriptResourceDescriptor[];
  links: Array<{
    tag: string;
    linkref: number;
  }>;
};


function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE;
}

function isSameLink(lhs: { link?: IntExtLink; target?: string }, rhs: { link?: IntExtLink; target?: string }): boolean {
  if (!lhs.link)
    return rhs.link ? false : true;
  if (!rhs.link)
    return false;
  return lhs.target === rhs.target && IntExtLink.isEqual(lhs.link, rhs.link);
}

export function groupByLink(items: RTDInlineItems): Array<(RTDBaseLink<"inMemory"> | { link?: never }) & { items: RTDInlineItem[] }> {
  const blocks: Array<(RTDBaseLink<"inMemory"> | { link?: never }) & { items: RTDInlineItem[] }> = [];
  for (const item of items) {
    if (blocks.length && isSameLink(blocks.at(-1)!, item)) {
      blocks.at(-1)!.items.push(item);
    } else {
      blocks.push({ link: item.link as IntExtLink | undefined, target: item.target, items: [item] });
    }
  }
  return blocks;
}

async function rebuildInstanceDataFromHSStructure(members: WHFSTypeMember[], data: Record<string, unknown>) {
  const outdata: Record<string, CodecImportMemberType> = {};
  for (const member of members) {
    if (member.name in data) {
      //We hope to receive RichTextDocument but some (legacy?) paths will pass a HareScript-encoded RTD here (eg recursive exportAsHareScriptRTD). If we see it, reconstruct as RTD
      if (member.type === "richTextDocument" && data[member.name] && "htmltext" in (data[member.name] as object)) {
        outdata[member.name] = await buildRTDFromHareScriptRTD(data[member.name] as HareScriptRTD);
      } else {
        outdata[member.name] = data[member.name] as CodecImportMemberType;
      }
    }
  }
  return outdata;
}

export function importHSResourceDescriptor(resource: HareScriptResourceDescriptor): ResourceDescriptor {
  return new ResourceDescriptor(resource.data, {
    dominantColor: resource.dominantcolor || null,
    //An embedded image without a file name has its content id as HareScript 'filename'. WrapBlob makes up 'noname' names
    fileName: (resource.contentid && resource.filename === resource.contentid) || isPlaceholderFileName(resource.filename) ? null : resource.filename,
    mediaType: resource.mimetype,
    extension: resource.extension,
    hash: resource.hash,
    refPoint: resource.refpoint,
    height: resource.height,
    width: resource.width,
    sourceFile: resource.source_fsobject || null,
  });
}

function exportHSEmbeddedResource(resource: ResourceDescriptor, contentid: string): HareScriptResourceDescriptor {
  return {
    dominantcolor: resource.dominantColor || '',
    data: resource.file,
    filename: resource.fileName || contentid,
    mimetype: resource.mediaType,
    extension: resource.extension ?? throwError("ResourceDescriptor must have an extension set"),
    hash: resource.hash ?? throwError("ResourceDescriptor must have a hash set"),
    rotation: 0,
    mirrored: false,
    refpoint: resource.refPoint,
    width: resource.width || 0,
    height: resource.height || 0,
    contentid,
    source_fsobject: resource.sourceFile || 0
  };
}

function hasSameStyling(lhs: RTDInlineItem, rhs: RTDInlineItem): boolean {
  const lhsEntries = typedEntries(lhs);

  if (Object.keys(rhs).some(key => key !== "text" && !(key in lhs)))
    return false;

  for (const [key, value] of lhsEntries)
    if (key !== "text" && value !== rhs[key as keyof RTDInlineItem])
      return false;

  return true;
}

function normalizeInlineItems(items: RTDInlineItem[]): RTDInlineItem[] {
  //Remove redundant styling (eg adjacent items with the same style, or items with no text and no widget/image)
  const normalized: RTDInlineItem[] = [];
  for (const item of items) {
    const prevItem = normalized.at(-1);
    if ("text" in item && prevItem && "text" in prevItem && hasSameStyling(item, prevItem)) {
      prevItem.text += item.text; //merge text into previous item
      continue;
    }
    normalized.push(item);
  }
  return normalized;
}

function isHTMLUnrepresentableChar(curch: number) {
  return (curch < 32 && curch !== 9 && curch !== 10 && curch !== 13)
    || (curch >= 128 && curch <= 159);
}

/* Entity encoder that mimics the way RTD's are returned by the editor. Don't replace this with encodeString from
   @webhare/std: the result is stored, and any difference with how the editor and HareScript encode a document would make
   it look modified when it isn't */
function encodeEntities(str: string, mode: "attribute" | "xhtml") {
  /* differences from @webhare/std version:
     - <br/> instead of <br> for xml encoding
     - Unicode chars >= 160 are not encoded
  */
  let s = "";
  for (const char of str) {
    const curch = char.codePointAt(0);
    if (curch === undefined || isHTMLUnrepresentableChar(curch))
      continue;
    if ((curch >= 32 && curch < 128 && curch !== 38 && curch !== 60 && curch !== 62 && (mode === "xhtml" || curch !== 34 && curch !== 39)) || curch >= 160) {
      s += String.fromCodePoint(curch);
      continue;
    }
    if (mode === "xhtml") {
      switch (curch) {
        case 10: s += "<br/>"; continue;
        case 13: continue;
        case 38: s += "&amp;"; continue;
        case 60: s += "&lt;"; continue;
        case 62: s += "&gt;"; continue;
      }
    }

    s += "&#" + curch + ";";
  }
  return s;
}

class HSRTDImporter {
  inrtd: CompoundDocument;
  outdoc = new RichTextDocument;

  constructor(inrtd: CompoundDocument) {
    this.inrtd = inrtd;
  }

  async reconstructWidget(node: Element): Promise<Instance | null> {
    const instanceid = node.getAttribute("data-instanceid");
    if (!instanceid)
      return null;

    const widget = this.inrtd.instances.get(instanceid);
    if (!widget)
      return null;

    this.outdoc.__hintInstanceId(widget, instanceid);
    return widget;
  }

  async processInlineWidget(node: Element, state: BlockItemStack, outlist: RTDInlineItems) {
    const inlineWidget = await this.reconstructWidget(node);
    if (inlineWidget)
      outlist.push({ inlineWidget, ...state });
  }

  async processInlineItem(child: Node, state: BlockItemStack, outlist: RTDInlineItems) {
    if (isElement(child)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'a' && child.getAttribute('href')) {
        const href = child.getAttribute('href');
        let link;
        //Links starting with x-richdoclink: should exist in the HS RTD's link array. Look it up (and also capture the append e.g #...)
        const richdoclinkmatch = href?.match(/^x-richdoclink:([^?#/]+)(.*)$/);
        if (richdoclinkmatch) {
          const linkid = richdoclinkmatch[1];
          const matchinglink = this.inrtd.links.get(linkid);
          if (matchinglink)
            link = new IntExtLink(matchinglink, { append: richdoclinkmatch[2] });
        } else if (href) { //assume an external link
          link = new IntExtLink(href);
        }

        if (link) { //wrap in link object if we found it
          const toSet: Pick<BlockItemStack, "link" | "target"> = { link };
          if (child.getAttribute('target') === '_blank')
            toSet.target = '_blank';

          await this.processInlineItems(child, { ...state, ...toSet }, outlist);
        } else {
          await this.processInlineItems(child, state, outlist);
        }
      } else if (tag in rtdTextStyles) {
        await this.processInlineItems(child, { ...state, [(rtdTextStyles as Record<string, string>)[tag]]: true }, outlist);
      } else if (tag === 'span' && child.hasAttribute("data-instanceid")) {
        await this.processInlineWidget(child, state, outlist);
      } else if (tag === 'img') {
        await this.processInlineImage(child, state, outlist);
      } else if (tag === 'br') {
        if (child.getAttribute("data-wh-rte") !== "bogus")
          outlist.push({ text: "\n", ...state });
      } else {
        await this.processInlineItems(child, state, outlist);
      }
    } else if (child.nodeType === Node.TEXT_NODE) {
      //Replace linefeeds with spaces as a linefeed in a JS string would be converted to a softbreak in Litty, but in HTML a linefeed is generally just whitespace (FIXME we have a little <code> support - might matter there)
      outlist.push({ text: child.textContent?.replaceAll(/[\n\r]/g, ' ') || '', ...state });
    }
  }

  async processInlineImage(node: Element, state: BlockItemStack, outlist: RTDInlineItems) {
    const alt = node.getAttribute("alt");
    const width = parseInt(node.getAttribute("width") || "0", 10);
    const height = parseInt(node.getAttribute("height") || "0", 10);
    const float: RTDImageFloat | undefined = node.getAttribute("class")?.includes("wh-rtd__img--floatleft") ? "left" :
      node.getAttribute("class")?.includes("wh-rtd__img--floatright") ? "right" : undefined;

    const baseattributes = {
      ...alt ? { alt } : {},
      ...width > 0 ? { width } : {},
      ...height > 0 ? { height } : {},
      ...float ? { float } : {}
    };

    let outImg: RTDBaseInlineImageItem<"inMemory">;

    const img = node.getAttribute("src") || '';
    if (!img?.startsWith("cid:")) {
      outImg = { ...baseattributes, externalImage: img, ...state };
    } else {
      const contentid = img.substring(4);
      const matchingimage = this.inrtd.embedded.get(contentid);
      if (!matchingimage)
        throw new Error("Inline image not found, contentid: " + contentid);

      outImg = { ...baseattributes, image: matchingimage, ...state };
      this.outdoc.__hintImageId(outImg, contentid);
    }
    outlist.push(outImg);
  }

  async processInlineItems(node: Node, state: BlockItemStack, outlist: RTDInlineItems) {
    for (let child = node.firstChild; child; child = child!.nextSibling)
      await this.processInlineItem(child, state, outlist);
    return outlist;
  }

  async getListItemItems(el: Element): Promise<[RTDAnonymousParagraph, ...RTDList[]]> {
    const anonParagraph: RTDAnonymousParagraph = { items: [] };
    const lists: RTDList[] = [];

    for (let child = el.firstChild; child; child = child!.nextSibling) {
      if (!isElement(child))
        await this.processInlineItem(child, {}, anonParagraph.items);
      else if ((rtdListTypes as readonly string[]).includes(child.tagName.toLowerCase())) {
        const classNames = parseXSList(child.getAttribute("class"));
        const setClass = classNames.length && isValidRTDClassName(classNames[0]) ? classNames[0] : '';
        const tag = child.tagName.toLowerCase() as typeof rtdListTypes[number];
        lists.push({
          tag,
          ...(setClass && setClass !== rtdBlockDefaultClass[tag] ? { className: setClass } : {}),
          listItems: await this.getListItems(child)
        });
      } else {
        await this.processInlineItem(child, {}, anonParagraph.items);
      }
    }
    return [anonParagraph, ...lists];
  }

  async getListItems(el: Element): Promise<RTDListItems> {
    const items: RTDListItems = [];
    for (let child = el.firstChild; child; child = child!.nextSibling) {
      if (!isElement(child))
        continue;
      if (child.tagName.toLowerCase() !== 'li')
        continue;
      items.push({ li: await this.getListItemItems(child) });
    }
    return items;
  }

  async parseTable(node: Element, setClass: string): Promise<RTDBaseTable<"build">> {
    const newblock: RTDBaseTable<"build"> = {
      tag: "table",
      colGroups: [{ cols: [] }],
      rowGroups: [{ rows: [] }]
    };
    const captionNode = node.getElementsByTagName("caption")[0];
    if (captionNode?.textContent)
      newblock.caption = captionNode.textContent;

    const colgroup = node.getElementsByTagName("colgroup")[0];
    if (colgroup) {
      for (const col of elements(colgroup.getElementsByTagName("col"))) {
        const width = parseInt(col.getAttribute("style")?.match(/width\s*:\s*(\d+)px/)?.[1] || "0", 10);
        newblock.colGroups[0].cols.push({ width });
      }
    }

    const tbody = node.getElementsByTagName("tbody")[0] || node; //allow tables without tbody
    for (const row of tbody.getElementsByTagName("tr")) {
      const newRow = { cells: [] as Array<RTDBaseTableCell<"build">> };
      for (const cell of elements(row.childNodes)) {
        if (!isElement(cell))
          continue;
        const tag = cell.tagName.toLowerCase();
        if (tag !== 'td' && tag !== 'th')
          continue;

        const scope = tag === 'th' ? (cell.getAttribute("scope") as "col" | "row" | null) : undefined;
        const colSpan = parseInt(cell.getAttribute("colspan") || "1");
        const rowSpan = parseInt(cell.getAttribute("rowspan") || "1");
        const className = (cell.getAttribute("class") || '').split(' ').filter(c => c && c !== 'wh-rtd__tablecell' && isValidRTDClassName(c))[0];

        newRow.cells.push({
          ...(scope ? { scope } : {}),
          ...(colSpan > 1 ? { colSpan } : {}),
          ...(rowSpan > 1 ? { rowSpan } : {}),
          ...(className ? { className } : {}),
          cellItems: await this.parseBlocks(cell)
        });
      }
      newblock.rowGroups[0].rows.push(newRow);
    }
    if (setClass && setClass !== rtdBlockDefaultClass["table"]) //only set if not default
      newblock.className = setClass;
    return newblock;
  }

  async parseBlocks(node: Element): Promise<RTDSourceBlock[]> {
    const blocks = new Array<RTDSourceBlock>;
    for (let child = node.firstChild; child; child = child!.nextSibling) {
      if (!isElement(child))
        continue;

      const tag = child.tagName.toLowerCase();
      const classNames = parseXSList(child.getAttribute("class"));

      if (tag === "div" && (classNames.includes("wh-rtd-embeddedobject") || classNames.includes("-wh-rtd-embeddedobject"))) { //FIXME only enter this path if it's actually an object
        const widget = await this.reconstructWidget(child);
        if (widget)
          blocks.push({ widget });
        continue;
      }

      const setClass = classNames.length && isValidRTDClassName(classNames[0]) ? classNames[0] : '';
      if ((rtdListTypes as readonly string[]).includes(tag)) {
        const newblock: RTDList = {
          tag: tag as typeof rtdListTypes[number],
          listItems: await this.getListItems(child)
        };
        if (setClass && setClass !== rtdBlockDefaultClass[newblock.tag]) //only set if not default
          newblock.className = setClass;
        blocks.push(newblock);
      } else if (tag === "table") {
        blocks.push(await this.parseTable(child, setClass));
      } else {
        const useTag: RTDParagraphType = (rtdParagraphTypes as readonly string[]).includes(tag) ? tag as RTDParagraphType : 'p';
        const newblock: RTDParagraph = {
          tag: useTag,
          items: normalizeInlineItems(await this.processInlineItems(child, {}, []))
        };
        if (setClass && setClass !== rtdBlockDefaultClass[useTag]) //only set if not default
          newblock.className = setClass;
        blocks.push(newblock);
      }
    }
    return blocks;
  }
}


export async function buildRTDFromCompoundDocument(rtd: CompoundDocument): Promise<RichTextDocument> {
  const importer = new HSRTDImporter(rtd);
  let text = await rtd.text.text();

  if (!text.startsWith("<html"))
    text = `<html><body>${text}</body></html>`; //If it doesn't start with <, we assume it's just a text block

  const doc = parseDocAsXML(text, 'text/html');
  const body = doc.getElementsByTagName("body")[0];
  if (body) {
    await importer.outdoc.addBlocks(await importer.parseBlocks(body));
  }
  return importer.outdoc;

}

export async function buildRTDFromHareScriptRTD(rtd: HareScriptRTD): Promise<RichTextDocument> {
  const cdoc = new CompoundDocument("platform:html", rtd.htmltext);
  for (const inst of rtd.instances) {
    const typeinfo = await describeWHFSType(inst.data.whfstype, { allowMissing: true });
    if (!typeinfo)
      continue;

    const setdata = await rebuildInstanceDataFromHSStructure(typeinfo.members, inst.data);
    const widget = await buildInstance({ whfsType: inst.data.whfstype, data: setdata }, { sourceIsHareScript: true });
    cdoc.instances.set(inst.instanceid, widget);
  }

  for (const link of rtd.links)
    cdoc.links.set(link.tag, link.linkref);

  for (const embed of rtd.embedded)
    cdoc.embedded.set(embed.contentid, importHSResourceDescriptor(embed));

  return buildRTDFromCompoundDocument(cdoc);
}

/** Recursively replace embedded RTD values with further HareScript RTDs */
async function expandRTDValues(data: Record<string, unknown>) {
  const newobj: Record<string, unknown> = {};

  for (let [key, value] of Object.entries(data)) {
    key = nameToSnakeCase(key);
    if (value instanceof RichTextDocument) {
      newobj[key] = await exportAsHareScriptRTD(value);
    } else if (Array.isArray(value)) {
      newobj[key] = [];
      for (const item of value) {
        if (item instanceof RichTextDocument) {
          (newobj[key] as unknown[]).push(await exportAsHareScriptRTD(item));
        } else {
          (newobj[key] as unknown[]).push(toSnakeCase(item));
        }
      }
    } else {
      newobj[key] = value;
    }
  }
  return newobj;
}

/** Build a HareScript record structure RTD. Necessary to communicate with HareScript (directly and through database storage)
 * @param rtd - RTD to export
*/
export async function exportAsHareScriptRTD(rtd: RichTextDocument): Promise<HareScriptRTD> {
  const exp = await exportRTDAsCompoundDocument(rtd, { recurse: false });

  const instances: HareScriptRTD["instances"] = [];
  for (const [instanceid, instance] of exp.instances) {
    instances.push({
      instanceid,
      data: {
        whfstype: instance.whfsType,
        ...await expandRTDValues(instance.data)
      }
    });
  }

  const embedded: HareScriptRTD["embedded"] = [...exp.embedded.entries()].map(([contentid, val]) => exportHSEmbeddedResource(val, contentid));
  const links: HareScriptRTD["links"] = [...exp.links.entries()].map(([tag, val]) => ({ linkref: val, tag }));

  return {
    htmltext: exp.text,
    instances,
    embedded,
    links
  };
}

/** Build a composed document structure RTD. Necessary to communicate with HareScript (directly and through database storage)
 * @param rtd - RTD to export
 * @param options - Options
 * @param options.recurse - If true, recursively encode embedded widgets. This is usually needed when sending the data off to a HareScript API, but our encoders (WHFS/WRD) will recurse by themselves
*/
/* This walks through the blocks and inline items much like renderRTD in @webhare/services does, but they can't share
   code. We write the storage format, which has to stay readable for HareScript, older versions and the editor: widgets
   and images are references (data-instanceid and cid:), internal links are x-richdoclink: urls, blocks keep their own
   tag and class, and empty paragraphs get a 'bogus' br. renderRTD writes HTML for visitors: widgets are rendered, images
   are resized, links are resolved, and the RTD type decides on tags, classes and allowed styles. Nearly every step
   differs, so a change to the public HTML must not end up in stored documents through shared code */
export async function exportRTDAsCompoundDocument(rtd: RichTextDocument, { recurse } = { recurse: true }): Promise<CompoundDocument> {
  const instancemapping = rtd["__instanceIds"];
  const imagemapping = rtd["__imageIds"];
  const linkmapping = rtd["__linkIds"];

  const instances = new Map<string, Instance>();
  const embedded = new Map<string, ResourceDescriptor>();
  const links = new Map<string, number>();

  async function exportWidgetForHS(widget: Instance, block: boolean) {
    const tag = block ? 'div' : 'span';
    // TODO do we need to record these ids? but what if the same widget appears twice? then we still need to unshare the id
    const instanceid = instancemapping.get(widget) || generateRandomId();

    if (instances.has(instanceid)) //FIXME ensure we never have duplicate instances, in such. fix but make sure we have testcases dealing with 2 identical Widgets with same hinted instance id
      throw new Error(`internal error - duplicate instanceid ${instanceid}`);

    instances.set(instanceid, widget as Instance);
    return `<${tag} class="wh-rtd-embeddedobject" data-instanceid="${encodeEntities(instanceid, 'attribute')}"></${tag}>`;
  }

  function isSameEmbeddedImage(lhs: ResourceDescriptor, rhs: ResourceDescriptor): boolean {
    return lhs === rhs || (Boolean(lhs.hash) && lhs.hash === rhs.hash && lhs.fileName === rhs.fileName && lhs.sourceFile === rhs.sourceFile
      && lhs.refPoint?.x === rhs.refPoint?.x && lhs.refPoint?.y === rhs.refPoint?.y);
  }

  /** Get the content id for an image. An id we already know is kept. New ids are derived from the image's contents so
      storing the same document twice (eg. on different servers) gives the same ids */
  async function getContentId(image: RTDBaseInlineImageItem<"inMemory">, resource: ResourceDescriptor): Promise<string> {
    const isAvailable = (id: string) => !embedded.has(id) || isSameEmbeddedImage(embedded.get(id)!, resource);

    const known = imagemapping.get(image);
    if (known && isAvailable(known))
      return known;

    const base = `img-${(resource.hash ?? throwError("Embedded image has no hash")).substring(0, 16)}`;
    for (let counter = 1; ; ++counter) { //the same contents can appear more than once, eg. with different file names
      const contentid = `${base}${counter > 1 ? `-${counter}` : ''}${resource.extension ?? ''}`;
      if (isAvailable(contentid))
        return contentid;
    }
  }

  async function exportImageForHS(image: RTDBaseInlineImageItem<"inMemory">) {
    const classes = ["wh-rtd__img"];
    if (image.float === "left")
      classes.push("wh-rtd__img--floatleft");
    else if (image.float === "right")
      classes.push("wh-rtd__img--floatright");

    let link: string;
    if ("externalImage" in image) {
      link = image.externalImage;
    } else {
      //Calculate a missing hash here, so we don't have to read the image again when it's stored
      const resource = image.image.hash ? image.image : await image.image.clone({ getHash: true });
      const contentid = await getContentId(image, resource);
      embedded.set(contentid, resource);
      link = `cid:${contentid}`;
    }
    const hasDimensions = image.width && image.height;
    return `<img${image.alt ? ` alt="${encodeEntities(image.alt || '', 'attribute')}"` : ''} class="${classes.join(" ")}"${hasDimensions ? ` height="${image.height}"` : ''} src="${encodeEntities(link, 'attribute')}"${hasDimensions ? ` width="${image.width}"` : ''}/>`;
  }

  async function buildBlocks(blocks: Array<RTDBlock | RTDAnonymousParagraph>) {
    let htmlText = '';
    for (const item of blocks)
      htmlText += await buildBlock(item);
    return htmlText;
  }

  async function buildBlock(block: RTDBlock | RTDAnonymousParagraph) {
    let htmlText = '';
    if ("widget" in block)
      htmlText += await exportWidgetForHS(block.widget, true);
    else if ("listItems" in block) {
      const className = block.className || rtdBlockDefaultClass[block.tag];
      htmlText += `<${block.tag}${className ? ` class="${encodeEntities(className, "attribute")}"` : ""}>`;
      for (const item of block.listItems)
        htmlText += `<li>${await buildBlocks(item.li)}</li>`;
      htmlText += `</${block.tag}>`;
    } else if ("items" in block) {
      if (block.tag) {
        const className = block.className || rtdBlockDefaultClass[block.tag];
        htmlText += `<${block.tag}${className ? ` class="${encodeEntities(className, "attribute")}"` : ""}>${await buildInlineItems(block.items)}</${block.tag}>`;
      } else {
        htmlText += await buildInlineItems(block.items);
      }
    } else if (block.tag === "table") {
      htmlText += await buildTable(block);
    } else {
      block satisfies never;
      throw new Error(`Unhandled block type: ${JSON.stringify(block)}`);
    }
    return htmlText;
  }

  async function buildTable(table: RTDBaseTable<"inMemory">) {
    const className = table.className || rtdBlockDefaultClass.table;
    let htmlText = `<table class="${className ? encodeEntities(className, "attribute") + " " : ""}wh-rtd__table">`;
    if (table.caption)
      htmlText += `<caption class="wh-rtd__tablecaption">${encodeEntities(table.caption, 'xhtml')}</caption>`;
    for (const colGroup of table.colGroups) {
      htmlText += `<colgroup class="wh-tableeditor-colgroup">`;
      for (const col of colGroup.cols) {
        htmlText += `<col${col.width ? ` style="width: ${col.width}px;"` : ""}/>`;
      }
      htmlText += `</colgroup>`;
      htmlText += `<tbody>`;
      for (const rowGroup of table.rowGroups) {
        for (const row of rowGroup.rows) {
          htmlText += `<tr>`;
          for (const cell of row.cells) {
            const tagName = cell.scope === "col" ? "th" : "td";
            htmlText += `<${tagName} class="${cell.className ? encodeEntities(cell.className, "attribute") + " " : ""}wh-rtd__tablecell"`;
            if (cell.scope)
              htmlText += ` scope="${cell.scope}"`;
            if (cell.colSpan && cell.colSpan > 1)
              htmlText += ` colspan="${cell.colSpan}"`;
            if (cell.rowSpan && cell.rowSpan > 1)
              htmlText += ` rowspan="${cell.rowSpan}"`;
            htmlText += `>${await buildBlocks(cell.cellItems)}</${tagName}>`;
          }
          htmlText += `</tr>`;
        }
      }
    }
    htmlText += `</tbody></table>`;
    return htmlText;
  }

  async function buildInlineItems(items: RTDInlineItems) {
    let gotNonWhitespace = false;
    let output = '';
    for (const linkitem of groupByLink(items)) {
      let linkpart = '';
      for (const item of linkitem.items) {
        let part: string;
        if ("inlineWidget" in item) {
          gotNonWhitespace = true;
          part = await exportWidgetForHS(item.inlineWidget, false);
        } else if ("image" in item || "externalImage" in item) {
          gotNonWhitespace = true;
          part = await exportImageForHS(item as RTDBaseInlineImageItem<"inMemory">);
        } else {
          part = encodeEntities(item.text, "xhtml");
          if (!gotNonWhitespace && part.trim())
            gotNonWhitespace = true;
        }

        //FIXME put in standard RTD render ordering
        for (const [style, tag] of Object.entries(rtdTextStyles).reverse()) {
          if (item[tag])
            part = `<${style}>${part}</${style}>`;
        }

        linkpart += part;
      }

      if (linkitem.link) {
        let url: string;
        if (linkitem.link.internalLink) {
          //TODO keep hints too?
          const linkid = linkmapping.get(linkitem.link) || generateRandomId();
          links.set(linkid, linkitem.link.internalLink);
          url = `x-richdoclink:${linkid}${linkitem.link.append ?? ""}`;
        } else {
          url = linkitem.link.externalLink || '';
        }

        if (url)
          linkpart = `<a href="${encodeEntities(url, 'attribute')}"${linkitem.target ? ` target="${encodeEntities(linkitem.target, 'attribute')}"` : ""}>${linkpart}</a>`;
      }

      output += linkpart;
    }
    if (!gotNonWhitespace)
      output += `<br data-wh-rte="bogus"/>`;
    return output;
  }

  const htmlText = `<html><body>${await buildBlocks(rtd.blocks)}</body></html>`;

  return new CompoundDocument("platform:html", WebHareBlob.from(htmlText), {
    instances,
    embedded,
    links
  });
}

/** Get the raw HTML for a RTD (ie <html><body>...) as HareScript would export it.
 * @returns The HTML, or null for an empty document.
 */
export async function exportRTDToRawHTML(rtd: RichTextDocument): Promise<string | null> {
  if (!rtd.blocks.length)
    return null;

  return (await exportAsHareScriptRTD(rtd)).htmltext.text();
}
