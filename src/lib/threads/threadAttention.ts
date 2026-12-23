import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import {
  canAutoClearAttention,
  createPresenceTracker,
  type PeekPresence,
  type PresenceTrackerOptions,
} from "./autoRead";
import { isModalOpen, onModalClosed } from "../interaction/overlay";
import { setThreadUnread } from "../sidebar/sidebar";
import type { createSidebarStore } from "../sidebar/sidebarStore";

interface ThreadAttentionOptions {
  doc: PresenceTrackerOptions["doc"];
  win: PresenceTrackerOptions["win"];
  hasBooted: () => boolean;
  selectedId: () => string | null;
  selectedThread: () => RenAgent | null;
  newThreadOpen: () => boolean;
  readyTimelineThreadId: () => string | null;
  clearThreadAttention: (threadId: string) => Promise<unknown>;
  sidebar: Pick<ReturnType<typeof createSidebarStore>, "state" | "mutate">;
  peek?: () => PeekPresence | null;
  peekThread?: () => RenAgent | null;
}

export function createThreadAttention(options: ThreadAttentionOptions) {
  const [timelineAtBottom, setTimelineAtBottom] = createSignal(false);
  const userPresence = createPresenceTracker({
    doc: options.doc,
    win: options.win,
    onChange: () => autoClearAttention(),
  });
  onCleanup(userPresence.dispose);

  const canAutoClearNow = (thread: RenAgent) =>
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
    const thread = untrack(() =>
      options.peek?.() ? (options.peekThread?.() ?? null) : options.selectedThread(),
    );
    if (thread && canAutoClearNow(thread)) void options.clearThreadAttention(thread.id);
  };

  const peekReading = createMemo(() => {
    const peek = options.peek?.();
    return peek ? `${peek.threadId}:${peek.atBottom}:${peek.topmost}` : "";
  });

  createEffect(
    on(
      [
        options.hasBooted,
        timelineAtBottom,
        options.readyTimelineThreadId,
        options.newThreadOpen,
        peekReading,
      ],
      autoClearAttention,
      { defer: true },
    ),
  );
  onCleanup(onModalClosed(() => queueMicrotask(autoClearAttention)));

  const markThreadRead = (id: string) => {
    void options.clearThreadAttention(id);
    if (options.sidebar.state().unreadIds.includes(id)) {
      options.sidebar.mutate((s) => setThreadUnread(s, id, false));
    }
  };

  return { canAutoClearNow, setTimelineAtBottom, markThreadRead };
}
