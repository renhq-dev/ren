import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTabIndicator,
  indicatorClipPath,
  isPointerTabActivation,
  UNDERLINE_BASE_PX,
  type TabIndicatorPose,
} from "../../lib/interaction/tabs";
import { FakeAnimatable } from "../../test/waapi";

const parseTransform = (transform: string) => {
  const move = /translate3d\((-?[\d.]+)px, 0, 0\)/.exec(transform);
  const scale = /scaleX\(([\d.]+)\)/.exec(transform);
  return {
    x: move ? Number(move[1]) : Number.NaN,
    scaleX: scale ? Number(scale[1]) : null,
  };
};

function setup(variant: "underline" | "rail", reduced = () => false, onRest?: () => void) {
  const writes: Array<{ pose: TabIndicatorPose; ready: boolean }> = [];
  const el = new FakeAnimatable();
  const ctrl = createTabIndicator({
    variant: () => variant,
    reducedMotion: reduced,
    onRest,
    target: () => el,
    write: (pose, ready) => writes.push({ pose, ready }),
  });
  return { writes, el, ctrl };
}

afterEach(() => vi.unstubAllGlobals());

describe("createTabIndicator", () => {
  it("snaps on initial mount without flying in from 0 and starts no animation", () => {
    const { writes, el, ctrl } = setup("underline");
    ctrl.place({ x: 120, width: 80 }, true);
    expect(ctrl.isRunning()).toBe(false);
    expect(el.animations).toHaveLength(0);
    expect(writes).toEqual([
      {
        pose: {
          width: `${UNDERLINE_BASE_PX}px`,
          transform: "translate3d(120px, 0, 0) scaleX(0.8)",
        },
        ready: true,
      },
    ]);
  });

  it("glides an underline on one compositor transform and bends from the live pose on reversal", () => {
    const onRest = vi.fn();
    const { writes, el, ctrl } = setup("underline", () => false, onRest);
    ctrl.place({ x: 0, width: 60 }, false);
    writes.length = 0;

    ctrl.place({ x: 140, width: 90 }, true);
    expect(ctrl.isRunning()).toBe(true);
    expect(writes.at(-1)!.pose).toEqual({
      width: `${UNDERLINE_BASE_PX}px`,
      transform: "translate3d(140px, 0, 0) scaleX(0.9)",
    });
    const first = el.last()!;
    expect(Number(first.options.duration)).toBeLessThanOrEqual(280);
    expect(first.ends()).toEqual([
      { transform: "translate3d(0px, 0, 0) scaleX(0.6)" },
      { transform: "translate3d(140px, 0, 0) scaleX(0.9)" },
    ]);
    expect(first.options.fill).toBe("none");

    first.seek(50);
    const mid = ctrl.current()!;
    expect(mid.x).toBeGreaterThan(0);
    expect(mid.x).toBeLessThan(140);

    ctrl.place({ x: 0, width: 60 }, true);
    expect(first.cancelled).toBe(true);
    const reversal = el.last()!;
    const start = parseTransform(String(reversal.keyframes[0]?.transform));
    expect(start.x).toBeCloseTo(mid.x, 1);
    expect(parseTransform(String(reversal.keyframes[1]?.transform)).x).toBeGreaterThan(start.x);
    reversal.seek(1000 / 120);
    expect(ctrl.current()!.x).toBeGreaterThan(mid.x);

    reversal.finish();
    expect(ctrl.isRunning()).toBe(false);
    expect(ctrl.current()).toEqual({ x: 0, width: 60 });
    expect(writes.at(-1)!.pose.transform).toBe("translate3d(0px, 0, 0) scaleX(0.6)");
    expect(onRest).toHaveBeenCalledOnce();
  });

  it("glides rail tabs on GPU-composited translate3d clip layers with zero width or scale keyframes and zero overshoot from rest", () => {
    const writes: Array<{ pose: TabIndicatorPose; ready: boolean }> = [];
    const fillWrites: string[] = [];
    const el = new FakeAnimatable();
    const fillEl = new FakeAnimatable();
    const ctrl = createTabIndicator({
      variant: () => "rail",
      target: () => el,
      fillTarget: () => fillEl,
      write: (pose, ready) => writes.push({ pose, ready }),
      writeFill: (transform) => fillWrites.push(transform),
    });
    ctrl.place({ x: 4, width: 60 }, false);
    writes.length = 0;
    fillWrites.length = 0;
    ctrl.place({ x: 100, width: 84 }, true);
    expect(el.last()!.ends()).toEqual([
      { transform: "translate3d(4px, 0, 0)" },
      { transform: "translate3d(100px, 0, 0)" },
    ]);
    expect(fillEl.last()!.ends()).toEqual([
      { transform: "translate3d(-24px, 0, 0)" },
      { transform: "translate3d(0px, 0, 0)" },
    ]);
    expect(
      el
        .last()!
        .keyframes.every(
          (frame) => !("width" in frame) && !String(frame.transform).includes("scale"),
        ),
    ).toBe(true);
    expect(
      Math.max(...el.last()!.keyframes.map((frame) => parseTransform(String(frame.transform)).x)),
    ).toBeLessThanOrEqual(100);
    expect(writes).toEqual([
      { pose: { width: "84px", transform: "translate3d(100px, 0, 0)" }, ready: true },
    ]);
    el.last()!.finish();

    writes.length = 0;
    fillWrites.length = 0;
    ctrl.place({ x: 4, width: 60 }, true);
    expect(writes).toEqual([
      { pose: { width: "84px", transform: "translate3d(4px, 0, 0)" }, ready: true },
    ]);
    expect(fillWrites).toEqual(["translate3d(-24px, 0, 0)"]);
    expect(fillEl.last()!.ends()).toEqual([
      { transform: "translate3d(0px, 0, 0)" },
      { transform: "translate3d(-24px, 0, 0)" },
    ]);
    el.last()!.finish();
    expect(writes.at(-1)).toEqual({
      pose: { width: "60px", transform: "translate3d(4px, 0, 0)" },
      ready: true,
    });
    expect(fillWrites.at(-1)).toBe("");
  });

  it("falls back to compositor-only transform scaleX on rail tabs when no fillTarget is provided", () => {
    const { writes, el, ctrl } = setup("rail");
    ctrl.place({ x: 4, width: 60 }, false);
    writes.length = 0;
    ctrl.place({ x: 100, width: 84 }, true);
    expect(el.last()!.keyframes.every((frame) => !("width" in frame))).toBe(true);
    expect(el.last()!.ends()).toEqual([
      { transform: "translate3d(4px, 0, 0) scaleX(0.7143)" },
      { transform: "translate3d(100px, 0, 0) scaleX(1)" },
    ]);
    expect(writes).toEqual([
      { pose: { width: "84px", transform: "translate3d(100px, 0, 0)" }, ready: true },
    ]);
  });

  it("snaps in 0ms on keyboard navigation, programmatic changes, and prefers-reduced-motion", () => {
    let reduced = false;
    const { writes, el, ctrl } = setup("underline", () => reduced);
    ctrl.place({ x: 0, width: 60 }, false);
    ctrl.place({ x: 120, width: 80 }, true);
    expect(ctrl.isRunning()).toBe(true);
    const flight = el.last()!;

    writes.length = 0;
    ctrl.place({ x: 220, width: 70 }, false);
    expect(ctrl.isRunning()).toBe(false);
    expect(flight.cancelled).toBe(true);
    expect(writes).toEqual([
      {
        pose: {
          width: `${UNDERLINE_BASE_PX}px`,
          transform: "translate3d(220px, 0, 0) scaleX(0.7)",
        },
        ready: true,
      },
    ]);

    reduced = true;
    writes.length = 0;
    ctrl.place({ x: 0, width: 60 }, true);
    expect(ctrl.isRunning()).toBe(false);
    expect(el.animations).toHaveLength(1);
    expect(writes).toEqual([
      {
        pose: { width: `${UNDERLINE_BASE_PX}px`, transform: "translate3d(0px, 0, 0) scaleX(0.6)" },
        ready: true,
      },
    ]);
  });

  it("snaps cleanly on container resize and preserves an active glide when resize reports unchanged geometry", () => {
    const { writes, ctrl } = setup("rail");
    ctrl.place({ x: 0, width: 60 }, false);
    ctrl.place({ x: 80, width: 90 }, true);
    expect(ctrl.isRunning()).toBe(true);

    ctrl.resize({ x: 80, width: 90 });
    expect(ctrl.isRunning()).toBe(true);

    writes.length = 0;
    ctrl.resize({ x: 96, width: 110 });
    expect(ctrl.isRunning()).toBe(false);
    expect(writes).toEqual([
      { pose: { width: "110px", transform: "translate3d(96px, 0, 0)" }, ready: true },
    ]);
  });

  it("starts nothing when reversed back to rest before the first frame and clears when unmeasured", () => {
    const { writes, el, ctrl } = setup("rail");
    ctrl.place({ x: 10, width: 50 }, false);
    ctrl.place({ x: 90, width: 70 }, true);
    ctrl.place({ x: 10, width: 50 }, true);
    expect(ctrl.isRunning()).toBe(false);
    expect(el.animations).toHaveLength(1);
    expect(el.running.size).toBe(0);

    ctrl.place(null, false);
    expect(ctrl.current()).toBeNull();
    expect(writes.at(-1)?.ready).toBe(false);
  });

  it("ignores stale finish callbacks from an interrupted glide and fires onRest only once on the latest settle", () => {
    const onRest = vi.fn();
    const { el, ctrl } = setup("underline", () => false, onRest);
    ctrl.place({ x: 0, width: 60 }, false);
    ctrl.place({ x: 120, width: 80 }, true);
    const staleFinish = el.last()!.onfinish as () => void;
    el.last()!.seek(40);
    ctrl.place({ x: 240, width: 90 }, true);
    staleFinish();
    expect(ctrl.isRunning()).toBe(true);
    expect(onRest).not.toHaveBeenCalled();
    el.last()!.finish();
    expect(ctrl.isRunning()).toBe(false);
    expect(onRest).toHaveBeenCalledOnce();
  });

  it("wipes rail clip-path in lockstep with the indicator spring, preserves motion across reversal, and snaps under reduced motion", () => {
    let reduced = false;
    const clips: Array<string | null> = [];
    const motionStates: boolean[] = [];
    const el = new FakeAnimatable();
    const clipEl = new FakeAnimatable();
    const ctrl = createTabIndicator({
      variant: () => "rail",
      reducedMotion: () => reduced,
      target: () => el,
      clipTarget: () => clipEl,
      write: () => {},
      writeClip: (clip) => clips.push(clip),
      onMotionChange: (running) => motionStates.push(running),
    });

    const bounds = { containerWidth: 320, insetY: 3, radius: 4 };
    ctrl.place({ x: 3, width: 64, clip: bounds }, false);
    expect(clips.at(-1)).toBe("inset(3px 253px 3px 3px round 4px)");
    expect(motionStates).toEqual([]);

    ctrl.place({ x: 140, width: 96, clip: bounds }, true);
    expect(motionStates).toEqual([true]);
    expect(clipEl.animations).toHaveLength(1);
    expect(clipEl.last()!.ends()).toEqual([
      { clipPath: "inset(3px 253px 3px 3px round 4px)" },
      { clipPath: "inset(3px 84px 3px 140px round 4px)" },
    ]);

    el.last()!.seek(40);
    ctrl.place({ x: 3, width: 64, clip: bounds }, true);
    expect(motionStates).toEqual([true]);
    expect(clipEl.animations).toHaveLength(2);

    el.last()!.finish();
    expect(motionStates).toEqual([true, false]);

    ctrl.resize({ x: 3, width: 64, clip: { ...bounds, containerWidth: 420 } });
    expect(clips.at(-1)).toBe("inset(3px 353px 3px 3px round 4px)");

    reduced = true;
    ctrl.place({ x: 240, width: 80, clip: { ...bounds, containerWidth: 420 } }, true);
    expect(clipEl.animations).toHaveLength(2);
    expect(clips.at(-1)).toBe("inset(3px 100px 3px 240px round 4px)");
    expect(indicatorClipPath({ x: 300, width: 50 }, { containerWidth: 320 })).toBe(
      "inset(var(--rail-frame) 0px var(--rail-frame) 300px round var(--tab-r))",
    );
  });
});

describe("isPointerTabActivation", () => {
  it("distinguishes pointer clicks from keyboard Enter/Space activations", () => {
    expect(isPointerTabActivation({ detail: 1, pointerType: "mouse" })).toBe(true);
    expect(isPointerTabActivation({ detail: 1 })).toBe(true);
    expect(isPointerTabActivation({ detail: 0, pointerType: "touch" })).toBe(true);
    expect(isPointerTabActivation({ detail: 0, pointerType: "pen" })).toBe(true);
    expect(isPointerTabActivation({ detail: 0, pointerType: "" })).toBe(false);
    expect(isPointerTabActivation({ detail: 0 })).toBe(false);
  });
});
