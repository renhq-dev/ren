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
  primaryHostId: string | null,
  targetHostId: string | null,
): string {
  if (!targetHostId || targetHostId === primaryHostId || !/thread:\/\//i.test(text)) return text;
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
    return toHostKey(hostId ?? primaryHostId, rawId, targetHostId);
  });
}

export function normalizeThreadRefForPrimary(ref: string, primaryHostId: string | null): string {
  const { hostId, rawId } = parseHostKey(ref);
  return toHostKey(hostId, rawId, primaryHostId);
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
  primaryHostId: string | null = null,
): string | null {
  const key = normalizeThreadRefForPrimary(ref, primaryHostId);
  const lower = key.toLowerCase();
  let prefixMatch: string | null = null;
  let rawExactMatch: string | null = null;
  let rawExactAmbiguous = false;
  for (const thread of threads) {
    if (key !== ref && parseHostKey(thread.id).hostId) continue;
    const idLower = thread.id.toLowerCase();
    if (idLower === lower) return thread.id;
    const rawLower = parseHostKey(thread.id).rawId.toLowerCase();
    if (rawLower === lower) {
      if (rawExactMatch !== null) rawExactAmbiguous = true;
      else rawExactMatch = thread.id;
    }
    if (idLower.startsWith(lower)) {
      if (prefixMatch !== null) return null;
      prefixMatch = thread.id;
    }
  }
  if (rawExactMatch && !rawExactAmbiguous) return rawExactMatch;
  return prefixMatch;
}
