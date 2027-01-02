import { describe, expect, it, vi } from "vitest";
import {
  createGlassSheen,
  SHEEN_PROXIMITY_PX,
  SHEEN_QUERIES,
  SHEEN_SCROLL_COOLDOWN_MS,
  type SheenHost,
  type SheenTarget,
} from "./glassSheen";

type Listener = (event: unknown) => void;
function fakeHost(
  initial: {
    hover?: boolean;
    reducedMotion?: boolean;
    reducedTransparency?: boolean;
    dataset?: Record<string, string | undefined>;
    nodeType?: number;
  } = {},
) {
  const listeners = new Map<string, Set<Listener>>();
  const media = new Map<string, { matches: boolean; listeners: Set<Listener> }>([
    [SHEEN_QUERIES.hover, { matches: initial.hover ?? true, listeners: new Set() }],
    [
      SHEEN_QUERIES.reducedMotion,
      { matches: initial.reducedMotion ?? false, listeners: new Set() },
    ],
    [
      SHEEN_QUERIES.reducedTransparency,
      { matches: initial.reducedTransparency ?? false, listeners: new Set() },
    ],
  ]);
  const frames = new Map<number, () => void>();
  let next = 1;
  let requested = 0;
  const host = {
    addEventListener: (t: string, fn: Listener) =>
      (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(fn),
    removeEventListener: (t: string, fn: Listener) => void listeners.get(t)?.delete(fn),
    matchMedia: (q: string) => {
      const e = media.get(q)!;
      return {
        get matches() {
          return e.matches;
        },
        addEventListener: (_: string, fn: Listener) => void e.listeners.add(fn),
        removeEventListener: (_: string, fn: Listener) => void e.listeners.delete(fn),
      };
    },
    requestAnimationFrame: (fn: () => void) => (requested++, frames.set(next, fn), next++),
    cancelAnimationFrame: (id: number) => void frames.delete(id),
    document: initial.dataset
      ? {
          documentElement: {
            dataset: initial.dataset,
            ...(initial.nodeType !== undefined ? { nodeType: initial.nodeType } : {}),
          },
        }
      : undefined,
  } as unknown as SheenHost;
  return {
    host,
    listeners: () => [...listeners.values()].reduce((s, set) => s + set.size, 0),
    get requested() {
      return requested;
    },
    flush: () => {
      const list = [...frames.values()];
      frames.clear();
      for (const fn of list) fn();
    },
    emit: (t: string, ev: object) => {
      for (const fn of listeners.get(t) ?? []) fn(ev);
    },
    move: (x: number, y: number, pointerType = "mouse") => {
      for (const fn of listeners.get("pointermove") ?? [])
        fn({ clientX: x, clientY: y, pointerType });
    },
    setMedia: (q: string, matches: boolean) => {
      const e = media.get(q)!;
      e.matches = matches;
      for (const fn of e.listeners) fn({ matches });
    },
  };
}
function fakeEl(left: number, top: number, width: number, height: number, withBeam = false) {
  const props = new Map<string, string>();
  const writes: [string, string | null][] = [];
  const beamProps = new Map<string, string>();
  const beamWrites: [string, string | null][] = [];
  let reads = 0;
  const beam = withBeam
    ? {
        style: {
          setProperty: (n: string, v: string) => (beamProps.set(n, v), beamWrites.push([n, v])),
          removeProperty: (n: string) => (beamProps.delete(n), beamWrites.push([n, null]), ""),
        },
      }
    : null;
  const el: SheenTarget = {
    getBoundingClientRect: () => (
      reads++,
      { left, top, right: left + width, bottom: top + height, width, height }
    ),
    style: {
      setProperty: (n, v) => (props.set(n, v), writes.push([n, v])),
      removeProperty: (n) => (props.delete(n), writes.push([n, null]), ""),
    },
    firstElementChild: beam,
  };
  return {
    el,
    props,
    writes,
    beamProps,
    beamWrites,
    get reads() {
      return reads;
    },
  };
}

describe("glassSheen", () => {
  it("gates on hover/reducedMotion/reducedTransparency/touch and tears down listeners when last surface unmounts", () => {
    const noHover = fakeHost({ hover: false });
    const s0 = createGlassSheen(noHover.host);
    s0.register(fakeEl(0, 0, 40, 40).el);
    expect([s0.listening, noHover.listeners()]).toEqual([false, 0]);
    noHover.setMedia(SHEEN_QUERIES.hover, true);
    expect([s0.listening, noHover.listeners()]).toEqual([true, 4]);

    const env = fakeHost();
    const s = createGlassSheen(env.host);
    const pill = fakeEl(100, 100, 40, 40, true);
    const stop = s.register(pill.el);
    env.move(10, 10, "touch");
    expect(env.requested).toBe(0);
    env.move(120, 120);
    env.flush();
    expect(pill.beamProps.get("opacity")).toBe("1");
    expect(pill.props.size).toBe(0);
    env.setMedia(SHEEN_QUERIES.reducedMotion, true);
    expect([s.listening, env.listeners(), pill.beamProps.size]).toEqual([false, 0, 0]);
    env.setMedia(SHEEN_QUERIES.reducedMotion, false);
    stop();
    expect([s.size, s.listening, env.listeners()]).toEqual([0, false, 0]);
  });

  it("coalesces bursts into one rAF, writes only deltas within reach, and clears on leave/blur/unmount", () => {
    const env = fakeHost();
    const s = createGlassSheen(env.host);
    const near = fakeEl(100, 100, 40, 40, true);
    const far = fakeEl(100 + 40 + SHEEN_PROXIMITY_PX + 1, 100, 40, 40, true);
    const stopNear = s.register(near.el);
    s.register(far.el);
    env.move(101, 101);
    env.move(120, 120);
    env.flush();
    expect([
      near.reads,
      near.writes,
      near.beamProps.get("transform"),
      near.beamProps.get("opacity"),
      far.beamWrites,
    ]).toEqual([1, [], "translate3d(20px, 20px, 0)", "1", []]);
    near.beamWrites.length = 0;
    env.move(120, 125);
    env.flush();
    expect(near.beamWrites).toEqual([["transform", "translate3d(20px, 25px, 0)"]]);
    env.emit("blur", {});
    env.flush();
    expect(near.beamProps.get("opacity")).toBe("0");
    stopNear();
    expect(near.beamProps.size).toBe(0);
  });

  it("sleeps inside perimeter surface center and lights near all four edges only", () => {
    const env = fakeHost();
    const s = createGlassSheen(env.host);
    const stage = fakeEl(0, 0, 1000, 800, true);
    s.register(stage.el, { perimeter: true });
    env.move(500, 400);
    env.flush();
    expect(stage.beamWrites).toEqual([]);
    env.move(SHEEN_PROXIMITY_PX, 400);
    env.flush();
    expect([stage.beamProps.get("opacity"), stage.beamProps.get("transform")]).toEqual([
      "1",
      `translate3d(${SHEEN_PROXIMITY_PX}px, 400px, 0)`,
    ]);
    stage.beamWrites.length = 0;
    env.move(500, 400);
    env.flush();
    expect(stage.beamWrites).toEqual([["opacity", "0"]]);
  });

  it("gates pointermove reads and writes during active scroll plus 150ms cooldown", () => {
    vi.useFakeTimers();
    try {
      const env = fakeHost();
      const s = createGlassSheen(env.host);
      const pill = fakeEl(100, 100, 40, 40, true);
      s.register(pill.el);

      env.move(110, 110);
      env.emit("scroll", {});
      env.flush();
      expect([pill.reads, pill.beamWrites]).toEqual([0, []]);

      env.move(120, 120);
      env.flush();
      expect([pill.reads, pill.beamWrites]).toEqual([0, []]);

      vi.advanceTimersByTime(SHEEN_SCROLL_COOLDOWN_MS - 1);
      env.move(122, 122);
      env.flush();
      expect([pill.reads, pill.beamWrites]).toEqual([0, []]);

      vi.advanceTimersByTime(1);
      env.move(124, 124);
      env.flush();
      expect([
        pill.reads,
        pill.writes,
        pill.beamProps.get("transform"),
        pill.beamProps.get("opacity"),
      ]).toEqual([1, [], "translate3d(24px, 24px, 0)", "1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drives rail beams with compositor-only transform/opacity, quadratic falloff, chord scaleY, and zero custom-property writes", () => {
    vi.useFakeTimers();
    try {
      const env = fakeHost();
      const s = createGlassSheen(env.host);
      const rail = fakeEl(300, 100, 1, 800, true);
      const stop = s.register(rail.el, { rail: true });

      env.move(300 + 1 + SHEEN_PROXIMITY_PX + 1, 400);
      env.flush();
      expect([rail.writes, rail.beamWrites]).toEqual([[], []]);

      env.move(300, 400);
      env.flush();
      expect([
        rail.props.get("opacity"),
        rail.props.has("--go"),
        rail.props.has("--gx"),
        rail.props.has("--gy"),
        rail.beamProps.get("transform"),
        rail.beamProps.get("opacity"),
      ]).toEqual(["1", false, false, false, "translate3d(0, 300px, 0) scaleY(1.000)", "1.000"]);

      rail.writes.length = 0;
      rail.beamWrites.length = 0;
      env.move(300, 400);
      env.flush();
      expect([rail.writes, rail.beamWrites]).toEqual([[], []]);

      const halfDx = 70;
      const expectedScale = "0.917";
      env.move(300 + 1 + halfDx, 450);
      env.flush();
      expect([rail.writes, rail.beamProps.get("transform"), rail.beamProps.get("opacity")]).toEqual(
        [[], `translate3d(0, 350px, 0) scaleY(${expectedScale})`, "0.250"],
      );

      rail.writes.length = 0;
      rail.beamWrites.length = 0;
      env.move(300 + 1 + halfDx, 470);
      env.flush();
      expect([rail.writes, rail.beamWrites]).toEqual([
        [],
        [["transform", `translate3d(0, 370px, 0) scaleY(${expectedScale})`]],
      ]);

      rail.writes.length = 0;
      rail.beamWrites.length = 0;
      const readsBeforeScroll = rail.reads;
      env.emit("scroll", {});
      env.move(300, 480);
      env.flush();
      expect([rail.reads, rail.writes, rail.beamWrites]).toEqual([readsBeforeScroll, [], []]);
      vi.advanceTimersByTime(SHEEN_SCROLL_COOLDOWN_MS);

      env.emit("pointerout", { relatedTarget: null });
      env.flush();
      expect(rail.props.get("opacity")).toBe("0");

      env.move(300, 480);
      env.flush();
      expect(rail.props.get("opacity")).toBe("1");

      env.emit("blur", {});
      env.flush();
      expect(rail.props.get("opacity")).toBe("0");

      stop();
      expect([rail.props.size, rail.beamProps.size]).toEqual([0, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drives horizontal header rail beams along x with chord scaleX and dy proximity falloff", () => {
    const env = fakeHost();
    const s = createGlassSheen(env.host);
    const rail = fakeEl(260, 52, 900, 1, true);
    const stop = s.register(rail.el, { rail: "horizontal" });

    env.move(500, 52 + 1 + SHEEN_PROXIMITY_PX + 1);
    env.flush();
    expect([rail.writes, rail.beamWrites]).toEqual([[], []]);

    env.move(500, 52);
    env.flush();
    expect([
      rail.props.get("opacity"),
      rail.beamProps.get("transform"),
      rail.beamProps.get("opacity"),
    ]).toEqual(["1", "translate3d(240px, 0, 0) scaleX(1.000)", "1.000"]);

    rail.writes.length = 0;
    rail.beamWrites.length = 0;
    env.move(540, 52 + 1 + 70);
    env.flush();
    expect([rail.writes, rail.beamProps.get("transform"), rail.beamProps.get("opacity")]).toEqual([
      [],
      "translate3d(280px, 0, 0) scaleX(0.917)",
      "0.250",
    ]);

    stop();
    expect([rail.props.size, rail.beamProps.size]).toEqual([0, 0]);
  });

  it("detaches and clears styles on macOS non-vibrant windows and reacts to vibrancy mutations", () => {
    const observers: Array<() => void> = [];
    class FakeObserver {
      private readonly cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observers.push(this.cb);
      }
      disconnect() {
        const idx = observers.indexOf(this.cb);
        if (idx >= 0) observers.splice(idx, 1);
      }
    }
    vi.stubGlobal("MutationObserver", FakeObserver);
    try {
      const dataset: Record<string, string | undefined> = { shell: "macos" };
      const env = fakeHost({ dataset, nodeType: 1 });
      const s = createGlassSheen(env.host);
      const pill = fakeEl(100, 100, 40, 40, true);
      const stop = s.register(pill.el);

      expect([s.listening, env.listeners(), observers.length]).toEqual([false, 0, 1]);

      dataset.vibrancy = "true";
      for (const cb of observers) cb();
      expect([s.listening, env.listeners()]).toEqual([true, 4]);

      env.move(120, 120);
      env.flush();
      expect(pill.beamProps.get("opacity")).toBe("1");

      delete dataset.vibrancy;
      for (const cb of observers) cb();
      expect([s.listening, env.listeners(), pill.beamProps.size]).toEqual([false, 0, 0]);

      stop();
      expect(observers).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("skips scheduling and cancels pending frames during active pointer drags (buttons !== 0)", () => {
    const env = fakeHost();
    const s = createGlassSheen(env.host);
    const pill = fakeEl(100, 100, 40, 40, true);
    const stop = s.register(pill.el);

    env.move(110, 110);
    expect(env.requested).toBe(1);
    env.emit("pointermove", { clientX: 115, clientY: 115, pointerType: "mouse", buttons: 1 });
    env.flush();
    expect([pill.reads, pill.beamWrites.length]).toEqual([0, 0]);

    env.emit("pointermove", { clientX: 120, clientY: 120, pointerType: "mouse", buttons: 1 });
    env.flush();
    expect([env.requested, pill.reads, pill.beamWrites.length]).toEqual([1, 0, 0]);

    env.emit("pointermove", { clientX: 120, clientY: 120, pointerType: "mouse", buttons: 0 });
    env.flush();
    expect([pill.reads, pill.beamProps.get("opacity")]).toEqual([1, "1"]);

    stop();
  });

  it("drives spot rims by default with compositor-only transform/opacity and zero custom-property writes", () => {
    const env = fakeHost();
    const s = createGlassSheen(env.host);
    const rim = fakeEl(100, 200, 500, 80, true);
    const stop = s.register(rim.el);

    env.move(140, 230);
    env.flush();
    expect([rim.writes, rim.beamProps.get("transform"), rim.beamProps.get("opacity")]).toEqual([
      [],
      "translate3d(40px, 30px, 0)",
      "1",
    ]);

    rim.beamWrites.length = 0;
    env.move(155, 235);
    env.flush();
    expect(rim.beamWrites).toEqual([["transform", "translate3d(55px, 35px, 0)"]]);

    env.emit("blur", {});
    env.flush();
    expect(rim.beamProps.get("opacity")).toBe("0");

    stop();
    expect([rim.props.size, rim.beamProps.size]).toEqual([0, 0]);
  });
});
