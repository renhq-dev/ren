import { fakeRoutedClient } from "../../test/fakeDaemon";
import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState } from "../daemon/daemon";
import {
  toTimelineItem,
  type RawTimelinePageResult,
  type TimelinePageFetchOptions,
} from "./timeline";
import { makeTimelineEntry, makeTimelinePage } from "../../test/builders";
import {
  cacheTimeline,
  createCachedTimelineWarmer,
  MAX_CACHED_THREADS,
  primeCachedTimeline,
  readCachedTimeline,
  reconcileCachedTimelines,
  releaseThreadSession,
  retainThreadSession,
  setCachedBehind,
  stampCachedTimeline,
  touchCachedTimeline,
} from "./timelineCache";

const EPOCH = "e1";
const EARLIER = "2026-12-16T00:00:00.000Z";
const LATER = "2026-12-16T00:01:00.000Z";
let threadCounter = 0;
const nextThread = () => `cached-${++threadCounter}`;
const message = (seq: number, text: string) => ({
  type: "assistant_message" as const,
  text,
  messageId: `m${seq}`,
});

function seed(threadId = nextThread(), fresh = true) {
  const item = toTimelineItem(message(1, "partial"), `${EPOCH}:1`, undefined, {
    epoch: EPOCH,
    seqStart: 1,
    seqEnd: 1,
  });
  cacheTimeline(threadId, [item], null, false, false, EPOCH, 1, fresh);
  stampCachedTimeline(threadId, EARLIER);
  return threadId;
}
const fill = (count: number) => Array.from({ length: count }, () => seed());

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length) disposers.pop()!();
});

describe("cached timelines", () => {
  it("evicts the least recently used thread, but never one that is open", () => {
    const open = seed();
    const session = { live: false };
    retainThreadSession(open, session);
    disposers.push(() => releaseThreadSession(open, session));
    const touched = seed();
    const oldest = seed();
    fill(MAX_CACHED_THREADS - 3);
    touchCachedTimeline(touched, readCachedTimeline(touched)!);
    seed();
    expect([open, touched, oldest].map((id) => readCachedTimeline(id) !== undefined)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("keeps a thread marked as behind while it is cached again and touched, until it catches up or is evicted", () => {
    const cleared = seed();
    const evicted = seed();
    for (const id of [cleared, evicted]) setCachedBehind(id, true);
    seed(cleared);
    touchCachedTimeline(evicted, readCachedTimeline(evicted)!);
    expect([cleared, evicted].map((id) => readCachedTimeline(id)?.behind)).toEqual([true, true]);

    setCachedBehind(cleared, false);
    expect(readCachedTimeline(cleared)?.behind).toBe(false);
    fill(MAX_CACHED_THREADS);
    expect(readCachedTimeline(seed(evicted))?.behind).toBe(false);
  });

  it("marks a thread stale when it moved on or is running, and fresh again when it is unchanged", () => {
    const thread = seed();
    const stale = (status: RenAgent["status"], updatedAt: string) => {
      reconcileCachedTimelines([{ id: thread, status, updatedAt }]);
      return readCachedTimeline(thread)!.stale;
    };
    expect(stale("idle", EARLIER)).toBe(false);
    expect(stale("idle", LATER)).toBe(true);
    expect(stale("idle", EARLIER)).toBe(false);
    expect(stale("running", EARLIER)).toBe(true);
  });

  it("leaves a thread fresh while a live session has it open", () => {
    const thread = seed();
    const session = { live: true };
    retainThreadSession(thread, session);
    disposers.push(() => releaseThreadSession(thread, session));
    reconcileCachedTimelines([{ id: thread, status: "idle", updatedAt: LATER }]);
    expect(readCachedTimeline(thread)!.stale).toBe(false);
  });
});

describe("cached timeline warmer", () => {
  type Threads = { id: string; status: RenAgent["status"] }[];

  function mountWarmer(initial: Threads) {
    const refetch = vi.fn(
      async (_threadId: string, _opts: TimelinePageFetchOptions): Promise<RawTimelinePageResult> =>
        makeTimelinePage(
          [1, 2].map((seq) => makeTimelineEntry(seq, message(seq, `final ${seq}`))),
          {
            startCursor: { epoch: EPOCH, seq: 1 },
          },
        ),
    );
    const client = fakeRoutedClient({
      agents: {
        ref: (id: string) => ({
          timeline: { refetch: (opts: TimelinePageFetchOptions) => refetch(id, opts) },
        }),
      },
    });
    const [threads, setThreads] = createSignal(initial);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    createRoot((dispose) => {
      disposers.push(dispose);
      createCachedTimelineWarmer({ threads, clientFor: () => client, connState });
    });
    return { refetch, setThreads, setConnState };
  }

  it("refetches a closed thread when its turn ends, and skips an open one", async () => {
    const closed = seed();
    const open = seed();
    const session = { live: false };
    retainThreadSession(open, session);
    disposers.push(() => releaseThreadSession(open, session));
    const { refetch, setThreads } = mountWarmer(
      [closed, open].map((id) => ({ id, status: "running" })),
    );
    expect([refetch.mock.calls.length, readCachedTimeline(closed)!.stale]).toEqual([0, true]);

    setThreads([closed, open].map((id) => ({ id, status: "idle" })));
    await vi.waitFor(() =>
      expect(readCachedTimeline(closed)).toMatchObject({ stale: false, confirmedMaxSeq: 2 }),
    );
    expect(readCachedTimeline(closed)!.items.map((item) => item.text)).toEqual([
      "final 1",
      "final 2",
    ]);
    expect(refetch.mock.calls.map(([id]) => id)).toEqual([closed]);
  });

  it("marks every cached thread stale when the connection drops", () => {
    const { setConnState } = mountWarmer([]);
    const thread = seed();
    setConnState("reconnecting");
    expect(readCachedTimeline(thread)!.stale).toBe(true);
  });

  it("primes a cold or stale thread into cache, skips active sessions, and ignores errors", async () => {
    const cold = nextThread();
    const open = nextThread();
    const staleId = seed(nextThread(), true);
    reconcileCachedTimelines([{ id: staleId, status: "idle", updatedAt: LATER }]);
    const session = { live: false };
    retainThreadSession(open, session);
    disposers.push(() => releaseThreadSession(open, session));

    const refetch = vi.fn(async (_id: string): Promise<RawTimelinePageResult> =>
      makeTimelinePage(
        [1, 2].map((seq) => makeTimelineEntry(seq, message(seq, `primed ${seq}`))),
        {
          startCursor: { epoch: EPOCH, seq: 1 },
          agent: { updatedAt: LATER },
        },
      ),
    );
    const client = fakeRoutedClient({
      agents: { ref: (id: string) => ({ timeline: { refetch: () => refetch(id) } }) },
    });

    await primeCachedTimeline(client, cold, EARLIER);
    expect(readCachedTimeline(cold)).toMatchObject({
      stale: false,
      confirmedMaxSeq: 2,
      updatedAt: LATER,
    });
    expect(readCachedTimeline(cold)!.items.map((item) => item.text)).toEqual([
      "primed 1",
      "primed 2",
    ]);

    await primeCachedTimeline(client, cold, EARLIER);
    await primeCachedTimeline(client, open, EARLIER);
    expect(readCachedTimeline(open)).toBeUndefined();
    expect(refetch).toHaveBeenCalledTimes(1);

    await primeCachedTimeline(client, staleId, EARLIER);
    expect(readCachedTimeline(staleId)).toMatchObject({ stale: false, confirmedMaxSeq: 2 });
    expect(refetch).toHaveBeenCalledTimes(2);

    refetch.mockRejectedValueOnce(new Error("boom"));
    const failing = nextThread();
    await expect(primeCachedTimeline(client, failing, EARLIER)).resolves.toBeUndefined();
    expect(readCachedTimeline(failing)).toBeUndefined();

    refetch.mockResolvedValueOnce(
      makeTimelinePage([makeTimelineEntry(2, message(2, "tail"))], {
        startCursor: { epoch: EPOCH, seq: 2 },
        hasOlder: true,
      }),
    );
    refetch.mockResolvedValueOnce(makeTimelinePage([], { staleCursor: true }));
    const staleCursor = nextThread();
    await primeCachedTimeline(client, staleCursor, EARLIER);
    expect(readCachedTimeline(staleCursor)).toBeUndefined();
  });
});
