import { marked, Renderer, type Token, type Tokens, type TokensList } from "marked";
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
  THREAD_LINK_CLASS,
  type FileLink,
} from "../links";
import { isLocalImageUrl, localImageUrl } from "../platform/edgeContract";
import { CODE_TAB } from "./segments";
import { PENDING_LINK_HREF } from "./streamingMarkdown";

export function resolveImageSrc(href: string, remote = false): string {
  const file = parseFileHref(href);
  if (file) return remote ? "" : localImageUrl(file.path);
  if (isLocalPath(href)) {
    return remote ? "" : localImageUrl(href);
  }
  if (remote && (isAbsoluteFsPath(href) || isLocalImageUrl(href))) return "";
  return href;
}

let renderRemoteImages = false;

const renderer = createBaseMarkdownRenderer();

renderer.image = ({ href, text }) => {
  const pathLike = isLocalPath(href) || (renderRemoteImages && isAbsoluteFsPath(href));
  const file = parseFileHref(href) ?? (pathLike ? { path: href, line: null, endLine: null } : null);
  if (file && isVideoPath(file.path))
    return renderFileLink(file, escapeAttr(text || ""), text || "");
  const altAttr = escapeAttr(text || "");
  if (renderRemoteImages && file) {
    return `<img data-remote-image-path="${escapeAttr(file.path)}" alt="${altAttr}" decoding="async" />`;
  }
  const src = resolveImageSrc(href, renderRemoteImages);
  if (!src) {
    return `<img alt="${altAttr}" data-image-blocked="true" decoding="async" />`;
  }
  return `<img src="${escapeAttr(src)}" alt="${altAttr}" decoding="async" />`;
};

const SAFE_LINK_HREF = /^(https?:|mailto:|#)/i;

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

export interface DocumentFileLink extends FileLink {
  fragment?: string | null;
}

export function fileLinkMeta(link: DocumentFileLink): {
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

export function renderFileLink(
  link: DocumentFileLink,
  labelHtml: string,
  rawLabel: string,
  markRange = false,
): string {
  const { fragment, description } = fileLinkMeta(link);
  const attrs = [
    `type="button"`,
    `class="ren-file-link"`,
    `data-file-path="${escapeAttr(link.path)}"`,
    link.line ? `data-file-line="${link.line}"` : "",
    link.endLine ? `data-file-line-end="${link.endLine}"` : "",
    fragment ? `data-file-fragment="${escapeAttr(fragment)}"` : "",
    `aria-description="${escapeAttr(description)}"`,
  ].filter(Boolean);
  return `<button ${attrs.join(" ")}>${fileLinkLabel(link, rawLabel, labelHtml, markRange)}</button>`;
}

function renderThreadLink(threadRef: string, labelHtml: string): string {
  const label = formatThreadLinkLabel(labelHtml.replace(/^(\s*(?:<[^>]+>\s*)*)@+/, "$1"));
  return `<button type="button" class="${THREAD_LINK_CLASS}" data-thread-id="${escapeAttr(threadRef)}">${label === "@" ? escapeAttr(t("timeline.markdown.threadMentionFallback")) : label}</button>`;
}

renderer.link = function ({ href, tokens }) {
  const label = this.parser.parseInline(tokens);
  if (href === PENDING_LINK_HREF) return `<a class="ren-pending-link">${label}</a>`;
  const threadRef = parseThreadHref(href);
  if (threadRef) return renderThreadLink(threadRef, label);
  const file = href ? parseFileHref(href) : null;
  if (file) return renderFileLink(file, label, tokens.map((token) => token.raw).join(""));
  if (!href || !SAFE_LINK_HREF.test(href.trim())) {
    return `<a>${label}</a>`;
  }
  const isExternal = href.startsWith("http://") || href.startsWith("https://");
  const targetAttr = isExternal ? ` target="_blank" rel="noopener noreferrer"` : "";
  return `<a href="${escapeAttr(href)}"${targetAttr}>${label}</a>`;
};

const baseTableRenderer = new Renderer();

export function createBaseMarkdownRenderer(): Renderer {
  const next = new Renderer();
  next.br = () => "<br>\n";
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
    `<input type="checkbox" aria-label="${escapeAttr(t("timeline.markdown.task"))}" disabled=""${checked ? ' checked=""' : ""}>`;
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
      return `<div class="${LIST_CODE_CLASS}" data-lang="${escapeAttr(lang)}">${parse([{ ...codeToken, text: codeToken.text.replaceAll(CODE_TAB, "\t") }])}</div>\n`;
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
    extraDigits > 0 ? ` style="margin-left: ${extraDigits}ch"` : "",
  ].join("");
  return `<li${attrs}>${body.join("")}</li>\n`;
}

export function escapeAttr(value: string): string {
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

const RENDERED_DATA_ATTRS = [
  "data-remote-image-path",
  "data-image-blocked",
  "data-file-path",
  "data-file-line",
  "data-file-line-end",
  "data-file-fragment",
  "data-thread-id",
  "data-lang",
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

const SANITIZE_CONFIG = {
  ALLOW_DATA_ATTR: false,
  ADD_ATTR: ["target", "rel", "decoding", "scope", ...RENDERED_DATA_ATTRS],
  ADD_URI_SAFE_ATTR: [...RENDERED_DATA_ATTRS],
  FORBID_ATTR: ["title"],
};

export interface WindowSanitizer<Ctx = undefined> {
  sanitize: (rawHtml: string, ctx: Ctx) => string;
  sanitizeBlocks: (rawBlocks: readonly string[], ctx: Ctx) => string[];
}

export function createWindowSanitizer<Ctx = undefined>(options: {
  config: DOMPurifyConfig;
  afterSanitizeAttributes?: (node: Element) => void;
  postProcessFragment?: (fragment: DocumentFragment, ctx: Ctx) => void;
}): WindowSanitizer<Ctx> {
  const batchConfig = { ...options.config, RETURN_DOM_FRAGMENT: true as const };
  let cached: {
    window: unknown;
    single: DOMPurifyInstance;
    batch: DOMPurifyInstance;
  } | null = null;

  const getInstance = () => {
    if (typeof window === "undefined") return null;
    if (cached?.window === window) return cached;
    const single = DOMPurify(window);
    if (!single.isSupported) return null;
    if (!options.postProcessFragment) single.setConfig(options.config);
    const onUponSanitizeAttribute = createTableScopeHook(window);
    single.addHook("uponSanitizeAttribute", onUponSanitizeAttribute);
    if (options.afterSanitizeAttributes) {
      single.addHook("afterSanitizeAttributes", options.afterSanitizeAttributes);
    }
    const batch = options.postProcessFragment ? single : DOMPurify(window);
    if (batch !== single) {
      batch.addHook("uponSanitizeAttribute", onUponSanitizeAttribute);
      if (options.afterSanitizeAttributes) {
        batch.addHook("afterSanitizeAttributes", options.afterSanitizeAttributes);
      }
    }
    cached = { window, single, batch };
    return cached;
  };

  const sanitize = (rawHtml: string, ctx: Ctx): string => {
    const purify = getInstance();
    if (!purify) return rawHtml;
    if (options.postProcessFragment) {
      const fragment = purify.batch.sanitize(rawHtml, batchConfig);
      if (!fragment) return "";
      options.postProcessFragment(fragment, ctx);
      const host = fragment.ownerDocument.createElement("div");
      host.append(fragment);
      return host.innerHTML;
    }
    return purify.single.sanitize(rawHtml);
  };

  const sanitizeBlocks = (rawBlocks: readonly string[], ctx: Ctx): string[] => {
    const purify = rawBlocks.length > 1 ? getInstance() : null;
    if (purify) {
      const wrapped = rawBlocks.map((html) => `<div>${html}</div>`).join("");
      const fragment = purify.batch.sanitize(wrapped, batchConfig);
      if (fragment?.children.length === rawBlocks.length) {
        options.postProcessFragment?.(fragment, ctx);
        return Array.from(fragment.children, (el) => el.innerHTML);
      }
    }
    return rawBlocks.map((html) => sanitize(html, ctx));
  };

  return { sanitize, sanitizeBlocks };
}

function hasBlockedRemoteSrcset(srcset: string): boolean {
  for (const part of srcset.split(",")) {
    const candidate = part.trim().split(/\s+/)[0];
    if (!candidate) continue;
    if (isLocalImageUrl(candidate) || !resolveImageSrc(candidate, true)) return true;
  }
  return false;
}

function stripRemoteBlockedImage(node: Element): void {
  if (!renderRemoteImages) return;
  if (node.tagName === "SOURCE") {
    const srcset = node.getAttribute("srcset");
    if (srcset && hasBlockedRemoteSrcset(srcset)) node.removeAttribute("srcset");
    const src = node.getAttribute("src");
    if (src && (isLocalImageUrl(src) || !resolveImageSrc(src, true))) {
      node.removeAttribute("src");
    }
    return;
  }
  if (node.tagName !== "IMG") return;
  const srcset = node.getAttribute("srcset");
  if (srcset && hasBlockedRemoteSrcset(srcset)) node.removeAttribute("srcset");
  const src = node.getAttribute("src");
  if (!src) return;
  if (isLocalImageUrl(src)) {
    node.removeAttribute("src");
    node.setAttribute("data-image-blocked", "true");
    return;
  }
  const file = parseFileHref(src) ?? (isAbsoluteFsPath(src) ? { path: src } : null);
  if (file && !isVideoPath(file.path)) {
    node.removeAttribute("src");
    node.setAttribute("data-remote-image-path", file.path);
    return;
  }
  if (!resolveImageSrc(src, true)) {
    node.removeAttribute("src");
    node.setAttribute("data-image-blocked", "true");
  }
}

const markdownSanitizer = createWindowSanitizer({
  config: SANITIZE_CONFIG,
  afterSanitizeAttributes: stripRemoteBlockedImage,
});

function sanitizeHtml(rawHtml: string): string {
  return markdownSanitizer.sanitize(rawHtml, undefined);
}

function sanitizeHtmlBlocks(rawBlocks: readonly string[]): string[] {
  return markdownSanitizer.sanitizeBlocks(rawBlocks, undefined);
}

const BLOCK_CACHE_MAX = 1500;
const DOC_CACHE_MAX = 400;
export const MARKDOWN_CACHE_MAX_BYTES = 8 * 1024 * 1024;
export const MARKDOWN_SUBCACHE_MAX_BYTES = MARKDOWN_CACHE_MAX_BYTES / 2;

function estimateBlocksBytes(blocks: readonly string[], key: string): number {
  let bytes = key.length * 2;
  for (const block of blocks) bytes += block.length * 2;
  return bytes;
}

const blockHtmlCache = createByteLru<string>({
  maxBytes: MARKDOWN_SUBCACHE_MAX_BYTES,
  maxEntries: BLOCK_CACHE_MAX,
  sizeOf: (html, key) => (key.length + html.length) * 2,
});

const docBlocksCache = createByteLru<string[]>({
  maxBytes: MARKDOWN_SUBCACHE_MAX_BYTES,
  maxEntries: DOC_CACHE_MAX,
  sizeOf: estimateBlocksBytes,
});

export function trimMarkdownCache(targetBytes: number): number {
  const half = Math.max(0, Math.floor(targetBytes / 2));
  return blockHtmlCache.trim(half) + docBlocksCache.trim(half);
}

export function clearMarkdownCache(): void {
  blockHtmlCache.clear();
  docBlocksCache.clear();
}

export function markdownCacheStats(): {
  entries: number;
  bytes: number;
  blockEntries: number;
  blockBytes: number;
  docEntries: number;
  docBytes: number;
} {
  return {
    entries: blockHtmlCache.size + docBlocksCache.size,
    bytes: blockHtmlCache.bytes + docBlocksCache.bytes,
    blockEntries: blockHtmlCache.size,
    blockBytes: blockHtmlCache.bytes,
    docEntries: docBlocksCache.size,
    docBytes: docBlocksCache.bytes,
  };
}

interface RenderMarkdownOptions {
  remote?: boolean;
  streaming?: boolean;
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

function parseMarkdownHtml(markdown: string, remote: boolean): string {
  return withRenderRemote(remote, () => sanitizeHtml(marked.parse(markdown, { async: false })));
}

export function renderMarkdown(markdown: string, options?: RenderMarkdownOptions): string {
  const locale = i18n().locale;
  const remote = Boolean(options?.remote);
  const key = `${locale}\0${remote ? "rdoc" : "doc"}\0${markdown}`;
  const cached = blockHtmlCache.get(key);
  if (cached !== undefined) return cached;
  const html = parseMarkdownHtml(markdown, remote);
  if (!options?.streaming) {
    blockHtmlCache.set(key, html);
  }
  return html;
}

export function hasHtmlToken(tokens: readonly unknown[]): boolean {
  for (const raw of tokens) {
    if (!raw || typeof raw !== "object") continue;
    const tok = raw as {
      type?: unknown;
      tokens?: readonly unknown[];
      items?: readonly unknown[];
      header?: readonly unknown[];
      rows?: readonly (readonly unknown[])[];
    };
    if (tok.type === "html") return true;
    if (Array.isArray(tok.tokens) && hasHtmlToken(tok.tokens)) return true;
    if (Array.isArray(tok.items) && hasHtmlToken(tok.items)) return true;
    if (Array.isArray(tok.header) && hasHtmlToken(tok.header)) return true;
    if (Array.isArray(tok.rows)) {
      for (const row of tok.rows) {
        if (Array.isArray(row) && hasHtmlToken(row)) return true;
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
    tokens.map((tok) => {
      const single: TokensList = Object.assign([tok], { links });
      return sanitizeHtml(marked.parser(single));
    }),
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
  const tailTokens: TokensList = marked.lexer(tail);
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
  const stableBlocks =
    newlyFrozen.length > 0
      ? [...baseBlocks, ...renderTokenList(newlyFrozen, tailTokens.links, remote)]
      : baseBlocks;
  const remaining = tailTokens.slice(i).filter((t) => t.type !== "space" && t.type !== "def");
  let blocks: string[];
  if (stableBlocks.length === 0 && remaining.length <= 1) {
    blocks = [renderMarkdown(markdown, { remote, streaming: true })];
  } else {
    const tailBlocks = renderTokenList(remaining, tailTokens.links, remote);
    blocks = stableBlocks.length > 0 ? [...stableBlocks, ...tailBlocks] : tailBlocks;
  }
  return { locale, remote, source: markdown, stableRaw, settledRaw, stableBlocks, blocks };
}

export function renderMarkdownBlocks(markdown: string, options?: RenderMarkdownOptions): string[] {
  const locale = i18n().locale;
  const remote = Boolean(options?.remote);
  const streaming = Boolean(options?.streaming);
  const docKey = `${locale}\0${remote ? "r\0" : ""}${markdown}`;
  const cachedDoc = docBlocksCache.get(docKey);
  if (cachedDoc !== undefined) return cachedDoc;

  const tokens: TokensList = marked.lexer(markdown);
  const hasRefLinks = Object.keys(tokens.links).length > 0;
  const meaningful = tokens.filter((t) => t.type !== "space" && t.type !== "def");
  let result: string[];
  if (meaningful.length <= 1) {
    const singleKey = `${locale}\0${remote ? "rdoc" : "doc"}\0${markdown}`;
    const cachedSingle = blockHtmlCache.get(singleKey);
    if (cachedSingle !== undefined) return [cachedSingle];
    result = [parseMarkdownHtml(markdown, remote)];
  } else {
    const hasHtml = hasHtmlToken(meaningful);
    const cacheBlocks = !streaming && !hasRefLinks && !hasHtml;
    const prefix = `${locale}\0${remote ? "r:" : ""}`;
    const blockKey = (tok: Token) => `${prefix}${tok.type}\0${tok.raw}`;
    result = withRenderRemote(remote, () => {
      const blocks = meaningful.map((tok) =>
        cacheBlocks ? blockHtmlCache.get(blockKey(tok)) : undefined,
      );
      const pending: number[] = [];
      const raw: string[] = [];
      for (const [i, html] of blocks.entries()) {
        if (html !== undefined) continue;
        const tok = meaningful[i];
        if (!tok) continue;
        pending.push(i);
        raw.push(marked.parser(Object.assign([tok], { links: tokens.links })));
      }
      const clean = hasHtml ? raw.map(sanitizeHtml) : sanitizeHtmlBlocks(raw);
      pending.forEach((index, k) => {
        const html = clean[k];
        if (html === undefined) return;
        blocks[index] = html;
        const tok = meaningful[index];
        if (cacheBlocks && tok) blockHtmlCache.set(blockKey(tok), html);
      });
      return blocks.map((html) => html ?? "");
    });
  }
  if (!streaming) {
    docBlocksCache.set(docKey, result);
  }
  return result;
}
