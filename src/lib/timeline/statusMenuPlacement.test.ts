import { describe, expect, it } from "vitest";
import { placeStatusMenu } from "./statusMenuPlacement";

const DESKTOP = { left: 0, top: 0, width: 1280, height: 800 };
const PHONE = { left: 0, top: 0, width: 390, height: 844 };

describe("placeStatusMenu", () => {
  const row = (top: number) => ({ left: 300, top, width: 220, height: 20 });
  const panel = (height: number) => ({ left: 0, width: 280, height });

  it("opens above a status row resting on the dock, flush with its start", () => {
    const desk = { bounds: DESKTOP, viewport: DESKTOP, safeTop: 0 };
    const placed = placeStatusMenu({ anchor: row(700), panel: panel(160), ...desk });
    expect(placed).toEqual({
      left: 300,
      top: 534,
      maxHeight: 360,
      shift: 4,
      origin: "12px bottom",
    });
  });

  it("opens below a row near the top with more room there and caps a long list", () => {
    const desk = { bounds: DESKTOP, viewport: DESKTOP, safeTop: 0 };
    const placed = placeStatusMenu({ anchor: row(80), panel: panel(900), ...desk });
    expect(placed).toMatchObject({ top: 106, maxHeight: 360, shift: -4, origin: "12px top" });
  });

  it("stays inside a phone viewport and under its safe area", () => {
    const anchor = { left: 16, top: 140, width: 300, height: 20 };
    const phone = { bounds: PHONE, viewport: PHONE, safeTop: 47 };
    const placed = placeStatusMenu({ anchor, panel: panel(200), ...phone });
    expect(placed).toMatchObject({ left: 16, top: 166, shift: -4 });
    const wide = placeStatusMenu({ anchor: { ...anchor, left: 200 }, panel: panel(100), ...phone });
    expect(wide.left).toBe(102);
    expect(wide.top).toBe(166);
  });
});
