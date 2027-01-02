import {
  createDeferred,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
import { containsAcrossShadows } from "../interaction/dialog";
import { focusablesInScope } from "../interaction/focusHandoff";
import { observeSize } from "../motion/observeSize";
import {
  bindBottomAnchor,
  createArrivalMark,
  distanceFromBottom,
  JUMP_PILL_DISTANCE_PX,
  opensPrompt,
  showsJumpPill,
  type BottomAnchor,
} from "../motion/scrollAnchor";
import { prefersReducedMotion } from "../platform/media";
import { timelineAtBottom, type TimelineItem, type TimelineOptimisticStore } from "./timeline";
import { collectConfirmedMessageIds, findMatchedOptimisticIds } from "./timelineReconcile";
import type { TimelineSession } from "./timelineSession";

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
  const pending = optimistic.messagesFor(threadId);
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
  const visibleThreadId = createMemo(() =>
    options.columnVisible() ? options.renderedThreadId() : null,
  );
  const shownThreadId = createDeferred<string | null>(
    () => {
      const id = visibleThreadId();
      return id ? Promise.resolve(id) : null;
    },
    { loadingValue: null },
  );

  const handoffThreadId = createMemo<string | null>((previous = null) => {
    const id = options.renderedThreadId();
    if (options.handoff() && id) return id;
    return id === previous && options.working() ? id : null;
  });

  return () => {
    const id = options.renderedThreadId();
    if (
      options.handoff() ||
      (handoffThreadId() !== null && handoffThreadId() === id) ||
      options.switching() ||
      options.hydratingSnapshot() ||
      options.replyHandoff() ||
      !id ||
      shownThreadId() !== id
    ) {
      return null;
    }
    return "materialize" as const;
  };
}

const isMainScope = (el: HTMLElement) => el.tagName === "MAIN";

function isExcludedTopOverlay(el: HTMLElement, scope: HTMLElement): boolean {
  const boundary = isMainScope(scope) ? scope : scope.parentElement;
  for (let cur: HTMLElement | null = el; cur && cur !== boundary; cur = cur.parentElement) {
    if (cur.hasAttribute("inert") || cur.hasAttribute("data-offstage")) return true;
  }
  return false;
}

function topOverlays(scope: HTMLElement): HTMLElement[] {
  const scoped = Array.from(scope.querySelectorAll<HTMLElement>("[data-floating-notice]")).filter(
    (el) => !isExcludedTopOverlay(el, scope),
  );
  if (!isMainScope(scope)) return scoped;
  const doc = scope.ownerDocument;
  const globalRoot =
    typeof (doc as { querySelector?: unknown }).querySelector === "function"
      ? doc.querySelector<HTMLElement>("[data-global-notices]")
      : null;
  if (!globalRoot) return scoped;
  const globalNotices = Array.from(
    globalRoot.querySelectorAll<HTMLElement>("[data-floating-notice]"),
  ).filter((el) => !el.closest("[data-transient-notice]") && !isExcludedTopOverlay(el, globalRoot));
  return [...scoped, ...globalNotices];
}

export function createTopOverlayStack() {
  const [height, setHeight] = createSignal(0);
  const heights = new Map<HTMLElement, number>();
  const sync = () => setHeight(Math.max(0, ...heights.values()));

  const createObserver = (visible: Accessor<boolean>) => {
    const [element, setElement] = createSignal<HTMLElement>();
    createEffect(
      () => (visible() ? element() : undefined),
      (el) => {
        if (!el) return undefined;
        const stopResize = observeSize(
          [el],
          ([entry] = []) => {
            const size = entry?.borderBoxSize[0];
            if (!size) return;
            heights.set(el, Math.ceil(size.blockSize));
            sync();
          },
          { box: "border-box", immediate: false },
        );
        return () => {
          stopResize();
          heights.delete(el);
          sync();
        };
      },
    );
    return (el: HTMLElement) => {
      setElement(el);
    };
  };
  return { height, createObserver };
}

const REPLY_TOP_GAP_PX = 16;
const REPLY_JUMP_HYSTERESIS_PX = 8;
const LATEST_JUMP_HYSTERESIS_PX = 32;

export function createReplyClearance(
  replyKey: Accessor<string | null>,
  searchOpen: Accessor<boolean>,
  scrollEl: Accessor<HTMLElement | undefined>,
  columnEl: Accessor<HTMLElement | undefined>,
  clearanceEl: Accessor<HTMLElement | undefined>,
  replyTop: () => number | null,
) {
  const [reserved, setReserved] = createSignal(false);
  createEffect(
    () => [replyKey(), searchOpen()] as const,
    ([key]) => {
      if (!key) {
        setReserved(false);
        return undefined;
      }
      const scroll = scrollEl();
      const column = columnEl();
      const clearance = clearanceEl();
      if (!scroll || !column || !clearance) return undefined;
      return observeSize([scroll, column, clearance], () => {
        const top = replyTop();
        const baseBottom = clearance.offsetTop + clearance.offsetHeight;
        setReserved(
          top !== null &&
            baseBottom - scroll.clientHeight - top > REPLY_TOP_GAP_PX + REPLY_JUMP_HYSTERESIS_PX,
        );
      });
    },
  );
  return reserved;
}

type JumpTarget = "reply" | "latest" | null;

export function resolveTimelineJumpTarget(
  previous: JumpTarget,
  distance: number,
  pill: boolean,
  clipped: number,
): JumpTarget {
  if (
    pill ||
    (previous === "latest" && distance > JUMP_PILL_DISTANCE_PX - LATEST_JUMP_HYSTERESIS_PX)
  )
    return "latest";
  const threshold = previous === "reply" ? 0 : REPLY_JUMP_HYSTERESIS_PX;
  return clipped > threshold ? "reply" : null;
}

export function createTimelineAnchor(options: {
  scrollEl: Accessor<HTMLDivElement | undefined>;
  columnEl: Accessor<HTMLDivElement | undefined>;
  replyKey: Accessor<string | null>;
  ready: Accessor<boolean>;
  isKeyBlocked: (event: KeyboardEvent, scrollEl: HTMLElement) => boolean;
}) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  const [atLatest, setAtLatest] = createSignal(true);
  const [jumpTarget, setJumpTarget] = createSignal<JumpTarget>(null);
  let padding: number | null = null;
  const replyRowTop = () => {
    const key = untrack(options.replyKey);
    const column = options.columnEl();
    if (!key || !column) return null;
    let row = column.lastElementChild;
    while (row && row.getAttribute("data-timeline-key") !== key) row = row.previousElementSibling;
    if (!(row instanceof HTMLElement)) return null;
    return row.offsetTop + (row.offsetParent === column ? column.offsetTop : 0);
  };
  const replyTop = () => {
    const scroll = options.scrollEl();
    const column = options.columnEl();
    if (!scroll || !column) return null;
    padding = Number.parseFloat(getComputedStyle(scroll).scrollPaddingTop) || column.offsetTop;
    const rowTop = replyRowTop();
    return rowTop === null ? null : rowTop - padding;
  };
  const replyOffset = () => {
    if (padding === null) return replyTop();
    const rowTop = replyRowTop();
    return rowTop === null ? null : rowTop - padding;
  };
  const replyLayoutTop = () => {
    const scroll = options.scrollEl();
    const column = options.columnEl();
    if (!scroll || !column) return null;
    const layoutPadding =
      Number.parseFloat(getComputedStyle(scroll).paddingTop) || column.offsetTop;
    const rowTop = replyRowTop();
    return rowTop === null ? null : rowTop - layoutPadding;
  };
  const refreshReplyTarget = () => {
    const top = replyTop();
    const scroll = options.scrollEl();
    if (!scroll || !untrack(options.ready) || untrack(jumpTarget) === "latest") return;
    const distance = distanceFromBottom(scroll);
    if (distance > JUMP_PILL_DISTANCE_PX) return;
    const clipped = top === null ? 0 : scroll.scrollTop - top - REPLY_TOP_GAP_PX;
    setJumpTarget((previous) =>
      resolveTimelineJumpTarget(
        previous,
        distance,
        showsJumpPill(untrack(stickToBottom), distance),
        clipped,
      ),
    );
  };
  let anchor: BottomAnchor | null = null;
  let disposed = false;
  const ensureAnchor = (): BottomAnchor | null => {
    if (anchor || disposed) return anchor;
    const scrollEl = options.scrollEl();
    const contentEl = options.columnEl();
    if (!scrollEl || !contentEl) return null;
    anchor = bindBottomAnchor({
      scrollEl,
      contentEl,
      isEnabled: options.ready,
      isKeyBlocked: options.isKeyBlocked,
      onChange: (stuck, distance, pill) => {
        setStickToBottom(stuck);
        setAtLatest(stuck);
        const top = distance <= JUMP_PILL_DISTANCE_PX ? replyOffset() : null;
        const scroll = options.scrollEl();
        const clipped = top === null || !scroll ? 0 : scroll.scrollTop - top - REPLY_TOP_GAP_PX;
        setJumpTarget((previous) => resolveTimelineJumpTarget(previous, distance, pill, clipped));
      },
    });
    return anchor;
  };
  onSettled(() => {
    ensureAnchor();
  });
  onCleanup(() => {
    disposed = true;
    anchor?.dispose();
  });
  const reset = () => {
    padding = null;
    anchor?.reset();
    setJumpTarget(null);
  };
  return {
    stickToBottom,
    atLatest,
    jumpTarget,
    replyTop,
    replyLayoutTop,
    refreshReplyTarget,
    reset,
    anchor: ensureAnchor,
  };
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
}): Accessor<boolean> {
  const { session, anchor, threadArrival } = options;
  const promptArrival = createArrivalMark();
  createEffect(
    () => ({ threadId: options.threadId(), open: options.promptOpen() }),
    (next, prev) => {
      if (prev && opensPrompt(prev, next)) promptArrival.mark();
    },
  );

  createEffect(options.bottomInset, (next, prev) => {
    if (prev === undefined) return;
    if (!untrack(session.ready)) {
      anchor.grace();
      return;
    }
    if (promptArrival.take()) {
      anchor.grace();
      anchor.arrive(!prefersReducedMotion());
    } else if (next > prev) anchor.sync();
    else {
      anchor.grace();
      anchor.sync();
    }
  });

  let handledSeq = 0;
  createEffect(
    () => ({
      id: options.threadId(),
      last: options.optimistic()?.lastSend(),
      creating: options.creating(),
    }),
    ({ id, last, creating }, previous) => {
      const sameThread = id === previous?.id;
      if (!id || !last || last.threadId !== id || last.seq <= handledSeq) return;
      handledSeq = last.seq;
      if (!sameThread && !creating) return;
      threadArrival.cancel();
      const message = untrack(() => options.optimistic()?.messagesFor(id) ?? []).at(-1);
      queueMicrotask(() => {
        if (!session.prepareForSentTurn(id) || !message) return;
        anchor.glide(!prefersReducedMotion());
      });
    },
  );

  createEffect(session.ready, (ready) => {
    if (!ready) threadArrival.cancel();
  });

  return createMemo(() =>
    timelineAtBottom({
      ready: session.ready(),
      failed: session.loadError() !== null,
      recovering: session.behind(),
      searching: options.searchOpen(),
      atLatest: options.atLatest(),
    }),
  );
}

export function bindTimelineSwitchFocusGuard(options: {
  switching: Accessor<boolean>;
  scrollEl: () => HTMLElement | undefined;
  columnEl: () => HTMLElement | undefined;
}): void {
  createEffect(options.switching, (isSwitching) => {
    if (!isSwitching) return undefined;
    const scroll = options.scrollEl();
    const column = options.columnEl();
    if (!scroll || !column) return undefined;
    const doc = column.ownerDocument;
    const controller = new AbortController();
    const { signal } = controller;

    const inColumn = (node: Node | null | undefined) => containsAcrossShadows(column, node);
    const hostInDoc = (node: Node): Node => {
      let current: Node = node;
      for (;;) {
        const root = current.getRootNode();
        if (root === doc || !("host" in root) || !(root.host instanceof Node)) return current;
        current = root.host;
      }
    };
    const deepActive = (): Element | null => {
      let current = doc.activeElement;
      while (current?.shadowRoot?.activeElement) current = current.shadowRoot.activeElement;
      return current;
    };
    const getStops = () => focusablesInScope(doc.body).filter((el) => !inColumn(el));
    const focusAfterColumn = (stops = getStops()) => {
      const scrollIdx = stops.indexOf(scroll);
      const next =
        scrollIdx >= 0
          ? (stops[scrollIdx + 1] ?? stops[0])
          : (stops.find(
              (el) =>
                el !== scroll &&
                Boolean(
                  column.compareDocumentPosition(hostInDoc(el)) & Node.DOCUMENT_POSITION_FOLLOWING,
                ),
            ) ?? stops.find((el) => el !== scroll));
      if (next && next !== scroll) next.focus({ preventScroll: true });
      else scroll.focus({ preventScroll: true });
    };
    const focusBeforeColumn = (stops = getStops()) => {
      if (stops.includes(scroll)) {
        scroll.focus({ preventScroll: true });
        return;
      }
      const prev = stops.findLast((el) =>
        Boolean(column.compareDocumentPosition(hostInDoc(el)) & Node.DOCUMENT_POSITION_PRECEDING),
      );
      (prev ?? scroll).focus({ preventScroll: true });
    };

    const current = deepActive();
    if (inColumn(current)) {
      scroll.focus({ preventScroll: true });
    }

    doc.addEventListener(
      "keydown",
      (e) => {
        if (e.defaultPrevented || e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
        const active = deepActive();
        if (!active) return;
        if (!e.shiftKey) {
          if (active === scroll || inColumn(active)) {
            e.preventDefault();
            focusAfterColumn();
          }
          return;
        }
        if (inColumn(active)) {
          e.preventDefault();
          focusBeforeColumn();
          return;
        }
        const stops = getStops();
        const index = active instanceof HTMLElement ? stops.indexOf(active) : -1;
        if (index < 0) return;
        const prevStop = index > 0 ? stops[index - 1] : stops.at(-1);
        if (prevStop === scroll) {
          e.preventDefault();
          focusBeforeColumn(stops);
        }
      },
      { capture: true, signal },
    );

    column.addEventListener(
      "focusin",
      (e) => {
        const from = e.relatedTarget;
        const cameFromBefore =
          from instanceof Node &&
          !inColumn(from) &&
          (from === scroll ||
            Boolean(
              column.compareDocumentPosition(hostInDoc(from)) & Node.DOCUMENT_POSITION_PRECEDING,
            ));
        if (cameFromBefore) focusAfterColumn();
        else focusBeforeColumn();
      },
      { capture: true, signal },
    );

    column.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true, signal },
    );

    column.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true, signal },
    );

    return () => controller.abort();
  });
}

export function bindTimelineSearchEffects(options: {
  state: Accessor<unknown>;
  open: Accessor<boolean>;
  blocks: Accessor<unknown>;
  historyVersion: Accessor<string>;
  threadId: Accessor<string | null>;
  columnEl: () => HTMLElement | undefined;
  repaintMs: number;
  paint: () => void;
  invalidatePaint: () => void;
  onScheduleRepaint?: () => void;
  onSuspend: () => void;
  onResume: () => void;
  onRefresh: () => void;
  onReset: () => void;
  onCleanup?: () => void;
}): void {
  let repaintTimer = 0;
  const scheduleRepaint = () => {
    options.onScheduleRepaint?.();
    repaintTimer ||= window.setTimeout(() => {
      repaintTimer = 0;
      options.invalidatePaint();
      untrack(options.paint);
    }, options.repaintMs);
  };

  createEffect(() => [options.state(), options.open()] as const, options.paint);
  createEffect(
    () => (options.open() ? { blocks: options.blocks() } : null),
    (next, previous) => {
      if (next && previous) scheduleRepaint();
    },
  );
  createEffect(options.open, (open) => {
    if (!open) {
      options.onSuspend();
      return undefined;
    }
    options.onResume();
    const column = options.columnEl();
    if (!column) return undefined;
    const observer = new MutationObserver((records) => {
      const inText = records.some(({ target }) => {
        const el = target instanceof Element ? target : target.parentElement;
        return el?.closest("[data-search-text]");
      });
      if (inText) scheduleRepaint();
    });
    observer.observe(column, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(repaintTimer);
      repaintTimer = 0;
    };
  });
  createEffect(options.historyVersion, options.onRefresh, { defer: true });
  createEffect(options.threadId, options.onReset, { defer: true });
  onSettled(() => options.onCleanup);
}

export function measureTopOverlaysBottom(
  scrollEl: HTMLElement,
  options?: {
    barEl?: HTMLElement | undefined;
    exclude?: HTMLElement | undefined;
    scrollRect?: DOMRect;
  },
): number {
  const scrollRect = options?.scrollRect ?? scrollEl.getBoundingClientRect();
  let covered = scrollRect.top;
  const { barEl, exclude } = options ?? {};
  if (barEl && barEl !== exclude) {
    const barRect = barEl.getBoundingClientRect();
    if (barRect.height > 0) covered = Math.max(covered, barRect.bottom);
  }
  const scope = scrollEl.closest("main") ?? scrollEl.parentElement;
  if (!scope) return covered;
  for (const el of topOverlays(scope)) {
    if (el === exclude || exclude?.contains(el)) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (
      rect.height > 0 &&
      rect.bottom > covered &&
      (scrollRect.height <= 0 || rect.top < scrollRect.bottom)
    ) {
      covered = Math.max(covered, rect.bottom);
    }
  }
  return covered;
}
