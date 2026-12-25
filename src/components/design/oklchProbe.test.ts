import { describe, expect, it } from "vitest";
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

    const baseCanvas = hexToOklch(NEUTRAL_PALETTE_BASE["--bg-canvas"]);
    const neutralCanvasHex = scaleHexChroma(NEUTRAL_PALETTE_BASE["--bg-canvas"], 0);
    const neutralCanvas = hexToOklch(neutralCanvasHex);

    expect(baseCanvas.c).toBeGreaterThan(0.01);
    expect(neutralCanvas.c).toBeLessThan(0.002);
    expect(Math.abs(neutralCanvas.l - baseCanvas.l)).toBeLessThan(0.01);

    const overrides = buildNeutralChromaOverrides(35);
    expect(Object.keys(overrides)).toContain("--bg-canvas");
    expect(overrides["--surface-muted-ink"]).toBe(overrides["--text-muted"]);
    expect(contrastRatioHex(overrides["--text-primary"], overrides["--bg-canvas"])).toBeGreaterThan(
      14,
    );
    expect(contrastRatioHex(overrides["--text-muted"], overrides["--bg-canvas"])).toBeGreaterThan(
      4.5,
    );
    expect(
      contrastRatioHex(
        NEUTRAL_PALETTE_BASE["--text-placeholder"],
        NEUTRAL_PALETTE_BASE["--bg-surface"],
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatioHex(overrides["--text-placeholder"], overrides["--bg-surface"]),
    ).toBeGreaterThanOrEqual(4.5);
    expect(hexToOklch(NEUTRAL_PALETTE_BASE["--text-placeholder"]).l).toBeLessThan(
      hexToOklch(NEUTRAL_PALETTE_BASE["--text-muted"]).l,
    );
  });
});
