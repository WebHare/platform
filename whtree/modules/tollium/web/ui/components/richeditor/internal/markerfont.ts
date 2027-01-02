/* Shows non-breaking spaces and soft hyphens while an editor shows its formatting.

   The 'wh-rtd-markers' font (rtd-markers.woff2, declared in richeditor.scss) only has glyphs for those characters, so
   putting it first in a font-family list changes how they look and nothing else. CSS can't prepend a font to whatever
   font-family applies to an element, so we copy every rule in the page that sets a font-family into a stylesheet of
   our own, with our font prepended.

   The selector of a copy is limited to editors that show their formatting in a way that doesn't change its
   specificity. As our stylesheet comes after those of the page, a copy overrules its original, and the copies overrule
   each other exactly like their originals do.

   A 'font' shorthand that uses var() doesn't tell us its font-family. A var() in the place of the font-family is
   copied as it is. A var() that holds the whole shorthand, as most RTD styles have (eg. 'font: var(--rtd-text-font)'),
   is replaced by a variable of our own ('--wh-rtd-fontfamily-rtd-text-font'). We copy every declaration of the
   original variable as a declaration of ours with only its font-family, and with the same selector. Our variable then
   cascades and inherits exactly like the original, so every element gets the font-family of its own value of the
   variable, also where a style declares that variable again (eg. for tables). Other var()s (eg. one for the size) are
   replaced by their values in the editor whose formatting is shown.

   Not copied, so without markers: fonts set by a stylesheet of another origin (which we can't read), by a style
   attribute, or inside an anonymous @layer (a copy would be a new layer, which overrules the named ones).
*/

const markerFont = "wh-rtd-markers";
const inFormattedEditor = ":where(.wh-rtd-formatting, .wh-rtd-formatting *)";
const inheritedFontProperty = "--wh-rtd-inheritedfont";
const cssWideKeywords = ["inherit", "initial", "unset", "revert", "revert-layer"];
/* '::' starts a pseudo-element, and so does a single ':' for the pseudo-elements from CSS2 */
const pseudoElementSelector = /::|:(before|after|first-line|first-letter)\b/i;

/* The rules that only hold other rules, with a condition. Not every browser has all of these, and using a missing one
   with instanceof throws */
const conditionalGroupTypes = ["CSSMediaRule", "CSSSupportsRule", "CSSContainerRule", "CSSLayerBlockRule", "CSSScopeRule"].
  map(name => (globalThis as Record<string, unknown>)[name]).
  filter(type => typeof type === "function") as Array<abstract new () => CSSGroupingRule>;

/* Our variable with the font-family of a variable that holds a 'font' shorthand is this prefix with the name of that
   variable without its '--', eg. '--wh-rtd-fontfamily-rtd-text-font' for '--rtd-text-font' */
const familyVarPrefix = "--wh-rtd-fontfamily-";
/* Stands in for a var() while we parse a 'font' shorthand */
const varPlaceholder = "wh-rtd-var-";

let markerSheet: CSSStyleSheet | undefined;

/* The style of the editor whose formatting is shown, to resolve the var()s with that we can't copy */
let varContext: CSSStyleDeclaration | undefined;

/* The variables that 'font' shorthands use, also through other variables. We copy their declarations */
let fontVars = new Set<string>();

/** Find the var()s in a value that aren't inside another var()
    @returns The position of each var() and the position after its closing parenthesis */
function findVars(value: string): Array<{ start: number; end: number }> {
  const vars = [];
  for (let start = value.indexOf("var("); start >= 0; start = value.indexOf("var(", start)) {
    let depth = 0, end = start + 3;
    for (; end < value.length; ++end)
      if (value[end] === "(")
        ++depth;
      else if (value[end] === ")" && !--depth)
        break;

    vars.push({ start, end: end + 1 });
    start = end + 1;
  }
  return vars;
}

/** Get the name and the fallback of a var() */
function parseVar(varText: string): { name: string; fallback: string | null } {
  const args = varText.substring(4, varText.endsWith(")") ? varText.length - 1 : varText.length);
  const comma = args.indexOf(",");
  return comma >= 0 ? { name: args.substring(0, comma).trim(), fallback: args.substring(comma + 1).trim() } : { name: args.trim(), fallback: null };
}

/** Get the names of all variables a value uses, also those in the fallbacks of var()s */
function getVarNames(value: string): string[] {
  return [...value.matchAll(/var\(\s*(--[^\s,)]+)/g)].map(match => match[1]);
}

/** Replace the var()s in a value with their values in the editor, or their fallbacks
    @returns The value without var()s, or an empty string if a var() has no value and no fallback */
function resolveVars(value: string): string {
  for (let tries = 0; tries < 20; ++tries) { //a variable may refer to itself
    const start = value.lastIndexOf("var("); //the last one has no var()s inside it
    if (start < 0)
      return value;

    const { end } = findVars(value.substring(start))[0];
    const { name, fallback } = parseVar(value.substring(start, start + end));
    const replacement = varContext?.getPropertyValue(name).trim() || fallback;
    if (!replacement)
      return "";
    value = value.substring(0, start) + replacement + value.substring(start + end);
  }
  return "";
}

/** Get the font-family of a 'font' shorthand without var()s
    @returns The font-family, or an empty string if this isn't a valid 'font' shorthand */
function parseFontFamily(font: string): string {
  const parsed = document.createElement("span").style;
  parsed.font = font;
  return parsed.fontFamily;
}

/** Get the font-family of a 'font' shorthand, or of a variable that holds one
    @returns The font-family, which may use var()s, or an empty string if we can't tell */
function getShorthandFontFamily(value: string): string {
  value = value.trim();
  if (cssWideKeywords.includes(value.toLowerCase()))
    return value;

  const vars = findVars(value);
  if (vars.length === 1 && vars[0].start === 0 && vars[0].end === value.length) {
    /* The variable holds the whole shorthand. Use our variable for its font-family, which we declare wherever the
       variable is declared. Its fallback is for an element where we couldn't copy the variable (eg. because it's set
       by a style attribute) */
    const { name, fallback } = parseVar(value);
    const fallbackFamily = fallback !== null ? getShorthandFontFamily(fallback) : parseFontFamily(resolveVars(value));
    return `var(${familyVarPrefix}${name.substring(2)}${fallbackFamily ? `,${fallbackFamily}` : ""})`;
  }

  /* Parse the shorthand with a placeholder font for every var(). If that works, the var()s are in the place of the
     font-family and can stay. Otherwise (eg. a var() for the size), use the values the var()s have in the editor */
  let withPlaceholders = value;
  for (let idx = vars.length - 1; idx >= 0; --idx)
    withPlaceholders = withPlaceholders.substring(0, vars[idx].start) + varPlaceholder + idx + withPlaceholders.substring(vars[idx].end);

  const fontFamily = parseFontFamily(withPlaceholders);
  if (fontFamily)
    return fontFamily.replace(new RegExp(`${varPlaceholder}(\\d+)`, "g"), (_, idx) => value.substring(vars[Number(idx)].start, vars[Number(idx)].end));

  const resolved = resolveVars(value);
  return resolved ? parseFontFamily(resolved) : "";
}

/** Get the font-family set by a style, also when a 'font' shorthand sets it with a var(). Most RTD styles do that, eg.
    'font: var(--rtd-text-font)', and the browser then doesn't know the font-family of the style itself, only that of
    each element it applies to */
function getFontFamily(style: CSSStyleDeclaration): string {
  const fontFamily = style.getPropertyValue("font-family").trim();
  if (fontFamily)
    return fontFamily;

  const font = style.getPropertyValue("font");
  return font.includes("var(") ? getShorthandFontFamily(font) : "";
}

/** Copy the declarations of the variables in fontVars as declarations of our variables, with only their font-family */
function getFontVarDeclarations(style: CSSStyleDeclaration): string {
  let css = "";
  for (const name of Array.from(style)) {
    if (!fontVars.has(name))
      continue;

    const fontFamily = getShorthandFontFamily(style.getPropertyValue(name));
    if (fontFamily) {
      const priority = style.getPropertyPriority(name);
      css += `${familyVarPrefix}${name.substring(2)}:${fontFamily}${priority ? ` !${priority}` : ""};`;
    }
  }
  return css;
}

/* A CSS-wide keyword (eg. 'inherit') is copied as it is: the marker font then comes from the parent. Skipping it would
   let a copy of another rule with the same specificity win, where the original of this rule came after that rule */
function getFontFamilyOverride(style: CSSStyleDeclaration): string {
  const value = getFontFamily(style);
  if (!value)
    return "";

  const priority = style.getPropertyPriority("font-family") || style.getPropertyPriority("font");
  const fonts = cssWideKeywords.includes(value.toLowerCase()) ? value : `${markerFont},${value}`;
  return `font-family:${fonts}${priority ? ` !${priority}` : ""};`;
}

/** Split a selector list at its top level commas. Exported for the tests */
export function splitSelectorList(list: string): string[] {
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
    every selector, which doesn't change their specificity. Selectors for a pseudo-element are left out: a :where() after
    a pseudo-element is invalid, which would drop the whole copy, and a pseudo-element inherits the font of its element
    anyway
    @returns The limited selector list, or an empty string if no selectors are left */
function limitToFormattedEditors(selectorList: string): string {
  return splitSelectorList(selectorList).
    filter(selector => !pseudoElementSelector.test(selector)).
    map(selector => selector + inFormattedEditor).join(",");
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
      const selectors = override ? limitToFormattedEditors(rule.selectorText) : "";
      if (selectors)
        css += `${selectors}{${override}}`;

      /* The declarations of variables that 'font' shorthands use get our variables next to them. Keep the selector as it
         is: the variable may be declared on an element around the editor */
      const fontVarDeclarations = getFontVarDeclarations(rule.style);
      if (fontVarDeclarations)
        css += `${rule.selectorText}{${fontVarDeclarations}}`;

      /* A style rule's own rules are nested rules. Keep their parent as it is: it may match an element around the
         editor. Their own selectors are limited when we copy them */
      const nested = copyFontRules(rule.cssRules);
      if (nested)
        css += `${rule.selectorText}{${nested}}`;
    } else if (isNestedDeclarations(rule)) {
      const override = getFontFamilyOverride(rule.style);
      if (override)
        css += `&${inFormattedEditor}{${override}}`;

      const fontVarDeclarations = getFontVarDeclarations(rule.style);
      if (fontVarDeclarations)
        css += `&{${fontVarDeclarations}}`;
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

function getSheetRules(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    return null; //We can't read stylesheets from other origins (eg. a font service). Those rarely style elements
  }
}

function copySheetFontRules(sheet: CSSStyleSheet): string {
  const rules = getSheetRules(sheet);
  return rules ? copyFontRules(rules) : "";
}

/** Find the variables that 'font' shorthands use, also through other variables (eg. '--rtd-text-font' in a table may be
    'var(--rtd-table-font)') */
function collectFontVars(sheets: CSSStyleSheet[]): Set<string> {
  const used = new Set<string>();
  const references = new Map<string, string[]>();
  const visit = (rules: CSSRuleList | null) => {
    for (const rule of rules ?? []) {
      if ("style" in rule && rule.style instanceof CSSStyleDeclaration) {
        for (const name of getVarNames(rule.style.getPropertyValue("font")))
          used.add(name);
        for (const name of Array.from(rule.style))
          if (name.startsWith("--"))
            references.set(name, [...references.get(name) ?? [], ...getVarNames(rule.style.getPropertyValue(name))]);
      }
      if (rule instanceof CSSImportRule && rule.styleSheet)
        visit(getSheetRules(rule.styleSheet));
      else if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList)
        visit(rule.cssRules);
    }
  };
  for (const sheet of sheets)
    visit(getSheetRules(sheet));

  const pending = [...used];
  for (let name = pending.pop(); name; name = pending.pop())
    for (const ref of references.get(name) ?? [])
      if (!used.has(ref)) {
        used.add(ref);
        pending.push(ref);
      }
  return used;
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
  const sheets = [...document.styleSheets]; //these don't include our own stylesheet, which is an adopted one
  fontVars = collectFontVars(sheets);
  for (const sheet of sheets)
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
  varContext = getComputedStyle(body);
  updateMarkerFontRules();
  varContext = undefined;
  if (body.parentElement)
    body.style.setProperty(inheritedFontProperty, getComputedStyle(body.parentElement).fontFamily);
}
