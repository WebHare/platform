import { debugFlags } from "@webhare/env";
import { throwError } from "@webhare/std";
import * as rtesupport from "./support";
import * as richdebug from "./richdebug";
import * as dompack from "@webhare/dompack";
import * as lists from './structured/lists';
import { ParsedStructure, type BlockStyle } from "./parsedstructure";
import { Range } from './domlevel';
import * as tableeditor from "./tableeditor";
import * as domlevel from "./domlevel";
import EditorBase, { type EditorBaseOptions, type RTEAction, type SurroundElementInfo } from './editorbase';
import { TextFormattingState, type TextStyleRecord } from './formattingstate';
import { copyPastedImageStyleDimensions } from "./utils";
import PasteCleanup from './pastecleanup';
import type { RTEWidget } from "./types";
import { copySelectionToClipboard } from "./clipboard";
import { ContentParser, explainIntoLines, fixIntralineSpaves, getAllowedTextStyles, type InsertContainerOptions, type ParsedItem, type ParsedRow, type ParsedTable } from "./structured/parser";

/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
//
//  The structured editor
//

type PreservedLocators = domlevel.PreservedLocatorList;
type BlockInfo = ReturnType<EditorBase["getBlockAtNode"]>;

type BlockOrRange = { type: 'block'; block: BlockInfo; range?: undefined } | { type: 'range'; range: Range; block?: undefined };

interface InsertedBlock {
  node: Node;
  afternodelocator: domlevel.Locator;
  contentlocator: domlevel.Locator;
  contentnode: Node;
}

export default class StructuredEditor extends EditorBase {
  declare structure: ParsedStructure;
  /// Text styles, in the order they are nested
  textstyletags: string[];
  /// Attributes to preserve, per text style
  textstylewhitelistedattributes: Record<string, string[]>;
  private readonly parser = new ContentParser(this);

  constructor(element: HTMLElement, options: Partial<EditorBaseOptions>) {
    options =
    {
      structure: null,
      editembeddedobjects: true,
      ...options,
      allowundo: true
    };

    super(element, options);

    this.properties_selector += ", div.wh-rtd-embeddedobject, span.wh-rtd-embeddedobject, .wh-rtd__tablecell, table.wh-rtd__table caption";
    this.textstyletags = ['a-href', 'i', 'b', 'u', 'strike', 'span', 'sub', 'sup'];

    this.textstylewhitelistedattributes =
    {
      'a-href': ['href', 'target']
    };

    //structure should be parsed/maintained at the RTE level if we're going to provide Pagelevel editing
    this.structure = new ParsedStructure(this.options.structure!); //structure HAS to be set if this class is Constructed
    this.reprocessAfterExternalSet();
    this._constructorTail();
  }

  _onStyleSwitch(event: KeyboardEvent, style: number) {
    const findcontainertag = ["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "CODE"][style]; //0 = normal, 1to6 = headings, 7/8 = lists, 9 = code
    const selstate = this.getSelectionState();
    const currentstyle = selstate.blockstyle;
    const availablestyles = this.getAvailableBlockStyles(selstate).filter(fstyle => fstyle.def.containertag.toUpperCase() === findcontainertag);
    const currentindex = currentstyle ? availablestyles.findIndex(checkstyle => checkstyle.classname === currentstyle.classname) : -1;
    if (availablestyles.length === 0)
      return;

    dompack.stop(event);
    this.setSelectionBlockStyle(availablestyles[(currentindex + 1) % availablestyles.length].classname); //switch to next style, if already in same category
  }


  reprocessAfterExternalSet() {
    this.refilterContent(true);
    super.reprocessAfterExternalSet();
  }

  getAvailableBlockStyles(selstate?: TextFormattingState) {
    const stylelist = selstate?.tablestyle?.allowstyles.length ? selstate.tablestyle?.allowstyles : this.structure.blockstyles;
    return stylelist.filter(style => !style.istable);
  }
  getAvailableCellStyles(selstate?: TextFormattingState) {
    return this.structure.cellstyles;
  }

  // ---------------------------------------------------------------------------
  //
  // Callback handlers
  //

  async _gotCopy(event: ClipboardEvent) {
    dompack.stop(event);
    await copySelectionToClipboard(this, event);
  }

  async _gotCut(event: ClipboardEvent) {
    dompack.stop(event);
    using undolock = this.getUndoLock();
    void undolock;
    await copySelectionToClipboard(this, event);
    this.removeSelection();
    this.checkDomStructure();
  }

  gotPaste(event: ClipboardEvent): void {
    //We insert the pasted content ourselves. If we can't use it, block it anyway: we don't know what's coming in and we'd rather get user error reports
    event.preventDefault();
    if (!this.pasteDataTransfer(event.clipboardData))
      throw new Error(`Paste detected, but no usable clipboardData (${JSON.stringify(Array.from(event.clipboardData?.types ?? ["no clipboardData"]))})`);
  }

  /** Insert pasted or dropped data at the selection, after cleaning it up
      @param clipboardData - The data of the paste or drop
      @returns False if it has no data we can use */
  pasteDataTransfer(clipboardData: DataTransfer | null): boolean {
    if (clipboardData && clipboardData.getData) {
      const types = Array.from(clipboardData.types);

      if (debugFlags.rte) {
        console.log('[rte] paste', clipboardData, "types", types);
        if (clipboardData.files)
          console.log('[rte] Files', clipboardData.files, "length", clipboardData.files && clipboardData.files.length);
        if (clipboardData.items)
          console.log('[rte] Items', clipboardData.items, "length", clipboardData.items && clipboardData.items.length);

        for (const type of types) {
          const data = clipboardData.getData(type);
          console.log("[rte] type ", type, "data(" + (typeof data) + "):", "<", data, ">");
        }
      }

      if (types.includes('text/html')) {
        const htmltext = clipboardData.getData('text/html');
        if (debugFlags.rte) {
          console.log("[rte] Received clipboardData text/html:");
          console.log("[rte] [" + htmltext + "]");
          console.log("[rte] end of clipboardData");
        }

        /* Parse the clipboard HTML in an inert document: setting innerHTML on an element owned by our document
           would already load images and run event handlers (eg <img src=x onerror=...>) before paste cleanup runs */
        const parsed = new DOMParser().parseFromString(htmltext, "text/html");
        const pastecontent = parsed.createElement('div');
        while (parsed.body.firstChild) //not append(...childNodes): a large flat paste would exceed the engine's argument limit
          pastecontent.append(parsed.body.firstChild);

        /* 'Copy image' in a browser offers both the HTML (with the remote image URL) and the image itself. Prefer the
           image data, as we can't download the remote URL if its server doesn't send CORS headers.
           Only do this if the image is all the pasted content shows: apps like Word also offer an image, but that's a
           rendering of the whole selection, not of the image inside it. Don't require a bare <img>, as Office wraps
           even a single copied picture in paragraphs and spans */
        const pastedimgs = pastecontent.querySelectorAll("img");
        const imagefiles = Array.from((clipboardData.files ?? []) as FileList).filter(file => file.type.startsWith("image/"));
        const isonlyimage = pastedimgs.length === 1
          && !pastecontent.textContent.trim()
          && !pastecontent.querySelector("table, hr, svg, video, audio, iframe, object, embed, canvas");
        const objecturl = isonlyimage && imagefiles.length === 1 ? this.createPastedObjectURL(imagefiles[0]) : null;
        if (objecturl)
          pastedimgs[0].src = objecturl;

        void this._pasteContentAsync(pastecontent).finally(() => {
          if (objecturl) //release it if paste cleanup dropped the image (imported images have already released it)
            this.releasePastedObjectURL(objecturl);
        });
        return true;
      } else if (types.includes("Files")) {
        for (const item of clipboardData.items) {
          // Only seen png pastes for now
          if (["image/png"].includes(item.type) && this.options.onUploadImage) {
            if (debugFlags.rte)
              console.log("[rte] Got image file of type " + item.type);

            const pastecontent = document.createElement('div');
            const repl = this._createImageDownloadNode();
            pastecontent.appendChild(repl);

            const file = item.getAsFile();
            if (!file)
              continue;

            void this.uploadImageToServer(file, "", repl).then(() => this._pasteContent(pastecontent)); //a pasted image has no real name
            return true;
          }
        }
      } else if (dompack.getBrowser().name === "safari" && types.includes("image/tiff") && types.includes("text/uri-list")) {
        // Safari doesn't handle pastes of images well, it does pastes a 'webkit-fake-url://..../<urlpath>' url.
        // We can try to get the URL ourselves

        if (debugFlags.rte)
          console.log("[rte] Got a safari image paste");

        const url = clipboardData.getData('text/uri-list');

        const pastecontent = document.createElement('div');
        pastecontent.appendChild(dompack.create("img", { src: url }));
        this._pasteContent(pastecontent);

        return true;
      } else if (types.includes('text/plain')) {
        const text = clipboardData.getData('text/plain');
        if (debugFlags.rte) {
          console.log("[rte] Received clipboardData text/plain:");
          console.log("[rte] [" + text + "]");
          console.log("[rte] end of clipboardData");
        }

        const pastecontent = document.createElement('div');

        // Convert \n to <br>, keep rest as normal html (will be converted to paragraphs in parsing code)
        const lines = text.split('\n');
        lines.forEach((line) => {
          pastecontent.appendChild(document.createTextNode(line));

          // Always add br (br at end of DIV will be ignored)
          pastecontent.appendChild(document.createElement('br'));
        });

        if (debugFlags.rte) {
          console.log("[rte] html to insert");
          console.log(pastecontent.innerHTML);
        }

        this._pasteContent(pastecontent);
        return true;
      }
    }

    return false;
  }

  override acceptsDroppedData() {
    return true;
  }

  /** Insert data dropped from outside this editor at the drop point, as if it was pasted there */
  override _insertDroppedData(data: DataTransfer, target: domlevel.Locator) {
    this.setCursorAtLocator(target);
    if (!this.pasteDataTransfer(data))
      console.warn(`Ignoring drop without usable data`, Array.from(data.types));
  }

  _pasteContent(pastecontent: HTMLDivElement) {
    void this._pasteContentAsync(pastecontent);
  }

  /** Paste content, returning a promise that resolves once the paste (but not any image uploads) is complete */
  async _pasteContentAsync(pastecontent: HTMLDivElement): Promise<void> {
    using undolock = this.getUndoLock();
    void undolock;

    //Image cleanup only keeps width/height attributes, so preserve any dimensions set through style
    pastecontent.querySelectorAll("img").forEach(copyPastedImageStyleDimensions);

    const locator = this.removeSelection();

    await this._pasteContentAt(pastecontent, locator);
  }

  /** Have the server render the previews of pasted embedded objects (which are still showing a placeholder), removing those
      it can't render, and remove embedded objects without an instanceref. Only the pasted embedded objects are sent to the
      server: embedded objects that were already in the document were rendered by the server when the document was loaded or
      when they were inserted, so we don't validate their instanceref again. */
  async _renderPastedEmbeddedObjects() {
    //FIXME also handle duplicates? but not sure yet how to reproduce/test those
    const embobjs = domlevel.queryEmbeddedObjects(this.getBody());

    //Embedded objects without an instanceref are broken, wherever they came from. Ignore nested ones, the server renders those as part of their parent
    embobjs.filter(node => !node.dataset.instanceref && !node.parentElement?.closest(".wh-rtd-embeddedobject")).forEach(node => this.removeEmbeddedObject(node));

    const placeholders = embobjs.filter(node => node.isConnected && node.dataset.instanceref && node.classList.contains("wh-rtd-embeddedobject--placeholder"));
    if (!placeholders.length)
      return;

    const instancerefs = [...new Set(placeholders.map(node => node.dataset.instanceref!))];
    //Look the placeholders up again after waiting for the server, as they may have been removed or replaced (eg. by moving them) in the meantime
    const getPlaceholders = (refs: string[]) => [...this.getBody().querySelectorAll<HTMLElement>(".wh-rtd-embeddedobject--placeholder")].filter(node => refs.includes(node.dataset.instanceref!));
    using lock = dompack.flagUIBusy();
    void lock;

    try {
      //The server renders at most 8 embedded objects per call, so send them in batches
      for (let start = 0; start < instancerefs.length; start += 8) {
        const batch = instancerefs.slice(start, start + 8);
        //Without a server to render them we can't tell whether they're valid, so we'll remove them too
        const widgets = this.options.onRenderEmbeddedObjects ? await this.options.onRenderEmbeddedObjects(batch) : [];

        for (const node of getPlaceholders(batch)) {
          const widget = widgets.find(w => w.instanceref === node.dataset.instanceref);
          if (widget)
            this.updateEmbeddedObject(node, widget);
          else {
            console.warn(`removing broken embedded object`, node.dataset.instanceref);
            this.removeEmbeddedObject(node);
          }
        }
      }
    } catch (e) {
      console.log(`Error rendering pasted embedded objects`, e);
      //Mark the placeholders we didn't get a preview for, so the user can tell them apart from placeholders that are still loading
      for (const node of getPlaceholders(instancerefs))
        node.classList.add("wh-rtd-embeddedobject--renderfailed");
    }
  }

  _gotSelectionChange(event: Event | null) {
    if (this.selectingrange) // Currently within our own selection calls, ignore
      return;

    // We use this event to change the selection when it totally includes the first paragraph
    const rawselection = this.getSelectionRange();
    rawselection.limitToNode(this.getBody());

    const up = new domlevel.Locator(this.getBody());
    const upres = up.scanForward(this.getBody(), { whitespace: true, blocks: true });

    // We're before the first content block?
    if ((upres.type !== 'outerblock' || upres.data !== this.getBody()) && rawselection.start.compare(up) < 0) {
      rawselection.start.assign(up);
      if (up.compare(rawselection.end) > 0)
        rawselection.end.assign(up);

      this.selectRange(rawselection);
    } else { //we're leaving the selection alone, we just need to inform ourselves of it (selectRange would otherwise invoke selectionHasChanged)
      //TODO our base version probably needs to invoke this one as well, but if we just put it there it'll double-execute if the above selectRange runs
      this.selectionHasChanged(rawselection);
    }

    super._gotSelectionChange(event);
  }

  //apply wh-rtd-embeddedobject--selected in all the right places
  selectionHasChanged(selection: Range) {
    //select all wh-rtd-embeddedobject unless they're in another wh-rtd-embeddedobject
    const embeddedobjects_to_select = (selection.querySelectorAll(".wh-rtd-embeddedobject") as HTMLElement[]).filter(_ => !_.parentElement?.closest(".wh-rtd-embeddedobject"));
    const currently_selected = Array.from(this.getBody().querySelectorAll<HTMLElement>(".wh-rtd-embeddedobject--selected"));
    embeddedobjects_to_select.forEach(node => node.classList.add("wh-rtd-embeddedobject--selected"));
    currently_selected.filter(node => !embeddedobjects_to_select.includes(node)).forEach(node => node.classList.remove("wh-rtd-embeddedobject--selected"));
  }

  // Create an paragraph above/below the sibling and send the cursor there
  insertEmptyParagraph(sibling: Node, below: boolean) {
    using undolock = this.getUndoLock();
    void undolock;

    const loc = below ? domlevel.Locator.newPointingAfter(sibling) : domlevel.Locator.newPointingTo(sibling);
    const res = this.insertBlockNode(loc, this.structure.defaultblockstyle, false, []);
    this.requireVisibleContentInBlockAfterLocator(new domlevel.Locator(res.node));
    this.selectRange(Range.fromLocator(res.contentlocator));
  }

  _gotMouseClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    if (!target)
      return;

    const button = target.closest<HTMLElement>("*[data-rte-subaction]");

    // If the editor is disabled, the button is still enabled if clicked within an explicitly writable embedded component
    if (!this.isEditable() && !this._getTopmostEmbeddedObject(button)?.classList.contains("wh-rtd-embeddedobject--writable"))
      return;

    if (button) {
      event.preventDefault();
      event.stopPropagation();

      //find the focus of the button
      const buttonfocus = button.closest<HTMLElement>('.wh-rtd-embeddedobject');
      if (buttonfocus) {
        const subaction = button.getAttribute("data-rte-subaction");
        switch (subaction) {
          case "navabove":
            {
              this.insertEmptyParagraph(buttonfocus, false);
            } break;
          case "navunder":
            {
              this.insertEmptyParagraph(buttonfocus, true);
            } break;
          default:
            {
              this.launchActionPropertiesForNode(buttonfocus, subaction as string);
            } break;
        }
      }
      return;
    }
    super._gotMouseClick(event);
  }

  _gotDoubleClick(event: MouseEvent) {
    const embobj = this._getTopmostEmbeddedObject(event.target);

    // Do we have an embedded object to edit? If the editor is disabled, the embedded object can still be edited if made explicitly writable
    if (embobj && (this.isEditable() || embobj.classList.contains("wh-rtd-embeddedobject--writable"))) {
      dompack.stop(event);
      this.launchActionPropertiesForNode(embobj, 'edit');
      return;
    }

    // Fallback, eg for image edit
    super._gotDoubleClick(event);
  }

  _getTopmostEmbeddedObject(target: EventTarget | null | undefined): HTMLElement | null {
    if (!target)
      return null;

    // Find outer embedded object
    let embobj = (target as Element).closest<HTMLElement>('.wh-rtd-embeddedobject');
    while (embobj) {
      const parentembobj: HTMLElement | null = embobj.parentElement?.closest<HTMLElement>('.wh-rtd-embeddedobject') ?? null;
      if (!parentembobj)
        break;
      embobj = parentembobj;
    }
    return embobj;
  }

  executeDefaultPropertiesAction(event: { target: HTMLElement; detail: RTEAction }) {
    if (event.target.nodeName.toLowerCase() === 'div' && event.detail.subaction === "delete") {
      this.removeEmbeddedObject(event.target);
      return;
    }
    super.executeDefaultPropertiesAction(event);
  }

  // ---------------------------------------------------------------------------
  //
  // Helper stuff
  //

  /** Returns whether 2 nodes can be combined together without unintented consequenses (list concatenation
      of adjacent nodes is an intented consequense)
      @param node -
      @param toright -
  */
  canCombineNodes(denylist: Node[], left: Node, right: Node): boolean {
    let res;
    if (left.nodeName.toLowerCase() !== right.nodeName.toLowerCase())
      res = false;
    else {
      if (denylist.includes(left) || denylist.includes(right))
        res = false;
      else if (['ol', 'ul'].includes(left.nodeName.toLowerCase()) && (left as Element).className === (right as Element).className)
        res = true; // ol and ul: need classname match
      else if (!this.textstyletags.includes(left.nodeName.toLowerCase()))
        res = false;
      else
        res = this.isNodeTextStyleMatch(left as HTMLElement, this.getTextStyleRecordFromNode(right as HTMLElement));
    }
    return res;
  }

  /** Combines <b>s, <ol>s and the likes together while possible
      @param ancestor -
      @param locator -
      @param keeplocators - Locators to keep at valid locations
      @returns locator, adjusted
  */
  combineAtLocator(ancestor: Node, locator: domlevel.Locator, towardsend: boolean, denylist: Node[], preservelocators: PreservedLocators) {
    domlevel.combineWithPreviousNodesAtLocator(locator, ancestor, towardsend, (left, right) => this.canCombineNodes(denylist || [], left, right), preservelocators || []);
    return locator;
  }

  /// Removes a range, does not try to stitch everything together
  removeRange(from: domlevel.Locator, to: domlevel.Locator, inancestor?: Node, preservelocators: domlevel.PreservedLocatorList = []) {
    if (from.element === to.element && from.offset === to.offset)
      return from.clone();

    const ancestor = inancestor || domlevel.Locator.findCommonAncestorElement(from, to);

    const splitlocators = [{ locator: from, toward: 'start' as const }, { locator: to, toward: 'end' as const }];
    const parts = domlevel.splitDom(ancestor, splitlocators, preservelocators);

    const removestart = parts[1].start;
    const removeend = parts[1].end;

    removestart.ascend(ancestor, true);
    removeend.ascend(ancestor, false);

    for (let i = removeend.offset; i > removestart.offset; --i)
      removestart.removeNode(preservelocators);

    return removestart;
  }

  /** Move content dragged within this editor to where it was dropped. The content is our own, so unlike a paste its
      embedded objects keep their preview, but it's inserted like a paste to keep the document's structure intact */
  override _moveDraggedContent(source: Range, target: domlevel.Locator) {
    if (target.compare(source.start) >= 0 && target.compare(source.end) <= 0)
      return; //dropped onto itself

    const content = document.createRange();
    content.setStart(source.start.element, source.start.offset);
    content.setEnd(source.end.element, source.end.offset);
    const movecontent = document.createElement("div");
    movecontent.append(content.cloneContents());

    const droppoint = target.clone();
    using undolock = this.getUndoLock();
    void undolock;
    this.removeRange(source.start, source.end, undefined, [droppoint]);
    const locator = this.insertContainerContents(droppoint, movecontent, {});
    this.setCursorAtLocator(locator);
    this._gotInternalDrop();
  }

  /// Removes the current selection, returns locator at insert point
  removeSelection() {
    const range = this.getSelectionRange();
    return this.removeRange(range.start, range.end);
  }

  /** Inserts a node into the DOM, auto-splitting textnodes if inserting within them
      @param locator - Place to insert the node
      @param node - Node to insert
      @returns
      \@cell return.locator Locator pointing to new inserted node
      \@cell return.next Locator point to node after the newly inserted node
  */
  insertNodeAutoSplit(locator: domlevel.Locator, node: Node, preservelocators: PreservedLocators) {
    // Within the middle of a text node?
    if (!locator.parentIsElementOrFragmentNode() && !locator.moveToParent())
      locator = domlevel.splitDataNode(locator, preservelocators, 'end');

    const next = locator.insertNode(node, preservelocators);

    return (
      {
        locator: locator,
        next: next
      });
  }

  /** See if the locator points to the last segmentbreak of a block. If so, returns the range of the
      br (always a simple range)
  */
  pointsToLastBlockBR(locator: domlevel.Locator) {
    locator = locator.clone();
    const res = locator.scanForward(this.getBody(), {});
    if (res.type !== 'br')
      return null;

    const x = domlevel.getInvisibleSegmentBreakRange(locator, this.getBody());
    return x;
  }

  /** Inserts a block node into a specific position, modifies DOM to maintain correct structure. Breaks out
      of existing blocks when inserting new (non-list) blocks
      @param locator -
      @param blockstyle -
      @returns
      \@cell return.node
      \@cell return.contentlocator
  */
  insertBlockNode(locator: domlevel.Locator, blockstyle: BlockStyle, insertli: boolean, preservelocators: PreservedLocators): InsertedBlock {
    // Get info about the current block & block root
    const block = this.getBlockAtNode(locator.element);

    // Only search for last br when we're actually in a block
    let segmentbreakrange: Range | null = null;
    if (block.blockroot !== block.node)
      segmentbreakrange = this.pointsToLastBlockBR(locator);

    if (block.blockstyle && block.blockstyle.islist && blockstyle.islist) {
      /* Special case: insert list into list

         Possible situations: (a&b are existing content)
         1: * (*here) (<br>)?
         2: * (*here)a
         3: * a(*here)b
         4: * a(*here) (<br>)?

         Wanted outcomes:
         1: * * new list
         2: * * new list
            * a
         3: * a
              * new list
            * b
         4: * a
              * new list

         Done by insert a new textnode ('#'), then splitting the dom after that new textnode. The textnode
         guarantees that the current LI is kept (in scenario 1 & 2). It is removed after the split, at its
         location the new list is inserted. If the locator points to the last block <br>, use that as temporary
         node instead.
      */

      // If the locator points to the last br of the node. That node needs to be removed!
      if (!segmentbreakrange) { // Need a temporary node to keep block alive through splitdom
        // Create img node, doesn't merge with stuff
        const tempnode = document.createElement("img");
        this.insertNodeAutoSplit(locator, tempnode, preservelocators); // Auto-splits textnodes
        segmentbreakrange = Range.fromNodeOuter(tempnode);
      }

      // Split the LI (makes sure content after the insert-position is put into a new LI
      domlevel.splitDom(block.node, [{ locator: segmentbreakrange.end, toward: 'end', preservetoward: 'start' }], preservelocators);

      // Set locator to point to tempnode, then remove it
      locator = segmentbreakrange.start;
      domlevel.removeSimpleRange(segmentbreakrange, [locator, ...(preservelocators || [])]);

      // Proceed to shared blocknode insert
    } else {
      /* Scenarios

         1: insert non-list into list : forbidden!
         2: insert non-list into non-list
         3: insert list into non-list
         4: insert (non-)list between blocks

         2&3:
         - split dom from blockroot to locator
         - insert new blocknode at splitpoint
         4: make sure search lastbr doesn't go past blocks

         For lists, if at the splitpoint there exists a list of the same type,
         we can re-use that list (if it has the same type)
      */

      // Move past last br
      if (segmentbreakrange)
        locator = segmentbreakrange.end;

      if (block.blockstyle && block.blockstyle.islist) {
        // Cannot insert non-list into list, just use the list blockstyle
        blockstyle = block.blockstyle;
      }

      const parts = domlevel.splitDom(block.blockroot, [{ locator: locator, toward: 'end' }], preservelocators);

      // Get the locator at the insertpoint
      locator = parts[1].start.clone();
      locator.ascend(block.blockroot);
    }

    // Insert the new blocknode at the locator
    const bres = this.createBlockStyleElement(blockstyle, true);
    locator.insertNode(bres.node, preservelocators);

    const contentlocator = new domlevel.Locator(bres.node, 0);
    if (blockstyle.islist) {
      // Stitch lists on both sides
      this.combineAtLocator(block.blockroot, contentlocator, false, [], preservelocators);
      this.combineAtLocator(block.blockroot, contentlocator, true, [], preservelocators);
    }

    const blocknode = contentlocator.element;
    let contentnode: Node = blocknode;

    if (blockstyle.islist && insertli) {
      contentnode = document.createElement('li');
      contentlocator.insertNode(contentnode, preservelocators);
      contentlocator.descendToLeafNode(this.getBody());
    }

    const afternodelocator = new domlevel.Locator(blocknode, "end");
    afternodelocator.moveToParent(true);

    return (
      {
        node: blocknode,
        afternodelocator: afternodelocator,
        contentlocator: contentlocator,
        contentnode: contentnode
      });
  }

  _insertEmbeddedObjectNode(locator: domlevel.Locator, embobjnode: HTMLElement, preservelocators: PreservedLocators) {
    // Get info about the current block & block root
    if (embobjnode.nodeName === 'SPAN') {
      const res = this.insertNodeAutoSplit(locator, embobjnode, preservelocators);
      const afternodelocator = res.next;
      // don't want the afternode locator to be corrected to after a newly inserted br
      this.requireVisibleContentInBlockAfterLocator(afternodelocator, [locator, ...(preservelocators || [])]);
      return {
        node: embobjnode,
        afternodelocator
      };

    } else { //FIXME can't we just invoke insertBlockNode ? basically the same code!
      const block = this.getBlockAtNode(locator.element);

      // Only search for last br when we're actually in a block
      let segmentbreakrange: Range | null = null;
      if (block.blockroot !== block.node)
        segmentbreakrange = this.pointsToLastBlockBR(locator);

      // Move past last br
      if (segmentbreakrange)
        locator = segmentbreakrange.end;

      const parts = domlevel.splitDom(block.blockroot, [{ locator: locator, toward: 'end' }], preservelocators);

      // Get the locator at the insertpoint
      locator = parts[1].start.clone();
      locator.ascend(block.blockroot);

      // Insert the new blocknode at the locator
      locator.insertNode(embobjnode, preservelocators);

      const contentlocator = new domlevel.Locator(embobjnode, 0);
      const blocknode = contentlocator.element;
      const contentnode = blocknode;

      const afternodelocator = new domlevel.Locator(blocknode, "end");
      afternodelocator.moveToParent(true);

      return (
        {
          node: blocknode,
          afternodelocator: afternodelocator,
          contentlocator: contentlocator,
          contentnode: contentnode
        });
    }
  }

  // insert a new table with the given dimensions
  insertTable(cols: number, rows: number) {
    using undolock = this.getUndoLock();
    void undolock;

    // Find the first table block style and default table cell block style
    const tablestyle = this.structure.blockstyles.filter(style => style.istable)[0];
    if (!tablestyle)
      throw new Error("no table block style available");

    const cellstyle = tablestyle.tabledefaultblockstyle || this.structure.defaultblockstyle;

    // Create a table block
    const block: ParsedTable = { type: 'table', style: tablestyle, nodes: [], colwidths: [], firstdatacell: { row: 0, col: 0 } };

    // Create a rowitem for each row
    for (let i = 0; i < rows; ++i) {
      const rowitem: ParsedRow = { type: 'rowitem', nodes: [], height: null };
      block.nodes.push(rowitem);

      // Create a cellitem for each cell in the row
      for (let j = 0; j < cols; ++j) {
        // The cellitem contains a content block containing a br
        rowitem.nodes.push({
          type: 'cellitem',
          defaultstyle: cellstyle,
          nodes: [{ type: 'block', style: cellstyle, nodes: [{ type: 'br' }], temporary: true, surrogate: true }],
          colspan: 1,
          rowspan: 1
        });
      }
    }

    // Set default column width. FIXME don't assume 1px border width
    const colwidth = Math.floor((parseInt(window.getComputedStyle(this.getBody()).width) - cols) / cols);
    for (let i = 0; i < cols; ++i)
      block.colwidths.push(colwidth);

    // Insert the table at the current location, replacing the current selection
    const locator = this.removeSelection();
    this._insertParsed(locator, [block]);
  }

  _insertTableNode(locator: domlevel.Locator, tablenode: HTMLTableElement, preservelocators: PreservedLocators): InsertedBlock {
    //This is based on _insertEmbeddedObjectNode. perhaps stuff can be merged ?

    // Get info about the current block & block root
    const block = this.getBlockAtNode(locator.element);

    // Only search for last br when we're actually in a block
    let segmentbreakrange: Range | null = null;
    if (block.blockroot !== block.node)
      segmentbreakrange = this.pointsToLastBlockBR(locator);

    // Move past last br
    if (segmentbreakrange)
      locator = segmentbreakrange.end;

    const parts = domlevel.splitDom(block.blockroot, [{ locator: locator, toward: 'end' }], preservelocators);

    // Get the locator at the insertpoint
    locator = parts[1].start.clone();
    locator.ascend(block.blockroot);

    // Insert the new blocknode at the locator
    locator.insertNode(tablenode, preservelocators);

    // Insert the table cell contents
    tableeditor.getCells(tablenode).forEach(td => {
      const cellitem = td.propWhRtdCellitem; //FIXME don't rely on this, as cells created through add-row-after don't have a cellitem either
      if (!cellitem)
        return;

      const celllocator = new domlevel.Locator(td, 0);
      this._insertParsed(celllocator, cellitem.nodes, false, false, true, preservelocators);
    });

    //ADDME: Don't know how this should work for tables
    const contentlocator = new domlevel.Locator(tablenode, 0);
    const blocknode = contentlocator.element;
    const contentnode = blocknode;

    const afternodelocator = new domlevel.Locator(blocknode, "end");
    afternodelocator.moveToParent(true);

    return (
      {
        node: blocknode,
        afternodelocator: afternodelocator,
        contentlocator: contentlocator,
        contentnode: contentnode
      });
  }

  _initNewTableCell(cellnode: HTMLTableCellElement) {
    cellnode.classList.add("wh-rtd__tablecell");
    const tablenode = cellnode.closest("table");

    // Get default cell style
    const style = tablenode ? this.structure.getBlockStyleByTag(tablenode.className.split(' ')[0]) : null;
    const cellstyle = style && style.istable && style.tabledefaultblockstyle || this.structure.defaultblockstyle;

    // Insert new nodes
    const nodes: ParsedItem[] = [{ type: 'block', style: cellstyle, nodes: [{ type: 'br' }], temporary: true, surrogate: true }];
    const locator = new domlevel.Locator(cellnode, 0);
    this._insertParsed(locator, nodes);
  }

  /// Pastes the content of a node at a specific locator
  async _pasteContentAt(pastecontent: HTMLDivElement, insertlocator: domlevel.Locator) {
    using undolock = this.getUndoLock();
    void undolock;

    if (debugFlags.rte)
      console.log('[rte] parseContentAt, raw', pastecontent.innerHTML);

    // If we're at the start of a block, don't pass inblock so the first pasted block will replace the current block
    const down = insertlocator.clone();
    const downres = down.scanBackward(this.getBody(), { whitespace: true });
    const atblockstart = ['innerblock', 'outerblock'].includes(downres.type);

    if (debugFlags.rte)
      console.log('[rte] paste at block start: ', atblockstart ? 'yes' : 'no', downres, richdebug.getStructuredOuterHTML(this.getBody(), { down: down, insertlocator: insertlocator }));

    // Never trust the previews of pasted embedded objects, have the server render them again
    rtesupport.replaceEmbeddedObjectsWithPlaceholders(pastecontent);

    const cleanupper = new PasteCleanup;
    const res = cleanupper.applyCleanup(pastecontent);

    if (debugFlags.rte)
      console.log('[rte] parseContentAt, cleaned', pastecontent.innerHTML);

    const preexistingstylenodes = this.qSA("style");

    const locator = this.insertContainerContents(insertlocator, pastecontent, { externalcontent: true, breakafter: res.breakafter });

    // Set cursor after the pasted stuff
    this.setCursorAtLocator(locator);
    this.stateHasChanged();

    void this.handlePasteDone(preexistingstylenodes);
    await this._renderPastedEmbeddedObjects();

    this._reprocessEmbeddedAutoElements();
  }

  /** Creates a textstyle-record from a node
      Update: adds whitelisted attributes to the record
  */
  getTextStyleRecordFromNode(curnode: HTMLElement): TextStyleRecord | null {
    if (curnode.nodeName.toLowerCase() === 'span')
      return null;

    let rec = super.getTextStyleRecordFromNode(curnode);
    if (!rec)
      return null;

    const list = this.textstylewhitelistedattributes[rec.nodeName];
    if (list) {
      // Merge in the attributes from curnode
      rec = { ...rec, ...domlevel.getAttributes(curnode, list) };
    }

    return rec;
  }

  getImageStyleRecordFromNode(curnode: HTMLImageElement): Record<string, string> {
    //figure out the alignment. we prefer wh-rtd__img--floatleft/right, but accept legacy classes and float:left/right
    let node: Record<string, string> = {
      nodeName: "img",
      "class": "wh-rtd__img"
    };
    const align = curnode.align ? curnode.align.toLowerCase() : "";

    if (curnode.classList.contains("wh-rtd__img--uploading")) //don't lose this status during upload
      node["class"] += " wh-rtd__img--uploading";

    if (curnode.classList.contains("wh-rtd__img--floatleft") || curnode.classList.contains("-wh-rtd-floatleft") || curnode.classList.contains("wh-rtd-floatleft") || align === "left")
      node["class"] += " wh-rtd__img--floatleft";
    else if (curnode.classList.contains("wh-rtd__img--floatright") || curnode.classList.contains("-wh-rtd-floatright") || curnode.classList.contains("wh-rtd-floatright") || align === "right")
      node["class"] += " wh-rtd__img--floatright";

    node = { ...node, ...domlevel.getAttributes(curnode, ['width', 'height', 'alt', 'src']) };

    return node;
  }

  isNodeTextStyleMatch(node: HTMLElement, textstyle: TextStyleRecord | null) {
    const nodestyle = this.getTextStyleRecordFromNode(node);
    if (!nodestyle || !textstyle || nodestyle.nodeName !== textstyle.nodeName)
      return false;

    const list = this.textstylewhitelistedattributes[nodestyle.nodeName];
    if (list) {
      for (const attrname of list) {
        if (nodestyle[attrname] !== textstyle[attrname])
          return false;
      }
    }

    return true;
  }

  createTextStyleNode(textstyle: Record<string, string>) {
    const node = textstyle.nodeName === "a-href" ? "a" : textstyle.nodeName;

    const stylenode = document.createElement(node);

    // Remove nodeName from textstyle
    const copy = { ...textstyle };
    delete copy.nodeName;

    domlevel.setAttributes(stylenode, copy);

    return stylenode;
  }

  insertTextStyleNode(locator: domlevel.Locator, textstyle: TextStyleRecord, preservelocators: PreservedLocators) {
    const stylenode = this.createTextStyleNode(textstyle);
    locator.insertNode(stylenode, preservelocators);
    return new domlevel.Locator(stylenode);
  }

  insertInlineFormattedNode(locator: domlevel.Locator, node: Node, formatting: TextFormattingState, preservelocators: PreservedLocators) {
    // Go to leaf node. FIXME: detect and do not descend into img/other stuff
    locator.descendToLeafNode(this.getBody());

    // Get path from the block level to the locator
    const block = this.getBlockAtNode(locator.getNearestNode());
    const path = locator.getPathFromAncestor(block.contentnode);

    // FIXME: take allowed styles in current block node into account!

    // Walk through styles in order, only handle those that are mentioned in formatting.textstyles
    let i;
    for (i = 0; i < this.textstyletags.length; ++i) {
      const textstyletag = this.textstyletags[i];
      if (!formatting.hasTextStyle(textstyletag))
        continue;

      // FIXME: support for SPAN with custom formatting

      // See if the current path element has the correct tag
      const curelt = path.length && path[0];
      if (!curelt || !this.isNodeTextStyleMatch(curelt as HTMLElement, formatting.getTextStyleByNodeName(textstyletag)))
        break;

      // Yes, see next element in path
      path.splice(0, 1);
    }

    if (path.length || !locator.parentIsElementOrFragmentNode()) {
      const breaknode = (path.length ? path[0].parentNode : locator.element.parentNode) as Node;

      locator.ascend(breaknode, true);

      if (locator.element !== breaknode) {
        // Got an element in our path we do not want in the final style
        // Calculate until which element (how deep) we need to split, then do the split
        const parts = domlevel.splitDom(breaknode, [{ locator: locator, toward: 'start' }], preservelocators);

        locator = parts[0].end.clone();
      }
    }


    // Create the missing textstyle tags
    for (; i < this.textstyletags.length; ++i) {
      const textstyletag = this.textstyletags[i];
      if (!formatting.hasTextStyle(textstyletag))
        continue;

      const textstyle = formatting.getTextStyleByNodeName(textstyletag) as TextStyleRecord; //hasTextStyle told us it exists
      locator = this.insertTextStyleNode(locator, textstyle, preservelocators);
    }

    // Insert the new element (first make sure the locator's parent element is an element)
    if (!locator.parentIsElementOrFragmentNode())
      locator.ascend(locator.element.parentNode as Node, false);

    locator.insertNode(node, preservelocators);
    const next = locator.clone();
    ++next.offset;

    const res =
    {
      node: node,
      inserted: locator,
      after: next
    };
    return res;
  }

  DelayedSurroundSelection(elementinfo: SurroundElementInfo) {
    const pos = this.textstyletags.indexOf(elementinfo.element);
    if (pos)
      elementinfo.subtags = this.textstyletags.slice(pos + 1);

    super.DelayedSurroundSelection(elementinfo);
  }

  /** Describes the first ancestor blocknode of a block. If no block is found, the block section node is returned
      in all values.
      @param node - Block node (or child thereof)
      @returns
      \@cell return.blockstyle Determined style of the block node
      \@cell return.node Block top node (p/h1..h6/ol/ul)
      \@cell return.contentnode Block content node (li if node is the li node of a list or inside of it, otherwise equal to the block top node)
      \@cell return.blockparent Parent of the block node
      \@cell return.blockroot Root ancestor of the blocks (body, td, th or content body)
  */
  getBlockAtNode(node: Node): BlockInfo {
    const res = super.getBlockAtNode(node);
    if (res.blockparent !== res.node)
      res.blockstyle = this.structure.getBlockStyleByTag((res.node as HTMLElement).className.split(' ')[0]);
    else
      res.blockstyle = null;

    return res;
  }

  /** Returns all the blocks in a range
      @param range -
      @returns
      \@cell type 'block'/'range'
      \@cell range
      \@cell block
  */
  getBlocksInRange(inrange: Range, withinnerlists: boolean): BlockOrRange[] {
    const range = inrange.clone();

    /* minimize the range, so we're inside a block (when outside a block, the following code
       range moving can go into embedded objects) */
    range.descendToLeafNodes(this.getBody());

    // Move range to include the whole block (including sublists)
    range.start.moveToPreviousBlockBoundary(this.getBody(), true);

    // If end is placed before all visible content in a block, need to place it before the its block (but after range.start!)
    if (range.end.movePastLastVisible(this.getBody()).type === 'outerblock') {
      // When <p>...</p><p>(*end*), place the end in the previous block
      range.end.ascend(this.getBody(), false);
      // Now: <p>...</p>(*end*)<p> or <body>(*end*)<p>
      // Make sure no content is left between the left block and the end locator
      range.end.moveToPreviousBlockBoundary(this.getBody(), false);
      // And keep the range valid
      if (range.end.compare(range.start) < 0)
        range.end.assign(range.start);
    } else {
      range.end.moveToNextBlockBoundary(this.getBody(), !withinnerlists);
    }

    const blocknodes: HTMLElement[] = [];

    // FIXME: use something to limit maxancestor to nearest <body><td><th>

    const elts = range.querySelectorAll('*') as HTMLElement[];
    for (const elt of elts) {
      if (!elt.isContentEditable || !domlevel.isNodeBlockElement(elt))
        continue;
      blocknodes.push(elt);
    }

    const blocks: BlockOrRange[] = [];
    for (const blocknode of blocknodes) {
      const block = this.getBlockAtNode(blocknode);
      if (block.islist && block.contentnode === block.node)
        continue;

      blocks.push({ type: 'block', block: block });
    }

    if (range.start.element === range.end.element) {
      const block = this.getBlockAtNode(range.start.element);
      if (block.contentnode === block.blockparent) { // Non-block enclosed text
        if (blocknodes.length === 0) {
          blocks.push({ type: 'range', range: range });
        } else {
          const startrange = range.clone();
          startrange.end.assign(startrange.start);
          startrange.end.moveToNextBlockBoundary(this.getBody(), false);

          if (!startrange.isCollapsed())
            blocks.unshift({ type: 'range', range: startrange });

          const endrange = range.clone();
          endrange.start.assign(startrange.start);
          endrange.start.moveToPreviousBlockBoundary(this.getBody(), false);

          if (!endrange.isCollapsed())
            blocks.push({ type: 'range', range: endrange });
        }
      } else
        blocks.push({ type: 'block', block: block });
    }

    return blocks;
  }

  getFormattingStateForRange(range: Range) {
    const state = super.getFormattingStateForRange(range);

    // Preinit added fields
    state.blockstyle = null;
    const limited = { textstyles: this.textstyletags.slice().concat("img") };
    state.limited = limited;

    // Gather all the blockstyles in range
    const blockranges = this.getBlocksInRange(range, false);
    const blockstyles: BlockStyle[] = [], blockstyletags: string[] = [];

    for (const blockrange of blockranges) {
      const blockstyle = blockrange.block?.blockstyle;
      if (blockrange.type !== 'block' || !blockstyle)
        continue;

      if (!blockstyletags.includes(blockstyle.tag)) {
        blockstyles.push(blockstyle);
        blockstyletags.push(blockstyle.tag);
      }
    }

    if (blockstyles.length) {
      // Gather the textstyles that are available for all block types
      for (const blockstyle of blockstyles) {
        if (blockstyle.istable) // tables don't have textstyles
          continue;

        const newtextstyles = [];
        const btextstyles = getAllowedTextStyles(blockstyle);
        for (let a = 0; a < btextstyles.length; ++a)
          if (limited.textstyles.includes(btextstyles[a])) {
            newtextstyles.push(btextstyles[a]);
          }
        limited.textstyles = newtextstyles;
      }

      state.blockstyle = blockstyles.length > 1 ? null : blockstyles[0];
    } else
      state.blockstyle = this.structure.defaultblockstyle;

    // Also apply the selections to the actionstates
    for (const styletag of this.textstyletags) {
      if (state.actionstate[styletag] && (!limited.textstyles.includes(styletag) || state.isblockwidget))
        state.actionstate[styletag].available = false;
    }

    // Enable list toggles only when corresponding list style is available
    const stylelisttypes: string[] = [];
    this.structure.blockstyles.forEach(item => { stylelisttypes.push(item.listtype); });

    if (!stylelisttypes.includes('unordered') || state.isblockwidget)
      state.actionstate.ul.available = false;
    if (!stylelisttypes.includes('ordered') || state.isblockwidget)
      state.actionstate.ol.available = false;
    if (!limited.textstyles.includes("img") || state.isblockwidget)
      state.actionstate.img.available = false;

    return state;
  }

  exitTextStyles(locator: domlevel.Locator) {
    locator = locator.clone();
    const nearestnode: Node = locator.getNearestNode();
    const block = this.getBlockAtNode(nearestnode);
    if (block.contentnode !== nearestnode)
      locator.ascend(block.contentnode, true);
    return locator;
  }

  _insertParsed(locator: domlevel.Locator, nodes: ParsedItem[], inblock?: boolean, inlist?: boolean, intable?: boolean, preservelocators: PreservedLocators = []): domlevel.Locator {
    preservelocators = preservelocators || [];
    for (const line of explainIntoLines(nodes)) {
      if (line.block) {
        // Exit any textstyles
        locator.assign(this.exitTextStyles(locator));

        const node = line.block;
        switch (node.type) {
          case 'block':
            {
              if (inblock && node.temporary) {
                locator = this._insertParsed(locator, node.nodes, inblock, inlist, intable, preservelocators);
                if (node.forcevisible)
                  this.requireVisibleContentInBlockAfterLocator(locator, [locator, ...(preservelocators || [])]);
              } else {
                // Insert block node (allow li inserts)
                const res = this.insertBlockNode(locator, node.style, true, preservelocators);

                locator = this._insertParsed(res.contentlocator, node.nodes, true, false, intable, preservelocators);

                if (node.forcevisible)
                  this.requireVisibleContentInBlockAfterLocator(locator, [locator, ...(preservelocators || [])]);
                else if (!domlevel.hasNodeVisibleContent(res.node)) {
                  domlevel.Locator.newPointingTo(res.node).removeNode([res.contentlocator, locator, ...(preservelocators || [])]);
                }
              }
            } break;
          case 'embeddedobject':
            {
              const embobjnode = this._createEmbeddedObjectNode(node);
              locator = this._insertEmbeddedObjectNode(locator, embobjnode, preservelocators).afternodelocator;
              break;
            }
          case 'table':
            {
              if (intable || inblock || inlist) { //squash the unexpected table
                for (const rownode of node.nodes) {
                  for (const cellitemnode of rownode.nodes) {
                    locator = this._insertParsed(locator, cellitemnode.nodes, inblock, inlist, intable, preservelocators);
                  }
                }
              } else {
                const tablenode = this._createTableNode(node);
                locator = this._insertTableNode(locator, tablenode, preservelocators).afternodelocator;
                this.initializeTableEditor(tablenode);
              }
              break;
            }
          case 'list':
            {
              if (!node.nodes.length)
                continue;

              if (inlist && node.temporary && node.nodes.length === 1) {
                locator = this._insertParsed(locator, node.nodes[0].nodes, inblock, inlist, intable, preservelocators);
                continue;
              }

              const res = this.insertBlockNode(locator, node.style, false, preservelocators);
              for (const item of node.nodes) {
                const newli = document.createElement('li');
                res.contentlocator.insertNode(newli, preservelocators);
                ++res.contentlocator.offset;

                locator = new domlevel.Locator(newli);
                locator = this._insertParsed(locator, item.nodes, true, true, intable, preservelocators);

                this.requireVisibleContentInBlockAfterLocator(locator, [locator]);
              }

              if (res.node.childNodes.length === 0) {
                locator = domlevel.Locator.newPointingTo(res.node);
                locator.removeNode(preservelocators);
              } else
                locator = domlevel.Locator.newPointingAfter(res.node);
            } break;
          case 'br':
            {
              const formatting = new TextFormattingState();
              const newnode = document.createElement("br");
              formatting.textstyles = [];
              locator = this.insertInlineFormattedNode(locator, newnode, formatting, preservelocators).after;
            } break;
        }
      } else {
        for (const node of fixIntralineSpaves(line.inline)) {
          switch (node.type) {
            case 'text':
              {
                const formatting = new TextFormattingState();
                formatting.textstyles = node.textstyles;

                const textnode = document.createTextNode(node.value);
                locator = this.insertInlineFormattedNode(locator, textnode, formatting, preservelocators).after;
              } break;

            case "img":
              {
                const newnode = this.createTextStyleNode(node.value);
                const formatting = new TextFormattingState();
                formatting.textstyles = node.textstyles;
                locator = this.insertInlineFormattedNode(locator, newnode, formatting, preservelocators).after;
              } break;

            case 'embeddedobject':
              {
                locator.assign(this.exitTextStyles(locator));

                const embobjnode = this._createEmbeddedObjectNode(node);
                locator = this._insertEmbeddedObjectNode(locator, embobjnode, preservelocators).afternodelocator;
                break;
              }

            default:
              {
                console.error("Unexpected nodetype '" + node.type + "'", node);
                break;
              }
          }
        }
      }
    }
    return locator;
  }

  /** @param locator -
      @param node - Container whose contents will be parsed and inserted
      @param options -
      \@cell options.externalcontent External content (remove trailing br, empty paragraphs)
      \@cell options.inblock
      \@cell options.breakafter Add a new (default) paragraph after the inserted content (ADDME list?)
      @returns Locator pointing to node just after inserted content
  */
  insertContainerContents(locator: domlevel.Locator, node: Node, options: InsertContainerOptions, preservelocators: PreservedLocators = []) {
    preservelocators = preservelocators || [];

    locator = locator.clone();
    const block = this.getBlockAtNode(locator.getNearestNode());
    const inlist = block.islist;

    let breakblock = false;
    if (options.inblock === undefined) {
      const downres = locator.clone().scanBackward(this.getBody(), { whitespace: true });
      if (downres.type === 'outerblock') {
        options.inblock = block.islist;
        breakblock = true;
      } else
        options.inblock = true;
    }

    // When pasting inside a block, overwrite the first blockstyle of the parsed contents, so the textstyle correction algorithm
    // in the parser will evict disallowed styles
    const initialblockstyle = options.inblock && block && block.blockstyle || null;
    let parsed = this.parser.parseContainerContents(node, { ...options, initialblockstyle });

    /* Content without a block of its own (plain text, inline elements) must not replace the block at whose start it's
       inserted with a block of the default style. Parse it again with the style of that block, as the block style decides
       which text styles are kept. An empty block is still replaced (by a block of its own style), otherwise the content
       is inserted into the block, like we do further on in a block. The locator can also be outside the block (directly
       before it), when the block that was there has been removed as a whole */
    if (breakblock && !block.islist && block.blockstyle && block.contentnode.contains(locator.element) && parsed.length === 1 && parsed[0].type === "block" && parsed[0].surrogate) {
      const upres = locator.clone().scanForward(this.getBody(), { whitespace: true });
      const blockisempty = upres.type === "br" && upres.bogussegmentbreak;
      if (!blockisempty) {
        breakblock = false;
        options.inblock = true;
      }
      parsed = this.parser.parseContainerContents(node, { ...options, initialblockstyle: block.blockstyle });
    }

    if (debugFlags.rte)
      console.log('[rte] parsed container contents', parsed, { breakblock });

    if (breakblock) {
      const upres = locator.clone().scanForward(this.getBody(), { whitespace: true });
      let blockisempty = false;
      if (upres.type === "br" && upres.bogussegmentbreak) {
        const downres = locator.clone().scanBackward(this.getBody(), { whitespace: true });
        if (downres.type === "outerblock")
          blockisempty = true;
      }

      if (blockisempty && parsed.length) {
        if (!block.islist) {
          // paragraph is empty, just delete it
          locator = domlevel.Locator.newPointingTo(block.contentnode);
          locator.removeNode(preservelocators);
        }
      } else {
        // break block at insert position into two, append at the end of the first part
        if (block.contentnode !== block.blockroot) {
          const down = locator.clone();
          down.scanBackward(this.getBody(), { whitespace: true });

          const splitres = domlevel.splitDom(block.blockparent, [{ locator: down, toward: 'start', preservetoward: 'end' }], []);
          locator = splitres[0].end;
        }
      }
    }

    if (debugFlags["rte-icc"]) {
      console.log('parsed (pre clean) ', options.externalcontent);
      this.parser.showParsed(parsed, 1);
    }

    if (options.externalcontent)
      this.parser.cleanupParsedExternalContent(parsed);

    // If the copied selection contains a trailing segment break, make sure a segment break is inserted only
    // if the insert locator doesn't point to a segment break (ignoring whitespace).
    if (options.breakafter) {
      const upres = locator.clone().scanForward(this.getBody(), { whitespace: true });
      if (upres.type === "node" || upres.type === "char")
        parsed.push({ type: 'block', style: this.structure.defaultblockstyle, nodes: [] });
    }

    if (debugFlags["rte-icc"]) {
      console.log('parsed (' + (options.externalcontent ? 'post' : 'no') + ' clean)');
      this.parser.showParsed(parsed, 1);
      console.log('pre insertParsed: ', richdebug.getStructuredOuterHTML(this.getBody(), { locator: locator }));
    }

    let res = this._insertParsed(locator, parsed, options.inblock, inlist, options.isintable, preservelocators);
    if (debugFlags["rte-icc"])
      console.log('post insert: ', richdebug.getStructuredOuterHTML(this.getBody(), { locator, res: res }));

    // Combine text nodes around parsed stuff
    locator = this.combineAtLocator(this.getBody(), locator, true, [], [res, ...preservelocators]);
    res = this.combineAtLocator(this.getBody(), res, true, [], [locator, ...preservelocators]);
    if (debugFlags["rte-icc"])
      console.log('post combine: ', richdebug.getStructuredOuterHTML(this.getBody(), { locator, res }));

    if (debugFlags["rte-icc"])
      console.log('ICC postinsert, html: ', richdebug.getStructuredOuterHTML(this.getBody(), { locator: locator, res: res }));
    const range = new Range(res, res);
    this.checkDomStructure(range, [locator, res, ...(preservelocators || [])]);
    if (debugFlags["rte-icc"])
      console.log('ICC postcheck, html: ', richdebug.getStructuredOuterHTML(this.getBody(), { locator: locator, res: res }));

    domlevel.cleanupBogusBreaks(range.getAncestorElement() as HTMLElement, [locator, res, ...(preservelocators || [])]);

    return res;
  }

  setContentsHTML(text: string, options?: { raw?: boolean }) {
    if (options && options.raw)
      return super.setContentsHTML(text);

    super.setContentsHTML('');

    const content = document.createElement('div');
    content.innerHTML = text;

    const insertlocator = new domlevel.Locator(this.getBody());

    this.insertContainerContents(insertlocator, content, { externalcontent: true });

    const cursorpos = new domlevel.Locator(this.getBody());
    this.setCursorAtLocator(cursorpos);
    this.stateHasChanged();

    this._reprocessEmbeddedAutoElements();
  }

  createBlockStyleElement(blockstyle: BlockStyle, noli?: boolean) {
    const newel = document.createElement(blockstyle.def.containertag);
    newel.className = blockstyle.classname;
    let subnode = newel;
    if (!noli && ['ul', 'ol'].includes(blockstyle.def.containertag.toLowerCase())) {
      subnode = document.createElement('li');
      newel.appendChild(subnode);
    }

    const res =
    {
      node: newel,
      insertnode: subnode
    };
    return res;
  }

  _toggleBulletedList() {
    this.toggleList(this.structure.defaultunorderedliststyle);
  }

  _toggleNumberedList() {
    this.toggleList(this.structure.defaultorderedliststyle);
  }

  toggleList(liststyle: BlockStyle | null) {
    this.setSelectionBlockStyle(liststyle, false);
  }

  /** Changes the block style of a single list. Removes all nodes between the range ancestor element and the ancestor param.
      Very crude function, but it does the trick.
  */
  changeRangeBlockStyle(range: Range, ancestor: Node, newblockstyle: BlockStyle, preservelocators: PreservedLocators) {
    if (!ancestor.contains(range.getAncestorElement()))
      throw new Error("Ancestor not parent of range in changeRangeBlockStyle");
    if (range.start.element !== range.end.element)
      throw new Error("Simple range required in changeRangeBlockStyle");

    const parts = domlevel.splitDom(ancestor,
      [
        { locator: range.start, toward: 'start', preservetoward: 'end' },
        { locator: range.end, toward: 'end', preservetoward: 'start' }
      ], preservelocators.concat(range));

    // Wrap the range in the new block node
    const elt = this.createBlockStyleElement(newblockstyle, true).node;
    domlevel.wrapSimpleRangeInNewNode(range, elt, preservelocators.concat(parts).concat(range));

    // For lists, wrap the content in a <li> too
    if (newblockstyle.islist) {
      const newli = document.createElement('li');
      domlevel.wrapSimpleRangeInNewNode(Range.fromNodeInner(elt), newli, preservelocators.concat(parts).concat(range));
    }

    // Extract the new block node, place it in a div
    const rewritecontentnode = document.createElement('div');
    domlevel.wrapSimpleRangeInNewNode(Range.fromNodeOuter(elt), rewritecontentnode, preservelocators.concat(parts).concat(range));

    // Remove the node, save the position in the insertlocator
    const insertlocator = parts[1].start;
    domlevel.removeSimpleRange(parts[1], preservelocators.concat([insertlocator]));

    // Insert the contents of the <div>
    this.insertContainerContents(insertlocator, rewritecontentnode, { inblock: false }, preservelocators);

    range.start.assign(insertlocator);
    range.end.assign(parts[1].end);

    // Combine lists if possible
    this.combineAtLocator(ancestor, range.start, false, [], preservelocators.concat([range]));
    this.combineAtLocator(ancestor, range.end, true, [], preservelocators.concat([range]));

    return range;
  }

  /** Changes the blockstyle of the selection.
      @param newblockstyle -
      @param forced - If not forced, and all selected blocks are of the same list style as the new blockstyle, everything
         is changed to the default blockstyle.
  */
  setSelectionBlockStyle(newblockstyle: BlockStyle | string | null, forced?: boolean) {
    using undolock = this.getUndoLock();
    void undolock;

    let blockstyle = newblockstyle;
    if (typeof blockstyle === "string")
      blockstyle = this.structure.getBlockStyleByTag(blockstyle);
    if (!blockstyle)
      throw new Error(`Invalid blockstyle '${String(newblockstyle)}'`);

    const range = this.getSelectionRange();
    const blockranges = this.getBlocksInRange(range, !blockstyle.islist);

    // If all the selected blockranges are the same list style, and we are selecting a non-forced list style, we revert
    // to the default block style
    if (!forced && blockstyle.islist) {
      let allmatch = true;
      for (const blockrange of blockranges)
        if (blockrange.type !== 'block' || blockrange.block?.blockstyle?.tag !== blockstyle.tag) {
          allmatch = false;
          break;
        }
      if (allmatch)
        blockstyle = this.structure.defaultblockstyle;
    }

    // Process backward, so we won't have problems with <li> 1 <ol> <li> 2, where converting 1 will break the info of 2
    for (let i = blockranges.length - 1; i >= 0; --i) {
      const blockrange = blockranges[i];

      let ancestor: Node, localrange: Range;
      if (blockrange.type === 'range') {
        ancestor = blockrange.range.getAncestorElement();
        localrange = blockrange.range;
      } else { // block.type === 'block'
        // Table part or no change needed?
        if (!blockrange.block.blockstyle || blockrange.block.blockstyle.istable || blockrange.block.blockstyle.tag === blockstyle.tag)
          continue;

        ancestor = blockrange.block.islist && blockstyle.islist ? blockrange.block.blockparent : blockrange.block.blockroot;
        localrange = Range.fromNodeInner(blockrange.block.contentnode);
      }

      const resultres = this.changeRangeBlockStyle(localrange, ancestor, blockstyle, [range]);
      if (i === blockranges.length - 1)
        range.end.assign(resultres.end);
      range.start.assign(resultres.start);
    }

    this.selectRange(range);

    this.stateHasChanged();
    return true;
  }

  refilterContent(externalcontent: boolean) {
    const body = this.getBody();

    const oldcontent = document.createElement('div');

    // Use wrap instead of moving firstChild, firefox likes to invent <br>s when moving firstChild's
    domlevel.wrapSimpleRangeInNewNode(Range.fromNodeInner(body), oldcontent, []);
    body.removeChild(oldcontent);

    const insertlocator = new domlevel.Locator(body);

    this.insertContainerContents(insertlocator, oldcontent, { externalcontent: externalcontent });

    // Make sure selection is placed at start of content
    const range = new Range(insertlocator, insertlocator);
    range.normalize(body);
    this.selectRange(range);

    this.stateHasChanged();
    this._reprocessEmbeddedAutoElements();
  }

  setCellStyle(cell: HTMLElement, newstyle: string) {
    cell.className = "wh-rtd__tablecell" + (newstyle ? " " + newstyle : "");
  }
  setSelectionCellStyle(newstyle: string) {
    const range = this.getSelectionRange();
    const tablecells = range.querySelectorAll("tr,td") as HTMLElement[]; //FIXME filter embedded tr/tds (eg preview objects)
    const parent = range.getAncestorElement().closest<HTMLElement>("tr,td");

    for (const applyto of [parent, ...tablecells])
      if (applyto)
        this.setCellStyle(applyto, newstyle);
  }

  // ---------------------------------------------------------------------------
  //
  // Modification handlers
  //

  executeHardEnter(): boolean {
    // the selection may not have been constrained yet (eg. when it wasn't made with the mouse or keyboard), and removing a range that ends inside a table breaks that table
    const range = this._constrainRangeCrossTDSelections(this.getSelectionRange()).range;
    return this._executeHardEnterOnRange(range);
  }

  _executeHardEnterOnRange(range: Range): boolean {
    using undolock = this.getUndoLock();
    void undolock;
    if (debugFlags["rte-hardenter"])
      console.log('hard enter start:', richdebug.getStructuredOuterHTML(this.getBody(), { range: range }));

    this.checkDomStructure(range);

    // Determine the blocks the selection starts & ends in
    const startblock = this.getBlockAtNode(range.start.element);
    const endblock = this.getBlockAtNode(range.end.element);

    if (debugFlags["rte-hardenter"])
      console.log('hard pre:', richdebug.getStructuredOuterHTML(this.getBody(), { range: range, startblock: startblock, endblock: endblock }));

    // Expand selection to first/last visible, sres and eres contain the type of content next to the range
    const sres = range.start.movePastLastVisible(startblock.contentnode);
    let eres = range.end.moveToFirstVisible(endblock.contentnode);

    // Is the selection from block start/until the block end?
    const selectfromblockstart = sres.type === "outerblock";
    let selecteduntilblockend = eres.type === 'outerblock';

    // See if the end selection hits the end <br> of a block, if so include it in the range
    if (eres.type === 'br') {
      const brrange = this.pointsToLastBlockBR(range.end);
      if (brrange) {
        range.end.assign(brrange.end);
        selecteduntilblockend = true;
      } else {
        ++range.end.offset;
        eres = range.end.moveToFirstVisible(endblock.contentnode);
      }
    }

    // now, the range contains the entire content to remove, sres and eres contain info about what is net to the range

    if (debugFlags["rte-hardenter"]) {
      console.log(sres, eres);
      console.log('hard outscan:', richdebug.getStructuredOuterHTML(this.getBody(), { range: range }));
    }

    // Are we removing from the start of a block? If so, we insert a block node that should follow the previous block
    // and then remove the range

    // Place where we need to insert the new block
    let blockinsertlocator: domlevel.Locator;

    // block we use as reference to get the style of the block to insert
    let reference_block: BlockInfo | null = startblock;

    let insert_li = startblock.islist;
    let perform_split = !selectfromblockstart;

    // Merge the following content into the new block (adopting its style)
    let merge_with_new_block = !selectfromblockstart;

    // when a whole <li> is selected, split the list and insert a normal paragraph
    if (startblock.islist && selectfromblockstart && selecteduntilblockend) {
      // split the list until the parent of the ol/ul, insert a normal block (default style)
      // and merge the end of the remaining list node into the new block (eliminating it)
      perform_split = true;
      insert_li = false;
      reference_block = null;
      merge_with_new_block = true;
    }

    if (!perform_split) {
      // insert a new block before the currently selected block
      //we only get here if sres.type === "outerblock", so sres.data is the block element
      const blocknode = sres.data as Element;
      const prevblock = sres.type === "outerblock" && blocknode.previousElementSibling;
      if (prevblock)
        reference_block = this.getBlockAtNode(prevblock);

      blockinsertlocator = domlevel.Locator.newPointingTo(blocknode);
    } else {
      // split the currently selected block
      let splitroot = startblock.blockparent;
      if (insert_li)
        splitroot = startblock.node; // Just need to add a li, split until the <ol>/<ul>

      // Break the current block on the start of the range
      const parts = domlevel.splitDom(splitroot, [{ locator: range.start, toward: 'start' }], [range]);
      blockinsertlocator = parts[1].start;
    }

    // insert the new block
    let newblockcontent: domlevel.Locator;
    if (insert_li) {
      const newli = document.createElement('li');
      blockinsertlocator.insertNode(newli, [range]);
      newblockcontent = new domlevel.Locator(newli);
    } else {
      // Determine the style of the block to insert
      const newstyle = (reference_block && reference_block?.blockstyle?.nextblockstyle) || this.structure.defaultblockstyle;
      newblockcontent = this.insertBlockNode(blockinsertlocator, newstyle, true, [range]).contentlocator;
    }

    if (debugFlags["rte-hardenter"])
      console.log('post-insert:', richdebug.getStructuredOuterHTML(this.getBody(), { range: range, newblockcontent }));

    if (merge_with_new_block)
      range.start = newblockcontent;
    else {
      // Add a br in the new block so it stays visible
      this.requireVisibleContentInBlockAfterLocator(newblockcontent, [range]);
    }

    if (debugFlags["rte-hardenter"])
      console.log('pre remove:', richdebug.getStructuredOuterHTML(this.getBody(), { range }));

    // range now contains the range from the start of the newly inserted block until the end of the removed content. Remove the range
    let loc = this._removeRangeAndStitch(range, null, { normalize: false });

    if (debugFlags["rte-hardenter"])
      console.log('after remove:', richdebug.getStructuredOuterHTML(this.getBody(), { range }));


    const block = this.getBlockAtNode(loc.element);
    if (block.contentnode)
      this.requireVisibleContentInBlockAfterLocator(new domlevel.Locator(block.contentnode), null);

    // If the first character after the new locator is whitespace, rewrite that
    loc = this._correctWhitespaceAroundLocator(loc);
    this.setCursorAtLocator(loc);
    this.stateHasChanged();
    return false;
  }

  /// Returns whether a block node has any visible content (other than a <br> that forces a visible empty line)
  _isEmptyBlock(node: Node) {
    let locator = new domlevel.Locator(node);
    let res = locator.scanForward(node, { whitespace: true });
    if (res.type === "outerblock")
      return true;
    if (res.type === "br") { // got a br
      locator = domlevel.Locator.newPointingAfter(res.data);
      res = locator.scanForward(node, { whitespace: true });
      return res.type === "outerblock";
    }
    return false;
  }

  // Scans backward, skipping over embedded blocks
  _scanBackwardSkipEmbedded(ancestor: Node, locator: domlevel.Locator) {
    locator = locator.clone();
    for (; ;) {
      const bres = locator.scanBackward(this.getBody(), { whitespace: true, blocks: true });
      if (bres.type === "outerblock")
        return bres.data === ancestor ? null : locator;
      if (bres.type !== "node" || !bres.data.classList.contains("wh-rtd-embeddedobject")) {
        // don't return location after bogus segment break, that breaks positioning
        if (bres.type === "br" && bres.bogussegmentbreak)
          --locator.offset;
        return locator;
      }
      --locator.offset;
    }
  }

  // Scans forward, skipping over embedded blocks
  _scanForwardSkipEmbedded(ancestor: Node, locator: domlevel.Locator) {
    locator = locator.clone();
    for (; ;) {
      const fres = locator.scanForward(ancestor, { whitespace: true, blocks: true });
      if (fres.type === "outerblock")
        return fres.data === ancestor ? null : locator;
      if (fres.type !== "node" || !fres.data.classList.contains("wh-rtd-embeddedobject"))
        return locator;
      ++locator.offset;
    }
  }

  _executeDeleteByKey(forward: boolean): boolean {
    using undolock = this.getUndoLock();
    void undolock;
    let range = this.getSelectionRange();

    if (range.isCollapsed()) {
      // range is collapsed
      let block = this.getBlockAtNode(range.start.getNearestNode());
      if (this._isEmptyBlock(block.contentnode)) {
        // See if there is a legal position to place the cursor after deleting this
        let newpos: domlevel.Locator | null = null;
        if (!forward) // with backspace, try to go back first
          newpos = this._scanBackwardSkipEmbedded(block.blockroot, range.start);
        if (!newpos)
          newpos = this._scanForwardSkipEmbedded(block.blockroot, domlevel.Locator.newPointingAfter(block.contentnode));
        if (!newpos && forward)
          newpos = this._scanBackwardSkipEmbedded(block.blockroot, range.start);
        if (!newpos) // no legal position to place our cursor after deleting?
          return true;

        let locator = domlevel.Locator.newPointingTo(block.contentnode);
        locator.removeNode([newpos]);
        if (block.islist) { // last li?
          const innerloc = new domlevel.Locator(block.node, 0);
          if (innerloc.moveToNextBlockBoundary(this.getBody(), false).type === "outerblock") {
            locator = domlevel.Locator.newPointingTo(block.node);
            locator.removeNode([newpos]);
          }
        }

        // checkDomStructure doesn't select the range it's given. Without selecting the new position, the browser leaves the cursor where the removed block was, possibly directly next to an embedded object
        const newrange = Range.fromLocator(newpos);
        this.checkDomStructure(newrange, []);
        this.selectRange(newrange);
        return true;
      }

      // Disallow deleting tables, embedded blocks and captions
      const checkblock = (node: Node) => {
        if ((node as Element).matches("div,table,caption"))
          return false;
        return true;
      };

      const newpos = range.end.clone();
      if (forward) {
        const moveres = newpos.moveRight(this.getBody(), { checkblock });
        if (moveres)
          range.end.assign(newpos);
        else
          return true;
      } else {
        const moveres = newpos.moveLeft(this.getBody(), { checkblock });
        if (moveres) {
          // See if the previous block is empty. If so, remove it.
          block = this.getBlockAtNode(newpos.getNearestNode());
          if (this._isEmptyBlock(block.contentnode)) {
            (block.contentnode as Element).remove();
            if (block.node !== block.contentnode && this._isEmptyBlock(block.node)) // removed last li in list node?
              (block.node as Element).remove();
            return true;
          }

          range.start.assign(newpos);
        } else
          return true;
      }
    }

    range = this._constrainRangeCrossTDSelections(range).range;

    const locator = this._removeRangeAndStitch(range, null);
    this.setCursorAtLocator(locator);
    return true;
  }

  areBothListRoots(left: Node, right: Node) {
    return ['ol', 'ul'].includes(left.nodeName.toLowerCase())
      && ['ol', 'ul'].includes(right.nodeName.toLowerCase());
  }

  combineAdjacentLists(ancestor: Node, locator: domlevel.Locator, preservelocators: PreservedLocators) {
    domlevel.combineWithPreviousNodesAtLocator(
      locator,
      ancestor,
      false,
      (left, right) => this.areBothListRoots(left, right),
      preservelocators);
  }

  addListLevel() {
    const range = this.getSelectionRange();
    using undolock = this.getUndoLock();
    void undolock;

    const filtered = lists.getLevelActionableListNodes(range, this.getBody()).addable;

    for (const node of filtered) {
      // Lists nodes returned as addable are inside a list, and have an li before them or a list before their list
      const oldlist = node.parentNode as HTMLElement;

      // If there's no previous li, the li should be moved into the last li of the previous list
      const move_into_prevlist = !node.previousSibling;
      const prev = (move_into_prevlist ? oldlist.previousSibling?.lastChild : node.previousSibling) ?? throwError("No list item to move the list item into");

      // Inv: prev is an LI node

      // Move the current li into the previous li, wrapped in a copy of the current parent list node

      // Clone the parent list node & the first list node, append it into prev
      const newlist = oldlist.cloneNode(false);
      new domlevel.Locator(prev, "end").insertNode(newlist);
      const ancestor = oldlist.parentNode as Node;

      // Clone the li and move its contents (we currently don't have a DOM move function to move range contents into a node)
      const newli = node.cloneNode(false);
      new domlevel.Locator(newlist, "end").insertNode(newli);

      // Move the contents of our node into the parent list, remove node, keep range ok
      let insertpos = new domlevel.Locator(newli);
      domlevel.combineNodes(insertpos, node, [range]);

      // If we have moved into another list, check if the old list is empty and if so, remove it
      if (move_into_prevlist && !oldlist.childNodes.length) {
        insertpos = domlevel.Locator.newPointingTo(oldlist);
        insertpos.removeNode([range]);
      }

      // If there was a list at the end of prev, merge it with the newly inserted list
      this.combineAdjacentLists(ancestor, insertpos, [range]);
    }

    this.selectRange(range);
    this.stateHasChanged();
  }

  removeListLevel() {
    const range = this.getSelectionRange();
    using undolock = this.getUndoLock();
    void undolock;
    const orgrange = range.clone();

    const filtered = lists.getLevelActionableListNodes(range, this.getBody()).removeable;

    for (const node of filtered) {
      // Make sure our li isn't empty
      this.requireVisibleContentInBlockAfterLocator(new domlevel.Locator(node, 0), [orgrange]);

      const block = this.getBlockAtNode(node);
      const parentblock = this.getBlockAtNode(block.blockparent);
      const parent = node.parentNode as Node;

      /*    Current:
            <ol>parentblock
              <li>rest1
                <ol>block
                  <li>node (here)
                    <ol>subnodes
                      <li>sub1
                  <li>rest2
              <li>rest3

            New:
            <ol>parentblock
              <li>rest1
              <li>node (here)
                <ol>block
                  <li>sub1
                  <li>rest2
              <li>rest3
      */
      const splitpoint = new domlevel.Locator(node);

      // Split the dom to separate the non-list contents of the parent li and the selected list item
      const parts = domlevel.splitDom(parentblock.node, [{ locator: splitpoint, toward: 'start' }], [orgrange]);

      /*    Now:
            <ol>parentblock
              <li>rest1
              boundary
              <li> <-- newli
                <-- insertlocator
                <ol>block
                  <li>node (here)
                    <ol>subnodes
                      <li>sub1
                  <li>rest2
              <li>rest3
      */
      // Move the contents of node into the new li
      const newli = parts[1].start.getPointedNode() as Node; /* Must succced, because our li node can't be empty */
      const insertlocator = new domlevel.Locator(newli, 0);

      const cres = domlevel.combineNodes(insertlocator, node, [orgrange]);
      const afterlocator = cres.afterlocator;


      /*    Now:
            <ol>parentblock
              <li>rest1
              boundary
              <li>node
                <ol>subnodes
                  <li>sub1
                <-- afterlocator
                <ol>#block.node
                  (node was here, is removed by combineNodes)
                  <li>rest2
              <li>rest3
      */

      // If the nodes before and after the afterlocator are both lists, combine them
      this.combineAdjacentLists(newli, afterlocator, [orgrange]);

      if (parent.parentNode && parent.childNodes.length === 0)
        domlevel.Locator.newPointingTo(parent).removeNode([orgrange]);

      this.requireVisibleContentInBlockAfterLocator(new domlevel.Locator(newli, 0), [orgrange]);
    }

    this.selectRange(orgrange);
    this.stateHasChanged();
  }

  // Correct dom structure after del & backspace (that may remove the first block node & just leave the body
  checkDomStructure(inrange?: Range | null, inpreservelocators?: PreservedLocators | null) {
    const restoreselection = !inrange;
    const range = inrange || this.getSelectionRange();
    const preservelocators: PreservedLocators = [range, ...(inpreservelocators || [])];

    // First, correct a missing br in the current block, if needed
    const block = this.getBlockAtNode(range.start.getNearestNode());
    let locator = new domlevel.Locator(block.contentnode);
    this.requireVisibleContentInBlockAfterLocator(locator, preservelocators);
    domlevel.cleanupBogusBreaks(range.getAncestorElement() as HTMLElement, preservelocators);

    // If the current block has lost its style, reset to default block style
    if (block.blockparent !== block.contentnode && !block.blockstyle && !domlevel.isEmbeddedObject(block.contentnode) && !block.isintable) {
      const localrange = Range.fromNodeInner(block.contentnode);
      this.changeRangeBlockStyle(localrange, block.blockparent, this.structure.defaultblockstyle, preservelocators.concat([range]));
    }

    // See if there is content at start of document not wrapped in block
    locator = new domlevel.Locator(this.getBody());
    const res = locator.scanForward(this.getBody(), { whitespace: true });

    // Yes, there is visible content.
    if (!['innerblock'].includes(res.type) && !(res.type === 'node' && domlevel.isEmbeddedObject(res.data))) {
      // Wrap everything until next block
      locator.moveToNextBlockBoundary(this.getBody(), false);

      // Make sure we handle something like bla<i><p>etc gracefully, can only move simple ranges
      const parts = domlevel.splitDom(this.getBody(), [{ locator: locator, toward: 'start' }], preservelocators);

      // Wrap range in block
      // FIXME the locators to preserve should probably be passed (as insertli: false, preservelocators), but that changes what this does
      const newblock = this.insertBlockNode(parts[1].start, this.structure.defaultblockstyle, true, []);
      domlevel.moveSimpleRangeTo(parts[0], newblock.contentlocator, preservelocators);
      this.requireVisibleContentInBlockAfterLocator(newblock.contentlocator, preservelocators);
    }

    // Do some combining for DOM niceness
    this.combineAtLocator(this.getBody(), range.start, false, [], preservelocators);
    // ADDME: might be funny
    // this.combineAtLocator(this.getBody(), range.end, true, [], preservelocators);

    if (restoreselection) {
      this.selectRange(range);
      this.stateHasChanged();
    }
  }

  //////////////////////////////////////
  //
  // Block components
  //

  _createEmbeddedObjectNode(data: RTEWidget) {
    return rtesupport.buildEmbeddedObjectNode(data, this.options);
  }

  insertEmbeddedObject(data: RTEWidget) {
    const range = this.getSelectionRange();
    using undolock = this.getUndoLock();
    void undolock;
    const rangeiscollapsed = range.isCollapsed();
    const locator = this.removeSelection();

    const node = this._createEmbeddedObjectNode(data);
    this._insertEmbeddedObjectNode(locator, node, []);

    if (rangeiscollapsed)
      this.setCursorAtLocator(locator);
    else
      this.selectNodeOuter(node);
    this.stateHasChanged();
    this._reprocessEmbeddedAutoElements();
  }

  updateEmbeddedObject(target: HTMLElement, data: RTEWidget) {
    // No undo, embedded object state is kept at server
    const range = this.getSelectionRange();
    using undolock = this.getUndoLock();
    void undolock;

    const locator = domlevel.Locator.newPointingTo(target);
    const node = this._createEmbeddedObjectNode(data);

    locator.replacePointedNode(node, [range]);

    this.selectRange(range);
    this.stateHasChanged();
    this._reprocessEmbeddedAutoElements();
  }
  /// Remove a node (eg. an embedded object or a table) as an undoable action, preserving the selection
  private removeNodeWithUndo(node: Node) {
    const range = this.getSelectionRange();
    using undolock = this.getUndoLock();
    void undolock;

    domlevel.Locator.newPointingTo(node).removeNode([range]);

    this.selectRange(range);
    this.stateHasChanged();
  }

  removeEmbeddedObject(node: HTMLElement) {
    this.removeNodeWithUndo(node);
  }

  _createTableNode(data: ParsedTable) {
    const node = document.createElement('table');
    node.className = data.style.classname + " wh-rtd__table";
    const tbody = document.createElement('tbody');

    if (data.caption)
      node.appendChild(<caption class="wh-rtd__tablecaption" contenteditable="false" inert>{data.caption.trim()}</caption>);

    if (data.colwidths) {
      const colgroup = document.createElement('colgroup');
      data.colwidths.forEach(width => {
        const col = document.createElement('col');
        if (width)
          col.style.width = width + 'px';
        colgroup.appendChild(col);
      });
      node.appendChild(colgroup);
    }

    const rowspans: number[] = [];
    data.nodes.forEach((rowitem, row) => {
      if (rowitem.type !== 'rowitem')
        throw new Error("Unexpected table rowitem node");

      const tr = document.createElement('tr');
      if (rowitem.height)
        tr.style.height = rowitem.height + "px";

      let col = 0;
      rowitem.nodes.forEach(cellitem => {
        if (rowitem.type !== 'rowitem')
          throw new Error("Unexpected table rowitem node");

        // Determine the current column based on rowspans
        while ((rowspans[col] || 0) > row)
          ++col;

        let cellnode = null;
        if ((col >= data.firstdatacell.col) === (row >= data.firstdatacell.row))
          cellnode = document.createElement("td");
        else {
          cellnode = document.createElement("th");
          cellnode.setAttribute("scope", col >= data.firstdatacell.col ? "col" : "row");
        }

        if (cellitem.colspan > 1)
          cellnode.colSpan = cellitem.colspan;
        if (cellitem.rowspan > 1)
          cellnode.rowSpan = cellitem.rowspan;
        cellnode.className = "wh-rtd__tablecell" + (cellitem.styletag ? " " + cellitem.styletag : "");
        cellnode.propWhRtdCellitem = cellitem;
        tr.appendChild(cellnode);


        for (let colitr = 0; colitr < cellitem.colspan; ++colitr)
          rowspans[col++] = row + cellitem.rowspan;
      });
      tbody.appendChild(tr);
    });

    node.appendChild(tbody);
    tableeditor.fixupScopeTRs(node);
    return node;
  }

  removeTable(node: HTMLTableElement) {
    this.removeNodeWithUndo(node);
  }

  requireBottomParagraph() {
    const body = this.getBody();
    const locator = new domlevel.Locator(body, "end");
    const res = locator.scanBackward(body, { whitespace: true });
    switch (res.type) {
      case "char":
      case "br": return; // got bottom text, all is ok
      case "node":
      case "innerblock": {
        const lname = res.data.nodeName.toLowerCase();
        if (lname !== "table" && !(res.data as Element).classList.contains("wh-rtd-embeddedobject"))
          return;

        using undolock = this.getUndoLock();
        void undolock;

        const loc = new domlevel.Locator(body, "end");
        const newblock = this.insertBlockNode(loc, this.structure.defaultblockstyle, false, []);
        this.requireVisibleContentInBlockAfterLocator(new domlevel.Locator(newblock.node));
        this.selectRange(Range.fromLocator(newblock.contentlocator));
      } break;
      default: {
        this.checkDomStructure();
      } break;

    }
  }

  //////////////////////////////////////////////////////
  //
  // Lists
  //
  getAvailableListActions(range: Range) {
    const listdata = lists.getLevelActionableListNodes(range, this.getBody());
    return {
      canincrease: listdata.addable.length !== 0,
      candecrease: listdata.removeable.length !== 0
    };
  }
}
