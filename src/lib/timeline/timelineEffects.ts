import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { createArrivalMark, opensPrompt, type BottomAnchor } from "../motion/scrollAnchor";
import { prefersReducedMotion } from "../platform/media";
import { timelineAtBottom, type TimelineItem, type TimelineOptimisticStore } from "./timeline";
import { collectConfirmedMessageIds, findMatchedOptimisticIds } from "./timelineReconcile";
import type { TimelineSession } from "./timelineSession";

type PendingTimelineMessages = Parameters<typeof findMatchedOptimisticIds>[1];

export function confirmTimelineOptimistic(
  optimistic: TimelineOptimisticStore | undefined,
  threadId: string,
  serverItems: readonly TimelineItem[],
): void {
  if (!optimistic) return;
  optimistic.confirmPromotedItems?.(threadId, serverItems);
  const confirmed = collectConfirmedMessageIds(serverItems);
  if (confirmed.length > 0) {
    optimistic.recordConfirmedIds?.(threadId, confirmed);
  }
  if (!optimistic.confirmMessages) return;
  const pending = optimistic.messagesFor(threadId) as PendingTimelineMessages;
  if (pending.length === 0) return;
  const matched = findMatchedOptimisticIds(serverItems, pending);
  if (matched.length > 0) {
    optimistic.confirmMessages(threadId, matched);
  }
}

export function createTimelineStatusArrival(options: {
  renderedThreadId: Accessor<string | null>;
  columnVisible: Accessor<boolean>;
  handoff: Accessor<boolean>;
  working: Accessor<boolean>;
  switching: Accessor<boolean>;
  hydratingSnapshot: Accessor<boolean>;
  replyHandoff: Accessor<boolean>;
}): Accessor<"materialize" | null> {
  const [shownThreadId, setShownThreadId] = createSignal<string | null>(null);
  createEffect(() => {
    const id = options.renderedThreadId();
    const visible = options.columnVisible();
    if (!visible || !id) {
      setShownThreadId(null);
      return;
    }
    if (untrack(shownThreadId) !== id) {
      queueMicrotask(() => {
        if (untrack(options.renderedThreadId) === id && untrack(options.columnVisible)) {
          setShownThreadId(id);
        }
      });
    }
  });

  const [handoffThreadId, setHandoffThreadId] = createSignal<string | null>(null);
  createEffect(() => {
    const id = options.renderedThreadId();
    if (options.handoff() && id) {
      setHandoffThreadId(id);
    } else if (id !== untrack(handoffThreadId) || !options.working()) {
      setHandoffThreadId(null);
    }
  });

  return () => {
    const id = options.renderedThreadId();
    if (
      options.handoff() ||
      (handoffThreadId() !== null && handoffThreadId() === id) ||
      options.switching() ||
      options.hydratingSnapshot() ||
      options.replyHandoff() ||
      shownThreadId() !== id
    ) {
      return null;
    }
    return "materialize" as const;
  };
}

function isExcludedTopOverlay(el: HTMLElement, scope: HTMLElement): boolean {
  const boundary = scope.tagName === "MAIN" ? scope : scope.parentElement;
  for (let cur: HTMLElement | null = el; cur && cur !== boundary; cur = cur.parentElement) {
    if (cur.hasAttribute("inert") || cur.hasAttribute("data-offstage")) return true;
  }
  return false;
}

export function topOverlays(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>("[data-floating-notice]")).filter(
    (el) => !isExcludedTopOverlay(el, scope),
  );
}

export function createTopOverlayStack() {
  const [height, setHeight] = createSignal(0);
  const heights = new Map<HTMLElement, number>();
  const sync = () => setHeight(Math.max(0, ...heights.values()));

  const observe = (el: HTMLElement, visible: Accessor<boolean>) => {
    createEffect(() => {
      if (!visible()) return;
      const resize = new ResizeObserver(([entry]) => {
        const size = entry?.borderBoxSize[0];
        if (!size) return;
        heights.set(el, Math.ceil(size.blockSize));
        sync();
      });
      resize.observe(el, { box: "border-box" });
      onCleanup(() => {
        resize.disconnect();
        heights.delete(el);
        sync();
      });
    });
  };
  return { height, observe };
}

interface TimelineViewportOptimisticSink {
  lastSend: () => { readonly threadId: string; readonly seq: number } | null;
  messagesFor: (threadId: string | null) => readonly unknown[];
}

export function bindTimelineViewportEffects(options: {
  session: Pick<TimelineSession, "ready" | "loadError" | "behind" | "prepareForSentTurn">;
  anchor: Pick<BottomAnchor, "grace" | "arrive" | "sync" | "glide">;
  threadArrival: { cancel: () => void };
  atLatest: Accessor<boolean>;
  threadId: Accessor<string | null>;
  creating: Accessor<boolean>;
  optimistic: () => TimelineViewportOptimisticSink | undefined;
  bottomInset: Accessor<number>;
  promptOpen: Accessor<boolean>;
  searchOpen: Accessor<boolean>;
  onAtBottomChange: (atBottom: boolean) => void;
}): void {
  const { session, anchor, threadArrival } = options;
  const promptArrival = createArrivalMark();
  createEffect(
    on(
      () => ({ threadId: options.threadId(), open: options.promptOpen() }),
      (next, prev) => {
        if (prev && opensPrompt(prev, next)) promptArrival.mark();
      },
    ),
  );

  createEffect(
    on(
      options.bottomInset,
      (next, prev) => {
        if (!session.ready()) {
          anchor.grace();
          return;
        }
        if (promptArrival.take()) {
          anchor.grace();
          anchor.arrive(!prefersReducedMotion());
        } else if (prev !== undefined && next > prev) anchor.sync();
        else {
          anchor.grace();
          anchor.sync();
        }
      },
      { defer: true },
    ),
  );

  let prevThreadId: string | null = null;
  let handledSeq = 0;
  createEffect(() => {
    const id = options.threadId();
    const last = options.optimistic()?.lastSend() ?? null;
    const creating = options.creating();
    const sameThread = id === prevThreadId;
    prevThreadId = id;
    if (!id || !last || last.threadId !== id || last.seq <= handledSeq) return;
    handledSeq = last.seq;
    if (!sameThread && !creating) return;
    threadArrival.cancel();
    const message = untrack(() => options.optimistic()?.messagesFor(id) ?? []).at(-1);
    anchor.grace(450);
    queueMicrotask(() => {
      if (!session.prepareForSentTurn(id) || !message) return;
      anchor.glide(!prefersReducedMotion());
    });
  });

  createEffect(() => {
    if (!session.ready()) threadArrival.cancel();
  });

  const atBottom = createMemo(() =>
    timelineAtBottom({
      ready: session.ready(),
      failed: session.loadError() !== null,
      recovering: session.behind(),
      searching: options.searchOpen(),
      atLatest: options.atLatest(),
    }),
  );
  createEffect(() => options.onAtBottomChange(atBottom()));
  onCleanup(() => options.onAtBottomChange(false));
}

export function bindTimelineSearchEffects(options: {
  state: Accessor<unknown>;
  open: Accessor<boolean>;
  blocks: Accessor<unknown>;
  historyVersion: Accessor<string>;
  threadId: Accessor<string | null>;
  columnEl: () => HTMLElement;
  repaintMs: number;
  paint: () => void;
  invalidatePaint: () => void;
  onSuspend: () => void;
  onResume: () => void;
  onRefresh: () => void;
  onReset: () => void;
  onCleanup?: () => void;
}): void {
  let repaintTimer = 0;
  const scheduleRepaint = () => {
    repaintTimer ||= window.setTimeout(() => {
      repaintTimer = 0;
      options.invalidatePaint();
      untrack(options.paint);
    }, options.repaintMs);
  };

  createEffect(on([options.state, options.open], options.paint));
  createEffect(() => {
    if (!options.open()) {
      options.onSuspend();
      return;
    }
    untrack(options.onResume);
    createEffect(on(options.blocks, scheduleRepaint, { defer: true }));
    const observer = new MutationObserver((records) => {
      const inText = records.some(({ target }) => {
        const el = target instanceof Element ? target : target.parentElement;
        return el?.closest("[data-search-text]");
      });
      if (inText) scheduleRepaint();
    });
    observer.observe(options.columnEl(), { childList: true, characterData: true, subtree: true });
    onCleanup(() => {
      observer.disconnect();
      window.clearTimeout(repaintTimer);
      repaintTimer = 0;
    });
  });
  createEffect(on(options.historyVersion, options.onRefresh, { defer: true }));
  createEffect(on(options.threadId, options.onReset, { defer: true }));
  onCleanup(() => {
    options.onCleanup?.();
  });
}
