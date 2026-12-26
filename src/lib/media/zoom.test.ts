import { describe, expect, it } from "vitest";
import { rubberband } from "../motion/gestureMath";
import {
  clampPan,
  clampScale,
  classifyWheel,
  elasticPan,
  elasticScale,
  FIT_VIEW,
  isSettled,
  MAX_ZOOM,
  panByKey,
  pinchZoomElastic,
  planPanRelease,
  pinchZoomFromStart,
  settleView,
} from "./zoom";

describe("image zoom math", () => {
  it("clamps scale to [1, 5] and respects rendered content bounds", () => {
    expect(clampScale(0.4)).toBe(1);
    expect(clampScale(9)).toBe(5);
    expect(clampPan(120, -80, 1, 1000, 800)).toEqual({ x: 0, y: 0 });
    expect(clampPan(200, 200, 2, 1000, 800, 400, 300)).toEqual({ x: 0, y: 0 });
    expect(clampPan(400, -400, 2, 1000, 800, 800, 600)).toEqual({ x: 300, y: -200 });
  });

  it("zooms around an off-center point and clamps within bounds", () => {
    const zoomed = pinchZoomFromStart({ scale: 1, x: 0, y: 0 }, 100, -50, 100, -50, 2, 1000, 800);
    expect(zoomed).toEqual({ scale: 2, x: -100, y: 50 });

    const reset = pinchZoomFromStart(zoomed, 0, 0, 0, 0, 0.5, 1000, 800);
    expect(reset).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it("keeps symmetric pinch centered without drift", () => {
    const start = { scale: 1, x: 0, y: 0 };
    const result = pinchZoomFromStart(start, 0, 0, 0, 0, 2, 1000, 800, 1000, 800);
    expect(result).toEqual({ scale: 2, x: 0, y: 0 });
  });

  it("handles zero-dimension viewports and non-finite or zero pinch scales without division-by-zero", () => {
    expect(clampScale(Number.NaN)).toBe(1);
    expect(clampScale(Number.POSITIVE_INFINITY)).toBe(1);
    expect(elasticScale(Number.NaN)).toBe(1);
    expect(elasticScale(0)).toBeGreaterThan(0);

    const degenerateViewports = [
      { vw: 0, vh: 0, cw: 0, ch: 0 },
      { vw: 0, vh: 100, cw: 0, ch: 100 },
      { vw: 100, vh: 0, cw: 100, ch: 0 },
    ];
    for (const vp of degenerateViewports) {
      const clamped = clampPan(50, -50, 2, vp.vw, vp.vh, vp.cw, vp.ch);
      expect(Number.isFinite(clamped.x) && Number.isFinite(clamped.y)).toBe(true);
      expect(Math.abs(clamped.x)).toBeLessThanOrEqual(Math.max(0, (vp.cw * 2 - vp.vw) / 2));
      expect(Math.abs(clamped.y)).toBeLessThanOrEqual(Math.max(0, (vp.ch * 2 - vp.vh) / 2));
      const elastic = elasticPan(50, -50, 2, vp);
      expect(Number.isFinite(elastic.x) && Number.isFinite(elastic.y)).toBe(true);
      const pinched = pinchZoomFromStart(
        { scale: 0, x: 0, y: 0 },
        10,
        10,
        20,
        20,
        2,
        vp.vw,
        vp.vh,
        vp.cw,
        vp.ch,
      );
      expect(pinched.scale).toBe(2);
      expect(Number.isFinite(pinched.x) && Number.isFinite(pinched.y)).toBe(true);
      const pinchedElastic = pinchZoomElastic({ scale: 0, x: 0, y: 0 }, 0, 0, 0, 0, 2, vp);
      expect(
        Number.isFinite(pinchedElastic.scale) &&
          Number.isFinite(pinchedElastic.x) &&
          Number.isFinite(pinchedElastic.y),
      ).toBe(true);
      const keyed = panByKey({ scale: 2, x: 0, y: 0 }, "ArrowLeft", vp);
      expect(keyed !== null && Number.isFinite(keyed.x) && Number.isFinite(keyed.y)).toBe(true);
    }
  });
});

const VIEWPORT = { vw: 1000, vh: 800, cw: 800, ch: 600 };

describe("elastic zoom and pan", () => {
  it("rubber-bands pans past the edges and leaves in-bounds pans alone", () => {
    expect(elasticPan(100, -50, 2, VIEWPORT)).toEqual({ x: 100, y: -50 });
    const past = elasticPan(500, -400, 2, VIEWPORT);
    expect(past.x).toBeGreaterThan(300);
    expect(past.x).toBeLessThan(300 + 200);
    expect(past.x).toBeCloseTo(300 + rubberband(200, 1000), 6);
    expect(past.y).toBeCloseTo(-200 - rubberband(200, 800), 6);
    expect(elasticPan(5000, 0, 2, VIEWPORT).x).toBeLessThan(300 + 1000);
  });

  it("resists under-zoom and over-zoom and settles back inside the limits", () => {
    expect(elasticScale(2)).toBe(2);
    const under = elasticScale(0.5);
    expect(under).toBeGreaterThan(0.5);
    expect(under).toBeLessThan(1);
    const over = elasticScale(MAX_ZOOM * 2);
    expect(over).toBeGreaterThan(MAX_ZOOM);
    expect(over).toBeLessThan(MAX_ZOOM * 2);

    expect(settleView({ scale: 0.8, x: 40, y: -20 }, VIEWPORT)).toEqual(FIT_VIEW);
    expect(settleView({ scale: 1, x: 12, y: 0 }, VIEWPORT)).toEqual(FIT_VIEW);
    expect(settleView({ scale: 6, x: 1200, y: 0 }, VIEWPORT)).toEqual({ scale: 5, x: 1000, y: 0 });
    expect(settleView({ scale: 2, x: 500, y: -500 }, VIEWPORT)).toEqual({
      scale: 2,
      x: 300,
      y: -200,
    });
    expect(isSettled({ scale: 2, x: 300, y: -200 }, VIEWPORT)).toBe(true);
    expect(isSettled({ scale: 2, x: 320, y: 0 }, VIEWPORT)).toBe(false);
  });

  it("pinches elastically around the start midpoint", () => {
    const start = { scale: 1, x: 0, y: 0 };
    const under = pinchZoomElastic(start, 0, 0, 0, 0, 0.5, VIEWPORT);
    expect(under.scale).toBeGreaterThan(0.5);
    expect(under.scale).toBeLessThan(1);
    expect(under).toMatchObject({ x: 0, y: 0 });
    expect(pinchZoomElastic(start, 100, -50, 100, -50, 2, VIEWPORT)).toEqual({
      scale: 2,
      x: -100,
      y: 50,
    });
    expect(pinchZoomElastic(start, 0, 0, 0, 0, 8, VIEWPORT).scale).toBeGreaterThan(MAX_ZOOM);
  });
});

describe("pan release", () => {
  const LANDSCAPE = { vw: 1000, vh: 800, cw: 800, ch: 300 };

  it("keeps coasting a horizontal flick when a vertically contained photo drifts a pixel", () => {
    expect(planPanRelease({ x: 100, y: 1 }, { x: 2, y: 0.05 }, 2, LANDSCAPE, 0.1)).toEqual({
      kind: "coast",
      vx: 2,
      vy: 0,
    });
  });

  it("rebounds an overshot axis on its own and rests when slow and in bounds", () => {
    expect(planPanRelease({ x: 100, y: 40 }, { x: 0.02, y: 0 }, 2, LANDSCAPE, 0.1)).toEqual({
      kind: "rebound",
    });
    expect(planPanRelease({ x: 100, y: 0 }, { x: 0.02, y: 0 }, 2, LANDSCAPE, 0.1)).toEqual({
      kind: "rest",
    });
  });

  it("settles a pan released at a scale caught outside 1x to 5x", () => {
    expect(planPanRelease({ x: 0, y: 0 }, { x: 3, y: 0 }, MAX_ZOOM + 0.4, LANDSCAPE, 0.1)).toEqual({
      kind: "settle",
    });
    expect(planPanRelease({ x: 0, y: 0 }, { x: 0, y: 0 }, 0.9, LANDSCAPE, 0.1)).toEqual({
      kind: "settle",
    });
    expect(settleView({ scale: MAX_ZOOM + 0.4, x: 0, y: 0 }, LANDSCAPE).scale).toBe(MAX_ZOOM);
  });
});

describe("wheel intent", () => {
  const wheel = (patch: Partial<Parameters<typeof classifyWheel>[0]>) => ({
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    ...patch,
  });

  it("treats a trackpad pinch (ctrlKey) or a meta wheel as zoom at any scale", () => {
    expect(classifyWheel(wheel({ deltaY: -10, ctrlKey: true }), false)).toEqual({
      kind: "pinch",
      factor: Math.exp(0.1),
    });
    expect(classifyWheel(wheel({ deltaY: 4, metaKey: true }), true)).toEqual({
      kind: "pinch",
      factor: Math.exp(-0.04),
    });
    const huge = classifyWheel(wheel({ deltaY: -900, ctrlKey: true }), false);
    expect(huge).toEqual({ kind: "pinch", factor: Math.exp(0.5) });
  });

  it("pans on two-finger scroll while zoomed and ignores it at fit", () => {
    expect(classifyWheel(wheel({ deltaX: 6, deltaY: -3 }), true)).toEqual({
      kind: "pan",
      dx: -6,
      dy: 3,
    });
    expect(classifyWheel(wheel({ deltaX: 6, deltaY: -3 }), false)).toEqual({ kind: "none" });
    expect(classifyWheel(wheel({ deltaY: 12 }), false)).toEqual({ kind: "none" });
  });

  it("steps zoom on discrete mouse wheel ticks", () => {
    const zoomIn = classifyWheel(wheel({ deltaY: -3, deltaMode: 1 }), true);
    const zoomOut = classifyWheel(wheel({ deltaY: 100 }), false);
    expect(zoomIn.kind).toBe("step");
    expect(zoomOut.kind).toBe("step");
    if (zoomIn.kind !== "step" || zoomOut.kind !== "step") return;
    expect(zoomIn.factor).toBeGreaterThan(1);
    expect(zoomOut.factor).toBeCloseTo(1 / zoomIn.factor, 10);
    expect(classifyWheel(wheel({ deltaX: 2, deltaY: 100 }), false)).toEqual({ kind: "none" });
    expect(classifyWheel(wheel({ deltaMode: 1 }), false)).toEqual({ kind: "none" });
  });
});
