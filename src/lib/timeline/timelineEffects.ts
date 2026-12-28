import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
} from "solid-js";
import { createArrivalMark, opensPrompt, type BottomAnchor } from "../motion/scrollAnchor";
import { prefersReducedMotion } from "../platform/media";
import { timelineAtBottom, type TimelineItem, type TimelineOptimisticStore } from "./timeline";
import { collectConfirmedMessageIds, findMatchedOptimisticIds } from "./timelineReconcile";
import type { TimelineSession, TimelineSessionView } from "./timelineSession";
import type { TimelineBlock } from "./turns";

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

const INITIAL_BLOCKS = 9;
const BLOCKS_PER_FRAME = 4;

export function createTimelineBlockStart(options: {
  blocks: Accessor<readonly TimelineBlock[]>;
  renderedThreadId: Accessor<string | null>;
  threadId: Accessor<string | null>;
  searchOpen: Accessor<boolean>;
  loadingOlder: Accessor<boolean>;
  deferBackgroundPrepend?: Accessor<boolean>;
  scrollEl: () => HTMLElement;
  view: Pick<TimelineSessionView, "isStuck" | "stick" | "holdOffset">;
}) {
  const { blocks, view } = options;
  const shown = createMemo(() => (blocks().length ? options.renderedThreadId() : null));
  const keyAt = (index: number) => (index > 0 ? (blocks()[index]?.key ?? null) : null);
  const windowStart = createMemo(
    on(shown, () => {
      const [key, setKey] = createSignal(
        options.searchOpen() ? null : keyAt(blocks().length - INITIAL_BLOCKS),
      );
      return { key, setKey };
    }),
  );
  const start = createMemo(() => {
    const key = windowStart().key();
    if (key === null) return 0;
    const index = blocks().findIndex((block) => block.key === key);
    return Math.max(0, index);
  });
  const pending = createMemo(() => (start() > 0 ? shown() : null));

  createEffect(() => {
    const id = pending();
    if (!id || id !== options.threadId()) return;
    const flush = options.searchOpen() || options.loadingOlder();
    const scroll = options.scrollEl();
    const [filled, setFilled] = createSignal(false);
    let canceled = false;
    const prepend = (index: number) => {
      const update = () => windowStart().setKey(keyAt(index));
      if (view.isStuck()) {
        update();
        view.stick();
      } else {
        view.holdOffset(update);
      }
    };
    createEffect(() => {
      if (!filled() || options.deferBackgroundPrepend?.()) return;
      const index = start();
      if (index === 0) return;
      const frame = requestAnimationFrame(() => prepend(index - BLOCKS_PER_FRAME));
      onCleanup(() => cancelAnimationFrame(frame));
    });
    const onScroll = () => {
      if (!view.isStuck()) prepend(0);
    };
    scroll.addEventListener("scroll", onScroll, { passive: true });
    queueMicrotask(() => {
      if (canceled) return;
      if (flush) {
        prepend(0);
        return;
      }
      while (start() > 0 && scroll.scrollHeight < scroll.clientHeight * 1.5) {
        prepend(start() - INITIAL_BLOCKS);
      }
      setFilled(true);
    });
    onCleanup(() => {
      canceled = true;
      scroll.removeEventListener("scroll", onScroll);
    });
  });

  return start;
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

export function createTopOverlayInset(options: {
  scrollEl: () => HTMLDivElement | undefined;
  overlayLayerEl: () => HTMLDivElement | undefined;
  bottomInset: Accessor<number>;
  measureBottom: (
    scrollEl: HTMLElement,
    options: { scrollRect: DOMRect; notices: HTMLElement[] },
  ) => number;
  onMountScroll?: () => void;
}): Accessor<number> {
  const [topOverlayInset, setTopOverlayInset] = createSignal(0);

  onMount(() => {
    options.onMountScroll?.();
    const scrollEl = options.scrollEl();
    if (!scrollEl) return;
    let frame = 0;
    const observed = new Set<HTMLElement>();
    const visibility = ["inert", "data-offstage"];
    const observeBranch = (el: Element) => {
      if (el === scrollEl || el.contains(scrollEl)) return;
      mo?.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [...visibility, "data-floating-notice"],
      });
    };
    const observeAncestors = (scope: HTMLElement) => {
      mo?.disconnect();
      mo?.observe(scrollEl, { attributeFilter: visibility });
      for (let cur = scrollEl.parentElement; cur; cur = cur.parentElement) {
        mo?.observe(cur, {
          childList: true,
          attributeFilter:
            cur === scope
              ? [
                  ...visibility,
                  "data-top-bar",
                  "data-top-bar-title",
                  "data-notice-below-bar",
                  "data-search-open",
                ]
              : visibility,
        });
        for (const child of cur.children) observeBranch(child);
        if (cur === scope) break;
      }
      const layer = options.overlayLayerEl();
      if (layer) observeBranch(layer);
    };
    const sync = () => {
      frame = 0;
      const scope = scrollEl.closest("main") ?? scrollEl.parentElement;
      if (!scope || !scrollEl.isConnected) return;
      observeAncestors(scope);
      if (isExcludedTopOverlay(scrollEl, scope)) return;
      const notices = topOverlays(scope);
      for (const el of observed) {
        if (!notices.includes(el)) {
          resizeObserver?.unobserve(el);
          observed.delete(el);
        }
      }
      for (const el of notices) {
        if (!observed.has(el)) {
          resizeObserver?.observe(el);
          observed.add(el);
        }
      }
      if (!notices.length) {
        setTopOverlayInset(0);
        return;
      }
      const scrollRect = scrollEl.getBoundingClientRect();
      const covered = options.measureBottom(scrollEl, { scrollRect, notices });
      const raw = Math.max(0, Math.ceil(covered - scrollRect.top));
      const height = scrollEl.clientHeight;
      const cap = Math.max(0, height - options.bottomInset() - 48);
      setTopOverlayInset(height > 0 ? Math.min(raw, cap) : raw);
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(sync);
    };
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(schedule) : null;
    resizeObserver?.observe(scrollEl);
    sync();
    if (!scrollEl.isConnected) schedule();
    createEffect(on(options.bottomInset, schedule, { defer: true }));
    onCleanup(() => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      mo?.disconnect();
    });
  });

  return topOverlayInset;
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
