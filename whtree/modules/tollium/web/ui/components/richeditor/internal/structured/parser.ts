import * as domlevel from "../domlevel";
import * as tableeditor from "../tableeditor";
import type { BlockStyle, ParsedStructure } from "../parsedstructure";
import type { TextStyleRecord } from "../formattingstate";
import type { RTEWidget } from "../types";
import { parseEmbeddedObjectNode } from "../support";

/* The tree of parsed content, as built by parseContainerContents and inserted by _insertParsed */
export type ParsedText = { type: 'text'; value: string; textstyles: TextStyleRecord[]; deferred?: boolean };
export type ParsedImg = { type: 'img'; value: Record<string, string>; textstyles: TextStyleRecord[]; deferred?: boolean };
export type ParsedBr = { type: 'br'; value?: TextStyleRecord | null; deferred?: boolean };
export type ParsedEmbeddedObject = RTEWidget & { type: 'embeddedobject' };

export interface ParsedContainerBase {
  nodes: ParsedItem[];
  /// Insert only the contents of this block when inserting inside another block
  temporary?: boolean;
  /// Block wasn't in the source, but created to hold inline content
  surrogate?: boolean;
  forcevisible?: boolean;
  /// A list was added to this (list) item, no content is allowed after it
  gotlist?: boolean;
  /// A br (with any whitespace following it) that is only added to the block if more content follows
  deferredbr?: ParsedItem[] | null;
}
export interface ParsedBlock extends ParsedContainerBase {
  type: 'block';
  style: BlockStyle;
}
export interface ParsedListItem extends ParsedContainerBase {
  type: 'listitem';
  style: BlockStyle;
  /// The items of the list this item is in
  listitems: ParsedListItem[];
}
export interface ParsedList {
  type: 'list';
  style: BlockStyle;
  nodes: ParsedListItem[];
  temporary?: boolean;
  surrogate?: boolean;
}
export interface ParsedCell extends ParsedContainerBase {
  type: 'cellitem';
  defaultstyle: BlockStyle | null;
  colspan: number;
  rowspan: number;
  styletag?: string;
}
export interface ParsedRow {
  type: 'rowitem';
  nodes: ParsedCell[];
  height: number | null;
}
export interface ParsedTable {
  type: 'table';
  style: BlockStyle;
  nodes: ParsedRow[];
  colwidths: number[];
  firstdatacell: { row: number; col: number };
  caption?: string;
}
export type ParsedItem = ParsedText | ParsedImg | ParsedBr | ParsedEmbeddedObject | ParsedBlock | ParsedList | ParsedListItem | ParsedTable | ParsedRow | ParsedCell;
/// Items that directly contain text
export type ParsedTextContainer = ParsedBlock | ParsedListItem | ParsedCell;

/// What parseNode recognized a DOM node as
export type ParseNodeResult = { type: 'ignore' | 'cellitem' | 'img' }
  | { type: 'text'; data: string }
  | { type: 'blockstyle' | 'tablestyle'; style: BlockStyle }
  | { type: 'textstyle'; style: TextStyleRecord; displayblock: boolean }
  | { type: 'unknown'; displayblock: boolean }
  | { type: 'br'; isinterchange: boolean }
  | ParsedEmbeddedObject;

/// The text styles a block style allows (table styles don't have any)
export function getAllowedTextStyles(style: BlockStyle): string[] {
  return style.def.type === "table" ? [] : style.def.textstyles;
}

export interface InsertContainerOptions {
  /// External content (remove trailing br, empty paragraphs)
  externalcontent?: boolean;
  inblock?: boolean;
  isintable?: boolean;
  /// Add a new (default) paragraph after the inserted content (ADDME list?)
  breakafter?: boolean | null;
}

declare global {
  interface HTMLTableCellElement {
    ///The parsed cell this cell was created from, used to insert its contents
    propWhRtdCellitem?: ParsedCell;
  }
}

export function explainIntoLines(parsed: ParsedItem[]) {
  const lines: Array<{ inline: ParsedItem[]; block?: undefined } | { block: ParsedItem; inline?: undefined }> = [];
  let curinlineitems: ParsedItem[] = [];
  for (const node of parsed) {
    if (['block', 'table', 'list', 'br'].includes(node.type) || (node.type === "embeddedobject" && node.embedtype !== 'inline')) { //a block starts
      if (curinlineitems.length) {
        lines.push({ inline: curinlineitems });
        curinlineitems = [];
      }
      lines.push({ block: node });
    } else {
      curinlineitems.push(node);
    }
  }

  if (curinlineitems.length)
    lines.push({ inline: curinlineitems });

  return lines;
}
export function fixIntralineSpaves(items: ParsedItem[]) {
  //Remove any initial space
  for (let first = items[0]; first?.type === 'text' && first.value[0] === ' '; first = items[0]) {
    first.value = first.value.slice(1);
    if (!first.value) //that was all the data we had?
      items.shift(); //remove first element
  }

  //Remove any final space
  for (let last = items.at(-1); last?.type === 'text' && last.value.endsWith(' '); last = items.at(-1)) {
    last.value = last.value.slice(0, -1);
    if (!last.value) //that was all the data we had?
      items.pop(); //remove last element
  }

  //If two consecutive text nodes both have a space on their shared edge, remove it from the second node
  for (let i = 1; i < items.length; ++i) {
    const item = items[i], previtem = items[i - 1];
    if (item.type === 'text' && item.value[0] === ' ' && previtem.type === 'text' && previtem.value.endsWith(' '))
      item.value = item.value.slice(1); //strip the starting space
  }

  //Remove any fully empty textnodes
  items = items.filter(_ => !(_.type === 'text' && !_.value));
  return items;
}

/// What the parser needs from the editor it parses content for
export interface ContentParserHost {
  structure: ParsedStructure;
  /// Text styles, in the order they are nested
  textstyletags: string[];
  getTextStyleRecordFromNode(node: HTMLElement): TextStyleRecord | null;
  getImageStyleRecordFromNode(node: HTMLImageElement): Record<string, string>;
}

/** Parses a DOM tree into a tree of ParsedItems that fits the structure of the editor */
export class ContentParser {
  private readonly host: ContentParserHost;

  constructor(host: ContentParserHost) {
    this.host = host;
  }

  /** Node that parses an incoming (paste, initial set) node and tries to recognize it
      based on the configuration of this editor
      @returns
      \@cell return.type
      \@cell return.style
  */
  parseNode(innode: Node): ParseNodeResult | null {
    // text nodes?
    if (domlevel.textNodeTypes.includes(innode.nodeType))
      return !innode.nodeValue ? { type: 'ignore' } : { type: 'text', data: innode.nodeValue };

    // Not an element or fragment?
    if (innode.nodeType !== Node.ELEMENT_NODE && innode.nodeType !== Node.DOCUMENT_FRAGMENT_NODE)
      return null;

    const node = innode as HTMLElement;
    if (domlevel.isEmbeddedObject(node))
      return parseEmbeddedObjectNode(node);

    let tagmatch: BlockStyle | null = null;
    let classmatch: BlockStyle | null = null;
    let importfrommatch: BlockStyle | null = null;

    const nodename = node.nodeName.toLowerCase();
    const islist = ['ul', 'ol'].includes(nodename);
    const istable = ['table'].includes(nodename);
    let hastables = false;
    for (const blockstyle of this.host.structure.blockstyles) {
      hastables = hastables || Boolean(blockstyle.istable);

      // importfrom has highest priority. Also overrides list vs nonlist stuff
      if (!importfrommatch && blockstyle.importfrom.find(style => node.matches(style)))
        importfrommatch = blockstyle;

      // Match on classname (but don't change list to non-list or table to non-table & vv).
      if (!classmatch
        && (blockstyle.islist === islist)
        && (Boolean(blockstyle.istable) === Boolean(istable))
        && node.classList.contains(blockstyle.classname)) {
        classmatch = blockstyle;
      }

      // Match h1-h6 on tag name too
      if (["h1", "h2", "h3", "h4", "h5", "h6"].includes(nodename)
        && nodename === blockstyle.def.containertag.toLowerCase()
        && !tagmatch)
        tagmatch = blockstyle;
    }

    // Any match yet?
    const match = importfrommatch || classmatch || tagmatch;
    if (match) {
      if (match.istable)
        return { type: 'tablestyle', style: match };
      return { type: 'blockstyle', style: match };
    }

    // If the structure doesn't support tables, and we're parsing a td or th, make it a default style block
    if (!hastables && ['td', 'th'].includes(nodename))
      return { type: 'cellitem' };

    // Recognized text style?
    const style = this.host.getTextStyleRecordFromNode(node);
    if (style && this.host.textstyletags.includes(style.nodeName))
      return { type: 'textstyle', style: style, displayblock: node.style.display === "block" };

    if (node.nodeName.toLowerCase() === 'br')
      return { type: 'br', isinterchange: node.classList.contains("Apple-interchange-newline") };
    if (node.nodeName.toLowerCase() === "img")
      return { type: "img" };

    // Ignore style, script, meta nodes
    const ignores = ['style', 'script', 'meta'];
    if (ignores.includes(node.nodeName.toLowerCase()))
      return { type: 'ignore' };

    //do fallbacks
    const fallbackliststyle = node.nodeName.toLowerCase() === 'ol' ? this.host.structure.defaultorderedliststyle || this.host.structure.defaultunorderedliststyle
      : node.nodeName.toLowerCase() === 'ul' ? this.host.structure.defaultunorderedliststyle || this.host.structure.defaultorderedliststyle
        : null;
    if (fallbackliststyle)
      return { type: 'blockstyle', style: fallbackliststyle };
    if (node.nodeName.toLowerCase() === 'table' && this.host.structure.defaulttablestyle)
      return { type: 'tablestyle', style: this.host.structure.defaulttablestyle };

    // Return all unrecognized inline nodes as 'unknown', which triggers a recursive parse while ignoring the nodes themselves
    const inlines =
      [
        "abbr", "acronym", "b", "big", "cite", "code", "dfn", "em", "font",
        "i", "kbd", "samp", "small", "strong", "sub", "sup",
        "tt", "var", "a", "bdo", "label", "q", "span"
      ];
    if (inlines.includes(node.nodeName.toLowerCase()))
      return { type: 'unknown', displayblock: node.style.display === "block" }; // triggers recursive parse

    // All other (block) nodes: return as default block style
    return { type: 'blockstyle', style: this.host.structure.defaultblockstyle };
  }

  parseContainerContents(node: Node, { inblock, externalcontent, initialblockstyle }: InsertContainerOptions & { initialblockstyle?: BlockStyle | null }): ParsedItem[] {
    const topblocklist: ParsedItem[] = [];
    //no_br_to_p: we don't want to convert leftover BRs to blocks (eg from insertContainerContents)
    this.parseContainerContentsRecursive(node, null, topblocklist, [], initialblockstyle, { externalcontent: externalcontent });

    if (topblocklist.length !== 0 && inblock)
      (topblocklist[0] as ParsedBlock).temporary = true;

    return topblocklist;
  }

  private addItemToBlockNodes(block: ParsedTextContainer, item: ParsedItem) {
    if (block.deferredbr) {
      // ignore whitespace just after a br if it is the last in a block
      if (item.type === "text" && item.value.match(/^[ \t\r\n]*$/)) {
        block.deferredbr.push(item);
        return;
      }
      block.nodes.push(...block.deferredbr);
    }
    if (item.type === "br") {
      block.deferredbr = [item];
      block.forcevisible = true;
    } else {
      block.deferredbr = null;
      block.nodes.push(item);
    }
  }

  private parseContainerContentsRecursive(node: Node, block: ParsedTextContainer | null, topblocklist: ParsedItem[], textstyles: TextStyleRecord[], initialblockstyle: BlockStyle | null | undefined, options: InsertContainerOptions): ParsedTextContainer | null {
    // Copy the children array. parseNode sorts out which of them are elements
    const children = Array.from(node.childNodes) as HTMLElement[];

    for (const child of children) {
      const type = this.parseNode(child);
      if (!type || type.type === 'ignore')
        continue;

      if ((!block || block.type === "cellitem") && ['text', 'textstyle', 'br', "img"].includes(type.type)) {
        // Ignore text nodes with only whitespace in block-less nodes or cellitems
        if (type.type === 'text') {
          while (type.data && ' \t\r\n'.includes(type.data[0]))
            type.data = type.data.slice(1);
          if (!type.data) {
            continue;
          }
        }

        // If this is an inline node within a cellitem block, create a block with the default (table) style
        const style = block && block.type === "cellitem" && block.defaultstyle ? block.defaultstyle : initialblockstyle || this.host.structure.defaultblockstyle;
        initialblockstyle = null;
        block = { type: 'block', style: style, nodes: [], surrogate: true } satisfies ParsedBlock;
        topblocklist.push(block);
      }

      if (block?.type === 'listitem' && block.gotlist) {
        // No content allowed after nested list - insert a new list item for it
        const newitem: ParsedListItem = { type: 'listitem', nodes: [], listitems: block.listitems, style: block.style };
        newitem.listitems.push(newitem);
        block = newitem;
      }

      /* The block that text, images and line breaks are added to. The code above has created one for them if we weren't
         in a block or list item yet */
      const textblock = block as ParsedBlock | ParsedListItem;

      switch (type.type) {
        case 'unknown':
          {
            let displayblockblock;
            if (type.displayblock && block && block.nodes.length && block.nodes[block.nodes.length - 1].type !== 'br' && !block.deferredbr) {
              displayblockblock = block;
              this.addItemToBlockNodes(block, { type: 'br' });
            }

            // Content inside an unknown inline element (eg. the span browsers wrap copied text in) can still start the first block, so it needs the initial block style too
            const prevblock = block, prevblockcount = topblocklist.length;
            block = this.parseContainerContentsRecursive(child, block, topblocklist, textstyles, initialblockstyle, options);
            if (block !== prevblock || topblocklist.length !== prevblockcount)
              initialblockstyle = null;

            if (block && displayblockblock === block && block.nodes[block.nodes.length - 1].type !== 'br' && !block.deferredbr)
              this.addItemToBlockNodes(block, { type: 'br' });
          } break;
        case 'textstyle':
          {
            let displayblockblock;
            if (type.displayblock && textblock.nodes.length && textblock.nodes[textblock.nodes.length - 1].type !== 'br' && !textblock.deferredbr) {
              displayblockblock = textblock;
              this.addItemToBlockNodes(textblock, { type: 'br' });
            }

            const subtextstyles = textstyles.slice();
            if (getAllowedTextStyles(textblock.style).includes(type.style.nodeName))
              subtextstyles.push(type.style);

            block = this.parseContainerContentsRecursive(child, textblock, topblocklist, subtextstyles, null, options);

            if (block && displayblockblock === block && block.nodes[block.nodes.length - 1].type !== 'br' && !block.deferredbr)
              this.addItemToBlockNodes(block, { type: 'br' });
          } break;
        case 'text':
          {
            let text = type.data;
            //remove stray undisplayed charactesr
            text = text.replaceAll('\u200b', '');

            //convert linefeeds to spaces, remove double spaces
            text = text.replaceAll('\r', ' ');
            text = text.replaceAll('\n', ' ');
            while (text.includes("  "))
              text = text.replaceAll("  ", " ");

            if (text !== type.data)
              textblock.forcevisible = true;
            if (text !== '')
              this.addItemToBlockNodes(textblock, { type: 'text', value: text, textstyles: textstyles });
          } break;
        case "img":
          {
            // Image allowed in the current style?
            let imgblock = textblock;
            if (!getAllowedTextStyles(imgblock.style).includes("img")) {
              // nope, see if the defaultblockstyle supports images, use that block style if it does
              // also, can't handle images in lists (should the list be broken up?)
              if (!getAllowedTextStyles(this.host.structure.defaultblockstyle).includes("img") || imgblock.style.islist)
                break;

              imgblock = { type: 'block', style: this.host.structure.defaultblockstyle, nodes: [], surrogate: true };
              block = imgblock;
              topblocklist.push(imgblock);
            }
            this.addItemToBlockNodes(imgblock, { type: "img", value: this.host.getImageStyleRecordFromNode(child as HTMLImageElement), textstyles: textstyles });
          } break;
        case 'br':
          {
            // Ignore chrome interchange br's if followed by one of our bogus br's
            if (!type.isinterchange || !child.nextSibling || child.nextSibling.nodeName.toLowerCase() !== "br") {
              this.addItemToBlockNodes(textblock, { type: type.type, value: this.host.getTextStyleRecordFromNode(child) });

              // Don't converts BR's at root level to paragraphs, disabled for utwente/utwente_base#2029 (and complaints from Herman)
            }
          } break;
        case 'embeddedobject':
          {
            if (type.embedtype === "block") {
              block = null;
              topblocklist.push(type);
            } else {
              this.addItemToBlockNodes(block as ParsedTextContainer, type);
            }
            break;
          }
        case 'blockstyle':
          {
            if (block && block.surrogate)
              block = null;

            const isreallist = type.style.islist;
            if (initialblockstyle) {
              if (!type.style.islist)
                type.style = initialblockstyle;
              initialblockstyle = null;
            }

            if (block && (block.type === 'listitem' && !type.style.islist)) {
              // Non-list in list block. Just parse the contents
              this.parseContainerContentsRecursive(child, block, topblocklist, textstyles, null, options);
            } else if (type.style.islist && !isreallist) { // initial blockstyle is a list
              const subblock: ParsedList = { type: 'list', style: type.style, nodes: [], surrogate: true };
              topblocklist.push(subblock);

              const listitem: ParsedListItem = { type: 'listitem', nodes: [], listitems: subblock.nodes, style: type.style };
              subblock.nodes.push(listitem);

              this.parseContainerContentsRecursive(child, listitem, topblocklist, textstyles, null, options);
            } else if (type.style.islist) {
              // Got an ol/ul node
              const subblock: ParsedList = { type: 'list', style: type.style, nodes: [] };
              if (block && block.type === 'listitem') {
                this.addItemToBlockNodes(block, subblock);
                block.gotlist = true;
              } else {
                topblocklist.push(subblock);
                block = null;
              }

              for (let i = 0; i < child.childNodes.length; ++i)
                if (['li', 'ol', 'ul'].includes(child.childNodes[i].nodeName.toLowerCase())) {
                  const listitem: ParsedListItem = { type: 'listitem', nodes: [], listitems: subblock.nodes, style: type.style };
                  subblock.nodes.push(listitem);

                  const subchild = child.childNodes[i];
                  this.parseContainerContentsRecursive(subchild, listitem, topblocklist, textstyles, null, options);
                }
            } else {
              block = { type: 'block', style: type.style, nodes: [] } satisfies ParsedBlock;
              topblocklist.push(block);

              this.parseContainerContentsRecursive(child, block, topblocklist, textstyles, null, options);
              block = null;
            }
          } break;
        case 'tablestyle':
          {
            const tablenode = child as HTMLTableElement;
            const dims = tableeditor.getTableDimensions(tablenode);
            const firstdatacell = tableeditor.locateFirstDataCell(tablenode);

            // Skip empty tables
            if (dims.rows === 0 || dims.cols === 0)
              continue;

            // If the table has any content, it should *always* close whatever block we're currently in

            const table: ParsedTable = {
              type: 'table',
              style: type.style,
              nodes: [],
              colwidths: [],
              firstdatacell: firstdatacell,
              caption: tablenode.querySelector('caption')?.textContent ?? ""
            };
            topblocklist.push(table);

            // Make head rows as non-data
            const head_rows = tablenode.tHead ? Array.from(tablenode.tHead.rows) : [];
            firstdatacell.row += head_rows.length;

            // Make sure to first handle thead, then tbody and finally tfoot
            const rows = Array.from(tablenode.rows);
            const rowspans: number[] = Array(dims.cols).fill(0);

            for (let i = 0; i < rows.length; ++i) {
              const cells = Array.from(rows[i].cells);
              const rowitem: ParsedRow = { type: 'rowitem', nodes: [], height: parseInt(rows[i].style.height) };

              table.nodes.push(rowitem);

              let col = 0; // track start column of cell
              let currentcellidx = 0;

              while (col < dims.cols) {
                if (rowspans[col] > i) { // skip over previous rowspanned cols
                  ++col;
                  continue;
                }

                const currentcell = cells[currentcellidx++] as HTMLTableCellElement | undefined; //currentcellidx out of range? add missing cells
                const cellitem: ParsedCell = {
                  type: 'cellitem',
                  defaultstyle: type.style.tabledefaultblockstyle,
                  nodes: [],
                  colspan: currentcell ? currentcell.colSpan : 1,
                  rowspan: currentcell ? currentcell.rowSpan : 1,
                  styletag: currentcell ? this.host.structure.getClassStyleForCell(currentcell) : ''
                };

                rowitem.nodes.push(cellitem);
                if (currentcell)
                  this.parseContainerContentsRecursive(currentcell, cellitem, cellitem.nodes, textstyles, null, options);

                for (let colspan = 0; colspan < cellitem.colspan; ++colspan)
                  rowspans[col++] = i + cellitem.rowspan;
              }
            }

            // Retrieve the sizing cell sizes
            const sizetr = document.createElement("tr"); // Row to hold the sizing cells
            tablenode.appendChild(sizetr);
            const cols = tableeditor.getCols(tablenode);

            for (let i = 0; i < dims.cols; ++i)
              sizetr.appendChild(document.createElement("td"));

            for (let i = 0; i < dims.cols; ++i) {
              let size: number | null = null;
              if (i < cols.length)
                size = parseInt(cols[i].style.width);
              if (!size)
                size = sizetr.cells[i].offsetWidth;

              table.colwidths.push(size);
            }
            sizetr.remove();
            block = null;
          } break;
        case 'cellitem':
          {
            // This is the block for the contents of a cell when there is no table style defined in the structure
            block = { type: 'block', style: this.host.structure.defaultblockstyle, nodes: [] } satisfies ParsedBlock;
            topblocklist.push(block);

            this.parseContainerContentsRecursive(child, block, topblocklist, textstyles, null, options);
            block = null;
          } break;
      }
    }
    return block;
  }

  showParsed(parsed: ParsedItem[], indent: number) {
    let istr = ' ';
    while (istr.length < indent)
      istr += istr;
    istr = istr.slice(0, Math.max(indent, 0));

    for (let i = 0; i < parsed.length; ++i) {
      const item = parsed[i];
      console.log(istr + 'b ' + i + ': ' + item.type
        + (item.type === 'text' ? ' "' + item.value + '"' : '')
        + (item.type === "img" ? ' ' + JSON.stringify(item.value) : '')
        + (item.type === 'list' || item.type === 'block' ? ' ' + item.style.def.containertag + '.' + item.style.tag : '')
        + ('forcevisible' in item && item.forcevisible ? ' forcevisible' : '')
        + ('temporary' in item && item.temporary ? ' temporary' : '')
        + ('surrogate' in item && item.surrogate ? ' surrogate' : '')
        + ('deferred' in item && item.deferred ? " (deferred)" : "")
        + ('textstyles' in item && item.textstyles ? " [" + item.textstyles.map(s => s.nodeName).join(", ") + "]" : "")
      );
      if ('nodes' in item) { //lists, list items, blocks, tables, rows and cells
        const deferredbr: ParsedItem[] = ('deferredbr' in item && item.deferredbr) || [];
        this.showParsed([...item.nodes, ...deferredbr.map(e => ({ ...e, deferred: true }))], indent + 2);
      }
    }
  }

  cleanupParsedExternalContent(nodes: ParsedItem[]) {
    let firstnode = true;
    for (let i = 0; i < nodes.length; ++i) {
      const node = nodes[i];
      switch (node.type) {
        case 'block':
          {
            if (firstnode)
              node.temporary = true;
          } // fallthrough
        case 'listitem':
          {
            const subnodes = node.nodes;
            if (subnodes.length)
              this.cleanupParsedExternalContent(subnodes);

            // No subnodes left? Remove block (listitem is mostly visible) FIXME: better determination
            if (node.type === 'block' && !subnodes.length && !node.forcevisible)
              nodes.splice(i--, 1);
          } break;

        case 'list':
          {
            this.cleanupParsedExternalContent(node.nodes);

            // No list items left? Remove list.
            if (node.nodes.length === 0)
              nodes.splice(i--, 1);
          } break;
      }
      firstnode = false;
    }
  }
}
