import { describe, expect, it } from "vitest";
import {
  clamp,
  clampUnit,
  createAnchoredPlacer,
  MENU_GAP,
  MENU_ORIGIN_INSET,
  placeClippedMenu,
  placeMenu,
  restingBox,
  SLIDE_DOWN,
  SLIDE_UP,
  type PlacementMetrics,
} from "./placement";

const DESKTOP = { left: 0, top: 0, width: 1280, height: 800 };
const PHONE = { left: 0, top: 0, width: 390, height: 844 };

const placePicker = createAnchoredPlacer({ side: "above", maxHeight: 480 });
const placeModelPicker = createAnchoredPlacer({ side: "above", maxHeight: 360, sizing: "fixed" });
const placeMentions = createAnchoredPlacer({
  side: "above",
  maxHeight: 280,
  respectClipTop: true,
  heightOnly: true,
});
const placeLocation = createAnchoredPlacer({
  side: "below-or-bottom",
  align: "center",
  bounds: "viewport",
  inset: 12,
  maxHeight: 380,
  minRoom: 180,
  sizing: "fixed",
});
const placeLocationList = createAnchoredPlacer({
  side: "below-or-bottom",
  align: "center",
  bounds: "viewport",
  inset: 12,
  maxHeight: 380,
  minRoom: 180,
  sizing: "fit-below",
});
const placeLocationMenu = createAnchoredPlacer({
  side: "below-or-above",
  align: "end",
  bounds: "clipped",
  gap: MENU_GAP,
  maxHeight: 440,
  minRoom: 320,
  verticalAnchor: "top",
  origin: "menu",
  originInset: MENU_ORIGIN_INSET,
});
const placeTargetPicker = createAnchoredPlacer({
  side: "above-or-below",
  bounds: "main",
  inset: 12,
  maxHeight: 344,
  sizing: "fixed",
  minRoom: 180,
  respectClipTop: true,
  aboveClearance: 20,
  constrainWidth: true,
});
const placeClippedMenuStart = createAnchoredPlacer({
  side: "below",
  align: "start",
  bounds: "clipped",
  gap: MENU_GAP,
  sizing: "none",
  origin: "menu",
  originInset: MENU_ORIGIN_INSET,
});
const placeStatusMenu = createAnchoredPlacer({
  side: "above-or-below",
  align: "start",
  bounds: "viewport",
  gap: MENU_GAP,
  maxHeight: 360,
  minRoom: "panel",
  verticalAnchor: "top",
  respectClipTop: true,
  origin: "start",
  originInset: MENU_ORIGIN_INSET,
});

describe("clamp / clampUnit", () => {
  it("lets the lower bound win when the bounds cross", () => {
    expect([clamp(5, 0, 10), clamp(-1, 0, 10), clamp(11, 0, 10)]).toEqual([5, 0, 10]);
    expect([clamp(5, 12, 8), clamp(20, 12, 8)]).toEqual([12, 12]);
    expect([clampUnit(-Infinity), clampUnit(0.4), clampUnit(Infinity)]).toEqual([0, 0.4, 1]);
    expect(clampUnit(Number.NaN)).toBeNaN();
  });
});

describe("above-anchored placers", () => {
  it("aligns, clamps horizontally to bounds, caps height above safeTop/clipTop, and rounds to whole pixels", () => {
    const base = {
      panel: { left: 0, width: 304, height: 200 },
      bounds: { width: 698, height: 100 },
      viewport: { left: 0, top: -666, width: 698, height: 800 },
      safeTop: 0,
    };
    expect(placePicker({ anchor: { left: 52, top: 54, width: 160, height: 38 }, ...base })).toEqual(
      { left: 52, bottom: 54, maxHeight: 480, origin: "80px bottom" },
    );
    expect(
      placePicker({
        anchor: { left: 424.3, top: 54.4, width: 112.7, height: 38 },
        ...base,
        bounds: { width: 698.4, height: 100.2 },
        viewport: { left: -281.5, top: -600.25, width: 1280.6, height: 800.75 },
      }),
    ).toMatchObject({ left: 386, bottom: 54, maxHeight: 480 });
    expect(
      placePicker({
        anchor: { left: 53, top: 54, width: 129, height: 38 },
        panel: { left: 0, width: 336, height: 200 },
        bounds: { width: 369, height: 100 },
        viewport: { left: 0, top: 54 - 358, width: 369, height: 800 },
        safeTop: 81,
      }).maxHeight,
    ).toBe(257);

    const short = {
      anchor: { left: 52, top: 54, width: 140, height: 38 },
      panel: { left: 0, width: 336, height: 150 },
      bounds: { width: 698, height: 100 },
      viewport: { left: 0, top: 54 - 300, width: 698, height: 400 },
      safeTop: 0,
      clipTop: 54 - 300 + 53,
    };
    expect(placeModelPicker(short).height).toBe(231);
    expect(
      placeModelPicker({
        ...short,
        panel: { left: 0, width: 336, height: 330 },
        viewport: { ...short.viewport, top: 54 - 720, height: 800 },
        clipTop: undefined,
      }).height,
    ).toBe(360);
    expect(
      createAnchoredPlacer({ side: "above", maxHeight: 560 })({
        anchor: { left: 8, top: 754, width: 220, height: 38 },
        panel: { left: 0, width: 352, height: 400 },
        bounds: { width: 1280, height: 800 },
        viewport: DESKTOP,
        safeTop: 0,
      }),
    ).toEqual({ left: 8, bottom: 54, maxHeight: 560, origin: "110px bottom" });
    expect(
      placeMentions({
        anchor: { left: 0, top: 130, width: 700, height: 110 },
        panel: { left: 0, width: 702, height: 200 },
        bounds: { width: 700, height: 110 },
        viewport: PHONE,
        safeTop: 40,
      }).maxHeight,
    ).toBe(70);
  });
});

describe("location and clipped flipping placers", () => {
  const trigger = { left: 560, top: 380, width: 160, height: 34 };
  const loc = (overrides: Partial<PlacementMetrics> = {}) =>
    placeLocation({
      anchor: trigger,
      panel: { left: 0, width: 372, height: 380 },
      bounds: { width: 1280, height: 800 },
      viewport: DESKTOP,
      safeTop: 0,
      ...overrides,
    });

  it("centers below, flips above tight keyboards/safeTop, and keeps integer pixels", () => {
    expect(loc()).toEqual({ left: 454, top: 422, height: 362, shift: -4, origin: "186px top" });
    expect(
      loc({ viewport: { left: 0, top: 0, width: 1180, height: 260 }, safeTop: 52 }),
    ).toMatchObject({ top: 60, height: 192, shift: 4 });
    const frac = loc({
      anchor: { left: 560.3, top: 380.4, width: 160.7, height: 34.2 },
      viewport: { left: 0.4, top: 0.3, width: 1180.2, height: 260.6 },
      safeTop: 52,
    });
    expect([
      Number.isInteger(frac.left),
      Number.isInteger(frac.top),
      Number.isInteger(frac.height),
    ]).toEqual([true, true, true]);
    expect(
      placeLocationList({
        anchor: trigger,
        panel: { left: 0, width: 372, height: 200 },
        bounds: { width: 1280, height: 800 },
        viewport: DESKTOP,
        safeTop: 0,
      }).maxHeight,
    ).toBe(362);

    const dialog = {
      bounds: { width: 880, height: 640 },
      viewport: { left: -200, top: -80, width: 1280, height: 800 },
      safeTop: 0,
    };
    const above = placeLocationMenu({
      anchor: { left: 370, top: 366, width: 132, height: 32 },
      panel: { left: 0, width: 320, height: 500 },
      ...dialog,
    });
    expect(above).toMatchObject({ maxHeight: 352, top: 8, shift: 4 });
    expect(above.origin).toMatch(/px bottom$/);
  });
});

describe("main-constrained target picker", () => {
  const main = { left: 260, top: 0, width: 700, height: 900 };
  const target = (overrides: Partial<PlacementMetrics> = {}) =>
    placeTargetPicker({
      anchor: { left: 320, top: 440, width: 136, height: 32 },
      panel: { left: 0, width: 516, height: 344 },
      bounds: { width: 1280, height: 900 },
      viewport: { left: 0, top: 0, width: 1280, height: 900 },
      safeTop: 0,
      main,
      ...overrides,
    });

  it("aligns flush-left and opens above the trigger on standard desktop and iPad layouts", () => {
    expect(target()).toEqual({
      left: 320,
      bottom: 468,
      height: 344,
      maxWidth: 676,
      shift: SLIDE_UP,
      origin: "68px bottom",
    });

    expect(
      target({
        anchor: { left: 260, top: 440, width: 136, height: 32 },
        main: undefined,
      }),
    ).toEqual({
      left: 260,
      bottom: 468,
      height: 344,
      maxWidth: 1256,
      shift: SLIDE_UP,
      origin: "68px bottom",
    });
  });

  it("clamps horizontally within main bounds and caps maxWidth on narrow split views", () => {
    expect(target({ anchor: { left: 262, top: 440, width: 136, height: 32 } })).toMatchObject({
      left: 272,
      maxWidth: 676,
      origin: "58px bottom",
    });

    expect(target({ anchor: { left: 600, top: 440, width: 136, height: 32 } })).toMatchObject({
      left: 432,
      maxWidth: 676,
      origin: "236px bottom",
    });

    const narrow = target({
      anchor: { left: 252, top: 440, width: 136, height: 32 },
      main: { left: 240, top: 0, width: 460, height: 768 },
      bounds: { width: 1024, height: 768 },
      viewport: { left: 0, top: 0, width: 1024, height: 768 },
    });
    expect(narrow).toEqual({
      left: 252,
      bottom: 336,
      height: 344,
      maxWidth: 436,
      shift: SLIDE_UP,
      origin: "68px bottom",
    });
  });

  it("flips below when vertical space above is too tight and picks the taller side in very short viewports", () => {
    const clippedByBar = target({
      anchor: { left: 320, top: 200, width: 136, height: 32 },
      clipTop: 52,
      bounds: { width: 1280, height: 600 },
      viewport: { left: 0, top: 0, width: 1280, height: 600 },
    });
    expect(clippedByBar).toEqual({
      left: 320,
      top: 240,
      height: 344,
      maxWidth: 676,
      shift: SLIDE_DOWN,
      origin: "68px top",
    });
    expect(clippedByBar.bottom).toBeUndefined();

    const clippedBySafeTop = target({
      anchor: { left: 320, top: 210, width: 136, height: 32 },
      safeTop: 60,
      bounds: { width: 1280, height: 480 },
      viewport: { left: 0, top: 0, width: 1280, height: 480 },
    });
    expect(clippedBySafeTop).toMatchObject({
      top: 250,
      height: 218,
      shift: SLIDE_DOWN,
      origin: "68px top",
    });

    const veryShortBelowWins = target({
      anchor: { left: 320, top: 160, width: 136, height: 32 },
      clipTop: 44,
      bounds: { width: 1280, height: 360 },
      viewport: { left: 0, top: 0, width: 1280, height: 360 },
    });
    expect(veryShortBelowWins).toMatchObject({
      top: 200,
      height: 148,
      shift: SLIDE_DOWN,
      origin: "68px top",
    });

    const veryShortAboveWins = target({
      anchor: { left: 320, top: 220, width: 136, height: 32 },
      clipTop: 44,
      bounds: { width: 1280, height: 360 },
      viewport: { left: 0, top: 0, width: 1280, height: 360 },
    });
    expect(veryShortAboveWins).toMatchObject({
      bottom: 148,
      height: 160,
      shift: SLIDE_UP,
      origin: "68px bottom",
    });
    expect(veryShortAboveWins.top).toBeUndefined();
  });

  it("produces integer pixels for fractional anchor, viewport, and main metrics", () => {
    const above = target({
      anchor: { left: 320.4, top: 440.6, width: 136.3, height: 32.4 },
      bounds: { width: 1280.6, height: 900.4 },
      viewport: { left: 0.3, top: 0.2, width: 1280.6, height: 900.4 },
      main: { left: 260.4, top: 0.2, width: 460.5, height: 900.4 },
      safeTop: 24.5,
    });
    expect([
      Number.isInteger(above.left),
      Number.isInteger(above.bottom),
      Number.isInteger(above.height),
      Number.isInteger(above.maxWidth),
    ]).toEqual([true, true, true, true]);
    expect(above.left! + Math.min(516, above.maxWidth!)).toBeLessThanOrEqual(260.4 + 460.5 - 12);
    expect(above.left!).toBeGreaterThanOrEqual(260.4 + 12);

    const below = target({
      anchor: { left: 320.6, top: 140.4, width: 136.3, height: 32.7 },
      bounds: { width: 1280.4, height: 500.6 },
      viewport: { left: 0.2, top: 0.4, width: 1280.4, height: 500.6 },
      main: { left: 260.6, top: 0.4, width: 700.3, height: 500.6 },
    });
    expect([
      Number.isInteger(below.left),
      Number.isInteger(below.top),
      Number.isInteger(below.height),
      Number.isInteger(below.maxWidth),
    ]).toEqual([true, true, true, true]);
  });
});

describe("menus, restingBox, status menu, and field/select placers", () => {
  it("keeps end- and start-aligned menus inside viewport/dialog bounds and safeTop", () => {
    const desk = {
      panel: { left: 0, width: 240, height: 230 },
      bounds: { width: 1280, height: 800 },
      viewport: DESKTOP,
      safeTop: 0,
    };
    expect(
      placeMenu({ anchor: { left: 272.2, top: 99.8, width: 28, height: 28 }, ...desk }),
    ).toEqual({ left: 60, top: 134, shift: -4, origin: "226px 0px" });
    expect(placeMenu({ anchor: { left: 1270, top: 790, width: 0, height: 0 }, ...desk })).toEqual({
      left: 1032,
      top: 562,
      shift: 4,
      origin: "228px 228px",
    });
    const dialog = {
      panel: { left: 0, width: 200, height: 90 },
      bounds: { width: 700, height: 680 },
      viewport: { left: -370, top: -110, width: 1440, height: 900 },
      safeTop: 0,
    };
    expect(
      placeClippedMenu({ anchor: { left: 60, top: 10, width: 22, height: 22 }, ...dialog }),
    ).toEqual({ left: 8, top: 38, shift: -4, origin: "63px 0px" });
    expect(
      placeClippedMenuStart({
        anchor: { left: 760, top: 560, width: 24, height: 24 },
        panel: { left: 0, width: 300, height: 160 },
        bounds: { width: 900, height: 640 },
        viewport: { left: -270, top: -130, width: 1440, height: 900 },
        safeTop: 0,
      }),
    ).toMatchObject({ left: 592, top: 472, shift: 4 });
  });

  it("undoes press scale in restingBox and flips fixed model fields when needed", () => {
    const box = restingBox(
      { left: 101.5, top: 50.57, width: 97, height: 36.86 },
      { width: 100, height: 38 },
    );
    expect([box.left, box.width, box.height]).toEqual([100, 100, 38]);
    expect(box.top).toBeCloseTo(50, 5);

    const combined = createAnchoredPlacer({
      side: "below-or-above",
      bounds: "clipped",
      gap: MENU_GAP,
      originInset: MENU_ORIGIN_INSET,
      maxHeight: 360,
      sizing: "fixed",
      minRoom: 320,
      clampAnchorY: true,
    });
    expect(
      combined({
        anchor: { left: 16, top: 580, width: 358, height: 44 },
        panel: { left: 0, width: 320, height: 360 },
        bounds: { width: 390, height: 844 },
        viewport: PHONE,
        safeTop: 0,
      }).bottom,
    ).toBeDefined();
    expect(
      combined({
        anchor: { left: 16, top: 200, width: 358, height: 44 },
        panel: { left: 0, width: 320, height: 360 },
        bounds: { width: 390, height: 844 },
        viewport: PHONE,
        safeTop: 0,
      }),
    ).toMatchObject({ top: 250, height: 360 });
  });

  it("opens status menus above or below with start-aligned origin and phone safe area", () => {
    const row = (top: number) => ({ left: 300, top, width: 220, height: 20 });
    const panel = (height: number) => ({ left: 0, width: 280, height });
    const desk = { bounds: DESKTOP, viewport: DESKTOP, safeTop: 0 };
    expect(placeStatusMenu({ anchor: row(700), panel: panel(160), ...desk })).toEqual({
      left: 300,
      top: 534,
      maxHeight: 360,
      shift: 4,
      origin: "12px bottom",
    });
    expect(placeStatusMenu({ anchor: row(80), panel: panel(900), ...desk })).toMatchObject({
      top: 106,
      maxHeight: 360,
      shift: -4,
      origin: "12px top",
    });
    const anchor = { left: 16, top: 140, width: 300, height: 20 };
    const phone = { bounds: PHONE, viewport: PHONE, safeTop: 47 };
    expect(placeStatusMenu({ anchor, panel: panel(200), ...phone })).toMatchObject({
      left: 16,
      top: 166,
      shift: -4,
    });
    const wide = placeStatusMenu({ anchor: { ...anchor, left: 200 }, panel: panel(100), ...phone });
    expect(wide.left).toBe(102);
    expect(wide.top).toBe(166);
  });
});

describe("createAnchoredPlacer sized for a select", () => {
  const placeSelect = createAnchoredPlacer({
    side: "below-or-above",
    bounds: "clipped",
    gap: MENU_GAP,
    originInset: MENU_ORIGIN_INSET,
    maxHeight: 320,
    minRoom: 200,
    clampAnchorY: true,
  });
  const metrics = (over: Partial<PlacementMetrics> = {}): PlacementMetrics => ({
    anchor: { left: 40, top: 100, width: 200, height: 34 },
    panel: { left: 0, width: 260, height: 300 },
    bounds: { width: 560, height: 640 },
    viewport: { left: 0, top: 0, width: 560, height: 640 },
    safeTop: 0,
    ...over,
  });

  it("opens below the trigger, aligned to its left edge, under a height cap", () => {
    expect(placeSelect(metrics())).toEqual({
      left: 40,
      top: 140,
      maxHeight: 320,
      shift: -4,
      origin: "100px top",
    });
  });

  it("opens above when there is more room there and too little below", () => {
    const placed = placeSelect(metrics({ anchor: { left: 40, top: 520, width: 200, height: 34 } }));
    expect(placed).toMatchObject({ bottom: 126, maxHeight: 320, shift: 4 });
    expect(placed.top).toBeUndefined();
  });

  it("keeps the menu inside the frame and shrinks it to the room left", () => {
    const placed = placeSelect(
      metrics({
        anchor: { left: 400, top: 300, width: 150, height: 34 },
        bounds: { width: 560, height: 560 },
      }),
    );
    expect(placed).toMatchObject({ left: 292, top: 340, maxHeight: 212 });
  });

  it("stays clear of the safe top and a shorter visual viewport", () => {
    const placed = placeSelect(
      metrics({
        anchor: { left: 40, top: 300, width: 200, height: 34 },
        viewport: { left: 0, top: 0, width: 560, height: 420 },
        safeTop: 40,
      }),
    );
    expect(placed).toMatchObject({ bottom: 346, maxHeight: 246 });
  });

  it("pins the menu to the top of the view when its trigger scrolls above it", () => {
    const placed = placeSelect(
      metrics({ anchor: { left: 40, top: -120, width: 200, height: 34 }, safeTop: 20 }),
    );
    expect(placed).toMatchObject({ top: 28, maxHeight: 320, shift: -4 });
    expect(placed.bottom).toBeUndefined();
  });

  it("pins the menu to the bottom of the view when its trigger scrolls below it", () => {
    const placed = placeSelect(metrics({ anchor: { left: 40, top: 900, width: 200, height: 34 } }));
    expect(placed).toMatchObject({ bottom: 8, maxHeight: 320, shift: 4 });
    expect(placed.top).toBeUndefined();
  });

  it("shrinks a clamped menu to the room left in a short view", () => {
    const placed = placeSelect(
      metrics({
        anchor: { left: 40, top: -60, width: 200, height: 34 },
        viewport: { left: 0, top: 0, width: 560, height: 200 },
      }),
    );
    expect(placed).toMatchObject({ top: 8, maxHeight: 184 });
  });
});
