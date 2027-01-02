import { MAX_VISUAL_HTML_BYTES } from "@ren/protocol/ren/visual-policy";
import { createByteLru } from "../byteLru";
import { fetchLocalVisual } from "../platform/edgeClient";
import { localVisualUrl } from "../platform/edgeContract";
import {
  buildVisualBridge,
  injectVisualBridge,
  stripVisualBridge,
  VISUAL_CSP,
} from "./visualBridge";
import { VISUAL_DOC_MAX_BYTES } from "./visualLimits";
import { formatVisualThemeCss, type VisualThemeVars } from "./visualTheme";

export const VISUAL_DOC_DEADLINE_MS = 10_000;
const REMOTE_VISUAL_DEADLINE_MS = 20_000;
const utf8Decoder = new TextDecoder();

export type RemoteVisualReadFile = (
  cwd: string,
  filePath: string,
  requestId?: string,
  maxBytes?: number,
  timeout?: number,
) => Promise<{ kind: string; bytes: Uint8Array }>;

interface RemoteVisualSource {
  hostId: string;
  readFile: RemoteVisualReadFile | null;
}

function visualCacheKey(path: string, hostId?: string | null): string {
  return hostId ? `${hostId}\0${path}` : path;
}

function splitVisualPath(filePath: string): { dir: string; name: string } {
  const trimmed = filePath.replace(/\/+$/, "");
  const cut = trimmed.lastIndexOf("/");
  return {
    dir: cut <= 0 ? "/" : trimmed.slice(0, cut),
    name: cut < 0 ? trimmed : trimmed.slice(cut + 1),
  };
}

const HTML_SPACE = " \t\n\f\r";
const SANDBOX_DIRECTIVE = /^sandbox(?:\s|$)/i;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const NOSCRIPT = /<noscript/i;
const THEME_STYLE_HINT = /ren-visual-theme/i;
const SURFACE_PROBE_PREFIX = "ren-visual-surface-probe";
const XLINK_NS = "http://www.w3.org/1999/xlink";

interface ParsedElement {
  localName: string;
  namespaceURI?: string | null;
  textContent?: string | null;
  previousElementSibling?: ParsedElement | null;
  getAttribute(name: string): string | null;
  getAttributeNS?(namespace: string | null, localName: string): string | null;
  hasAttribute?(name: string): boolean;
  hasAttributeNS?(namespace: string | null, localName: string): boolean;
  remove?(): void;
}

export interface ParsedVisual {
  compatMode: string;
  head: { firstElementChild: ParsedElement | null } | null;
  querySelector(selector: string): ParsedElement | null;
  querySelectorAll(selector: string): Iterable<ParsedElement>;
}

type HtmlParserInstance = { parseFromString(html: string, type: "text/html"): ParsedVisual };
type HtmlParser = new () => HtmlParserInstance;

interface VisualDocTemplate {
  html: string;
  needle: string;
  themeStyleEnd?: number | null;
}

export function visualFrameSrc(path: string, token: string): string {
  return localVisualUrl(path, token);
}

const bridgeNeedle = (token: string) => `var T="${token}"`;

export function metaPolicy(csp: string | null): string | null {
  if (!csp || /["<>&]/.test(csp)) return null;
  const directives = csp
    .split(";")
    .map((directive) => directive.trim())
    .filter((directive) => directive && !SANDBOX_DIRECTIVE.test(directive));
  return directives.length > 0 ? directives.join("; ") : null;
}

function forwardFinder(html: string, needle: string) {
  let at = -1;
  return (from: number) => {
    if (at < from) {
      const found = html.indexOf(needle, from);
      at = found < 0 ? Infinity : found;
    }
    return at;
  };
}

export function leadingDoctypeEnd(html: string): number {
  const dashClose = forwardFinder(html, "-->");
  const bangClose = forwardFinder(html, "--!>");
  let pos = 0;
  while (pos < html.length) {
    if (HTML_SPACE.includes(html.charAt(pos))) {
      pos++;
      continue;
    }
    if (!html.startsWith("<!--", pos)) break;
    const body = pos + 4;
    if (html.startsWith(">", body)) pos = body + 1;
    else if (html.startsWith("->", body)) pos = body + 2;
    else pos = Math.min(dashClose(body) + 3, bangClose(body) + 4);
  }
  if (pos === Infinity || html.slice(pos, pos + 9).toLowerCase() !== "<!doctype") return -1;
  pos += 9;
  const nameStart = skipSpace(html, pos);
  if (nameStart === pos || html.slice(nameStart, nameStart + 4).toLowerCase() !== "html") return -1;
  const close = skipSpace(html, nameStart + 4);
  return html[close] === ">" ? close + 1 : -1;
}

function skipSpace(html: string, from: number): number {
  let pos = from;
  while (pos < html.length && HTML_SPACE.includes(html.charAt(pos))) pos++;
  return pos;
}

export function isAbsoluteUrl(raw: string): boolean {
  let start = 0;
  while (start < raw.length && raw.charCodeAt(start) <= 0x20) start++;
  return URL_SCHEME.test(raw.slice(start));
}

function parsedVisualIsSafe(doc: ParsedVisual, policy: string): boolean {
  const meta = doc.head?.firstElementChild;
  if (meta?.localName !== "meta") return false;
  if (meta.getAttribute("http-equiv")?.toLowerCase() !== "content-security-policy") return false;
  if (meta.getAttribute("content") !== policy || doc.compatMode !== "CSS1Compat") return false;
  if (doc.querySelector("base")) return false;
  for (const el of Array.from(doc.querySelectorAll("meta[http-equiv]"))) {
    if (el.getAttribute("http-equiv")?.trim().toLowerCase() === "refresh") return false;
  }
  return true;
}

function hasOnlyAbsoluteLinks(doc: ParsedVisual): boolean {
  for (const link of Array.from(doc.querySelectorAll("a, area"))) {
    const href = link.getAttribute("href");
    if ((href !== null || link.hasAttribute?.("href")) && !isAbsoluteUrl(href ?? "")) {
      return false;
    }
    const xlinkHref = link.getAttributeNS?.(XLINK_NS, "href") ?? null;
    if (
      (xlinkHref !== null || link.hasAttributeNS?.(XLINK_NS, "href")) &&
      !isAbsoluteUrl(xlinkHref ?? "")
    ) {
      return false;
    }
  }
  return true;
}

const THEME_STYLE_ID_RE =
  /(?:^|[\s/])id\s*=\s*(?:"ren-visual-theme"|'ren-visual-theme'|ren-visual-theme(?=\s|\/|$))/i;
const STYLE_CLOSE_RE = /<\/style\s*>/gi;
const MAX_THEME_STYLE_PROBES = 4;

function findThemeStyleEnds(html: string, limit = MAX_THEME_STYLE_PROBES): number[] {
  const ends: number[] = [];
  const lower = html.toLowerCase();
  const dashClose = forwardFinder(html, "-->");
  const bangClose = forwardFinder(html, "--!>");
  let commentEnd = 0;
  let nextComment = html.indexOf("<!--");
  let pos = 0;
  while (ends.length < limit) {
    const start = lower.indexOf("<style", pos);
    if (start < 0) break;
    while (nextComment >= 0 && nextComment < start) {
      const body = nextComment + 4;
      if (html.startsWith(">", body)) commentEnd = body + 1;
      else if (html.startsWith("->", body)) commentEnd = body + 2;
      else commentEnd = Math.min(dashClose(body) + 3, bangClose(body) + 4);
      nextComment = commentEnd < html.length ? html.indexOf("<!--", commentEnd) : -1;
    }
    if (start < commentEnd) {
      pos = commentEnd;
      continue;
    }
    const boundary = html[start + 6];
    if (boundary === undefined) break;
    if (boundary !== ">" && boundary !== "/" && !/\s/.test(boundary)) {
      pos = start + 6;
      continue;
    }
    const gt = html.indexOf(">", start + 6);
    if (gt < 0) break;
    pos = gt + 1;
    if (!THEME_STYLE_ID_RE.test(html.slice(start + 6, gt))) continue;
    STYLE_CLOSE_RE.lastIndex = pos;
    const close = STYLE_CLOSE_RE.exec(html);
    if (!close) break;
    ends.push(close.index + close[0].length);
  }
  return ends;
}

export function prepareVisualDoc(
  html: string,
  csp: string | null,
  fetchToken: string,
): VisualDocTemplate | null {
  return prepareVisualSource(html, csp, fetchToken)?.template ?? null;
}

function chooseSurfaceProbeId(html: string): string | null {
  if (!html.includes(SURFACE_PROBE_PREFIX)) return SURFACE_PROBE_PREFIX;
  for (let i = 1; i <= 16; i++) {
    const candidate = `${SURFACE_PROBE_PREFIX}-${i}`;
    if (!html.includes(candidate)) return candidate;
  }
  return null;
}

function withSurfaceProbe(html: string, at: number, id: string): string {
  const probed = `${html.slice(0, at)}<style id="${id}"></style>${html.slice(at)}`;
  return probed;
}

function probeThemeStyleOnce(
  parser: HtmlParserInstance,
  prepared: string,
  policy: string,
  needle: string,
  candidateEnds: readonly number[],
  probeId: string,
): { template: VisualDocTemplate | null; doc: ParsedVisual } | "miss" | "unsafe" {
  const probeSelector = `style#${probeId}`;
  for (const candidateEnd of candidateEnds) {
    const probed = withSurfaceProbe(prepared, candidateEnd, probeId);
    const probedDoc = parser.parseFromString(probed, "text/html");
    const probeStyle = probedDoc.querySelector(probeSelector);
    const prev = probeStyle?.previousElementSibling;
    if (
      probeStyle?.textContent !== "" ||
      prev?.localName !== "style" ||
      prev.namespaceURI !== probeStyle.namespaceURI ||
      prev.getAttribute("id") !== "ren-visual-theme"
    ) {
      continue;
    }
    if (!parsedVisualIsSafe(probedDoc, policy)) return "unsafe";
    const absoluteLinks = hasOnlyAbsoluteLinks(probedDoc);
    probeStyle.remove?.();
    return {
      template: absoluteLinks ? { html: prepared, needle, themeStyleEnd: candidateEnd } : null,
      doc: probedDoc,
    };
  }
  return "miss";
}

function prepareVisualSource(
  html: string,
  csp: string | null,
  fetchToken: string,
): { template: VisualDocTemplate | null; doc: ParsedVisual } | null {
  const needle = bridgeNeedle(fetchToken);
  if (html.split(needle).length !== 2 || NOSCRIPT.test(html)) return null;
  const policy = metaPolicy(csp);
  const doctypeEnd = leadingDoctypeEnd(html);
  if (!policy || doctypeEnd < 0) return null;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const prepared = `${html.slice(0, doctypeEnd)}${meta}${html.slice(doctypeEnd)}`;
  const Parser = (globalThis as { DOMParser?: HtmlParser }).DOMParser;
  if (typeof Parser !== "function") return null;
  const parser = new Parser();

  const needleAt = prepared.indexOf(needle);
  const candidateEnds = THEME_STYLE_HINT.test(prepared)
    ? findThemeStyleEnds(prepared).filter((end) => end <= needleAt)
    : [];
  const probeId = candidateEnds.length > 0 ? chooseSurfaceProbeId(prepared) : null;
  if (probeId) {
    const probed = probeThemeStyleOnce(parser, prepared, policy, needle, candidateEnds, probeId);
    if (probed === "unsafe") return null;
    if (probed !== "miss") return probed;
  }

  const parsedDoc = parser.parseFromString(prepared, "text/html");
  if (!parsedVisualIsSafe(parsedDoc, policy)) return null;
  if (!hasOnlyAbsoluteLinks(parsedDoc)) return { template: null, doc: parsedDoc };

  let themeStyleEnd: number | null = null;
  if (
    probeId === null &&
    candidateEnds.length > 0 &&
    parsedDoc.querySelector("style#ren-visual-theme")
  ) {
    for (const candidateEnd of candidateEnds) {
      const probed = withSurfaceProbe(prepared, candidateEnd, "ren-visual-surface");
      const probedDoc = parser.parseFromString(probed, "text/html");
      const probeStyle = probedDoc.querySelector("style#ren-visual-surface");
      const prev = probeStyle?.previousElementSibling;
      if (
        parsedVisualIsSafe(probedDoc, policy) &&
        hasOnlyAbsoluteLinks(probedDoc) &&
        prev?.localName === "style" &&
        prev.getAttribute("id") === "ren-visual-theme"
      ) {
        themeStyleEnd = candidateEnd;
        break;
      }
    }
  }
  return { template: { html: prepared, needle, themeStyleEnd }, doc: parsedDoc };
}

export function instantiateVisualDoc(
  template: VisualDocTemplate,
  token: string,
  themeVars?: VisualThemeVars | null,
): string {
  const surfaceCss = formatVisualThemeCss(":root", themeVars);
  const end = template.themeStyleEnd ?? null;
  const html =
    surfaceCss && end !== null
      ? `${template.html.slice(0, end)}<style id="ren-visual-surface">${surfaceCss}</style>${template.html.slice(end)}`
      : template.html;
  const [before = "", after = ""] = html.split(template.needle);
  return `${before}${bridgeNeedle(token)}${after}`;
}

type Request = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Pick<Response, "ok" | "headers" | "text">>;

type Analyze<A> = (
  html: string,
  fetchToken: string,
  strippedHtml?: string | null,
  parsedDoc?: ParsedVisual | null,
) => A;

export type VisualDocEntry<A> = A & { template: VisualDocTemplate | null };

export type VisualLookup<D> =
  | { kind: "hit"; doc: D }
  | { kind: "failed"; doc: null }
  | { kind: "miss"; doc: undefined };

export function createVisualDocs<A extends object>(
  limit: number,
  request: Request | undefined,
  analyze: Analyze<A>,
  maxBytes = VISUAL_DOC_MAX_BYTES,
) {
  type VisualDoc = VisualDocEntry<A>;
  interface Inflight {
    promise: Promise<VisualDoc | null>;
    controller: AbortController;
    waiters: number;
  }

  const docs = createByteLru<VisualDoc | null>({
    maxBytes,
    maxEntries: limit,
  });
  const loads = new Map<string, Inflight>();

  const fetchEntry = async (
    path: string,
    signal: AbortSignal,
    remote?: RemoteVisualSource | null,
  ): Promise<{ doc: VisualDoc; bytes: number } | null> => {
    try {
      const fetchToken = crypto.randomUUID();
      let html: string;
      let stripped: string | null;
      let csp: string | null;
      if (remote) {
        if (!remote.readFile || !path.toLowerCase().endsWith(".html")) return null;
        const { dir, name } = splitVisualPath(path);
        const result = await remote.readFile(
          dir,
          name,
          undefined,
          MAX_VISUAL_HTML_BYTES,
          REMOTE_VISUAL_DEADLINE_MS,
        );
        if (signal.aborted || result.kind !== "text") return null;
        const rawHtml = utf8Decoder.decode(result.bytes);
        stripped = rawHtml.includes(bridgeNeedle(fetchToken)) ? null : rawHtml;
        html = injectVisualBridge(rawHtml, fetchToken);
        csp = VISUAL_CSP;
      } else {
        const res = request
          ? await request(visualFrameSrc(path, fetchToken), { signal })
          : await fetchLocalVisual(path, fetchToken, { signal });
        if (!res.ok) return null;
        const rawHtml = await res.text();
        stripped = stripVisualBridge(rawHtml, fetchToken);
        html =
          stripped !== null &&
          !rawHtml.includes(buildVisualBridge(fetchToken)) &&
          findThemeStyleEnds(stripped, 1).length > 0
            ? injectVisualBridge(stripped, fetchToken)
            : rawHtml;
        csp = res.headers.get("Content-Security-Policy");
      }
      const source = prepareVisualSource(html, csp, fetchToken);
      if (!source) return null;
      const { template, doc: parsedDoc } = source;
      const doc = { ...analyze(html, fetchToken, stripped, parsedDoc), template };
      if (!template && remote && !("visual" in doc && doc.visual)) return null;
      const bytes = (template ? template.html.length + template.needle.length : html.length) * 2;
      return { doc, bytes };
    } catch {
      return null;
    }
  };

  const start = (path: string, key: string, remote?: RemoteVisualSource | null): Inflight => {
    const controller = new AbortController();
    const deadline = setTimeout(
      () => controller.abort(),
      remote ? REMOTE_VISUAL_DEADLINE_MS : VISUAL_DOC_DEADLINE_MS,
    );
    const entry: Inflight = { controller, waiters: 0, promise: Promise.resolve(null) };
    entry.promise = fetchEntry(path, controller.signal, remote).then((result) => {
      clearTimeout(deadline);
      const doc = result?.doc ?? null;
      if (loads.get(key) === entry) {
        loads.delete(key);
        docs.set(key, doc, result?.bytes ?? 64);
      }
      return doc;
    });
    return entry;
  };

  const peek = (path: string, hostId?: string | null): VisualLookup<VisualDoc> => {
    const doc = docs.get(visualCacheKey(path, hostId));
    if (doc === undefined) return { kind: "miss", doc };
    return doc === null ? { kind: "failed", doc } : { kind: "hit", doc };
  };

  const fetchDoc = (
    path: string,
    signal?: AbortSignal,
    remote?: RemoteVisualSource | null,
    force = false,
  ): Promise<VisualDoc | null> => {
    const key = visualCacheKey(path, remote?.hostId);
    const hit = peek(path, remote?.hostId);
    if (hit.kind === "hit" || (hit.kind === "failed" && !force)) return Promise.resolve(hit.doc);
    if (signal?.aborted) return Promise.resolve(null);
    let entry = loads.get(key);
    if (!entry) {
      entry = start(path, key, remote);
      loads.set(key, entry);
    }
    const current = entry;
    current.waiters++;
    return new Promise((resolve) => {
      let done = false;
      const settle = (doc: VisualDoc | null) => {
        if (done) return;
        done = true;
        current.waiters--;
        signal?.removeEventListener("abort", leave);
        resolve(doc);
      };
      const leave = () => {
        settle(null);
        if (current.waiters > 0 || loads.get(key) !== current) return;
        loads.delete(key);
        current.controller.abort();
      };
      signal?.addEventListener("abort", leave, { once: true });
      void current.promise.then(settle);
    });
  };

  const instance = (doc: VisualDoc | null, token: string, themeVars?: VisualThemeVars | null) =>
    doc?.template ? instantiateVisualDoc(doc.template, token, themeVars) : null;

  const cached = (
    path: string,
    token: string,
    hostId?: string | null,
    themeVars?: VisualThemeVars | null,
  ): string | null => instance(peek(path, hostId).doc ?? null, token, themeVars);

  const load = async (
    path: string,
    token: string,
    signal?: AbortSignal,
    remote?: RemoteVisualSource | null,
    themeVars?: VisualThemeVars | null,
    force = false,
  ): Promise<string | null> =>
    instance(await fetchDoc(path, signal, remote, force), token, themeVars);

  return {
    peek,
    fetchDoc,
    cached,
    load,
    size: () => docs.size,
    bytes: () => docs.bytes,
    clear: () => docs.clear(),
  };
}
