import type * as domlevel from '../domlevel';

export default class RangeIterator2 {
  /// Ancestor of the selection range
  ancestor: Node | null = null;
  /// Node pointed to by current iterator, null when at end
  node: Node | null = null;
  /// Selection range
  range: domlevel.Range;
  /// range.start ascended toward start to parent of current node (marks partially selected node of range start)
  localstart: domlevel.Locator | null = null;
  /// range.end ascended toward start to parent of current node (marks partially selected node of range end)
  localend: domlevel.Locator | null = null;
  /// Current iterator
  current: domlevel.Locator | null = null;

  constructor(xrange: domlevel.Range) {
    this.range = xrange.clone();

    if (this.range.isCollapsed())
      return;

    if (!this.range.start.parentIsElementOrFragmentNode())
      this.range.start.moveToParent(false, true);
    if (!this.range.end.parentIsElementOrFragmentNode())
      this.range.end.moveToParent(true, true);

    this.ancestor = this.range.getAncestorElement();

    // Move range start and end as far towards the ancestor as possible
    this.range.start.ascend(this.ancestor, false);
    this.range.end.ascend(this.ancestor, true);

    this.localstart = this.range.start.clone();
    this.localstart.ascend(this.ancestor, false, true);

    this.localend = this.range.end.clone();
    this.localend.ascend(this.ancestor, false, true);

    this.current = this.localstart.clone();

    this.node = this.localstart.getPointedNode();
  }

  atEnd() {
    return !this.node;
  }

  next() {
    return this.nextInternal(false);
  }

  nextRecursive() {
    return this.nextInternal(true);
  }

  nextInternal(recursive: boolean) {
    if (!this.ancestor || !this.node || !this.current || this.current.equals(this.range.end)) {
      this.node = null;
      return false;
    }

    if (this.localstart && this.current.equals(this.localstart)) {
      if (this.localstart.equals(this.range.start)) {
        this.localstart = null;
      } else {
        this.localstart = this.range.start.clone();
        this.localstart.ascend(this.node, false, true);

        this.current.assign(this.localstart);
        this.node = this.current.getPointedNode();
        return true;
      }
    }

    if (!this.node.firstChild) {
      ++this.current.offset;
      this.current.ascend(this.ancestor, true);

      if (this.current.equals(this.range.end)) {
        this.node = null;
        return false;
      } else {
        this.node = this.current.getPointedNode();
        return true;
      }
    }

    if (this.localend && this.current.equals(this.localend)) {
      if (this.localend.equals(this.range.end)) {
        this.node = null;
        return false;
      }

      this.localend = this.range.start.clone();
      this.localend.ascend(this.node, false, true);

      this.current.element = this.node;
      this.current.offset = 0;

      this.node = this.current.getPointedNode();
      return true;
    } else {
      this.current.element = this.node;
      this.current.offset = 0;

      this.node = this.current.getPointedNode();
      return true;
    }
  }
}
