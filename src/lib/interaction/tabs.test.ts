import { describe, expect, it } from "vitest";
import {
  indicatorPose,
  measureIndicator,
  resolveTabKey,
  revealScrollLeft,
  rovingIndex,
  UNDERLINE_BASE_PX,
} from "./tabs";

describe("resolveTabKey", () => {
  const all = [true, true, true];

  it("moves to the neighbor and wraps at both ends", () => {
    expect(resolveTabKey("ArrowRight", all, 0)).toBe(1);
    expect(resolveTabKey("ArrowRight", all, 2)).toBe(0);
    expect(resolveTabKey("ArrowLeft", all, 0)).toBe(2);
    expect(resolveTabKey("ArrowLeft", all, 1)).toBe(0);
  });

  it("jumps to the first and last enabled tab", () => {
    const enabled = [false, true, true, false];
    expect(resolveTabKey("Home", enabled, 2)).toBe(1);
    expect(resolveTabKey("End", enabled, 1)).toBe(2);
  });

  it("skips disabled tabs in either direction", () => {
    const enabled = [true, false, true, false];
    expect(resolveTabKey("ArrowRight", enabled, 0)).toBe(2);
    expect(resolveTabKey("ArrowRight", enabled, 2)).toBe(0);
    expect(resolveTabKey("ArrowLeft", enabled, 0)).toBe(2);
  });

  it("stays on the only enabled tab", () => {
    expect(resolveTabKey("ArrowRight", [false, true, false], 1)).toBe(1);
  });

  it("starts from an edge when no tab is selected", () => {
    expect(resolveTabKey("ArrowRight", all, -1)).toBe(0);
    expect(resolveTabKey("ArrowLeft", all, -1)).toBe(2);
  });

  it("does nothing when every tab is disabled", () => {
    expect(resolveTabKey("ArrowRight", [false, false], 0)).toBeNull();
    expect(resolveTabKey("Home", [false, false], 0)).toBeNull();
  });

  it("uses vertical arrows only in a radio group", () => {
    expect(resolveTabKey("ArrowDown", all, 0)).toBeNull();
    expect(resolveTabKey("ArrowUp", all, 0)).toBeNull();
    expect(resolveTabKey("ArrowDown", all, 0, "radiogroup")).toBe(1);
    expect(resolveTabKey("ArrowUp", all, 0, "radiogroup")).toBe(2);
  });

  it("ignores other keys", () => {
    expect(resolveTabKey("Enter", all, 0)).toBeNull();
    expect(resolveTabKey("a", all, 0)).toBeNull();
  });
});

describe("rovingIndex", () => {
  it("keeps the selected tab in the Tab order", () => {
    expect(rovingIndex([true, true, true], 1)).toBe(1);
  });

  it("falls back to the first enabled tab when the selection is disabled", () => {
    expect(rovingIndex([false, true, true], 0)).toBe(1);
    expect(rovingIndex([true, false, true], 1)).toBe(0);
  });

  it("falls back to the first enabled tab when nothing is selected", () => {
    expect(rovingIndex([false, false, true], -1)).toBe(2);
  });

  it("leaves nothing focusable when every tab is disabled", () => {
    expect(rovingIndex([false, false], 0)).toBe(-1);
  });
});

describe("measureIndicator", () => {
  const list = { left: 100, width: 219, layoutWidth: 219, borderLeft: 0, scrollLeft: 0 };
  const scaledRect = (left: number, width: number, scale: number) => ({
    left: left + (width * (1 - scale)) / 2,
    width: width * scale,
  });

  it("keeps fractional tab widths exact", () => {
    expect(measureIndicator({ left: 209.5, width: 109.5, layoutWidth: 109.5 }, list)).toEqual({
      x: 109.5,
      width: 109.5,
    });
  });

  it("measures layout geometry while an ancestor is scaled", () => {
    const scale = 0.97;
    const scaled = { ...list, left: 103, width: 219 * scale };
    const tab = { left: 103 + 50 * scale, width: 80 * scale, layoutWidth: 80 };
    expect(measureIndicator(tab, scaled)).toEqual({ x: 50, width: 80 });
  });

  it("ignores the press scale on the tab itself", () => {
    const pressed = { ...scaledRect(150, 80, 0.97), layoutWidth: 80 };
    expect(measureIndicator(pressed, list)).toEqual({ x: 50, width: 80 });
  });

  it("ignores a press scale inside a scaled ancestor", () => {
    const scale = 0.97;
    const scaled = { ...list, left: 103, width: 219 * scale };
    const rect = scaledRect(103 + 50 * scale, 80 * scale, 0.97);
    expect(measureIndicator({ ...rect, layoutWidth: 80 }, scaled)).toEqual({ x: 50, width: 80 });
  });

  it("offsets by the list border and its scroll position", () => {
    const scrolled = { ...list, borderLeft: 1, scrollLeft: 40 };
    expect(measureIndicator({ left: 104, width: 60, layoutWidth: 60 }, scrolled)).toEqual({
      x: 43,
      width: 60,
    });
  });

  it("reports nothing until the tab is laid out", () => {
    expect(measureIndicator({ left: 0, width: 0, layoutWidth: 0 }, list)).toBeNull();
    expect(
      measureIndicator(
        { left: 0, width: 50, layoutWidth: 50 },
        { ...list, width: 0, layoutWidth: 0 },
      ),
    ).toBeNull();
  });
});

describe("revealScrollLeft", () => {
  const view = { scrollLeft: 0, clientWidth: 200, scrollWidth: 400 };

  it("leaves a fully visible tab alone", () => {
    expect(revealScrollLeft(view, { x: 40, width: 60 }, 16)).toBe(0);
  });

  it("scrolls forward until the tab clears the end fade", () => {
    expect(revealScrollLeft(view, { x: 250, width: 80 }, 16)).toBe(146);
  });

  it("scrolls back until the tab clears the start fade", () => {
    expect(revealScrollLeft({ ...view, scrollLeft: 180 }, { x: 100, width: 60 }, 16)).toBe(84);
  });

  it("stays within the scroll range", () => {
    expect(revealScrollLeft(view, { x: 330, width: 70 }, 16)).toBe(200);
    expect(revealScrollLeft({ ...view, scrollLeft: 50 }, { x: 3, width: 60 }, 16)).toBe(0);
  });
});

describe("indicatorPose", () => {
  it("slides and scales a fixed-width underline so a pick never lays out", () => {
    expect(indicatorPose("underline", { x: 24, width: 50 })).toEqual({
      width: `${UNDERLINE_BASE_PX}px`,
      transform: "translate3d(24px, 0, 0) scaleX(0.5)",
    });
    expect(indicatorPose("underline", { x: 0, width: 87.25 }).width).toBe(
      indicatorPose("underline", { x: 140, width: 42 }).width,
    );
  });

  it("lands the scaled underline exactly on the measured tab span", () => {
    const tab = { x: 31.5, width: 73.37 };
    const pose = indicatorPose("underline", tab);
    const scale = Number(/scaleX\(([\d.]+)\)/.exec(pose.transform)?.[1]);
    expect(UNDERLINE_BASE_PX * scale).toBeCloseTo(tab.width, 1);
    expect(pose.transform.startsWith("translate3d(31.5px, 0, 0)")).toBe(true);
  });

  it("keeps the rail thumb at its real width so its pill caps never stretch", () => {
    expect(indicatorPose("rail", { x: 3, width: 64.5 })).toEqual({
      width: "64.5px",
      transform: "translate3d(3px, 0, 0)",
    });
  });
});
