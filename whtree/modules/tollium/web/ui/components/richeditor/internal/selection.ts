import { debugFlags } from "@webhare/env";
import { throwError } from '@webhare/std';
import Range from './dom/range';

export function selectRange(range: Range): boolean {
  if (!range)
    throw new Error("No range specified");
  if (!range.start.element || !range.end.element)
    throw new Error("Range start or end are not valid nodes");

  const doc = range.start.element.ownerDocument;
  const selection = doc?.getSelection();
  if (!doc || !selection) {
    if (debugFlags["rte-selection"])
      console.log('have NO selection object');
    return false;
  }

  if (debugFlags["rte-selection"])
    console.log('have selection object', range.start, range.end);

  // Rangy sometimes fails on IE. This standard code passes the tests...
  const domrange = doc.createRange();
  domrange.setStart(range.start.element, range.start.offset);
  domrange.setEnd(range.end.element, range.end.offset);

  if (debugFlags["rte-selection"])
    console.log('SI selectRange dom result', domrange);

  selection.removeAllRanges();
  selection.addRange(domrange);

  if (debugFlags["rte-selection"])
    console.log('SI final selection', selection);

  // Don't detach the domrange. At least IE 10 needs it.
  return true;
}

export default class SelectionInterface {
  // ---------------------------------------------------------------------------
  //
  // Initialize
  //

  private readonly doc: Document;

  constructor(node: Node) {
    this.doc = node.ownerDocument ?? throwError("Node is not in a document");
  }

  // ---------------------------------------------------------------------------
  //
  // Helper functions
  //

  // ---------------------------------------------------------------------------
  //
  // Initialize
  //

  /** Returns the current selection in a Range object - if present. Even when having focus,
      it is not guaranteed that a selection exists.
  */
  getSelectionRange(): Range | null {
    const selection = this.doc.getSelection();
    if (!selection || selection.rangeCount === 0)
      return null;

    const domrange = selection.getRangeAt(0);
    if (debugFlags["rte-selection"])
      console.log('got range', domrange.startContainer, domrange.startOffset, domrange.endContainer, domrange.endOffset);

    const result = Range.fromDOMRange(domrange);
    if (debugFlags["rte-selection"])
      console.log('range', result.start.element, result.start.offset, result.end.element, result.end.offset);

    return result;
  }

  /** Sets the current selection to the range in a Range object
      @param range - Range to select
  */
  selectRange(range: Range): boolean {
    return selectRange(range); //use the freestanding version, we can autoderive current node etc from the range
  }
}
