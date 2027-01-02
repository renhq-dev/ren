import {
  BOOTSTRAP_SCRIPTS,
  DATA_SCRIPT_TYPES,
  HTML_NS,
  isInteractiveSvgAnimation,
  isSafeSmilTimingList,
  MATHML_NS,
  SVG_ANIMATIONS,
  SVG_NS,
  XLINK_NS,
  type VisualMode,
} from "@ren/protocol/ren/visual-policy";
import { t } from "../i18n/runtime";
import { openExternalUrl } from "../links";
import { MORE_CONTRAST_QUERY, prefersMoreContrast, subscribeMediaQuery } from "../platform/media";
import { onSurfaceChange } from "../surface";
import { stripVisualBridge } from "./visualBridge";
import { cssValueIsSafe, sanitizeInlineStyle, sanitizeStylesheet } from "./visualCss";
import { isSafeCssUrl, VISUAL_ROOT_CLASS } from "./visualCssPolicy";
import { sanitizeVisualDraftText } from "./visualInteract";
import {
  ARIA_OR_DATA_ATTR,
  BASE_SHADOW_CSS,
  DROP_ELEMENTS,
  isAllowedHtmlAttr,
  isAllowedVisualElement,
  MATHML_ATTRIBUTES,
  OPEN_TAGS,
  safeImageSrc,
  safeLinkHref,
  safeSvgHref,
  SVG_ANIMATABLE_ATTRS,
  SVG_ATTRIBUTES,
} from "./visualShadowPolicy";
import { formatVisualThemeCss, readBlackVisualThemeVars } from "./visualTheme";

export interface SanitizedVisual {
  css: string;
  themeEnd?: number;
  content: DocumentFragment;
}

export interface VisualAnalysis {
  mode: VisualMode;
  visual: SanitizedVisual | null;
}

const CSS_SCAN =
  /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:-webkit-)?(?:image-set|cross-fade)\(|(?:-moz-)?element\(|(?:src|image|expression)\(|url\(\s*(?:"((?:[^"\\]|\\.)*)"\s*|'((?:[^'\\]|\\.)*)'\s*|([^)\s]+)\s*)?\)|url\(/gi;

export function detectVisualMode(doc: Document): VisualMode {
  for (const meta of Array.from(doc.querySelectorAll("meta[name]"))) {
    const name = meta.getAttribute("name")?.trim().toLowerCase();
    const content = meta.getAttribute("content")?.trim().toLowerCase();
    if (name === "ren-visual-mode" && content === "interactive") return "interactive";
  }
  for (const script of Array.from(doc.querySelectorAll("script"))) {
    if (script.namespaceURI === HTML_NS && BOOTSTRAP_SCRIPTS.has(script.getAttribute("id") ?? "")) {
      continue;
    }
    const type = (script.getAttribute("type") ?? "").trim().toLowerCase();
    if (!DATA_SCRIPT_TYPES.has(type)) return "interactive";
  }
  if (doc.querySelector("canvas")) return "interactive";
  for (const el of Array.from(doc.querySelectorAll("*"))) {
    let attrName: string | null = null;
    let begin: string | null = null;
    let end: string | null = null;
    for (const attr of Array.from(el.attributes)) {
      const lower = attr.name.toLowerCase();
      if (lower.startsWith("on")) return "interactive";
      if (lower === "attributename") attrName = attr.value;
      else if (lower === "begin") begin = attr.value;
      else if (lower === "end") end = attr.value;
    }
    if (isInteractiveSvgAnimation(el.localName, attrName, begin, end)) {
      return "interactive";
    }
  }
  return "static";
}

function styleSources(doc: Document): { sheet: string; isTheme: boolean }[] {
  const sheets: { sheet: string; isTheme: boolean }[] = [];
  for (const style of Array.from(doc.querySelectorAll("style"))) {
    if (style.closest("noscript")) continue;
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
    const {
      cssRules: nested,
      style,
    }: CSSRule & { cssRules?: CSSRuleList; style?: CSSStyleDeclaration } = rule;
    if (nested && !rulesAreSafe(nested)) return false;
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
    } else if (ARIA_OR_DATA_ATTR.test(name)) {
      value = attr.value;
    } else if (ns === HTML_NS) {
      if (!isAllowedHtmlAttr(element, lower)) continue;
      if (lower === "href") value = safeLinkHref(value);
      else if (lower === "src") value = element === "img" ? safeImageSrc(value) : null;
    } else if (ns === SVG_NS) {
      if (!SVG_ATTRIBUTES.has(name)) continue;
      if (lower === "href" || lower === "xlink:href") value = safeSvgHref(element, value);
      else if (lower === "attributename") {
        if (!SVG_ANIMATABLE_ATTRS.has(value.trim())) return false;
      } else if (
        SVG_ANIMATIONS.has(element) &&
        (lower === "begin" || lower === "end") &&
        !isSafeSmilTimingList(value)
      ) {
        value = null;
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

function isElement(node: EventTarget): node is Element {
  return "nodeType" in node && node.nodeType === 1;
}

function cloneTree(fromRoot: Node, intoRoot: Node, target: Document): void {
  const stack: { node: Node; into: Node }[] = [];
  const pushChildren = (parent: Node, into: Node) => {
    const children = parent.childNodes;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) stack.push({ node: child, into });
    }
  };
  pushChildren(fromRoot, intoRoot);
  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    const { node, into } = item;
    if (node.nodeType === 3) {
      into.appendChild(target.createTextNode(node.textContent ?? ""));
      continue;
    }
    if (!isElement(node)) continue;
    const el = node;
    const ns = el.namespaceURI ?? "";
    if (ns !== HTML_NS && ns !== SVG_NS && ns !== MATHML_NS) continue;
    const name = el.localName;
    if (DROP_ELEMENTS.has(name) || (ns === HTML_NS && name === "title")) continue;
    if (!isAllowedVisualElement(ns, name)) {
      pushChildren(el, into);
      continue;
    }
    const out = target.createElementNS(ns, name);
    if (!copyAttributes(el, out, ns)) continue;
    into.appendChild(out);
    pushChildren(el, out);
  }
}

let cachedThemeRaw: string | null = null;
let cachedThemeClean: string | null = null;
let cachedThemeSheetCtor: unknown = null;

function sanitizeVerifiedSheet(sheet: string, isTheme: boolean): string | null {
  const sheetCtor = (globalThis as { CSSStyleSheet?: unknown }).CSSStyleSheet;
  if (isTheme && sheet === cachedThemeRaw && sheetCtor === cachedThemeSheetCtor) {
    return cachedThemeClean;
  }
  const clean = sanitizeStylesheet(sheet);
  const verified = clean && verifyCss(clean) ? clean : null;
  if (isTheme) {
    cachedThemeRaw = sheet;
    cachedThemeClean = verified;
    cachedThemeSheetCtor = sheetCtor;
  }
  return verified;
}

export function sanitizeVisual(source: Document, target: Document): SanitizedVisual {
  const root = target.createElement("div");
  const body = (source as { body?: HTMLElement | null }).body ?? null;
  if (body) {
    copyAttributes(body, root, HTML_NS);
    root.removeAttribute("id");
    cloneTree(body, root, target);
  }
  root.className = [VISUAL_ROOT_CLASS, root.getAttribute("class") ?? ""].join(" ").trim();
  const content = target.createDocumentFragment();
  content.appendChild(root);

  const sanitizedSheets: string[] = [];
  let themeEnd: number | undefined;
  for (const { sheet, isTheme } of styleSources(source)) {
    const clean = sanitizeVerifiedSheet(sheet, isTheme);
    if (!clean) continue;
    sanitizedSheets.push(clean);
    if (isTheme && themeEnd === undefined) {
      themeEnd = sanitizedSheets.join("\n").length;
    }
  }
  const css = sanitizedSheets.join("\n");
  return { css, ...(themeEnd !== undefined ? { themeEnd } : {}), content };
}

export function analyzeVisual(
  html: string,
  fetchToken: string,
  preStripped?: string | null,
): VisualAnalysis {
  const stripped = preStripped !== undefined ? preStripped : stripVisualBridge(html, fetchToken);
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
    if (!isElement(node)) continue;
    if (node.hasAttribute("data-ren-draft") || OPEN_TAGS.has(node.localName.toLowerCase()))
      return false;
  }
  return true;
}

function draftControlIn(path: readonly EventTarget[], boundary: EventTarget): Element | null {
  for (const node of path) {
    if (node === boundary) return null;
    if (isElement(node) && node.hasAttribute("data-ren-draft")) return node;
  }
  return null;
}

function isDisabledDraftControl(el: Element): boolean {
  if ("disabled" in el && el.disabled === true) return true;
  if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") return true;
  try {
    return typeof el.matches === "function" && el.matches(":disabled");
  } catch {
    return false;
  }
}

function linkIn(path: readonly EventTarget[], boundary: EventTarget): Element | null {
  for (const node of path) {
    if (node === boundary) return null;
    if (!isElement(node)) continue;
    const el = node;
    if (
      (el.localName === "a" || el.localName === "area") &&
      (el.hasAttribute("href") || el.hasAttributeNS(XLINK_NS, "href"))
    ) {
      return el;
    }
  }
  return null;
}

interface MountVisualShadowOptions {
  onAddDraft?: ((text: string) => void) | undefined;
}

export function mountVisualShadow(
  host: HTMLElement,
  visual: SanitizedVisual,
  options?: MountVisualShadowOptions,
): () => void {
  const doc = host.ownerDocument;
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const base = doc.createElement("style");
  base.textContent = BASE_SHADOW_CSS;
  const sheet = doc.createElement("style");
  const win = doc.defaultView;
  const syncSurface = () => {
    const blackCss =
      visual.themeEnd !== undefined
        ? formatVisualThemeCss(
            ":host",
            readBlackVisualThemeVars(doc, {
              highContrast: prefersMoreContrast(win ?? undefined),
            }),
          )
        : null;
    sheet.textContent =
      blackCss && visual.themeEnd !== undefined
        ? `${visual.css.slice(0, visual.themeEnd)}\n${blackCss}${visual.css.slice(visual.themeEnd)}`
        : visual.css;
  };
  syncSurface();
  root.replaceChildren(base, sheet, visual.content.cloneNode(true));

  const visualRoot = root.querySelector<HTMLElement>(`.${VISUAL_ROOT_CLASS}`);
  const MO =
    (win as { MutationObserver?: typeof MutationObserver } | null)?.MutationObserver ??
    (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
  let surfaceMo: MutationObserver | null = null;
  if (visual.themeEnd !== undefined && MO) {
    surfaceMo = new MO(syncSurface);
    surfaceMo.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ["data-surface"],
    });
  }
  const offSurface = visual.themeEnd !== undefined ? onSurfaceChange(syncSurface) : null;
  const offContrast =
    visual.themeEnd !== undefined
      ? subscribeMediaQuery(MORE_CONTRAST_QUERY, syncSurface, win ? { host: win } : undefined)
      : null;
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
      if (addedLabel) el.setAttribute("aria-label", t("timeline.visual.scrollableRegion"));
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
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    const draftControl = draftControlIn(path, root);
    if (draftControl) {
      if (!event.isTrusted) return;
      if ("button" in event && typeof event.button === "number" && event.button !== 0) return;
      if (isDisabledDraftControl(draftControl)) return;
      const text = sanitizeVisualDraftText(draftControl.getAttribute("data-ren-draft"));
      if (!text) return;
      event.preventDefault();
      options?.onAddDraft?.(text);
      return;
    }
    const link = linkIn(path, root);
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
    offContrast?.();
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
  const root: (ShadowRoot & { getSelection?: () => Selection | null }) | null | undefined =
    host?.shadowRoot;
  return ranged(root?.getSelection?.());
}
