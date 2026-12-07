import * as domlevel from "../domlevel";

/** Updates a path with the next node. All elements that are not a proper ancestor of node are removed, then
    node is appended.
    @param path - Current path
    @param node - New node
    @returns Whether the node had no ancestor in the old path
*/
function updatePathForNextNode(path: Node[], node: Node): boolean {
  let found = false;
  for (let n = path.length - 1; !found && n >= 0; --n) {
    if (path[n].contains(node)) {
      // Remove all non-ancestor elements from the array
      path.splice(n + 1, path.length - n - 1);
      found = true;
      break;
    }
  }

  if (!found)
    path.splice(0, path.length);
  path.push(node);

  return found;
}

export function getLevelActionableListNodes(range: domlevel.Range, scope: HTMLElement): { addable: HTMLLIElement[]; removeable: HTMLLIElement[] } {
  // Keep range intact
  range = range.clone();

  // Adjust the range, so all partially selected <li>'s fall within the range (otherwise they won't be returned by
  // querySelectorAll)
  const startliparent = domlevel.findParent(range.start.getNearestNode(), "li", scope);
  if (startliparent)
    range.start.assign(domlevel.Locator.newPointingTo(startliparent));

  const endliparent = domlevel.findParent(range.end.getNearestNode(), "li", scope);
  if (endliparent) {
    if (endliparent === startliparent) {
      range.end.assign(domlevel.Locator.newPointingAfter(startliparent));
    } else {
      range.end.ascend(scope, false);
      const endlistart = domlevel.Locator.newPointingTo(endliparent);
      const endliend = domlevel.Locator.newPointingAfter(endliparent);
      // If the end <li> is partially selected, select the whole <li>
      if (range.end.compare(endlistart) > 0)
        range.end = endliend;
    }
  }

  const linodes = range.querySelectorAll('li') as HTMLLIElement[];

  const addable: HTMLLIElement[] = [], removeable: HTMLLIElement[] = [];

  // Find the nodes that can be added a level
  let path: Node[] = [];
  for (const linode of linodes) {
    if (!linode.isContentEditable)
      continue;

    if (!linode.previousSibling) {
      // If this is the first li within a list, and there is another list directly before this list, it may be added to that list
      const list = linode.parentNode;
      if (!list?.parentNode)
        continue;

      const prevlistlocator = domlevel.Locator.newPointingTo(list);
      prevlistlocator.moveToPreviousBlockBoundary(list.parentNode, true);
      const prevlist = prevlistlocator.getPointedNode();
      if (!prevlist || prevlist === list || (prevlist.nodeName.toUpperCase() !== "UL" && prevlist.nodeName.toUpperCase() !== "OL"))
        continue;
    } else if (linode.previousSibling?.nodeType !== Node.ELEMENT_NODE || linode.previousSibling?.nodeName.toLowerCase() !== 'li')
      continue;

    // Don't select partial nodes when our selection starts in a list within that node
    if (startliparent && linode !== startliparent && linode.contains(startliparent))
      continue;

    if (!updatePathForNextNode(path, linode))
      addable.push(linode);
  }

  // Find the nodes that can be removed a level
  path = [];
  for (const linode of linodes) {
    if (!linode.isContentEditable)
      continue;

    const parent = linode.parentNode;
    if (!parent || !domlevel.findParent(parent, "li", scope))
      continue;

    // Don't select partial nodes when our selection starts in a list within that node
    if (linode !== startliparent && linode.contains(startliparent))
      continue;

    if (!updatePathForNextNode(path, linode))
      removeable.push(linode);
  }

  return { addable: addable, removeable: removeable };
}
