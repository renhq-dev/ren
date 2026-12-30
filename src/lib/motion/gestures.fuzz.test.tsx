import { evaluateSpring } from "../platform/springPhysics";
import { expect, it, vi } from "vitest";
import { runSeeded } from "../../test/prng";
import { FakeAnimatable } from "../../test/waapi";
import { bindFloatingNoticeDrag } from "./gestures";
import { REST_PX, SPRING_CONTROL, SPRING_FLICK, SPRING_UI, VelocityTracker } from "./spring";

it("does not let invalid samples poison the next release", () => {
  const tracker = new VelocityTracker();
  tracker.add(0, 0, 0);
  tracker.add(NaN, 10, 10);
  expect(tracker.velocity()).toEqual({ vx: 0, vy: 0 });
  tracker.add(20, 0, 20);
  expect(tracker.velocity()).toEqual({ vx: 1000, vy: 0 });
});

it("keeps velocity finite across repeated, reversed and invalid samples", () =>
  runSeeded("velocity", 0x892d, (rng) => {
    const tracker = new VelocityTracker();
    let now = 0;
    const coord = () => rng.pick([NaN, Infinity, -1e9, 1e9, rng.int(1500)]);
    for (let i = 0; i < 800; i++) {
      now += rng.pick([-10, 0, 0.001, 8, 25, 200]);
      tracker.add(coord(), coord(), rng.bool(0.1) ? NaN : now);
      const { vx, vy } = tracker.velocity();
      const { dx, dy } = tracker.displacement();
      expect([vx, vy, dx, dy].every(Number.isFinite)).toBe(true);
      if (rng.bool(0.05)) tracker.reset();
    }
    tracker.reset();
    expect(tracker.velocity()).toEqual({ vx: 0, vy: 0 });
  }));

it("settles even after very short frames, stalls and extreme flicks", () =>
  runSeeded("spring stepping", 0xd0f7, (rng) => {
    for (let i = 0; i < 150; i++) {
      const preset = rng.pick([
        SPRING_UI,
        SPRING_FLICK,
        SPRING_CONTROL,
        { ...SPRING_UI, damping: 45 },
      ]);
      let x = rng.int(10000) - 5000;
      let v = (rng.next() - 0.5) * 1e10;
      for (let frame = 0; frame < 240; frame++) {
        const dt = frame < 10 ? rng.pick([0, 1e-12, 1 / 120, 1 / 30, 1e12]) : 1 / 60;
        [x, v] = evaluateSpring(preset, x, v, dt);
        if (!Number.isFinite(x) || !Number.isFinite(v))
          throw new Error(`Non-finite frame ${frame}`);
        if (Math.abs(x) <= REST_PX.restDelta && Math.abs(v) <= REST_PX.restSpeed) break;
      }
      expect(Math.abs(x)).toBeLessThanOrEqual(REST_PX.restDelta);
      expect(Math.abs(v)).toBeLessThanOrEqual(REST_PX.restSpeed);
    }
  }));

it("cancels and re-grabs axis drags without leaving a held or flying notice", () =>
  runSeeded("notice drag", 0x7621, (rng) => {
    vi.useFakeTimers();
    const noticeEl = document.createElement("div");
    document.body.append(noticeEl);
    const animator = new FakeAnimatable();
    Object.assign(noticeEl, { animate: animator.animate.bind(animator) });
    const onDismiss = vi.fn();
    const dispose = bindFloatingNoticeDrag({ noticeEl, onDismiss });
    try {
      for (let id = 1; id <= 60; id++) {
        const send = (type: string, y: number, pointerId = id) =>
          noticeEl.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              isPrimary: true,
              pointerId,
              pointerType: "touch",
              clientY: y,
            }),
          );
        send("pointerdown", 0);
        send("pointermove", -40);
        for (let j = 0; j < 5; j++) {
          vi.advanceTimersByTime(rng.pick([0, 1, 16, 32]));
          send("pointermove", rng.int(800) - 400, rng.bool(0.2) ? id + 1 : id);
          expect(noticeEl.style.transform).not.toMatch(/NaN|Infinity/);
        }
        send("pointercancel", 0);
        expect(noticeEl.dataset.swiping).toBeUndefined();
        expect(animator.running.size).toBeLessThanOrEqual(1);
        if (rng.bool()) animator.last()?.finish();
        else animator.last()?.seek(rng.int(100));
      }
      animator.last()?.finish();
      expect(animator.animations.length).toBeGreaterThan(30);
      expect(animator.running.size).toBe(0);
      expect(noticeEl.dataset.gliding).toBeUndefined();
      expect(noticeEl.style.transform).toBe("");
      expect(onDismiss).not.toHaveBeenCalled();
    } finally {
      dispose();
      noticeEl.remove();
      vi.useRealTimers();
    }
  }));
