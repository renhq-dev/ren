import { Marked } from "marked";
import { parseHostKey, toHostKey } from "./hostRef";

const THREAD_REF_SOURCE = "[\\w-]+(?::[\\w-]+)?";
const THREAD_HREF_SOURCE = `thread:\\/\\/(${THREAD_REF_SOURCE})\\/?`;

const THREAD_HREF_RE = new RegExp(`^${THREAD_HREF_SOURCE}$`, "i");
const UUID_PREFIX_RE = /^[0-9a-f]{8}-[0-9a-f]{4}(?:-[0-9a-f]+)*$/i;
const FULL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseThreadHref(href: string | null | undefined): string | null {
  const match = THREAD_HREF_RE.exec((href ?? "").trim());
  return match?.[1] ?? null;
}

const threadMarkdown = new Marked();
const THREAD_DESTINATION = new RegExp(`(?<=\\]\\(thread://)${THREAD_REF_SOURCE}(?=/?\\))`, "gi");

export interface ThreadDestination {
  ref: string;
  start: number;
  end: number;
  label: string;
  matchStart: number;
  matchEnd: number;
}

export function scanThreadDestinations(text: string): ThreadDestination[] {
  if (!/thread:\/\//i.test(text)) return [];
  const candidates = new Map<string, { ref: string; start: number }>();
  const indexed = text.replace(THREAD_DESTINATION, (ref: string, start: number) => {
    const id = String(start);
    candidates.set(id, { ref, start });
    return id;
  });
  if (!candidates.size) return [];
  const links: ThreadDestination[] = [];
  void threadMarkdown.walkTokens(threadMarkdown.lexer(indexed), (token) => {
    if (token.type !== "link" || typeof token.href !== "string") return;
    const link = candidates.get(parseThreadHref(token.href) ?? "");
    if (!link || !token.raw.endsWith("](" + token.href + ")")) return;
    const labelEnd = link.start - "](thread://".length;
    const matchStart = text.lastIndexOf("[", labelEnd - 1);
    const label = token.raw.includes("[", 1) ? "" : text.slice(matchStart + 1, labelEnd);
    const end = link.start + link.ref.length;
    links.push({
      ...link,
      end,
      label,
      matchStart,
      matchEnd: end + (text[end] === "/" ? 2 : 1),
    });
  });
  return links;
}

export function rebaseThreadLinksForHost(
  text: string,
  sourceHostId: string | null,
  targetHostId: string | null,
): string {
  if (!targetHostId || targetHostId === sourceHostId) return text;
  let out = "";
  let cursor = 0;
  for (const { ref, start, end } of scanThreadDestinations(text)) {
    out +=
      text.slice(cursor, start) + threadRefKey(ref, { sourceHostId, primaryHostId: targetHostId });
    cursor = end;
  }
  return out + text.slice(cursor);
}

export interface ThreadLinkOrigin {
  primaryHostId: string | null;
  sourceHostId?: string | null | undefined;
}

export function threadRefKey(
  ref: string,
  { primaryHostId, sourceHostId }: ThreadLinkOrigin,
): string {
  const { hostId, rawId } = parseHostKey(ref);
  return toHostKey(hostId ?? sourceHostId, rawId, primaryHostId);
}

export function isFullThreadId(id: string): boolean {
  return FULL_UUID_RE.test(parseHostKey(id).rawId);
}

export function isUuidPrefix(id: string): boolean {
  return UUID_PREFIX_RE.test(id);
}

export function formatThreadLinkLabel(label: string): string {
  return `@${label.replace(/^[\s@]+/, "").trimEnd()}`;
}

export function formatThreadLink(label: string, threadId: string): string {
  return `[${formatThreadLinkLabel(label)}](thread://${threadId})`;
}

export function resolveThreadRef(
  ref: string,
  threads: readonly { id: string }[],
  origin: ThreadLinkOrigin = { primaryHostId: null },
): string | null {
  const { hostId, rawId } = parseHostKey(ref);
  const source = hostId ?? origin.sourceHostId;
  const local = source === origin.primaryHostId ? null : source || null;
  const lower = rawId.toLowerCase();
  let exact: string | null | undefined;
  let localPrefix: string | null | undefined;
  let prefix: string | null | undefined;
  for (const { id } of threads) {
    const candidate = parseHostKey(id);
    const sameHost = source != null && candidate.hostId === local;
    if (hostId && !sameHost) continue;
    const raw = candidate.rawId.toLowerCase();
    if (raw === lower) {
      if (sameHost) return id;
      exact = exact === undefined ? id : null;
    } else if (raw.startsWith(lower)) {
      if (sameHost) localPrefix = localPrefix === undefined ? id : null;
      prefix = prefix === undefined ? id : null;
    }
  }
  if (exact !== undefined) return exact;
  return localPrefix === undefined ? (prefix ?? null) : localPrefix;
}
