import { batch, createEffect, createRenderEffect, createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import {
  createShimmerDelay,
  createStatusLabelState,
  createStatusLabelTransition,
  shimmerPhaseDelay,
  SHIMMER_PERIOD_MS,
  syncShimmerPhase,
  type StatusAnimTarget,
} from "./statusRow";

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
    const firstOut = exitingEl.calls[0].anim;
    const firstWidth = trackEl.calls[0].anim;
    firstWidth.currentTime = 80;

    transition.play({ trackEl, currentEl, exitingEl, fromWidth: 110, toWidth: 90 });
    expect([firstOut.cancelled, firstWidth.cancelled, currentEl.style.width]).toEqual([
      true,
      true,
      "",
    ]);
    firstOut.finish();
    expect(onClear).not.toHaveBeenCalled();
    exitingEl.calls[1].anim.finish();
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
    expect(mirror.currentEl.calls[0].frames).toEqual(currentEl.calls[0].frames);
    expect([currentEl.style.width, mirror.currentEl.style.width]).toEqual(["184px", "184px"]);

    transition.cancel();
    expect([
      mirror.exitingEl.calls[0].anim.cancelled,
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
});
