import { Marked, Renderer, type Token, type Tokens, type TokensList } from "marked";
import { fileBaseName, fileDirName, isAbsoluteFsPath, isVideoPath, parseFileHref } from "../links";
import {
  escapeAttr,
  hasHtmlToken,
  renderFileLink,
  renderListItem,
  sanitizeHtml,
  sanitizeHtmlBlocks,
  type DocumentFileLink,
} from "../timeline/markdown";
import { parseMessageSegments } from "../timeline/segments";
import { MAX_HIGHLIGHT_BYTES, type FilePreviewMode, type FilePreviewTarget } from "./filePreview";

export type DocumentHostMode = "local" | "remote" | "unresolved";

interface FrontmatterEntry {
  key: string;
  value: string;
}

export interface ExtractedMarkdown {
  entries: FrontmatterEntry[];
  hasFrontmatter: boolean;
  body: string;
}

export type DocumentLinkTarget =
  | { kind: "anchor"; href: string }
  | { kind: "external"; href: string }
  | { kind: "file"; link: DocumentFileLink };

export type DocumentImageTarget =
  | { kind: "external"; src: string }
  | { kind: "local"; src: string }
  | { kind: "remote"; path: string }
  | { kind: "video"; link: DocumentFileLink }
  | { kind: "blocked" };

export type DocumentSegment =
  | { kind: "markdown"; key: string; blocks: readonly string[] }
  | { kind: "code"; key: string; lang: string; code: string };

export interface RenderedMarkdownDocument {
  frontmatter: readonly FrontmatterEntry[];
  segments: readonly DocumentSegment[];
}

export interface RenderMarkdownDocumentOptions {
  filePath: string;
  local: boolean;
  hostId?: string | null;
}

const MARKDOWN_FILE_RE = /[^/]\.(?:md|markdown)$/i;
const FRONTMATTER_KEY_RE = /^([A-Za-z0-9_.-]+)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
const BLOCK_SCALAR_RE = /^[|>][+-]?\d*$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const EXTERNAL_HREF_RE = /^(?:https?:\/\/|mailto:)/i;
const EXTERNAL_IMAGE_RE = /^https?:\/\//i;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
const FILE_LINE_SUFFIX_RE = /^([^/:]+\.[^/:]+):(\d+)(?:-(\d+)|:\d+)?$/;
const LINE_SUFFIX_RE = /:(\d+)(?:-(\d+)|:\d+)?$/;
const LINE_FRAGMENT_RE = /^L(\d+)(?:-L?(\d+))?$/i;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function isMarkdownFilePath(filePath: string): boolean {
  const name = fileBaseName(filePath);
  return name.length > 0 && MARKDOWN_FILE_RE.test(name);
}

export function canPreviewMarkdown(filePath: string, size: number): boolean {
  return isMarkdownFilePath(filePath) && size <= MAX_HIGHLIGHT_BYTES;
}

export function defaultFilePreviewMode(target: Pick<FilePreviewTarget, "line">): FilePreviewMode {
  return target.line !== null ? "source" : "preview";
}

function documentHostMode(target: Pick<FilePreviewTarget, "local" | "hostId">): DocumentHostMode {
  if (target.local) return "local";
  if (target.hostId) return "remote";
  return "unresolved";
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"')) {
    let end = -1;
    for (let i = 1; i < trimmed.length; i++) {
      if (trimmed[i] === "\\") {
        i++;
        continue;
      }
      if (trimmed[i] === '"') {
        end = i;
        break;
      }
    }
    if (end === -1) return "";
    const trailing = trimmed.slice(end + 1).trim();
    if (trailing && !trailing.startsWith("#")) return "";
    return trimmed
      .slice(1, end)
      .replace(/\\(["\\/nrt])/g, (_, ch: string) =>
        ch === "n" || ch === "r" || ch === "t" ? " " : ch,
      )
      .trim();
  }
  if (trimmed.startsWith("'")) {
    let end = -1;
    for (let i = 1; i < trimmed.length; i++) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          i++;
          continue;
        }
        end = i;
        break;
      }
    }
    if (end === -1) return "";
    const trailing = trimmed.slice(end + 1).trim();
    if (trailing && !trailing.startsWith("#")) return "";
    return trimmed.slice(1, end).replaceAll("''", "'").trim();
  }
  const commentAt = trimmed.search(/[ \t]+#/);
  return (commentAt === -1 ? trimmed : trimmed.slice(0, commentAt)).trim();
}

function parseYamlFlowArray(raw: string): string | null {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return null;
  const items: string[] = [];
  let current = "";
  let quote = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < inner.length) {
        current += ch + inner[i + 1];
        i++;
        continue;
      }
      if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      if (ch === quote) quote = "";
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "[" || ch === "{") {
      return null;
    } else if (ch === ",") {
      const value = unquoteYamlScalar(current);
      if (value) items.push(value);
      current = "";
    } else {
      current += ch;
    }
  }
  if (quote) return null;
  const last = unquoteYamlScalar(current);
  if (last) items.push(last);
  return items.length > 0 ? items.join(" · ") : null;
}

function parseFrontmatterValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || BLOCK_SCALAR_RE.test(trimmed) || trimmed.startsWith("{")) return null;
  if (trimmed.startsWith("[")) {
    const closeAt = trimmed.lastIndexOf("]");
    if (closeAt <= 0) return null;
    const trailing = trimmed.slice(closeAt + 1).trim();
    if (trailing && !trailing.startsWith("#")) return null;
    return parseYamlFlowArray(trimmed.slice(0, closeAt + 1));
  }
  const scalar = unquoteYamlScalar(trimmed);
  return scalar || null;
}

export function extractFrontmatter(source: string): ExtractedMarkdown {
  const normalized = (source.startsWith("\uFEFF") ? source.slice(1) : source).replace(
    /\r\n?/g,
    "\n",
  );
  const lines = normalized.split("\n");
  if (!/^---[ \t]*$/.test(lines[0] ?? "")) {
    return { entries: [], hasFrontmatter: false, body: source };
  }
  let closeIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex === -1) {
    return { entries: [], hasFrontmatter: false, body: source };
  }

  const blockLines = lines.slice(1, closeIndex);
  const hasNonBlank = blockLines.some((line) => line.trim() !== "");
  const entries: FrontmatterEntry[] = [];

  if (hasNonBlank) {
    let seenKey = false;
    for (const line of blockLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (/^[ \t]+/.test(line) || /^-[ \t]+/.test(line)) {
        if (!seenKey) return { entries: [], hasFrontmatter: false, body: source };
        continue;
      }
      const match = FRONTMATTER_KEY_RE.exec(line);
      if (!match) {
        return { entries: [], hasFrontmatter: false, body: source };
      }
      seenKey = true;
      const key = match[1];
      const rawValue = match[2] ?? "";
      const value = parseFrontmatterValue(rawValue);
      if (value) entries.push({ key, value });
    }
    if (!seenKey) {
      return { entries: [], hasFrontmatter: false, body: source };
    }
  }

  const body = lines
    .slice(closeIndex + 1)
    .join("\n")
    .replace(/^\n+/, "");
  return { entries, hasFrontmatter: true, body };
}

export function resolveRelativePath(baseDir: string, relativePath: string): string {
  const decodedBase = baseDir || "/";
  const decodedRel = safeDecode(relativePath);
  const stack: string[] = [];
  for (const part of decodedBase.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  for (const part of decodedRel.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return `/${stack.join("/")}`;
}

function parseFragment(rawFragment: string): {
  line: number | null;
  endLine: number | null;
  heading: string | null;
} {
  if (!rawFragment) return { line: null, endLine: null, heading: null };
  const range = LINE_FRAGMENT_RE.exec(rawFragment);
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : null;
    const line = start > 0 ? start : null;
    return {
      line,
      endLine: line && end && end > line ? end : null,
      heading: null,
    };
  }
  const heading = safeDecode(rawFragment).trim();
  return { line: null, endLine: null, heading: heading || null };
}

export function resolveDocumentLink(href: string, baseDir: string): DocumentLinkTarget | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#")) return { kind: "anchor", href: trimmed };
  if (EXTERNAL_HREF_RE.test(trimmed)) return { kind: "external", href: trimmed };

  const fileLink = parseFileHref(trimmed);
  if (fileLink) {
    const hashAt = trimmed.indexOf("#");
    const rawFragment = hashAt === -1 ? "" : trimmed.slice(hashAt + 1);
    const parsed = parseFragment(rawFragment);
    const fragment =
      !fileLink.line && parsed.heading && isMarkdownFilePath(fileLink.path) ? parsed.heading : null;
    return { kind: "file", link: { ...fileLink, fragment } };
  }

  if (trimmed.startsWith("/")) return null;

  const hashAt = trimmed.indexOf("#");
  const withoutHash = hashAt === -1 ? trimmed : trimmed.slice(0, hashAt);
  const rawFragment = hashAt === -1 ? "" : trimmed.slice(hashAt + 1);
  const rawPath = withoutHash.split("?")[0];
  if (!rawPath) return null;

  if (SCHEME_RE.test(rawPath) && !FILE_LINE_SUFFIX_RE.test(rawPath)) {
    return null;
  }

  const suffix = LINE_SUFFIX_RE.exec(rawPath);
  const pathPart = suffix ? rawPath.slice(0, suffix.index) : rawPath;
  if (!pathPart) return null;

  const resolvedPath = resolveRelativePath(baseDir, pathPart);
  if (resolvedPath === "/") return null;

  const frag = parseFragment(rawFragment);
  let line = frag.line;
  let endLine = frag.endLine;
  if (!line && suffix) {
    const start = Number(suffix[1]);
    const end = suffix[2] ? Number(suffix[2]) : null;
    line = start > 0 ? start : null;
    endLine = line && end && end > line ? end : null;
  }
  const fragment = !line && frag.heading && isMarkdownFilePath(resolvedPath) ? frag.heading : null;
  return {
    kind: "file",
    link: { path: resolvedPath, line, endLine, fragment },
  };
}

export function resolveDocumentImage(
  href: string,
  baseDir: string,
  hostMode: DocumentHostMode,
): DocumentImageTarget {
  const trimmed = href.trim();
  if (!trimmed) return { kind: "blocked" };
  if (EXTERNAL_IMAGE_RE.test(trimmed) || SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return { kind: "external", src: trimmed };
  }
  if (trimmed.startsWith("/local-image?")) {
    return hostMode === "local" ? { kind: "local", src: trimmed } : { kind: "blocked" };
  }
  if (trimmed.startsWith("//")) return { kind: "blocked" };

  let resolvedPath: string | null = null;
  const fileLink = parseFileHref(trimmed);
  if (fileLink) {
    resolvedPath = fileLink.path;
  } else if (isAbsoluteFsPath(trimmed)) {
    resolvedPath = safeDecode(trimmed.split(/[?#]/)[0]);
  } else if (!SCHEME_RE.test(trimmed)) {
    const rawPath = trimmed.split(/[?#]/)[0];
    if (rawPath) resolvedPath = resolveRelativePath(baseDir, rawPath);
  }

  if (!resolvedPath || resolvedPath === "/") return { kind: "blocked" };
  if (isVideoPath(resolvedPath)) {
    return { kind: "video", link: { path: resolvedPath, line: null, endLine: null } };
  }
  if (hostMode === "local") {
    return { kind: "local", src: `/local-image?path=${encodeURIComponent(resolvedPath)}` };
  }
  if (hostMode === "remote") {
    return { kind: "remote", path: resolvedPath };
  }
  return { kind: "blocked" };
}

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
    .replace(/ /g, "-");
}

export function nextHeadingSlug(text: string, counts: Map<string, number>): string {
  const base = slugifyHeading(text);
  if (!base) return "";
  let candidate = base;
  let suffix = counts.get(base) ?? 0;
  while (counts.has(candidate)) {
    suffix = Math.max(suffix, 1);
    candidate = `${base}-${suffix}`;
    suffix++;
  }
  counts.set(base, Math.max((counts.get(base) ?? 0) + 1, suffix));
  counts.set(candidate, 1);
  return candidate;
}

export function findHeadingElement(
  container: HTMLElement,
  rawFragment: string,
): HTMLElement | null {
  const decoded = safeDecode(rawFragment.replace(/^#/, "")).trim();
  if (!decoded) return null;
  const targets = [decoded, decoded.toLowerCase(), slugifyHeading(decoded)].filter(Boolean);
  for (const el of container.querySelectorAll<HTMLElement>("[data-md-heading]")) {
    const slug = el.dataset.mdHeading ?? "";
    if (targets.includes(slug)) return el;
  }
  return null;
}

function plainTokenText(tokens: readonly Token[]): string {
  let out = "";
  for (const token of tokens) {
    if ("tokens" in token && Array.isArray(token.tokens)) {
      out += plainTokenText(token.tokens);
    } else if (token.type === "image") {
      out += (token as Tokens.Image).text ?? "";
    } else if (token.type !== "html" && "text" in token && typeof token.text === "string") {
      out += token.text;
    }
  }
  return out;
}

interface ActiveDocumentContext {
  baseDir: string;
  hostMode: DocumentHostMode;
  slugCounts: Map<string, number>;
}

let activeContext: ActiveDocumentContext = {
  baseDir: "/",
  hostMode: "unresolved",
  slugCounts: new Map(),
};

const documentRenderer = new Renderer();

documentRenderer.heading = function ({ tokens, depth }) {
  const body = this.parser.parseInline(tokens);
  const slug = nextHeadingSlug(plainTokenText(tokens), activeContext.slugCounts);
  const attr = slug ? ` data-md-heading="${escapeAttr(slug)}"` : "";
  return `<h${depth}${attr}>${body}</h${depth}>\n`;
};

documentRenderer.link = function ({ href, title, tokens }) {
  const label = this.parser.parseInline(tokens);
  const resolved = href ? resolveDocumentLink(href, activeContext.baseDir) : null;
  if (!resolved) return `<a>${label}</a>`;
  if (resolved.kind === "file") {
    return renderFileLink(resolved.link, label, tokens.map((token) => token.raw).join(""));
  }
  const titleAttr = title ? ` title="${escapeAttr(title)}"` : "";
  if (resolved.kind === "anchor") {
    return `<a href="${escapeAttr(resolved.href)}"${titleAttr}>${label}</a>`;
  }
  const isHttp = /^https?:\/\//i.test(resolved.href);
  const targetAttr = isHttp ? ` target="_blank" rel="noopener noreferrer"` : "";
  return `<a href="${escapeAttr(resolved.href)}"${titleAttr}${targetAttr}>${label}</a>`;
};

documentRenderer.image = ({ href, title, text }) => {
  const altAttr = escapeAttr(text || "");
  const titleAttr = title ? ` title="${escapeAttr(title)}"` : "";
  const resolved = resolveDocumentImage(href, activeContext.baseDir, activeContext.hostMode);
  if (resolved.kind === "video") {
    return renderFileLink(resolved.link, altAttr, text || "");
  }
  if (resolved.kind === "remote") {
    return `<img data-remote-image-path="${escapeAttr(resolved.path)}" alt="${altAttr}"${titleAttr} decoding="async" />`;
  }
  if (resolved.kind === "local" || resolved.kind === "external") {
    return `<img src="${escapeAttr(resolved.src)}" alt="${altAttr}"${titleAttr} decoding="async" />`;
  }
  return `<img alt="${altAttr}"${titleAttr} decoding="async" />`;
};

documentRenderer.br = () => "<br>\n";

documentRenderer.table = function (token) {
  return `<div class="ren-table-wrap">${Renderer.prototype.table.call(this, token).trimEnd()}</div>\n`;
};

documentRenderer.checkbox = ({ checked }) =>
  `<input type="checkbox" aria-label="Task" disabled=""${checked ? ' checked=""' : ""}>`;

documentRenderer.list = function ({ ordered, start, items }) {
  const first = Number(start);
  const body = items.map((item, index) =>
    renderListItem(item, ordered ? first + index : null, (tokens) => this.parser.parse(tokens)),
  );
  if (!ordered) return `<ul>\n${body.join("")}</ul>\n`;
  return `<ol${first === 1 ? "" : ` start="${first}"`}>\n${body.join("")}</ol>\n`;
};

const documentMarked = new Marked({
  gfm: true,
  breaks: false,
  renderer: documentRenderer,
});

function withDocumentContext<T>(ctx: ActiveDocumentContext, run: () => T): T {
  const prev = activeContext;
  activeContext = ctx;
  try {
    return run();
  } finally {
    activeContext = prev;
  }
}

function encodeFilePathUri(filePath: string): string {
  return filePath
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function renderDocumentMarkdownBlocks(markdown: string, ctx: ActiveDocumentContext): string[] {
  return withDocumentContext(ctx, () => {
    const tokens: TokensList = documentMarked.lexer(markdown);
    const meaningful = tokens.filter((t) => t.type !== "space" && t.type !== "def");
    if (meaningful.length === 0) return [];
    if (meaningful.length === 1) {
      return [sanitizeHtml(documentMarked.parse(markdown, { async: false }))];
    }
    const raw = meaningful.map((tok) =>
      documentMarked.parser(Object.assign([tok], { links: tokens.links })),
    );
    return hasHtmlToken(meaningful) ? raw.map(sanitizeHtml) : sanitizeHtmlBlocks(raw);
  });
}

function segmentMarkdownDocument(
  body: string,
): Array<
  | { kind: "markdown"; key: string; text: string }
  | { kind: "code"; key: string; lang: string; code: string }
> {
  const rawSegments = parseMessageSegments(body);
  const out: Array<
    | { kind: "markdown"; key: string; text: string }
    | { kind: "code"; key: string; lang: string; code: string }
  > = [];
  let mdParts: string[] = [];
  let mdIndex = 0;

  const flushMarkdown = () => {
    if (mdParts.length === 0) return;
    out.push({ kind: "markdown", key: `md:${mdIndex++}`, text: mdParts.join("\n\n") });
    mdParts = [];
  };

  for (const seg of rawSegments) {
    if (seg.kind === "code") {
      flushMarkdown();
      out.push({ kind: "code", key: seg.key, lang: seg.lang, code: seg.code });
    } else if (seg.kind === "markdown") {
      mdParts.push(seg.text);
    } else if (seg.kind === "image") {
      mdParts.push(`![${seg.alt}](${seg.src})`);
    } else if (seg.kind === "visual") {
      mdParts.push(`[${seg.title}](file://${encodeFilePathUri(seg.path)})`);
    } else if (seg.kind === "video") {
      if (seg.src.startsWith("/local-video?path=")) {
        const videoPath = safeDecode(seg.src.slice("/local-video?path=".length));
        mdParts.push(
          `[${seg.caption || fileBaseName(videoPath)}](file://${encodeFilePathUri(videoPath)})`,
        );
      } else {
        mdParts.push(`[${seg.caption || seg.src}](${seg.src})`);
      }
    }
  }
  flushMarkdown();
  return out;
}

export function renderMarkdownDocument(
  source: string,
  options: RenderMarkdownDocumentOptions,
): RenderedMarkdownDocument {
  const extracted = extractFrontmatter(source);
  const ctx: ActiveDocumentContext = {
    baseDir: fileDirName(options.filePath),
    hostMode: documentHostMode(options),
    slugCounts: new Map(),
  };
  const segments: DocumentSegment[] = segmentMarkdownDocument(extracted.body).map((seg) =>
    seg.kind === "code"
      ? seg
      : {
          kind: "markdown",
          key: seg.key,
          blocks: renderDocumentMarkdownBlocks(seg.text, ctx),
        },
  );
  return { frontmatter: extracted.entries, segments };
}
