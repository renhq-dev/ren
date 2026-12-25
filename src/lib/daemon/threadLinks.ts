import { parseHostKey } from "./hostRef";

export const THREAD_HREF_SOURCE = "thread:\\/\\/([\\w-]+(?::[\\w-]+)?)\\/?";

const THREAD_HREF_RE = new RegExp(`^${THREAD_HREF_SOURCE}$`, "i");
const UUID_PREFIX_RE = /^[0-9a-f]{8}-[0-9a-f]{4}(?:-[0-9a-f]+)*$/i;
const FULL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseThreadHref(href: string | null | undefined): string | null {
  const match = THREAD_HREF_RE.exec((href ?? "").trim());
  return match ? match[1] : null;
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

export function resolveThreadRef(ref: string, threads: readonly { id: string }[]): string | null {
  const lower = ref.toLowerCase();
  let prefixMatch: string | null = null;
  let rawExactMatch: string | null = null;
  let rawExactAmbiguous = false;
  for (const thread of threads) {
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
