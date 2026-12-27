import { Lexer, Marked, marked, Renderer, type Token, type Tokens, type TokensList } from "marked";
import DOMPurify, {
  type Config as DOMPurifyConfig,
  type DOMPurify as DOMPurifyInstance,
} from "dompurify";
import { createByteLru } from "../byteLru";
import { formatThreadLinkLabel, parseThreadHref } from "../daemon/threadLinks";
import { i18n, t } from "../i18n/runtime";
import {
  fileBaseName,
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
import { isEdgeRoutePathname, isLocalImageUrl } from "../platform/edgeContract";
import { hasControlChar, parseHttpUrlAgainstApp, resolveImageUrl } from "./imageUrl";
import { CODE_TAB } from "./segments";
import { PENDING_LINK_HREF } from "./streamingMarkdown";

const TRUST_ATTR = "data-ren-trust";
const TRUST_PREFIX = globalThis.crypto.randomUUID();

interface TrustedElement {
  tag: string;
  attrs: Readonly<Record<string, string>>;
}

let activeTrustedMap: Map<string, TrustedElement> | null = null;
let trustedSeq = 0;

function withTrustedRender<T>(active: boolean, run: () => T): T {
  const prev = activeTrustedMap;
  activeTrustedMap = active ? new Map() : null;
  try {
    return run();
  } finally {
    activeTrustedMap = prev;
  }
}

function registerTrustedAttrs(tag: string, attrs: Readonly<Record<string, string>>): string {
  if (activeTrustedMap !== null) {
    const id = `${TRUST_PREFIX}:${++trustedSeq}`;
    activeTrustedMap.set(id, { tag: tag.toUpperCase(), attrs });
    return [TRUST_ATTR, '="', id, '"'].join("");
  }
  return Object.entries(attrs)
    .map(([name, value]) => [name, '="', escapeAttr(value), '"'].join(""))
    .join(" ");
}

function hydrateTrustedElements(
  root: ParentNode,
  options?: { allowStyle?: boolean },
): Set<Element> {
  const hydrated = new Set<Element>();
  const allowStyle = options?.allowStyle ?? false;
  for (const el of Array.from(root.querySelectorAll(`[${TRUST_ATTR}]`))) {
    const id = el.getAttribute(TRUST_ATTR);
    el.removeAttribute(TRUST_ATTR);
    if (!id || !activeTrustedMap) continue;
    const entry = activeTrustedMap.get(id);
    if (!entry) continue;
    activeTrustedMap.delete(id);
    if (el.tagName !== entry.tag) continue;
    for (const [name, value] of Object.entries(entry.attrs)) {
      if (name === "style" && !allowStyle) continue;
      el.setAttribute(name, value);
    }
    hydrated.add(el);
  }
  return hydrated;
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
  return resolveImageUrl(href, { remote, allowBlob: false });
}

let renderRemoteImages = false;

const renderer = createBaseMarkdownRenderer();

renderer.image = ({ href, text }) => {
  const file = renderRemoteImages
    ? remoteImageFile(href)
    : (parseFileHref(href) ??
      (isLocalPath(href) ? { path: href, line: null, endLine: null } : null));
  if (file && !hasControlChar(file.path) && isVideoPath(file.path))
    return renderFileLink(file, escapeAttr(text || ""), text || "");
  const altAttr = escapeAttr(text || "");
  if (renderRemoteImages && file) {
    const trust = registerTrustedAttrs("IMG", { "data-remote-image-path": file.path });
    return `<img ${trust} alt="${altAttr}" decoding="async" />`;
  }
  const src = resolveImageSrc(href, renderRemoteImages);
  if (!src) {
    const trust = registerTrustedAttrs("IMG", { "data-image-blocked": "true" });
    return `<img alt="${altAttr}" ${trust} decoding="async" />`;
  }
  return `<img src="${escapeAttr(src)}" alt="${altAttr}" decoding="async" />`;
};

const SAFE_LINK_HREF = /^(?:https?:\/\/|mailto:|#)/i;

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

export interface DocumentMarkdownContext {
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

function fileLinkMeta(link: DocumentFileLink): {
  fragment: string | null;
  description: string;
} {
  const range = formatLineRange(link);
  const fragment = !link.line && link.fragment ? link.fragment : null;
  const description = range
    ? `${link.path}:${range}`
    : fragment
      ? `${link.path}#${fragment}`
      : link.path;
  return { fragment, description };
}

function renderFileLink(
  link: DocumentFileLink,
  labelHtml: string,
  rawLabel: string,
  markRange = false,
): string {
  const { fragment, description } = fileLinkMeta(link);
  const trusted: Record<string, string> = { "data-file-path": link.path };
  if (link.line) trusted["data-file-line"] = String(link.line);
  if (link.endLine) trusted["data-file-line-end"] = String(link.endLine);
  if (fragment) trusted["data-file-fragment"] = fragment;
  trusted.translate = "no";
  const attrs = [
    `type="button"`,
    `class="ren-file-link"`,
    registerTrustedAttrs("button", trusted),
    `aria-description="${escapeAttr(description)}"`,
  ];
  return `<button ${attrs.join(" ")}>${fileLinkLabel(link, rawLabel, labelHtml, markRange)}</button>`;
}

function renderThreadLink(threadRef: string, labelHtml: string): string {
  const label = formatThreadLinkLabel(labelHtml.replace(/^(\s*(?:<[^>]+>\s*)*)@+/, "$1"));
  const trust = registerTrustedAttrs("button", { "data-thread-id": threadRef });
  return `<button type="button" class="${THREAD_LINK_CLASS}" ${trust}>${label === "@" ? escapeAttr(t("timeline.markdown.threadMentionFallback")) : label}</button>`;
}

renderer.link = function ({ href, tokens }) {
  const label = this.parser.parseInline(tokens);
  if (href === PENDING_LINK_HREF) return `<a class="ren-pending-link">${label}</a>`;
  const threadRef = parseThreadHref(href);
  if (threadRef) return renderThreadLink(threadRef, label);
  const file = href ? parseFileHref(href) : null;
  if (file && !hasControlChar(file.path)) {
    return renderFileLink(file, label, tokens.map((token) => token.raw).join(""));
  }
  const trimmed = href.trim();
  if (!trimmed || hasControlChar(trimmed) || !SAFE_LINK_HREF.test(trimmed)) {
    return `<a>${label}</a>`;
  }
  const isExternal = /^https?:\/\//i.test(trimmed);
  const targetAttr = isExternal ? ` target="_blank" rel="noopener noreferrer"` : "";
  return `<a href="${escapeAttr(trimmed)}"${targetAttr}>${label}</a>`;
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
    if (token.type === "code" && token.codeBlockStyle !== "indented") {
      const codeToken = token as Tokens.Code;
      const lang = (codeToken.lang ?? "").split(/\s+/)[0] ?? "";
      const trust = registerTrustedAttrs("div", { "data-lang": lang });
      return `<div class="${LIST_CODE_CLASS}" ${trust}>${parse([{ ...codeToken, text: codeToken.text.replaceAll(CODE_TAB, "\t") }])}</div>\n`;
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

let activeDocumentCtx: (DocumentMarkdownContext & { inHeading: boolean }) | null = null;

const documentRenderer = createBaseMarkdownRenderer();

documentRenderer.heading = function ({ tokens, depth }) {
  const ctx = activeDocumentCtx;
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
  const ctx = activeDocumentCtx;
  const resolved = ctx && href ? ctx.resolveLink(href, ctx.baseDir) : null;
  if (!resolved) return `<a>${label}</a>`;
  if (resolved.kind === "file") {
    return renderFileLink(
      resolved.link,
      label,
      tokens.map((token) => token.raw).join(""),
      ctx?.inHeading ?? false,
    );
  }
  if (resolved.kind === "anchor") {
    return `<a href="${escapeAttr(resolved.href)}">${label}</a>`;
  }
  const isHttp = /^https?:\/\//i.test(resolved.href);
  const targetAttr = isHttp ? ` target="_blank" rel="noopener noreferrer"` : "";
  return `<a href="${escapeAttr(resolved.href)}"${targetAttr}>${label}</a>`;
};

documentRenderer.image = ({ href, text }) => {
  const altAttr = escapeAttr(text || "");
  const ctx = activeDocumentCtx;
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
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (el.tagName === "IMG") return el.getAttribute("alt") ?? "";
  if (el.classList.contains("ren-file-range")) return "";
  let out = "";
  for (const child of Array.from(el.childNodes)) out += headingSlugText(child);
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

function postProcessFragment(
  fragment: DocumentFragment,
  docCtx: DocumentMarkdownContext | null,
): void {
  const doc = fragment.ownerDocument;
  const trusted = hydrateTrustedElements(fragment, { allowStyle: !docCtx });

  if (docCtx) {
    for (const heading of Array.from(fragment.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
      const slug = docCtx.nextHeadingSlug(headingSlugText(heading), docCtx.slugCounts);
      if (slug) heading.setAttribute("data-md-heading", slug);
      else heading.removeAttribute("data-md-heading");
    }
  }

  for (const input of Array.from(fragment.querySelectorAll("input"))) {
    if (!trusted.has(input)) {
      input.remove();
      continue;
    }
    input.removeAttribute("src");
  }

  for (const img of Array.from(fragment.querySelectorAll("img"))) {
    if (docCtx) {
      if (img.hasAttribute("data-remote-image-path")) {
        const rawRemote = (img.getAttribute("data-remote-image-path") ?? "").trim();
        if (!trusted.has(img) || docCtx.hostMode !== "remote" || !rawRemote) {
          img.removeAttribute("data-remote-image-path");
        } else {
          const normalizedRemote = resolvePosixPath(docCtx.baseDir, rawRemote);
          if (normalizedRemote === "/" || hasControlChar(normalizedRemote)) {
            img.removeAttribute("data-remote-image-path");
          } else {
            img.setAttribute("data-remote-image-path", normalizedRemote);
            img.removeAttribute("src");
          }
        }
      }
      if (img.hasAttribute("src")) {
        const resolved = docCtx.resolveImage(
          img.getAttribute("src") ?? "",
          docCtx.baseDir,
          docCtx.hostMode,
        );
        if (resolved.kind === "local" || resolved.kind === "external") {
          img.setAttribute("src", resolved.src);
          img.removeAttribute("data-remote-image-path");
        } else if (resolved.kind === "remote" && !hasControlChar(resolved.path)) {
          img.removeAttribute("src");
          img.setAttribute("data-remote-image-path", resolved.path);
        } else {
          img.removeAttribute("src");
          img.removeAttribute("data-remote-image-path");
        }
      }
      img.setAttribute("decoding", "async");
      continue;
    }

    const src = img.getAttribute("src");
    if (src !== null) {
      if (renderRemoteImages) {
        const remoteFile = remoteImageFile(src);
        if (remoteFile && !isVideoPath(remoteFile.path)) {
          img.removeAttribute("src");
          img.removeAttribute("data-image-blocked");
          img.setAttribute("data-remote-image-path", remoteFile.path);
        } else {
          const safeSrc = resolveImageSrc(src, true);
          if (safeSrc) {
            img.setAttribute("src", safeSrc);
          } else {
            img.removeAttribute("src");
            img.removeAttribute("data-remote-image-path");
            img.setAttribute("data-image-blocked", "true");
          }
        }
      } else {
        const safeSrc = resolveImageSrc(src, false);
        if (safeSrc) {
          img.setAttribute("src", safeSrc);
        } else {
          img.removeAttribute("src");
          img.setAttribute("data-image-blocked", "true");
        }
      }
    }
    if (!img.hasAttribute("decoding")) img.setAttribute("decoding", "async");
  }

  for (const anchor of Array.from(fragment.querySelectorAll("a"))) {
    const rawHref = anchor.getAttribute("href");
    if (rawHref === null) {
      anchor.removeAttribute("target");
      anchor.removeAttribute("rel");
      continue;
    }
    if (docCtx) {
      const resolved = docCtx.resolveLink(rawHref, docCtx.baseDir);
      if (!resolved) {
        anchor.removeAttribute("href");
        anchor.removeAttribute("target");
        anchor.removeAttribute("rel");
        continue;
      }
      if (resolved.kind === "anchor") {
        anchor.setAttribute("href", resolved.href);
        anchor.removeAttribute("target");
        anchor.removeAttribute("rel");
        continue;
      }
      if (resolved.kind === "external") {
        anchor.setAttribute("href", resolved.href);
        if (/^https?:\/\//i.test(resolved.href)) {
          anchor.setAttribute("target", "_blank");
          anchor.setAttribute("rel", "noopener noreferrer");
        } else {
          anchor.removeAttribute("target");
          anchor.removeAttribute("rel");
        }
        continue;
      }
      const { link } = resolved;
      const { fragment: linkFrag, description } = fileLinkMeta(link);
      const button = doc.createElement("button");
      button.setAttribute("type", "button");
      button.setAttribute("class", "ren-file-link");
      button.setAttribute("translate", "no");
      button.setAttribute("data-file-path", link.path);
      if (link.line) button.setAttribute("data-file-line", String(link.line));
      if (link.endLine) button.setAttribute("data-file-line-end", String(link.endLine));
      if (linkFrag) button.setAttribute("data-file-fragment", linkFrag);
      button.setAttribute("aria-description", description);
      while (anchor.firstChild) button.append(anchor.firstChild);
      anchor.replaceWith(button);
      continue;
    }

    const trimmed = rawHref.trim();
    if (!trimmed || hasControlChar(trimmed) || !SAFE_LINK_HREF.test(trimmed)) {
      anchor.removeAttribute("href");
      anchor.removeAttribute("target");
      anchor.removeAttribute("rel");
      continue;
    }
    anchor.setAttribute("href", trimmed);
    if (/^https?:\/\//i.test(trimmed)) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    } else {
      anchor.removeAttribute("target");
      anchor.removeAttribute("rel");
    }
  }
}

function sanitizeHtml(rawHtml: string, docCtx: DocumentMarkdownContext | null = null): string {
  const inst = getPurify();
  if (!inst) return rawHtml;
  const fragment = inst.purify.sanitize(rawHtml, BATCH_SANITIZE_CONFIG);
  if (!fragment) return "";
  postProcessFragment(fragment, docCtx);
  const host = fragment.ownerDocument.createElement("div");
  host.append(fragment);
  return host.innerHTML;
}

function sanitizeHtmlBlocks(
  rawBlocks: readonly string[],
  docCtx: DocumentMarkdownContext | null = null,
): string[] {
  const inst = rawBlocks.length > 1 ? getPurify() : null;
  if (inst) {
    const wrapped = rawBlocks.map((html) => `<div>${html}</div>`).join("");
    const fragment = inst.purify.sanitize(wrapped, BATCH_SANITIZE_CONFIG);
    if (fragment?.children.length === rawBlocks.length) {
      postProcessFragment(fragment, docCtx);
      return Array.from(fragment.children, (el) => el.innerHTML);
    }
  }
  return rawBlocks.map((html) => sanitizeHtml(html, docCtx));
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

export function extractDocumentMarkdownLinks(markdown: string): MarkdownLinks {
  try {
    return documentMarked.lexer(markdown).links;
  } catch (err) {
    if (err instanceof RangeError) return Object.create(null) as MarkdownLinks;
    throw err;
  }
}

export function renderDocumentMarkdownBlocks(
  markdown: string,
  docLinks: MarkdownLinks,
  ctx: DocumentMarkdownContext,
): string[] {
  const prev = activeDocumentCtx;
  activeDocumentCtx = { ...ctx, inHeading: false };
  try {
    return withTrustedRender(getPurify() !== null, () => {
      const lexer = new Lexer(documentMarked.defaults);
      lexer.tokens.links = Object.assign(Object.create(null) as MarkdownLinks, docLinks);
      const tokens = lexer.lex(markdown);
      const meaningful = tokens.filter((t) => t.type !== "space" && t.type !== "def");
      if (meaningful.length === 0) return [];
      const raw = meaningful.map((tok) =>
        documentMarked.parser(Object.assign([tok], { links: tokens.links })),
      );
      return hasHtmlToken(meaningful)
        ? raw.map((html) => sanitizeHtml(html, ctx))
        : sanitizeHtmlBlocks(raw, ctx);
    });
  } catch (err) {
    if (err instanceof RangeError) return fallbackPlainBlock(markdown);
    throw err;
  } finally {
    activeDocumentCtx = prev;
  }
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

export type MarkdownLinks = TokensList["links"];

interface RenderMarkdownOptions {
  remote?: boolean;
  streaming?: boolean;
  links?: MarkdownLinks | undefined;
}

export function extractMarkdownLinks(markdown: string): MarkdownLinks {
  try {
    return marked.lexer(markdown).links;
  } catch (err) {
    if (err instanceof RangeError) return Object.create(null) as MarkdownLinks;
    throw err;
  }
}

export interface StreamingMarkdownState {
  locale: string;
  remote: boolean;
  source: string;
  stableRaw: string;
  settledRaw: string;
  stableBlocks: string[];
  blocks: string[];
}

const BLANK_LINE_RE = /\n[ \t]*\n/;

function withRenderRemote<T>(remote: boolean, run: () => T): T {
  const prev = renderRemoteImages;
  renderRemoteImages = remote;
  try {
    return run();
  } finally {
    renderRemoteImages = prev;
  }
}

function parseTokensHtml(tokens: TokensList, remote: boolean): string {
  return withRenderRemote(remote, () =>
    withTrustedRender(getPurify() !== null, () => sanitizeHtml(marked.parser(tokens))),
  );
}

function hasHtmlToken(tokens: readonly unknown[]): boolean {
  const stack: (readonly unknown[])[] = [tokens];
  while (stack.length > 0) {
    const list = stack.pop();
    if (!list) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const tok = raw as {
        type?: unknown;
        tokens?: readonly unknown[];
        items?: readonly unknown[];
        header?: readonly unknown[];
        rows?: readonly (readonly unknown[])[];
      };
      if (tok.type === "html") return true;
      if (Array.isArray(tok.tokens)) stack.push(tok.tokens);
      if (Array.isArray(tok.items)) stack.push(tok.items);
      if (Array.isArray(tok.header)) stack.push(tok.header);
      if (Array.isArray(tok.rows)) {
        for (const row of tok.rows) {
          if (Array.isArray(row)) stack.push(row);
        }
      }
    }
  }
  return false;
}

function isIndentedCode(token: { type: string; codeBlockStyle?: string }): boolean {
  return token.type === "code" && token.codeBlockStyle === "indented";
}

function canFreezeStreamingToken(token: { type: string; codeBlockStyle?: string }): boolean {
  if (
    token.type === "paragraph" ||
    token.type === "heading" ||
    token.type === "table" ||
    token.type === "hr"
  ) {
    return true;
  }
  return token.type === "code" && !isIndentedCode(token);
}

function freezesOnceNextLineSettles(token: { type: string; codeBlockStyle?: string }): boolean {
  return token.type === "list" || token.type === "blockquote" || isIndentedCode(token);
}

function renderTokenList(
  tokens: readonly TokensList[number][],
  links: TokensList["links"],
  remote: boolean,
): string[] {
  return withRenderRemote(remote, () =>
    withTrustedRender(getPurify() !== null, () =>
      tokens.map((tok) => {
        const single: TokensList = Object.assign([tok], { links });
        return sanitizeHtml(marked.parser(single));
      }),
    ),
  );
}

export function renderStreamingMarkdownBlocks(
  prev: StreamingMarkdownState | null,
  markdown: string,
  options?: Pick<RenderMarkdownOptions, "remote">,
): StreamingMarkdownState {
  const locale = i18n().locale;
  const remote = Boolean(options?.remote);
  if (prev?.locale === locale && prev.remote === remote && prev.source === markdown) return prev;
  if (markdown.includes("\r")) {
    const blocks = renderMarkdownBlocks(markdown, { remote, streaming: true });
    return {
      locale,
      remote,
      source: markdown,
      stableRaw: "",
      settledRaw: "",
      stableBlocks: [],
      blocks,
    };
  }

  const canReuse =
    prev?.locale === locale && prev.remote === remote && markdown.startsWith(prev.settledRaw);
  const baseRaw = canReuse ? prev.stableRaw : "";
  const baseBlocks = canReuse ? prev.stableBlocks : [];
  const tail = markdown.slice(baseRaw.length);
  let tailTokens: TokensList;
  try {
    tailTokens = marked.lexer(tail);
  } catch (err) {
    if (err instanceof RangeError) {
      return {
        locale,
        remote,
        source: markdown,
        stableRaw: "",
        settledRaw: "",
        stableBlocks: [],
        blocks: fallbackPlainBlock(markdown),
      };
    }
    throw err;
  }
  const hasRefLinks = Object.keys(tailTokens.links).length > 0;
  if (hasRefLinks || hasHtmlToken(tailTokens)) {
    const blocks = renderMarkdownBlocks(markdown, { remote, streaming: true });
    return {
      locale,
      remote,
      source: markdown,
      stableRaw: "",
      settledRaw: "",
      stableBlocks: [],
      blocks,
    };
  }

  let consumedLen = 0;
  let settledLen = 0;
  let i = 0;
  const newlyFrozen: TokensList[number][] = [];
  while (i < tailTokens.length) {
    const tok = tailTokens[i] as TokensList[number] & { codeBlockStyle?: string };
    if (tok.type === "space") {
      if (i + 1 >= tailTokens.length || !tail.startsWith(tok.raw, consumedLen)) break;
      consumedLen += tok.raw.length;
      i++;
      continue;
    }
    const sep = tailTokens.at(i + 1);
    if (sep?.type !== "space" || !BLANK_LINE_RE.test(sep.raw)) break;
    let afterIdx = i + 2;
    while (afterIdx < tailTokens.length && tailTokens[afterIdx]?.type === "space") afterIdx++;
    const nextMeaningful = tailTokens.at(afterIdx);
    if (!nextMeaningful) break;
    const candidateRaw = tok.raw + sep.raw;
    if (!tail.startsWith(candidateRaw, consumedLen)) break;
    if (!canFreezeStreamingToken(tok)) {
      if (!freezesOnceNextLineSettles(tok)) break;
      let nextStart = consumedLen + candidateRaw.length;
      for (let k = i + 2; k < afterIdx; k++) nextStart += tailTokens[k]?.raw.length ?? 0;
      if (!tail.startsWith(nextMeaningful.raw, nextStart)) break;
      const lineEnd = tail.indexOf("\n", nextStart);
      if (lineEnd === -1) break;
      settledLen = Math.max(settledLen, lineEnd + 1);
    }
    newlyFrozen.push(tok);
    consumedLen += candidateRaw.length;
    i += 2;
  }

  const stableRaw = consumedLen > 0 ? baseRaw + tail.slice(0, consumedLen) : baseRaw;
  const settledRaw = markdown.slice(
    0,
    Math.max(stableRaw.length, canReuse ? prev.settledRaw.length : 0, baseRaw.length + settledLen),
  );
  const remaining = tailTokens.slice(i).filter((t) => t.type !== "space" && t.type !== "def");
  let stableBlocks: string[];
  let blocks: string[];
  try {
    stableBlocks =
      newlyFrozen.length > 0
        ? [...baseBlocks, ...renderTokenList(newlyFrozen, tailTokens.links, remote)]
        : baseBlocks;
    if (stableBlocks.length === 0 && remaining.length <= 1) {
      blocks = [parseTokensHtml(tailTokens, remote)];
    } else {
      const tailBlocks = renderTokenList(remaining, tailTokens.links, remote);
      blocks = stableBlocks.length > 0 ? [...stableBlocks, ...tailBlocks] : tailBlocks;
    }
  } catch (err) {
    if (err instanceof RangeError) {
      return {
        locale,
        remote,
        source: markdown,
        stableRaw: "",
        settledRaw: "",
        stableBlocks: [],
        blocks: fallbackPlainBlock(markdown),
      };
    }
    throw err;
  }
  return { locale, remote, source: markdown, stableRaw, settledRaw, stableBlocks, blocks };
}

export function renderMarkdownBlocks(markdown: string, options?: RenderMarkdownOptions): string[] {
  const locale = i18n().locale;
  const remote = Boolean(options?.remote);
  const streaming = Boolean(options?.streaming);
  const sharedLinks = options?.links;
  if (sharedLinks && Object.keys(sharedLinks).length > 0) {
    try {
      const lexer = new Lexer(marked.defaults);
      lexer.tokens.links = Object.assign(Object.create(null) as MarkdownLinks, sharedLinks);
      const tokens = lexer.lex(markdown);
      const meaningful = tokens.filter((t) => t.type !== "space" && t.type !== "def");
      if (meaningful.length === 0) return [];
      return renderTokenList(meaningful, tokens.links, remote);
    } catch (err) {
      if (err instanceof RangeError) return fallbackPlainBlock(markdown);
      throw err;
    }
  }
  const docKey = `${locale}\0${remote ? "r\0" : ""}${markdown}`;
  const cachedDoc = docBlocksCache.get(docKey);
  if (cachedDoc !== undefined) return cachedDoc;

  let result: string[];
  try {
    const tokens: TokensList = marked.lexer(markdown);
    const meaningful = tokens.filter((t) => t.type !== "space" && t.type !== "def");
    if (meaningful.length <= 1) {
      result = [parseTokensHtml(tokens, remote)];
    } else {
      const hasHtml = hasHtmlToken(meaningful);
      result = withRenderRemote(remote, () =>
        withTrustedRender(getPurify() !== null, () => {
          const raw = meaningful.map((tok) =>
            marked.parser(Object.assign([tok], { links: tokens.links })),
          );
          return hasHtml ? raw.map((html) => sanitizeHtml(html)) : sanitizeHtmlBlocks(raw);
        }),
      );
    }
  } catch (err) {
    if (err instanceof RangeError) result = fallbackPlainBlock(markdown);
    else throw err;
  }
  if (!streaming) {
    docBlocksCache.set(docKey, result);
  }
  return result;
}
