import { describe, expect, it } from "vitest";
import { must } from "../../test/assert";
import {
  buildNeutralChromaOverrides,
  contrastRatioHex,
  hexToOklch,
  NEUTRAL_PALETTE_BASE,
  scaleHexChroma,
} from "./oklchProbe";

describe("dev-only OKLCH neutral chroma probe", () => {
  it("returns no overrides at 100% and reduces chroma while preserving lightness and AA contrast", () => {
    expect(buildNeutralChromaOverrides(100)).toEqual({});

    const baseBgCanvas = must(NEUTRAL_PALETTE_BASE["--bg-canvas"], "--bg-canvas");
    const baseCanvas = hexToOklch(baseBgCanvas);
    const neutralCanvasHex = scaleHexChroma(baseBgCanvas, 0);
    const neutralCanvas = hexToOklch(neutralCanvasHex);

    expect(baseCanvas.c).toBeGreaterThan(0.01);
    expect(neutralCanvas.c).toBeLessThan(0.002);
    expect(Math.abs(neutralCanvas.l - baseCanvas.l)).toBeLessThan(0.01);

    const overrides = buildNeutralChromaOverrides(35);
    expect(Object.keys(overrides)).toContain("--bg-canvas");
    expect(overrides["--surface-muted-ink"]).toBe(overrides["--text-muted"]);
    expect(
      contrastRatioHex(
        must(overrides["--text-primary"], "override --text-primary"),
        must(overrides["--bg-canvas"], "override --bg-canvas"),
      ),
    ).toBeGreaterThan(14);
    expect(
      contrastRatioHex(
        must(overrides["--text-muted"], "override --text-muted"),
        must(overrides["--bg-canvas"], "override --bg-canvas"),
      ),
    ).toBeGreaterThan(4.5);
    expect(
      contrastRatioHex(
        must(NEUTRAL_PALETTE_BASE["--text-placeholder"], "--text-placeholder"),
        must(NEUTRAL_PALETTE_BASE["--bg-surface"], "--bg-surface"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatioHex(
        must(overrides["--text-placeholder"], "override --text-placeholder"),
        must(overrides["--bg-surface"], "override --bg-surface"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      hexToOklch(must(NEUTRAL_PALETTE_BASE["--text-placeholder"], "--text-placeholder")).l,
    ).toBeLessThan(hexToOklch(must(NEUTRAL_PALETTE_BASE["--text-muted"], "--text-muted")).l);
  });
});
