import { flush as flushSync, createEffect, createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";

import { createTimelineStatusArrival } from "./timelineEffects";
import { computeTimelineTail, createTimelinePhase } from "./timelineState";

describe("timelineState", () => {
  it("holds the ready thread through a switch and a stream error until it is cleared", () => {
    const { phase, dispose } = createRoot((dispose) => ({ phase: createTimelinePhase(), dispose }));
    const read = () => {
      flushSync();
      return [phase.renderedThreadId(), phase.loading(), phase.ready(), phase.loadError()];
    };
    phase.startLeaving();
    phase.resume();
    phase.stopLoading();
    phase.setError("boom");
    expect(read()).toEqual([null, false, false, null]);
    expect(phase.leaving()).toBe(false);

    phase.startLoading("t1");
    expect(read()).toEqual(["t1", true, false, null]);
    phase.stopLoading();
    expect(read()).toEqual(["t1", false, false, null]);
    phase.markReady("t1");
    expect(read()).toEqual(["t1", false, true, null]);
    phase.markReady("t1");
    phase.startSwitching();
    expect(read()).toEqual(["t1", false, true, null]);
    expect([phase.switching(), phase.leaving()]).toEqual([true, false]);
    phase.startLeaving();
    flushSync();
    expect([phase.switching(), phase.leaving()]).toEqual([true, true]);
    phase.startSwitching();
    flushSync();
    expect([phase.switching(), phase.leaving()]).toEqual([true, true]);
    phase.resume();
    expect(read()).toEqual(["t1", false, true, null]);
    expect([phase.switching(), phase.leaving()]).toEqual([false, false]);

    phase.setError("Lost stream");
    expect(read()).toEqual(["t1", false, true, "Lost stream"]);
    phase.setError(null);
    expect(read()).toEqual(["t1", false, true, null]);
    phase.show(null, null);
    expect(read()).toEqual([null, false, false, null]);
    dispose();
  });

  it("tracks shownThreadId and handoffThreadId reactively in createTimelineStatusArrival", async () => {
    const [renderedThreadId, setRenderedThreadId] = createSignal<string | null>("t1");
    const [columnVisible, setColumnVisible] = createSignal(true);
    const [handoff, setHandoff] = createSignal(false);
    const [working, setWorking] = createSignal(false);
    const seen: Array<"materialize" | null> = [];
    const dispose = createRoot((d) => {
      const arrival = createTimelineStatusArrival({
        renderedThreadId,
        columnVisible,
        handoff,
        working,
        switching: () => false,
        hydratingSnapshot: () => false,
        replyHandoff: () => false,
      });
      createEffect(arrival, (value) => {
        seen.push(value);
      });
      return d;
    });

    try {
      flushSync();
      expect(seen.at(-1)).toBeNull();
      await Promise.resolve();
      flushSync();
      expect(seen.at(-1)).toBe("materialize");

      setHandoff(true);
      flushSync();
      setWorking(true);
      flushSync();
      expect(seen.at(-1)).toBeNull();
      setHandoff(false);
      flushSync();
      expect(seen.at(-1)).toBeNull();
      setWorking(false);
      flushSync();
      expect(seen.at(-1)).toBe("materialize");

      setRenderedThreadId("t2");
      flushSync();
      flushSync();
      expect(seen.at(-1)).toBeNull();
      await Promise.resolve();
      flushSync();
      expect(seen.at(-1)).toBe("materialize");

      setColumnVisible(false);
      flushSync();
      expect(seen.at(-1)).toBeNull();
    } finally {
      dispose();
    }
  });
});

describe("computeTimelineTail", () => {
  const row = (
    seq: number,
    type: "assistant_message" | "user_message" = "user_message",
    epoch = "e1",
  ) => ({
    key: `${epoch}:${seq}`,
    type,
    epoch,
    seqStart: seq,
    seqEnd: seq,
    text: String(seq),
  });
  const reply = row(4, "assistant_message");
  const current = {
    visible: [row(3), reply],
    bufferedOlder: [row(1), row(2)],
    olderCursor: { epoch: "e1", seq: 1 },
    hasNetworkOlder: false,
    expandedOlder: true,
    streamingKey: reply.key,
  };
  const page = {
    items: [{ ...reply }],
    epoch: "e1",
    startCursor: { epoch: "e1", seq: 4 },
    hasOlder: true,
  };
  const options = {
    pageMinSeq: 4,
    reset: false,
    retirements: undefined,
    uncovered: [],
    slice: false,
  };

  it("replaces both parts of history and the paging state on an epoch reset", () => {
    const fresh = row(4, "user_message", "e2");
    const startCursor = { epoch: "e2", seq: 4 };
    const next = computeTimelineTail(
      current,
      { ...page, epoch: "e2", items: [fresh], startCursor },
      { ...options, reset: true },
    );
    expect(next).toEqual({
      visible: [fresh],
      bufferedOlder: [],
      olderCursor: startCursor,
      hasNetworkOlder: true,
      expandedOlder: false,
      streamingKey: null,
    });
  });

  it("preserves the cursor, buffered page and row identities across a same-epoch bridge", () => {
    const next = computeTimelineTail(current, page, options);
    expect(next).toEqual(current);
    expect(next.bufferedOlder).toBe(current.bufferedOlder);
    expect(next.visible.at(-1)).toBe(reply);
  });

  it("buffers history before the surviving head even when the snapshot starts earlier", () => {
    const next = computeTimelineTail(
      current,
      { ...page, items: [row(1), row(2), row(3), reply, row(5)] },
      { ...options, pageMinSeq: 1 },
    );
    expect(next.visible).toEqual([...current.visible, row(5)]);
    expect(next.bufferedOlder).toEqual(current.bufferedOlder);
  });

  it("uses the new tail when a rewind retires the entire visible window", () => {
    const next = computeTimelineTail(
      current,
      { ...page, items: [row(1), row(2)] },
      { ...options, pageMinSeq: 1, retirements: [{ retireFromSeq: 3, seq: 5 }] },
    );
    expect(next.visible).toEqual([row(1), row(2)]);
    expect(next.bufferedOlder).toEqual([]);
  });

  it("prunes a retirement spanning buffered and visible prefixes without changing the input", () => {
    const next = computeTimelineTail(current, page, {
      ...options,
      retirements: [{ retireFromSeq: 2, seq: 4 }],
    });
    expect(next.bufferedOlder).toEqual([row(1)]);
    expect(next.visible).toEqual([reply]);
    expect(next.olderCursor).toEqual(current.olderCursor);
    expect(current.bufferedOlder).toEqual([row(1), row(2)]);
    expect(current.visible).toEqual([row(3), reply]);
  });

  it("replays a queued delta above the snapshot onto the receiving row", () => {
    const item = row(5, "assistant_message");
    const next = computeTimelineTail({ ...current, streamingKey: null }, page, {
      ...options,
      uncovered: [{ item, seq: 5, epoch: "e1", allowAppend: true }],
    });
    expect(next.visible).toEqual([row(3), { ...reply, text: "45", seqEnd: 5 }]);
    expect(next.streamingKey).toBe(reply.key);
    expect(reply.text).toBe("4");
  });

  it("chooses the cursor before a queued replacement removes the last buffered row", () => {
    const original = { ...row(1), key: "user:echo" };
    const item = { ...row(5), key: original.key };
    const next = computeTimelineTail(
      { ...current, bufferedOlder: [original], visible: [reply] },
      page,
      { ...options, uncovered: [{ item, seq: 5, epoch: "e1", allowAppend: false }] },
    );
    expect(next.bufferedOlder).toEqual([]);
    expect(next.visible).toEqual([reply, item]);
    expect(next.olderCursor).toEqual(current.olderCursor);
    expect(next.hasNetworkOlder).toBe(false);
    expect(next.streamingKey).toBeNull();
  });

  it("keeps explicitly paged rows mounted when a reopened tail lands without re-slicing", () => {
    const items = Array.from({ length: 20 }, (_, i) => row(i + 4));
    const reopened = { ...page, items };
    const paged = computeTimelineTail(current, reopened, options);
    const sliced = computeTimelineTail(current, reopened, { ...options, slice: true });
    expect(paged.visible).toEqual([row(3), ...items]);
    expect(paged.bufferedOlder).toBe(current.bufferedOlder);
    expect(sliced.visible).toEqual(items);
    expect(sliced.bufferedOlder).toEqual([row(1), row(2), row(3)]);
    expect(sliced.expandedOlder).toBe(true);
  });
});
