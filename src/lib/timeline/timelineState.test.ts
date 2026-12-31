import { flush as flushSync, createEffect, createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import type { TimelineItem } from "./timeline";
import { createTimelineStatusArrival } from "./timelineEffects";
import {
  computeTimelineTail,
  phaseIsLeaving,
  phaseIsLoading,
  phaseIsReady,
  phaseIsSwitching,
  phaseLoadError,
  phaseRenderedThreadId,
  reduceTimelinePhase,
  type TimelinePhase,
} from "./timelineState";

describe("timelineState reducers", () => {
  it("keeps leaving, loading, and error states valid across TimelinePhase transitions", () => {
    let phase: TimelinePhase = { kind: "idle" };

    expect(reduceTimelinePhase(phase, { type: "start-leaving" })).toBe(phase);
    expect(reduceTimelinePhase(phase, { type: "cancel-switching" })).toBe(phase);
    expect(reduceTimelinePhase(phase, { type: "stop-loading" })).toBe(phase);
    expect(reduceTimelinePhase(phase, { type: "set-error", error: "boom" })).toBe(phase);

    phase = reduceTimelinePhase(phase, { type: "start-loading", threadId: "t1" });
    expect([
      phase.kind,
      phaseIsLoading(phase),
      phaseIsReady(phase),
      phaseIsSwitching(phase),
    ]).toEqual(["loading", true, false, false]);

    phase = reduceTimelinePhase(phase, { type: "stop-loading" });
    expect([
      phase.kind,
      phaseIsLoading(phase),
      phaseIsReady(phase),
      phaseRenderedThreadId(phase),
    ]).toEqual(["loading", false, false, "t1"]);

    phase = reduceTimelinePhase(phase, { type: "mark-ready", threadId: "t1" });
    expect([phase.kind, phaseIsReady(phase), phaseLoadError(phase)]).toEqual(["ready", true, null]);
    expect(reduceTimelinePhase(phase, { type: "mark-ready", threadId: "t1" })).toBe(phase);

    phase = reduceTimelinePhase(phase, { type: "start-switching" });
    expect([phaseIsSwitching(phase), phaseIsLeaving(phase), phaseIsReady(phase)]).toEqual([
      true,
      false,
      true,
    ]);
    phase = reduceTimelinePhase(phase, { type: "start-leaving" });
    expect([phaseIsSwitching(phase), phaseIsLeaving(phase)]).toEqual([true, true]);

    phase = reduceTimelinePhase(phase, { type: "cancel-switching" });
    expect([
      phase.kind,
      phaseIsSwitching(phase),
      phaseIsLeaving(phase),
      phaseIsReady(phase),
    ]).toEqual(["ready", false, false, true]);

    phase = reduceTimelinePhase(phase, { type: "set-error", error: "Lost stream" });
    expect([phase.kind, phaseIsReady(phase), phaseLoadError(phase)]).toEqual([
      "error",
      true,
      "Lost stream",
    ]);

    phase = reduceTimelinePhase(phase, { type: "set-error", error: null });
    expect([phase.kind, phaseIsReady(phase), phaseLoadError(phase)]).toEqual(["ready", true, null]);

    phase = reduceTimelinePhase(phase, { type: "reset" });
    expect(phase).toEqual({ kind: "idle" });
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
  const row = (seq: number, type = "user_message", epoch = "e1"): TimelineItem => ({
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
