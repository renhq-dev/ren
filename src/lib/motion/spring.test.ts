import { dampingRatio, evaluateSpring } from "../platform/springPhysics";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable } from "../../test/waapi";
import {
  animateSpring,
  createSpringSlot,
  launchVelocity,
  playOverlaySpring,
  projectMomentum,
  REST_OVERLAY,
  REST_UNIT,
  settleMs,
  SPRING_CONTROL,
  SPRING_FLICK,
  SPRING_OVERLAY_IN,
  SPRING_OVERLAY_OUT,
  SPRING_UI,
  springChannels,
  VelocityTracker,
  type SpringPreset,
} from "./spring";
import { prefersReducedMotion } from "../platform/media";
import { must } from "../../test/assert";

const UNDER: SpringPreset = { stiffness: 200, damping: 10, mass: 1 };
const OVER: SpringPreset = { stiffness: 100, damping: 40, mass: 1 };

describe("spring math", () => {
  it("keeps SPRING_UI critically damped with zero overshoot and SPRING_FLICK lightly underdamped", () => {
    expect(Math.abs(dampingRatio(SPRING_UI) - 1)).toBeLessThan(1e-6);
    expect(dampingRatio(SPRING_FLICK)).toBeCloseTo(0.82, 2);
    for (const preset of [SPRING_UI, OVER]) {
      for (let t = 0; t < 3; t += 0.01)
        expect(evaluateSpring(preset, 400, 0, t)[0]).toBeGreaterThanOrEqual(0);
    }
    let min = 0;
    for (let t = 0; t < 2; t += 0.005)
      min = Math.min(min, evaluateSpring(SPRING_FLICK, 100, 0, t)[0]);
    expect(min).toBeLessThan(0);
    expect(min).toBeGreaterThan(-2);
  });

  it.each([SPRING_UI, SPRING_FLICK, OVER, UNDER])(
    "is framerate-independent and settles huge background-tab steps",
    (preset) => {
      const stepN = (steps: number, dt: number) => {
        let x = -240;
        let v = 900;
        for (let i = 0; i < steps; i++) [x, v] = evaluateSpring(preset, x, v, dt);
        return x;
      };
      const at60 = stepN(10, 1 / 60);
      const at120 = stepN(20, 1 / 120);
      const jumped = stepN(1, 1 / 6);
      expect(Math.abs(at120 - at60)).toBeLessThan(1e-9);
      expect(Math.abs(jumped - at60)).toBeLessThan(1e-9);

      const [bgX, bgV] = evaluateSpring(preset, 200, 5000, 30);
      expect(Math.abs(bgX)).toBeLessThan(1e-9);
      expect(Math.abs(bgV)).toBeLessThan(1e-9);
      expect(evaluateSpring(preset, -80, 0, Infinity)).toEqual([0, 0]);
    },
  );

  it("steps VelocityTracker, momentum projection, and settleMs", () => {
    const vt = new VelocityTracker();
    vt.add(0, 0, 0);
    vt.add(300, 0, 30);
    expect(vt.velocity(40).vx).toBeCloseTo(10000, 6);
    expect(vt.velocity(200)).toEqual({ vx: 0, vy: 0 });

    const gapped = new VelocityTracker();
    gapped.add(0, 0, 16);
    gapped.add(40, 0, 66);
    gapped.add(123.7, 0, 153);
    expect(gapped.velocity(158).vx).toBeCloseTo(((123.7 - 40) / 87) * 1000, 4);
    expect(gapped.displacement(158).dx).toBeCloseTo(83.7, 4);
    expect(gapped.velocity(250)).toEqual({ vx: 0, vy: 0 });

    const shortSpan = new VelocityTracker();
    shortSpan.add(170, 0, 116);
    shortSpan.add(260, 0, 236);
    shortSpan.add(258, 0, 241);
    expect(shortSpan.velocity(241).vx).toBeCloseTo(((258 - 170) / 125) * 1000, 4);
    expect(shortSpan.displacement(241).dx).toBeCloseTo(88, 4);

    const fastReverse = new VelocityTracker();
    fastReverse.add(170, 0, 116);
    fastReverse.add(260, 0, 236);
    fastReverse.add(240, 0, 244);
    expect(fastReverse.velocity(249).vx).toBeCloseTo(-2500, 4);
    expect(fastReverse.displacement(249).dx).toBeCloseTo(-20, 4);

    const stale = new VelocityTracker();
    stale.add(0, 0, 0);
    stale.add(100, 0, 185);
    expect(stale.velocity(190)).toEqual({ vx: 0, vy: 0 });

    expect(projectMomentum(0, 1000)).toBeCloseTo(499, 9);
    expect(settleMs(SPRING_UI, 0.2, 1)).toBe(0);
    expect(settleMs({ stiffness: 1, damping: 0.001, mass: 1 }, 400, 0)).toBe(2000);
    const overlayExitMs = settleMs(SPRING_UI, 1, 0, REST_OVERLAY);
    expect(overlayExitMs).toBeLessThan(400);
    expect(evaluateSpring(SPRING_UI, 1, 0, overlayExitMs / 1000)[0]).toBeLessThan(2 / 255);
  });

  it("launches overlay springs as a monotone ease-out that clears 95% in and 5% out within the overlay budget", () => {
    const at = (preset: SpringPreset, from: number, to: number, velocity: number, ms: number) =>
      to + evaluateSpring(preset, from - to, velocity, ms / 1000)[0];
    const msTo = (
      preset: SpringPreset,
      from: number,
      to: number,
      velocity: number,
      threshold: number,
    ) => {
      for (let ms = 0; ms <= 1000; ms++) {
        const value = at(preset, from, to, velocity, ms);
        if (to > from ? value >= threshold : value <= threshold) return ms;
      }
      return Infinity;
    };
    const launchIn = launchVelocity(SPRING_OVERLAY_IN, 0, 1);
    const launchOut = launchVelocity(SPRING_OVERLAY_OUT, 1, 0);
    const enterSettle = settleMs(SPRING_OVERLAY_IN, -1, launchIn, REST_UNIT);
    const exitSettle = settleMs(SPRING_OVERLAY_OUT, 1, launchOut, REST_OVERLAY);

    expect(Math.abs(dampingRatio(SPRING_OVERLAY_IN) - 1)).toBeLessThan(1e-6);
    expect(Math.abs(dampingRatio(SPRING_OVERLAY_OUT) - 1)).toBeLessThan(1e-6);
    expect(Math.abs(dampingRatio(SPRING_CONTROL) - 1)).toBeLessThan(1e-6);

    expect(enterSettle).toBeGreaterThanOrEqual(210);
    expect(enterSettle).toBeLessThanOrEqual(245);
    expect(exitSettle).toBeGreaterThanOrEqual(145);
    expect(exitSettle).toBeLessThanOrEqual(165);
    expect(exitSettle).toBeLessThan(enterSettle);

    expect(msTo(SPRING_OVERLAY_IN, 0, 1, launchIn, 0.95)).toBeLessThanOrEqual(95);
    expect(msTo(SPRING_OVERLAY_OUT, 1, 0, launchOut, 0.05)).toBeLessThanOrEqual(85);
    expect(at(SPRING_OVERLAY_IN, 0, 1, launchIn, 16)).toBeGreaterThan(0.4);
    expect(at(SPRING_UI, 0, 1, 0, 16)).toBeLessThan(0.05);

    expect(settleMs(SPRING_CONTROL, 18, 0)).toBeLessThanOrEqual(280);
    expect(settleMs(SPRING_CONTROL, -1, 0, REST_OVERLAY)).toBeLessThanOrEqual(280);

    for (const [preset, velocity] of [
      [SPRING_OVERLAY_IN, launchIn],
      [SPRING_CONTROL, 0],
    ] as const) {
      let last = 0;
      for (let ms = 1; ms <= 600; ms++) {
        const value = at(preset, 0, 1, velocity, ms);
        expect(value).toBeGreaterThanOrEqual(last);
        expect(value).toBeLessThanOrEqual(1);
        last = value;
      }
    }
  });

  it("handles degenerate time, heavily overdamped presets, invalid presets, and division-by-zero boundaries cleanly", () => {
    expect(evaluateSpring(SPRING_UI, 100, 0, Number.POSITIVE_INFINITY)).toEqual([0, 0]);
    expect(evaluateSpring(SPRING_UI, 100, 0, Number.NaN)).toEqual([0, 0]);
    expect(evaluateSpring(SPRING_UI, 100, 0, -1e6)).toEqual([100, 0]);
    expect(evaluateSpring({ stiffness: 0, damping: 10, mass: 1 }, 100, 0, 0.1)).toEqual([0, 0]);
    expect(evaluateSpring({ stiffness: 100, damping: 10, mass: 0 }, 100, 0, 0.1)).toEqual([0, 0]);
    expect(dampingRatio({ stiffness: 0, damping: 10, mass: 1 })).toBe(1);
    expect(launchVelocity({ stiffness: 100, damping: 10, mass: 0 }, 0, 1)).toBe(0);

    const [ox, ov] = evaluateSpring({ stiffness: 1, damping: 2e9, mass: 1 }, 100, 0, 1);
    expect(Number.isFinite(ox) && Number.isFinite(ov)).toBe(true);
    expect(Math.abs(ox)).toBeLessThanOrEqual(100);

    expect(projectMomentum(40, 1000, 1)).toBe(40);
    expect(projectMomentum(40, 1000, 0)).toBe(40);

    const zeroWindow = new VelocityTracker(0);
    zeroWindow.add(0, 0, 100);
    zeroWindow.add(50, 0, 100);
    expect(zeroWindow.velocity(100)).toEqual({ vx: 0, vy: 0 });
    expect(zeroWindow.displacement(100)).toEqual({ dx: 0, dy: 0 });
  });
});

describe("animateSpring", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reads reduced motion live and treats a missing window or matchMedia as full motion", () => {
    expect(prefersReducedMotion()).toBe(false);
    vi.stubGlobal("window", {});
    expect(prefersReducedMotion()).toBe(false);
    const media = { matches: true };
    vi.stubGlobal("window", {
      matchMedia: (query: string) => (query === "(prefers-reduced-motion: reduce)" ? media : null),
    });
    expect(prefersReducedMotion()).toBe(true);
    media.matches = false;
    expect(prefersReducedMotion()).toBe(false);
  });

  const translate = (values: readonly number[]): Keyframe => ({
    transform: `translate3d(${values[0]}px, 0, 0)`,
  });

  it("settles all layers once on external cancellation and stays silent on stop", () => {
    const panel = new FakeAnimatable();
    const scrim = new FakeAnimatable();
    const onRest = vi.fn();
    const start = () =>
      animateSpring({
        channels: [{ from: 0, to: 120 }],
        layers: [panel, scrim].map((el) => ({ el, pose: translate })),
        reducedMotion: () => false,
        onRest,
      });
    const handle = start();
    const staleFinish = panel.last()!.onfinish;
    panel.last()!.cancel();
    staleFinish?.();
    expect(scrim.last()!.cancelled).toBe(true);
    expect(handle.isRunning()).toBe(false);
    expect(onRest).toHaveBeenCalledTimes(1);
    start().stop();
    expect(onRest).toHaveBeenCalledTimes(1);
  });

  it("samples the curve into keyframes instead of a linear() easing", () => {
    const el = new FakeAnimatable();
    animateSpring({
      channels: [{ from: 0, to: 120 }],
      layers: [{ el, pose: translate }],
      reducedMotion: () => false,
    });
    expect(el.last()!.options.easing).toBe("linear");
    expect(el.last()!.keyframes.length).toBeGreaterThan(20);
    expect([el.last()!.keyframes[0], el.last()!.keyframes.at(-1)]).toEqual([
      translate([0]),
      translate([120]),
    ]);
  });

  it("retargets continuously from animation clock, cancels sibling layers, ignores stale finish, and respects reduced motion", () => {
    const el = new FakeAnimatable();
    const first = animateSpring({
      channels: [{ from: 0, to: 200 }],
      layers: [{ el, pose: translate }],
      reducedMotion: () => false,
    });
    el.last()!.seek(90);
    const live = first.stop();
    expect(must(el.animations[0]).cancelled).toBe(true);
    animateSpring({
      channels: springChannels(live, [0]),
      layers: [{ el, pose: translate }],
      reducedMotion: () => false,
    });
    expect(el.last()!.keyframes[0]).toEqual(translate([must(live.value[0])]));

    const a = new FakeAnimatable();
    const b = new FakeAnimatable();
    const onRest = vi.fn();
    animateSpring({
      channels: [{ from: 0, to: 1, rest: REST_UNIT }],
      layers: [
        { el: a, pose: ([o]) => ({ opacity: o }) },
        { el: b, pose: ([o]) => ({ opacity: 1 - must(o) }) },
      ],
      reducedMotion: () => false,
      onRest,
    });
    a.last()!.finish();
    expect(onRest).toHaveBeenCalledTimes(1);
    expect(b.last()!.cancelled).toBe(true);

    const stale = vi.fn();
    const stopped = animateSpring({
      channels: [{ from: 0, to: 1, rest: REST_UNIT }],
      layers: [{ el: a, pose: ([o]) => ({ opacity: o }) }],
      reducedMotion: () => false,
      onRest: stale,
    });
    const handler = a.last()!.onfinish as () => void;
    stopped.stop();
    handler();
    expect(stale).not.toHaveBeenCalled();

    const reducedEl = new FakeAnimatable();
    const reducedRest = vi.fn();
    animateSpring({
      channels: [{ from: 0, to: 80 }],
      layers: [{ el: reducedEl, pose: translate }],
      reducedMotion: () => true,
      onRest: reducedRest,
    });
    expect(reducedEl.animations).toHaveLength(0);
    expect(reducedRest).toHaveBeenCalledTimes(1);
  });

  it("carries live momentum when a launched overlay reverses mid-flight instead of relaunching", () => {
    const el = new FakeAnimatable();
    const pose = ([o]: readonly number[]): Keyframe => ({ opacity: o });
    const enter = animateSpring({
      channels: [
        { from: 0, to: 1, velocity: launchVelocity(SPRING_OVERLAY_IN, 0, 1), rest: REST_UNIT },
      ],
      layers: [{ el, pose }],
      preset: SPRING_OVERLAY_IN,
      reducedMotion: () => false,
    });
    el.last()!.seek(40);
    const live = enter.stop();
    expect(live.value[0]).toBeGreaterThan(0.6);
    expect(live.velocity[0]).toBeGreaterThan(0);

    animateSpring({
      channels: springChannels(live, [0], REST_OVERLAY),
      layers: [{ el, pose }],
      preset: SPRING_OVERLAY_OUT,
      reducedMotion: () => false,
    });
    const frames = el.last()!.keyframes.map((frame) => Number(frame.opacity));
    expect(frames[0]).toBeCloseTo(must(live.value[0]), 4);
    expect(frames[1]).toBeGreaterThan(must(frames[0]));
    expect(frames.at(-1)).toBe(0);
    expect(Math.min(...frames)).toBeGreaterThanOrEqual(0);
  });

  it("samples a multi-layer spring trajectory once per frame and skips sampling under reduced motion", () => {
    const a = new FakeAnimatable();
    const b = new FakeAnimatable();
    const seenA: (readonly number[])[] = [];
    const seenB: (readonly number[])[] = [];
    animateSpring({
      channels: [
        { from: 0, to: 1, rest: REST_UNIT },
        { from: 10, to: 50, rest: REST_UNIT },
      ],
      layers: [
        {
          el: a,
          pose: (values) => {
            seenA.push(values);
            return { opacity: values[0] };
          },
        },
        {
          el: b,
          pose: (values) => {
            seenB.push(values);
            return { transform: `translate3d(${values[1]}px, 0, 0)` };
          },
        },
      ],
      reducedMotion: () => false,
    });
    expect(seenA.length).toBeGreaterThan(20);
    expect(seenB.length).toBe(seenA.length);
    for (let i = 0; i < seenA.length; i++) {
      expect(seenB[i]).toBe(seenA[i]);
    }

    const reducedPose = vi.fn(() => ({ opacity: 1 }));
    animateSpring({
      channels: [{ from: 0, to: 1, rest: REST_UNIT }],
      layers: [{ el: a, pose: reducedPose }],
      reducedMotion: () => true,
    });
    expect(reducedPose).not.toHaveBeenCalled();
  });
});

describe("playOverlaySpring", () => {
  it("launches from rest, skips redundant targets, and reverses mid-flight with preserved velocity", () => {
    const el = new FakeAnimatable();
    const slot = createSpringSlot();
    const pose = ([o]: readonly number[]): Keyframe => ({ opacity: o });
    const onStart = vi.fn();
    const onRest = vi.fn();

    const first = playOverlaySpring({
      slot,
      open: true,
      preset: SPRING_OVERLAY_IN,
      launch: true,
      layers: [{ el, pose }],
      reducedMotion: () => false,
      onStart,
      onRest,
    });
    expect(first?.isRunning()).toBe(true);
    expect(onStart).toHaveBeenCalledTimes(1);

    expect(
      playOverlaySpring({
        slot,
        open: true,
        preset: SPRING_OVERLAY_IN,
        launch: true,
        layers: [{ el, pose }],
        reducedMotion: () => false,
        onStart,
        onRest,
      }),
    ).toBeNull();
    expect(onStart).toHaveBeenCalledTimes(1);

    const stopSpy = vi.spyOn(first!, "stop");
    el.last()!.seek(40);
    const expected = first!.state();
    const second = playOverlaySpring({
      slot,
      open: false,
      preset: SPRING_OVERLAY_OUT,
      launch: true,
      layers: [{ el, pose }],
      reducedMotion: () => false,
      onStart,
      onRest,
    });
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(second?.isRunning()).toBe(true);
    expect(onStart).toHaveBeenCalledTimes(2);
    const frames = el.last()!.keyframes.map((frame) => Number(frame.opacity));
    expect(frames[0]).toBeCloseTo(must(expected.value[0]), 4);
    expect(frames[1]).toBeGreaterThan(must(frames[0]));
    expect(frames.at(-1)).toBe(0);
    el.last()!.finish();
    expect(onRest).toHaveBeenCalledTimes(1);
    expect(slot.current()).toBeNull();
  });
});

describe("createSpringSlot", () => {
  const pose = ([x]: readonly number[]): Keyframe => ({ transform: `translate3d(${x}px, 0, 0)` });
  const run = (
    el: FakeAnimatable | undefined,
    to: number,
    onRest: () => void,
    reduced = false,
  ) => ({
    channels: [{ from: 0, to }],
    layers: [{ el, pose }],
    reducedMotion: () => reduced,
    onRest,
  });

  it.each([
    ["reduced motion", new FakeAnimatable(), 80, true],
    ["no element to animate", undefined, 80, false],
    ["nothing to travel", new FakeAnimatable(), 0, false],
  ])(
    "rests once and holds nothing when a spring settles before play returns: %s",
    (_, el, to, reduced) => {
      const slot = createSpringSlot();
      const onRest = vi.fn(() => expect(slot.current()).toBeNull());
      expect(slot.play(run(el, to, onRest, reduced)).isRunning()).toBe(false);
      expect(onRest).toHaveBeenCalledTimes(1);
      expect([slot.current(), slot.stop()]).toEqual([null, null]);
    },
  );

  it("replaces a running spring without resting it, and lets only the latest one rest", () => {
    const el = new FakeAnimatable();
    const slot = createSpringSlot();
    const [first, second] = [vi.fn(), vi.fn()];
    slot.play(run(el, 80, first));
    const stale = el.last()!.onfinish as () => void;
    const next = slot.play(run(el, 120, second));
    expect(must(el.animations[0]).cancelled).toBe(true);
    stale();
    expect([first.mock.calls.length, slot.current()]).toEqual([0, next]);

    el.last()!.finish();
    expect([first.mock.calls.length, second.mock.calls.length, slot.current()]).toEqual([
      0,
      1,
      null,
    ]);
  });

  it("returns the live pose from stop and never rests a stopped spring", () => {
    const el = new FakeAnimatable();
    const slot = createSpringSlot();
    const onRest = vi.fn();
    slot.play(run(el, 80, onRest));
    el.last()!.seek(60);
    const live = slot.stop()!;
    expect(live.value[0]).toBeGreaterThan(0);
    expect(live.value[0]).toBeLessThan(80);
    expect([slot.current(), onRest.mock.calls.length]).toEqual([null, 0]);
  });

  it.each([true, false])(
    "keeps a spring that onRest starts, whether the first one ran or not (reduced: %s)",
    (reduced) => {
      const el = new FakeAnimatable();
      const slot = createSpringSlot();
      slot.play(run(el, 80, () => slot.play(run(el, 0.6, () => {})), reduced));
      if (!reduced) el.last()!.finish();
      expect(slot.current()?.target()).toEqual([0.6]);
    },
  );
});
