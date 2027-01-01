import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHoverChannel, createPreviewIntent, PREVIEW_HOVER_DELAY_MS } from "./linkPreview";
import {
  addDescribedBy,
  createTooltipIntent,
  createTooltipMorph,
  placeTooltip,
  readTooltipContent,
  shouldGlideTooltip,
  TOOLTIP_FOCUS_DELAY_MS,
  TOOLTIP_HOVER_DELAY_MS,
  TOOLTIP_WARM_MS,
} from "./tooltip";

const box = (left: number, top: number, width = 40, height = 40) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});
const fakeEl = (attrs: Record<string, string>) =>
  ({
    hasAttribute: (n: string) => n in attrs,
    getAttribute: (n: string) => (n in attrs ? attrs[n] : null),
    setAttribute: (n: string, v: string) => {
      attrs[n] = v;
    },
    removeAttribute: (n: string) => {
      delete attrs[n];
    },
  }) as unknown as Element;

describe("tooltip contract", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("places, flips, clamps to viewport, and glides only when warm, fine-pointer, unreduced, and within 220px", () => {
    const vp = { width: 1200, height: 800 };
    const size = { width: 120, height: 28 };
    expect(placeTooltip(box(500, 300, 40, 32), size, vp)).toEqual({
      left: 460,
      top: 266,
      side: "top",
      originX: 60,
      originY: 28,
    });
    expect(placeTooltip(box(500, 10, 40, 32), size, vp).side).toBe("bottom");
    expect(placeTooltip(box(60, 30, 40, 32), size, { width: 160, height: 80 }).side).toBe("top");
    expect(placeTooltip(box(4, 300, 32, 32), size, vp)).toMatchObject({ left: 12, originX: 8 });

    const origin = box(100, 100);
    const warm = { warm: true, finePointer: true, reducedMotion: false };
    expect(shouldGlideTooltip(origin, box(320, 100), warm)).toBe(true);
    expect(shouldGlideTooltip(origin, box(320.5, 100), warm)).toBe(false);
    expect(shouldGlideTooltip(origin, box(140, 100), { ...warm, warm: false })).toBe(false);
    expect(shouldGlideTooltip(origin, box(140, 100), { ...warm, finePointer: false })).toBe(false);
    expect(shouldGlideTooltip(origin, box(140, 100), { ...warm, reducedMotion: true })).toBe(false);
  });

  it("keeps expanded pane tooltips and suppresses open popup triggers", () => {
    const attrs = { "data-tooltip": "Toggle pane", "aria-expanded": "true" };
    expect(readTooltipContent(fakeEl(attrs))?.text).toBe(attrs["data-tooltip"]);
    expect(readTooltipContent(fakeEl({ ...attrs, "aria-haspopup": "menu" }))).toBeNull();
  });

  it("parses attributes, rejects blank targets, and preserves aria-describedby tokens", () => {
    expect(readTooltipContent(fakeEl({ "data-tooltip": "  " }))).toBeNull();
    expect(
      readTooltipContent(
        fakeEl({
          "data-tooltip": "Usage",
          "data-tooltip-tone": "warn",
          "data-tooltip-overflow": "true",
        }),
      ),
    ).toMatchObject({ text: "Usage", tone: "warn", overflowOnly: true });

    const attrs: Record<string, string> = { "aria-describedby": "hint-a" };
    const restore = addDescribedBy(fakeEl(attrs), "tip-1");
    expect(attrs["aria-describedby"]).toBe("hint-a tip-1");
    restore();
    expect(attrs["aria-describedby"]).toBe("hint-a");
  });

  it("coordinates hover/focus delays, warm glide window, and mutual exclusion with LinkPreview", () => {
    const channel = createHoverChannel();
    const focused = new Set(["btn"]);
    const openTip = vi.fn(() => true);
    const closeTip = vi.fn();
    const openLink = vi.fn(() => true);
    const closeLink = vi.fn();
    const deps = {
      stillFocused: (t: string) => focused.has(t),
      setTimer: (run: () => void, ms: number) => setTimeout(run, ms),
      clearTimer: (id: number) => clearTimeout(id),
      now: () => Date.now(),
      channel,
    };
    const tip = createTooltipIntent<string>({ open: openTip, close: closeTip, ...deps });
    const link = createPreviewIntent<string>({ open: openLink, close: closeLink, ...deps });

    tip.hover("a", 0);
    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS - 1);
    expect(openTip).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(openTip).toHaveBeenLastCalledWith("a", false);

    tip.leave("a");
    vi.advanceTimersByTime(TOOLTIP_WARM_MS - 1);
    link.hover("url", 20);
    expect(openLink).toHaveBeenLastCalledWith("url", true, 20);
    expect(closeTip).toHaveBeenLastCalledWith(true);

    tip.focus("btn");
    vi.advanceTimersByTime(TOOLTIP_FOCUS_DELAY_MS);
    expect(openTip).toHaveBeenLastCalledWith("btn", false);
    expect(closeLink).toHaveBeenLastCalledWith(true);
    expect(tip.dismiss()).toBe(true);
    link.hover("url-2", 10);
    expect(link.shown()).toBeNull();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    expect(link.shown()).toBe("url-2");
  });

  it("guards lines.animate() when Web Animations API is absent", () => {
    const morph = createTooltipMorph();
    expect(() => morph.play({ lines: {}, textChanged: true })).not.toThrow();
    expect(morph.active()).toBe(false);
  });
});
