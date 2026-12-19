/* Shows non-breaking spaces and soft hyphens while an editor shows its formatting.

   The 'wh-rtd-markers' font (rtd-markers.woff2, declared in richeditor.scss) only has glyphs for those characters, so
   putting it first in a font-family list changes how they look and nothing else. CSS can't prepend a font to whatever
   font-family applies to an element, so we copy every rule in the page that sets a font-family into a stylesheet of
   our own, with our font prepended.

   The selector of a copy is limited to editors that show their formatting in a way that doesn't change its
   specificity. As our stylesheet comes after those of the page, a copy overrules its original, and the copies overrule
   each other exactly like their originals do.

   Not copied, so without markers: fonts set by a stylesheet of another origin (which we can't read), by a style
   attribute, by a 'font' shorthand that uses var(), or inside an anonymous @layer (a copy would be a new layer, which
   overrules the named ones).
*/

const markerFont = "wh-rtd-markers";
const inFormattedEditor = ":where(.wh-rtd-formatting, .wh-rtd-formatting *)";
const inheritedFontProperty = "--wh-rtd-inheritedfont";
const cssWideKeywords = ["inherit", "initial", "unset", "revert", "revert-layer"];

/* The rules that only hold other rules, with a condition. Not every browser has all of these, and using a missing one
   with instanceof throws */
const conditionalGroupTypes = ["CSSMediaRule", "CSSSupportsRule", "CSSContainerRule", "CSSLayerBlockRule", "CSSScopeRule"].
  map(name => (globalThis as Record<string, unknown>)[name]).
  filter(type => typeof type === "function") as Array<abstract new () => CSSGroupingRule>;

let markerSheet: CSSStyleSheet | undefined;

function getFontFamilyOverride(style: CSSStyleDeclaration): string {
  const value = style.getPropertyValue("font-family").trim();
  if (!value || cssWideKeywords.includes(value.toLowerCase()))
    return "";

  const priority = style.getPropertyPriority("font-family");
  return `font-family:${markerFont},${value}${priority ? ` !${priority}` : ""};`;
}

/** Split a selector list at its top level commas */
function splitSelectorList(list: string): string[] {
  const selectors = [];
  let depth = 0, start = 0, quote = "";
  for (let pos = 0; pos < list.length; ++pos) {
    const char = list[pos];
    if (char === "\\")
      ++pos; //skip the escaped character
    else if (quote)
      quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'")
      quote = char;
    else if (char === "(" || char === "[")
      ++depth;
    else if (char === ")" || char === "]")
      --depth;
    else if (char === "," && !depth) {
      selectors.push(list.substring(start, pos));
      start = pos + 1;
    }
  }
  selectors.push(list.substring(start));
  return selectors.map(selector => selector.trim());
}

/** Limit a selector list to the elements in an editor that shows its formatting. The :where() is added to the subject of
    every selector, which doesn't change their specificity. (A selector that ends with a pseudo-element becomes invalid.
    That only drops the copy: such an element still inherits the font of the element it belongs to) */
function limitToFormattedEditors(selectorList: string): string {
  return splitSelectorList(selectorList).map(selector => selector + inFormattedEditor).join(",");
}

function isConditionalGroup(rule: CSSRule): rule is CSSGroupingRule {
  return conditionalGroupTypes.some(type => rule instanceof type);
}

/** Is this a group of declarations that follows a nested rule, or is directly inside a nested @media? */
function isNestedDeclarations(rule: CSSRule): rule is CSSRule & { style: CSSStyleDeclaration } {
  return rule.constructor.name === "CSSNestedDeclarations";
}

function copyFontRules(rules: CSSRuleList): string {
  let css = "";
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      const override = getFontFamilyOverride(rule.style);
      if (override)
        css += `${limitToFormattedEditors(rule.selectorText)}{${override}}`;

      /* A style rule's own rules are nested rules. Keep their parent as it is: it may match an element around the
         editor. Their own selectors are limited when we copy them */
      const nested = copyFontRules(rule.cssRules);
      if (nested)
        css += `${rule.selectorText}{${nested}}`;
    } else if (isNestedDeclarations(rule)) {
      const override = getFontFamilyOverride(rule.style);
      if (override)
        css += `&${inFormattedEditor}{${override}}`;
    } else if (rule instanceof CSSImportRule) {
      if (rule.layerName === "" || !rule.styleSheet)
        continue; //an anonymous layer, see below

      let imported = copySheetFontRules(rule.styleSheet);
      if (imported && rule.layerName)
        imported = `@layer ${rule.layerName}{${imported}}`;
      if (imported && rule.media.mediaText)
        imported = `@media ${rule.media.mediaText}{${imported}}`;
      css += imported;
    } else if (isConditionalGroup(rule)) {
      if (rule instanceof CSSLayerBlockRule && !rule.name)
        continue; //We can't add to an anonymous layer. A copy would be a new layer, that overrules all earlier layers

      const body = copyFontRules(rule.cssRules);
      if (body) //keep the rule's own condition (eg. '@media (max-width: 600px)'): the text before its block
        css += `${rule.cssText.substring(0, rule.cssText.indexOf("{"))}{${body}}`;
    }
  }
  return css;
}

function copySheetFontRules(sheet: CSSStyleSheet): string {
  let rules;
  try {
    rules = sheet.cssRules;
  } catch {
    return ""; //We can't read stylesheets from other origins (eg. a font service). Those rarely style elements
  }
  return copyFontRules(rules);
}

function updateMarkerFontRules() {
  markerSheet ??= new CSSStyleSheet;
  if (!document.adoptedStyleSheets.includes(markerSheet))
    document.adoptedStyleSheets.push(markerSheet);

  /* The first rule is for an editor whose font isn't set by a rule that we can copy, eg. because it inherits the font
     of the page around it. Having no specificity, it loses from every rule that does set the editor's font */
  let css = `:where(.wh-rtd-formatting){font-family:${markerFont},var(${inheritedFontProperty});}`;
  /* The browser's own stylesheet, which we can't read either, gives these elements a monospace font. The second
     'monospace' keeps their font size: browsers use a smaller size for a font-family that is only 'monospace' */
  css += `:where(.wh-rtd-formatting) :where(code,kbd,samp,pre,tt){font-family:${markerFont},monospace,monospace;}`;
  for (const sheet of document.styleSheets) //these don't include our own stylesheet, which is an adopted one
    css += copySheetFontRules(sheet);

  markerSheet.replaceSync(css);
}

/** Show or hide the markers for non-breaking spaces and soft hyphens
    @param body - Body node of the editor, which has the class 'wh-rtd-formatting' while it shows its formatting
    @param show - Whether to show the markers */
export function setMarkerFont(body: HTMLElement, show: boolean) {
  if (!show) {
    body.style.removeProperty(inheritedFontProperty);
    return;
  }

  //Read the stylesheets again every time: an editor that's added later brings the stylesheets of its RTD type
  updateMarkerFontRules();
  if (body.parentElement)
    body.style.setProperty(inheritedFontProperty, getComputedStyle(body.parentElement).fontFamily);
}
