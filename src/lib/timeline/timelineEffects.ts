import {
  createEffect,
  createMemo,
  createSignal,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
import {
  bindBottomAnchor,
  createArrivalMark,
  opensPrompt,
  type BottomAnchor,
} from "../motion/scrollAnchor";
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
  createEffect(
    () => ({ id: options.renderedThreadId(), visible: options.columnVisible() }),
    ({ id, visible }) => {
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
    },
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

  const createObserver = (visible: Accessor<boolean>) => {
    const [element, setElement] = createSignal<HTMLElement>();
    createEffect(
      () => (visible() ? element() : undefined),
      (el) => {
        if (!el) return undefined;
        const resize = new ResizeObserver(([entry]) => {
          const size = entry?.borderBoxSize[0];
          if (!size) return;
          heights.set(el, Math.ceil(size.blockSize));
          sync();
        });
        resize.observe(el, { box: "border-box" });
        return () => {
          resize.disconnect();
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

export function createTimelineAnchor(options: {
  scrollEl: Accessor<HTMLDivElement>;
  columnEl: Accessor<HTMLDivElement>;
  ready: Accessor<boolean>;
  isKeyBlocked: (event: KeyboardEvent, scrollEl: HTMLElement) => boolean;
}) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  const [atLatest, setAtLatest] = createSignal(true);
  const [showJumpBtn, setShowJumpBtn] = createSignal(false);
  let anchor!: BottomAnchor;
  createEffect(
    () => undefined,
    () => {
      anchor = bindBottomAnchor({
        scrollEl: options.scrollEl(),
        contentEl: options.columnEl(),
        isEnabled: options.ready,
        isKeyBlocked: options.isKeyBlocked,
        onChange: (stuck, _distance, pill) => {
          setStickToBottom(stuck);
          setAtLatest(anchor.atLatest());
          setShowJumpBtn(pill);
        },
      });
      return () => anchor.dispose();
    },
  );
  return { stickToBottom, atLatest, showJumpBtn, anchor: () => anchor };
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
      anchor.grace(450);
      queueMicrotask(() => {
        if (!session.prepareForSentTurn(id) || !message) return;
        anchor.glide(!prefersReducedMotion());
      });
    },
  );

  createEffect(session.ready, (ready) => {
    if (!ready) threadArrival.cancel();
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
  createEffect(atBottom, (bottom) => {
    options.onAtBottomChange(bottom);
  });
  onSettled(() => () => options.onAtBottomChange(false));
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
    const observer = new MutationObserver((records) => {
      const inText = records.some(({ target }) => {
        const el = target instanceof Element ? target : target.parentElement;
        return el?.closest("[data-search-text]");
      });
      if (inText) scheduleRepaint();
    });
    observer.observe(options.columnEl(), { childList: true, characterData: true, subtree: true });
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
