import { describe, expect, it } from "vitest";
import {
  phaseIsLeaving,
  phaseIsLoading,
  phaseIsReady,
  phaseIsSwitching,
  phaseLoadError,
  phaseRenderedThreadId,
  reduceOlderPage,
  reduceTimelinePhase,
  type OlderPageState,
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

  it("preserves errors across finish-load and clears stale errors when older history is exhausted", () => {
    let page: OlderPageState = { kind: "exhausted" };

    expect(reduceOlderPage(page, { type: "finish-load", hasOlder: true })).toBe(page);
    expect(reduceOlderPage(page, { type: "clear-error", hasOlder: true })).toBe(page);

    page = reduceOlderPage(page, { type: "sync-availability", hasOlder: true });
    expect(page).toEqual({ kind: "idle" });

    page = reduceOlderPage(page, { type: "start-load" });
    expect(page).toEqual({ kind: "loading" });

    page = reduceOlderPage(page, { type: "fail-load", message: "Timed out" });
    expect(page).toEqual({ kind: "error", message: "Timed out" });

    expect(reduceOlderPage(page, { type: "finish-load", hasOlder: true })).toEqual({
      kind: "error",
      message: "Timed out",
    });

    page = reduceOlderPage(page, { type: "sync-availability", hasOlder: false });
    expect(page).toEqual({ kind: "exhausted" });
  });
});
