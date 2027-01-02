import { flush, createRoot, createSignal } from "solid-js";
import type { Thread } from "../daemon/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PeekPresence } from "./autoRead";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { setThreadUnread, type SidebarState } from "../sidebar/sidebar";
import { createThreadAttention } from "./threadAttention";

const overlays = vi.hoisted(() => ({ modal: false, closed: new Set<() => void>() }));
vi.mock("../interaction/overlay", () => ({
  isModalOpen: () => overlays.modal,
  onModalClosed: (fn: () => void) => {
    overlays.closed.add(fn);
    return () => overlays.closed.delete(fn);
  },
}));

function finished(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    title: id,
    status: "idle",
    createdAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-14T10:00:00.000Z",
    labels: {},
    pendingPermissions: [],
    requiresAttention: true,
    attentionReason: "finished",
    ...overrides,
  } as Thread;
}

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  focused = true;
  hasFocus() {
    return this.focused;
  }
}

describe("createThreadAttention", () => {
  afterEach(() => {
    overlays.modal = false;
    overlays.closed.clear();
  });

  function setup(initial: { unreadIds?: string[] } = {}) {
    const doc = new FakeDocument();
    const win = new EventTarget();
    return createRoot((dispose) => {
      const [timelineAtBottom, setTimelineAtBottom] = createSignal(false);
      const [booted, setBooted] = createSignal(false);
      const [threads, setThreads] = createSignal<Thread[]>([]);
      const [thread, setThread] = createSignal<Thread | null>(finished("a"));
      const [readyTimelineId, setReadyTimelineId] = createSignal<string | null>("a");
      const [newThreadOpen, setDraftOpen] = createSignal(false);
      const [peek, setPeek] = createSignal<PeekPresence | null>(null);
      const [peekThread, setPeekThread] = createSignal<Thread | null>(null);
      const [state, setState] = createSignal<SidebarState>({
        ...DEFAULT_SIDEBAR_STATE,
        unreadIds: initial.unreadIds ?? [],
      });
      const clearThreadAttention = vi.fn(async () => {});
      const attention = createThreadAttention({
        doc,
        win,
        hasBooted: booted,
        selectedId: () => thread()?.id ?? null,
        selectedThread: thread,
        findThread: (id) => threads().find((t) => t.id === id) ?? null,
        newThreadOpen,
        readyTimelineThreadId: readyTimelineId,
        timelineAtBottom,
        clearThreadAttention,
        sidebar: {
          state,
          setThreadUnread: (id, unread) => setState(setThreadUnread(state(), id, unread)),
        },
        peek,
        peekThread,
      });
      return {
        doc,
        win,
        attention,
        state,
        clearThreadAttention,
        setBooted,
        setThreads,
        setThread,
        setReadyTimelineId,
        setTimelineAtBottom,
        setDraftOpen,
        setPeek,
        setPeekThread,
        dispose,
      };
    });
  }

  const input = (ctx: ReturnType<typeof setup>) => ctx.win.dispatchEvent(new Event("pointerdown"));

  it("clears finished attention only once the focused reader sits on the latest row", () => {
    const ctx = setup({ unreadIds: ["a"] });
    flush();
    ctx.setBooted(true);
    flush();
    input(ctx);
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();

    ctx.setTimelineAtBottom(true);
    flush();
    expect(ctx.clearThreadAttention).toHaveBeenCalledWith("a");
    expect(ctx.state().unreadIds).toEqual(["a"]);
    ctx.dispose();
  });

  it("holds attention while a draft, a modal, or a blurred window hides the thread", async () => {
    const ctx = setup();
    flush();
    ctx.setBooted(true);
    flush();
    input(ctx);
    ctx.setDraftOpen(true);
    flush();
    ctx.setTimelineAtBottom(true);
    flush();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();

    ctx.setDraftOpen(false);
    flush();
    expect(ctx.clearThreadAttention).toHaveBeenCalledTimes(1);

    ctx.clearThreadAttention.mockClear();
    overlays.modal = true;
    ctx.setThread(finished("a", { attentionTimestamp: "later" }));
    flush();
    expect(ctx.attention.canAutoClearNow(finished("a"))).toBe(false);
    overlays.modal = false;
    for (const fn of overlays.closed) fn();
    await Promise.resolve();
    expect(ctx.clearThreadAttention).toHaveBeenCalledWith("a");

    ctx.clearThreadAttention.mockClear();
    ctx.doc.focused = false;
    ctx.win.dispatchEvent(new Event("blur"));
    expect(ctx.attention.canAutoClearNow(finished("a"))).toBe(false);
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();
    ctx.dispose();
  });

  it("never admits a thread that is not the ready timeline", () => {
    const ctx = setup();
    flush();
    ctx.setBooted(true);
    flush();
    input(ctx);
    ctx.setReadyTimelineId("b");
    flush();
    ctx.setTimelineAtBottom(true);
    flush();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();
    expect(ctx.attention.canAutoClearNow(finished("a"))).toBe(false);
    ctx.dispose();
  });

  it("reads the peeked thread on its latest row, never the stage thread behind Peek, and keeps unread marks", async () => {
    const ctx = setup({ unreadIds: ["a", "b"] });
    flush();
    ctx.setBooted(true);
    flush();
    input(ctx);
    overlays.modal = true;
    ctx.setPeekThread(finished("b"));
    flush();
    ctx.setPeek({ threadId: "b", atBottom: false, topmost: true });
    flush();
    ctx.setTimelineAtBottom(true);
    flush();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();
    expect(ctx.attention.canAutoClearNow(finished("a"))).toBe(false);

    ctx.setPeek({ threadId: "b", atBottom: true, topmost: false });
    flush();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();
    ctx.setPeek({ threadId: "b", atBottom: true, topmost: true });
    flush();
    expect(ctx.clearThreadAttention).toHaveBeenCalledWith("b");
    expect(ctx.clearThreadAttention).not.toHaveBeenCalledWith("a");
    expect(ctx.attention.canAutoClearNow(finished("a"))).toBe(false);
    expect(ctx.state().unreadIds).toEqual(["a", "b"]);

    ctx.clearThreadAttention.mockClear();
    ctx.setPeek(null);
    flush();
    overlays.modal = false;
    for (const fn of overlays.closed) fn();
    await Promise.resolve();
    expect(ctx.clearThreadAttention).toHaveBeenCalledWith("a");
    ctx.dispose();
  });

  it("leaves the stage thread unread when Peek promotes its thread in one step", async () => {
    const ctx = setup();
    flush();
    ctx.setBooted(true);
    flush();
    input(ctx);
    overlays.modal = true;
    ctx.setPeekThread(finished("b", { requiresAttention: false }));
    flush();
    ctx.setPeek({ threadId: "b", atBottom: false, topmost: true });
    flush();
    ctx.setTimelineAtBottom(true);
    flush();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();

    ctx.setThread(finished("b"));
    ctx.setPeek(null);
    flush();
    overlays.modal = false;
    for (const fn of overlays.closed) fn();
    await Promise.resolve();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalledWith("a");
    ctx.dispose();
  });

  it("marks a thread read by hand, clearing its unread mark as well as its attention", () => {
    const ctx = setup({ unreadIds: ["a", "b"] });
    flush();
    ctx.attention.markThreadRead("a");
    flush();
    expect(ctx.clearThreadAttention).toHaveBeenCalledWith("a");
    expect(ctx.state().unreadIds).toEqual(["b"]);
    ctx.dispose();
  });

  it("stops listening for presence once disposed", () => {
    const ctx = setup();
    flush();
    ctx.setBooted(true);
    flush();
    ctx.setTimelineAtBottom(true);
    flush();
    ctx.dispose();
    input(ctx);
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();
    expect(overlays.closed.size).toBe(0);
  });

  it("holds finished attention while the thread is waiting on background work", () => {
    const ctx = setup();
    ctx.setThread(finished("a", { waitingOn: 1 }));
    flush();
    ctx.setBooted(true);
    flush();
    input(ctx);
    ctx.setTimelineAtBottom(true);
    flush();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();
    expect(ctx.attention.canAutoClearNow(finished("a", { waitingOn: 1 }))).toBe(false);

    ctx.setThread(finished("a", { waitingOn: 0 }));
    flush();
    expect(ctx.attention.canAutoClearNow(finished("a", { waitingOn: 0 }))).toBe(true);
    ctx.dispose();
  });

  it("preserves masked finished attention when navigating to a waiting thread while clearing manual unread marks", () => {
    const ctx = setup({ unreadIds: ["w", "other"] });
    const waiting = finished("w", { waitingOn: 1 });
    ctx.setThreads([finished("a"), waiting]);
    flush();

    ctx.attention.markThreadRead("w");
    flush();
    expect(ctx.clearThreadAttention).not.toHaveBeenCalled();
    expect(ctx.state().unreadIds).toEqual(["other"]);

    ctx.setThreads([finished("a"), finished("w", { waitingOn: 0 })]);
    flush();
    ctx.attention.markThreadRead("w");
    flush();
    expect(ctx.clearThreadAttention).toHaveBeenCalledExactlyOnceWith("w");

    ctx.clearThreadAttention.mockClear();
    ctx.setThreads([finished("a"), finished("w", { waitingOn: 1, attentionReason: "error" })]);
    flush();
    ctx.attention.markThreadRead("w");
    flush();
    expect(ctx.clearThreadAttention).toHaveBeenCalledExactlyOnceWith("w");
    ctx.dispose();
  });
});
