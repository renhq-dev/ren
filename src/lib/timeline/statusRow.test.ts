import { batch, createEffect, createRenderEffect, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createShimmerDelay,
  createStatusLabelState,
  createStatusLabelTransition,
  createStepsHeaderHold,
  createWorkingStatusHold,
  shimmerPhaseDelay,
  SHIMMER_PERIOD_MS,
  syncShimmerPhase,
  type StatusAnimTarget,
} from "./statusRow";
import {
  formatStepsGroupHeader,
  sameStepsGroupHeader,
  type StepsGroupHeader,
  type WorkingStatus,
} from "./turnStatus";
import { must } from "../../test/assert";

afterEach(() => vi.useRealTimers());

function fakeAnim() {
  const listeners = new Map<string, Array<() => void>>();
  let cancelled = false;
  return {
    currentTime: 0,
    onfinish: null as (() => void) | null,
    cancel() {
      if (!cancelled) {
        cancelled = true;
        for (const fn of listeners.get("cancel") ?? []) fn();
      }
    },
    finish() {
      this.onfinish?.();
      for (const fn of listeners.get("finish") ?? []) fn();
    },
    addEventListener(type: string, fn: () => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    get cancelled() {
      return cancelled;
    },
  };
}
function fakeTarget(readWidth: () => number = () => 100) {
  const calls: Array<{
    frames: Keyframe[];
    options: KeyframeAnimationOptions;
    anim: ReturnType<typeof fakeAnim>;
  }> = [];
  const target: StatusAnimTarget & { calls: typeof calls; style: { width: string } } = {
    style: { width: "" },
    calls,
    getBoundingClientRect: () => ({ width: readWidth() }),
    animate(frames, options) {
      const anim = fakeAnim();
      calls.push({ frames, options, anim });
      return anim as unknown as Animation;
    },
  };
  return target;
}

describe("statusRow", () => {
  it("aligns shimmer phase to a shared clock and updates CSS delay only for shimmerWindow events", () => {
    const phaseAt = (start: number, now: number) =>
      (now - start - Number.parseInt(shimmerPhaseDelay(start), 10)) % SHIMMER_PERIOD_MS;
    expect(phaseAt(350, 9_000)).toBe(phaseAt(4_210, 9_000));

    const now = vi.spyOn(performance, "now").mockReturnValue(1_900);
    createRoot((dispose) => {
      const [paused, setPaused] = createSignal(false);
      const delay = createShimmerDelay(() => !paused());
      expect(delay()).toBe("-300ms");
      now.mockReturnValue(2_700);
      setPaused(true);
      expect(delay()).toBeUndefined();
      setPaused(false);
      expect(delay()).toBe("-1100ms");
      dispose();
    });
    now.mockRestore();

    const setProperty = vi.fn();
    const el = { style: { setProperty } } as unknown as HTMLElement;
    const sweep = { parentElement: el, dataset: { shimmerWindow: "" } };
    el.getAnimations = () =>
      [
        { animationName: "shimmerWindow", startTime: 2_050, effect: { target: sweep } },
      ] as unknown as Animation[];
    syncShimmerPhase({
      target: { parentElement: sweep, dataset: {} },
      currentTarget: el,
      pseudoElement: "",
      animationName: "shimmerCopy",
    } as unknown as AnimationEvent & { currentTarget: HTMLElement });
    expect(setProperty).not.toHaveBeenCalled();
    syncShimmerPhase({
      target: sweep,
      currentTarget: el,
      pseudoElement: "",
      animationName: "shimmerWindow",
    } as unknown as AnimationEvent & { currentTarget: HTMLElement });
    expect(setProperty).toHaveBeenCalledWith("--shimmer-delay", "-450ms");
  });

  it("crossfades label transitions, skips sub-pixel width animations, captures mid-flight interrupts, and clears stale callbacks", () => {
    const onClear = vi.fn();
    const transition = createStatusLabelTransition(onClear);
    const trackEl = fakeTarget();
    const currentEl = fakeTarget();
    const exitingEl = fakeTarget();

    transition.play({ trackEl, currentEl, exitingEl, fromWidth: 68, toWidth: 184 });
    expect([currentEl.style.width, trackEl.calls.length]).toEqual(["184px", 1]);
    const firstOut = must(exitingEl.calls[0]).anim;
    const firstWidth = must(trackEl.calls[0]).anim;
    firstWidth.currentTime = 80;

    transition.play({ trackEl, currentEl, exitingEl, fromWidth: 110, toWidth: 90 });
    expect([firstOut.cancelled, firstWidth.cancelled, currentEl.style.width]).toEqual([
      true,
      true,
      "",
    ]);
    firstOut.finish();
    expect(onClear).not.toHaveBeenCalled();
    must(exitingEl.calls[1]).anim.finish();
    expect(onClear).toHaveBeenCalledTimes(1);

    transition.cancel();
    transition.play({ trackEl, currentEl, exitingEl, fromWidth: 100, toWidth: 100.5 });
    expect([trackEl.calls.length, currentEl.style.width]).toEqual([2, ""]);
    transition.play({ trackEl, currentEl, exitingEl: undefined, fromWidth: 60, toWidth: 140 });
    expect(onClear).toHaveBeenCalledTimes(2);
  });

  it("drives a mirror label's crossfade and width lock from one width spring", () => {
    const onClear = vi.fn();
    const transition = createStatusLabelTransition(onClear);
    const trackEl = fakeTarget();
    const currentEl = fakeTarget();
    const exitingEl = fakeTarget();
    const mirror = { currentEl: fakeTarget(), exitingEl: fakeTarget() };

    transition.play({ trackEl, currentEl, exitingEl, mirror, fromWidth: 68, toWidth: 184 });
    expect([
      trackEl.calls.length,
      mirror.currentEl.calls.length,
      mirror.exitingEl.calls.length,
    ]).toEqual([1, 1, 1]);
    expect(must(mirror.currentEl.calls[0]).frames).toEqual(must(currentEl.calls[0]).frames);
    expect([currentEl.style.width, mirror.currentEl.style.width]).toEqual(["184px", "184px"]);

    transition.cancel();
    expect([
      must(mirror.exitingEl.calls[0]).anim.cancelled,
      currentEl.style.width,
      mirror.currentEl.style.width,
    ]).toEqual([true, "", ""]);
    expect(onClear).toHaveBeenCalledTimes(0);
  });

  it("snaps without overlapping labels on mount updates and resetKey thread switches", () => {
    const ctx = createRoot((dispose) => {
      const [threadId, setThreadId] = createSignal("a");
      const [label, setLabel] = createSignal<string | null>("Thinking…");
      createEffect(() => {
        if (threadId() === "b") setLabel("Reading B…");
      });
      const track = fakeTarget(() => 150);
      let exitingEl: ReturnType<typeof fakeTarget> | undefined;
      const reused = createStatusLabelState({
        label,
        resetKey: threadId,
        reducedMotion: () => false,
        elements: () => ({ trackEl: track, currentEl: fakeTarget(), exitingEl }),
      });
      createRenderEffect(() => {
        exitingEl = reused.exiting() !== null ? (exitingEl ?? fakeTarget()) : undefined;
      });
      return { setThreadId, setLabel, reused, track, dispose };
    });
    batch(() => ctx.setThreadId("b"));
    expect([ctx.reused.displayed(), ctx.reused.exiting(), ctx.track.calls.length]).toEqual([
      "Reading B…",
      null,
      0,
    ]);
    ctx.setLabel("Editing…");
    expect([ctx.reused.displayed(), ctx.reused.exiting()]).toEqual(["Editing…", "Reading B…"]);
    ctx.dispose();
  });

  it("supports custom equality in generic createStatusLabelState and paces createWorkingStatusHold and createStepsHeaderHold", () => {
    vi.useFakeTimers();
    const readOne: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "read", count: 1, fileName: "a.ts" } },
      runningCount: 1,
    };
    const readTwo: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "read", count: 2 } },
      runningCount: 1,
    };
    const readThreeRunning: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "read", count: 3 } },
      runningCount: 2,
    };
    const readThreeDone: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "read", count: 3 } },
      runningCount: 0,
    };
    const editedOne: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "edited", count: 1, fileName: "a.ts" } },
      runningCount: 0,
    };
    const ctx = createRoot((dispose) => {
      const [header, setHeader] = createSignal<StepsGroupHeader>(readOne);
      const [active, setActive] = createSignal(true);
      const paced = createStepsHeaderHold({ header, active });

      const track = fakeTarget(() => 140);
      let exitingEl: ReturnType<typeof fakeTarget> | undefined;
      const swap = createStatusLabelState<StepsGroupHeader>({
        label: paced,
        equals: sameStepsGroupHeader,
        reducedMotion: () => false,
        elements: () => ({ trackEl: track, currentEl: fakeTarget(), exitingEl }),
      });
      createRenderEffect(() => {
        exitingEl = swap.exiting() !== null ? (exitingEl ?? fakeTarget()) : undefined;
      });

      const [status, setStatus] = createSignal<WorkingStatus | null>({ kind: "starting" });
      const [scope, setScope] = createSignal("s1");
      const held = createWorkingStatusHold({ status, resetKey: scope });
      return { setHeader, setActive, paced, swap, setStatus, setScope, held, dispose };
    });

    expect(ctx.paced()).toEqual(readOne);

    vi.advanceTimersByTime(200);
    ctx.setHeader(readTwo);
    ctx.setHeader(readThreeRunning);
    expect(ctx.paced()).toEqual(readOne);

    vi.advanceTimersByTime(699);
    expect(ctx.paced()).toEqual(readOne);
    vi.advanceTimersByTime(1);
    expect(ctx.paced()).toEqual(readThreeRunning);
    expect([
      formatStepsGroupHeader(ctx.swap.displayed()!).label,
      formatStepsGroupHeader(ctx.swap.exiting()!).label,
    ]).toEqual(["Read 3 files", "Read a.ts"]);

    vi.advanceTimersByTime(100);
    ctx.setHeader(readThreeDone);
    expect(ctx.paced()).toEqual(readThreeRunning);
    ctx.setActive(false);
    expect(ctx.paced()).toEqual(readThreeDone);

    ctx.setHeader(editedOne);
    expect(ctx.paced()).toEqual(editedOne);

    expect(ctx.held()).toEqual({ kind: "starting" });
    ctx.setStatus({ kind: "working" });
    expect(ctx.held()).toEqual({ kind: "working" });
    vi.advanceTimersByTime(200);
    ctx.setStatus({ kind: "reasoning", label: "Checking…" });
    expect(ctx.held()).toEqual({ kind: "working" });
    vi.advanceTimersByTime(700);
    expect(ctx.held()).toEqual({ kind: "reasoning", label: "Checking…" });
    batch(() => {
      ctx.setScope("s2");
      ctx.setStatus({ kind: "reasoning", label: "Reading…" });
    });
    expect(ctx.held()).toEqual({ kind: "reasoning", label: "Reading…" });
    ctx.setStatus(null);
    expect(ctx.held()).toBeNull();

    ctx.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves the visible outgoing layer on early swap interrupts and keeps full layout width and live opacity on later interrupts", () => {
    const widths: Record<string, number> = {
      "": 64,
      "Edited StepsGroup.tsx": 237,
      "Edited StepsGroup.tsx, ran tests": 225,
      "Edited 2 files": 260,
      "Edited 2 files, ran tests": 180,
    };
    const editedStepsRunning: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "edited", count: 1, fileName: "StepsGroup.tsx" } },
      runningCount: 1,
    };
    const editedStepsTestsDone: StepsGroupHeader = {
      kind: "summary",
      summary: {
        primary: { kind: "edited", count: 1, fileName: "StepsGroup.tsx" },
        secondary: { kind: "ran_tests" },
      },
      runningCount: 0,
    };
    const editedTwoRunning: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "edited", count: 2 } },
      runningCount: 1,
    };
    const editedTwoTestsDone: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "edited", count: 2 }, secondary: { kind: "ran_tests" } },
      runningCount: 0,
    };
    const editedTwoTestsRunning: StepsGroupHeader = {
      kind: "summary",
      summary: { primary: { kind: "edited", count: 2 }, secondary: { kind: "ran_tests" } },
      runningCount: 1,
    };
    let readWidth = () => 64;
    const track = fakeTarget(() => readWidth());
    const current = fakeTarget(() => readWidth());
    const exitingTarget = {
      ...fakeTarget(() => readWidth()),
      style: { width: "", maxWidth: "" },
    };

    const ctx = createRoot((dispose) => {
      const [header, setHeader] = createSignal<StepsGroupHeader>({
        kind: "running_only",
        runningCount: 2,
      });
      let exitingEl: StatusAnimTarget | undefined;
      const swap = createStatusLabelState<StepsGroupHeader>({
        label: header,
        equals: sameStepsGroupHeader,
        reducedMotion: () => false,
        elements: () => ({
          trackEl: track,
          currentEl: current,
          exitingEl,
        }),
      });
      createRenderEffect(() => {
        exitingEl = swap.exiting() !== null ? exitingTarget : undefined;
      });
      readWidth = () => {
        const displayed = swap.displayed();
        return widths[displayed ? formatStepsGroupHeader(displayed).label : ""] ?? 64;
      };
      return { setHeader, swap, dispose };
    });

    ctx.setHeader(editedStepsRunning);
    expect([
      formatStepsGroupHeader(ctx.swap.displayed()!).label,
      ctx.swap.exiting()?.runningCount,
    ]).toEqual(["Edited StepsGroup.tsx", 2]);
    expect(exitingTarget.style.maxWidth).toBe("64px");
    const firstOut = must(exitingTarget.calls[0]).anim;
    must(current.calls[0]).anim.currentTime = 16;
    must(track.calls[0]).anim.currentTime = 16;

    ctx.setHeader(editedStepsTestsDone);
    expect([
      formatStepsGroupHeader(ctx.swap.displayed()!).label,
      ctx.swap.exiting()?.runningCount,
    ]).toEqual(["Edited StepsGroup.tsx, ran tests", 2]);
    expect(firstOut.cancelled).toBe(false);
    expect(exitingTarget.calls).toHaveLength(1);
    expect(exitingTarget.style.maxWidth).toBe("64px");
    expect(track.calls).toHaveLength(2);

    firstOut.finish();
    expect(ctx.swap.exiting()).toBeNull();
    expect(exitingTarget.style.maxWidth).toBe("");

    ctx.setHeader(editedTwoRunning);
    current.calls.at(-1)!.anim.currentTime = 80;
    track.calls.at(-1)!.anim.currentTime = 80;

    ctx.setHeader(editedTwoTestsDone);
    expect(formatStepsGroupHeader(ctx.swap.exiting()!).label).toBe("Edited 2 files");
    expect(exitingTarget.style.maxWidth).toBe("260px");
    const startOpacity = Number(must(exitingTarget.calls.at(-1)!.frames[0]).opacity);
    expect(startOpacity).toBeGreaterThan(0.35);
    expect(startOpacity).toBeLessThan(1);

    exitingTarget.calls.at(-1)!.anim.finish();
    current.calls.at(-1)!.anim.finish();
    track.calls.at(-1)!.anim.finish();
    const beforeReversal = current.calls.length;
    ctx.setHeader(editedTwoTestsRunning);
    exitingTarget.calls.at(-1)!.anim.currentTime = 37;
    current.calls.at(-1)!.anim.currentTime = 37;
    track.calls.at(-1)!.anim.currentTime = 37;

    ctx.setHeader(editedTwoTestsDone);
    expect(ctx.swap.exiting()).toBeNull();
    expect(current.calls.length).toBe(beforeReversal + 2);
    const restoredStartOpacity = Number(must(current.calls.at(-1)!.frames[0]).opacity);
    expect(restoredStartOpacity).toBeGreaterThan(0.7);
    expect(restoredStartOpacity).toBeLessThan(0.8);

    ctx.dispose();
  });
});
