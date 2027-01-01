import { afterEach, describe, expect, it, vi } from "vitest";
import { stubFrames } from "../../test/domStubs";
import { FakeAnimatable } from "../../test/waapi";
import {
  createCarouselTrack,
  createDecodeGate,
  createMediaViewerFlight,
  createMeasureCache,
  createSourceConcealer,
  createZoomSpring,
} from "./mediaViewerFlip";
import {
  CAROUSEL_GAP_PX,
  carouselBoundaryVelocity,
  carouselOffset,
  carouselStride,
  CLIP_MIN_INSET_PX,
  containRect,
  dismissDragPose,
  fallbackDismissRect,
  gestureOnDrag,
  hasClipInset,
  insetClip,
  invertCarouselOffset,
  isRectVisible,
  planCarouselSnap,
  poseToSpringRect,
  poseTransform,
  shouldDismissMediaViewerDrag,
  sourceFitOf,
  sourceSpringRect,
  springRectToPose,
  SWIPE_MIN_SCALE,
  swipeDismissPose,
  swipeProgress,
  targetSpringRect,
  transformSpringRect,
  visibleSlideIndices,
  type FlightPose,
  type Rect,
  type Size,
} from "./mediaViewerGeometry";
import { collectMediaViewerGallery } from "./mediaViewerGallery";
import { projectMomentum, SPRING_FLICK, VelocityTracker } from "../motion/spring";
import { must } from "../../test/assert";

const VIEWPORT: Size = { width: 1440, height: 900 };
const STAGE: Rect = { left: 24, top: 24, width: 1392, height: 852 };

function landed(pose: FlightPose, target: Rect) {
  const width = (target.width - 2 * pose.insetX) * pose.scale;
  const height = (target.height - 2 * pose.insetY) * pose.scale;
  const cx = target.left + target.width / 2 + pose.x;
  const cy = target.top + target.height / 2 + pose.y;
  return { left: cx - width / 2, top: cy - height / 2, width, height };
}

function expectRect(actual: Rect, expected: Rect) {
  for (const key of ["left", "top", "width", "height"] as const)
    expect(actual[key]).toBeCloseTo(expected[key], 6);
}

describe("SpringRect FLIP geometry", () => {
  it("fits without upscaling, centers in stage, and maps object-fit values", () => {
    expect(containRect({ width: 1600, height: 900 }, STAGE, false)).toEqual({
      left: 24,
      top: 24 + (852 - 783) / 2,
      width: 1392,
      height: 783,
    });
    expect(containRect({ width: 300, height: 200 }, STAGE, false)).toEqual({
      left: 24 + (1392 - 300) / 2,
      top: 24 + (852 - 200) / 2,
      width: 300,
      height: 200,
    });
    expect(containRect({ width: 300, height: 200 }, STAGE, true).height).toBe(852);
    expect([
      sourceFitOf("cover"),
      sourceFitOf("fill"),
      sourceFitOf("contain"),
      sourceFitOf("scale-down"),
    ]).toEqual(["cover", "cover", "contain", "contain"]);
  });

  it("lands cover, cropped portrait, and letterboxed contain thumbnails accurately", () => {
    const landscape = { width: 1600, height: 900 };
    const target = containRect(landscape, STAGE, false);
    const thumb = { left: 300, top: 500, width: 320, height: 180 };
    const pose = springRectToPose(
      sourceSpringRect({ rect: thumb, fit: "cover", radius: 12 }, landscape),
      target,
    );
    expect([pose.insetX, pose.insetY]).toEqual([0, 0]);
    expect(pose.radius * pose.scale).toBeCloseTo(12, 6);
    expectRect(landed(pose, target), thumb);

    const portrait = { width: 900, height: 1600 };
    const pTarget = containRect(portrait, STAGE, false);
    const pThumb = { left: 40, top: 60, width: 56, height: 56 };
    const pPose = springRectToPose(
      sourceSpringRect({ rect: pThumb, fit: "cover", radius: 8 }, portrait),
      pTarget,
    );
    expect(pPose.insetY).toBeGreaterThan(0);
    expectRect(landed(pPose, pTarget), pThumb);

    const box = { left: 100, top: 100, width: 200, height: 200 };
    expectRect(
      landed(
        springRectToPose(
          sourceSpringRect({ rect: box, fit: "contain", radius: 0 }, landscape),
          target,
        ),
        target,
      ),
      { left: 100, top: 143.75, width: 200, height: 112.5 },
    );
  });

  it("formats transforms/clips and round-trips dragged poses through transformSpringRect", () => {
    expect(poseTransform({ scale: 0.25, x: -120.5, y: 64 })).toBe(
      "translate3d(-120.50px, 64.00px, 0) scale(0.2500)",
    );
    expect(insetClip(0, 12.5, 40)).toBe("inset(12.50px 0.00px round 40.00px)");
    expect([
      hasClipInset({ insetX: CLIP_MIN_INSET_PX - 0.01, insetY: 0.3 }),
      hasClipInset({ insetX: 0, insetY: CLIP_MIN_INSET_PX }),
    ]).toEqual([false, true]);

    const target = containRect({ width: 1600, height: 900 }, STAGE, false);
    const dragRect = poseToSpringRect({ scale: 0.82, x: 24, y: 180 }, target, 10);
    const back = springRectToPose(dragRect, target);
    expect(back.scale).toBeCloseTo(0.82, 6);
    expect(fallbackDismissRect(dragRect, 0.9).w).toBeCloseTo(dragRect.w * 0.9, 6);
    const moved = transformSpringRect(
      { x: 200, y: 150, w: 120, h: 120, radius: 10 },
      { scale: 0.5, x: -40, y: 20 },
      { scale: 0.4, x: -10, y: 90 },
    );
    expect([moved.w, moved.h, moved.radius]).toEqual([96, 96, 8]);
  });

  it("stays finite across zero-dimension, negative-box, and extreme-aspect boundaries", () => {
    const pairs: Array<[Size, Rect]> = [
      [
        { width: 0, height: 0 },
        { left: 0, top: 0, width: 0, height: 0 },
      ],
      [
        { width: 0, height: 100 },
        { left: 0, top: 0, width: 100, height: 100 },
      ],
      [
        { width: 100, height: 0 },
        { left: 0, top: 0, width: 100, height: 100 },
      ],
      [
        { width: 100, height: 100 },
        { left: 0, top: 0, width: 0, height: 0 },
      ],
      [
        { width: 100, height: 100 },
        { left: 10, top: 20, width: -100, height: 200 },
      ],
      [
        { width: 1, height: 100_000 },
        { left: 0, top: 0, width: 1440, height: 900 },
      ],
      [
        { width: 100_000, height: 1 },
        { left: 0, top: 0, width: 390, height: 844 },
      ],
    ];
    for (const [natural, box] of pairs) {
      for (const upscale of [false, true]) {
        const res = containRect(natural, box, upscale);
        expect(Number.isFinite(res.left) && Number.isFinite(res.top)).toBe(true);
        expect(Number.isFinite(res.width) && res.width >= 0).toBe(true);
        expect(Number.isFinite(res.height) && res.height >= 0).toBe(true);
      }
    }

    expect(
      containRect(
        { width: 100, height: 100 },
        { left: 10, top: 20, width: -100, height: 200 },
        false,
      ),
    ).toEqual({ left: 10, top: 120, width: 0, height: 0 });
    expect(
      isRectVisible({ left: 0, top: 0, width: 100, height: 100 }, { width: 0, height: 0 }),
    ).toBe(false);

    const zeroBox: Rect = { left: 0, top: 0, width: 0, height: 0 };
    const zeroPose = springRectToPose({ x: 0, y: 0, w: 0, h: 0, radius: 0 }, zeroBox);
    expect(Object.values(zeroPose).every((v) => Number.isFinite(v)) && zeroPose.scale > 0).toBe(
      true,
    );
    const fromZeroScale = transformSpringRect(
      { x: 0, y: 0, w: 0, h: 0, radius: 4 },
      { scale: 0, x: 0, y: 0 },
      { scale: 1, x: 10, y: 20 },
    );
    expect(Object.values(fromZeroScale).every((v) => Number.isFinite(v))).toBe(true);
    expect(swipeProgress(50, 0)).toBe(1);
    expect(carouselStride(0)).toBe(1 + CAROUSEL_GAP_PX);
    expect(planCarouselSnap(-100, -500, 0, 0, 3)).toBe(0);
    expect(visibleSlideIndices(0, 0)).toEqual([]);
  });
});

describe("source visibility and concealer", () => {
  it("flies only to visible laid-out sources and restores inline visibility once", () => {
    expect(isRectVisible({ left: -50, top: 10, width: 56, height: 56 }, VIEWPORT)).toBe(true);
    expect(isRectVisible({ left: 10, top: 900, width: 56, height: 56 }, VIEWPORT)).toBe(false);
    expect(isRectVisible({ left: 0, top: 0, width: 0, height: 0 }, VIEWPORT)).toBe(false);

    const concealer = createSourceConcealer();
    const first = { style: { visibility: "collapse" } };
    const second = { style: { visibility: "" } };
    concealer.hide(first);
    concealer.hide(second);
    expect([first.style.visibility, second.style.visibility]).toEqual(["collapse", "hidden"]);
    second.style.visibility = "visible";
    concealer.restore();
    expect(second.style.visibility).toBe("visible");
  });
});

describe("swipe, dismiss, and drag classification", () => {
  it("tracks anchor under finger, fades scrim, rubber-bands upward drag, and decides dismiss via momentum", () => {
    const grab = { pose: { scale: 1, x: 0, y: 0 }, anchorX: 120, anchorY: -80 };
    const pose = swipeDismissPose(grab, 15, 300, 800);
    expect(pose.x + grab.anchorX * pose.scale).toBeCloseTo(135, 6);
    expect(swipeProgress(-200, 800)).toBe(0.5);
    expect(
      swipeDismissPose({ pose: { scale: 1, x: 0, y: 0 }, anchorX: 0, anchorY: 0 }, 0, -2000, 800)
        .scale,
    ).toBe(SWIPE_MIN_SCALE);

    const down = dismissDragPose(
      { pose: { scale: 1, x: 0, y: 0 }, anchorX: 0, anchorY: 0 },
      12,
      225,
      900,
    );
    expect(down.scrim).toBeCloseTo(0.5, 6);
    const up = dismissDragPose(
      { pose: { scale: 1, x: 0, y: 0 }, anchorX: 0, anchorY: 0 },
      5,
      -180,
      900,
      0.566,
    );
    expect(up.pose.scale).toBe(1);
    expect(Math.abs(up.pose.y)).toBeLessThan(180);

    const tracker = new VelocityTracker();
    tracker.add(100, 200, 1000);
    tracker.add(100, 260, 1060);
    const { vy } = tracker.velocity(1060);
    expect(projectMomentum(60, vy)).toBeGreaterThan(500);
    expect(shouldDismissMediaViewerDrag(60, vy, 900)).toBe(true);
    expect(shouldDismissMediaViewerDrag(200, 0, 900)).toBe(true);
    expect(shouldDismissMediaViewerDrag(60, 0, 900)).toBe(false);
    expect(shouldDismissMediaViewerDrag(200, -400, 900)).toBe(false);
    expect(shouldDismissMediaViewerDrag(10, 900, 900)).toBe(false);
  });

  it("classifies pan, swipe, and carousel gestures cleanly", () => {
    expect(gestureOnDrag("pending", { dx: 3, dy: 0, zoomed: true, revealed: true })).toBe(
      "pending",
    );
    expect(gestureOnDrag("pending", { dx: 5, dy: 0, zoomed: true, revealed: true })).toBe("pan");
    expect(gestureOnDrag("pending", { dx: 0, dy: 40, zoomed: false, revealed: true })).toBe(
      "swipe",
    );
    expect(
      gestureOnDrag("pending", {
        dx: -30,
        dy: 8,
        zoomed: false,
        revealed: true,
        hasMultiple: true,
      }),
    ).toBe("carousel");
    expect(
      gestureOnDrag("pending", { dx: -40, dy: 4, zoomed: true, revealed: true, hasMultiple: true }),
    ).toBe("pan");
    expect(gestureOnDrag("ignore", { dx: 0, dy: 200, zoomed: false, revealed: true })).toBe(
      "ignore",
    );
  });
});

describe("decode gate and measure cache", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits one frame after decoding or failure and cancels stale requests", async () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const gate = createDecodeGate();
    const ready = vi.fn();
    gate.run({ decode: () => Promise.resolve() }, ready);
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    frames.flush();
    expect(ready).toHaveBeenCalledTimes(1);

    let rej!: (e: unknown) => void;
    const rejected = vi.fn();
    gate.run({ decode: () => new Promise((_, r) => (rej = r)) }, rejected);
    rej(new Error("EncodingError"));
    await Promise.resolve();
    await Promise.resolve();
    frames.flush();
    expect(rejected).toHaveBeenCalledTimes(1);

    const stale = vi.fn();
    gate.run({ decode: () => new Promise(() => {}) }, stale);
    gate.cancel();
    expect(vi.getTimerCount() + frames.pending()).toBe(0);
    expect(stale).not.toHaveBeenCalled();
  });

  it("ignores a late decode after timeout and cancels a pending frame when replaced", async () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const gate = createDecodeGate();
    const ready = vi.fn();
    const late = Promise.withResolvers<void>();
    gate.run({ decode: () => late.promise }, ready);
    vi.advanceTimersByTime(80);
    expect(gate.pending()).toBe(true);
    expect(frames.pending()).toBe(1);
    frames.flush();
    expect(ready).toHaveBeenCalledOnce();
    expect(gate.pending()).toBe(false);
    const stale = vi.fn();
    gate.run({}, stale);
    gate.run({}, ready);
    late.resolve();
    await late.promise;
    frames.flush();
    expect(stale).not.toHaveBeenCalled();
    expect(ready).toHaveBeenCalledTimes(2);
    expect(gate.pending()).toBe(false);
  });

  it("caches geometry only during a gesture", () => {
    let vw = 100;
    const measure = vi.fn(() => ({ vw }));
    const cache = createMeasureCache(measure);
    cache.capture();
    cache.get();
    cache.get();
    expect(measure).toHaveBeenCalledTimes(1);
    vw = 60;
    cache.invalidate();
    expect(cache.get()).toEqual({ vw: 60 });
    cache.release();
    vw = 80;
    expect(cache.get()).toEqual({ vw: 80 });
  });
});

describe("SpringRect FLIP lifecycle and carousel", () => {
  afterEach(() => vi.unstubAllGlobals());

  const landscape = { width: 1600, height: 900 };
  const portrait = { width: 900, height: 1600 };

  it.each([0, 10])(
    "keeps a constant %s px CSS radius off snap-back and fade keyframes",
    (radius) => {
      const img = new FakeAnimatable();
      const flight = createMediaViewerFlight(() => undefined, { targets: () => ({ img }) });
      const target = containRect(landscape, STAGE, false);
      const from = poseToSpringRect({ scale: 0.75, x: 0, y: 80 }, target, radius);
      const to = targetSpringRect(target, radius);
      flight.snapBack(from, to, target, { vx: 0, vy: 0 }, 0.8);
      flight.fadeIn(to, target);
      flight.closeTo(null, target, { currentRect: to });
      expect(img.animations).toHaveLength(3);
      for (const { keyframes } of img.animations) {
        expect(keyframes.length).toBeGreaterThan(2);
        expect(keyframes.every((frame) => frame.transform && !("borderRadius" in frame))).toBe(
          true,
        );
      }
    },
  );

  it("morphs corners on scaled thumbnails even when both boxes have the same radius", () => {
    const img = new FakeAnimatable();
    const flight = createMediaViewerFlight(() => undefined, { targets: () => ({ img }) });
    const target = containRect(landscape, STAGE, false);
    const from = sourceSpringRect(
      {
        rect: { left: 40, top: 60, width: target.width / 4, height: target.height / 4 },
        fit: "cover",
        radius: 10,
      },
      landscape,
    );
    flight.openFrom(from, targetSpringRect(target, 10), target);
    expect(
      img
        .last()!
        .ends()
        .map((frame) => frame.borderRadius),
    ).toEqual(["40.00px", "10.00px"]);
    img.last()!.seek(100);
    flight.closeTo(from, target, {});
    expect(img.last()!.keyframes.at(-1)?.borderRadius).toBe("40.00px");
  });

  it("opens, reverses, falls back without source, and honors reduced motion", () => {
    const img = new FakeAnimatable();
    const backdrop = new FakeAnimatable();
    const target = containRect(portrait, STAGE, false);
    const from = sourceSpringRect(
      { rect: { left: 40, top: 60, width: 56, height: 56 }, fit: "cover", radius: 8 },
      portrait,
    );
    const to = targetSpringRect(target, 12);
    const onRest = vi.fn();
    const flight = createMediaViewerFlight(() => undefined, { targets: () => ({ img, backdrop }) });

    flight.openFrom(from, to, target);
    expect(flight.phase()).toBe("opening");
    expect("clipPath" in must(img.last()!.keyframes[0])).toBe(true);

    img.last()!.seek(100);
    flight.closeTo(from, target, { onRest });
    expect(flight.phase()).toBe("closing");
    expect(must(img.animations[0]).cancelled).toBe(true);
    img.last()!.finish();
    expect(onRest).toHaveBeenCalledOnce();
    expect(img.running.size + backdrop.running.size).toBe(0);
    expect(flight.snapshot().scrim).toBe(0);

    const noSource = vi.fn();
    const lTarget = containRect(landscape, STAGE, false);
    const startRect = poseToSpringRect({ scale: 0.82, x: 12, y: 190 }, lTarget, 10);
    flight.closeTo(null, lTarget, {
      currentRect: startRect,
      velocity: { vx: 500, vy: 800 },
      scrimFrom: 0.55,
      onRest: noSource,
    });
    img.last()!.finish();
    expect(noSource).toHaveBeenCalledOnce();
    expect(flight.snapshot().opacity).toBe(0);

    const rImg = new FakeAnimatable();
    const rBackdrop = new FakeAnimatable();
    const rRest = vi.fn();
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    const reduced = createMediaViewerFlight(() => undefined, {
      targets: () => ({ img: rImg, backdrop: rBackdrop }),
    });
    reduced.openFrom(from, to, target, { onRest: rRest });
    expect(rImg.animations).toHaveLength(0);
    expect(rRest).toHaveBeenCalledOnce();
    const zoomApplied: Array<{ scale: number; x: number; y: number }> = [];
    createZoomSpring((p) => zoomApplied.push(p), { target: () => rImg }).glide(
      { scale: 1, x: 0, y: 0 },
      { scale: 2.5, x: 40, y: -20 },
    );
    expect(zoomApplied.at(-1)).toEqual({ scale: 2.5, x: 40, y: -20 });
  });

  it("folds carousel offset into interrupted close and plans bounded snaps", () => {
    const stride = carouselStride(390);
    expect(stride).toBe(390 + CAROUSEL_GAP_PX);
    const leftEdge = carouselOffset(200, 0, 3, stride);
    expect(leftEdge).toBeGreaterThan(0);
    expect(leftEdge).toBeLessThan(200);
    expect(invertCarouselOffset(leftEdge, 0, 3, stride)).toBeCloseTo(200, 6);
    expect(carouselBoundaryVelocity(160, 1200, 0, 3, stride)).toBeLessThan(600);
    expect(planCarouselSnap(-50, -500, stride, 0, 3)).toBe(1);
    expect(planCarouselSnap(50, 500, stride, 2, 3)).toBe(-1);
    expect(planCarouselSnap(-180, -800, stride, 2, 3)).toBe(0);
    expect(visibleSlideIndices(1, 3)).toEqual([0, 1, 2]);
    expect(visibleSlideIndices(0, 3)).toEqual([0, 1]);

    const img = new FakeAnimatable();
    const backdrop = new FakeAnimatable();
    const trackEl = new FakeAnimatable();
    const target = containRect(landscape, STAGE, false);
    const from = sourceSpringRect(
      { rect: { left: 40, top: 60, width: 160, height: 90 }, fit: "cover", radius: 8 },
      landscape,
    );
    const flight = createMediaViewerFlight(() => undefined, { targets: () => ({ img, backdrop }) });
    const track = createCarouselTrack(() => undefined, { target: () => trackEl });
    flight.fadeIn(targetSpringRect(target, 10), target);
    const before = flight.snapshot();
    track.setOffset(-80);
    flight.closeTo(from, target, {
      offsetX: track.stop().offset,
      velocity: { vx: -300, vy: 0 },
      preset: SPRING_FLICK,
    });
    expect(flight.snapshot().rect.x).toBeCloseTo(before.rect.x - 80, 6);
    img.last()!.finish();
    expect(flight.snapshot().rect).toEqual(from);

    const imgs: HTMLImageElement[] = [];
    const scope = { querySelectorAll: () => imgs };
    imgs.push(
      ...["1", "2", "3"].map(
        (n) =>
          ({
            src: `https://example.test/${n}.png`,
            alt: n,
            closest: () => scope,
          }) as unknown as HTMLImageElement,
      ),
    );
    const gallery = collectMediaViewerGallery(must(imgs[1]));
    expect(gallery.index).toBe(1);
    expect(gallery.items).toHaveLength(3);
  });
});
