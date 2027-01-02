import { evaluateSpring } from "./springPhysics";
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
  currentTime?: number;
  cancelled: boolean;
  finished: Promise<void>;
  finish: () => void;
  cancel: () => void;
}

function fakeElement(translate: { value: string }) {
  const animations: FakeAnimation[] = [];
  const el = {
    translate,
    isConnected: true,
    style: { willChange: "", translate: "" },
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
        to: readTranslateY(must(frames.at(-1)).translate),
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
  const state = { inset: 0, expanded: false };
  const writes: number[] = [];
  const expansions: boolean[] = [];
  const composerTranslate = { value: "" };
  const composerEl = fakeElement(composerTranslate);
  const settled = vi.fn();
  const began = vi.fn();
  const composer: FlightPart = {
    el: () => composerEl as unknown as HTMLElement,
    y: () => 800 - (state.expanded ? 0 : state.inset) + readTranslateY(composerTranslate.value),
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
    onInteractiveExpand: (expanded) => {
      expansions.push(expanded);
      state.expanded = expanded;
    },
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
    expansions,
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

  const spring = { mass: 1, stiffness: 400, damping: 40, settlingDuration: 0.4 };

  it("seats the dock until the keyboard clears the safe area and carries velocity into a revision", () => {
    const t = setup();
    t.composer.dockDrop = () => 34;
    t.flight.to(301, 383, EASE, spring);
    const frames = must(t.composerEl.animate.mock.calls[0])[0];
    expect(t.last()).toMatchObject({ duration: 400, easing: "linear", to: -267 });
    expect(frames).toHaveLength(49);
    for (let i = 0; i < 48; i++) {
      const progress = 1 - evaluateSpring(spring, 1, 0, i / 120)[0];
      expect(readTranslateY(must(frames[i]).translate)).toBeCloseTo(
        Math.min(0, 34 - 301 * progress),
        7,
      );
    }
    t.last().currentTime = 43;
    t.flight.to(328, 383, EASE, spring);
    const [x, v] = evaluateSpring(spring, 301, 0, 0.043);
    const revised = must(t.composerEl.animate.mock.calls[1])[0];
    expect(t.last().currentTime).toBe(16);
    expect(t.last().from).toBeCloseTo(x - 267);
    expect(readTranslateY(must(revised[1]).translate)).toBeCloseTo(
      evaluateSpring(spring, x + 27, v, 1 / 120)[0] - 294,
    );
  });

  it("keeps centered travel and instant paste jumps independent of opening clamp", () => {
    const t = setup();
    t.composer.dockDrop = () => 34;
    t.composer.centeredTravel = (distance) => distance / 2;
    t.flight.to(328, 383, EASE, spring);
    const frames = must(t.composerEl.animate.mock.calls[0])[0];
    expect(readTranslateY(must(frames[1]).translate)).toBeCloseTo(
      evaluateSpring(spring, 147, 0, 1 / 120)[0] - 147,
    );
    t.flight.to(301, 0, EASE, spring);
    expect(t.state.inset).toBe(301);
    expect(t.last().cancelled).toBe(true);
  });

  it("expands the root on interactive drag, tracks upward unclipped, reports obscured height, restores clamped timeline scroll on cancel, and clears on commit", () => {
    const t = setup();
    const timelineEl = fakeElement({ value: "" });
    const obscuredHistory: number[] = [];
    const collapsedShifts: number[] = [];
    mountPart({
      el: () => timelineEl as unknown as HTMLElement,
      y: () => (t.state.expanded ? 120 : 0),
      maxOffset: () => 0,
      onInteractiveDrag: (obscured) => obscuredHistory.push(obscured),
      onInteractiveCollapse: (shift) => collapsedShifts.push(shift),
    });
    t.composer.dockDrop = () => -34;
    t.flight.set(328);
    t.flight.trackInteractive(268);
    expect(t.state.expanded).toBe(true);
    expect(obscuredHistory).toEqual([208]);
    expect(t.composerEl.style.translate).toBe("0 -268px");
    expect(timelineEl.style.translate).toBe("0 -60px");
    t.flight.trackInteractive(120);
    expect(obscuredHistory).toEqual([208, 120]);
    expect(t.composerEl.style.translate).toBe("0 -120px");
    expect(timelineEl.style.translate).toBe("");
    t.flight.trackInteractive(327.5);
    expect(t.state.expanded).toBe(false);
    expect(collapsedShifts).toEqual([120]);
    expect(t.composerEl.style).toEqual({ translate: "", willChange: "" });
    t.flight.trackInteractive(0);
    expect(t.state.expanded).toBe(true);
    expect(t.composerEl.style.translate).toBe("0 -34px");
    expect(obscuredHistory).toEqual([208, 120, 34]);
    expect(t.writes).toEqual([328]);
    t.flight.set(0);
    expect(t.state.expanded).toBe(false);
    expect(collapsedShifts).toEqual([120, 0]);
    expect(t.composerEl.style).toEqual({ translate: "", willChange: "" });
    expect(t.flips).toEqual([true, false, true, false]);
  });

  it("positions a part registered during a stationary interactive hold or return glide without another sample", async () => {
    const t = setup();
    const obscuredHistory: number[] = [];
    const collapsedShifts: number[] = [];
    const timelineEl = fakeElement({ value: "" });
    mountPart({
      el: () => timelineEl as unknown as HTMLElement,
      y: () => 0,
      maxOffset: () => 0,
      onInteractiveDrag: (obscured) => obscuredHistory.push(obscured),
      onInteractiveCollapse: (shift) => collapsedShifts.push(shift),
    });
    t.flight.set(300);
    t.flight.trackInteractive(250);
    expect(obscuredHistory).toEqual([250]);

    const lateJump = fakeElement({ value: "" });
    lateJump.isConnected = false;
    const unmountLateJump = mountPart({
      el: () => lateJump as unknown as HTMLElement,
      y: () =>
        lateJump.isConnected
          ? 740 -
            (t.state.expanded ? 0 : t.state.inset) +
            readTranslateY(lateJump.style.translate || lateJump.translate.value)
          : null,
    });
    expect(lateJump.style).toEqual({ translate: "0 -250px", willChange: "translate" });
    lateJump.isConnected = true;

    t.flight.to(300, 383, EASE);
    expect(obscuredHistory).toEqual([250, 300]);
    expect(lateJump.animations.at(-1)).toMatchObject({ from: -250, to: -300 });

    const midReturnJump = fakeElement({ value: "" });
    mountPart({
      el: () => midReturnJump as unknown as HTMLElement,
      y: () =>
        740 -
        (t.state.expanded ? 0 : t.state.inset) +
        readTranslateY(midReturnJump.style.translate || midReturnJump.translate.value),
    });
    expect(midReturnJump.style).toEqual({ translate: "0 -300px", willChange: "translate" });

    t.last().finish();
    must(lateJump.animations.at(-1)).finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state.expanded).toBe(false);
    expect(collapsedShifts).toEqual([0]);
    expect(lateJump.style).toEqual({ translate: "", willChange: "" });
    expect(midReturnJump.style).toEqual({ translate: "", willChange: "" });
    unmountLateJump();
  });

  it("notifies interactive collapse on dispose while expanded", () => {
    const t = setup();
    const collapsedShifts: number[] = [];
    const timelineEl = fakeElement({ value: "" });
    mountPart({
      el: () => timelineEl as unknown as HTMLElement,
      y: () => (t.state.expanded ? 120 : 0),
      maxOffset: () => 0,
      onInteractiveDrag: () => {},
      onInteractiveCollapse: (shift) => collapsedShifts.push(shift),
    });
    t.flight.set(300);
    t.flight.trackInteractive(250);
    t.flight.dispose();
    expect(t.state.expanded).toBe(false);
    expect(collapsedShifts).toEqual([0]);
  });

  it("drops missing and disconnected jump elements and positions mid-drag mounts before cancelling", () => {
    const t = setup();
    const jump = fakeElement({ value: "" });
    let mounted = false;
    mountPart({
      el: () => (mounted ? (jump as unknown as HTMLElement) : null),
      y: () => 740 - (t.state.expanded ? 0 : t.state.inset),
    });
    t.flight.set(328);
    t.flight.trackInteractive(210);
    mounted = true;
    t.flight.trackInteractive(200);
    expect(jump.style.translate).toBe("0 -200px");
    jump.isConnected = false;
    t.flight.trackInteractive(180);
    expect(jump.style.translate).toBe("");
    jump.isConnected = true;
    t.flight.trackInteractive(150);
    expect(jump.style.translate).toBe("0 -150px");
    mounted = false;
    t.flight.trackInteractive(328);
    expect(jump.style).toEqual({ translate: "", willChange: "" });
    expect(t.flight.isInteractive()).toBe(false);
    expect(t.state.expanded).toBe(false);
    expect(t.flips).toEqual([true, false]);
  });

  it("scales centered canvas parts from measured expansion shifts during interactive drag", () => {
    const t = setup();
    const header = fakeElement({ value: "" });
    const settleCanvas = vi.fn();
    t.composer.y = () => (t.state.expanded ? 664 : 500);
    mountPart({
      el: () => header as unknown as HTMLElement,
      y: () => (t.state.expanded ? 454 : 300),
      centeredTravel: (distance) => distance / 2,
      travel: (distance) => distance * 0.47,
      settle: settleCanvas,
    });
    t.flight.set(328);
    settleCanvas.mockClear();
    t.flight.trackInteractive(164);
    expect(settleCanvas).toHaveBeenCalledTimes(1);
    expect(t.composerEl.style.translate).toBe("0 -82px");
    expect(header.style.translate).toBe("0 -77px");
    t.flight.trackInteractive(328);
    expect(settleCanvas).toHaveBeenCalledTimes(2);
    expect(header.style.translate).toBe("");
    expect(t.state.expanded).toBe(false);
  });

  it("stays interactive when drop is zero at liveInset zero and keeps root expanded through reopen glides", async () => {
    const t = setup();
    t.flight.set(328);
    t.flight.trackInteractive(0);
    expect(t.state.expanded).toBe(true);
    expect(t.composerEl.style.translate).toBe("");
    expect(t.flight.isInteractive()).toBe(true);
    expect(t.flips).toEqual([true]);

    for (const live of [100, 200]) {
      t.flight.trackInteractive(live);
      t.flight.to(328, 383, EASE, spring);
      expect(t.state.expanded).toBe(true);
      expect(t.last()).toMatchObject({ from: -live, to: -328 });
      expect(t.composerEl.style.translate).toBe("");
    }
    t.last().finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state.expanded).toBe(false);
    expect(t.flips).toEqual([true, false]);
    expect(t.state.inset).toBe(328);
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
