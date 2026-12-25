import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
} from "solid-js";
import type { TimelineItem } from "./timeline";
import { collectConfirmedMessageIds, findMatchedOptimisticIds } from "./timelineReconcile";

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

export function createTopOverlayInset(options: {
  scrollEl: () => HTMLDivElement | undefined;
  overlayLayerEl: () => HTMLDivElement | undefined;
  bottomInset: Accessor<number>;
  measureBottom: (scrollEl: HTMLElement) => number;
  onMountScroll?: () => void;
}): Accessor<number> {
  const [topOverlayInset, setTopOverlayInset] = createSignal(0);
  let syncTopOverlaysRef: (() => void) | undefined;

  createEffect(on(options.bottomInset, () => syncTopOverlaysRef?.(), { defer: true }));

  onMount(() => {
    options.onMountScroll?.();
    const scrollEl = options.scrollEl();
    const scope = scrollEl?.closest("main") ?? scrollEl?.parentElement;
    if (!scrollEl || !scope) return;
    const observed = new Set<HTMLElement>();
    const observedBranches = new WeakSet<Element>();
    const syncTopOverlays = () => {
      const covered = options.measureBottom(scrollEl);
      const scrollRect = scrollEl.getBoundingClientRect();
      const raw = Math.max(0, Math.ceil(covered - scrollRect.top));
      const maxCap =
        scrollEl.clientHeight > 0
          ? Math.max(0, scrollEl.clientHeight - options.bottomInset() - 48)
          : raw;
      setTopOverlayInset(Math.min(raw, maxCap));
    };
    syncTopOverlaysRef = syncTopOverlays;
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncTopOverlays) : null;
    resizeObserver?.observe(scrollEl);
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
    const observeAncestors = () => {
      for (
        let cur: HTMLElement | null = scrollEl.parentElement;
        cur;
        cur = cur === scope ? null : cur.parentElement
      ) {
        if (mo && !observedBranches.has(cur)) {
          observedBranches.add(cur);
          mo.observe(cur, { childList: true });
        }
        for (const child of cur.children) observeBranch(child);
      }
      const overlayLayerEl = options.overlayLayerEl();
      if (overlayLayerEl) observeBranch(overlayLayerEl);
    };
    const rebind = () => {
      observeAncestors();
      const current = new Set(
        Array.from(
          scope.querySelectorAll<HTMLElement>(
            "[data-worktree-setup]:not([inert]), [data-floating-notice]:not([inert])",
          ),
        ).filter((el) => !el.closest("[data-worktree-setup-inline], [data-offstage], [inert]")),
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
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(rebind) : null;
    rebind();
    onCleanup(() => {
      syncTopOverlaysRef = undefined;
      resizeObserver?.disconnect();
      mo?.disconnect();
    });
  });

  return topOverlayInset;
}
