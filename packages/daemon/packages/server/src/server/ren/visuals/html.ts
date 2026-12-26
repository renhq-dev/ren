import { readFile, realpath, stat } from "node:fs/promises";
import { extname } from "node:path";
import {
  DATA_SCRIPT_TYPES,
  HTML_NS,
  isInteractiveSvgAnimation,
} from "@ren/protocol/ren/visual-policy";
import {
  defaultTreeAdapter,
  parse,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
  type ParserOptions,
} from "parse5";
import {
  type AssetRefs,
  checkAssetRef,
  EXTERNAL_URL_RE,
  IMAGE_MIME,
  isUrlAttribute,
  localImagePath,
  MAX_HTML_BYTES,
  MAX_HTML_DEPTH,
  MAX_IMAGE_BYTES,
  MODE_META,
  normalizeUrlCandidate,
  scanCssSecurity,
  sniffImageMime,
  srcsetUrls,
  THEME_STYLE,
  VIEWPORT_HEIGHT_UNIT,
  viewportError,
  VisualValidationError,
} from "./htmlPolicy.js";

export {
  CANVAS_WIDTH,
  MAX_HTML_BYTES,
  sniffImageMime,
  srcsetUrls,
  VisualValidationError,
} from "./htmlPolicy.js";

class HtmlDepthError extends VisualValidationError {
  constructor() {
    super(`HTML nesting depth exceeds ${MAX_HTML_DEPTH} levels.`);
  }
}

export type VisualModeOption = "auto" | "static" | "interactive";
export type VisualMode = "static" | "interactive";

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlTemplate = DefaultTreeAdapterTypes.Template;
type HtmlDocumentType = DefaultTreeAdapterTypes.DocumentType;

function parseHtml(
  html: string,
  options?: Omit<ParserOptions<DefaultTreeAdapterMap>, "treeAdapter">,
): DefaultTreeAdapterTypes.Document {
  const depths = new WeakMap<object, number>();
  const recordDepth = (parent: object, child: object) => {
    const depth = (depths.get(parent) ?? 0) + 1;
    if (depth > MAX_HTML_DEPTH) throw new HtmlDepthError();
    depths.set(child, depth);
    if ("content" in child && child.content && typeof child.content === "object") {
      depths.set(child.content, depth);
    }
  };
  const treeAdapter = {
    ...defaultTreeAdapter,
    appendChild(
      parentNode: DefaultTreeAdapterTypes.ParentNode,
      newNode: DefaultTreeAdapterTypes.ChildNode,
    ) {
      recordDepth(parentNode, newNode);
      defaultTreeAdapter.appendChild(parentNode, newNode);
    },
    insertBefore(
      parentNode: DefaultTreeAdapterTypes.ParentNode,
      newNode: DefaultTreeAdapterTypes.ChildNode,
      referenceNode: DefaultTreeAdapterTypes.ChildNode,
    ) {
      recordDepth(parentNode, newNode);
      defaultTreeAdapter.insertBefore(parentNode, newNode, referenceNode);
    },
  };
  return parse(html, { ...options, treeAdapter });
}

function isHtmlElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node;
}

function isDocumentType(node: HtmlNode): node is HtmlDocumentType {
  return node.nodeName === "#documentType";
}

function* iterElements(root: HtmlNode, includeTemplates: boolean): IterableIterator<HtmlElement> {
  const stack: HtmlNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) break;
    if (isHtmlElement(node)) {
      yield node;
      if (includeTemplates && node.tagName === "template" && node.namespaceURI === HTML_NS) {
        stack.push((node as HtmlTemplate).content);
      }
    }
    if ("childNodes" in node) {
      const children = node.childNodes;
      for (let i = children.length - 1; i >= 0; i -= 1) {
        const child = children.at(i);
        if (child) stack.push(child);
      }
    }
  }
}

function styleTextContent(el: HtmlElement): string {
  let out = "";
  for (const child of el.childNodes) {
    if (child.nodeName === "#text" && "value" in child) out += child.value;
  }
  return out;
}

function assertSandboxSafeDoc(doc: DefaultTreeAdapterTypes.Document): void {
  const refs: AssetRefs = { external: new Set(), unresolved: new Set() };
  for (const el of iterElements(doc, true)) {
    const tag = el.tagName.toLowerCase();
    if (tag === "style") {
      const unit = scanCssSecurity(styleTextContent(el), refs);
      if (unit) throw viewportError(unit);
    }
    for (const attr of el.attrs) {
      const name = attr.prefix
        ? `${attr.prefix}:${attr.name}`.toLowerCase()
        : attr.name.toLowerCase();
      const value = attr.value.trim();
      if (name === "style") {
        const unit = scanCssSecurity(value, refs);
        if (unit) throw viewportError(unit);
      } else if (name === "height" || name === "width") {
        const match = VIEWPORT_HEIGHT_UNIT.exec(value);
        if (match) throw viewportError(match[0]);
      } else if (name === "srcset" && (tag === "img" || tag === "source")) {
        for (const url of srcsetUrls(value)) checkAssetRef(url, refs, false);
      } else if (tag === "img" && name === "src") {
        const normalized = normalizeUrlCandidate(value);
        if (EXTERNAL_URL_RE.test(normalized)) refs.external.add(normalized);
      } else if (isUrlAttribute(tag, name)) {
        checkAssetRef(value, refs, tag === "use");
      }
    }
  }
  if (refs.external.size > 0) {
    throw new VisualValidationError(
      `External asset URLs are blocked inside visuals; inline them instead: ${[...refs.external].join(", ")}`,
    );
  }
  if (refs.unresolved.size > 0) {
    throw new VisualValidationError(
      `Asset references can't resolve inside visuals; inline them as data: URIs: ${[...refs.unresolved].join(", ")}`,
    );
  }
}

export function assertSandboxSafe(html: string): void {
  assertSandboxSafeDoc(parseHtml(html));
}

async function inlineImage(raw: string): Promise<{ file: string; load: () => Promise<string> }> {
  const supplied = localImagePath(raw);
  if (!supplied) {
    throw new VisualValidationError(
      `Image source "${raw}" must be an absolute path, ~/ path, file:// URL, or data: URI.`,
    );
  }
  let file: string;
  try {
    file = await realpath(supplied);
  } catch {
    throw new VisualValidationError(`Image not found: ${supplied}`);
  }
  if (!IMAGE_MIME[extname(file).toLowerCase()])
    throw new VisualValidationError(`Unsupported image type: ${file}`);
  const info = await stat(file);
  if (!info.isFile()) throw new VisualValidationError(`Image is not a file: ${file}`);
  if (info.size > MAX_IMAGE_BYTES) {
    throw new VisualValidationError(`Image exceeds ${MAX_IMAGE_BYTES / 1048576} MiB: ${file}`);
  }
  return {
    file,
    load: async () => {
      const bytes = await readFile(file);
      const mime = sniffImageMime(bytes);
      if (!mime) throw new VisualValidationError(`File is not a supported image: ${file}`);
      return `data:${mime};base64,${bytes.toString("base64")}`;
    },
  };
}

function budgetError(): VisualValidationError {
  return new VisualValidationError(
    `HTML with inlined images exceeds ${MAX_HTML_BYTES / 1048576} MiB.`,
  );
}

function findAttrEndOffset(html: string, start: number, limit: number): number {
  const isSpace = (ch: string) =>
    ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\r";
  let i = start;
  while (i < limit && !isSpace(html.charAt(i)) && !/[=/>]/.test(html.charAt(i))) i += 1;
  while (i < limit && isSpace(html.charAt(i))) i += 1;
  if (i >= limit || html.charAt(i) !== "=") return i;
  i += 1;
  while (i < limit && isSpace(html.charAt(i))) i += 1;
  if (i >= limit) return limit;
  const quote = html.charAt(i);
  if (quote === '"' || quote === "'") {
    i += 1;
    while (i < limit && html.charAt(i) !== quote) i += 1;
    return i < limit ? i + 1 : limit;
  }
  while (i < limit && !isSpace(html.charAt(i)) && html.charAt(i) !== ">") i += 1;
  return i;
}

async function inlineLocalImagesFromDoc(
  html: string,
  doc: DefaultTreeAdapterTypes.Document,
): Promise<{ html: string; changed: boolean }> {
  const candidates: { start: number; end: number; value: string }[] = [];
  for (const el of iterElements(doc, true)) {
    if (el.tagName !== "img" || el.namespaceURI !== HTML_NS) continue;
    const src = el.attrs.find((attr) => !attr.prefix && attr.name === "src");
    const loc = el.sourceCodeLocation?.attrs?.src;
    if (!src || !loc) continue;
    const value = src.value.trim();
    if (!value || /^data:/i.test(value)) continue;
    const tagLimit =
      el.sourceCodeLocation?.startTag?.endOffset ?? el.sourceCodeLocation?.endOffset ?? html.length;
    const end = Math.max(loc.endOffset, findAttrEndOffset(html, loc.startOffset, tagLimit));
    candidates.push({ start: loc.startOffset, end, value });
  }
  if (candidates.length === 0) return { html, changed: false };
  candidates.sort((a, b) => a.start - b.start);
  const edits: { start: number; end: number; text: string }[] = [];
  const loaded = new Map<string, string>();
  let projected = Buffer.byteLength(html, "utf8");
  for (const candidate of candidates) {
    const image = await inlineImage(candidate.value);
    let uri = loaded.get(image.file);
    if (uri === undefined) {
      uri = await image.load();
      loaded.set(image.file, uri);
    }
    const text = `src="${uri}"`;
    const nextChar = html.charAt(candidate.end);
    const replacement = nextChar && !/[\s/>]/.test(nextChar) ? `${text} ` : text;
    projected +=
      replacement.length - Buffer.byteLength(html.slice(candidate.start, candidate.end), "utf8");
    if (projected > MAX_HTML_BYTES) throw budgetError();
    edits.push({ start: candidate.start, end: candidate.end, text: replacement });
  }
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += html.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return { html: out + html.slice(cursor), changed: true };
}

function attrValue(el: HtmlElement, name: string): string | null {
  const attr = el.attrs.find((entry) => !entry.prefix && entry.name.toLowerCase() === name);
  return attr ? attr.value.trim().toLowerCase() : null;
}

function isBootstrap(el: HtmlElement): boolean {
  if (el.namespaceURI !== HTML_NS) return false;
  const id = el.attrs.find((attr) => !attr.prefix && attr.name === "id")?.value.trim() ?? "";
  return (
    (el.tagName === "style" && id === "ren-visual-theme") ||
    (el.tagName === "script" && id === "ren-visual-links")
  );
}

function detectVisualModeDoc(doc: DefaultTreeAdapterTypes.Document): VisualMode {
  for (const el of iterElements(doc, false)) {
    const tag = el.tagName.toLowerCase();
    if (el.attrs.some((attr) => attr.name.toLowerCase().startsWith("on"))) return "interactive";
    if (tag === "canvas") return "interactive";
    if (
      tag === "meta" &&
      attrValue(el, "name") === "ren-visual-mode" &&
      attrValue(el, "content") === "interactive"
    ) {
      return "interactive";
    }
    if (
      isInteractiveSvgAnimation(
        tag,
        attrValue(el, "attributename"),
        attrValue(el, "begin"),
        attrValue(el, "end"),
      )
    ) {
      return "interactive";
    }
    if (tag === "script" && !isBootstrap(el)) {
      if (!DATA_SCRIPT_TYPES.has(attrValue(el, "type") ?? "")) return "interactive";
    }
  }
  return "static";
}

export function detectVisualMode(raw: string): VisualMode {
  let doc: DefaultTreeAdapterTypes.Document;
  try {
    doc = parseHtml(raw);
  } catch (err) {
    if (err instanceof HtmlDepthError) return "interactive";
    throw err;
  }
  return detectVisualModeDoc(doc);
}

function findThemeInsertionOffsets(doc: DefaultTreeAdapterTypes.Document): {
  headEnd: number | null;
  rootEnd: number | null;
  doctypeEnd: number | null;
} {
  let headEnd: number | null = null;
  let rootEnd: number | null = null;
  let doctypeEnd: number | null = null;
  for (const child of doc.childNodes) {
    if (isDocumentType(child) && child.sourceCodeLocation) {
      doctypeEnd = child.sourceCodeLocation.endOffset;
      break;
    }
  }
  for (const el of iterElements(doc, false)) {
    if (el.namespaceURI !== HTML_NS) continue;
    const startTag = el.sourceCodeLocation?.startTag;
    if (!startTag) continue;
    if (el.tagName === "head" && headEnd === null) headEnd = startTag.endOffset;
    if (el.tagName === "html" && rootEnd === null) rootEnd = startTag.endOffset;
  }
  return { headEnd, rootEnd, doctypeEnd };
}

function injectThemeFromDoc(
  raw: string,
  rawDoc: DefaultTreeAdapterTypes.Document,
  interactive = false,
): string {
  const stripRanges: { start: number; end: number }[] = [];
  for (const el of iterElements(rawDoc, false)) {
    if (!isBootstrap(el)) continue;
    const loc = el.sourceCodeLocation;
    if (!loc) continue;
    stripRanges.push({ start: loc.startOffset, end: loc.endOffset });
  }
  let html = raw;
  let doc = rawDoc;
  if (stripRanges.length > 0) {
    stripRanges.sort((a, b) => a.start - b.start);
    let stripped = "";
    let cursor = 0;
    for (const range of stripRanges) {
      if (range.start < cursor) continue;
      let end = range.end;
      while (end < raw.length && (raw[end] === "\n" || raw[end] === "\r")) end += 1;
      stripped += raw.slice(cursor, range.start);
      cursor = end;
    }
    html = stripped + raw.slice(cursor);
    doc = parseHtml(html, { sourceCodeLocationInfo: true });
  }

  const { headEnd, rootEnd, doctypeEnd } = findThemeInsertionOffsets(doc);
  const preamble = `<meta charset="utf-8">\n${interactive ? `${MODE_META}\n` : ""}${THEME_STYLE}`;
  if (headEnd !== null) {
    const rest = html.slice(headEnd).replace(/^\r?\n/, "");
    return `${html.slice(0, headEnd)}\n${preamble}\n${rest}`;
  }
  const headBlock = `<head>\n${preamble}\n</head>`;
  if (rootEnd !== null) return `${html.slice(0, rootEnd)}${headBlock}${html.slice(rootEnd)}`;
  if (doctypeEnd !== null) {
    return `${html.slice(0, doctypeEnd)}${headBlock}${html.slice(doctypeEnd)}`;
  }
  return `<!DOCTYPE html><html>${headBlock}<body>${html}</body></html>`;
}

export function injectTheme(raw: string, interactive = false): string {
  return injectThemeFromDoc(raw, parseHtml(raw, { sourceCodeLocationInfo: true }), interactive);
}

export async function buildVisualHtml(
  raw: string,
  mode: VisualModeOption = "auto",
): Promise<string> {
  if (!raw.trim()) throw new VisualValidationError("HTML is empty.");
  if (Buffer.byteLength(raw, "utf8") > MAX_HTML_BYTES) {
    throw new VisualValidationError(`HTML exceeds ${MAX_HTML_BYTES / 1048576} MiB.`);
  }
  const rejectInteractive = (doc: DefaultTreeAdapterTypes.Document) => {
    if (mode === "static" && detectVisualModeDoc(doc) === "interactive") {
      throw new VisualValidationError(
        'A static visual can\'t contain <script>, inline on* event handlers, <canvas>, or the interactive ren-visual-mode meta. Remove them, or pass mode "interactive" to render a prototype that opens in a dialog.',
      );
    }
  };
  const rawDoc = parseHtml(raw, { sourceCodeLocationInfo: true });
  assertSandboxSafeDoc(rawDoc);
  rejectInteractive(rawDoc);
  const themed = injectThemeFromDoc(raw, rawDoc, mode === "interactive");
  const themedDoc = parseHtml(themed, { sourceCodeLocationInfo: true });
  assertSandboxSafeDoc(themedDoc);
  rejectInteractive(themedDoc);
  const inlined = await inlineLocalImagesFromDoc(themed, themedDoc);
  if (!inlined.changed) {
    if (Buffer.byteLength(themed, "utf8") > MAX_HTML_BYTES) throw budgetError();
    return themed;
  }
  if (Buffer.byteLength(inlined.html, "utf8") > MAX_HTML_BYTES) throw budgetError();
  const finalDoc = parseHtml(inlined.html);
  assertSandboxSafeDoc(finalDoc);
  rejectInteractive(finalDoc);
  return inlined.html;
}
