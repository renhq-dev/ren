import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetCachedImageDims,
  getCachedImageDims,
  resetMediaCachesForTest,
  setCachedImageDims,
} from "./mediaCache";

describe("mediaCache", () => {
  beforeEach(() => {
    resetMediaCachesForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("stores valid natural image dimensions and ignores invalid values", () => {
    setCachedImageDims("/local-image?path=/tmp/a.png", 1200, 800);
    expect(getCachedImageDims("/local-image?path=/tmp/a.png")).toEqual({ w: 1200, h: 800 });

    setCachedImageDims("/local-image?path=/tmp/a.png", 0, 500);
    setCachedImageDims("/local-image?path=/tmp/a.png", 400, -1);
    expect(getCachedImageDims("/local-image?path=/tmp/a.png")).toEqual({ w: 1200, h: 800 });

    setCachedImageDims("/local-image?path=/tmp/bad.png", 0, 800);
    setCachedImageDims("/local-image?path=/tmp/bad.png", 0.1, 800);
    expect(getCachedImageDims("/local-image?path=/tmp/bad.png")).toBeNull();

    setCachedImageDims("data:image/png;base64,AAAA", 640, 480);
    setCachedImageDims("blob:https://ren.local/123", 640, 480);
    expect(getCachedImageDims("data:image/png;base64,AAAA")).toBeNull();
    expect(getCachedImageDims("blob:https://ren.local/123")).toBeNull();
  });

  it("never serializes data or blob image URLs to localStorage and strips stale ones on load", () => {
    vi.useFakeTimers();
    const store = new Map<string, string>([
      [
        "ren.imageDims.v1",
        JSON.stringify([
          ["data:image/png;base64,STALE", { w: 100, h: 100 }],
          ["broken", { w: 0, h: 10 }],
          ["malformed", { w: "wide", h: 10 }],
          ["/local-image?path=/tmp/kept.png", { w: 300, h: 200 }],
        ]),
      ],
    ]);
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });

    setCachedImageDims("data:image/png;base64,FRESH", 640, 480);
    setCachedImageDims("blob:https://ren.local/456", 640, 480);
    setCachedImageDims("/local-image?path=/tmp/new.png", 800, 600);
    vi.advanceTimersByTime(300);

    const saved = JSON.parse(store.get("ren.imageDims.v1") ?? "[]") as Array<[string, unknown]>;
    expect(saved.map(([k]) => k)).toEqual([
      "/local-image?path=/tmp/kept.png",
      "/local-image?path=/tmp/new.png",
    ]);
  });

  it("removes cached dimensions with forgetCachedImageDims and persists the deletion", () => {
    vi.useFakeTimers();
    const store = new Map<string, string>();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });

    const a = "/local-video?path=/tmp/a.mp4";
    const b = "/local-video?path=/tmp/b.mp4";
    setCachedImageDims(a, 480, 800);
    setCachedImageDims(b, 1280, 720);
    vi.advanceTimersByTime(300);

    forgetCachedImageDims(a);
    expect(getCachedImageDims(a)).toBeNull();
    expect(getCachedImageDims(b)).toEqual({ w: 1280, h: 720 });
    vi.advanceTimersByTime(300);

    const saved = JSON.parse(store.get("ren.imageDims.v1") ?? "[]") as Array<[string, unknown]>;
    expect(saved.map(([k]) => k)).toEqual([b]);
  });
});
