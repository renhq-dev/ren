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
import { timelineAtBottom, type TimelineItem } from "./timeline";
import { collectConfirmedMessageIds, findMatchedOptimisticIds } from "./timelineReconcile";
import type { TimelineSession } from "./timelineSession";

type PendingTimelineMessages = Parameters<typeof findMatchedOptimisticIds>[1];

interface TimelineOptimisticSink {
  confirmPromotedItems: (threadId: string, items: readonly TimelineItem[]) => void;
  recordConfirmedIds: (threadId: string, ids: readonly string[]) => void;
  messagesFor: (threadId: string | null) => PendingTimelineMessages;
  confirmMessages: (threadId: string, ids: readonly string[]) => void;
}

export function bindTimelineOptimisticConfirm(options: {
  switching: Accessor<boolean>;
  renderedThreadId: Accessor<string | null>;
  activeThreadId: Accessor<string | null>;
  items: Accessor<readonly TimelineItem[]>;
  optimistic: () => TimelineOptimisticSink | undefined;
}): void {
  createEffect(() => {
    if (options.switching()) return;
    const id = options.renderedThreadId();
    if (!id || id !== options.activeThreadId()) return;
    const serverItems = options.items();
    const optimistic = options.optimistic();
    optimistic?.confirmPromotedItems(id, serverItems);
    const confirmed = collectConfirmedMessageIds(serverItems);
    if (confirmed.length > 0) {
      optimistic?.recordConfirmedIds(id, confirmed);
    }
    const pending = optimistic?.messagesFor(id) ?? [];
    if (pending.length === 0) return;
    const matched = findMatchedOptimisticIds(serverItems, pending);
    if (matched.length > 0) {
      optimistic?.confirmMessages(id, matched);
    }
  });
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
  let shownThreadId: string | null = null;
  createEffect(() => {
    const id = options.renderedThreadId();
    const visible = options.columnVisible();
    if (!visible || !id) {
      shownThreadId = null;
      return;
    }
    if (shownThreadId !== id) {
      queueMicrotask(() => {
        if (untrack(options.renderedThreadId) === id && untrack(options.columnVisible)) {
          shownThreadId = id;
        }
      });
    }
  });

  let handoffThreadId: string | null = null;
  createEffect(() => {
    const id = options.renderedThreadId();
    if (options.handoff() && id) {
      handoffThreadId = id;
    } else if (id !== handoffThreadId || !options.working()) {
      handoffThreadId = null;
    }
  });

  return () => {
    if (
      options.handoff() ||
      (handoffThreadId !== null && handoffThreadId === options.renderedThreadId()) ||
      options.switching() ||
      options.hydratingSnapshot() ||
      options.replyHandoff() ||
      shownThreadId !== options.renderedThreadId()
    ) {
      return null;
    }
    return "materialize" as const;
  };
}

export function isExcludedTopOverlay(
  el: HTMLElement,
  scope: HTMLElement,
  options?: { ignoreInert?: boolean },
): boolean {
  const ignoreInert = options?.ignoreInert ?? false;
  for (let cur: HTMLElement | null = el; cur && cur !== scope; cur = cur.parentElement) {
    if (
      (!ignoreInert && cur.hasAttribute("inert")) ||
      cur.hasAttribute("data-worktree-setup-inline") ||
      cur.hasAttribute("data-offstage")
    ) {
      return true;
    }
  }
  return false;
}

export function measureSetupBannerBottom(scrollEl: HTMLElement): number {
  const scrollRect = scrollEl.getBoundingClientRect();
  let covered = scrollRect.top;
  const scope = scrollEl.closest("main") ?? scrollEl.parentElement;
  if (!scope) return covered;
  for (const el of scope.querySelectorAll<HTMLElement>("[data-worktree-setup]")) {
    if (isExcludedTopOverlay(el, scope, { ignoreInert: true })) continue;
    const rect = el.getBoundingClientRect();
    const parent = el.parentElement;
    const parentRect = parent?.getBoundingClientRect();
    const layoutBottom =
      el.offsetHeight > 0 && el.offsetParent === parent && parentRect
        ? parentRect.top + el.offsetTop + el.offsetHeight
        : rect.bottom;
    const bottom = Math.max(rect.bottom, layoutBottom);
    if (
      (rect.height > 0 || el.offsetHeight > 0) &&
      bottom > covered &&
      (scrollRect.height <= 0 || rect.top < scrollRect.bottom)
    ) {
      covered = Math.max(covered, bottom);
    }
  }
  return covered;
}

export function createTopOverlayInset(options: {
  scrollEl: () => HTMLDivElement | undefined;
  overlayLayerEl: () => HTMLDivElement | undefined;
  bottomInset: Accessor<number>;
  measureBottom: (scrollEl: HTMLElement) => number;
  onSync?: (scrollEl: HTMLDivElement, maxCap: number | null) => void;
  onMountScroll?: () => void;
}): Accessor<number> {
  const [topOverlayInset, setTopOverlayInset] = createSignal(0);
  let syncTopOverlaysRef: (() => void) | undefined;

  createEffect(on(options.bottomInset, () => syncTopOverlaysRef?.(), { defer: true }));

  onMount(() => {
    options.onMountScroll?.();
    const scrollEl = options.scrollEl();
    if (!scrollEl) return;
    let disposed = false;
    let mainBound = false;
    const observed = new Set<HTMLElement>();
    const observedBranches = new WeakSet<Element>();
    const resolveScope = () => scrollEl.closest("main") ?? scrollEl.parentElement;
    const syncTopOverlays = () => {
      if (disposed) return;
      const covered = options.measureBottom(scrollEl);
      const scrollRect = scrollEl.getBoundingClientRect();
      const raw = Math.max(0, Math.ceil(covered - scrollRect.top));
      const maxCap =
        scrollEl.clientHeight > 0
          ? Math.max(0, scrollEl.clientHeight - options.bottomInset() - 48)
          : null;
      setTopOverlayInset(maxCap !== null ? Math.min(raw, maxCap) : raw);
      options.onSync?.(scrollEl, maxCap);
    };
    syncTopOverlaysRef = syncTopOverlays;
    const observeBranch = (el: Element) => {
      if (!mo || observedBranches.has(el) || el === scrollEl || el.contains(scrollEl)) return;
      observedBranches.add(el);
      mo.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["inert", "data-worktree-setup", "data-floating-notice"],
      });
    };
    const observeAncestors = (scope: HTMLElement) => {
      for (
        let cur: HTMLElement | null = scrollEl.parentElement;
        cur;
        cur = cur === scope ? null : cur.parentElement
      ) {
        if (mo && !observedBranches.has(cur)) {
          observedBranches.add(cur);
          if (cur === scope) {
            mo.observe(cur, {
              childList: true,
              attributes: true,
              attributeFilter: [
                "data-top-bar",
                "data-top-bar-title",
                "data-notice-below-bar",
                "data-search-open",
                "data-setup-banner",
              ],
            });
          } else {
            mo.observe(cur, { childList: true });
          }
        }
        for (const child of cur.children) observeBranch(child);
      }
      const overlayLayerEl = options.overlayLayerEl();
      if (overlayLayerEl) observeBranch(overlayLayerEl);
    };
    const rebind = () => {
      if (disposed) return;
      const scope = resolveScope();
      if (!scope) return;
      if (scope.tagName === "MAIN") mainBound = true;
      observeAncestors(scope);
      const current = new Set(
        Array.from(
          scope.querySelectorAll<HTMLElement>(
            "[data-worktree-setup]:not([inert]), [data-floating-notice]:not([inert])",
          ),
        ).filter((el) => !isExcludedTopOverlay(el, scope)),
      );
      for (const el of observed) {
        if (!current.has(el)) {
          resizeObserver?.unobserve(el);
          observed.delete(el);
        }
      }
      for (const el of current) {
        if (!observed.has(el)) {
          resizeObserver?.observe(el);
          observed.add(el);
        }
      }
      syncTopOverlays();
    };
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!mainBound && scrollEl.closest("main")) rebind();
            else syncTopOverlays();
          })
        : null;
    resizeObserver?.observe(scrollEl);
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(rebind) : null;
    rebind();
    if (!scrollEl.closest("main")) queueMicrotask(rebind);
    onCleanup(() => {
      disposed = true;
      syncTopOverlaysRef = undefined;
      resizeObserver?.disconnect();
      mo?.disconnect();
    });
  });

  return topOverlayInset;
}

interface TimelineViewportOptimisticSink {
  sendSeqFor: (threadId: string | null) => number;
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

  let lastSendThreadId: string | null = null;
  let lastSendSeq = 0;
  const consumedSends = new Map<string, number>();
  createEffect(() => {
    const id = options.threadId();
    const seq = options.optimistic()?.sendSeqFor(id) ?? 0;
    const creating = options.creating();
    const consumed = id === null ? 0 : (consumedSends.get(id) ?? 0);
    const sent =
      id !== null &&
      seq > 0 &&
      (id === lastSendThreadId ? seq > lastSendSeq : creating && seq > consumed);
    lastSendThreadId = id;
    lastSendSeq = seq;
    if (!sent || !id) return;
    consumedSends.set(id, seq);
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
