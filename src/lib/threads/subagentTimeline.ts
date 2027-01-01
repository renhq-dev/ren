import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type {
  HarnessSubagentRow,
  HarnessSubagentTimelineEvent,
  RoutedRenDaemonClient,
} from "../daemon/daemon";
import type { HarnessSubagentSubscription } from "./harnessSubagents";
import { i18n } from "../i18n/runtime";
import {
  toTimelineItem,
  type RawTimelinePageResult,
  type TimelineCursor,
  type TimelineItem,
  type TimelinePageFetchOptions,
} from "../timeline/timeline";
import { fetchTimelineMessagePage, mapRawPageEntries } from "../timeline/timelinePaging";
import { mergeTimelineItem, reconcileTimelineItems } from "../timeline/timelineReconcile";
import {
  groupTimelineBlocks,
  reconcileTimelineBlocks,
  type TimelineBlock,
} from "../timeline/turns";

export const LIVE_REFRESH_MS = 400;

type FetchSubagentPage = (
  options: NonNullable<Parameters<RoutedRenDaemonClient["fetchProviderSubagentTimeline"]>[2]>,
) => ReturnType<RoutedRenDaemonClient["fetchProviderSubagentTimeline"]>;

type SubagentPage = Awaited<ReturnType<FetchSubagentPage>>;

export interface SubagentTimelineState {
  items: readonly TimelineItem[];
  loaded: boolean;
  error: string | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  olderFailed: boolean;
}

interface SubagentTimelineLoader {
  refresh: () => Promise<void>;
  scheduleRefresh: () => void;
  applyRow: (row: HarnessSubagentRow) => void;
  loadOlder: (commit?: (apply: () => void) => void) => Promise<void>;
  dispose: () => void;
}

export const INITIAL_SUBAGENT_TIMELINE: SubagentTimelineState = {
  items: [],
  loaded: false,
  error: null,
  hasOlder: false,
  loadingOlder: false,
  olderFailed: false,
};

function toRawPage(page: SubagentPage): RawTimelinePageResult {
  return {
    epoch: page.epoch,
    reset: page.reset,
    staleCursor: page.staleCursor,
    window: page.window,
    startCursor: page.startCursor ?? null,
    hasOlder: page.hasOlder,
    entries: page.rows.map((row) => ({
      item: row.item,
      timestamp: row.timestamp,
      seqStart: row.seqStart ?? row.seq,
      seqEnd: row.seqEnd ?? row.seq,
    })),
  };
}

function mergeSubagentItems(
  prev: readonly TimelineItem[],
  incoming: readonly TimelineItem[],
): TimelineItem[] {
  const byKey = new Map([...prev, ...incoming].map((item) => [item.key, item]));
  return [...byKey.values()].sort((a, b) => (a.seqStart ?? 0) - (b.seqStart ?? 0));
}

export interface SubagentStreamState {
  key: string | null;
  text: string;
  streaming: boolean;
}

export const INITIAL_SUBAGENT_STREAM: SubagentStreamState = {
  key: null,
  text: "",
  streaming: false,
};

export function trackSubagentStreamingKey(
  prev: SubagentStreamState,
  items: readonly TimelineItem[],
  status: string,
): SubagentStreamState {
  if (status !== "running") return INITIAL_SUBAGENT_STREAM;
  const last = items.at(-1);
  if (last?.type !== "assistant_message") return INITIAL_SUBAGENT_STREAM;
  const text = last.text;
  if (prev.key !== last.key) return { key: last.key, text, streaming: false };
  return { key: last.key, text, streaming: prev.streaming || text.length > prev.text.length };
}

export function settleSubagentItems(
  prev: readonly TimelineItem[],
  items: readonly TimelineItem[],
  status: string,
): readonly TimelineItem[] {
  if (status !== "completed" && status !== "failed" && status !== "canceled") return items;
  return reconcileTimelineItems(
    prev,
    items.map((item) =>
      item.type === "tool_call" && item.status === "running" ? { ...item, status } : item,
    ),
  );
}

export function groupSubagentBlocks<T extends readonly TimelineBlock[]>(
  prev: T,
  items: readonly TimelineItem[],
): T | TimelineBlock[] {
  const prevStepsKeys = new Map<string, string>();
  for (const block of prev) {
    if (block.kind === "steps" && block.items[0]) prevStepsKeys.set(block.items[0].key, block.key);
  }
  const next = groupTimelineBlocks(items).map((block) => {
    if (block.kind !== "steps") return block;
    const known = block.items.find((item) => prevStepsKeys.has(item.key));
    const prevKey = known ? prevStepsKeys.get(known.key) : undefined;
    return prevKey !== undefined ? { ...block, key: prevKey } : block;
  });
  return reconcileTimelineBlocks(prev, next);
}

function describeLoadError(loaded: boolean): string {
  return loaded
    ? i18n().t("threads.subagent.refreshFailed")
    : i18n().t("threads.subagent.loadFailed");
}

export function createSubagentTimelineLoader(options: {
  fetchPage: FetchSubagentPage;
  prepare?: ((items: readonly TimelineItem[]) => Promise<void>) | undefined;
  onChange: (state: SubagentTimelineState) => void;
}): SubagentTimelineLoader {
  let state = INITIAL_SUBAGENT_TIMELINE;
  let disposed = false;
  let epoch = "";
  let maxSeq = 0;
  let olderCursor: TimelineCursor | null = null;
  let queue = Promise.resolve();
  let pendingRefresh: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingRows: HarnessSubagentRow[] = [];

  const patch = (next: Partial<SubagentTimelineState>) => {
    if (disposed) return;
    state = { ...state, ...next };
    options.onChange(state);
  };

  const enqueue = (task: () => Promise<void>) =>
    (queue = queue.then(() => (disposed ? undefined : task())));

  const fetchRawPage = async ({ direction, cursor, limit }: TimelinePageFetchOptions) =>
    toRawPage(
      await options.fetchPage({ direction, ...(cursor !== undefined ? { cursor } : {}), limit }),
    );

  const loadTail = async () => {
    const page = await fetchTimelineMessagePage(fetchRawPage, {
      direction: "tail",
      shouldContinue: () => !disposed,
    });
    if (!page) return;
    await options.prepare?.(page.items);
    if (disposed) return;
    epoch = page.epoch;
    maxSeq = page.windowMaxSeq;
    olderCursor = page.hasOlder ? page.startCursor : null;
    patch({
      items: reconcileTimelineItems(state.items, page.items),
      loaded: true,
      error: null,
      hasOlder: olderCursor !== null,
      olderFailed: false,
    });
  };

  const loadChanges = async () => {
    const isDisposed = () => disposed;
    const page = await options.fetchPage({ direction: "after", cursor: { epoch, seq: maxSeq } });
    if (isDisposed()) return;
    if (page.reset || page.epoch !== epoch) {
      await loadTail();
      return;
    }
    const { items } = mapRawPageEntries(toRawPage(page).entries, epoch);
    const loadedFrom = olderCursor?.seq ?? 0;
    const visible = items.filter((item) => (item.seqStart ?? 0) >= loadedFrom);
    const nextItems = mergeSubagentItems(state.items, visible);
    await options.prepare?.(nextItems);
    if (isDisposed()) return;
    maxSeq = page.window.maxSeq;
    patch({ items: reconcileTimelineItems(state.items, nextItems), error: null });
  };

  const refresh = () =>
    (pendingRefresh ??= enqueue(async () => {
      pendingRefresh = null;
      clearTimeout(timer);
      timer = undefined;
      if (!state.loaded) patch({ error: null });
      try {
        await (state.loaded ? loadChanges() : loadTail());
      } catch {
        patch({ error: describeLoadError(state.loaded) });
      }
    }));

  const scheduleRefresh = () => {
    if (disposed) return;
    timer ??= setTimeout(() => void refresh(), LIVE_REFRESH_MS);
  };

  const applyPendingRows = async () => {
    const rows = pendingRows;
    pendingRows = [];
    if (!state.loaded) {
      scheduleRefresh();
      return;
    }
    const loadedFrom = olderCursor?.seq ?? 0;
    let items = state.items;
    let appliedSeq = maxSeq;
    for (const { item, timestamp, epoch: rowEpoch, seqStart, seq } of rows) {
      if (rowEpoch === epoch && seq <= appliedSeq) continue;
      const known = items.find((candidate) => candidate.seqStart === seqStart);
      const isReachable = known !== undefined || seqStart === seq || seqStart < loadedFrom;
      if (rowEpoch !== epoch || seq !== appliedSeq + 1 || !isReachable) {
        scheduleRefresh();
        break;
      }
      appliedSeq = seq;
      if (seqStart < loadedFrom || (known?.seqEnd ?? -1) >= seq) continue;
      items = mergeTimelineItem(
        items,
        toTimelineItem(item, `${epoch}:${seqStart}`, timestamp, { epoch, seqStart, seqEnd: seq }),
        false,
      );
    }
    if (items !== state.items) await options.prepare?.(items);
    if (disposed) return;
    maxSeq = appliedSeq;
    if (items !== state.items) patch({ items, error: null });
  };

  const applyRow = (row: HarnessSubagentRow) => {
    if (pendingRows.push(row) === 1) void enqueue(() => applyPendingRows().catch(scheduleRefresh));
  };

  const loadOlderPage = async (cursor: TimelineCursor, commit: (apply: () => void) => void) => {
    const isDisposed = () => disposed;
    const page = await fetchTimelineMessagePage(fetchRawPage, {
      direction: "before",
      cursor,
      shouldContinue: () => !isDisposed(),
    });
    if (!page || isDisposed()) return;
    if (page.reset) {
      await loadTail();
      return;
    }
    const nextItems = mergeSubagentItems(state.items, page.items);
    await options.prepare?.(nextItems);
    if (isDisposed()) return;
    olderCursor = page.hasOlder ? page.startCursor : null;
    commit(() =>
      patch({
        items: reconcileTimelineItems(state.items, nextItems),
        hasOlder: olderCursor !== null,
      }),
    );
  };

  const loadOlder = async (commit: (apply: () => void) => void = (apply) => apply()) => {
    if (disposed || !olderCursor || state.loadingOlder) return;
    patch({ loadingOlder: true, olderFailed: false });
    await enqueue(async () => {
      try {
        if (olderCursor) await loadOlderPage(olderCursor, commit);
      } catch {
        patch({ olderFailed: true });
      }
    });
    patch({ loadingOlder: false });
  };

  return {
    refresh,
    scheduleRefresh,
    applyRow,
    loadOlder,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

export interface SubagentTimeline {
  state: Accessor<SubagentTimelineState>;
  refresh: () => void;
  loadOlder: SubagentTimelineLoader["loadOlder"];
}

export function createSubagentTimeline(options: {
  client: Accessor<Pick<RoutedRenDaemonClient, "fetchProviderSubagentTimeline"> | null>;
  subscription: Accessor<HarnessSubagentSubscription>;
  recover: () => void;
  parentThreadId: Accessor<string>;
  subagentId: Accessor<string | null>;
  onTimeline: (handler: (event: HarnessSubagentTimelineEvent) => void) => () => void;
  prepare?: (items: readonly TimelineItem[]) => Promise<void>;
}): Accessor<SubagentTimeline | null> {
  const parentThreadId = createMemo(options.parentThreadId);
  const subagentId = createMemo(options.subagentId);
  const [timeline, setTimeline] = createSignal<SubagentTimeline | null>(null);
  const [loaderState, setLoaderState] =
    createSignal<SubagentTimelineState>(INITIAL_SUBAGENT_TIMELINE);
  const [activeLoader, setActiveLoader] = createSignal<SubagentTimelineLoader | null>(null);
  let hadOpenSubagent = false;

  const liveState = createMemo<SubagentTimelineState>(() => {
    const current = loaderState();
    return options.subscription() === "failed"
      ? { ...current, error: describeLoadError(current.loaded) }
      : current;
  });

  createEffect(
    () => [parentThreadId(), subagentId()] as const,
    ([threadId, id]) => {
      if (!id) {
        setActiveLoader(null);
        setLoaderState(INITIAL_SUBAGENT_TIMELINE);
        if (!hadOpenSubagent) setTimeline(null);
        hadOpenSubagent = false;
        return undefined;
      }
      hadOpenSubagent = true;

      let currentLoader: SubagentTimelineLoader | null = createSubagentTimelineLoader({
        fetchPage: async (request) => {
          const client = options.client();
          if (!client) throw new Error(i18n().t("errors.common.notConnected"));
          return client.fetchProviderSubagentTimeline(threadId, id, request);
        },
        prepare: options.prepare,
        onChange: setLoaderState,
      });
      const loader = currentLoader;
      const unsubscribe = options.onTimeline(
        ({ parentAgentId, subagentId: eventSubagentId, row }) => {
          if (parentAgentId !== threadId || eventSubagentId !== id) return;
          if (row) loader.applyRow(row);
          else loader.scheduleRefresh();
        },
      );

      let frozen: SubagentTimelineState | null = null;
      const handle: SubagentTimeline = {
        state: () => frozen ?? liveState(),
        refresh: () => {
          if (!currentLoader) return;
          if (options.subscription() === "failed") options.recover();
          else void currentLoader.refresh();
        },
        loadOlder: async (commit) => {
          if (!currentLoader) return;
          await currentLoader.loadOlder(commit);
        },
      };

      setLoaderState(INITIAL_SUBAGENT_TIMELINE);
      setActiveLoader(loader);
      setTimeline(handle);

      return () => {
        frozen = untrack(liveState);
        currentLoader = null;
        loader.dispose();
        unsubscribe();
      };
    },
  );

  createEffect(
    () => {
      const loader = activeLoader();
      return loader && options.subscription() === "ready" ? loader : null;
    },
    (loader) => {
      if (loader) void loader.refresh();
    },
  );

  return timeline;
}
