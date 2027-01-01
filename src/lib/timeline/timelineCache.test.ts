import { afterEach, describe, expect, it } from "vitest";
import type { Thread } from "../daemon/domain";
import { toTimelineItem } from "./timeline";
import {
  cacheTimeline,
  MAX_CACHED_THREADS,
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
  cacheTimeline(
    threadId,
    {
      items: [item],
      olderCursor: null,
      hasOlder: false,
      expandedOlder: false,
      confirmedEpoch: EPOCH,
      confirmedMaxSeq: 1,
    },
    fresh,
  );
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
    const stale = (status: Thread["status"], updatedAt: string) => {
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
