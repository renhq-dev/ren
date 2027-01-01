import type { Thread } from "../daemon/domain";
import { optionalContentHostAttr, contentHostId } from "../daemon/hostRef";
import { activeStatusSentence, threadDisplayName, type ThreadStatusKind } from "../daemon/threads";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { isImeKeyEvent, isKeyboardActivation, isModKey } from "../interaction/inputGuards";
import type { ThreadLinkInfo } from "../links";

export type { ThreadLinkInfo };

const THREAD_LINK_SELECTOR = "[data-thread-id]";

export type ThreadLinkIntent = "peek" | "open";

interface ThreadLinkPress {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
}

export function threadLinkIntent(press: ThreadLinkPress): ThreadLinkIntent | null {
  if (press.button === 1) return "open";
  if (press.button !== 0) return null;
  return press.metaKey || press.ctrlKey ? "open" : "peek";
}

interface ThreadLinkTarget {
  thread: Pick<Thread, "id" | "title" | "archivedAt" | "model" | "provider"> | null;
  statusKind: ThreadStatusKind;
  context: string | null;
  pending?: boolean;
  translator?: Translator;
}

export function describeThreadTarget({
  thread,
  statusKind,
  context,
  pending,
  translator,
}: ThreadLinkTarget): ThreadLinkInfo {
  const active = translator ?? i18n();
  if (!thread) {
    return {
      title: pending ? active.t("threads.link.loading") : active.t("threads.link.unknown"),
      detail: "",
      glyph: null,
    };
  }
  const title = threadDisplayName(thread);
  if (thread.archivedAt) {
    return { title, detail: active.t("threads.link.archived"), glyph: null };
  }
  const status = activeStatusSentence(statusKind, active);
  const detail =
    status && context
      ? active.t("threads.link.statusWithContext", { status, context })
      : (status ?? context ?? "");
  return {
    title,
    detail,
    glyph: { kind: statusKind, model: thread.model ?? null, harness: thread.provider },
  };
}

export const RESOLVED_THREAD = Symbol("resolvedThread");
export type ThreadLinkSource = string | null | typeof RESOLVED_THREAD;

export function threadLinkSource(link: Element): ThreadLinkSource {
  if (link.getAttribute("data-thread-key") !== null) return RESOLVED_THREAD;
  return optionalContentHostAttr(contentHostId(link)) ?? null;
}

export interface ThreadLinkHandler {
  follow: (
    ref: string,
    intent: ThreadLinkIntent,
    source?: ThreadLinkSource,
    byKeyboard?: boolean,
  ) => void;
  describe: (ref: string, source?: ThreadLinkSource) => ThreadLinkInfo;
  resolve: (ref: string, source?: ThreadLinkSource) => string;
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
  source?: ThreadLinkSource,
  byKeyboard?: boolean,
): void {
  if (byKeyboard) handler?.follow(ref, intent, source ?? undefined, true);
  else if (source != null) handler?.follow(ref, intent, source);
  else handler?.follow(ref, intent);
}

export function describeThreadLink(ref: string, source?: ThreadLinkSource): ThreadLinkInfo | null {
  return handler?.describe(ref, source) ?? null;
}

export function threadLinkId(ref: string, source?: ThreadLinkSource): string {
  return handler?.resolve(ref, source) ?? ref;
}

function threadLinkTarget(
  target: EventTarget | null,
): { ref: string; source: ThreadLinkSource } | null {
  const link = target instanceof Element && target.closest(THREAD_LINK_SELECTOR);
  if (!link) return null;
  const ref = link.getAttribute("data-thread-id");
  return ref ? { ref, source: threadLinkSource(link) } : null;
}

export function bindThreadLinks(target: Pick<GlobalEventHandlers, "addEventListener">): () => void {
  const onPress = (press: MouseEvent) => {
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
    followThreadLink(found.ref, intent, found.source, byKeyboard);
  };
  const onKeyDown = (keyEvent: KeyboardEvent) => {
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
    followThreadLink(found.ref, "open", found.source, true);
  };
  const listeners = new AbortController();
  for (const type of ["click", "auxclick", "mousedown"] as const) {
    target.addEventListener(type, onPress, { signal: listeners.signal });
  }
  target.addEventListener("keydown", onKeyDown, { signal: listeners.signal });
  return () => listeners.abort();
}
