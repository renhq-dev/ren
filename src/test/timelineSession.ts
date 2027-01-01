import type { AgentTimelineItem } from "@ren/protocol/agent-types";
import { rowText } from "./builders";
import { fakeRoutedClient } from "./fakeDaemon";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, vi } from "vitest";
import type { Thread } from "../lib/daemon/domain";
import { isTurnActive } from "../lib/daemon/threads";
import type { DaemonConnState, RoutedRenDaemonClient } from "../lib/daemon/daemon";
import type {
  RawTimelinePageResult,
  TimelineItem,
  TimelineOptimisticStore,
  TimelinePageFetchOptions,
} from "../lib/timeline/timeline";
import {
  createTimelineSession,
  type TimelineSession,
  type TimelineSessionView,
} from "../lib/timeline/timelineSession";
import { cachedPage, type CachedTimeline } from "../lib/timeline/timelineCache";
import { createStageSwitch, type StageSwitch } from "../lib/timeline/stageSwitch";

export type FakeAgent = { status: string; updatedAt?: string };
export const EPOCH = "e1";
const DEFAULT_CONNECTION: DaemonConnState = "connected";

interface FakeSub {
  threadId: string;
  emit: (event: Record<string, unknown>, meta?: { seq?: number; seqStart?: number }) => void;
  ready: PromiseWithResolvers<void>;
  release: ReturnType<typeof vi.fn>;
}
interface FakeRequest {
  threadId: string;
  opts: TimelinePageFetchOptions;
  respond: (result: RawTimelinePageResult<FakeAgent>) => void;
  fail: (err: unknown) => void;
}

export const drain = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

export const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  vi.useRealTimers();
});

export function mount(
  initialThread: string,
  mountOptions: {
    anchor?: Pick<TimelineSessionView, "stick" | "write" | "isStuck" | "reset">;
    isWarm?: (items: readonly TimelineItem[], threadId: string) => boolean;
    isCachedReady?: (threadId: string, page: CachedTimeline) => boolean;
    beforeWrite?: () => void;
    measure?: (items: readonly TimelineItem[]) => Promise<void>;
    status?: (threadId: string | null) => Thread["status"] | null;
    connState?: () => DaemonConnState;
    hasBooted?: () => boolean;
    settled?: (threadId: string) => boolean;
    draftOpen?: (() => boolean) | undefined;
    sending?: ((threadId: string) => boolean) | undefined;
    optimistic?: TimelineOptimisticStore | undefined;
  } = {},
) {
  const subs: FakeSub[] = [];
  const requests: FakeRequest[] = [];
  const frames = new Map<number, () => void>();
  let frameId = 0;
  const statuses: string[] = [];
  const readyCalls: (string | null)[] = [];
  const clearStarting = vi.fn();
  const holdOffset = vi.fn((update: () => void) => update());
  const holdReadingAnchor = vi.fn((update: () => void) => update());
  const measured: TimelineItem[][] = [];
  const landed: string[][] = [];
  const landedFrom: string[] = [];
  const land = vi.fn();
  const grace = vi.fn();
  const write = vi.fn();
  const sync = vi.fn();
  const reset = vi.fn();
  let stuck = true;
  const reveals: boolean[] = [];

  const [primaryHost, setPrimaryHost] = createSignal({});
  const client = fakeRoutedClient({
    threads: {
      ref: (threadId: string) =>
        primaryHost() && {
          timeline: {
            subscribe: (handler: (ev: unknown) => void) => {
              const ready = Promise.withResolvers<void>();
              const release = vi.fn();
              subs.push({
                threadId,
                ready,
                release,
                emit: (event, meta = {}) => {
                  handler({
                    agentId: threadId,
                    event,
                    epoch: EPOCH,
                    timestamp: "2026-12-16T00:00:00.000Z",
                    ...meta,
                  });
                  flush();
                },
              });
              return Object.assign(() => release(), { ready: ready.promise });
            },
            refetch: (opts: TimelinePageFetchOptions) => {
              const result = Promise.withResolvers<RawTimelinePageResult<FakeAgent>>();
              requests.push({ threadId, opts, respond: result.resolve, fail: result.reject });
              return result.promise;
            },
          },
        },
    },
  });
  const [route, setRoute] = createSignal<RoutedRenDaemonClient | null>(client);

  const optimistic: TimelineOptimisticStore = mountOptions.optimistic ?? {
    messagesFor: (id: string) =>
      mountOptions.sending?.(id)
        ? [
            {
              id: "pending",
              item: { type: "user_message", key: "pending", text: "" },
              state: "sending",
            },
          ]
        : [],
    clearStarting,
  };
  const [threadId, setThreadId] = createSignal<string | null>(initialThread);
  const [refresh, setRefresh] = createSignal<{ threadId: string } | null>(null);
  const [clientEpoch, setClientEpoch] = createSignal(1);
  let session!: TimelineSession;
  let stage: StageSwitch | undefined;
  let unmount!: () => void;

  createRoot((dispose) => {
    unmount = dispose;
    disposers.push(unmount);
    const { settled, draftOpen } = mountOptions;
    if (settled) {
      stage = createStageSwitch({
        newThreadOpen: () => draftOpen?.() ?? false,
        selectedId: threadId,
        isPending: () => false,
        sentThreadId: () => null,
        hasBooted: mountOptions.hasBooted ?? (() => true),
        reachable: () => true,
        turnActive: () => isTurnActive(mountOptions.status?.(threadId())),
        settled: () => settled(threadId() ?? ""),
        ...(mountOptions.isCachedReady
          ? { isCachedReady: mountOptions.isCachedReady }
          : mountOptions.isWarm
            ? {
                isCachedReady: (id, page) => mountOptions.isWarm!(cachedPage(page).visible, id),
              }
            : {}),
      });
    }
    session = createTimelineSession({
      stage: stage?.gate,
      client: route,
      clientEpoch,
      threadId: () => (draftOpen?.() ? null : threadId()),
      creating: () => false,
      connState: () => mountOptions.connState?.() ?? DEFAULT_CONNECTION,
      threadStatus: () => mountOptions.status?.(threadId()) ?? null,
      refresh,
      optimistic: () => optimistic,
      onTurnStatusChange: (status) => statuses.push(status),
      onReadyChange: (id) => readyCalls.push(id),
      onLiveMessages: () => {},
      view: {
        ...(mountOptions.isWarm ? { isWarm: mountOptions.isWarm } : {}),
        ...(mountOptions.beforeWrite ? { beforeWrite: mountOptions.beforeWrite } : {}),
        measure: (batchItems) => {
          measured.push([...batchItems]);
          return mountOptions.measure ? mountOptions.measure(batchItems) : Promise.resolve();
        },
        requestFrame: (run) => {
          frames.set(++frameId, run);
          return frameId;
        },
        cancelFrame: (id) => frames.delete(id),
        reveal: (isCurrent, shown, arrive) => {
          reveals.push(arrive);
          frames.set(++frameId, () => {
            if (isCurrent()) shown();
          });
        },
        grace,
        stick: () => {
          stuck = true;
        },
        write,
        sync,
        isStuck: () => stuck,
        holdOffset,
        holdReadingAnchor,
        landLive: (_threadId, items, snapshot) => {
          landedFrom.push(snapshot ? "snapshot" : "live");
          landed.push(items.map((item) => [item.type, rowText(item)].join(":")));
          return land;
        },
        reset,
        ...mountOptions.anchor,
      },
    });
  });

  flush();
  const flushFrames = () => {
    while (frames.size > 0) {
      const [id, run] = frames.entries().next().value!;
      frames.delete(id);
      run();
      flush();
    }
  };
  const live = (seq: number, item: AgentTimelineItem, seqStart?: number) =>
    subs
      .at(-1)!
      .emit({ type: "timeline", item }, { seq, ...(seqStart !== undefined ? { seqStart } : {}) });
  const texts = () => session.items().map((item) => [item.seqStart, rowText(item)].join(":"));
  return {
    session,
    stage: stage!,
    client,
    setRoute: (next: RoutedRenDaemonClient | null) => {
      setRoute(next);
      flush();
    },
    subs,
    requests,
    statuses,
    readyCalls,
    clearStarting,
    holdOffset,
    holdReadingAnchor,
    measured,
    landed,
    landedFrom,
    land,
    grace,
    write,
    sync,
    reset,
    reveals,
    setStuck: (value: boolean) => {
      stuck = value;
    },
    isStuck: () => stuck,
    flushFrames,
    live,
    texts,
    setThreadId: (next: string | null) => {
      setThreadId(next);
      flush();
    },
    unmount,
    resync: () => {
      setRefresh({ threadId: threadId()! });
      flush();
    },
    reconnect: () => {
      setClientEpoch((n) => n + 1);
      flush();
    },
    relistHosts: () => setPrimaryHost({}),
  };
}
