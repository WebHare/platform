import { encodeString } from "@webhare/std";
import * as domlevel from "./domlevel";

// Get a plain text interpretation of the current rte contents
export function getOuterPlain(node: Node): string {
  if (domlevel.testType(node, [domlevel.NodeType.element, domlevel.NodeType.documentFragment] as const)) {
    // Don't return contents of certain elements
    if (['script', 'style'].includes(node.nodeName.toLowerCase()))
      return '';

    // Return certain elements as-is
    if (['br', 'hr', 'img'].includes(node.nodeName.toLowerCase()))
      return getNodeXML(node);

    const nodes = [];

    // Leave some element tags
    if (['blockquote', 'table', 'tbody', 'tr', 'th', 'td'].includes(node.nodeName.toLowerCase()))
      nodes.push('<' + node.nodeName.toLowerCase() + getNodeXMLAttributes(node as Element) + '>');

    // Get subnode texts
    for (let subnode = node.firstChild; subnode; subnode = subnode.nextSibling)
      nodes.push(getOuterPlain(subnode));

    // Add newline after certain elements
    if (['blockquote', 'div', 'dd', 'dt', 'fieldset', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'p', 'pre'].includes(node.nodeName.toLowerCase()))
      nodes.push('<br/>');

    // Leave some element tags
    if (['blockquote', 'table', 'tbody', 'tr', 'th', 'td'].includes(node.nodeName.toLowerCase()))
      nodes.push('</' + node.nodeName.toLowerCase() + '>');

    return nodes.join('');
  }
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
    if (!node.nodeValue)
      return '';
    let value = encodeString(node.nodeValue, 'attribute');

    // Replace newlines with <br> nodes within pre elements
    let nodeitr = node.parentNode;
    for (; nodeitr; nodeitr = nodeitr.parentNode)
      if (node.nodeName.toLowerCase() === 'pre')
        break;
    if (nodeitr)
      value = value.replaceAll('\r\n', '\n')   // Replace \r\n with \n
        .replaceAll('\r', '\n')     // Replace \r with \n
        .replaceAll('\n', '<br/>'); // Replace \n with <br/>

    return value;
  }
  return '';
}


function getNodeXML(node: Node, inner?: boolean): string {
  if (!node)
    return '';

  const s = [];
  switch (node.nodeType) {
    case Node.DOCUMENT_NODE:
      if (!inner)
        s.push('<html><body>');
      s.push(getNodeXML((node as Document).body, true));
      if (!inner)
        s.push('</body></html>');
      break;
    case Node.ELEMENT_NODE: {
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
    case Node.TEXT_NODE:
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
