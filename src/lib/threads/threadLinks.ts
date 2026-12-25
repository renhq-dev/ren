import type { RenAgent } from "@ren/client";
import { parseHostKey } from "../daemon/hostRef";
import { isImeKeyEvent, isKeyboardActivation, isModKey } from "../interaction/keyGuards";
import { activeStatusLabel, threadDisplayName, type ThreadStatusKind } from "./threads";

const THREAD_LINK_SELECTOR = "[data-thread-id]";

export const THREAD_LINK_CLASS = "ren-thread-link";

export const THREAD_HREF_SOURCE = "thread:\\/\\/([\\w-]+(?::[\\w-]+)?)\\/?";

const THREAD_HREF_RE = new RegExp(`^${THREAD_HREF_SOURCE}$`, "i");
const UUID_PREFIX_RE = /^[0-9a-f]{8}-[0-9a-f]{4}(?:-[0-9a-f]+)*$/i;

export type ThreadLinkIntent = "peek" | "open";

interface ThreadLinkPress {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
}

export function parseThreadHref(href: string | null | undefined): string | null {
  const match = THREAD_HREF_RE.exec((href ?? "").trim());
  return match ? match[1] : null;
}

const FULL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export function threadLinkIntent(press: ThreadLinkPress): ThreadLinkIntent | null {
  if (press.button === 1) return "open";
  if (press.button !== 0) return null;
  return press.metaKey || press.ctrlKey ? "open" : "peek";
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

export interface ThreadLinkGlyph {
  kind: ThreadStatusKind;
  model: string | null;
  harness: string;
}

export interface ThreadLinkInfo {
  title: string;
  detail: string;
  glyph: ThreadLinkGlyph | null;
}

interface ThreadLinkTarget {
  thread: Pick<RenAgent, "id" | "title" | "archivedAt" | "model" | "provider"> | null;
  statusKind: ThreadStatusKind;
  context: string | null;
  pending?: boolean;
}

export function describeThreadTarget({
  thread,
  statusKind,
  context,
  pending,
}: ThreadLinkTarget): ThreadLinkInfo {
  if (!thread)
    return { title: pending ? "Loading thread" : "Unknown thread", detail: "", glyph: null };
  const title = threadDisplayName(thread);
  if (thread.archivedAt) return { title, detail: "Archived thread", glyph: null };
  const status = activeStatusLabel(statusKind);
  const detail = [status && status.charAt(0).toUpperCase() + status.slice(1), context]
    .filter(Boolean)
    .join(", ");
  return {
    title,
    detail,
    glyph: { kind: statusKind, model: thread.model ?? null, harness: thread.provider },
  };
}

export interface ThreadLinkHandler {
  follow: (
    ref: string,
    intent: ThreadLinkIntent,
    sourceHostId?: string | null,
    byKeyboard?: boolean,
  ) => void;
  describe: (ref: string, sourceHostId?: string | null) => ThreadLinkInfo;
  resolve: (ref: string, sourceHostId?: string | null) => string;
}

let handler: ThreadLinkHandler | null = null;

export function setThreadLinkHandler(next: ThreadLinkHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

export function followThreadLink(
  ref: string,
  intent: ThreadLinkIntent,
  sourceHostId?: string | null,
  byKeyboard?: boolean,
): void {
  if (byKeyboard) handler?.follow(ref, intent, sourceHostId ?? undefined, true);
  else if (sourceHostId) handler?.follow(ref, intent, sourceHostId);
  else handler?.follow(ref, intent);
}

export function describeThreadLink(
  ref: string,
  sourceHostId?: string | null,
): ThreadLinkInfo | null {
  if (sourceHostId) return handler?.describe(ref, sourceHostId) ?? null;
  return handler?.describe(ref) ?? null;
}

export function threadLinkId(ref: string, sourceHostId?: string | null): string {
  if (sourceHostId) return handler?.resolve(ref, sourceHostId) ?? ref;
  return handler?.resolve(ref) ?? ref;
}

type ThreadLinkEventTarget = Pick<EventTarget, "addEventListener" | "removeEventListener">;

function threadLinkTarget(
  target: EventTarget | null,
): { ref: string; hostId: string | null } | null {
  const closest = (target as Partial<Element> | null)?.closest;
  if (typeof closest !== "function") return null;
  const link = closest.call(target, THREAD_LINK_SELECTOR);
  const ref = link?.getAttribute("data-thread-id") || null;
  if (!ref) return null;
  const hostEl = typeof link?.closest === "function" ? link.closest("[data-host-id]") : null;
  const hostId = hostEl?.getAttribute("data-host-id") || null;
  return { ref, hostId };
}

export function bindThreadLinks(target: ThreadLinkEventTarget): () => void {
  const onPress = (e: Event) => {
    const press = e as MouseEvent;
    if (press.defaultPrevented) return;
    const found = threadLinkTarget(press.target);
    if (!found) return;
    if (press.type === "mousedown") {
      if (press.button === 1) press.preventDefault();
      return;
    }
    const intent = threadLinkIntent(press);
    if (!intent) return;
    press.preventDefault();
    const byKeyboard = press.type === "click" && isKeyboardActivation(press);
    followThreadLink(found.ref, intent, found.hostId, byKeyboard);
  };
  const onKeyDown = (e: Event) => {
    const keyEvent = e as KeyboardEvent;
    if (
      keyEvent.defaultPrevented ||
      keyEvent.repeat ||
      isImeKeyEvent(keyEvent) ||
      keyEvent.key !== "Enter" ||
      !isModKey(keyEvent) ||
      keyEvent.altKey ||
      keyEvent.shiftKey
    ) {
      return;
    }
    const found = threadLinkTarget(keyEvent.target);
    if (!found) return;
    keyEvent.preventDefault();
    followThreadLink(found.ref, "open", found.hostId, true);
  };
  target.addEventListener("click", onPress);
  target.addEventListener("auxclick", onPress);
  target.addEventListener("mousedown", onPress);
  target.addEventListener("keydown", onKeyDown);
  return () => {
    target.removeEventListener("click", onPress);
    target.removeEventListener("auxclick", onPress);
    target.removeEventListener("mousedown", onPress);
    target.removeEventListener("keydown", onKeyDown);
  };
}
