import { Lexer, Marked, marked, Renderer, type Token, type Tokens, type TokensList } from "marked";
import DOMPurify, {
  type Config as DOMPurifyConfig,
  type DOMPurify as DOMPurifyInstance,
} from "dompurify";
import { createByteLru } from "../byteLru";
import { formatThreadLinkLabel, parseThreadHref } from "../daemon/threadLinks";
import { i18n, t } from "../i18n/runtime";
import {
  classifyFileLinkKind,
  fileBaseName,
  fileLinkWithRange,
  formatLineRange,
  isAbsoluteFsPath,
  isLocalPath,
  isVideoPath,
  parseFileHref,
  resolvePosixPath,
  safeDecode,
  THREAD_LINK_CLASS,
  type FileLink,
} from "../links";
import {
  isEdgeRoutePathname,
  isLocalImageUrl,
  parseLocalVideoQueryPath,
} from "../platform/edgeContract";
import { hasControlChar, parseHttpUrlAgainstApp, resolveImageUrl } from "./imageUrl";
import { CODE_TAB, isFencedCode, type VideoSegment } from "./segments";
import { PENDING_LINK_HREF } from "./streamingMarkdown";

const TRUST_ATTR = "data-ren-trust";
const TRUST_PREFIX = globalThis.crypto.randomUUID();

interface TrustedElement {
  tag: string;
  attrs: Readonly<Record<string, string>>;
}

type RenderMode =
  | { kind: "timeline" | "stream" | "isolated"; remote: boolean; cwd: string | null }
  | { kind: "document"; ctx: DocumentMarkdownContext };

interface ActiveRender {
  trusted: Map<string, TrustedElement> | null;
  document: (DocumentMarkdownContext & { inHeading: boolean }) | null;
  remote: boolean;
  cwd: string | null;
}

let active: ActiveRender = { trusted: null, document: null, remote: false, cwd: null };
let trustedSeq = 0;

function withTrustedRender<T>(mode: RenderMode, run: () => T): T {
  const prev = active;
  active = {
    trusted: getPurify() ? new Map() : null,
    document: mode.kind === "document" ? { ...mode.ctx, inHeading: false } : null,
    remote: mode.kind !== "document" && mode.remote,
    cwd: mode.kind === "document" ? null : mode.cwd,
  };
  try {
    return run();
  } finally {
    active = prev;
  }
}

function registerTrustedAttrs(tag: string, attrs: Readonly<Record<string, string>>): string {
  if (active.trusted !== null) {
    const id = `${TRUST_PREFIX}:${++trustedSeq}`;
    active.trusted.set(id, { tag: tag.toUpperCase(), attrs });
    return [TRUST_ATTR, '="', id, '"'].join("");
  }
  return Object.entries(attrs)
    .map(([name, value]) => [name, '="', escapeAttr(value), '"'].join(""))
    .join(" ");
}

function remoteImageFile(href: string): FileLink | null {
  const trimmed = href.trim();
  if (!trimmed || hasControlChar(trimmed) || /^[\\/]{2}/.test(trimmed)) return null;
  const file = parseFileHref(trimmed);
  if (file) return hasControlChar(file.path) ? null : file;
  if (!isAbsoluteFsPath(trimmed)) return null;
  const rawPath = trimmed.split(/[?#]/)[0] ?? "";
  const normalized = resolvePosixPath("/", safeDecode(rawPath));
  if (hasControlChar(normalized) || isEdgeRoutePathname(normalized)) return null;
  const resolvedUrl = parseHttpUrlAgainstApp(trimmed);
  if (
    resolvedUrl &&
    (resolvedUrl.crossHostRelative || isEdgeRoutePathname(resolvedUrl.normalizedPath))
  ) {
    return null;
  }
  if (isLocalImageUrl(trimmed)) return null;
  return { path: trimmed, line: null, endLine: null };
}

export function resolveImageSrc(href: string, remote = false): string {
  return resolveImageUrl(href, { kind: "markdown", remote });
}

const renderer = createBaseMarkdownRenderer();

renderer.image = ({ href, text }) => {
  const file = active.remote
    ? remoteImageFile(href)
    : (parseFileHref(href) ??
      (isLocalPath(href) ? { path: href, line: null, endLine: null } : null));
  if (file && !hasControlChar(file.path) && isVideoPath(file.path))
    return renderFileLink(file, escapeAttr(text || ""), text || "");
  const altAttr = escapeAttr(text || "");
  if (active.remote && file) {
    const trust = registerTrustedAttrs("IMG", { "data-remote-image-path": file.path });
    return `<img ${trust} alt="${altAttr}" decoding="async" />`;
  }
  const src = resolveImageSrc(href, active.remote);
  if (!src) {
    const trust = registerTrustedAttrs("IMG", { "data-image-blocked": "true" });
    return `<img alt="${altAttr}" ${trust} decoding="async" />`;
  }
  return `<img src="${escapeAttr(src)}" alt="${altAttr}" decoding="async" />`;
};

const SAFE_LINK_HREF = /^(?:https?:\/\/|mailto:|#)/i;

function safeTimelineHref(href: string): string | null {
  const trimmed = href.trim();
  return !hasControlChar(trimmed) && SAFE_LINK_HREF.test(trimmed) ? trimmed : null;
}

function opensNewTab(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function renderAnchor(href: string | null, label: string): string {
  if (!href) return `<a>${label}</a>`;
  const target = opensNewTab(href) ? ' target="_blank" rel="noopener noreferrer"' : "";
  return `<a href="${escapeAttr(href)}"${target}>${label}</a>`;
}

function applyAnchorHref(anchor: HTMLAnchorElement, href: string | null): void {
  if (href) anchor.setAttribute("href", href);
  else anchor.removeAttribute("href");
  if (href && opensNewTab(href)) {
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noopener noreferrer");
  } else {
    anchor.removeAttribute("target");
    anchor.removeAttribute("rel");
  }
}

function hasLineAnnotation(label: string, line: number): boolean {
  return new RegExp(`(?:[:#]L?|\\bL|\\blines?\\s+)${line}(?!\\d)`, "i").test(label);
}

function fileLinkLabel(
  link: FileLink,
  rawLabel: string,
  labelHtml: string,
  markRange = false,
): string {
  const range = formatLineRange(link);
  const plain = rawLabel.trim();
  const generic = !plain || /^(?:file:\/\/|sandbox:\/)/i.test(plain) || plain === link.path;
  if (generic) {
    return escapeAttr(range ? `${fileBaseName(link.path)}:${range}` : fileBaseName(link.path));
  }
  if (!range || (link.line != null && hasLineAnnotation(plain, link.line))) return labelHtml;
  return markRange
    ? `${labelHtml}<span class="ren-file-range">:${range}</span>`
    : `${labelHtml}:${range}`;
}

interface DocumentFileLink extends FileLink {
  fragment?: string | null;
}

export type DocumentMarkdownLinkTarget =
  | { kind: "anchor"; href: string }
  | { kind: "external"; href: string }
  | { kind: "file"; link: DocumentFileLink };

export type DocumentMarkdownImageTarget =
  | { kind: "external"; src: string }
  | { kind: "local"; src: string }
  | { kind: "remote"; path: string }
  | { kind: "video"; link: DocumentFileLink }
  | { kind: "blocked" };

interface DocumentMarkdownContext {
  baseDir: string;
  hostMode: "local" | "remote" | "unresolved";
  slugCounts: Map<string, number>;
  resolveLink: (href: string, baseDir: string) => DocumentMarkdownLinkTarget | null;
  resolveImage: (
    href: string,
    baseDir: string,
    hostMode: "local" | "remote" | "unresolved",
  ) => DocumentMarkdownImageTarget;
  nextHeadingSlug: (text: string, counts: Map<string, number>) => string;
}

function fileLinkMeta(link: DocumentFileLink, label: string) {
  const range = formatLineRange(link);
  const fragment = !link.line && link.fragment ? link.fragment : null;
  const description = range
    ? `${link.path}:${range}`
    : fragment
      ? `${link.path}#${fragment}`
      : link.path;
  const attrs: Record<string, string> = { "data-file-path": link.path };
  const folder = !link.line && (link.path.endsWith("/") || label.trimEnd().endsWith("/"));
  if (folder) attrs["data-file-folder"] = "";
  if (link.line) attrs["data-file-line"] = String(link.line);
  if (link.endLine) attrs["data-file-line-end"] = String(link.endLine);
  if (fragment) attrs["data-file-fragment"] = fragment;
  attrs.translate = "no";
  attrs["data-file-kind"] = classifyFileLinkKind(link.path, folder);
  return { attrs, description };
}

function renderFileLink(
  link: DocumentFileLink,
  labelHtml: string,
  rawLabel: string,
  markRange = false,
): string {
  const label = fileLinkLabel(link, rawLabel, labelHtml, markRange);
  const { attrs: trusted, description } = fileLinkMeta(link, label.replace(/<[^>]*>/g, ""));
  const attrs = [
    `type="button"`,
    `class="ren-file-link"`,
    registerTrustedAttrs("button", trusted),
    `aria-description="${escapeAttr(description)}"`,
  ];
  return `<button ${attrs.join(" ")}>${label}</button>`;
}

export function renderVideoFileBlock(video: VideoSegment): string | null {
  const path = parseLocalVideoQueryPath(video.src);
  if (!path || !isAbsoluteFsPath(path) || hasControlChar(path) || !isVideoPath(path)) return null;
  return withTrustedRender({ kind: "timeline", remote: false, cwd: null }, () => {
    const link = { path, line: null, endLine: null };
    const button = renderFileLink(link, escapeAttr(video.caption), video.caption);
    return sanitizeHtml(`<p>${button}</p>`);
  });
}

function renderThreadLink(threadRef: string, labelHtml: string, imageOnly: boolean): string {
  const label = imageOnly
    ? labelHtml
    : formatThreadLinkLabel(labelHtml.replace(/^(\s*(?:<[^>]+>\s*)*)@+/, "$1"));
  const trust = registerTrustedAttrs("button", { "data-thread-id": threadRef });
  return `<button type="button" class="${THREAD_LINK_CLASS}" ${trust}>${label === "@" ? escapeAttr(t("timeline.markdown.threadMentionFallback")) : label}</button>`;
}

function relativeFileLink(href: string, cwd: string | null): FileLink | null {
  if (!cwd || !isAbsoluteFsPath(cwd) || hasControlChar(href)) return null;
  const [rawPath, fragment] = href.trim().split("#", 2);
  if (!rawPath || /[?&]/.test(rawPath)) return null;
  const relative = safeDecode(rawPath);
  if (relative.startsWith("/") || /[:\\]/.test(relative) || hasControlChar(relative)) return null;
  const path = resolvePosixPath(cwd, relative);
  if (path === "/") return null;
  return fileLinkWithRange(path, fragment ?? "");
}

renderer.link = function ({ href, tokens }) {
  const label = this.parser.parseInline(tokens);
  if (href === PENDING_LINK_HREF) return `<a class="ren-pending-link">${label}</a>`;
  const threadRef = parseThreadHref(href);
  if (threadRef)
    return renderThreadLink(threadRef, label, tokens.length === 1 && tokens[0]?.type === "image");
  const file = parseFileHref(href) ?? relativeFileLink(href, active.cwd);
  if (file && !hasControlChar(file.path)) {
    return renderFileLink(file, label, tokens.map((token) => token.raw).join(""));
  }
  return renderAnchor(safeTimelineHref(href), label);
};

const baseTableRenderer = new Renderer();

function createBaseMarkdownRenderer(): Renderer {
  const next = new Renderer();
  next.br = () => "<br>\n";
  next.codespan = function (token) {
    const rendered = baseTableRenderer.codespan.call(this, token);
    const attrs = registerTrustedAttrs("code", { translate: "no" });
    return rendered.replace(">", [" ", attrs, ">"].join(""));
  };
  next.table = function (token) {
    return `<div class="ren-table-wrap">${baseTableRenderer.table.call(this, token).trimEnd()}</div>\n`;
  };
  next.tablecell = function ({ tokens, header, align }) {
    const content = this.parser.parseInline(tokens);
    const tag = header ? "th" : "td";
    const attrs = [header ? 'scope="col"' : "", align ? `align="${escapeAttr(align)}"` : ""].filter(
      Boolean,
    );
    return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${content}</${tag}>\n`;
  };
  next.checkbox = ({ checked }) =>
    `<input ${registerTrustedAttrs("input", {
      type: "checkbox",
      "aria-label": t("timeline.markdown.task"),
      disabled: "",
      ...(checked ? { checked: "" } : {}),
    })}>`;
  next.list = function ({ ordered, start, items }) {
    const first = Number(start);
    const body = items.map((item, index) =>
      renderListItem(item, ordered ? first + index : null, (tokens) => this.parser.parse(tokens)),
    );
    if (!ordered) return `<ul>\n${body.join("")}</ul>\n`;
    return `<ol${first === 1 ? "" : ` start="${first}"`}>\n${body.join("")}</ol>\n`;
  };
  return next;
}

const LIST_CODE_CLASS = "ren-list-code";
const HTML_BLOCK_CLASS = "ren-html-block";
const TASK_ITEM_CLASS = "ren-task";
const BLOCK_FIRST_ITEM_CLASS = "ren-block-first";
const ITEM_TEXT_TOKENS = new Set(["text", "paragraph", "checkbox"]);
const RESERVED_MARKER_DIGITS = 2;

function renderListItem(
  item: Tokens.ListItem,
  number: number | null,
  parse: (tokens: Token[]) => string,
): string {
  const body = item.tokens.map((token, index) => {
    if (isFencedCode(token)) {
      const lang = (token.lang ?? "").split(/\s+/)[0] ?? "";
      const trust = registerTrustedAttrs("div", { "data-lang": lang });
      return `<div class="${LIST_CODE_CLASS}" ${trust}>${parse([{ ...token, text: token.text.replaceAll(CODE_TAB, "\t") }])}</div>\n`;
    }
    const before = index > 0 ? item.tokens[index - 1]?.type : undefined;
    const followsBlock = before !== undefined && before !== "text" && before !== "checkbox";
    return parse([token.type === "text" && followsBlock ? { ...token, type: "paragraph" } : token]);
  });
  const extraDigits = number === null ? 0 : String(number).length - RESERVED_MARKER_DIGITS;
  const first = item.tokens.find((token) => token.type !== "space");
  const classes = [
    item.task ? TASK_ITEM_CLASS : "",
    first && !ITEM_TEXT_TOKENS.has(first.type) ? BLOCK_FIRST_ITEM_CLASS : "",
  ].filter(Boolean);
  const attrs = [
    classes.length > 0 ? ` class="${classes.join(" ")}"` : "",
    extraDigits > 0
      ? ` ${registerTrustedAttrs("li", Object.fromEntries([["style", ["margin-left:", `${extraDigits}ch`].join(" ")]]))}`
      : "",
  ].join("");
  return `<li${attrs}>${body.join("")}</li>\n`;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

marked.use({
  gfm: true,
  breaks: true,
  renderer,
  tokenizer: { del: (src) => (src.startsWith("~~") ? false : undefined) },
});

const documentRenderer = createBaseMarkdownRenderer();

documentRenderer.heading = function ({ tokens, depth }) {
  const ctx = active.document;
  if (!ctx) return `<h${depth}>${this.parser.parseInline(tokens)}</h${depth}>\n`;
  const prev = ctx.inHeading;
  ctx.inHeading = true;
  try {
    return `<h${depth}>${this.parser.parseInline(tokens)}</h${depth}>\n`;
  } finally {
    ctx.inHeading = prev;
  }
};

documentRenderer.link = function ({ href, tokens }) {
  const label = this.parser.parseInline(tokens);
  const ctx = active.document;
  const resolved = ctx && href ? ctx.resolveLink(href, ctx.baseDir) : null;
  if (resolved?.kind === "file") {
    return renderFileLink(
      resolved.link,
      label,
      tokens.map((token) => token.raw).join(""),
      ctx?.inHeading ?? false,
    );
  }
  return renderAnchor(resolved?.href ?? null, label);
};

documentRenderer.image = ({ href, text }) => {
  const altAttr = escapeAttr(text || "");
  const ctx = active.document;
  const resolved = ctx
    ? ctx.resolveImage(href, ctx.baseDir, ctx.hostMode)
    : { kind: "blocked" as const };
  if (resolved.kind === "video") {
    return renderFileLink(resolved.link, altAttr, text || "");
  }
  if (resolved.kind === "remote") {
    const trust = registerTrustedAttrs("img", { "data-remote-image-path": resolved.path });
    return `<img ${trust} alt="${altAttr}" decoding="async" />`;
  }
  if (resolved.kind === "local" || resolved.kind === "external") {
    return `<img src="${escapeAttr(resolved.src)}" alt="${altAttr}" decoding="async" />`;
  }
  return `<img alt="${altAttr}" decoding="async" />`;
};

const documentMarked = new Marked({
  gfm: true,
  breaks: false,
  renderer: documentRenderer,
});

function headingSlugText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  if (!(node instanceof window.Element)) return "";
  if (node.tagName === "IMG") return node.getAttribute("alt") ?? "";
  if (node.classList.contains("ren-file-range")) return "";
  let out = "";
  for (const child of node.childNodes) out += headingSlugText(child);
  return out;
}

const MARKDOWN_ALLOWED_TAGS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "blockquote",
  "pre",
  "code",
  "span",
  "div",
  "strong",
  "b",
  "em",
  "i",
  "del",
  "s",
  "ins",
  "mark",
  "small",
  "sub",
  "sup",
  "kbd",
  "abbr",
  "q",
  "cite",
  "dfn",
  "time",
  "wbr",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "colgroup",
  "col",
  "details",
  "summary",
  "a",
  "button",
  "img",
  "input",
];

const MARKDOWN_ALLOWED_ATTR = [
  "href",
  "target",
  "rel",
  "src",
  "alt",
  "width",
  "height",
  "decoding",
  "class",
  "start",
  "align",
  "colspan",
  "rowspan",
  "scope",
  "open",
  "type",
  "disabled",
  "checked",
  "aria-label",
  "aria-description",
  TRUST_ATTR,
];

const SAFE_TABLE_SCOPES = new Set(["col", "row", "colgroup", "rowgroup"]);

function createTableScopeHook(win: Window) {
  const cellProto: unknown = Object.getPrototypeOf(win.document.createElement("th"));
  return (
    node: Element,
    data: { attrName: string; attrValue: string; keepAttr: boolean },
  ): void => {
    if (data.attrName !== "scope") return;
    const isTableCell = cellProto !== null && Object.getPrototypeOf(node) === cellProto;
    const value = data.attrValue.trim().toLowerCase();
    if (isTableCell && node.tagName === "TH" && SAFE_TABLE_SCOPES.has(value)) {
      data.attrValue = value;
      return;
    }
    data.keepAttr = false;
  };
}

const SANITIZE_CONFIG: DOMPurifyConfig = {
  ALLOWED_TAGS: MARKDOWN_ALLOWED_TAGS,
  ALLOWED_ATTR: MARKDOWN_ALLOWED_ATTR,
  ALLOW_DATA_ATTR: false,
};

const BATCH_SANITIZE_CONFIG = { ...SANITIZE_CONFIG, RETURN_DOM_FRAGMENT: true as const };

let cachedPurify: {
  window: unknown;
  purify: DOMPurifyInstance;
} | null = null;

function getPurify() {
  if (typeof window === "undefined") return null;
  if (cachedPurify?.window === window) return cachedPurify;
  const purify = DOMPurify(window);
  if (!purify.isSupported) return null;
  purify.addHook("uponSanitizeAttribute", createTableScopeHook(window));
  cachedPurify = { window, purify };
  return cachedPurify;
}

function timelineImageSource(src: string): DocumentMarkdownImageTarget {
  const file = active.remote ? remoteImageFile(src) : null;
  if (file && !isVideoPath(file.path)) return { kind: "remote", path: file.path };
  const safe = resolveImageSrc(src, active.remote);
  return safe ? { kind: "external", src: safe } : { kind: "blocked" };
}

function processImage(
  img: HTMLImageElement,
  ctx: DocumentMarkdownContext | null,
  trusted: boolean,
): void {
  if (ctx && img.hasAttribute("data-remote-image-path")) {
    const raw = img.getAttribute("data-remote-image-path")?.trim();
    const path =
      trusted && ctx.hostMode === "remote" && raw ? resolvePosixPath(ctx.baseDir, raw) : "";
    if (!path || path === "/" || hasControlChar(path)) {
      img.removeAttribute("data-remote-image-path");
    } else {
      img.setAttribute("data-remote-image-path", path);
      img.removeAttribute("src");
    }
  }

  const src = img.getAttribute("src");
  if (src === null) return;
  const target = ctx ? ctx.resolveImage(src, ctx.baseDir, ctx.hostMode) : timelineImageSource(src);
  if (target.kind === "local" || target.kind === "external") {
    img.setAttribute("src", target.src);
    if (ctx) img.removeAttribute("data-remote-image-path");
    return;
  }
  img.removeAttribute("src");
  if (target.kind === "remote" && !hasControlChar(target.path)) {
    img.removeAttribute("data-image-blocked");
    img.setAttribute("data-remote-image-path", target.path);
    return;
  }
  img.removeAttribute("data-remote-image-path");
  if (!ctx) img.setAttribute("data-image-blocked", "true");
}

const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);

function hydrateTrustedElement(el: Element, allowStyle: boolean): boolean {
  const id = el.getAttribute(TRUST_ATTR);
  if (id === null) return false;
  el.removeAttribute(TRUST_ATTR);
  if (!id || !active.trusted) return false;
  const entry = active.trusted.get(id);
  if (!entry) return false;
  active.trusted.delete(id);
  if (el.tagName !== entry.tag) return false;
  for (const [name, value] of Object.entries(entry.attrs)) {
    if (name === "style" && !allowStyle) continue;
    el.setAttribute(name, value);
  }
  return true;
}

function postProcessFragment(fragment: DocumentFragment): void {
  const docCtx = active.document;
  const doc = fragment.ownerDocument;
  const allowStyle = !docCtx;
  const checkTrust = Boolean(active.trusted?.size);
  const elements: Element[] = [];
  const stack: Element[] = [];
  for (let child = fragment.lastElementChild; child; child = child.previousElementSibling) {
    stack.push(child);
  }
  while (stack.length > 0) {
    const el = stack.pop();
    if (!el) continue;
    elements.push(el);
    for (let child = el.lastElementChild; child; child = child.previousElementSibling) {
      stack.push(child);
    }
  }

  for (const el of elements) {
    const trusted = checkTrust ? hydrateTrustedElement(el, allowStyle) : false;
    const tag = el.tagName;
    if (docCtx && HEADING_TAGS.has(tag)) {
      const slug = docCtx.nextHeadingSlug(headingSlugText(el), docCtx.slugCounts);
      if (slug) el.setAttribute("data-md-heading", slug);
      else el.removeAttribute("data-md-heading");
      continue;
    }
    if (tag === "INPUT") {
      if (!trusted) {
        el.remove();
        continue;
      }
      el.removeAttribute("src");
      continue;
    }
    if (el instanceof window.HTMLImageElement) {
      processImage(el, docCtx, trusted);
      if (docCtx || !el.hasAttribute("decoding")) el.setAttribute("decoding", "async");
      continue;
    }
    if (el instanceof window.HTMLAnchorElement) {
      const rawHref = el.getAttribute("href");
      if (!docCtx || rawHref === null) {
        applyAnchorHref(el, rawHref === null ? null : safeTimelineHref(rawHref));
        continue;
      }
      const resolved = docCtx.resolveLink(rawHref, docCtx.baseDir);
      if (resolved?.kind !== "file") {
        applyAnchorHref(el, resolved?.href ?? null);
        continue;
      }
      const { attrs, description } = fileLinkMeta(resolved.link, el.textContent);
      const button = doc.createElement("button");
      button.setAttribute("type", "button");
      button.setAttribute("class", "ren-file-link");
      for (const [name, value] of Object.entries(attrs)) button.setAttribute(name, value);
      button.setAttribute("aria-description", description);
      while (el.firstChild) button.append(el.firstChild);
      el.replaceWith(button);
    }
  }
}

function markHtmlBlockDivs(parent: ParentNode): void {
  for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
    if (child.tagName === "DIV" && !child.classList.contains("ren-table-wrap")) {
      child.classList.add(HTML_BLOCK_CLASS);
    }
  }
}

function sanitizeHtml(rawHtml: string): string {
  const inst = getPurify();
  if (!inst) return rawHtml;
  const fragment = inst.purify.sanitize(rawHtml, BATCH_SANITIZE_CONFIG);
  if (!fragment) return "";
  postProcessFragment(fragment);
  markHtmlBlockDivs(fragment);
  const host = fragment.ownerDocument.createElement("div");
  host.append(fragment);
  return host.innerHTML;
}

function sanitizeHtmlBlocks(rawBlocks: readonly string[]): string[] {
  const inst = rawBlocks.length > 1 ? getPurify() : null;
  if (inst) {
    const wrapped = rawBlocks.map((html) => `<div>${html}</div>`).join("");
    const fragment = inst.purify.sanitize(wrapped, BATCH_SANITIZE_CONFIG);
    if (fragment?.children.length === rawBlocks.length) {
      postProcessFragment(fragment);
      return Array.from(fragment.children, (el) => {
        markHtmlBlockDivs(el);
        return el.innerHTML;
      });
    }
  }
  return rawBlocks.map(sanitizeHtml);
}

function fallbackPlainBlock(markdown: string): string[] {
  const text = markdown.trim();
  if (!text) return [""];
  if (typeof document !== "undefined") {
    const p = document.createElement("p");
    p.textContent = text;
    return [p.outerHTML];
  }
  return [escapeAttr(text)];
}

function extractLinks(markdown: string, parser: Marked | typeof marked): MarkdownLinks {
  try {
    return parser.lexer(markdown).links;
  } catch (err) {
    if (err instanceof RangeError) return new Lexer().tokens.links;
    throw err;
  }
}

export const extractDocumentMarkdownLinks = (markdown: string) =>
  extractLinks(markdown, documentMarked);
export const extractMarkdownLinks = (markdown: string) => extractLinks(markdown, marked);

function renderWithLinks(markdown: string, links: MarkdownLinks, mode: RenderMode): string[] {
  try {
    const lexer = new Lexer(mode.kind === "document" ? documentMarked.defaults : marked.defaults);
    Object.assign(lexer.tokens.links, links);
    return renderTokens(lexer.lex(markdown), mode);
  } catch (err) {
    if (err instanceof RangeError) return fallbackPlainBlock(markdown);
    throw err;
  }
}

export function renderDocumentMarkdownBlocks(
  markdown: string,
  docLinks: MarkdownLinks,
  ctx: DocumentMarkdownContext,
): string[] {
  return renderWithLinks(markdown, docLinks, { kind: "document", ctx });
}

const DOC_CACHE_MAX = 400;
export const MARKDOWN_CACHE_MAX_BYTES = 8 * 1024 * 1024;

const docBlocksCache = createByteLru<string[]>({
  maxBytes: MARKDOWN_CACHE_MAX_BYTES,
  maxEntries: DOC_CACHE_MAX,
  sizeOf: (blocks, key) => {
    let bytes = key.length * 2;
    for (const block of blocks) bytes += block.length * 2;
    return bytes;
  },
});

export function clearMarkdownCache(): void {
  docBlocksCache.clear();
}

type MarkdownLinks = TokensList["links"];

interface RenderMarkdownOptions {
  cwd?: string | null | undefined;
  remote?: boolean;
  streaming?: boolean;
  links?: MarkdownLinks | undefined;
}

export interface StreamingMarkdownState {
  cwd: string | null;
  locale: string;
  remote: boolean;
  source: string;
  stableRaw: string;
  settledRaw: string;
  stableBlocks: string[];
  blocks: string[];
}

const BLANK_LINE_RE = /\n[ \t]*\n/;

type TokenBranch = Pick<Token, "type"> & {
  tokens?: Token[];
  items?: Tokens.ListItem[];
  header?: Tokens.TableCell[];
  rows?: Tokens.TableCell[][];
};

function hasHtmlToken(tokens: Token[]): boolean {
  const stack: TokenBranch[][] = [tokens];
  while (stack.length) {
    for (const token of stack.pop() ?? []) {
      if (token.type === "html") return true;
      if (token.tokens) stack.push(token.tokens);
      if (token.items) stack.push(token.items);
      for (const cell of token.header ?? []) stack.push(cell.tokens);
      for (const row of token.rows ?? []) {
        for (const cell of row) stack.push(cell.tokens);
      }
    }
  }
  return false;
}

function renderTokens(tokens: TokensList, mode: RenderMode): string[] {
  const meaningful = tokens.filter((token) => token.type !== "space" && token.type !== "def");
  return withTrustedRender(mode, () => {
    if ((mode.kind === "timeline" || mode.kind === "stream") && meaningful.length <= 1) {
      return [sanitizeHtml(marked.parser(tokens))];
    }
    const parser = active.document ? documentMarked : marked;
    const parse = (token: Token) => parser.parser(Object.assign([token], { links: tokens.links }));
    if (mode.kind === "isolated") {
      return meaningful.map((token) => sanitizeHtml(parse(token)));
    }
    const hasHtml = mode.kind === "stream" ? false : hasHtmlToken(meaningful);
    const raw = meaningful.map(parse);
    return hasHtml ? raw.map(sanitizeHtml) : sanitizeHtmlBlocks(raw);
  });
}

const FREEZE_AFTER_BLANK = new Set(["paragraph", "heading", "table", "hr", "code"]);

function stablePrefix(tail: string, tokens: TokensList) {
  let length = 0;
  let settled = 0;
  let count = 0;
  for (const [i, token] of tokens.entries()) {
    if (!tail.startsWith(token.raw, length)) break;
    if (token.type === "space") {
      if (i + 1 < tokens.length) length += token.raw.length;
      continue;
    }
    const sep = tokens.at(i + 1);
    if (sep?.type !== "space" || !BLANK_LINE_RE.test(sep.raw)) break;
    const end = length + token.raw.length;
    if (!tail.startsWith(sep.raw, end)) break;
    let nextStart = end + sep.raw.length;
    let j = i + 2;
    let next = tokens[j];
    while (next?.type === "space") {
      nextStart += next.raw.length;
      next = tokens[++j];
    }
    if (!next) break;
    if (
      token.type === "list" ||
      token.type === "blockquote" ||
      (token.type === "code" && token.codeBlockStyle === "indented")
    ) {
      if (!tail.startsWith(next.raw, nextStart)) break;
      const lineEnd = tail.indexOf("\n", nextStart);
      if (lineEnd === -1) break;
      settled = lineEnd + 1;
    } else if (!FREEZE_AFTER_BLANK.has(token.type)) break;
    count++;
    length = end;
  }
  return { length, settled, count };
}

export function renderStreamingMarkdownBlocks(
  prev: StreamingMarkdownState | null,
  markdown: string,
  options?: Pick<RenderMarkdownOptions, "remote" | "cwd">,
): StreamingMarkdownState {
  const locale = i18n().locale;
  const remote = Boolean(options?.remote);
  const cwd = options?.cwd ?? null;
  const prior = prev?.locale === locale && prev.remote === remote && prev.cwd === cwd ? prev : null;
  if (prior?.source === markdown) return prior;
  const source = { locale, remote, cwd, source: markdown };
  const empty = { stableRaw: "", settledRaw: "", stableBlocks: [] };
  const full = () => ({
    ...source,
    ...empty,
    blocks: renderMarkdownBlocks(markdown, { remote, cwd, streaming: true }),
  });
  if (markdown.includes("\r")) return full();

  const base = prior && markdown.startsWith(prior.settledRaw) ? prior : empty;
  const offset = base.stableRaw.length;
  const tail = markdown.slice(offset);
  try {
    const tokens = marked.lexer(tail);
    if (Object.keys(tokens.links).length || hasHtmlToken(tokens)) return full();

    const { length, settled, count } = stablePrefix(tail, tokens);
    const stableRaw = markdown.slice(0, offset + length);
    const settledRaw = markdown.slice(
      0,
      Math.max(stableRaw.length, base.settledRaw.length, offset + settled),
    );
    const previous = base.stableBlocks;
    const rendered = renderTokens(tokens, {
      kind: "stream",
      remote,
      cwd,
    });
    const blocks = previous.length ? [...previous, ...rendered] : rendered;
    const stableBlocks = count ? blocks.slice(0, previous.length + count) : previous;
    return { ...source, stableRaw, settledRaw, stableBlocks, blocks };
  } catch (err) {
    if (err instanceof RangeError)
      return { ...source, ...empty, blocks: fallbackPlainBlock(markdown) };
    throw err;
  }
}

export function renderMarkdownBlocks(markdown: string, options?: RenderMarkdownOptions): string[] {
  const locale = i18n().locale;
  const remote = Boolean(options?.remote);
  const cwd = options?.cwd ?? null;
  const links = options?.links;
  if (links && Object.keys(links).length) {
    return renderWithLinks(markdown, links, { kind: "isolated", remote, cwd });
  }
  const docKey = `${locale}\0${remote ? "r" : "l"}\0${cwd ?? ""}\0${markdown}`;
  const cachedDoc = docBlocksCache.get(docKey);
  if (cachedDoc !== undefined) return cachedDoc;

  let result: string[];
  try {
    result = renderTokens(marked.lexer(markdown), { kind: "timeline", remote, cwd });
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    result = fallbackPlainBlock(markdown);
  }
  if (!options?.streaming) docBlocksCache.set(docKey, result);
  return result;
}
