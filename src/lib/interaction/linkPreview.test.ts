import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPreviewIntent,
  describeExternalLink,
  describeFileLink,
  isPointInHoverBridge,
  isVisibleWithin,
  placeLinkPreview,
  PREVIEW_FOCUS_SETTLE_MS,
  PREVIEW_HOVER_DELAY_MS,
  PREVIEW_LEAVE_DELAY_MS,
} from "./linkPreview";

describe("describeExternalLink", () => {
  it("splits the host from the path, query, and hash", () => {
    expect(
      describeExternalLink("https://github.com/renhq-dev/ren/compare/a1b2c3d...d4e5f6a?w=1#diff"),
    ).toEqual({
      kind: "external",
      head: "github.com",
      tail: "/renhq-dev/ren/compare/a1b2c3d...d4e5f6a?w=1#diff",
    });
  });

  it("shows only the host for a bare origin", () => {
    expect(describeExternalLink("https://example.com/")).toEqual({
      kind: "external",
      head: "example.com",
      tail: "",
    });
  });

  it("keeps the port, marks plain http, and decodes the path for reading", () => {
    expect(describeExternalLink("http://localhost:5173/a%20b/%E2%9C%93")).toEqual({
      kind: "external",
      head: "http://localhost:5173",
      tail: "/a b/✓",
    });
  });

  it("names the real host, never credentials in front of it", () => {
    expect(describeExternalLink("https://github.com@evil.example/login")?.head).toBe(
      "evil.example",
    );
  });

  it("keeps malformed escapes as written", () => {
    expect(describeExternalLink("https://example.com/100%/x")?.tail).toBe("/100%/x");
  });

  it("ignores anything that isn't http or https", () => {
    expect(describeExternalLink("mailto:me@example.com")).toBeNull();
    expect(describeExternalLink("javascript:alert(1)")).toBeNull();
    expect(describeExternalLink("not a url")).toBeNull();
  });
});

describe("describeFileLink", () => {
  it("shortens the home folder and keeps the file name with its line", () => {
    expect(
      describeFileLink({
        path: "/Users/me/.local/state/ren-strategy/roadmap.md",
        line: 118,
        endLine: null,
      }),
    ).toEqual({ kind: "file", head: "~/.local/state/ren-strategy", tail: "/roadmap.md#L118" });
  });

  it("writes a line range the way links do", () => {
    expect(describeFileLink({ path: "/tmp/build/out.log", line: 12, endLine: 40 }).tail).toBe(
      "/out.log#L12-L40",
    );
  });

  it("keeps the folder name and trailing slash together in a shortened preview", () => {
    expect(
      describeFileLink({ path: "/Users/me/ren/src/", line: null, endLine: null }, true),
    ).toEqual({
      kind: "folder",
      head: "~/ren",
      tail: "/src/",
    });
  });

  it("handles files right under home or the root", () => {
    expect(describeFileLink({ path: "/Users/me/notes.md", line: null, endLine: null })).toEqual({
      kind: "file",
      head: "~",
      tail: "/notes.md",
    });
    expect(describeFileLink({ path: "/notes.md", line: null, endLine: null })).toEqual({
      kind: "file",
      head: "",
      tail: "/notes.md",
    });
  });
});

describe("placeLinkPreview", () => {
  const viewport = { width: 1200, height: 800 };
  const size = { width: 300, height: 26 };

  it("sits above the link, aligned with its start", () => {
    expect(placeLinkPreview({ left: 400, top: 300, bottom: 320 }, size, viewport)).toEqual({
      left: 400,
      top: 268,
      side: "above",
      originX: 8,
    });
  });

  it("flips below when there is no room above", () => {
    expect(placeLinkPreview({ left: 400, top: 20, bottom: 40 }, size, viewport)).toMatchObject({
      top: 46,
      side: "below",
    });
  });

  it("stays above when neither side fits", () => {
    expect(
      placeLinkPreview({ left: 40, top: 20, bottom: 40 }, size, { width: 400, height: 60 }),
    ).toMatchObject({ top: 12, side: "above" });
  });

  it("clamps inside the viewport with a margin on both edges", () => {
    const right = placeLinkPreview({ left: 1100, top: 300, bottom: 320 }, size, viewport);
    expect(right.left).toBe(1200 - 300 - 12);
    expect(right.originX).toBe(220);
    expect(placeLinkPreview({ left: 2, top: 300, bottom: 320 }, size, viewport)).toMatchObject({
      left: 12,
      originX: 0,
    });
    expect(
      placeLinkPreview(
        { left: 50, top: 300, bottom: 320 },
        { width: 380, height: 26 },
        {
          width: 390,
          height: 844,
        },
      ).left,
    ).toBe(12);
  });
});

describe("createPreviewIntent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const focused = new Set<string>();
    const open = vi.fn((_target: string, _instant: boolean, _y: number | null) => true);
    const close = vi.fn((_instant: boolean) => {});
    const intent = createPreviewIntent<string>({
      open,
      close,
      stillFocused: (target) => focused.has(target),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (id) => clearTimeout(id),
      now: () => Date.now(),
    });
    return { intent, open, close, focused };
  }

  it("waits for hover intent before showing, then swaps links at once", () => {
    const t = setup();
    t.intent.hover("a", 10);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS - 1);
    expect(t.open).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(t.open).toHaveBeenLastCalledWith("a", false, 10);
    t.intent.hover("b", 30);
    expect(t.open).toHaveBeenLastCalledWith("b", true, 30);
    expect(t.intent.shown()).toBe("b");
  });

  it("skips the delay right after a preview fades, but not after a dismissal", () => {
    const t = setup();
    t.intent.hover("a", 0);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    t.intent.leave("a");
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
    expect(t.close).toHaveBeenLastCalledWith(false);
    vi.advanceTimersByTime(100);
    t.intent.hover("b", 0);
    expect(t.open).toHaveBeenLastCalledWith("b", true, 0);
    t.intent.dismiss();
    t.intent.hover("c", 0);
    expect(t.intent.shown()).toBeNull();
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    expect(t.open).toHaveBeenLastCalledWith("c", false, 0);
  });

  it("closes after leave grace unless keyboard focus remains, and gates warm handoff via allowWarm", () => {
    const t = setup();
    t.intent.hover("a", 0);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    t.intent.leave("a");
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS - 1);
    expect(t.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(t.close).toHaveBeenLastCalledWith(false);
    expect(t.intent.shown()).toBeNull();

    t.focused.add("a");
    t.intent.hover("a", 0);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    t.intent.leave("a");
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS + 100);
    expect(t.intent.shown()).toBe("a");
    expect(t.intent.dismiss()).toBe(true);
    expect(t.intent.shown()).toBeNull();

    const open = vi.fn((_target: string, _instant: boolean, _y: number | null) => true);
    const close = vi.fn((_instant: boolean) => {});
    const cold = createPreviewIntent<string>({
      open,
      close,
      stillFocused: () => false,
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (id) => clearTimeout(id),
      now: () => Date.now(),
      allowWarm: (target) => !target.startsWith("row"),
    });
    cold.hover("row-1", 0);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    expect(open).toHaveBeenLastCalledWith("row-1", false, 0);
    cold.leave("row-1");
    cold.hover("row-2", 0);
    expect(open).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
    expect(close).toHaveBeenLastCalledWith(false);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS - PREVIEW_LEAVE_DELAY_MS - 1);
    expect(open).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(open).toHaveBeenLastCalledWith("row-2", false, 0);
  });

  it("closes the original preview when keyboard focus passes briefly through a second link to a non-link", () => {
    const t = setup();
    t.focused.add("a");
    t.intent.focus("a");
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    expect(t.intent.shown()).toBe("a");

    t.focused.delete("a");
    t.intent.leave("a");
    vi.advanceTimersByTime(10);
    t.focused.add("b");
    t.intent.focus("b");
    vi.advanceTimersByTime(10);
    t.focused.delete("b");
    t.intent.leave("b");

    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS + PREVIEW_FOCUS_SETTLE_MS);
    expect(t.intent.shown()).toBeNull();
    expect(t.close).toHaveBeenLastCalledWith(false);
  });

  it("preserves a new link's pending focus timer when the previous link's leave timer fires first", () => {
    const t = setup();
    t.focused.add("a");
    t.intent.focus("a");
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    expect(t.intent.shown()).toBe("a");

    t.focused.delete("a");
    t.intent.leave("a");
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS - 25);
    t.focused.add("b");
    t.intent.focus("b");

    vi.advanceTimersByTime(25);
    expect(t.intent.shown()).toBeNull();
    expect(t.close).toHaveBeenLastCalledWith(false);

    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    expect(t.intent.shown()).toBe("b");
    expect(t.open).toHaveBeenLastCalledWith("b", true, null);
  });

  it("cancels a pending hover when the pointer leaves or the page scrolls", () => {
    const t = setup();
    t.intent.hover("a", 0);
    t.intent.leave("a");
    t.intent.hover("b", 0);
    t.intent.scroll();
    vi.advanceTimersByTime(1000);
    expect(t.open).not.toHaveBeenCalled();
  });

  it("shows a keyboard-focused link once the focus scroll settles, without the hover delay", () => {
    const t = setup();
    t.focused.add("a");
    t.intent.focus("a");
    t.intent.scroll();
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS - 1);
    t.intent.scroll();
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS - 1);
    expect(t.open).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(t.open).toHaveBeenLastCalledWith("a", true, null);
    expect(PREVIEW_FOCUS_SETTLE_MS).toBeLessThan(PREVIEW_HOVER_DELAY_MS);
    t.intent.scroll();
    expect(t.close).toHaveBeenLastCalledWith(true);
    expect(t.intent.shown()).toBeNull();
  });

  it("names the pending or shown link so only its scrollers dismiss it", () => {
    const t = setup();
    expect(t.intent.target()).toBeNull();
    t.intent.hover("a", 0);
    expect(t.intent.target()).toBe("a");
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    expect(t.intent.target()).toBe("a");
    t.intent.dismiss();
    expect(t.intent.target()).toBeNull();
  });

  it("drops a focus preview when focus moved on before it settled", () => {
    const t = setup();
    t.intent.focus("a");
    vi.advanceTimersByTime(PREVIEW_FOCUS_SETTLE_MS);
    expect(t.open).not.toHaveBeenCalled();
  });

  it("reports whether a dismissal hid a visible preview", () => {
    const t = setup();
    t.intent.hover("a", 0);
    expect(t.intent.dismiss()).toBe(false);
    t.intent.hover("a", 0);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    expect(t.intent.dismiss()).toBe(true);
    expect(t.intent.dismiss()).toBe(false);
  });

  it("closes instead of showing when the link can't be described", () => {
    const t = setup();
    t.open.mockReturnValueOnce(false);
    t.intent.hover("a", 0);
    vi.advanceTimersByTime(PREVIEW_HOVER_DELAY_MS);
    expect(t.intent.shown()).toBeNull();
  });
});

describe("isVisibleWithin", () => {
  const viewport = { left: 0, top: 0, right: 1200, bottom: 800 };
  const dialogBody = { left: 300, top: 100, right: 900, bottom: 500 };

  it("keeps a link that shows in the viewport and every scroller around it", () => {
    expect(
      isVisibleWithin({ left: 320, top: 480, right: 400, bottom: 498 }, [viewport, dialogBody]),
    ).toBe(true);
  });

  it("drops a link pushed below its scroller even while it is still on screen", () => {
    expect(
      isVisibleWithin({ left: 320, top: 520, right: 400, bottom: 538 }, [viewport, dialogBody]),
    ).toBe(false);
    expect(
      isVisibleWithin({ left: 320, top: 500, right: 400, bottom: 518 }, [viewport, dialogBody]),
    ).toBe(false);
  });

  it("drops a link that is off screen or has no box", () => {
    expect(isVisibleWithin({ left: 10, top: 820, right: 90, bottom: 838 }, [viewport])).toBe(false);
    expect(isVisibleWithin({ left: 10, top: 20, right: 10, bottom: 38 }, [viewport])).toBe(false);
  });
});

describe("isPointInHoverBridge", () => {
  const anchor = { left: 400, top: 400, right: 440, bottom: 440 };
  const bubbleAbove = { left: 350, top: 366, right: 490, bottom: 394 };
  const bubbleBelow = { left: 350, top: 446, right: 490, bottom: 474 };

  it("matches points inside the bubble and transit trapezoid while rejecting outside points and empty boxes", () => {
    expect(isPointInHoverBridge({ x: 420, y: 380 }, anchor, bubbleAbove)).toBe(true);
    expect(isPointInHoverBridge({ x: 420, y: 397 }, anchor, bubbleAbove)).toBe(true);
    expect(isPointInHoverBridge({ x: 340, y: 397 }, anchor, bubbleAbove)).toBe(false);
    expect(isPointInHoverBridge({ x: 420, y: 350 }, anchor, bubbleAbove)).toBe(false);
    expect(isPointInHoverBridge({ x: 420, y: 443 }, anchor, bubbleBelow)).toBe(true);
    expect(isPointInHoverBridge({ x: 420, y: 460 }, anchor, bubbleBelow)).toBe(true);
    expect(
      isPointInHoverBridge({ x: 0, y: 0 }, anchor, { left: 0, top: 0, right: 0, bottom: 0 }),
    ).toBe(false);
  });
});
