import { createEffect, createMemo, onCleanup, untrack } from "solid-js";
import type { Thread } from "../daemon/domain";
import {
  canAutoClearAttention,
  createPresenceTracker,
  hasVisibleAttention,
  type PeekPresence,
  type PresenceTrackerOptions,
} from "./autoRead";
import { isModalOpen, onModalClosed } from "../interaction/overlay";
import type { SidebarStore } from "../sidebar/sidebarStore";

interface ThreadAttentionOptions {
  doc: PresenceTrackerOptions["doc"];
  win: PresenceTrackerOptions["win"];
  hasBooted: () => boolean;
  selectedId: () => string | null;
  selectedThread: () => Thread | null;
  findThread?: (threadId: string) => Thread | null;
  newThreadOpen: () => boolean;
  readyTimelineThreadId: () => string | null;
  timelineAtBottom: () => boolean;
  clearThreadAttention: (threadId: string) => Promise<unknown>;
  sidebar: Pick<SidebarStore, "state" | "setThreadUnread">;
  peek?: () => PeekPresence | null;
  peekThread?: () => Thread | null;
}

export function createThreadAttention(options: ThreadAttentionOptions) {
  const { timelineAtBottom } = options;
  const userPresence = createPresenceTracker({
    doc: options.doc,
    win: options.win,
    onChange: () => autoClearAttention(),
  });
  onCleanup(userPresence.dispose);

  const canAutoClearNow = (thread: Thread) =>
    untrack(() =>
      canAutoClearAttention({
        hasBooted: options.hasBooted(),
        threadId: thread.id,
        selectedId: options.selectedId(),
        newThreadOpen: options.newThreadOpen(),
        visible: userPresence.visible(),
        focused: userPresence.focused(),
        atBottom: timelineAtBottom() && options.readyTimelineThreadId() === thread.id,
        modalOpen: isModalOpen(),
        recentInput: userPresence.recentInput(),
        attention: thread,
        peek: options.peek?.() ?? null,
      }),
    );

  const autoClearAttention = () => {
    untrack(() => {
      const thread = options.peek?.() ? options.peekThread?.() : options.selectedThread();
      if (thread && canAutoClearNow(thread)) void options.clearThreadAttention(thread.id);
    });
  };

  const peekReading = createMemo(() => {
    const peek = options.peek?.();
    return peek ? `${peek.threadId}:${peek.atBottom}:${peek.topmost}` : "";
  });

  createEffect(
    () =>
      [
        options.hasBooted(),
        timelineAtBottom(),
        options.readyTimelineThreadId(),
        options.newThreadOpen(),
        peekReading(),
      ] as const,
    autoClearAttention,
    { defer: true },
  );
  onCleanup(onModalClosed(() => queueMicrotask(autoClearAttention)));

  const resolveThread = (id: string): Thread | null => {
    const found = options.findThread?.(id);
    if (found) return found;
    const selected = options.selectedThread();
    if (selected?.id === id) return selected;
    const peeked = options.peekThread?.();
    return peeked?.id === id ? peeked : null;
  };

  const markThreadRead = (id: string) => {
    const thread = untrack(() => resolveThread(id));
    if (!thread || hasVisibleAttention(thread)) {
      void options.clearThreadAttention(id);
    }
    if (options.sidebar.state().unreadIds.includes(id)) {
      options.sidebar.setThreadUnread(id, false);
    }
  };

  return { canAutoClearNow, markThreadRead };
}
