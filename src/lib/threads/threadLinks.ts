import type { RenAgent } from "@ren/client";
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
  thread: Pick<RenAgent, "id" | "title" | "archivedAt" | "model" | "provider"> | null;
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
