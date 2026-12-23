import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable } from "../../test/waapi";
import { composerLift, glidesToDock, glideToDock, measureComposerLift } from "./composerStage";

const box = (bottom: number, shown = true) => ({
  getBoundingClientRect: () => ({ bottom }),
  getClientRects: () => ({ length: shown ? 1 : 0 }),
});

afterEach(() => vi.unstubAllGlobals());

describe("composer stage", () => {
  it("lifts the composer from the dock up to its slot and never pushes it below the dock", () => {
    expect(composerLift(800, 512.4)).toBe(288);
    expect(composerLift(800, 800)).toBe(0);
    expect(composerLift(620, 700)).toBe(0);
    expect(composerLift(Number.NaN, 400)).toBe(0);
  });

  it("measures no lift without a visible slot", () => {
    expect(measureComposerLift(box(800), box(500))).toBe(300);
    expect(measureComposerLift(box(800), box(500, false))).toBe(0);
    expect(measureComposerLift(box(800), undefined)).toBe(0);
    expect(measureComposerLift(undefined, box(500))).toBe(0);
  });

  it("glides only when a send drops a lifted composer to the dock", () => {
    expect(glidesToDock(300, 0, true)).toBe(true);
    expect(glidesToDock(300, 0, false)).toBe(false);
    expect(glidesToDock(0, 0, true)).toBe(false);
    expect(glidesToDock(300, 120, true)).toBe(false);
  });

  it("springs from the centered offset to rest at the dock, and lands instantly under reduced motion", () => {
    vi.stubGlobal("CSS", { supports: () => false });
    const el = new FakeAnimatable();
    const onRest = vi.fn();
    const glide = glideToDock(el, 300, { reducedMotion: () => false, onRest });
    const frames = el.last()!.keyframes;
    expect(frames[0]).toEqual({ transform: "translate3d(0, -300px, 0)" });
    expect(frames.at(-1)).toEqual({ transform: "translate3d(0, 0px, 0)" });
    expect(frames.every((frame) => Object.keys(frame).join() === "transform")).toBe(true);
    expect(glide.isRunning()).toBe(true);
    el.last()!.finish();
    expect(onRest).toHaveBeenCalledTimes(1);

    const reduced = new FakeAnimatable();
    const reducedRest = vi.fn();
    glideToDock(reduced, 300, { reducedMotion: () => true, onRest: reducedRest });
    expect(reduced.animations).toHaveLength(0);
    expect(reducedRest).toHaveBeenCalledTimes(1);
  });
});
