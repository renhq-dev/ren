import { describe, expect, it } from "vitest";
import { imageErrorLayout } from "./imageErrorLayout";

describe("imageErrorLayout", () => {
  it("always chooses compact in contain mode", () => {
    expect(imageErrorLayout(null, true)).toBe("compact");
    expect(imageErrorLayout({ w: 32, h: 32 }, true)).toBe("compact");
    expect(imageErrorLayout({ w: 800, h: 600 }, true)).toBe("compact");
  });

  it("chooses full when dimensions are unknown or spacious", () => {
    expect(imageErrorLayout(null)).toBe("full");
    expect(imageErrorLayout({ w: 220, h: 140 })).toBe("full");
    expect(imageErrorLayout({ w: 640, h: 360 })).toBe("full");
  });

  it("chooses tile for small, short, or very narrow frames", () => {
    expect(imageErrorLayout({ w: 32, h: 32 })).toBe("tile");
    expect(imageErrorLayout({ w: 300, h: 43 })).toBe("tile");
    expect(imageErrorLayout({ w: 219, h: 119 })).toBe("tile");
    expect(imageErrorLayout({ w: 139, h: 200 })).toBe("tile");
    expect(imageErrorLayout({ w: 219, h: 139 })).toBe("tile");
  });

  it("chooses bar for wide or short-wide frames", () => {
    expect(imageErrorLayout({ w: 220, h: 44 })).toBe("bar");
    expect(imageErrorLayout({ w: 220, h: 139 })).toBe("bar");
    expect(imageErrorLayout({ w: 500, h: 200 })).toBe("bar");
  });

  it("chooses compact for narrow tall frames", () => {
    expect(imageErrorLayout({ w: 140, h: 140 })).toBe("compact");
    expect(imageErrorLayout({ w: 219, h: 200 })).toBe("compact");
  });

  it("handles downscaled panoramic images in narrow containers without clipping Retry", () => {
    expect(imageErrorLayout({ w: 1200, h: 60 }, false, 320)).toBe("bar");
    expect(imageErrorLayout({ w: 1200, h: 60 }, false, 180)).toBe("tile");
    expect(imageErrorLayout({ w: 1200, h: 500 }, false, 320)).toBe("bar");
  });
});
