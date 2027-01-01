import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable } from "../../test/waapi";
import {
  barEdgePose,
  barFadePose,
  barInnerPose,
  barTrackPose,
  dividerPose,
  glideChrome,
  glidePanes,
  isPaneGliding,
  livePaneWidth,
  readChromePose,
  mainInnerPose,
  mainLeftEdgePose,
  mainRightEdgePose,
  stopChromeGlide,
  stopPaneGlide,
} from "./paneGlide";
import { must } from "../../test/assert";

let reduced = false;

beforeEach(() => {
  reduced = false;
  vi.stubGlobal("window", { devicePixelRatio: 1, matchMedia: () => ({ matches: reduced }) });
});

afterEach(() => {
  stopPaneGlide();
  stopChromeGlide();
  vi.unstubAllGlobals();
});

const offsets = (transform: string | null | undefined) =>
  (transform?.match(/-?[\d.]+(?=px)/g) ?? ["0", "0"]).map(Number);

const makeScene = () => ({
  left: new FakeAnimatable(),
  right: new FakeAnimatable(),
  leftDivider: new FakeAnimatable(),
  rightDivider: new FakeAnimatable(),
  mainLeftEdge: new FakeAnimatable(),
  mainRightEdge: new FakeAnimatable(),
  mainInner: new FakeAnimatable(),
});

const fakeUnit = (side: "left" | "right", left: number, top: number, width = 38) => {
  const anim = new FakeAnimatable();
  const unit = Object.assign(anim, {
    dataset: { chromeSide: side },
    layout: { left, top, width },
    getBoundingClientRect() {
      const [x, y] = offsets(anim.live("transform"));
      return {
        left: unit.layout.left + must(x),
        top: unit.layout.top + must(y),
        width: unit.layout.width,
      };
    },
  });
  return unit;
};

describe("paneGlide", () => {
  it("clips the main pane to the moving edges with counter-translated layers that keep the content centered, plus lockstep divider transforms", () => {
    const visible = (insets: { left: number; right: number }, width: number) => {
      const shift = (pose: Keyframe) => offsets(String(pose.transform))[0];
      const left = shift(mainLeftEdgePose(insets));
      const right = must(left) + must(shift(mainRightEdgePose(insets)));
      const inner = right + must(shift(mainInnerPose(insets)));
      return {
        from: Math.max(must(left), right),
        to: Math.min(must(left) + width, right + width),
        inner,
      };
    };
    expect(visible({ left: 260, right: 0 }, 1000)).toEqual({ from: 260, to: 1000, inner: 130 });
    expect(visible({ left: 0, right: 0 }, 1000)).toEqual({ from: 0, to: 1000, inner: 0 });
    expect(visible({ left: 0, right: 280 }, 1000)).toEqual({ from: 0, to: 720, inner: -140 });
    expect(visible({ left: 260, right: 240 }, 1000)).toEqual({ from: 260, to: 760, inner: 10 });
    expect(mainLeftEdgePose({ left: 0, right: 0 })).toEqual({
      transform: "translate3d(0px, 0, 0)",
    });
    expect(dividerPose("left", 260)).toEqual({ transform: "translate3d(260px, 0, 0)" });
    expect(dividerPose("right", 280)).toEqual({ transform: "translate3d(-280px, 0, 0)" });
  });

  it("glides panes and 1px dividers within 280-320ms, keeps transform only, and reverses cleanly", () => {
    const scene = makeScene();
    const settled = vi.fn();
    glidePanes(scene, { left: { from: 260, to: 0, width: 260, onSettle: settled } });
    const stageAnim = scene.mainLeftEdge.last()!;
    const edgeAnim = scene.mainRightEdge.last()!;
    const innerAnim = scene.mainInner.last()!;
    const leftAnim = scene.left.last()!;
    const leftDivAnim = scene.leftDivider.last()!;
    for (const anim of [stageAnim, edgeAnim, innerAnim, leftAnim, leftDivAnim]) {
      expect(anim.options.fill).toBe("none");
      expect(Number(anim.options.duration)).toBeGreaterThanOrEqual(280);
      expect(Number(anim.options.duration)).toBeLessThanOrEqual(320);
    }
    expect(scene.rightDivider.running.size).toBe(0);
    for (const frame of [
      ...stageAnim.keyframes,
      ...edgeAnim.keyframes,
      ...innerAnim.keyframes,
      ...leftAnim.keyframes,
      ...leftDivAnim.keyframes,
    ]) {
      expect(Object.keys(frame)).toEqual(["transform"]);
    }
    expect(leftDivAnim.ends()).toEqual([
      { transform: "translate3d(260px, 0, 0)" },
      { transform: "translate3d(0px, 0, 0)" },
    ]);
    const xs = leftDivAnim.keyframes.map((frame) => offsets(String(frame.transform))[0]);
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeLessThanOrEqual(must(xs[i - 1]));

    stageAnim.seek(64);
    const live = livePaneWidth("left", 0);
    glidePanes(scene, { left: { from: 0, to: 260, width: 260, onSettle: settled } });
    expect(livePaneWidth("left", 0)).toBeCloseTo(live, 2);
    scene.mainLeftEdge.last()!.finish();
    expect([isPaneGliding("left"), isPaneGliding("right"), settled.mock.calls.length]).toEqual([
      false,
      false,
      1,
    ]);

    reduced = true;
    glidePanes(scene, { left: { from: 260, to: 0, width: 260, onSettle: settled } });
    expect(isPaneGliding("left")).toBe(false);
  });

  it("glides chrome units independently per side, reverses without jump, and snaps under reduced motion", () => {
    const left = fakeUnit("left", 8, 8);
    const right = fakeUnit("right", 1295, 17);
    const before = readChromePose([left, right]);
    left.layout = { left: 17, top: 17, width: 38 };
    right.layout = { left: 1168, top: 8, width: 82 };
    glideChrome(before, { left: true, right: true });
    expect([left.running.size, right.running.size]).toEqual([1, 1]);
    left.last()!.seek(64);
    const live = left.getBoundingClientRect();
    const pose = readChromePose([left]);
    left.layout = { left: 8, top: 8, width: 38 };
    glideChrome(pose, { left: true });
    expect(left.getBoundingClientRect().left).toBeCloseTo(live.left, 2);
    stopChromeGlide("left");
    expect([left.running.size, right.running.size]).toEqual([0, 1]);
    stopChromeGlide();
    expect(right.running.size).toBe(0);

    reduced = true;
    glideChrome(readChromePose([left]), { left: true });
    expect(left.running.size).toBe(0);
  });

  it("counter-translates bar edges, clips right overflow, and animates Back/title trigger shifts without snap", () => {
    const shift = (pose: Keyframe) => must(offsets(String(pose.transform))[0]);
    const innerAt = (insets: { left: number; right: number }) =>
      shift(mainLeftEdgePose(insets)) +
      shift(mainRightEdgePose(insets)) +
      shift(mainInnerPose(insets));

    const stationaryTitle = {
      side: "left" as const,
      fromShift: 0,
      toShift: 0,
      fromInset: 0,
      toInset: 0,
    };
    for (const right of [280, 140, 0]) {
      const insets = { left: 0, right };
      expect(260 + innerAt(insets) + 8 + shift(barEdgePose(stationaryTitle, insets))).toBeCloseTo(
        268,
        4,
      );
    }

    const collapsingTitle = {
      side: "left" as const,
      fromShift: 136,
      toShift: 0,
      fromInset: 260,
      toInset: 0,
      fromEndShift: 0,
      toEndShift: 0,
      endFromInset: 0,
      endToInset: 0,
    };
    const visibleStart = (
      edge: typeof collapsingTitle,
      baseLeft: number,
      baseWidth: number,
      insets: { left: number; right: number },
    ) => {
      const outerLeft = innerAt(insets) + baseLeft + shift(barEdgePose(edge, insets, true));
      const outerRight = outerLeft + baseWidth;
      const trackLeft = outerLeft + shift(barTrackPose(edge, insets));
      return { outerRight, trackLeft };
    };
    expect(visibleStart(collapsingTitle, 132, 580, { left: 260, right: 0 })).toEqual({
      outerRight: 712,
      trackLeft: 268,
    });
    expect(visibleStart(collapsingTitle, 132, 580, { left: 130, right: 0 })).toEqual({
      outerRight: 712,
      trackLeft: 200,
    });
    expect(visibleStart(collapsingTitle, 132, 580, { left: 0, right: 0 })).toEqual({
      outerRight: 712,
      trackLeft: 132,
    });

    const expandingTitle = {
      side: "left" as const,
      fromShift: 136,
      toShift: 261,
      fromInset: 0,
      toInset: 260,
      fromEndShift: 0,
      toEndShift: 0,
      endFromInset: 0,
      endToInset: 0,
      trailingInset: 24,
    };
    expect(visibleStart(expandingTitle, 8, 704, { left: 0, right: 0 })).toEqual({
      outerRight: 688,
      trackLeft: 144,
    });
    expect(visibleStart(expandingTitle, 8, 704, { left: 130, right: 0 })).toEqual({
      outerRight: 688,
      trackLeft: 206.5,
    });
    expect(visibleStart(expandingTitle, 8, 704, { left: 260, right: 0 })).toEqual({
      outerRight: 688,
      trackLeft: 269,
    });

    const collapsingContext = {
      side: "right" as const,
      fromShift: -200,
      toShift: 0,
      fromInset: 280,
      toInset: 0,
    };
    expect(
      1440 +
        innerAt({ left: 0, right: 280 }) -
        92 +
        shift(barEdgePose(collapsingContext, { left: 0, right: 280 })),
    ).toBeCloseTo(1148, 4);
    expect(
      1440 +
        innerAt({ left: 0, right: 0 }) -
        92 +
        shift(barEdgePose(collapsingContext, { left: 0, right: 0 })),
    ).toBeCloseTo(1348, 4);

    const expandingContext = {
      side: "right" as const,
      fromShift: -80,
      toShift: -281,
      fromInset: 0,
      toInset: 280,
    };
    expect(
      1428 +
        innerAt({ left: 0, right: 0 }) +
        shift(barEdgePose(expandingContext, { left: 0, right: 0 })),
    ).toBeCloseTo(1348, 4);
    expect(
      1428 +
        innerAt({ left: 0, right: 280 }) +
        shift(barEdgePose(expandingContext, { left: 0, right: 280 })),
    ).toBeCloseTo(1147, 4);

    const innerBackReveal = { side: "right" as const, delta: -34, fromInset: 280, toInset: 0 };
    expect(shift(barInnerPose(innerBackReveal, { left: 0, right: 280 }))).toBeCloseTo(-34, 4);
    expect(shift(barInnerPose(innerBackReveal, { left: 0, right: 0 }))).toBeCloseTo(0, 4);
    expect(
      barFadePose(
        { side: "right", from: 0, to: 1, fromInset: 280, toInset: 0 },
        { left: 0, right: 280 },
      ),
    ).toEqual({ opacity: 0 });
    expect(
      barFadePose(
        { side: "right", from: 0, to: 1, fromInset: 280, toInset: 0 },
        { left: 0, right: 0 },
      ),
    ).toEqual({ opacity: 1 });
    expect(
      barFadePose(
        { side: "right", from: 0.8, to: 0, fromInset: 100, toInset: 280 },
        { left: 0, right: 100 },
      ),
    ).toEqual({ opacity: 0.8 });
    expect(
      barFadePose(
        { side: "right", from: 0.8, to: 0, fromInset: 100, toInset: 280 },
        { left: 0, right: 280 },
      ),
    ).toEqual({ opacity: 0 });

    const scene = makeScene();
    const barTitle = new FakeAnimatable();
    const barTitleTrack = new FakeAnimatable();
    const barContext = new FakeAnimatable();
    const trigger = new FakeAnimatable();
    const back = new FakeAnimatable();
    glidePanes(
      {
        ...scene,
        resolveBarPlan: (fromInsets, toInsets) => ({
          edges: [
            {
              el: barTitle,
              trackEl: barTitleTrack,
              side: "left",
              fromShift: 136,
              toShift: 0,
              fromInset: fromInsets.left,
              toInset: toInsets.left,
            },
            {
              el: barContext,
              side: "right",
              fromShift: 0,
              toShift: 0,
              fromInset: fromInsets.right,
              toInset: toInsets.right,
            },
          ],
          inners: [
            {
              el: trigger,
              side: "left",
              delta: -34,
              fromInset: fromInsets.left,
              toInset: toInsets.left,
            },
          ],
          fades: [
            {
              el: back,
              side: "left",
              from: 0,
              to: 1,
              fromInset: fromInsets.left,
              toInset: toInsets.left,
            },
          ],
        }),
      },
      { left: { from: 260, to: 0, width: 260, onSettle: vi.fn() } },
    );
    expect([
      barTitle.running.size,
      barTitleTrack.running.size,
      barContext.running.size,
      trigger.running.size,
      back.running.size,
    ]).toEqual([1, 1, 1, 1, 1]);
    for (const frame of [...barTitle.last()!.keyframes, ...barTitleTrack.last()!.keyframes]) {
      expect(Object.keys(frame)).toEqual(["transform"]);
    }
    expect(barTitle.last()!.ends()).toEqual([
      { transform: "translate3d(-130px, 0, 0)" },
      { transform: "translate3d(0px, 0, 0)" },
    ]);
    expect(barTitleTrack.last()!.ends()).toEqual([
      { transform: "translate3d(136px, 0, 0)" },
      { transform: "translate3d(0px, 0, 0)" },
    ]);
    expect(barContext.last()!.ends()).toEqual([
      { transform: "translate3d(-130px, 0, 0)" },
      { transform: "translate3d(0px, 0, 0)" },
    ]);
    expect(trigger.last()!.ends()).toEqual([
      { transform: "translate3d(-34px, 0, 0)" },
      { transform: "translate3d(0px, 0, 0)" },
    ]);
    expect(back.last()!.ends()).toEqual([{ opacity: 0 }, { opacity: 1 }]);
  });
});
