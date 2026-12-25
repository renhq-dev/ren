import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export const CANVAS_WIDTH = 640;
export const MAX_HTML_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export class VisualValidationError extends Error {}

export type VisualModeOption = "auto" | "static" | "interactive";
export type VisualMode = "static" | "interactive";

const MODE_META = '<meta name="ren-visual-mode" content="interactive">';
const DATA_SCRIPT_TYPES = new Set(["application/json", "application/ld+json"]);

interface Attr {
  name: string;
  start: number;
  end: number;
  value: string;
}

type Token =
  | { kind: "doctype"; start: number; end: number }
  | { kind: "start-tag"; tag: string; start: number; end: number; attrs: Attr[] }
  | {
      kind: "raw-element";
      tag: string;
      start: number;
      end: number;
      bodyStart: number;
      bodyEnd: number;
      attrs: Attr[];
    };

const RAW_TEXT_TAGS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "iframe",
  "noembed",
  "noframes",
  "xmp",
]);

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

const VIEWPORT_HEIGHT_UNIT =
  /(?<![\w.+\\-])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[sld]?v(?:h|b|max)(?![\w-])/i;

const CSS_VIEWPORT_HEIGHT_UNIT = new RegExp(
  String.raw`\\[\s\S]|url\(\s*(?:"(?:\\[\s\S]|[^"\\\r\n\f])*"?|'(?:\\[\s\S]|[^'\\\r\n\f])*'?|(?:\\[\s\S]|[^)\s"'])*)\s*\)?|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'?|(${VIEWPORT_HEIGHT_UNIT.source})`,
  "gi",
);

const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gi;
const CSS_IMPORT_RE = /@import\s*(?:"([^"]*)"|'([^']*)')/gi;
const EXTERNAL_URL_RE = /^(?:https?:)?\/\//i;

const BOOTSTRAP_IDS = new Set(["ren-visual-theme", "ren-visual-links"]);

const THEME_STYLE = `<style id="ren-visual-theme">
:root {
  color-scheme: dark;
  --canvas-width: ${CANVAS_WIDTH}px;
  --bg: #1a1f26;
  --surface: #232a32;
  --surface-subtle: #2d343f;
  --ink: #eef0f5;
  --muted: #b4bbca;
  --hairline: #2b323c;
  --fill-muted: #4a5468;
  --ring: #6396d6;
  --accent: #6ca3e8;
  --accent-soft: #253141;
  --success: #65b89e;
  --success-soft: #243437;
  --blue: var(--accent);
  --blue-soft: var(--accent-soft);
  --warn: #d4ae6a;
  --warn-soft: #343330;
  --danger: #d97886;
  --danger-soft: #352b33;
  --font-sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
  --font-mono: "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace;
}
html { box-sizing: border-box; background: var(--bg); color: var(--ink); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
*, *::before, *::after { box-sizing: inherit; }
body { max-width: ${CANVAS_WIDTH}px; margin: 0 auto; padding: 16px; background: var(--bg); color: var(--ink); font-family: var(--font-sans); }
:where(html) { user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; }
:where(input, textarea, [contenteditable]:not([contenteditable="false" i])) { user-select: text; -webkit-user-select: text; }
:where(input:is([type="range" i], [type="button" i], [type="submit" i], [type="reset" i], [type="checkbox" i], [type="radio" i], [type="color" i], [type="file" i], [type="image" i])) { user-select: none; -webkit-user-select: none; }
:where(svg text:not([fill]):not([fill]:not([fill="none" i]) *)) { fill: currentColor; }
code, pre, .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
:where(.cols-2) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
:where(.cols-2 > *) { min-width: 0; }
:where(.cols-2 img) { max-width: 100%; height: auto; display: block; }
:where(.bars) { display: grid; grid-template-columns: minmax(0, var(--bar-label, 116px)) minmax(0, 1fr) minmax(var(--bar-val, 68px), max-content); gap: 10px; }
:where(.bars > *) { grid-column: 1 / -1; }
:where(.bar-row) { display: grid; grid-template-columns: minmax(0, var(--bar-label, 116px)) minmax(0, 1fr) var(--bar-val, 68px); align-items: center; gap: 10px; font-size: 13px; }
:where(.bars > .bar-row) { grid-template-columns: subgrid; }
:where(.bar-row > :first-child) { min-width: 0; overflow-wrap: anywhere; }
:where(.bar-track) { position: relative; height: 10px; background: var(--surface-subtle); border-radius: 0; overflow: hidden; }
:where(.bar-fill) { position: relative; z-index: 1; height: 100%; background: var(--accent); border-radius: 0; }
:where(.bar-val) { font-family: var(--font-mono); font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }
:where(.table-wrap) { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
:where(table) { width: 100%; border-collapse: collapse; font-size: 13px; line-height: 1.45; }
:where(th, td) { padding: 7px 10px; text-align: left; border-bottom: 1px solid var(--hairline); }
:where(th:first-child, td:first-child) { padding-left: 0; }
:where(th:last-child, td:last-child) { padding-right: 0; }
:where(th) { vertical-align: bottom; font-weight: 500; color: var(--muted); border-bottom-color: color-mix(in srgb, var(--fill-muted) 65%, var(--hairline)); }
:where(td) { vertical-align: baseline; font-variant-numeric: tabular-nums; }
:where(tbody tr:last-child td) { border-bottom: 0; }
:where(tfoot th, tfoot td) { border-top: 1px solid color-mix(in srgb, var(--fill-muted) 65%, var(--hairline)); border-bottom: 0; font-weight: 500; }
:where(.num) { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
:where(th[align="right" i], td[align="right" i]) { text-align: right; }
:where(th[align="center" i], td[align="center" i]) { text-align: center; }
:where(th[align="left" i], td[align="left" i]) { text-align: left; }
:where(.stat-strip) { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 12px 16px; padding: 12px 0; border-top: 1px solid var(--hairline); border-bottom: 1px solid var(--hairline); }
:where(.stat) { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-variant-numeric: tabular-nums; }
:where(.stat-label) { font-size: 13px; color: var(--muted); }
:where(.stat-value) { font-size: 20px; font-weight: 600; line-height: 1.2; letter-spacing: -0.02em; color: var(--ink); }
:where(.stat-note) { font-size: 13px; color: var(--muted); }
:where(.deltas) { display: grid; grid-template-columns: minmax(0, 1fr) auto 24px auto; column-gap: 8px; }
:where(.deltas:has(.delta-diff)) { grid-template-columns: minmax(0, 1fr) auto 24px auto auto; }
:where(.deltas > *) { grid-column: 1 / -1; }
:where(.delta-row) { display: grid; grid-template-columns: minmax(0, 1fr) auto 24px auto; align-items: baseline; column-gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--hairline); font-size: 13px; font-variant-numeric: tabular-nums; }
:where(.delta-row:has(.delta-diff)) { grid-template-columns: minmax(0, 1fr) auto 24px auto auto; }
:where(.deltas > .delta-row) { grid-template-columns: subgrid; }
:where(.deltas > .delta-row:last-child) { border-bottom: 0; }
:where(.delta-label) { min-width: 0; overflow-wrap: anywhere; color: var(--ink); }
:where(.delta-before) { text-align: right; white-space: nowrap; color: var(--muted); }
:where(.delta-arrow) { text-align: center; color: var(--muted); user-select: none; }
:where(.delta-after) { text-align: left; white-space: nowrap; font-weight: 500; color: var(--ink); }
:where(.delta-diff) { text-align: right; white-space: nowrap; color: var(--muted); }
:where(.ref-line:not(svg *)) { position: absolute; top: 0; bottom: 0; width: 0; border-left: 1px dashed var(--fill-muted); pointer-events: none; z-index: 0; transform: translateX(-0.5px); }
:where(.ref-line-h:not(svg *)) { position: absolute; left: 0; right: 0; height: 0; border-top: 1px dashed var(--fill-muted); pointer-events: none; z-index: 0; transform: translateY(-0.5px); }
:where(svg .ref-line, svg .ref-line-h) { stroke: var(--fill-muted); stroke-width: 1; stroke-dasharray: 3 3; vector-effect: non-scaling-stroke; }
:where(.ref-label) { position: absolute; top: -18px; left: 0; transform: translateX(-50%); font-size: 13px; line-height: 1; color: var(--muted); white-space: nowrap; }
:where(input:not([type="checkbox" i]):not([type="radio" i]):not([type="range" i]):not([type="color" i]):not([type="file" i]):not([type="hidden" i]):not([type="button" i]):not([type="submit" i]):not([type="reset" i]), select, textarea) { margin: 0; font: inherit; font-size: 13px; font-variant-numeric: tabular-nums; color: var(--ink); background: var(--surface); border: 1px solid var(--hairline); border-radius: 6px; padding: 6px 10px; min-height: 32px; max-width: 100%; }
:where(input, textarea)::placeholder { color: color-mix(in srgb, var(--muted) 72%, var(--bg)); }
:where(input:is([type="checkbox" i], [type="radio" i], [type="range" i])) { accent-color: var(--accent); }
:where(button, input:is([type="button" i], [type="submit" i], [type="reset" i])) { margin: 0; font: inherit; font-size: 13px; font-weight: 500; color: var(--ink); background: var(--surface); border: 1px solid var(--hairline); border-radius: 6px; padding: 6px 12px; min-height: 32px; cursor: pointer; }
:where(button:hover:not(:disabled), input:is([type="button" i], [type="submit" i], [type="reset" i]):hover:not(:disabled)) { background: var(--surface-subtle); border-color: var(--fill-muted); }
:where(input:not([type="checkbox" i]):not([type="radio" i]):not([type="range" i]):not([type="button" i]):not([type="submit" i]):not([type="reset" i]):hover:not(:disabled), select:hover:not(:disabled), textarea:hover:not(:disabled)) { border-color: var(--fill-muted); }
:where(button:disabled, input:disabled, select:disabled, textarea:disabled) { opacity: 0.5; cursor: not-allowed; }
:where(.field-unit) { display: inline-flex; align-items: center; max-width: 100%; background: var(--surface); border: 1px solid var(--hairline); border-radius: 6px; min-height: 32px; overflow: hidden; }
:where(.field-unit:hover:not(:has(:disabled))) { border-color: var(--fill-muted); }
:where(.field-unit > input) { flex: 1 1 auto; min-width: 0; border: 0; border-radius: 0; background: transparent; min-height: 30px; padding: 5px 8px; }
:where(.field-unit > .unit) { padding: 0 9px; font-size: 13px; color: var(--muted); white-space: nowrap; user-select: none; }
:where(a, button, input, select, textarea, summary, [tabindex]):where(:focus-visible) { outline: 2px solid var(--ring); outline-offset: 2px; }
:where(.field-unit > input:focus-visible) { outline: none; }
:where(.field-unit:has(input:focus-visible)) { outline: 2px solid var(--ring); outline-offset: 1px; border-color: var(--accent); }
:where([aria-invalid="true"]), :where(.field-unit:has([aria-invalid="true"])) { border-color: var(--danger); }
@media (min-width: 481px) { .mobile-only { display: none !important; } }
@media (max-width: 480px) {
  :where(.cols-2) { grid-template-columns: minmax(0, 1fr); }
  :where(.bars) { display: flex; flex-direction: column; gap: 10px; }
  :where(.bar-row), :where(.bars > .bar-row) { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; }
  :where(.bar-track) { grid-column: 1 / -1; order: 3; }
  :where(.stat-strip) { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  :where(.stat-strip > .stat + .stat) { padding-top: 10px; border-top: 1px solid var(--hairline); }
  :where(.deltas), :where(.deltas:has(.delta-diff)) { grid-template-columns: auto 24px minmax(0, 1fr); }
  :where(.delta-row), :where(.delta-row:has(.delta-diff)) { grid-template-columns: auto 24px minmax(0, 1fr); gap: 4px 8px; }
  :where(.deltas > .delta-row) { grid-template-columns: subgrid; row-gap: 4px; }
  :where(.delta-label) { grid-column: 1 / -1; }
  :where(.delta-before) { text-align: left; }
  :where(.delta-diff) { grid-column: 1 / -1; text-align: left; justify-self: start; }
  :where(button, select, input:not([type="checkbox" i]):not([type="radio" i]):not([type="range" i]):not([type="hidden" i])) { min-height: 36px; }
  :where(.field-unit) { min-height: 36px; }
  :where(.field-unit > input) { min-height: 34px; }
  .desktop-only { display: none !important; }
}
</style>
<script id="ren-visual-links">
document.addEventListener("click", function (event) {
  if (!event.isTrusted) return;
  if (typeof event.button === "number" && event.button !== 0) return;
  var root = document.documentElement;
  var inRen = Boolean(root && root.dataset && root.dataset.renPlatform);
  if (event.defaultPrevented && !inRen) return;
  var target = event.target;
  if (target && target.nodeType !== 1) target = target.parentNode;
  var anchor = target && typeof target.closest === "function" ? target.closest("a[href]") : null;
  if (!anchor) return;
  var href = (anchor.getAttribute("href") || "").trim();
  var lower = href.toLowerCase();
  if (lower.indexOf("https://") !== 0 && lower.indexOf("http://") !== 0) return;
  if (window.parent && window.parent !== window) {
    event.preventDefault();
    window.parent.postMessage({ type: "ren-visual:open-url", url: href }, "*");
  }
});
</script>`;

function decodeHtmlEntities(raw: string): string {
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

function parseAttributes(source: string, start: number, end: number): Attr[] {
  const attrs: Attr[] = [];
  let i = start;
  while (i < end) {
    while (i < end && /[\s/]/.test(source.charAt(i))) i += 1;
    if (i >= end) break;
    const nameStart = i;
    while (i < end && !/[\s=/>"']/.test(source.charAt(i))) i += 1;
    if (i === nameStart) {
      i += 1;
      continue;
    }
    const name = source.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < end && /\s/.test(source.charAt(j))) j += 1;
    if (j < end && source[j] === "=") {
      j += 1;
      while (j < end && /\s/.test(source.charAt(j))) j += 1;
      if (j < end && (source[j] === '"' || source[j] === "'")) {
        const quote = source[j];
        const valueStart = j + 1;
        let k = valueStart;
        while (k < end && source[k] !== quote) k += 1;
        const attrEnd = k < end ? k + 1 : end;
        attrs.push({ name, start: nameStart, end: attrEnd, value: source.slice(valueStart, k) });
        i = attrEnd;
      } else {
        const valueStart = j;
        while (j < end && !/[\s>]/.test(source.charAt(j))) j += 1;
        attrs.push({ name, start: nameStart, end: j, value: source.slice(valueStart, j) });
        i = j;
      }
    } else {
      attrs.push({ name, start: nameStart, end: i, value: "" });
      i = j;
    }
  }
  return attrs;
}

function scanHtml(html: string): Token[] {
  const tokens: Token[] = [];
  const len = html.length;
  let i = 0;
  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      i = close === -1 ? len : close + 3;
      continue;
    }
    if (/^<!doctype\b/i.test(html.slice(lt, lt + 12))) {
      const gt = html.indexOf(">", lt + 9);
      const end = gt === -1 ? len : gt + 1;
      tokens.push({ kind: "doctype", start: lt, end });
      i = end;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?" || html[lt + 1] === "/") {
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }
    const nameMatch = /^<([a-z][a-z0-9:-]*)(?=[\s/>]|$)/i.exec(html.slice(lt, lt + 64));
    const rawTag = nameMatch?.[1];
    if (!rawTag) {
      i = lt + 1;
      continue;
    }
    const tag = rawTag.toLowerCase();
    const attrStart = lt + 1 + rawTag.length;
    let j = attrStart;
    let quote: string | null = null;
    while (j < len) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j += 1;
    }
    const openEnd = j < len ? j + 1 : len;
    const attrsEnd = j < len && html[j - 1] === "/" && !RAW_TEXT_TAGS.has(tag) ? j - 1 : j;
    const attrs = parseAttributes(html, attrStart, attrsEnd);
    if (RAW_TEXT_TAGS.has(tag)) {
      const closeRe = new RegExp(`<\\/${tag}\\s*>`, "gi");
      closeRe.lastIndex = openEnd;
      const closeMatch = closeRe.exec(html);
      const bodyEnd = closeMatch ? closeMatch.index : len;
      const end = closeMatch ? closeMatch.index + closeMatch[0].length : len;
      tokens.push({ kind: "raw-element", tag, start: lt, bodyStart: openEnd, bodyEnd, end, attrs });
      i = end;
      continue;
    }
    tokens.push({ kind: "start-tag", tag, start: lt, end: openEnd, attrs });
    i = openEnd;
  }
  return tokens;
}

function findViewportHeightInCss(css: string): string | null {
  for (const match of css.matchAll(CSS_VIEWPORT_HEIGHT_UNIT)) {
    const found = match.at(1);
    if (found !== undefined) return found;
  }
  return null;
}

interface AssetRefs {
  external: Set<string>;
  unresolved: Set<string>;
}

function checkAssetRef(value: string, refs: AssetRefs, allowFragment: boolean): void {
  if (/^data:/i.test(value) || (allowFragment && value.startsWith("#"))) return;
  if (EXTERNAL_URL_RE.test(value)) refs.external.add(value);
  else refs.unresolved.add(value || "(empty)");
}

export function srcsetUrls(srcset: string): string[] {
  const urls: string[] = [];
  let i = 0;
  while (i < srcset.length) {
    while (i < srcset.length && /[\s,]/.test(srcset.charAt(i))) i += 1;
    const start = i;
    while (i < srcset.length && !/\s/.test(srcset.charAt(i))) i += 1;
    let url = srcset.slice(start, i);
    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
    } else {
      let depth = 0;
      while (i < srcset.length && (depth > 0 || srcset[i] !== ",")) {
        if (srcset[i] === "(") depth += 1;
        else if (srcset[i] === ")") depth = Math.max(0, depth - 1);
        i += 1;
      }
    }
    if (url) urls.push(url);
  }
  return urls;
}

function collectCssRefs(css: string, refs: AssetRefs): void {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const re of [CSS_URL_RE, CSS_IMPORT_RE]) {
    for (const match of cleaned.matchAll(re)) {
      checkAssetRef((match.at(1) ?? match.at(2) ?? match.at(3) ?? "").trim(), refs, true);
    }
  }
}

function viewportError(unit: string): VisualValidationError {
  return new VisualValidationError(
    `Viewport-height unit "${unit}" is not allowed; the frame sizes its height from the content.`,
  );
}

function isUrlAttribute(tag: string, name: string): boolean {
  if (name === "src") {
    return [
      "img",
      "input",
      "script",
      "audio",
      "video",
      "source",
      "iframe",
      "embed",
      "track",
    ].includes(tag);
  }
  if (name === "poster") return tag === "video";
  if (name === "data") return tag === "object";
  if (name === "href" || name === "xlink:href") return ["link", "image", "use"].includes(tag);
  return false;
}

export function assertSandboxSafe(html: string): void {
  const refs: AssetRefs = { external: new Set(), unresolved: new Set() };
  for (const token of scanHtml(html)) {
    if (token.kind === "doctype") continue;
    if (token.kind === "raw-element" && token.tag === "style") {
      const css = html.slice(token.bodyStart, token.bodyEnd);
      const unit = findViewportHeightInCss(css);
      if (unit) throw viewportError(unit);
      collectCssRefs(css, refs);
    }
    for (const attr of token.attrs) {
      const value = decodeHtmlEntities(attr.value).trim();
      if (attr.name === "style") {
        const unit = findViewportHeightInCss(value);
        if (unit) throw viewportError(unit);
        collectCssRefs(value, refs);
      } else if (attr.name === "height" || attr.name === "width") {
        const match = VIEWPORT_HEIGHT_UNIT.exec(value);
        if (match) throw viewportError(match[0]);
      } else if (attr.name === "srcset" && (token.tag === "img" || token.tag === "source")) {
        for (const url of srcsetUrls(value)) checkAssetRef(url, refs, false);
      } else if (token.tag === "img" && attr.name === "src") {
        if (EXTERNAL_URL_RE.test(value)) refs.external.add(value);
      } else if (isUrlAttribute(token.tag, attr.name)) {
        checkAssetRef(value, refs, token.tag === "use");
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

function localImagePath(raw: string): string | null {
  if (/^file:\/\//i.test(raw)) {
    try {
      return fileURLToPath(raw);
    } catch {
      return null;
    }
  }
  if (raw === "~" || raw.startsWith("~/")) return `${homedir()}${raw.slice(1)}`;
  return isAbsolute(raw) ? raw : null;
}

function startsWith(bytes: Buffer, signature: string, offset = 0): boolean {
  return bytes.subarray(offset, offset + signature.length).toString("latin1") === signature;
}

const SVG_START_RE =
  /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i;

export function sniffImageMime(bytes: Buffer): string | null {
  if (startsWith(bytes, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (startsWith(bytes, "\xff\xd8\xff")) return "image/jpeg";
  if (startsWith(bytes, "GIF87a") || startsWith(bytes, "GIF89a")) return "image/gif";
  if (startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8)) return "image/webp";
  if (startsWith(bytes, "ftyp", 4)) {
    const boxEnd = Math.min(bytes.length, bytes.readUInt32BE(0));
    for (let offset = 8; offset + 4 <= boxEnd; offset += 4) {
      if (startsWith(bytes, "avif", offset) || startsWith(bytes, "avis", offset))
        return "image/avif";
    }
    return null;
  }
  const text = bytes.toString("utf8").replace(/^\ufeff/, "");
  return SVG_START_RE.test(text) ? "image/svg+xml" : null;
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

async function inlineLocalImages(html: string): Promise<string> {
  const edits: { start: number; end: number; text: string }[] = [];
  const loaded = new Map<string, string>();
  let projected = Buffer.byteLength(html, "utf8");
  for (const token of scanHtml(html)) {
    if (token.kind !== "start-tag" || token.tag !== "img") continue;
    const src = token.attrs.find((attr) => attr.name === "src");
    if (!src) continue;
    const value = decodeHtmlEntities(src.value).trim();
    if (!value || /^data:/i.test(value)) continue;
    const image = await inlineImage(value);
    let uri = loaded.get(image.file);
    if (uri === undefined) {
      uri = await image.load();
      loaded.set(image.file, uri);
    }
    const text = `src="${uri}"`;
    projected += text.length - Buffer.byteLength(html.slice(src.start, src.end), "utf8");
    if (projected > MAX_HTML_BYTES) throw budgetError();
    edits.push({ start: src.start, end: src.end, text });
  }
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += html.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + html.slice(cursor);
}

function isBootstrap(token: Token): boolean {
  if (token.kind !== "raw-element") return false;
  const id = token.attrs.find((attr) => attr.name === "id");
  return BOOTSTRAP_IDS.has(id ? decodeHtmlEntities(id.value).trim() : "");
}

function attrValue(token: Token, name: string): string | null {
  if (token.kind === "doctype") return null;
  const attr = token.attrs.find((entry) => entry.name === name);
  return attr ? decodeHtmlEntities(attr.value).trim().toLowerCase() : null;
}

export function detectVisualMode(raw: string): VisualMode {
  for (const token of scanHtml(raw)) {
    if (token.kind === "doctype") continue;
    if (token.attrs.some((attr) => attr.name.startsWith("on"))) return "interactive";
    if (token.tag === "canvas") return "interactive";
    if (
      token.tag === "meta" &&
      attrValue(token, "name") === "ren-visual-mode" &&
      attrValue(token, "content") === "interactive"
    ) {
      return "interactive";
    }
    if (token.kind === "raw-element" && token.tag === "script" && !isBootstrap(token)) {
      if (!DATA_SCRIPT_TYPES.has(attrValue(token, "type") ?? "")) return "interactive";
    }
  }
  return "static";
}

export function injectTheme(raw: string, interactive = false): string {
  let html = "";
  let cursor = 0;
  for (const token of scanHtml(raw)) {
    if (!isBootstrap(token)) continue;
    let end = token.end;
    while (end < raw.length && (raw[end] === "\n" || raw[end] === "\r")) end += 1;
    html += raw.slice(cursor, token.start);
    cursor = end;
  }
  html += raw.slice(cursor);

  const tokens = scanHtml(html);
  const preamble = `<meta charset="utf-8">\n${interactive ? `${MODE_META}\n` : ""}${THEME_STYLE}`;
  const head = tokens.find((token) => token.kind === "start-tag" && token.tag === "head");
  if (head) {
    const rest = html.slice(head.end).replace(/^\r?\n/, "");
    return `${html.slice(0, head.end)}\n${preamble}\n${rest}`;
  }
  const headBlock = `<head>\n${preamble}\n</head>`;
  const root = tokens.find((token) => token.kind === "start-tag" && token.tag === "html");
  if (root) return `${html.slice(0, root.end)}${headBlock}${html.slice(root.end)}`;
  const doctype = tokens.find((token) => token.kind === "doctype");
  if (doctype) return `${html.slice(0, doctype.end)}${headBlock}${html.slice(doctype.end)}`;
  return `<!DOCTYPE html><html>${headBlock}<body>${html}</body></html>`;
}

export async function buildVisualHtml(
  raw: string,
  mode: VisualModeOption = "auto",
): Promise<string> {
  if (!raw.trim()) throw new VisualValidationError("HTML is empty.");
  if (Buffer.byteLength(raw, "utf8") > MAX_HTML_BYTES) {
    throw new VisualValidationError(`HTML exceeds ${MAX_HTML_BYTES / 1048576} MiB.`);
  }
  assertSandboxSafe(raw);
  if (mode === "static" && detectVisualMode(raw) === "interactive") {
    throw new VisualValidationError(
      'A static visual can\'t contain <script>, inline on* event handlers, <canvas>, or the interactive ren-visual-mode meta. Remove them, or pass mode "interactive" to render a prototype that opens in a dialog.',
    );
  }
  const html = injectTheme(await inlineLocalImages(raw), mode === "interactive");
  if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) throw budgetError();
  return html;
}
