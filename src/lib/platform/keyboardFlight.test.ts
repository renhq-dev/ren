import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addFlightPart,
  createKeyboardFlight,
  flightGraceMs,
  planFlight,
  readFlightEasing,
  readTranslateY,
  retargetFlight,
  type FlightPart,
} from "./keyboardFlight";
import { must } from "../../test/assert";

const EASE = "cubic-bezier(0.38, 0.7, 0.125, 1)";

interface FakeAnimation {
  from: number;
  to: number;
  duration: number;
  easing: string;
  cancelled: boolean;
  finished: Promise<void>;
  finish: () => void;
  cancel: () => void;
}

function fakeElement(translate: { value: string }) {
  const animations: FakeAnimation[] = [];
  const el = {
    translate,
    style: { willChange: "" },
    animations,
    animate: vi.fn((frames: { translate: string }[], timing: KeyframeAnimationOptions) => {
      let resolve = () => {};
      let reject = () => {};
      const finished = new Promise<void>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      const animation: FakeAnimation = {
        from: readTranslateY(must(frames[0]).translate),
        to: readTranslateY(must(frames[1]).translate),
        duration: Number(timing.duration),
        easing: String(timing.easing),
        cancelled: false,
        finished,
        finish: () => {
          translate.value = `0px ${animation.to}px`;
          resolve();
        },
        cancel: () => {
          animation.cancelled = true;
          translate.value = "";
          reject();
        },
      };
      animations.push(animation);
      return animation;
    }),
  };
  return el;
}

const cleanups: Array<() => void> = [];

function mountPart(part: FlightPart) {
  const unmount = addFlightPart(part);
  cleanups.push(unmount);
  return unmount;
}

function setup(options: { instant?: () => boolean } = {}) {
  const state = { inset: 0 };
  const writes: number[] = [];
  const composerTranslate = { value: "" };
  const composerEl = fakeElement(composerTranslate);
  const settled = vi.fn();
  const began = vi.fn();
  const composer: FlightPart = {
    el: () => composerEl as unknown as HTMLElement,
    y: () => 800 - state.inset + readTranslateY(composerTranslate.value),
    settle: settled,
    begin: began,
  };
  const unmount = mountPart(composer);
  const afterCommit = vi.fn();
  const flips: boolean[] = [];
  const flight = createKeyboardFlight({
    write: (inset) => {
      writes.push(inset);
      state.inset = inset;
    },
    afterCommit,
    instant: options.instant,
    onFlyingChange: (flying) => flips.push(flying),
  });
  cleanups.push(flight.dispose);
  vi.stubGlobal("getComputedStyle", (el: { translate: { value: string } }) => ({
    translate: el.translate.value,
  }));
  const last = () => composerEl.animations.at(-1)!;
  return {
    state,
    writes,
    composerEl,
    composerTranslate,
    composer,
    unmount,
    settled,
    began,
    afterCommit,
    flips,
    flight,
    last,
  };
}

describe("keyboard flight helpers", () => {
  it("plans a shrinking inset now, a growing one on landing, and an unchanged one as a hold", () => {
    expect(planFlight(328, 0)).toBe("now");
    expect(planFlight(0, 328)).toBe("land");
    expect(planFlight(328, 328)).toBe("hold");
  });

  it("holds layout grace through the whole keyboard animation, never under 420ms", () => {
    expect(flightGraceMs(0)).toBe(420);
    expect(flightGraceMs(250)).toBe(420);
    expect(flightGraceMs(383)).toBe(443);
    expect(flightGraceMs(600)).toBe(660);
  });

  it("keeps the shell's curve and falls back to ease for anything else", () => {
    expect(readFlightEasing(` ${EASE} `)).toBe(EASE);
    expect(readFlightEasing("ease-out")).toBe("ease-out");
    expect(readFlightEasing("")).toBe("ease");
    expect(readFlightEasing("url(x)")).toBe("ease");
    expect(readFlightEasing(undefined)).toBe("ease");
  });

  it("reads the vertical part of a computed translate", () => {
    expect(readTranslateY("0px -142.5px")).toBe(-142.5);
    expect(readTranslateY("0px")).toBe(0);
    expect(readTranslateY("none")).toBe(0);
    expect(readTranslateY("")).toBe(0);
  });
});

describe("createKeyboardFlight", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const { setTimeout, clearTimeout } = globalThis;
    vi.stubGlobal("window", { setTimeout, clearTimeout });
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("keeps the layout while the keyboard opens and commits it once when the glide lands", async () => {
    const t = setup();
    expect(t.flight.to(328, 383, EASE)).toBe(false);
    expect(t.state.inset).toBe(0);
    expect(t.began).toHaveBeenCalledWith(383);
    expect(t.last()).toMatchObject({ from: 0, to: -328, duration: 383, easing: EASE });
    expect(t.afterCommit).not.toHaveBeenCalled();

    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state.inset).toBe(328);
    expect(t.afterCommit).toHaveBeenCalledTimes(1);
    expect(t.settled).toHaveBeenCalledTimes(1);
    expect(t.composerEl.animate).toHaveBeenCalledTimes(1);
  });

  it("keeps the opening deadline when iOS adds a paste suggestion mid-flight", async () => {
    const t = setup();
    t.flight.to(301, 383, EASE);
    vi.advanceTimersByTime(140);
    t.composerTranslate.value = "0px -235px";
    t.flight.to(328, 383, EASE);
    expect(t.last()).toMatchObject({ from: -235, to: -328, duration: 243 });
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.writes).toEqual([328]);
  });

  it("expands at once and notifies only after the closing glide", async () => {
    const t = setup();
    t.flight.set(328);
    t.afterCommit.mockClear();
    t.settled.mockClear();
    const read = vi.spyOn(t.composer, "y");
    expect(t.flight.to(0, 383, EASE)).toBe(true);
    expect(t.state.inset).toBe(0);
    expect(t.afterCommit).not.toHaveBeenCalled();
    expect(t.settled).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.afterCommit).toHaveBeenCalledTimes(1);
    expect(t.last()).toMatchObject({ from: -328, to: 0, duration: 383, easing: EASE });
  });

  it("keeps a height-constrained part in place as it expands on dismissal", () => {
    const t = setup();
    t.flight.set(328);
    t.composer.reflowsOnClose = () => true;
    t.composer.y = () => (t.state.inset ? 472 : 744);
    t.flight.to(0, 383, EASE);
    expect(t.last()).toMatchObject({ from: -272, to: 0 });
  });

  it("turns back mid-open from the live offset without ever committing the open layout", async () => {
    const t = setup();
    t.flight.to(328, 383, EASE);
    const opening = t.last();
    t.composerTranslate.value = "0px -120px";
    expect(t.flight.to(0, 383, EASE)).toBe(false);
    expect(opening.cancelled).toBe(true);
    expect(t.last()).toMatchObject({ from: -120, to: 0 });
    opening.finish();
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.state.inset).toBe(0);
    expect(t.afterCommit).not.toHaveBeenCalled();
  });

  it("ignores the repeated close the shell sends during the same animation", () => {
    const t = setup();
    t.flight.set(328);
    t.flight.to(0, 383, EASE);
    const closing = t.last();
    t.afterCommit.mockClear();
    expect(t.flight.to(0, 383, EASE)).toBe(false);
    expect(closing.cancelled).toBe(false);
    expect(t.composerEl.animate).toHaveBeenCalledTimes(1);
    expect(t.afterCommit).not.toHaveBeenCalled();
  });

  it("lands on its fallback timer when the animation never reports finishing", async () => {
    const t = setup();
    t.flight.to(328, 383, EASE);
    await vi.advanceTimersByTimeAsync(383);
    expect(t.state.inset).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.state.inset).toBe(328);
  });

  it("commits at once with no glide when motion is off or nothing is mounted", () => {
    const t = setup({ instant: () => true });
    expect(t.flight.to(328, 383, EASE)).toBe(true);
    expect(t.state.inset).toBe(328);
    expect(t.composerEl.animate).not.toHaveBeenCalled();

    t.unmount();
    expect(t.flight.to(0, 383, EASE)).toBe(true);
    expect(t.state.inset).toBe(0);
  });

  it("starts without a layout probe and releases promotion on landing", async () => {
    const t = setup();
    const read = vi.spyOn(t.composer, "y");
    t.flight.to(328, 383, EASE);
    expect(t.writes).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(t.settled).not.toHaveBeenCalled();
    expect(t.composerEl.style.willChange).toBe("translate");
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.writes).toEqual([328]);
    expect(t.composerEl.style.willChange).toBe("");
  });

  it("accounts for dock spacing and the available scroll range in both directions", () => {
    const t = setup();
    t.composer.dockDrop = (from, to) => (to > from ? 38 : -38);
    t.composer.travel = (distance) => distance / 2;
    t.flight.to(328, 383, EASE);
    expect(t.last()).toMatchObject({ from: 0, to: -145 });
    t.flight.set(328);
    t.flight.to(0, 383, EASE);
    expect(t.last()).toMatchObject({ from: -145, to: 0 });
  });

  it("never translates a part past its ceiling", () => {
    const t = setup();
    t.composer.maxOffset = () => 0;
    t.flight.set(0);
    t.composer.travel = (distance) => -distance;
    t.flight.to(328, 383, EASE);
    expect(t.composerEl.animate).not.toHaveBeenCalled();
  });

  it("stops every glide on dispose", () => {
    const t = setup();
    t.flight.to(328, 383, EASE);
    t.flight.dispose();
    expect(t.last().cancelled).toBe(true);
    expect(t.composerEl.style.willChange).toBe("");
  });

  it("flies from the start of an opening keyboard until it lands", async () => {
    const t = setup();
    t.flight.to(328, 383, EASE);
    expect(t.flips).toEqual([true]);
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state.inset).toBe(328);
    expect(t.flips).toEqual([true, false]);
  });

  it("keeps flying through the residual settle after landing", async () => {
    const t = setup();
    t.flight.to(328, 383, EASE);
    t.settled.mockImplementationOnce(() => {
      t.composer.y = () => 780 - t.state.inset + readTranslateY(t.composerTranslate.value);
    });
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.composerEl.animate).toHaveBeenCalledTimes(2);
    expect(t.flips).toEqual([true]);
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.flips).toEqual([true, false]);
  });

  it("flies while a closing keyboard glides down", async () => {
    const t = setup();
    t.flight.set(328);
    t.flight.to(0, 383, EASE);
    expect(t.flips).toEqual([true]);
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.flips).toEqual([true, false]);
  });

  it("stays flying without a flip when it turns back or re-aims midway", async () => {
    const t = setup();
    t.flight.to(328, 383, EASE);
    t.composerTranslate.value = "0px -120px";
    t.flight.to(300, 383, EASE);
    await vi.advanceTimersByTimeAsync(0);
    t.composerTranslate.value = "0px -140px";
    retargetFlight(true);
    await vi.advanceTimersByTimeAsync(0);
    t.composerTranslate.value = "0px -160px";
    t.flight.to(0, 383, EASE);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.composerEl.animate).toHaveBeenCalledTimes(4);
    expect(t.flips).toEqual([true]);
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.flips).toEqual([true, false]);
    t.flight.dispose();
  });

  it("never flies when nothing glides", async () => {
    const instant = setup({ instant: () => true });
    instant.flight.to(328, 383, EASE);
    instant.unmount();
    const t = setup();
    t.flight.to(328, 0, EASE);
    t.composer.y = () => 800;
    t.composer.travel = () => 0;
    t.flight.to(0, 383, EASE);
    t.flight.to(328, 383, EASE);
    await vi.advanceTimersByTimeAsync(2000);
    t.unmount();
    t.flight.to(0, 383, EASE);
    expect([...instant.flips, ...t.flips]).toEqual([]);
  });

  it.each(["set", "dispose"] as const)("stops flying at once on %s", async (stop) => {
    const t = setup();
    t.flight.to(328, 383, EASE);
    if (stop === "set") t.flight.set(328);
    else t.flight.dispose();
    expect(t.flips).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.flips).toEqual([true, false]);
  });

  it("stops flying when the only gliding part unmounts during a close", async () => {
    const t = setup();
    t.flight.set(328);
    t.flight.to(0, 383, EASE);
    expect(t.flips).toEqual([true]);
    t.unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.flips).toEqual([true, false]);
    t.flight.dispose();
  });

  it("stops flying on landing when a part's element is gone by then", async () => {
    const t = setup();
    const jumpEl = fakeElement({ value: "" });
    let mounted = true;
    mountPart({
      el: () => (mounted ? (jumpEl as unknown as HTMLElement) : null),
      y: () => (mounted ? 700 - t.state.inset : null),
    });
    t.flight.to(328, 383, EASE);
    mounted = false;
    t.last().finish();
    must(jumpEl.animations[0]).finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state.inset).toBe(328);
    expect(t.flips).toEqual([true, false]);
  });
});
