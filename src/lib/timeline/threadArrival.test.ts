import { describe, expect, it, vi } from "vitest";
import {
  ARRIVAL_AFTER_MS,
  ARRIVAL_EASE,
  ARRIVAL_MS,
  arrivesWithMotion,
  createThreadArrival,
  threadArrivalFrames,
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
  });

  it("rises 4px into place on transform alone so CSS stays the sole owner of column opacity", () => {
    const frames = threadArrivalFrames();
    expect(frames).toEqual([{ transform: "translate3d(0, 4px, 0)" }, { transform: "none" }]);
    for (const frame of frames) {
      expect(Object.keys(frame)).toEqual(["transform"]);
      expect(frame).not.toHaveProperty("opacity");
    }
  });

  it("plays over 190ms on the ease-out curve with no fill, and skips WAAPI under reduced motion", () => {
    const { target, plays } = fakeTarget();
    const arrival = createThreadArrival();
    arrival.play(target, false);
    expect(must(plays[0]).frames).toEqual([
      { transform: "translate3d(0, 4px, 0)" },
      { transform: "none" },
    ]);
    expect(must(plays[0]).options).toEqual({ duration: ARRIVAL_MS, easing: ARRIVAL_EASE });
    expect(must(plays[0]).options).not.toHaveProperty("fill");

    arrival.play(target, true);
    expect(plays).toHaveLength(1);
    expect(must(plays[0]).animation.cancel).toHaveBeenCalledTimes(1);
  });

  it("cancels a running arrival when the next one plays, and replays from the start", () => {
    const { target, plays } = fakeTarget();
    const arrival = createThreadArrival();
    arrival.play(target, false);
    arrival.play(target, false);
    expect(plays).toHaveLength(2);
    expect(must(plays[0]).animation.cancel).toHaveBeenCalledTimes(1);
    expect(must(plays[1]).frames[0]).toEqual({ transform: "translate3d(0, 4px, 0)" });
    expect(must(plays[1]).animation.cancel).not.toHaveBeenCalled();
  });

  it("cancels a running arrival once and forgets a finished one", () => {
    const { target, plays } = fakeTarget();
    const arrival = createThreadArrival();
    arrival.play(target, false);
    arrival.cancel();
    arrival.cancel();
    expect(must(plays[0]).animation.cancel).toHaveBeenCalledTimes(1);

    arrival.play(target, false);
    must(plays[1]).animation.finish();
    arrival.cancel();
    expect(must(plays[1]).animation.cancel).not.toHaveBeenCalled();
  });
});
