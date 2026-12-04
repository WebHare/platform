/// @ts-nocheck -- Bulk rename to enable TypeScript validation

import * as dompack from "@webhare/dompack";
import * as movable from 'dompack/browserfix/movable';
import type { DompackMoveEvent } from 'dompack/browserfix/movable';
import { throwError } from "@webhare/std";
import * as domlevel from "./domlevel";

type CellPos = { row: number; col: number };
type XY = { x: number; y: number };

declare global {
  interface HTMLTableElement {
    propWhTableEditor?: TableEditor | null;
  }
  interface HTMLTableCellElement {
    ///Absolute row and column of this cell, set by TableEditor.reset
    propWhPos?: CellPos;
  }
}

type Resizer = HTMLDivElement & {
  myTdNode: HTMLTableCellElement;
  propWhCol?: number;
  propWhRow?: number;
  __wh_oldstyle?: Record<string, string | number>;
};

export interface TableEditorOptions {
  /// Width of the resizer areas
  resizer_size: number;
  /// Width of the dragging placeholder
  placeholder_size: number;
  /// Whether columns can be resized
  resize_columns: boolean;
  /// Whether rows can be resized
  resize_rows: boolean;
  /// If columns and/or rows can be resized, whether the whole table can be resized as well
  resize_table: boolean;
  onStatechange?: (editor: TableEditor) => void;
  getUndoLock?: () => { close(): void } | null;
}

export interface InsertCellsOptions {
  /// Called with every new created table cell node
  newcell_callback?: (cell: HTMLTableCellElement) => void;
}

const activetables: TableEditor[] = [];

function getCellPos(td: HTMLTableCellElement): CellPos {
  return td.propWhPos ?? throwError("Cell is not positioned by a table editor");
}

export function fixupScopeTRs(node: HTMLElement) {
  for (const tr of dompack.qSA(node, 'tr')) {
    const scoperow = Boolean(tr.querySelector('th[scope=row]'));
    tr.classList.toggle('wh-rtd--hasrowheader', scoperow);

    const scopecol = Boolean(tr.querySelector('th[scope=col]'));
    tr.classList.toggle('wh-rtd--hascolheader', scopecol);
  }
}


function getSize(node: HTMLElement): XY {
  return { x: node.offsetWidth, y: node.offsetHeight };
}
function getBodyTRs(tablenode: HTMLTableElement): HTMLTableRowElement[] {
  return tablenode.tBodies[0] ? Array.from(tablenode.tBodies[0].rows) : [];
}
export function getCells(tablenode: HTMLTableElement): HTMLTableCellElement[] {
  const cells: HTMLTableCellElement[] = [];
  getBodyTRs(tablenode).forEach(row => cells.push(...Array.from(row.cells)));
  return cells;
}
export function getCols(tablenode: HTMLTableElement): HTMLTableColElement[] {
  const mycolgroup = tablenode.querySelector('colgroup');
  return mycolgroup ? Array.from(mycolgroup.children) as HTMLTableColElement[] : [];
}

/** Iterates over all cells of a table, calling a callback with the tr and the row and column
    position. Can handle node replaces, but not table layout changes (insertions, deletions, col/rowspan changes).
    @param tablenode -
    @param cellfunc - Called for every cell (cellnode, startrow, startcol)
    @param rowfunc - Called for every row (rownode, rownr, limitcol)
*/
function iterateTableCells(tablenode: HTMLTableElement,
  cellfunc: ((td: HTMLTableCellElement, row: number, col: number) => void) | null,
  rowfunc?: (tr: HTMLTableRowElement, row: number, limitcol: number) => void) {
  const rowspans: number[] = [];
  let row = 0;

  for (const tr of getBodyTRs(tablenode)) {
    let col = 0; // logical column

    for (const td of Array.from(tr.children) as HTMLTableCellElement[]) {
      // Skip this column if it's spanned by a previous row
      while ((rowspans[col] || 0) > row)
        ++col; // Skip this column

      // Save before the function replaces the td, may deleting it
      const colspan = td.colSpan;
      const rowspan = td.rowSpan;

      if (cellfunc)
        cellfunc(td, row, col);

      for (let i = 0; i < colspan; ++i)
        rowspans[col++] = row + rowspan; // Increments the col
    }

    //We don't have a <td> for any trailing cells, but skip those too when counting limitcol
    while ((rowspans[col] || 0) > row)
      ++col; // Skip this column

    if (rowfunc)
      rowfunc(tr, row, col);

    ++row;
  }
}

/** Get table dimensions (number of cells and rows)
    @returns
    \@cell return.rows
    \@cell return.cols
*/
export function getTableDimensions(tablenode: HTMLTableElement) {
  let rows = 0;
  let cols = 0;

  iterateTableCells(tablenode, (td, row, col) => {
    const limitrow = row + td.rowSpan;
    const limitcol = col + td.colSpan;

    if (limitrow > rows)
      rows = limitrow;
    if (limitcol > cols)
      cols = limitcol;
  });
  return { rows: rows, cols: cols };
}

/** Return the row and column position of the first data cell in the table
    @returns
    \@cell return.row
    \@cell return.col
*/
export function locateFirstDataCell(tablenode: HTMLTableElement): CellPos {
  let bottomcols = 0;
  let rightrows = 0;

  const dims = getTableDimensions(tablenode);

  // Look at the right column and bottom row to see what the last th is there
  iterateTableCells(tablenode, (td, row, col) => {
    if (td.nodeName.toUpperCase() === "TH") {
      if (row + td.rowSpan === dims.rows && bottomcols < col + td.colSpan)
        bottomcols = col + td.colSpan;
      if (col + td.colSpan === dims.cols && rightrows < row + td.rowSpan)
        rightrows = row + td.rowSpan;
    }
  });

  /* If the right bottom cell is a th, we interpret it as a block of th's. 1 column of th's will be row headers, else
     the block is interpreted as all row headers
     xxx -> row=1,col=0    xxx -> row = 2, col = 0   x -> row=0,col=1
                           xxx                       x
                                                     x
  */
  if (bottomcols === dims.cols && rightrows === dims.rows) {
    if (dims.cols === 1)
      rightrows = 0;
    else
      bottomcols = 0;
  }

  return { row: rightrows, col: bottomcols };
}

/// Add missing cells to make a table rectangular again
function fixTableMissingCells(tablenode: HTMLTableElement) {
  const dims = getTableDimensions(tablenode);
  iterateTableCells(tablenode, null, (tr, row, limitcol) => {
    while (limitcol++ < dims.cols) //ADDME sometimes we need <th>s instead of <td>s ?
      tr.appendChild(<td class="wh-rtd__tablecell" />);
  });
}

/** Make a table's rows and columns resizable by dragging cell borders
*/
export class TableEditor {
  node: HTMLTableElement;
  containernode: HTMLElement;
  options: TableEditorOptions;
  numcolumns = 0;
  numrows = 0;
  /// Holds the resizers, positioned at the top left corner of the table
  private resizeholder: HTMLDivElement | null = null;
  /// A <tfoot> with a row of cells used to measure the widths of the columns
  private columns: HTMLTableSectionElement | null = null;
  private colgroup: HTMLTableColElement | null = null;
  private resizers: Resizer[] = [];
  private resizing: {
    orgpos: XY;
    maxpos: XY;
    resizer: Resizer;
    placeholder: HTMLDivElement;
    colresize: boolean;
    tableresize: boolean;
  } | null = null;
  private destroyed = false;

  // ---------------------------------------------------------------------------
  //
  // Public API
  //

  /** Initialize the editor for a table using the given options.
      To control the table cell sizes, this object will rewrite table dimensions
      @param node - The table node
      @param containernode - The container of the table node (normally the editor body node)
      @param options - Editor options
  */
  constructor(node: HTMLTableElement, containernode: HTMLElement, options?: Partial<TableEditorOptions>) {
    this.node = node;
    if (this.node.nodeName.toUpperCase() !== "TABLE")
      throw new Error("TableEditor can only be used on table nodes");
    this.containernode = containernode;

    this.options = {
      resizer_size: 9,
      placeholder_size: 5,
      resize_columns: true,
      resize_rows: true,
      resize_table: true,
      ...options
    };

    this.node.propWhTableEditor = this;
    this.node.classList.add("wh-rtd__table");

    fixTableMissingCells(this.node);
    this.reset();
    activetables.push(this);
  }

  /** Reinitialize the resizers, for example after the table structure has changed (they can be removed again using
             cleanup())
  */
  reset() {
    this.cleanup();

    // Don't do anything if there's nothing to resize
    if (this.destroyed || (!this.options.resize_columns && !this.options.resize_rows))
      return;

    this.numcolumns = 0;

    if (this.options.resize_columns) {
      // Generate a row with td's we'll use to measure the widths of the columns. Can't use the
      // colgroup cols for that
      if (this.columns) {
        this.columns.remove();
      }

      const measurerow = dompack.create("tr");
      this.columns = dompack.create("tfoot",
        {
          className: "wh-tableeditor-resize-columns",
          childNodes: [measurerow]
        });
      this.node.appendChild(this.columns);

      for (const td of Array.from(this.node.rows[0].cells)) {
        for (let i = 0; i < td.colSpan; ++i) {
          const newcell = dompack.create("td",
            {
              style: {
                "borderWidth": "0",
                "fontSize": "0",
                "height": "0",
                "lineHeight": "0",
                "margin": "0",
                "outline": "none",
                "padding": 0
              }
            });
          measurerow.appendChild(newcell);
        }
      }
      this.numcolumns = measurerow.childNodes.length;
    } else {
      // Calculate the total number of columns
      Array.from(getBodyTRs(this.node)[0].cells).forEach((td) => {
        this.numcolumns += td.colSpan;
      });
    }

    // Keep track of spanned rows for each column
    const rowspans: number[] = [];
    for (let col = 0; col < this.numcolumns; ++col)
      rowspans.push(0);

    const trs = getBodyTRs(this.node);
    this.numrows = trs.length;
    trs.forEach((tr, row) => {
      const cells = Array.from(tr.cells);
      let col = 0, cell = 0;
      while (col < this.numcolumns) {
        // Skip this column if it's spanned by a previous row
        if (rowspans[col] > 0) {
          // Decrease the rowspan in this column for the following row
          --rowspans[col++]; // Increments the col
        } else {
          // Store the absolute row and column index
          cells[cell].propWhPos = { row: row, col: col };

          // Set the remaining rowspan for all the columns this cell spans
          for (let s = 0; s < cells[cell].colSpan; ++s)
            rowspans[col++] = cells[cell].rowSpan - 1; // Increments the col
          // col is now the index of the column next to this cell

          // If this isn't the last column, add a column resizer
          if (this.options.resize_columns && col < this.numcolumns)
            this._createResizer(cells[cell], "col", col - 1);
          // If this isn't the last cell in this column, add a row resizer
          if (this.options.resize_rows && row + cells[cell].rowSpan < this.numrows)
            this._createResizer(cells[cell], "row", row + cells[cell].rowSpan - 1);
          // If this is the last cell in the first column, add a table resizer
          else if (this.options.resize_rows && this.options.resize_table && col === 1 && row + cells[cell].rowSpan === this.numrows)
            this._createResizer(cells[cell], "row", -1);

          ++cell;
        }
      }

      // If this is the first row, add a table resizer to the last cell
      if (this.options.resize_columns && this.options.resize_table && row === 0)
        this._createResizer(cells[cell - 1], "col", -1);
    });

    // Measure current widths if we're going to let them be modified
    let widths: number[] = [];
    if (this.options.resize_columns)
      widths = this._getCurrentWidths();

    const colgroup = this.node.querySelector('colgroup');
    if (colgroup) {
      const cols = Array.from(colgroup.querySelectorAll('col'));
      for (let i = 0; i < cols.length && i < widths.length; ++i) {
        const colwidth = parseInt(cols[i].style.width);
        if (colwidth)
          widths[i] = Math.max(widths[i], colwidth);
      }
    }

    // Explicitly apply the tr height to each tr
    if (this.options.resize_rows)
      getBodyTRs(this.node).forEach(tr => {
        tr.style.height = tr.offsetHeight + 'px';
        Array.from(tr.cells).forEach(td => {
          if (this.options.resize_columns) {
            td.removeAttribute("width");
            td.style.width = "";
          }
          if (this.options.resize_rows) {
            td.removeAttribute("height");
            td.style.height = "";
          }
        });
      });

    if (this.options.resize_columns) {
      // ADDME: can we use the existing colgroup?
      if (colgroup !== this.colgroup)
        colgroup?.remove();

      const mycolgroup = this.colgroup ??= dompack.create("colgroup", { className: "wh-tableeditor-colgroup" });
      this.ensureColGroupInserted();

      while (mycolgroup.childNodes.length > this.numcolumns)
        mycolgroup.lastChild?.remove();
      while (mycolgroup.childNodes.length < this.numcolumns)
        mycolgroup.appendChild(dompack.create("col"));

      this._applyColumnWidths(widths);
    }

    // The container holding the resize nodes, absolute positioned at the top left corner of the table
    const resizeholder = dompack.create("div", { className: "wh-tableeditor-resize-holder", style: { position: "absolute" } });
    this.resizeholder = resizeholder;
    this.containernode.before(resizeholder);
    resizeholder.append(...this.resizers);

    this.updateResizers();
  }

  /** Clean up any inserted nodes (they can be added again using reset())
  */
  cleanup() {
    // Destroy tfoot with column td's
    if (this.columns) {
      this.columns.remove();
      this.columns = null;
    }

    // Move the table out of the resize holder and destroy the resize holder and resizers
    if (this.resizeholder) {
      this.resizeholder.remove();
      this.resizeholder = null;
      this.resizers = [];
    }

    const pos = activetables.indexOf(this);
    if (pos >= 0)
      activetables.splice(pos, 1);
  }

  /** If the table is still present in the DOM and editable
  */
  isActive() {
    return Boolean(this.node.parentNode) && this.node.isContentEditable;
  }

  /** Deactivate and remove the editor
  */
  destroy() {
    this.cleanup();
    this.colgroup = null;
    this.node.propWhTableEditor = null;
    this.destroyed = true;
  }

  getUndoLock() {
    return this.options.getUndoLock ? this.options.getUndoLock() : null;
  }

  /** Run a modification of this table as one undoable action, then update the editor for the new table structure
      @param td - The cell the modification applies to. Nothing is done if it's not a cell of this table
      @param modify - Callback doing the actual modification
  */
  private modifyTableAt(td: HTMLTableCellElement, modify: () => void) {
    const table = td.closest("table");
    if (this.destroyed || table !== this.node)
      return;

    const undolock = this.getUndoLock();
    try {
      modify();
      this.reset();
      this._gotStateChange();
    } finally {
      undolock?.close();
    }
  }

  /** Add one or more columns to the table
      @param td - The column to insert the new columns after
      @param before - Whether to add the columns before or after the td
      @param num - The number of columns to add
      @param width - The width of the new columns
      @param options - Further options
  */
  insertColumns(td: HTMLTableCellElement, before: boolean, num: number, width: number, options?: InsertCellsOptions) {
    this.modifyTableAt(td, () => {
      // The new columns shouldn't push the table out of its container. If it was already wider, it may stay that wide
      const { cursize, maxsize } = this._getSizes();
      const maxwidth = Math.max(cursize.x, maxsize.x);

      let col = getCellPos(td).col;
      if (!before)
        col += (td.colSpan - 1);
      this._insertColumnsAt(col, before, num, width, options || {});
      this._limitTableWidth(maxwidth);
    });
  }

  /** Add one or more rows to the table
      @param td - The row to insert the new rows after
      @param before - Whether to add the rows before or after the td
      @param num - The number of rows to add
      @param width - The width of the new rows
      @param options - Further options
  */
  insertRows(td: HTMLTableCellElement, before: boolean, num: number, width: number, options?: InsertCellsOptions) {
    this.modifyTableAt(td, () => {
      let row = getCellPos(td).row;
      if (!before)
        row += (td.rowSpan - 1);
      this._insertRowsAt(row, before, num, width, options || {});
    });
  }

  /** Add one or more columns to the table
      @param td - A td within the column to delete
      @param num - The number of columns to delete
  */
  deleteColumns(td: HTMLTableCellElement, num: number) {
    this.modifyTableAt(td, () => this._deleteColumns(getCellPos(td).col, num));
  }

  /** Add one or more columns to the table
      @param td - A td within the row to delete
      @param num - The number of rowss to delete
  */
  deleteRows(td: HTMLTableCellElement, num: number) {
    this.modifyTableAt(td, () => this._deleteRows(getCellPos(td).row, num));
  }

  _applyNewStyle(node: Resizer, newstyle: Record<string, string | number>) {
    const keys = Object.keys(newstyle);
    let oldstyle = node.__wh_oldstyle;
    if (!oldstyle)
      oldstyle = node.__wh_oldstyle = {};
    for (let i = 0, e = keys.length; i < e; ++i) {
      const key = keys[i];
      const newval = newstyle[key];
      if (oldstyle[key] !== newval) {
        (node.style as unknown as Record<string, string>)[key] = String(newval);
        oldstyle[key] = newval;
      }
    }
  }

  /** Immediately update the resizers (after table repositioning or content change)
  */
  updateResizers() {
    if (!this.resizeholder)
      return; // Not there yet...

    // Get the position of the table within the container
    const tablecoords = dompack.getRelativeBounds(this.node, this.containernode);

    // Adjust for position of the container within its parent
    tablecoords.top += this.containernode.offsetTop;// - (subParentNodeOffset ? this.containernode.parentNode.offsetTop : 0);
    tablecoords.left += this.containernode.offsetLeft;// - (subParentNodeOffset ? this.containernode.parentNode.offsetLeft : 0);

    this.resizeholder.style.top = tablecoords.top + "px";
    this.resizeholder.style.left = tablecoords.left + "px";

    this.resizers.forEach(resizer => {
      // Get the position and size of the td for this resizer
      const td = resizer.myTdNode;

      // MooTools getCoordinates adjusts for border, don't want that.
      const coords =
      {
        height: td.offsetHeight,
        width: td.offsetWidth,
        left: td.offsetLeft,
        right: td.offsetLeft + td.offsetWidth,
        top: td.offsetTop,
        bottom: td.offsetTop + td.offsetHeight
      };

      if (resizer.classList.contains("wh-tableeditor-resize-col")) {
        const newstyle: Record<string, string | number> =
        {
          height: (coords.height + 1) + "px",
          left: coords.right + "px",
          marginLeft: -Math.floor(this.options.resizer_size / 2) + "px",
          top: coords.top + "px",
          width: this.options.resizer_size + "px",
          zIndex: 1
        };

        if (this.options.resize_table && resizer.classList.contains("wh-tableeditor-resize-table"))
          newstyle.height = tablecoords.height + "px";

        this._applyNewStyle(resizer, newstyle);
      } else if (resizer.classList.contains("wh-tableeditor-resize-row")) {
        const newstyle: Record<string, string | number> =
        {
          height: this.options.resizer_size + "px",
          left: coords.left + "px",
          top: coords.bottom + "px",
          marginTop: -Math.floor(this.options.resizer_size / 2) + "px",
          width: (coords.width + 1) + "px",
          zIndex: 2
        };

        if (this.options.resize_table && resizer.classList.contains("wh-tableeditor-resize-table"))
          newstyle.width = tablecoords.width + "px";

        this._applyNewStyle(resizer, newstyle);
      }
    });

    // Inject colgroups after delay, directly inserting causes some side-effects in RTE context
    if (this.options.resize_columns) {
      setTimeout(() => {
        if (this.destroyed)
          return;

        this.ensureColGroupInserted();
        this.columns?.remove();
      }, 1);
    }
  }

  getCaptionNode(): HTMLTableCaptionElement | null {
    if (this.node.firstElementChild?.tagName === "CAPTION")
      return this.node.firstElementChild as HTMLTableCaptionElement;

    return null;
  }

  ensureColGroupInserted() {
    if (this.colgroup && this.colgroup.parentNode !== this.node) { // not inserted yet?
      /* The <colgroup> must appear after any optional <caption> element
         but before any <thead>, <th>, <tbody>, <tfoot> and <tr> element.
      */
      const captionnode = this.getCaptionNode();
      if (captionnode)
        captionnode.after(this.colgroup);
      else
        this.node.prepend(this.colgroup);
    }
  }

  /** Return the row and column position of the first data cell in the table
      @returns
      \@cell return.row
      \@cell return.col
  */
  locateFirstDataCell() {
    return locateFirstDataCell(this.node);
  }

  /** Set the first data cell in the table (correctly mark TH's and TD's)
      @param datacellrow - Row of first data cell
      @param datacellcol - Column of first data cell
  */
  setFirstDataCell(datacellrow: number, datacellcol: number) {
    let havechange = false;
    iterateTableCells(this.node, (td, row, col) => {
      const want_topheader = row < datacellrow;
      const want_leftheader = col < datacellcol;

      const wanttag = want_topheader !== want_leftheader ? "th" : "td";
      if (td.nodeName.toLowerCase() !== wanttag) {
        // Make new element, clone the attributes of the old element
        const elt = document.createElement(wanttag);
        domlevel.setAttributes(elt, domlevel.getAllAttributes(td));

        // Move over all subnodes
        const children = Array.from(td.childNodes);
        for (let i = 0; i < children.length; ++i)
          elt.appendChild(children[i]);


        // Replace the element, and destroy the old td
        td.parentNode?.replaceChild(elt, td);
        td.remove();
        td = elt;
        havechange = true;
      }

      td.setAttribute("scope", wanttag === "td" ? "" : want_topheader ? "col" : "row");
    });

    fixupScopeTRs(this.node);

    if (havechange)
      this._gotStateChange();
    this.reset();
  }

  setStyleTag(newstyletag: string) {
    this.node.className = newstyletag + " wh-rtd__table";
  }

  getCaption() {
    return this.getCaptionNode()?.textContent || "";
  }

  setCaption(caption: string) {
    if (!caption) {
      this.getCaptionNode()?.remove();
      return;
    }

    // A <caption> must always be the first descendant of the table
    // (make sure not to pick up the caption of another table/element nested within our table)
    let captionnode = this.getCaptionNode();
    if (!captionnode) {
      //inert is sufficient for most browsers but for firefox we still need contenteditable="false" (but inert is coming soon!)
      captionnode = <caption class="wh-rtd__tablecaption" contenteditable="false" inert /> as HTMLTableCaptionElement;
      this.node.prepend(captionnode);
    }

    captionnode.textContent = caption;
  }

  getActionState(cellnode: HTMLTableCellElement) {
    const mergedata = this._getSplitMergeData(cellnode);

    const retval =
    {
      "table-deleterow": { available: this.numrows !== 1 },
      "table-deletecolumn": { available: this.numcolumns !== 1 },
      "table-mergeright": { available: Boolean(mergedata.mergerightcells) },
      "table-mergedown": { available: Boolean(mergedata.mergedowncells) },
      "table-splitcols": { available: cellnode.colSpan !== 1 },
      "table-splitrows": { available: cellnode.rowSpan !== 1 }
    };

    return retval;
  }

  /// Merge a cell with its neighbouring cells to the right or below it
  private mergeCells(cellnode: HTMLTableCellElement, cellsprop: "mergerightcells" | "mergedowncells", spanprop: "colSpan" | "rowSpan") {
    if (this.destroyed)
      return;

    const cells = this._getSplitMergeData(cellnode)[cellsprop];
    if (!cells)
      return; //there's nothing to merge with

    const undolock = this.getUndoLock();
    try {
      for (const cell of cells)
        cellnode.append(...Array.from(cell.childNodes));

      cellnode[spanprop] += cells[0][spanprop];

      for (const cell of cells)
        cell.remove();
      this.reset();
      this._gotStateChange();
    } finally {
      undolock?.close();
    }
  }

  mergeRight(cellnode: HTMLTableCellElement) {
    this.mergeCells(cellnode, "mergerightcells", "colSpan");
  }

  mergeDown(cellnode: HTMLTableCellElement) {
    this.mergeCells(cellnode, "mergedowncells", "rowSpan");
  }

  splitCols(cellnode: HTMLTableCellElement) {
    if (this.destroyed)
      return;

    const undolock = this.getUndoLock();

    // ADDME: try and split content too?
    const elts = [];
    for (let i = 1; i < cellnode.colSpan; ++i) {
      const elt = document.createElement(cellnode.nodeName) as HTMLTableCellElement;
      elt.rowSpan = cellnode.rowSpan;
      elts.push(elt);
    }

    cellnode.colSpan = 1;
    cellnode.after(...elts);
    this.reset();
    this._gotStateChange();

    undolock?.close();
  }

  splitRows(cellnode: HTMLTableCellElement) {
    if (this.destroyed)
      return;

    const undolock = this.getUndoLock();

    // ADDME: try and split content too?
    const mergedata = this._getSplitMergeData(cellnode);
    cellnode.rowSpan = 1;

    for (const pos of mergedata.splitappends) {
      const elt = document.createElement(cellnode.nodeName) as HTMLTableCellElement;
      elt.colSpan = cellnode.colSpan;

      if (pos.td)
        pos.td.after(elt);
      else
        pos.tr.prepend(elt);
    }
    this.reset();
    this._gotStateChange();

    undolock?.close();
  }

  _getSplitMergeData(cellnode: HTMLTableCellElement) {
    let thisnode = null as { row: number; col: number; limitrow: number; limitcol: number } | null;
    let mergerightlimit = 0, mergedownlimit = 0;
    const mergerightcells: HTMLTableCellElement[] = [], mergedowncells: HTMLTableCellElement[] = [];
    const splitappends: Array<{ tr: HTMLTableRowElement; td: HTMLTableCellElement | null }> = [];

    let lastrowcellinrow = null as HTMLTableCellElement | null;
    iterateTableCells(this.node, (td, row, col) => {
      if (td === cellnode) {
        thisnode = { row, col, limitrow: row + td.rowSpan, limitcol: col + td.colSpan };
      } else if (thisnode) {
        if (col < thisnode.col && row < thisnode.limitrow)
          lastrowcellinrow = td;

        if (col === thisnode.limitcol && row < thisnode.limitrow) {
          mergerightcells.push(td);
          if (!mergerightlimit)
            mergerightlimit = col + td.colSpan;
          else if (mergerightlimit !== col + td.colSpan)
            mergerightlimit = -1;
          if (row + td.rowSpan > thisnode.limitrow)
            mergerightlimit = -1;
          if (cellnode.nodeName !== td.nodeName)
            mergerightlimit = -1;
        }

        if (row === thisnode.limitrow && col >= thisnode.col && col < thisnode.limitcol) {
          mergedowncells.push(td);
          if (!mergedownlimit)
            mergedownlimit = row + td.rowSpan;
          else if (mergedownlimit !== row + td.rowSpan)
            mergedownlimit = -1;
          if (col + td.colSpan > thisnode.limitcol)
            mergedownlimit = -1;
          if (cellnode.nodeName !== td.nodeName)
            mergedownlimit = -1;
        }
      }
    },
      (tr, row) => {
        if (thisnode && row > thisnode.row && row < thisnode.limitrow)
          splitappends.push({ tr, td: lastrowcellinrow });
        lastrowcellinrow = null;
      });

    return (
      {
        mergerightcells: mergerightlimit > 0 ? mergerightcells : null,
        mergedowncells: mergedownlimit > 0 ? mergedowncells : null,
        splitappends
      });
  }

  // ---------------------------------------------------------------------------
  //
  // Internal functions
  //

  _gotStateChange() {
    if (this.options.onStatechange)
      this.options.onStatechange(this);
  }

  _createResizer(td: HTMLTableCellElement, dir: "col" | "row", idx: number) {
    // idx holds the col or row that is being resized by this resizer, or is -1 if this resizer resizes the whole table
    const tableresizing = idx < 0;
    const resizer = document.createElement("div") as Resizer;
    resizer.className = "wh-tableeditor-resize-" + dir + (tableresizing ? " wh-tableeditor-resize-table" : "");
    resizer.style.cursor = dir + "-resize";
    //FIXME was: resizer.movable = true;.  we need to defineProperty to allow this. but for now:
    movable.enable(resizer);
    resizer.addEventListener("dompack:movestart", evt => this._onResize(evt));
    resizer.addEventListener("dompack:move", evt => this._onResizing(evt));
    resizer.addEventListener("dompack:moveend", evt => this._onResized(evt));
    resizer.contentEditable = "false";
    resizer.myTdNode = td;
    if (!tableresizing)
      resizer[dir === 'col' ? 'propWhCol' : 'propWhRow'] = idx;
    this.resizers.push(resizer);
  }

  _applyColumnWidths(widths: number[]) {
    // Calculate total width
    let totalwidth = 1; // border
    widths.forEach(width => { totalwidth += width; });

    // Apply the new total width
    this.node.style.width = totalwidth + "px";

    // Apply width to colgroups
    const cols = getCols(this.node);
    cols.forEach((node, idx) => {
      node.style.width = widths[idx] + "px";
    });
  }

  _getCurrentWidths(): number[] {
    const columns = this.columns ?? throwError("Column widths can only be measured if columns can be resized");

    // Inject extra footer row we'll use to measure everything
    this.node.appendChild(columns);

    // Query the current width of every cell in the footer row
    const widths = Array.from(columns.rows[0].cells).map(node => node.offsetWidth);

    // And remove the row
    columns.remove();
    return widths;
  }

  /** Get the current and maximum size of the table. Does a reflow, so cache the results
      @returns
      \@cell return.maxsize Maximum size (only use .x)
      \@cell return.maxsize.x Maximum width
      \@cell return.cursize Current size
      \@cell return.cursize.x Current width
      \@cell return.cursize.y Current height
  */
  _getSizes() {
    const cursize = getSize(this.node);
    const tempdiv = dompack.create("div");
    this.node.before(tempdiv);
    const maxsize = getSize(tempdiv);
    // Compensate for table and div not positioned at the same x-position
    const xoffsetdiff = this.node.offsetLeft - tempdiv.offsetLeft;
    maxsize.x -= xoffsetdiff;
    tempdiv.remove();
    return { cursize, maxsize };
  }

  /** Resize a set of columns
      @param leftidx - Left column (negative to count from right, -1 for rightmost column)
      @param sizediff - Amount of pixels to add to the left column
  */
  _resizeColumns(leftidx: number, sizediff: number) {
    // Get the current widths
    const widths = this._getCurrentWidths();

    if (leftidx < 0)
      leftidx = widths.length + leftidx;

    const istableresize = leftidx === widths.length - 1;
    if (istableresize) {
      // when resizing the table, don't grow beyond max width
      const { cursize, maxsize } = this._getSizes();
      const maxsizediff = maxsize.x - cursize.x;
      sizediff = Math.min(maxsizediff, sizediff);
    }

    // We're resizing the cell at position idx and the cell next to it (idx + 1)
    const rightidx = istableresize ? -1 : leftidx + 1;

    let shrinkidx = -1, growidx = -1;
    if (sizediff < 0) {
      shrinkidx = leftidx;
      growidx = rightidx;
      sizediff = -sizediff;
    } else {
      shrinkidx = rightidx;
      growidx = leftidx;
    }

    // sizediff is now the shrink of shrinkidx, always positive
    let realshrink = sizediff;

    if (shrinkidx !== -1) {
      // Shrink the column with the requested amount
      let testwidths = [...widths];

      // Make sure the column keeps at least 8 pixels
      if (sizediff > testwidths[shrinkidx] - 8)
        sizediff = testwidths[shrinkidx] - 8;

      testwidths[shrinkidx] -= sizediff;
      if (testwidths[shrinkidx] < 1)
        testwidths[shrinkidx] = 1;

      this._applyColumnWidths(testwidths);

      // See what the width really became (will be bounded by content)
      testwidths = this._getCurrentWidths();

      // Apply the really possible shrink
      realshrink = widths[shrinkidx] - testwidths[shrinkidx];
    }

    if (shrinkidx !== -1)
      widths[shrinkidx] -= realshrink;
    if (growidx !== -1)
      widths[growidx] += realshrink;

    this._applyColumnWidths(widths);
    this._gotStateChange();
    this.updateResizers();
  }

  /** Shrink the columns proportionally if the table is wider than the given width
      @param maxwidth - Maximum width of the table (including its border)
  */
  _limitTableWidth(maxwidth: number) {
    if (!this.options.resize_columns) // we need the measuring row to get the column widths
      return;

    // Content (eg. an image or a long word) may keep a column wider than requested. Spread what's left of the excess
    // over the other columns until the table fits or no column can shrink any further
    const blocked = new Set<number>();
    for (; ;) {
      const widths = this._getCurrentWidths();
      let excess = getSize(this.node).x - maxwidth;
      if (excess <= 0)
        return;

      // Columns keep at least 8 pixels, like when resizing them manually
      const shrinkable = widths.map((width, i) => blocked.has(i) ? 0 : Math.max(0, width - 8));
      const totalshrinkable = shrinkable.reduce((sum, width) => sum + width, 0);
      if (totalshrinkable <= 0)
        return;

      excess = Math.min(excess, totalshrinkable);
      let remaining = excess;
      for (let i = 0; i < widths.length && remaining > 0; ++i) {
        const shrink = Math.min(remaining, Math.ceil(excess * shrinkable[i] / totalshrinkable));
        widths[i] -= shrink;
        remaining -= shrink;
      }
      this._applyColumnWidths(widths);

      // See which columns didn't get the requested width. The reset() that follows every table modification stores
      // the widths they actually got
      const numblocked = blocked.size;
      this._getCurrentWidths().forEach((width, i) => {
        if (width > widths[i])
          blocked.add(i);
      });
      if (blocked.size === numblocked) // no column was newly blocked, so the table is as narrow as it can get
        return;
    }
  }

  _insertColumnsAt(idx: number, before: boolean, num: number, width: number, options: InsertCellsOptions) {
    if (idx < 0 || idx >= this.numcolumns || num <= 0)
      return;

    fixTableMissingCells(this.node);
    const firstdatacell = locateFirstDataCell(this.node);

    // Add the columns to the colgroup
    if (this.colgroup) {
      const refcol = this.colgroup.childNodes[idx];
      for (let i = 0; i < num; ++i) {
        const col = dompack.create("col", { style: { "width": width + 'px' } });
        if (before)
          refcol.before(col);
        else
          refcol.after(col);
      }
    }

    const rowspans: number[] = [];
    for (let col = 0; col < this.numcolumns; ++col)
      rowspans.push(0);

    // Add the columns to the other table rows
    getBodyTRs(this.node).forEach((tr, row) => {
      const cells = Array.from(tr.cells);
      let col = 0, // logical column
        cell = 0; // actual cell within row
      while (col <= idx) {
        // Skip this column if it's spanned by a previous row
        if (rowspans[col] > 0) {
          // Decrease the rowspan in this column for the following row
          --rowspans[col++]; // Increments the col
        } else {
          for (let s = 1; col <= idx && s <= cells[cell].colSpan; ++s) {
            if (col === idx) {
              // This is the column we're inserting the new columns before or after. If the current cell is spanning into the
              // previous or next column, just increase the colspan, otherwise insert the columns
              if ((before && s > 1 && s <= cells[cell].colSpan) || (!before && s >= 1 && s < cells[cell].colSpan))
                cells[cell].colSpan += num;
              else
                for (let i = 0; i < num; ++i) {
                  const tag = (col < firstdatacell.col) !== (row < firstdatacell.row) ? "th" : "td";
                  const newelt = dompack.create(tag, { rowSpan: cells[cell].rowSpan });
                  if (before)
                    cells[cell].before(newelt);
                  else
                    cells[cell].after(newelt);

                  if (options.newcell_callback)
                    options.newcell_callback(newelt);
                }
            }

            // Set the remaining rowspan for all the columns this cell spans
            rowspans[col++] = cells[cell].rowSpan - 1; // Increments the col
          }
          // col is now the index of the column next to this cell

          ++cell;
        }
      }
    });

    this.numcolumns += num;
    this.node.style.width = "auto";
    this.reset();
  }

  _insertRowsAt(idx: number, before: boolean, num: number, height: number, options: InsertCellsOptions) {
    if (idx < 0 || idx >= this.numrows || num <= 0)
      return;

    fixTableMissingCells(this.node);
    const firstdatacell = locateFirstDataCell(this.node);

    // See which cells to duplicate
    const todupl: Array<{ td: HTMLTableCellElement; col: number; extendcell: boolean }> = [];
    iterateTableCells(this.node, (td, row, col) => {
      const limitrow = row + td.rowSpan;
      if (row <= idx && limitrow > idx) {
        // is this a spanning cell we need to increase the rowSpan of?
        const extendcell = before ? row < idx : limitrow > idx + 1;
        todupl.push({ td, col, extendcell });
      }
    });

    // sort in correct order by column
    todupl.sort((a, b) => a.col - b.col);

    // create the trs to insert, and insert them
    const toinsert: HTMLTableRowElement[] = [];
    for (let tridx = 0; tridx < num; ++tridx)
      toinsert.push(dompack.create("tr"));

    const referencetr = getBodyTRs(this.node)[idx];
    if (before)
      referencetr.before(...toinsert);
    else
      referencetr.after(...toinsert);

    // populate the new trs with cells
    let row = idx + (before ? 0 : 1);
    for (const tr of toinsert) {
      for (const elt of todupl)
        if (!elt.extendcell) {
          const tag = (elt.col < firstdatacell.col) !== (row < firstdatacell.row) ? "th" : "td";
          const newelt = dompack.create(tag);
          if (elt.td.colSpan > 1)
            newelt.colSpan = elt.td.colSpan;

          tr.appendChild(newelt);
          if (options.newcell_callback)
            options.newcell_callback(newelt);
        } else
          ++elt.td.rowSpan;

      ++row;
    }

    this.numrows += num;
    this.reset();
  }

  /** Removes a range from another range
  */
  _removeRange(node: HTMLTableCellElement, start: number, end: number, removestart: number, removeend: number) {
    const num = removeend - removestart;
    if (start > removestart)
      start = start > removeend ? start - num : removestart;
    if (end > removestart)
      end = end > removeend ? end - num : removestart;
    return { node: node, start: start, end: end, span: end - start };
  }

  _deleteColumns(remove_start: number, num: number) {
    const remove_limit = remove_start + num;
    if (remove_start < 0 || num < 0 || remove_limit > this.numcolumns)
      return;

    fixTableMissingCells(this.node);

    const changes: Array<ReturnType<TableEditor["_removeRange"]>> = [];
    iterateTableCells(this.node, (node, row, col) => {
      changes.push(this._removeRange(node, col, col + node.colSpan, remove_start, remove_limit));
    });

    changes.forEach(rec => {
      if (rec.span)
        rec.node.colSpan = rec.span;
      else
        rec.node.remove();
    });

    // Remove all columns from the colgroup, reset() recreates them with the current widths
    // FIXME this was probably meant to remove only the deleted columns (slice(remove_start, remove_limit)), which would keep the widths set on the other columns. Check with the testtableedit-* tests
    this.colgroup?.replaceChildren();

    this.numcolumns -= num;
    this.reset();
  }

  _deleteRows(remove_start: number, num: number) {
    const remove_limit = remove_start + num;
    if (remove_start < 0 || num < 0 || remove_limit > this.numrows)
      return;

    fixTableMissingCells(this.node);

    const changes: Array<ReturnType<TableEditor["_removeRange"]>> = [];
    iterateTableCells(this.node, (node, row) => {
      changes.push(this._removeRange(node, row, row + node.rowSpan, remove_start, remove_limit));
    });

    // Get all rows and remove the deleted rows
    const all_trs = getBodyTRs(this.node);
    const delete_trs = all_trs.splice(remove_start, num);

    // Apply the changed rowspans, and re-add to the right tr
    changes.forEach(rec => {
      if (rec.span) {
        rec.node.rowSpan = rec.span;
        all_trs[rec.start].appendChild(rec.node);
      } else
        rec.node.remove();
    });

    // Destroy the leftover tr nodes
    delete_trs.forEach(item => item.remove());

    this.numrows -= num;
    this.reset();
  }

  // ---------------------------------------------------------------------------
  //
  // Event handlers
  //

  _onResize(event: DompackMoveEvent) {
    event.stopPropagation();

    // Check if we're dragging a resizer
    const resizer = event.detail.listener as Resizer;
    const dir = resizer.classList.contains("wh-tableeditor-resize-col") ? "col" : resizer.classList.contains("wh-tableeditor-resize-row") ? "row" : null;
    if (!dir) {
      event.preventDefault();
      return;
    }
    // Check if this is a column resize
    const colresize = dir === "col";
    // Check if this is a table resize
    const tableresize = resizer.classList.contains("wh-tableeditor-resize-table");

    // Calculate the resize bounds
    const { cursize, maxsize } = this._getSizes();

    const maxpos = {
      x: tableresize ? maxsize.x : cursize.x,
      y: tableresize ? Number.MAX_VALUE : cursize.y
    };

    // Read the resizer's position
    const pos =
    {
      x: parseInt(resizer.style.left),
      y: parseInt(resizer.style.top)
    };

    // Create the resize placeholder we're actually dragging
    const placeholder = dompack.create("div", {
      className: "wh-tableeditor-resize-placeholder",
      "style": {
        "height": (colresize ? cursize.y : this.options.placeholder_size) + 'px',
        "left": (colresize ? pos.x : 0) + 'px',
        "margin-left": (colresize ? -Math.floor(this.options.placeholder_size / 2) : 0) + 'px',
        "position": "absolute",
        "top": (colresize ? 0 : pos.y) + 'px',
        "margin-top": (colresize ? 0 : -Math.floor(this.options.placeholder_size / 2)) + 'px',
        "width": (colresize ? this.options.placeholder_size : cursize.x) + 'px',
        "z-index": 3
      }
    });
    this.resizeholder?.appendChild(placeholder);

    // Store the resizing state
    this.resizing = {
      orgpos: pos,
      maxpos: maxpos,
      resizer: resizer,
      placeholder: placeholder,
      colresize: colresize,
      tableresize: tableresize
    };
  }

  _onResizing(event: DompackMoveEvent) {
    event.stopPropagation();

    const resizing = this.resizing;
    if (!resizing)
      return;

    // Update the resize placeholder's position
    if (resizing.colresize)
      resizing.placeholder.style.left = Math.max(Math.min(resizing.orgpos.x + event.detail.movedX, resizing.maxpos.x - this.options.placeholder_size), 8) + 'px';
    else
      resizing.placeholder.style.top = Math.max(Math.min(resizing.orgpos.y + event.detail.movedY, resizing.maxpos.y - this.options.placeholder_size), 8) + 'px';
  }

  _onResized(event: DompackMoveEvent) {
    event.stopPropagation();

    const resizing = this.resizing;
    if (!resizing)
      return;

    // No longer needed
    resizing.placeholder.remove();

    const undolock = this.getUndoLock();

    if (resizing.tableresize) {
      if (resizing.colresize) {
        const toadjust = Math.min(event.detail.movedX, resizing.maxpos.x - resizing.orgpos.x);
        this._resizeColumns(-1, toadjust);
      } else {
        // Get the tr we're resizing
        const resizetr = getBodyTRs(this.node).at(-1) ?? throwError("Table has no rows");

        // Resize the column
        resizetr.style.height = Math.max(parseInt(resizetr.style.height) + event.detail.movedY, 0) + 'px';

        // See how much it's reduced in width and apply the current size
        const height = getSize(resizetr).y;
        resizetr.style.height = height + 'px';

        this.updateResizers();
      }
    } else {
      if (resizing.colresize) {
        // We're resizing the cell at position idx and the cell next to it (idx + 1)
        const idx = resizing.resizer.propWhCol ?? throwError("Resizer has no column");

        this._resizeColumns(idx, event.detail.movedX);
      } else {
        // We're resizing the row at position idx and the row next to it (idx + 1)
        const idx = resizing.resizer.propWhRow ?? throwError("Resizer has no row");

        // If moving up, the upper row is shrinking, otherwise the lower row is shrinking
        const shrinkidx = event.detail.movedY < 0 ? idx : idx + 1;
        const otheridx = event.detail.movedY < 0 ? idx + 1 : idx;
        let shrinkheight = event.detail.movedY;
        if (shrinkheight < 0)
          shrinkheight = -shrinkheight;

        // Get the tr's we're resizing
        const trs = getBodyTRs(this.node);
        const shrinktr = trs[shrinkidx];
        const othertr = trs[otheridx];

        // Get the total height of the two affected rows
        const total = parseInt(shrinktr.style.height) + parseInt(othertr.style.height);

        // Resize the shrinking row
        shrinktr.style.height = Math.max(parseInt(shrinktr.style.height) - shrinkheight, 0) + 'px';

        // See how much it's reduced in height and size the other row accordingly
        const height = getSize(shrinktr).y;
        shrinktr.style.height = height + 'px';
        othertr.style.height = total - height + 'px';

        this.updateResizers();
      }
    }
    this.resizing = null;

    undolock?.close();
  }
}

export function getEditorForNode(node: HTMLTableElement | null | undefined): TableEditor | null {
  return node?.propWhTableEditor || null;
}

export function cleanupTree(tree: ParentNode) {
  dompack.qSA(tree, 'div.wh-tableeditor-resize-holder').forEach(node => {
    const firstchild = node.firstElementChild;
    if (firstchild) {
      // remove the tfoot holding the resizing columns
      dompack.qSA(firstchild, 'tfoot.wh-tableeditor-resize-columns').forEach(tfoot => tfoot.remove());

      // move the table out of the resize container
      node.parentNode?.insertBefore(firstchild, node);
    }
    // remove resize container and resizer nodes
    node.remove();
  });

  // Remove table style and colgroup classes
  dompack.qSA(tree, ".wh-rtd__table").forEach(node => node.removeAttribute("style"));
  dompack.qSA(tree, ".wh-rtd__table > colgroup").forEach(node => node.removeAttribute("class"));
  // Remove the style from <tr>s, which are filled by Safari with their height, causing the editor to be marked as dirty when
  // nothing has actually changed
  dompack.qSA(tree, ".wh-rtd__table tr[style]").forEach(node => node.removeAttribute("style"));
}

//Capture all load events, see if we need to resize tables
document.addEventListener("load", function (event) {
  const target = event.target as Partial<HTMLLinkElement> | null;
  if (target?.nodeName === 'LINK' && target.rel === 'stylesheet') {
    activetables.forEach(table => table.updateResizers());
  }
}, true);
