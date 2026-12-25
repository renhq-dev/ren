import { openExternalUrl } from "../links";
import { onSurfaceChange } from "../surface";
import { stripVisualBridge } from "./visualBridge";
import { formatVisualThemeCss, readBlackVisualThemeVars } from "./visualTheme";
import {
  cssValueIsSafe,
  isSafeCssUrl,
  sanitizeInlineStyle,
  sanitizeStylesheet,
  VISUAL_ROOT_CLASS,
} from "./visualCss";

type VisualMode = "static" | "interactive";

export interface SanitizedVisual {
  css: string;
  themeEnd?: number;
  content: DocumentFragment;
}

export interface VisualAnalysis {
  mode: VisualMode;
  visual: SanitizedVisual | null;
}

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
const XLINK_NS = "http://www.w3.org/1999/xlink";

const BOOTSTRAP_SCRIPTS = new Set(["ren-visual-links"]);
const DATA_SCRIPT_TYPES = new Set(["application/json", "application/ld+json"]);
const IMAGE_SRC = /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,[a-z0-9+/]*={0,2}$/i;
const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const OPEN_TAGS = new Set([
  "a",
  "area",
  "summary",
  "details",
  "label",
  "input",
  "button",
  "select",
  "textarea",
  "option",
]);

const BASE_CSS = `:host{all:initial;display:block;position:relative;color-scheme:dark;container-type:inline-size;font-family:system-ui,sans-serif;font-size:16px;line-height:normal;color:CanvasText;text-align:start;-webkit-text-size-adjust:100%}
.${VISUAL_ROOT_CLASS}{display:block;box-sizing:border-box;max-width:100%;overflow-x:auto;user-select:text;-webkit-user-select:text}
[data-ren-scroll-region="true"]:focus{outline:none}
[data-ren-scroll-region="true"]:focus-visible{outline:2px solid var(--ring,#6396d6);outline-offset:-2px}
@media(forced-colors:active){[data-ren-scroll-region="true"]:focus-visible{outline:2px solid Highlight}}`;

const DROP = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "param",
  "base",
  "meta",
  "link",
  "noscript",
  "noembed",
  "noframes",
  "template",
  "canvas",
  "video",
  "audio",
  "source",
  "track",
  "portal",
  "fencedframe",
  "slot",
  "dialog",
  "xmp",
  "plaintext",
  "annotation-xml",
  "handler",
  "listener",
  "cursor",
  "font-face",
  "tref",
  "discard",
]);

const HTML_GLOBAL = new Set([
  "id",
  "class",
  "title",
  "lang",
  "dir",
  "hidden",
  "tabindex",
  "role",
  "translate",
  "width",
  "height",
  "align",
  "valign",
]);

const HTML_ELEMENTS: Record<string, string[]> = {
  a: ["href", "hreflang", "rel"],
  abbr: [],
  address: [],
  area: ["href", "alt", "shape", "coords"],
  article: [],
  aside: [],
  b: [],
  bdi: [],
  bdo: [],
  blockquote: [],
  br: [],
  button: ["type", "name", "value", "disabled"],
  caption: [],
  center: [],
  cite: [],
  code: [],
  col: ["span"],
  colgroup: ["span"],
  data: ["value"],
  datalist: [],
  dd: [],
  del: ["datetime"],
  details: ["open", "name"],
  dfn: [],
  div: [],
  dl: [],
  dt: [],
  em: [],
  fieldset: ["disabled", "name"],
  figcaption: [],
  figure: [],
  footer: [],
  h1: [],
  h2: [],
  h3: [],
  h4: [],
  h5: [],
  h6: [],
  header: [],
  hgroup: [],
  hr: [],
  i: [],
  img: ["src", "alt", "loading", "decoding"],
  input: [
    "type",
    "name",
    "value",
    "checked",
    "disabled",
    "readonly",
    "placeholder",
    "min",
    "max",
    "step",
    "list",
    "maxlength",
    "minlength",
    "multiple",
    "pattern",
    "required",
    "size",
  ],
  ins: ["datetime"],
  kbd: [],
  label: ["for"],
  legend: [],
  li: ["value"],
  main: [],
  map: ["name"],
  mark: [],
  menu: [],
  meter: ["value", "min", "max", "low", "high", "optimum"],
  nav: [],
  ol: ["start", "reversed", "type"],
  optgroup: ["label", "disabled"],
  option: ["value", "selected", "disabled", "label"],
  output: ["for", "name"],
  p: [],
  pre: [],
  progress: ["value", "max"],
  q: [],
  rp: [],
  rt: [],
  ruby: [],
  s: [],
  samp: [],
  search: [],
  section: [],
  select: ["name", "multiple", "disabled", "required", "size"],
  small: [],
  span: [],
  strong: [],
  sub: [],
  summary: [],
  sup: [],
  table: ["border", "cellpadding", "cellspacing"],
  tbody: [],
  td: ["colspan", "rowspan", "headers", "scope", "abbr"],
  textarea: [
    "name",
    "rows",
    "cols",
    "placeholder",
    "disabled",
    "readonly",
    "maxlength",
    "minlength",
    "required",
    "wrap",
  ],
  tfoot: [],
  th: ["colspan", "rowspan", "headers", "scope", "abbr"],
  thead: [],
  time: ["datetime"],
  tr: [],
  u: [],
  ul: [],
  var: [],
  wbr: [],
};

const SVG_ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "textPath",
  "title",
  "desc",
  "linearGradient",
  "radialGradient",
  "stop",
  "pattern",
  "clipPath",
  "mask",
  "marker",
  "filter",
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feDisplacementMap",
  "feDistantLight",
  "feDropShadow",
  "feFlood",
  "feFuncA",
  "feFuncB",
  "feFuncG",
  "feFuncR",
  "feGaussianBlur",
  "feImage",
  "feMerge",
  "feMergeNode",
  "feMorphology",
  "feOffset",
  "fePointLight",
  "feSpecularLighting",
  "feSpotLight",
  "feTile",
  "feTurbulence",
  "image",
  "a",
  "switch",
  "foreignObject",
  "animate",
  "animateTransform",
  "animateMotion",
  "mpath",
  "set",
]);

const SVG_PRESENTATION = [
  "transform",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "d",
  "points",
  "width",
  "height",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-miterlimit",
  "opacity",
  "color",
  "display",
  "visibility",
  "overflow",
  "clip-path",
  "clip-rule",
  "mask",
  "filter",
  "marker-start",
  "marker-mid",
  "marker-end",
  "offset",
  "stop-color",
  "stop-opacity",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "baseline-shift",
  "letter-spacing",
  "word-spacing",
  "text-decoration",
  "writing-mode",
  "dx",
  "dy",
  "rotate",
  "vector-effect",
  "shape-rendering",
  "text-rendering",
  "image-rendering",
  "color-interpolation",
  "color-interpolation-filters",
  "mix-blend-mode",
  "isolation",
  "paint-order",
  "pointer-events",
  "flood-color",
  "flood-opacity",
  "lighting-color",
  "class",
];

const SVG_ATTRIBUTES = new Set([
  ...SVG_PRESENTATION,
  "id",
  "lang",
  "tabindex",
  "role",
  "viewBox",
  "preserveAspectRatio",
  "pathLength",
  "clipPathUnits",
  "maskUnits",
  "maskContentUnits",
  "filterUnits",
  "primitiveUnits",
  "markerWidth",
  "markerHeight",
  "markerUnits",
  "refX",
  "refY",
  "orient",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "patternUnits",
  "patternContentUnits",
  "patternTransform",
  "textLength",
  "lengthAdjust",
  "startOffset",
  "method",
  "spacing",
  "side",
  "in",
  "in2",
  "result",
  "stdDeviation",
  "operator",
  "k1",
  "k2",
  "k3",
  "k4",
  "mode",
  "values",
  "type",
  "tableValues",
  "slope",
  "intercept",
  "amplitude",
  "exponent",
  "kernelMatrix",
  "order",
  "divisor",
  "bias",
  "targetX",
  "targetY",
  "edgeMode",
  "kernelUnitLength",
  "preserveAlpha",
  "surfaceScale",
  "diffuseConstant",
  "specularConstant",
  "specularExponent",
  "azimuth",
  "elevation",
  "pointsAtX",
  "pointsAtY",
  "pointsAtZ",
  "limitingConeAngle",
  "scale",
  "xChannelSelector",
  "yChannelSelector",
  "radius",
  "baseFrequency",
  "numOctaves",
  "seed",
  "stitchTiles",
  "z",
  "attributeName",
  "attributeType",
  "begin",
  "dur",
  "end",
  "min",
  "max",
  "restart",
  "repeatCount",
  "repeatDur",
  "calcMode",
  "keyTimes",
  "keySplines",
  "keyPoints",
  "from",
  "to",
  "by",
  "additive",
  "accumulate",
  "path",
  "origin",
  "href",
  "xlink:href",
  "xml:space",
  "focusable",
]);

const SVG_ANIMATIONS = new Set(["animate", "animateTransform", "animateMotion", "set"]);
const ANIMATABLE = new Set(SVG_PRESENTATION.filter((name) => name !== "class"));
const SVG_IMAGE_HREF = new Set(["image", "feImage"]);

const MATHML_ELEMENTS = new Set([
  "math",
  "mi",
  "mn",
  "mo",
  "ms",
  "mtext",
  "mrow",
  "msup",
  "msub",
  "msubsup",
  "mfrac",
  "msqrt",
  "mroot",
  "mtable",
  "mtr",
  "mtd",
  "mspace",
  "mpadded",
  "mphantom",
  "mstyle",
  "munder",
  "mover",
  "munderover",
  "mmultiscripts",
  "mprescripts",
  "none",
  "semantics",
  "annotation",
  "merror",
]);

const MATHML_ATTRIBUTES = new Set([
  "id",
  "class",
  "dir",
  "display",
  "displaystyle",
  "scriptlevel",
  "mathvariant",
  "mathsize",
  "mathcolor",
  "mathbackground",
  "linethickness",
  "stretchy",
  "fence",
  "separator",
  "lspace",
  "rspace",
  "accent",
  "accentunder",
  "form",
  "movablelimits",
  "largeop",
  "symmetric",
  "minsize",
  "maxsize",
  "width",
  "height",
  "depth",
  "voffset",
  "columnalign",
  "rowalign",
  "columnspan",
  "rowspan",
  "encoding",
]);

const ARIA_OR_DATA = /^(?:aria|data)-[a-z0-9_.-]+$/;

export function detectVisualMode(doc: Document): VisualMode {
  for (const meta of Array.from(doc.querySelectorAll("meta[name]"))) {
    const name = meta.getAttribute("name")?.trim().toLowerCase();
    const content = meta.getAttribute("content")?.trim().toLowerCase();
    if (name === "ren-visual-mode" && content === "interactive") return "interactive";
  }
  for (const script of Array.from(doc.querySelectorAll("script"))) {
    if (BOOTSTRAP_SCRIPTS.has(script.getAttribute("id") ?? "")) continue;
    const type = (script.getAttribute("type") ?? "").trim().toLowerCase();
    if (!DATA_SCRIPT_TYPES.has(type)) return "interactive";
  }
  if (doc.querySelector("canvas")) return "interactive";
  for (const el of Array.from(doc.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.toLowerCase().startsWith("on")) return "interactive";
    }
  }
  return "static";
}

export function safeLinkHref(raw: string): string | null {
  const value = raw.trim();
  if (value.startsWith("#")) return value;
  try {
    const url = new URL(value);
    return LINK_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function safeImageSrc(raw: string): string | null {
  const value = raw.replace(/[\t\n\f\r ]/g, "");
  return IMAGE_SRC.test(value) ? value : null;
}

function safeSvgHref(element: string, raw: string): string | null {
  const value = raw.trim();
  if (element === "a") return safeLinkHref(value);
  if (value.startsWith("#")) return value;
  return SVG_IMAGE_HREF.has(element) ? safeImageSrc(value) : null;
}

function styleSources(doc: Document): { sheet: string; isTheme: boolean }[] {
  const sheets: { sheet: string; isTheme: boolean }[] = [];
  for (const style of Array.from(doc.querySelectorAll("style"))) {
    const type = (style.getAttribute("type") ?? "").trim().toLowerCase();
    if (type && type !== "text/css") continue;
    const id = style.getAttribute("id");
    if (id === "ren-visual-fit") continue;
    const text = style.textContent;
    const media = (style.getAttribute("media") ?? "").trim();
    const sheet = media && media.toLowerCase() !== "all" ? `@media ${media}{${text}}` : text;
    sheets.push({ sheet, isTheme: id === "ren-visual-theme" });
  }
  return sheets;
}

const CSS_SCAN =
  /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:-webkit-)?(?:image-set|cross-fade)\(|url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]*))\s*\)|url\(/gi;

function declarationsAreSafe(text: string, font: boolean): boolean {
  for (const match of text.matchAll(CSS_SCAN)) {
    const head = match[0][0];
    if (head === '"' || head === "'") continue;
    if (!/^url\(.*\)$/is.test(match[0])) return false;
    const raw = (match.at(1) ?? match.at(2) ?? match.at(3) ?? "").replace(/\\(.)/g, "$1");
    if (!isSafeCssUrl(raw, font ? "font" : "image")) return false;
  }
  return true;
}

function rulesAreSafe(rules: CSSRuleList): boolean {
  for (const rule of Array.from(rules)) {
    const text = rule.cssText;
    if (/^@import\b/i.test(text)) return false;
    const nested = (rule as { cssRules?: CSSRuleList }).cssRules;
    if (nested && !rulesAreSafe(nested)) return false;
    const style = (rule as { style?: CSSStyleDeclaration }).style;
    if (style && !declarationsAreSafe(style.cssText, /^@font-face\b/i.test(text))) return false;
    if (!style && !nested && !declarationsAreSafe(text, false)) return false;
  }
  return true;
}

export function verifyCss(css: string): boolean {
  const Sheet = (globalThis as { CSSStyleSheet?: new () => CSSStyleSheet }).CSSStyleSheet;
  if (!css || !Sheet) return true;
  let sheet: CSSStyleSheet;
  try {
    sheet = new Sheet();
    sheet.replaceSync(css);
  } catch {
    return true;
  }
  return rulesAreSafe(sheet.cssRules);
}

function copyAttributes(source: Element, out: Element, ns: string): boolean {
  const element = source.localName;
  for (const attr of Array.from(source.attributes)) {
    const name = attr.name;
    const lower = name.toLowerCase();
    if (lower.startsWith("on")) continue;
    let value: string | null = attr.value;
    if (lower === "style") {
      value = sanitizeInlineStyle(value) || null;
    } else if (ARIA_OR_DATA.test(name)) {
      value = attr.value;
    } else if (ns === HTML_NS) {
      if (
        !HTML_GLOBAL.has(lower) &&
        !(Object.hasOwn(HTML_ELEMENTS, element) && HTML_ELEMENTS[element].includes(lower))
      )
        continue;
      if (lower === "href") value = safeLinkHref(value);
      else if (lower === "src") value = element === "img" ? safeImageSrc(value) : null;
    } else if (ns === SVG_NS) {
      if (!SVG_ATTRIBUTES.has(name)) continue;
      if (lower === "href" || lower === "xlink:href") value = safeSvgHref(element, value);
      else if (lower === "attributename") {
        if (!ANIMATABLE.has(value.trim())) return false;
      } else if (value.includes("(") && !cssValueIsSafe(value)) value = null;
    } else {
      if (!MATHML_ATTRIBUTES.has(lower)) continue;
      if (value.includes("(") && !cssValueIsSafe(value)) value = null;
    }
    if (value === null) continue;
    try {
      if (attr.namespaceURI === XLINK_NS) out.setAttributeNS(XLINK_NS, "xlink:href", value);
      else out.setAttribute(name, value);
    } catch {
      continue;
    }
  }
  if (ns === SVG_NS && SVG_ANIMATIONS.has(element)) {
    const target = source.getAttribute("attributeName");
    if (element !== "animateMotion" && !target) return false;
  }
  return true;
}

function allowed(ns: string, name: string): boolean {
  if (ns === HTML_NS) return Object.hasOwn(HTML_ELEMENTS, name);
  if (ns === SVG_NS) return SVG_ELEMENTS.has(name);
  return MATHML_ELEMENTS.has(name);
}

export function sanitizeVisual(source: Document, target: Document): SanitizedVisual {
  const cloneChildren = (from: Node, into: Node) => {
    for (const child of Array.from(from.childNodes)) {
      const copy = cloneNode(child);
      if (copy) into.appendChild(copy);
    }
  };

  const cloneNode = (node: Node): Node | null => {
    if (node.nodeType === 3) return target.createTextNode((node as Text).data);
    if (node.nodeType !== 1) return null;
    const el = node as Element;
    const ns = el.namespaceURI ?? "";
    if (ns !== HTML_NS && ns !== SVG_NS && ns !== MATHML_NS) return null;
    const name = el.localName;
    if (DROP.has(name) || (ns === HTML_NS && name === "title")) return null;
    if (!allowed(ns, name)) {
      const fragment = target.createDocumentFragment();
      cloneChildren(el, fragment);
      return fragment;
    }
    const out = target.createElementNS(ns, name);
    if (!copyAttributes(el, out, ns)) return null;
    cloneChildren(el, out);
    return out;
  };

  const root = target.createElement("div");
  const body = (source as { body?: HTMLElement | null }).body ?? null;
  if (body) {
    copyAttributes(body, root, HTML_NS);
    root.removeAttribute("id");
    cloneChildren(body, root);
  }
  root.className = [VISUAL_ROOT_CLASS, root.getAttribute("class") ?? ""].join(" ").trim();
  const content = target.createDocumentFragment();
  content.appendChild(root);

  const sanitizedSheets: string[] = [];
  let themeEnd: number | undefined;
  for (const { sheet, isTheme } of styleSources(source)) {
    const clean = sanitizeStylesheet(sheet);
    if (!clean || !verifyCss(clean)) continue;
    sanitizedSheets.push(clean);
    if (isTheme && themeEnd === undefined) {
      themeEnd = sanitizedSheets.join("\n").length;
    }
  }
  const css = sanitizedSheets.join("\n");
  return { css, ...(themeEnd !== undefined ? { themeEnd } : {}), content };
}

export function analyzeVisual(html: string, fetchToken: string): VisualAnalysis {
  const stripped = stripVisualBridge(html, fetchToken);
  const Parser = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
  if (stripped === null || !Parser || typeof document === "undefined") {
    return { mode: "interactive", visual: null };
  }
  try {
    const doc = new Parser().parseFromString(stripped, "text/html");
    const mode = detectVisualMode(doc);
    return { mode, visual: mode === "static" ? sanitizeVisual(doc, document) : null };
  } catch {
    return { mode: "interactive", visual: null };
  }
}

export function visualPathOpens(path: readonly EventTarget[], boundary: EventTarget): boolean {
  for (const node of path) {
    if (node === boundary) return true;
    const name = (node as { localName?: unknown }).localName;
    if (typeof name === "string" && OPEN_TAGS.has(name.toLowerCase())) return false;
  }
  return true;
}

function linkIn(path: readonly EventTarget[], boundary: EventTarget): Element | null {
  for (const node of path) {
    if (node === boundary) return null;
    const el = node as Element;
    if (typeof el.localName !== "string" || typeof el.getAttribute !== "function") continue;
    if (
      (el.localName === "a" || el.localName === "area") &&
      (el.hasAttribute("href") || el.hasAttributeNS(XLINK_NS, "href"))
    ) {
      return el;
    }
  }
  return null;
}

export function mountVisualShadow(host: HTMLElement, visual: SanitizedVisual): () => void {
  const doc = host.ownerDocument;
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const base = doc.createElement("style");
  base.textContent = BASE_CSS;
  const sheet = doc.createElement("style");
  const syncSurface = () => {
    const blackCss =
      visual.themeEnd !== undefined
        ? formatVisualThemeCss(":host", readBlackVisualThemeVars(doc))
        : null;
    sheet.textContent =
      blackCss && visual.themeEnd !== undefined
        ? `${visual.css.slice(0, visual.themeEnd)}\n${blackCss}${visual.css.slice(visual.themeEnd)}`
        : visual.css;
  };
  syncSurface();
  root.replaceChildren(base, sheet, visual.content.cloneNode(true));

  const visualRoot = root.querySelector<HTMLElement>(`.${VISUAL_ROOT_CLASS}`);
  const win = doc.defaultView;
  const MO =
    (win as { MutationObserver?: typeof MutationObserver } | null)?.MutationObserver ??
    (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
  let surfaceMo: MutationObserver | null = null;
  if (visual.themeEnd !== undefined && MO && doc.documentElement) {
    surfaceMo = new MO(syncSurface);
    surfaceMo.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ["data-surface"],
    });
  }
  const offSurface = visual.themeEnd !== undefined ? onSurfaceChange(syncSurface) : null;
  const RO =
    (win as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver ??
    (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
  const readComputed =
    win && typeof win.getComputedStyle === "function"
      ? (el: Element) => win.getComputedStyle(el)
      : typeof getComputedStyle === "function"
        ? (el: Element) => getComputedStyle(el)
        : null;
  const isHorizontallyScrollable = (el: HTMLElement): boolean => {
    if (el === visualRoot) return true;
    const style = (el as { style?: CSSStyleDeclaration }).style;
    const inlineX = style?.overflowX || style?.overflow;
    if (inlineX === "auto" || inlineX === "scroll" || inlineX === "overlay") return true;
    if (!readComputed) return false;
    const ox = readComputed(el).overflowX;
    return ox === "auto" || ox === "scroll" || ox === "overlay";
  };

  interface ManagedScrollRegion {
    addedTabIndex: boolean;
    addedRole: boolean;
    addedLabel: boolean;
  }
  const managed = new Map<HTMLElement, ManagedScrollRegion>();
  const observed = new Set<HTMLElement>();
  const restoreManaged = (el: HTMLElement, state: ManagedScrollRegion) => {
    if (state.addedTabIndex) el.removeAttribute("tabindex");
    if (state.addedRole) el.removeAttribute("role");
    if (state.addedLabel) el.removeAttribute("aria-label");
    el.removeAttribute("data-ren-scroll-region");
    managed.delete(el);
  };
  const syncElementOverflow = (el: HTMLElement) => {
    const overflows =
      el.clientWidth > 0 && el.scrollWidth - el.clientWidth > 1 && isHorizontallyScrollable(el);
    const existing = managed.get(el);
    if (overflows) {
      if (existing) return;
      const addedTabIndex = !el.hasAttribute("tabindex");
      const addedRole = !el.hasAttribute("role");
      const addedLabel = !el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby");
      if (addedTabIndex) el.setAttribute("tabindex", "0");
      if (addedRole) el.setAttribute("role", "region");
      if (addedLabel) el.setAttribute("aria-label", "Scrollable visual");
      el.setAttribute("data-ren-scroll-region", "true");
      managed.set(el, { addedTabIndex, addedRole, addedLabel });
    } else if (existing) {
      restoreManaged(el, existing);
    }
  };

  let ro: ResizeObserver | null = null;
  const syncOverflow = () => {
    if (!visualRoot) return;
    const candidates: HTMLElement[] = [visualRoot];
    for (const node of Array.from(visualRoot.querySelectorAll<HTMLElement>("*"))) {
      if (isHorizontallyScrollable(node)) candidates.push(node);
    }
    const candidateSet = new Set(candidates);
    for (const [el, state] of Array.from(managed.entries())) {
      if (!candidateSet.has(el) || !el.isConnected) restoreManaged(el, state);
    }
    for (const el of candidates) {
      if (ro && !observed.has(el)) {
        ro.observe(el);
        observed.add(el);
      }
      syncElementOverflow(el);
    }
  };
  ro = visualRoot && RO ? new RO(syncOverflow) : null;
  syncOverflow();

  const onClick = (event: Event) => {
    const link = linkIn(event.composedPath(), root);
    if (!link || event.defaultPrevented) return;
    const href = (link.getAttribute("href") ?? link.getAttributeNS(XLINK_NS, "href") ?? "").trim();
    if (href.toLowerCase().startsWith("mailto:")) return;
    event.preventDefault();
    if (href.startsWith("#")) {
      let id = href.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch {
        return;
      }
      root.getElementById(id)?.scrollIntoView({ block: "nearest" });
      return;
    }
    openExternalUrl(href);
  };
  const onSubmit = (event: Event) => event.preventDefault();
  root.addEventListener("click", onClick);
  root.addEventListener("submit", onSubmit);
  root.addEventListener("toggle", syncOverflow, true);
  return () => {
    surfaceMo?.disconnect();
    offSurface?.();
    ro?.disconnect();
    managed.clear();
    observed.clear();
    root.removeEventListener("click", onClick);
    root.removeEventListener("submit", onSubmit);
    root.removeEventListener("toggle", syncOverflow, true);
    root.replaceChildren();
  };
}

export function shadowSelectionActive(host: Element | undefined): boolean {
  const win =
    host?.ownerDocument.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  const ranged = (sel: Selection | null | undefined) =>
    Boolean(sel && (sel.type === "Range" || !sel.isCollapsed));
  if (ranged(win?.getSelection())) return true;
  const root = host?.shadowRoot;
  const getShadowSelection =
    root && "getSelection" in root && typeof root.getSelection === "function"
      ? (root.getSelection as (this: ShadowRoot) => Selection | null)
      : undefined;
  return ranged(root && getShadowSelection ? getShadowSelection.call(root) : undefined);
}
