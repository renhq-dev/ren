import {
  fileBaseName,
  fileDirName,
  isAbsoluteFsPath,
  isVideoPath,
  LINE_FRAGMENT_RE,
  LINE_SUFFIX_RE,
  parseFileHref,
  resolvePosixPath,
  safeDecode,
} from "../links";
import {
  isEdgeRoutePathname,
  isLocalImageQueryUrl,
  isLocalImageUrl,
  parseLocalVideoQueryPath,
} from "../platform/edgeContract";
import {
  hasControlChar,
  IMAGE_SCHEME_RE,
  parseHttpUrlAgainstApp,
  resolveImageUrl,
  SAFE_DATA_IMAGE_RE,
  safeLocalImageUrl,
} from "../timeline/imageUrl";
import {
  extractDocumentMarkdownLinks,
  renderDocumentMarkdownBlocks,
  type DocumentMarkdownImageTarget,
  type DocumentMarkdownLinkTarget,
} from "../timeline/markdown";
import { parseMessageSegments } from "../timeline/segments";
import { MAX_HIGHLIGHT_BYTES, type FileOrigin } from "./filePreview";
import { nextHeadingSlug, slugifyHeading } from "./headingSlug";

export type DocumentHostMode = FileOrigin["kind"];

interface FrontmatterEntry {
  key: string;
  value: string;
}

export interface ExtractedMarkdown {
  entries: FrontmatterEntry[];
  hasFrontmatter: boolean;
  body: string;
}

export type DocumentLinkTarget = DocumentMarkdownLinkTarget;
export type DocumentImageTarget = DocumentMarkdownImageTarget;

export type DocumentSegment =
  | { kind: "markdown"; key: string; blocks: readonly string[] }
  | { kind: "code"; key: string; lang: string; code: string };

export interface RenderedMarkdownDocument {
  frontmatter: readonly FrontmatterEntry[];
  segments: readonly DocumentSegment[];
}

export interface RenderMarkdownDocumentOptions {
  filePath: string;
  origin: FileOrigin;
}

const MARKDOWN_FILE_RE = /[^/]\.(?:md|markdown)$/i;
const FRONTMATTER_KEY_RE =
  /^(?:([A-Za-z0-9_.-]+)|"([^"\n]+)"|'([^'\n]+)')[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
const BLOCK_SCALAR_RE = /^[|>][+-]?\d*(?:[ \t]+#.*)?$/;
const FLOW_CLOSE_LINE_RE = /^[ \t]*[\]}][ \t]*(?:#.*)?$/;
const EXTERNAL_HREF_RE = /^(?:https?:\/\/|mailto:)/i;
const EXTERNAL_IMAGE_RE = /^https?:\/\//i;
const FILE_LINE_SUFFIX_RE = /^([^/:]+\.[^/:]+):(\d+)(?:-(\d+)|:\d+)?$/;

export function isMarkdownFilePath(filePath: string): boolean {
  const name = fileBaseName(filePath);
  return name.length > 0 && MARKDOWN_FILE_RE.test(name);
}

export function canPreviewMarkdown(filePath: string, size: number): boolean {
  return isMarkdownFilePath(filePath) && size <= MAX_HIGHLIGHT_BYTES;
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"')) {
    let i = 1;
    while (i < trimmed.length && trimmed[i] !== '"') {
      if (trimmed[i] === "\\") i++;
      i++;
    }
    if (i >= trimmed.length) return "";
    const trailing = trimmed.slice(i + 1).trim();
    if (trailing && !trailing.startsWith("#")) return "";
    return trimmed
      .slice(1, i)
      .replace(/\\(["\\/nrt])/g, (_, ch: string) =>
        ch === "n" || ch === "r" || ch === "t" ? " " : ch,
      )
      .trim();
  }
  if (trimmed.startsWith("'")) {
    let i = 1;
    while (i < trimmed.length) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          i += 2;
          continue;
        }
        break;
      }
      i++;
    }
    if (i >= trimmed.length) return "";
    const trailing = trimmed.slice(i + 1).trim();
    if (trailing && !trailing.startsWith("#")) return "";
    return trimmed.slice(1, i).replaceAll("''", "'").trim();
  }
  const commentAt = trimmed.search(/[ \t]+#/);
  return (commentAt === -1 ? trimmed : trimmed.slice(0, commentAt)).trim();
}

function parseFlowArray(raw: string): string | null {
  const closeAt = raw.lastIndexOf("]");
  if (closeAt <= 0) return null;
  const trailing = raw.slice(closeAt + 1).trim();
  if (trailing && !trailing.startsWith("#")) return null;
  const inner = raw.slice(1, closeAt).trim();
  if (!inner) return null;
  const items: string[] = [];
  let start = 0;
  let quote = "";
  let started = false;
  for (let i = 0; i <= inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < inner.length) i++;
      else if (quote === "'" && ch === "'" && inner[i + 1] === "'") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (i === inner.length || ch === ",") {
      const val = unquoteScalar(inner.slice(start, i));
      if (val) items.push(val);
      start = i + 1;
      started = false;
    } else if ((ch === '"' || ch === "'") && !started) {
      quote = ch;
      started = true;
    } else if (ch === "[" || ch === "{") {
      return null;
    } else if (ch !== " " && ch !== "\t") {
      started = true;
    }
  }
  return quote || items.length === 0 ? null : items.join(" · ");
}

function parseFrontmatterValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || BLOCK_SCALAR_RE.test(trimmed) || trimmed.startsWith("{")) return null;
  if (trimmed.startsWith("[")) return parseFlowArray(trimmed);
  return unquoteScalar(trimmed) || null;
}

export function extractFrontmatter(source: string): ExtractedMarkdown {
  const normalized = (source.startsWith("\uFEFF") ? source.slice(1) : source).replace(
    /\r\n?/g,
    "\n",
  );
  const lines = normalized.split("\n");
  if (!/^---[ \t]*$/.test(lines[0] ?? "")) {
    return { entries: [], hasFrontmatter: false, body: normalized };
  }
  const closeIndex = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
  if (closeIndex === -1) {
    return { entries: [], hasFrontmatter: false, body: normalized };
  }

  const blockLines = lines.slice(1, closeIndex);
  const entries: FrontmatterEntry[] = [];
  if (blockLines.some((line) => line.trim() !== "")) {
    let seenKey = false;
    for (const line of blockLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (/^[ \t]+/.test(line) || /^-[ \t]+/.test(line) || FLOW_CLOSE_LINE_RE.test(line)) {
        if (!seenKey) return { entries: [], hasFrontmatter: false, body: normalized };
        continue;
      }
      const match = FRONTMATTER_KEY_RE.exec(line);
      if (!match) return { entries: [], hasFrontmatter: false, body: normalized };
      seenKey = true;
      const key = match.at(1) ?? match.at(2) ?? match.at(3) ?? "";
      const value = parseFrontmatterValue(match.at(4) ?? "");
      if (value) entries.push({ key, value });
    }
    if (!seenKey) return { entries: [], hasFrontmatter: false, body: normalized };
  }

  const body = lines
    .slice(closeIndex + 1)
    .join("\n")
    .replace(/^\n+/, "");
  return { entries, hasFrontmatter: true, body };
}

export function resolveRelativePath(baseDir: string, relativePath: string): string {
  return resolvePosixPath(baseDir, safeDecode(relativePath));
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
    return { line, endLine: line && end && end > line ? end : null, heading: null };
  }
  const heading = safeDecode(rawFragment).trim();
  return { line: null, endLine: null, heading: heading || null };
}

export function resolveDocumentLink(href: string, baseDir: string): DocumentLinkTarget | null {
  const trimmed = href.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  if (trimmed.startsWith("#")) return { kind: "anchor", href: trimmed };
  if (EXTERNAL_HREF_RE.test(trimmed)) return { kind: "external", href: trimmed };

  const fileLink = parseFileHref(trimmed);
  if (fileLink) {
    if (hasControlChar(fileLink.path)) return null;
    const hashAt = trimmed.indexOf("#");
    const parsed = parseFragment(hashAt === -1 ? "" : trimmed.slice(hashAt + 1));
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

  if (IMAGE_SCHEME_RE.test(rawPath.replace(/\s+/g, "")) && !FILE_LINE_SUFFIX_RE.test(rawPath)) {
    return null;
  }

  const suffix = LINE_SUFFIX_RE.exec(rawPath);
  const pathPart = suffix ? rawPath.slice(0, suffix.index) : rawPath;
  if (!pathPart) return null;

  const resolvedPath = resolveRelativePath(baseDir, pathPart);
  if (resolvedPath === "/" || hasControlChar(resolvedPath)) return null;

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
  return { kind: "file", link: { path: resolvedPath, line, endLine, fragment } };
}

function resolvesToBlockedEdgeRoute(rawUrl: string): boolean {
  const resolved = parseHttpUrlAgainstApp(rawUrl);
  return (
    !resolved ||
    resolved.crossHostRelative ||
    hasControlChar(resolved.normalizedPath) ||
    isEdgeRoutePathname(resolved.normalizedPath)
  );
}

export function resolveDocumentImage(
  href: string,
  baseDir: string,
  hostMode: DocumentHostMode,
): DocumentImageTarget {
  const trimmed = href.trim();
  if (!trimmed || hasControlChar(trimmed)) return { kind: "blocked" };
  if (EXTERNAL_IMAGE_RE.test(trimmed)) {
    const safe = resolveImageUrl(trimmed, {
      remote: hostMode !== "local",
      allowBlob: false,
      allowProtocolRelative: false,
    });
    return safe ? { kind: "external", src: safe } : { kind: "blocked" };
  }
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return { kind: "external", src: trimmed };
  }
  if (isLocalImageQueryUrl(trimmed) && !trimmed.includes("\\")) {
    if (hasControlChar(safeDecode(trimmed))) return { kind: "blocked" };
    return hostMode === "local" ? { kind: "local", src: trimmed } : { kind: "blocked" };
  }
  if (/^[\\/]{2}/.test(trimmed)) return { kind: "blocked" };

  let resolvedPath: string | null = null;
  const fileLink = parseFileHref(trimmed);
  if (fileLink) {
    resolvedPath = fileLink.path;
  } else if (isAbsoluteFsPath(trimmed)) {
    if (resolvesToBlockedEdgeRoute(trimmed)) return { kind: "blocked" };
    resolvedPath = resolvePosixPath("/", safeDecode(trimmed.split(/[?#]/)[0] ?? ""));
  } else if (!IMAGE_SCHEME_RE.test(trimmed.replace(/\s+/g, ""))) {
    if (resolvesToBlockedEdgeRoute(trimmed)) return { kind: "blocked" };
    const rawPath = trimmed.split(/[?#]/)[0];
    if (rawPath) {
      const normalizedRel = resolvePosixPath("/", safeDecode(rawPath));
      if (isLocalImageUrl(trimmed) || isEdgeRoutePathname(normalizedRel)) {
        return { kind: "blocked" };
      }
      resolvedPath = resolveRelativePath(baseDir, rawPath);
    }
  }

  if (!resolvedPath || resolvedPath === "/" || hasControlChar(resolvedPath)) {
    return { kind: "blocked" };
  }
  if (isVideoPath(resolvedPath)) {
    return { kind: "video", link: { path: resolvedPath, line: null, endLine: null } };
  }
  if (hostMode === "local") {
    const localSrc = safeLocalImageUrl(resolvedPath);
    return localSrc ? { kind: "local", src: localSrc } : { kind: "blocked" };
  }
  if (hostMode === "remote") {
    return { kind: "remote", path: resolvedPath };
  }
  return { kind: "blocked" };
}

export function findHeadingElement(
  container: HTMLElement,
  rawFragment: string,
): HTMLElement | null {
  const decoded = safeDecode(rawFragment.replace(/^#/, "")).trim();
  if (!decoded) return null;
  const targets = new Set(
    [decoded, decoded.toLowerCase(), slugifyHeading(decoded)].filter(Boolean),
  );
  for (const el of container.querySelectorAll<HTMLElement>("[data-md-heading]")) {
    const slug = el.dataset.mdHeading ?? "";
    if (targets.has(slug)) return el;
  }
  return null;
}

function encodeFilePathUri(filePath: string): string {
  return filePath
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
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
    } else {
      const videoPath = parseLocalVideoQueryPath(seg.src);
      if (videoPath !== null) {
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
  const ctx = {
    baseDir: fileDirName(options.filePath),
    hostMode: options.origin.kind,
    slugCounts: new Map<string, number>(),
    resolveLink: resolveDocumentLink,
    resolveImage: resolveDocumentImage,
    nextHeadingSlug,
  };
  const docLinks = extractDocumentMarkdownLinks(extracted.body);
  const segments: DocumentSegment[] = [];
  for (const seg of segmentMarkdownDocument(extracted.body)) {
    if (seg.kind === "code") {
      segments.push(seg);
      continue;
    }
    const blocks = renderDocumentMarkdownBlocks(seg.text, docLinks, ctx);
    if (blocks.length > 0) {
      segments.push({ kind: "markdown", key: seg.key, blocks });
    }
  }
  return { frontmatter: extracted.entries, segments };
}
