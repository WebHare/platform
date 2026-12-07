import { encodeString } from "@webhare/std";
import * as domlevel from "./domlevel";

// Get a plain text interpretation of the current rte contents
export function getOuterPlain(node: Node): string {
  if (domlevel.testType(node, [domlevel.NodeType.element, domlevel.NodeType.documentFragment] as const)) {
    // Don't return contents of certain elements
    if (('|script|style|').indexOf('|' + node.nodeName.toLowerCase() + '|') >= 0)
      return '';

    // Return certain elements as-is
    if (('|br|hr|img|').indexOf('|' + node.nodeName.toLowerCase() + '|') >= 0)
      return getNodeXML(node);

    const nodes = [];

    // Leave some element tags
    if (('|blockquote|table|tbody|tr|th|td|').indexOf('|' + node.nodeName.toLowerCase() + '|') >= 0)
      nodes.push('<' + node.nodeName.toLowerCase() + getNodeXMLAttributes(node as Element) + '>');

    // Get subnode texts
    for (let subnode = node.firstChild; subnode; subnode = subnode.nextSibling)
      nodes.push(getOuterPlain(subnode));

    // Add newline after certain elements
    if (('|blockquote|div|dd|dt|fieldset|form|h1|h2|h3|h4|h5|h6|li|p|pre|').indexOf('|' + node.nodeName.toLowerCase() + '|') >= 0)
      nodes.push('<br/>');

    // Leave some element tags
    if (('|blockquote|table|tbody|tr|th|td|').indexOf('|' + node.nodeName.toLowerCase() + '|') >= 0)
      nodes.push('</' + node.nodeName.toLowerCase() + '>');

    return nodes.join('');
  }
  if (node.nodeType === 3 || node.nodeType === 4) {
    if (!node.nodeValue)
      return '';
    let value = encodeString(node.nodeValue, 'attribute');

    // Replace newlines with <br> nodes within pre elements
    let nodeitr = node.parentNode;
    for (; nodeitr; nodeitr = nodeitr.parentNode)
      if (('|pre|').indexOf('|' + node.nodeName.toLowerCase() + '|') >= 0)
        break;
    if (nodeitr)
      value = value.split('\r\n').join('\n')   // Replace \r\n with \n
        .split('\r').join('\n')     // Replace \r with \n
        .split('\n').join('<br/>'); // Replace \n with <br/>

    return value;
  }
  return '';
}


function getNodeXML(node: Node, inner?: boolean): string {
  if (!node)
    return '';

  const s = [];
  switch (node.nodeType) {
    case 9: // document
      if (!inner)
        s.push('<html><body>');
      s.push(getNodeXML((node as Document).body, true));
      if (!inner)
        s.push('</body></html>');
      break;
    case 1: { // element
      const elt = node as Element;
      if (!elt.childNodes.length) {
        if (!inner)
          s.push('<' + elt.nodeName.toLowerCase() + getNodeXMLAttributes(elt) + '/>');
      } else {
        if (!inner)
          s.push('<' + elt.nodeName.toLowerCase() + getNodeXMLAttributes(elt) + '>');
        for (let child = elt.firstChild; child; child = child.nextSibling)
          s.push(getNodeXML(child, false));
        if (!inner)
          s.push('</' + elt.nodeName.toLowerCase() + '>');
      }
      break;
    }
    case 3: // text
      if (node.nodeValue)
        s.push(encodeString(node.nodeValue, 'attribute'));
      break;
  }
  return s.join('');
}

function getNodeXMLAttributes(node: Element) {
  const s = [];
  for (let i = 0; i < node.attributes.length; ++i)
    s.push(' ' + node.attributes[i].nodeName.toLowerCase() + '="' + encodeString(node.attributes[i].nodeValue || "", 'attribute') + '"');
  return s.join('');
}
