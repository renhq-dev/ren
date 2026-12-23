import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable } from "../../test/waapi";
import {
  composerLift,
  composerStageAnchor,
  ghostExit,
  glideDistance,
  glidesToDock,
  glideToDock,
  measureComposerAnchor,
  measureComposerLift,
} from "./composerStage";

const box = (bottom: number, shown = true, top = bottom - 108) => ({
  getBoundingClientRect: () => ({ top, bottom }),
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

  it("keeps top anchor fixed across multi-line growth while room remains below and drops to docked when touching dock", () => {
    const line1 = composerStageAnchor(0, 900, 420, 528, 118);
    const line2 = composerStageAnchor(0, 900, 420, 528, 142);
    const line4 = composerStageAnchor(0, 900, 420, 528, 190);
    expect(line1).toEqual({ top: 420, lift: 362 });
    expect(line2).toEqual({ top: 420, lift: 338 });
    expect(line4).toEqual({ top: 420, lift: 290 });
    expect(composerStageAnchor(0, 900, 420, 528, 480)).toBeNull();
    expect(measureComposerAnchor(box(900, true, 0), box(528, true, 420), 142)).toEqual({
      top: 420,
      lift: 338,
    });
    expect(measureComposerAnchor(box(900, true, 0), box(528, false, 420), 142)).toBeNull();
    expect(glideDistance(420, 782, 290)).toBe(362);
    expect(glideDistance(null, 782, 290)).toBe(290);
    expect(glideDistance(420, null, 290)).toBe(290);
  });

  it("removes ghostExit clones on animationend and falls back cleanly on timeout", () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Set<(e: { target: unknown }) => void>>();
    const removed: unknown[] = [];
    const appended: unknown[] = [];
    const ghost = {
      style: {} as Record<string, string>,
      classList: { add: vi.fn() },
      setAttribute: vi.fn(),
      addEventListener: (type: string, fn: (e: { target: unknown }) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (e: { target: unknown }) => void) => {
        listeners.get(type)?.delete(fn);
      },
      remove: () => removed.push(ghost),
    };
    const source = {
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 300 }),
      cloneNode: () => ghost,
    } as unknown as HTMLElement;
    const host = {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      append: (el: unknown) => appended.push(el),
    } as unknown as HTMLElement;
    vi.stubGlobal("window", { setTimeout, clearTimeout });

    ghostExit(source, host, "ghost");
    expect(appended).toHaveLength(1);
    for (const fn of listeners.get("animationend") ?? []) fn({ target: {} });
    expect(removed).toHaveLength(0);
    for (const fn of listeners.get("animationend") ?? []) fn({ target: ghost });
    expect(removed).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(removed).toHaveLength(1);
    vi.useRealTimers();
  });
});
