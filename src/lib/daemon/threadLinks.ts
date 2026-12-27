import { Marked } from "marked";
import { parseHostKey, toHostKey } from "./hostRef";

const THREAD_REF_SOURCE = "[\\w-]+(?::[\\w-]+)?";
export const THREAD_HREF_SOURCE = `thread:\\/\\/(${THREAD_REF_SOURCE})\\/?`;

const THREAD_HREF_RE = new RegExp(`^${THREAD_HREF_SOURCE}$`, "i");
const UUID_PREFIX_RE = /^[0-9a-f]{8}-[0-9a-f]{4}(?:-[0-9a-f]+)*$/i;
const FULL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseThreadHref(href: string | null | undefined): string | null {
  const match = THREAD_HREF_RE.exec((href ?? "").trim());
  return match?.[1] ?? null;
}

const threadMarkdown = new Marked();
const THREAD_DESTINATION = new RegExp(`(?<=\\]\\(thread://)${THREAD_REF_SOURCE}(?=/?\\))`, "gi");

export function rebaseThreadLinksForHost(
  text: string,
  sourceHostId: string | null,
  targetHostId: string | null,
): string {
  if (!targetHostId || targetHostId === sourceHostId || !/thread:\/\//i.test(text)) return text;
  const indexed = text.replace(THREAD_DESTINATION, (_, offset: number) => String(offset));
  const links = new Set<string>();
  void threadMarkdown.walkTokens(threadMarkdown.lexer(indexed), (token) => {
    if (token.type !== "link" || typeof token.href !== "string") return;
    const index = parseThreadHref(token.href);
    if (index) links.add(index);
  });
  return text.replace(THREAD_DESTINATION, (ref, offset: number) => {
    if (!links.has(String(offset))) return ref;
    const { hostId, rawId } = parseHostKey(ref);
    return toHostKey(hostId ?? sourceHostId, rawId, targetHostId);
  });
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
