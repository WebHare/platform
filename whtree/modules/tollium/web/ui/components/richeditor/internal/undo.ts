import { throwError } from "@webhare/std";
import type EditorBase from "./editorbase";
import type { Range } from "./domlevel";

function undoMutationEvents(ancestor: Element, records: MutationRecord[], recordrecords: boolean) {
  const redoRecords: MutationRecord[] = [];
  let redoObserver;

  if (recordrecords) {
    redoObserver = new MutationObserver((newrecords) => redoRecords.push(...newrecords));
    redoObserver.observe(ancestor,
      {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        characterData: true,
        characterDataOldValue: true
      });
  }

  for (const rec of records.toReversed()) { //not reverse(): the records are replayed again when the undo or redo is repeated
    switch (rec.type) {
      case "attributes":
        {
          if (rec.oldValue === null)
            if (rec.attributeNamespace)
              (rec.target as Element).removeAttributeNS(rec.attributeNamespace, rec.attributeName as string);
            else
              (rec.target as Element).removeAttribute(rec.attributeName as string);
          else
            if (rec.attributeNamespace)
              (rec.target as Element).setAttributeNS(rec.attributeNamespace, rec.attributeName as string, rec.oldValue);
            else
              (rec.target as Element).setAttribute(rec.attributeName as string, rec.oldValue);
        } break;
      case "characterData":
        {
          rec.target.nodeValue = rec.oldValue;
        } break;
      case "childList":
        {
          for (const node of rec.addedNodes)
            (node as Element).remove();
          if (rec.removedNodes.length) {
            const nodes = Array.from(rec.removedNodes);
            if (rec.nextSibling)
              (rec.nextSibling as ChildNode).before(...nodes);
            else
              (rec.target as ParentNode).append(...nodes);
          }
        }
    }
  }

  if (redoObserver) {
    redoRecords.push(...redoObserver.takeRecords());
    redoObserver.disconnect();
    return redoRecords;
  }

  return null;
}

/** This undo item works by using snapshots. The initial method was using domlevel methods that added undo/redo actions
    to an undo item, but using snapshots is easier (and a lot more memory intensive). The domlevel recording can be
    re-developed later, because it has clear time/space savings inb the browser session.
*/
export class EditorUndoItem {
  editor: EditorBase;
  preselection: Range;
  postselection: Range | null;
  undoRecords: MutationRecord[];
  redoRecords: MutationRecord[] | null;
  locks: UndoLock[];
  undoChangeObserver: MutationObserver | null;
  finished: undefined | true;
  onfinish: undefined | ((undoitem: EditorUndoItem) => void);

  constructor(editor: EditorBase, selection: Range) {
    this.editor = editor;
    this.preselection = selection.clone();
    this.postselection = null;
    this.undoRecords = [];
    this.redoRecords = null;
    this.locks = [];

    // Watch all changes happening within this undoitem
    this.undoChangeObserver = new MutationObserver((records) => this.undoRecords.push(...records));
    this.undoChangeObserver.observe(editor.getBody(),
      {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        characterData: true,
        characterDataOldValue: true
      });
  }

  finish(selection?: Range) {
    if (!selection)
      selection = this.editor.getSelectionRange();

    this.undoRecords.push(...(this.undoChangeObserver?.takeRecords() ?? []));
    this.undoChangeObserver?.disconnect();
    this.undoChangeObserver = null;

    this.postselection = selection.clone();
    this.finished = true;

    if (this.onfinish)
      this.onfinish(this);
  }

  /** Make changes that this (unfinished) undo item must not record, so undoing or redoing it won't touch them */
  runUnrecorded(callback: () => void) {
    this.undoRecords.push(...(this.undoChangeObserver?.takeRecords() ?? []));
    try {
      callback();
    } finally {
      this.undoChangeObserver?.takeRecords();
    }
  }

  undo() {
    this.redoRecords = undoMutationEvents(this.editor.getBody(), this.undoRecords, !this.redoRecords) || this.redoRecords;
    this.editor.selectRange(this.preselection);
  }

  redo() {
    if (!this.redoRecords)
      throw new Error(`Redo records not available`);
    undoMutationEvents(this.editor.getBody(), this.redoRecords, false);
    this.editor.selectRange(this.postselection ?? throwError("Undo item is not finished yet"));
  }
}

/** A lock that keeps an undo item open. Acquire it with `using undolock = editor.getUndoLock()`; the undo item is finished
    once its outermost lock is disposed. */
export class UndoLock implements Disposable {
  private undoitem: EditorUndoItem | null;
  private stack: Error | undefined;

  constructor(undoitem: EditorUndoItem | null) {
    this.undoitem = undoitem;
    if (undoitem) {
      undoitem.locks.push(this);
      this.stack = new Error("undo lock acquisition");
    }
  }

  [Symbol.dispose]() {
    if (!this.undoitem)
      return;

    const lockpos = this.undoitem.locks.lastIndexOf(this);
    if (lockpos === -1)
      return; //already closed by the disposal of an outer lock

    /* Later locks are still open if another async action (eg. a second paste) joined this undo item and hasn't finished
       yet. Close them too, otherwise the undo item would never be finished. (Don't throw: we may be disposed while an
       exception is propagating) */
    for (const laterlock of this.undoitem.locks.slice(lockpos + 1))
      console.error(`[rte] Undo lock released while a later undo lock was still open, closing that one too`, { released: this.stack, stillopen: laterlock.stack });

    this.undoitem.locks.splice(lockpos);
    if (!this.undoitem.locks.length)
      this.undoitem.finish();
  }
}
