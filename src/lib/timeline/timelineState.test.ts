import { createEffect, createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { createTimelineStatusArrival } from "./timelineEffects";
import {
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
      createEffect(() => {
        seen.push(arrival());
      });
      return d;
    });

    try {
      expect(seen.at(-1)).toBeNull();
      await Promise.resolve();
      expect(seen.at(-1)).toBe("materialize");

      setHandoff(true);
      setWorking(true);
      expect(seen.at(-1)).toBeNull();
      setHandoff(false);
      expect(seen.at(-1)).toBeNull();
      setWorking(false);
      expect(seen.at(-1)).toBe("materialize");

      setRenderedThreadId("t2");
      expect(seen.at(-1)).toBeNull();
      await Promise.resolve();
      expect(seen.at(-1)).toBe("materialize");

      setColumnVisible(false);
      expect(seen.at(-1)).toBeNull();
    } finally {
      dispose();
    }
  });
});
