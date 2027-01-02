import { significantNodes, type CssNode } from "@ren/protocol/ren/visual-css-syntax";

export type CssUrlKind = "image" | "font" | "fragment";

export const VISUAL_ROOT_CLASS = "ren-visual-root";

export const BLOCKED_CSS_FUNCTIONS = new Set([
  "src",
  "image",
  "image-set",
  "-webkit-image-set",
  "cross-fade",
  "-webkit-cross-fade",
  "element",
  "-moz-element",
  "expression",
]);

export const BLOCKED_CSS_PROPERTIES = new Set(["behavior", "-moz-binding"]);
export const GROUPING_AT_RULES = new Set(["media", "supports", "container", "layer"]);
export const KEYFRAMES_AT_RULES = new Set(["keyframes", "-webkit-keyframes"]);
export const SELECTOR_LIST_FUNCTIONS = new Set([
  "is",
  "where",
  "not",
  "has",
  "matches",
  "-webkit-any",
]);
export const WIDTH_MEDIA_FEATURES = new Set(["width", "min-width", "max-width"]);

const RASTER_IMAGE_DATA = /^data:image\/(?:png|jpeg|gif|webp|avif)[;,]/i;
const SVG_IMAGE_DATA = /^data:image\/svg\+xml(?=[;,])/i;
const FONT_DATA =
  /^data:(?:font\/|application\/(?:font-|x-font-|vnd\.ms-fontobject|octet-stream))/i;

const SVG_DANGEROUS_TAG =
  /<\s*(?:[^\s<>/:"'=]+:)?(?:script|foreignobject|iframe|object|embed|applet|handler|listener|meta|base|link)\b/i;
const SVG_EVENT_ATTR = /(?:^|[\s/"'>])on[a-z0-9_-]*\s*=/i;
const SVG_DANGEROUS_SCHEME =
  /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*(?:text\/html|application\/xhtml|image\/svg\+xml)/i;
const SVG_HREF_ATTR =
  /(?:^|[\s/"'>])(?:[^\s<>/:"'=]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*))/gi;
const SVG_CSS_IMPORT = /@import\b/i;
const SVG_CSS_URL = /url\s*\(\s*(?:"([^"]*)"\s*|'([^']*)'\s*|([^)\s]+)\s*)?\)/gi;
const RASTER_BASE64_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]*={0,2}$/i;

function unescapeCssText(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(
      /\\(?:([0-9a-f]{1,6})[\t\n\f\r ]?|([\s\S]))/gi,
      (match, hex: string | undefined, ch: string | undefined) => {
        if (ch !== undefined) return ch;
        if (hex === undefined) return match;
        const code = Number.parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      },
    );
}

function decodeEntities(raw: string): string {
  return raw.replace(
    /&(?:#(\d+);?|#x([0-9a-f]+);?|(?:amp|quot|apos|lt|gt);)/gi,
    (match, dec: string | undefined, hex: string | undefined) => {
      const code =
        dec !== undefined
          ? Number.parseInt(dec, 10)
          : hex !== undefined
            ? Number.parseInt(hex, 16)
            : null;
      if (code !== null) return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      const named: Record<string, string> = {
        "&amp;": "&",
        "&quot;": '"',
        "&apos;": "'",
        "&lt;": "<",
        "&gt;": ">",
      };
      return named[match.toLowerCase()] ?? match;
    },
  );
}

function decodePercentLenient(raw: string): string {
  return raw.replace(/(?:%[0-9a-f]{2})+/gi, (seq) => {
    try {
      return decodeURIComponent(seq);
    } catch {
      return seq.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
    }
  });
}

const utf8Decoder = new TextDecoder();

function decodeBase64Utf8(raw: string): string | null {
  const compact = raw.replace(/[\t\n\f\r ]/g, "");
  if (!/^[a-z0-9+/]*={0,2}$/i.test(compact) || compact.length % 4 === 1) return null;
  try {
    const bin = atob(compact);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

function stripControlsAndSpace(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) > 0x20) out += raw[i];
  }
  return out;
}

function hasUnsafeSvgPayload(svg: string): boolean {
  const cleaned = svg.replace(/\0/g, "");
  const normalized = decodeEntities(cleaned);
  const cssNormalized = unescapeCssText(normalized);
  const compact = stripControlsAndSpace(normalized);
  if (
    SVG_DANGEROUS_TAG.test(cleaned) ||
    SVG_DANGEROUS_TAG.test(normalized) ||
    SVG_EVENT_ATTR.test(cleaned) ||
    SVG_EVENT_ATTR.test(normalized) ||
    SVG_DANGEROUS_SCHEME.test(normalized) ||
    SVG_DANGEROUS_SCHEME.test(compact) ||
    SVG_CSS_IMPORT.test(normalized) ||
    SVG_CSS_IMPORT.test(cssNormalized)
  ) {
    return true;
  }
  for (const text of [cleaned, normalized]) {
    for (const match of text.matchAll(SVG_HREF_ATTR)) {
      const target = (match[1] ?? match[2] ?? match[3] ?? "").replace(/[\t\n\f\r ]/g, "");
      if (!target) continue;
      if (!target.startsWith("#") && !RASTER_BASE64_IMAGE.test(target)) return true;
    }
  }
  for (const text of [cleaned, normalized, cssNormalized]) {
    for (const match of text.matchAll(SVG_CSS_URL)) {
      const target = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (!target.startsWith("#")) return true;
    }
  }
  return false;
}

export function isSafeSvgDataUrl(raw: string): boolean {
  if (!SVG_IMAGE_DATA.test(raw)) return false;
  const comma = raw.indexOf(",");
  if (comma < 0) return false;
  const header = raw.slice("data:image/svg+xml".length, comma).replace(/[\t\n\r]/g, "");
  const body = raw.slice(comma + 1);
  const decoded = /;\s*base64\s*(?:$|;)/i.test(header)
    ? decodeBase64Utf8(body)
    : decodePercentLenient(body);
  if (decoded === null) return false;
  return !hasUnsafeSvgPayload(decoded);
}

function trimUrl(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw.charCodeAt(start) <= 0x20) start++;
  while (end > start && raw.charCodeAt(end - 1) <= 0x20) end--;
  return raw.slice(start, end);
}

export function isSafeCssUrl(raw: string, kind: CssUrlKind): boolean {
  const value = trimUrl(raw);
  if (value.startsWith("#")) return true;
  if (kind === "fragment") return false;
  if (RASTER_IMAGE_DATA.test(value)) return true;
  if (SVG_IMAGE_DATA.test(value)) return isSafeSvgDataUrl(value);
  return kind === "font" && FONT_DATA.test(value);
}

export function cssNodesAreSafe(
  nodes: readonly CssNode[],
  kind: CssUrlKind,
  allowSelectorColon = false,
): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    if (node.t === "bad" || node.t === "at" || node.t === "}" || node.t === "{") return false;
    if (node.t === "delim" && node.v === "\\") return false;
    if (
      !allowSelectorColon &&
      node.t === "ident" &&
      BLOCKED_CSS_PROPERTIES.has(node.v.toLowerCase())
    ) {
      let next = i + 1;
      while (nodes[next]?.t === "ws") next++;
      if (nodes[next]?.t === ":") return false;
    }
    if (node.t === "url" && !isSafeCssUrl(node.v, kind)) return false;
    if (node.t === "block") {
      if (node.open === "{" || !cssNodesAreSafe(node.kids, kind, allowSelectorColon)) return false;
    }
    if (node.t === "func") {
      const fn = node.v.toLowerCase();
      if (BLOCKED_CSS_FUNCTIONS.has(fn)) return false;
      if (fn === "url") {
        const args = significantNodes(node.kids);
        const arg = args[0];
        if (args.length !== 1 || arg?.t !== "str" || !isSafeCssUrl(arg.v, kind)) return false;
        continue;
      }
      if (fn === "attr") {
        const args = significantNodes(node.kids);
        if (args.length !== 1 || args[0]?.t !== "ident") return false;
        continue;
      }
      if (!cssNodesAreSafe(node.kids, kind, allowSelectorColon || fn === "selector")) return false;
    }
  }
  return true;
}
