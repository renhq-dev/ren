import { describe, expect, it, vi } from "vitest";
import {
  ARRIVAL_AFTER_MS,
  ARRIVAL_DIMMED_OPACITY,
  ARRIVAL_EASE,
  ARRIVAL_MS,
  arrivesWithMotion,
  createThreadArrival,
  resolveArrivalStartOpacity,
  threadArrivalFrames,
  threadArrivalStartOpacity,
} from "./threadArrival";
import { must } from "../../test/assert";

function fakeTarget() {
  const plays: {
    frames: Keyframe[];
    options: KeyframeAnimationOptions;
    animation: Animation & { finish: () => void };
  }[] = [];
  const target = {
    animate: (frames: Keyframe[], options: KeyframeAnimationOptions) => {
      const listeners: (() => void)[] = [];
      const animation = {
        cancel: vi.fn(),
        addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
        finish: () => listeners.forEach((listener) => listener()),
      } as unknown as Animation & { finish: () => void };
      plays.push({ frames, options, animation });
      return animation;
    },
  };
  return { target, plays };
}

describe("thread arrival", () => {
  it("cuts straight to a thread that lands within 280ms and rises in one that lands later or after the hold left", () => {
    expect(arrivesWithMotion(null, 10_000)).toBe(false);
    expect(arrivesWithMotion({ since: 1000, left: false }, 1000 + ARRIVAL_AFTER_MS)).toBe(false);
    expect(arrivesWithMotion({ since: 1000, left: false }, 1001 + ARRIVAL_AFTER_MS)).toBe(true);
    expect(arrivesWithMotion({ since: 1000, left: true }, 1001)).toBe(true);
    expect(threadArrivalStartOpacity(null)).toBe(ARRIVAL_DIMMED_OPACITY);
    expect(threadArrivalStartOpacity({ since: 1000, left: false })).toBe(ARRIVAL_DIMMED_OPACITY);
    expect(threadArrivalStartOpacity({ since: 1000, left: true })).toBe(0);
    expect(resolveArrivalStartOpacity(0, 0.85)).toBe(0);
    expect(resolveArrivalStartOpacity(ARRIVAL_DIMMED_OPACITY, 0.85)).toBe(0.85);
    expect(resolveArrivalStartOpacity(ARRIVAL_DIMMED_OPACITY, 0.4)).toBe(ARRIVAL_DIMMED_OPACITY);
    expect(resolveArrivalStartOpacity(ARRIVAL_DIMMED_OPACITY, Number.NaN)).toBe(
      ARRIVAL_DIMMED_OPACITY,
    );
  });

  it("rises 4px into place on transform and opacity from the caller's starting opacity, and fades on opacity alone under reduced motion", () => {
    expect(threadArrivalFrames(false)).toEqual([
      { opacity: 0, transform: "translate3d(0, 4px, 0)" },
      { opacity: 1, transform: "none" },
    ]);
    expect(threadArrivalFrames(false, ARRIVAL_DIMMED_OPACITY)).toEqual([
      { opacity: ARRIVAL_DIMMED_OPACITY, transform: "translate3d(0, 4px, 0)" },
      { opacity: 1, transform: "none" },
    ]);
    expect(threadArrivalFrames(true)).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(threadArrivalFrames(true, ARRIVAL_DIMMED_OPACITY)).toEqual([
      { opacity: ARRIVAL_DIMMED_OPACITY },
      { opacity: 1 },
    ]);
    for (const frame of [
      ...threadArrivalFrames(false),
      ...threadArrivalFrames(false, ARRIVAL_DIMMED_OPACITY),
      ...threadArrivalFrames(true),
      ...threadArrivalFrames(true, ARRIVAL_DIMMED_OPACITY),
    ]) {
      for (const property of Object.keys(frame))
        expect(["opacity", "transform"]).toContain(property);
    }
  });

  it("plays over 190ms on the ease-out curve with no fill, so nothing outlives it", () => {
    const { target, plays } = fakeTarget();
    createThreadArrival().play(target, false, ARRIVAL_DIMMED_OPACITY);
    expect(must(plays[0]).frames[0]).toEqual({
      opacity: ARRIVAL_DIMMED_OPACITY,
      transform: "translate3d(0, 4px, 0)",
    });
    expect(must(plays[0]).options).toEqual({ duration: ARRIVAL_MS, easing: ARRIVAL_EASE });
    expect(must(plays[0]).options).not.toHaveProperty("fill");
  });

  it("cancels a running arrival when the next one plays, and replays from the start", () => {
    const { target, plays } = fakeTarget();
    const arrival = createThreadArrival();
    arrival.play(target, false);
    arrival.play(target, false);
    expect(plays).toHaveLength(2);
    expect(must(plays[0]).animation.cancel).toHaveBeenCalledTimes(1);
    expect(must(plays[1]).frames[0]).toEqual({ opacity: 0, transform: "translate3d(0, 4px, 0)" });
    expect(must(plays[1]).animation.cancel).not.toHaveBeenCalled();
  });

  it("cancels a running arrival once and forgets a finished one", () => {
    const { target, plays } = fakeTarget();
    const arrival = createThreadArrival();
    arrival.play(target, true);
    arrival.cancel();
    arrival.cancel();
    expect(must(plays[0]).animation.cancel).toHaveBeenCalledTimes(1);

    arrival.play(target, true);
    must(plays[1]).animation.finish();
    arrival.cancel();
    expect(must(plays[1]).animation.cancel).not.toHaveBeenCalled();
  });
});
