import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { makeTimelineEntry, makeTimelinePage } from "../../test/builders";
import { stubFrames } from "../../test/domStubs";
import { drain, mount } from "../../test/timelineSession";
import {
  bindBottomAnchor,
  createArrivalMark,
  distanceFromBottom,
  isScrollKey,
  isScrollUpKey,
  JUMP_PILL_DISTANCE_PX,
  opensPrompt,
  resolveScrollBehavior,
  showsJumpPill,
  SMOOTH_SCROLL_MAX_VIEWPORTS,
} from "./scrollAnchor";

type Listener = (event: unknown) => void;
const createFakeTarget = () => {
  const map = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, fn: Listener, options?: { signal?: AbortSignal }) {
      const set = map.get(type) ?? map.set(type, new Set()).get(type)!;
      set.add(fn);
      options?.signal?.addEventListener("abort", () => set.delete(fn), { once: true });
    },
    removeEventListener: (type: string, fn: Listener) => map.get(type)?.delete(fn),
    emit: (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of map.get(type) ?? []) fn({ type, defaultPrevented: false, ...event });
    },
  };
};

function makeHarness(
  opts: {
    scrollHeight?: number;
    clientHeight?: number;
    scrollTop?: number;
    getBoundingClientRect?: () => { top: number };
    children?: readonly unknown[];
  } = {},
) {
  let scrollHeight = opts.scrollHeight ?? 2000;
  let clientWidth = 700;
  let clientHeight = opts.clientHeight ?? 500;
  let scrollTop = opts.scrollTop ?? 1500;
  let reducedMotion = false;
  let layoutReads = 0;
  let resizeCb: ((entries?: ResizeObserverEntry[]) => void) | null = null;
  const contentEl = {} as HTMLElement;
  if (opts.children) Object.assign(contentEl, { children: opts.children });
  const changes: Array<{ stuck: boolean; distance: number; pill: boolean }> = [];
  const scrollToCalls: ScrollToOptions[] = [];
  const win = createFakeTarget();
  const doc = Object.assign(createFakeTarget(), { hidden: false });
  const scrollTarget = createFakeTarget();
  const frames = stubFrames();
  vi.stubGlobal("window", {
    addEventListener: win.addEventListener,
    removeEventListener: win.removeEventListener,
    matchMedia: (q: string) => ({
      matches: q.includes("prefers-reduced-motion") && reducedMotion,
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: (entries?: ResizeObserverEntry[]) => void) {
        resizeCb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        resizeCb = null;
      }
    },
  );
  const scrollEl = {
    get scrollHeight() {
      layoutReads++;
      return scrollHeight;
    },
    get clientWidth() {
      return clientWidth;
    },
    get clientHeight() {
      return clientHeight;
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(next: number) {
      scrollTop = Math.max(0, Math.min(next, Math.max(0, scrollHeight - clientHeight)));
    },
    scrollTo(arg: ScrollToOptions) {
      scrollToCalls.push(arg);
      if (arg.behavior === "instant" && typeof arg.top === "number") scrollEl.scrollTop = arg.top;
    },
    addEventListener: scrollTarget.addEventListener,
    removeEventListener: scrollTarget.removeEventListener,
    emit: scrollTarget.emit,
    ...(opts.getBoundingClientRect ? { getBoundingClientRect: opts.getBoundingClientRect } : {}),
  };
  let keyBlocked: ((e: KeyboardEvent, el: HTMLElement) => boolean) | null = null;
  const anchor = bindBottomAnchor({
    scrollEl: scrollEl as unknown as HTMLElement,
    contentEl,
    isEnabled: () => true,
    isKeyBlocked: (e, el) => Boolean(keyBlocked?.(e, el)),
    onChange: (stuck, distance, pill) => changes.push({ stuck, distance, pill }),
  });
  const flushFrame = (dtMs = 16) => {
    vi.advanceTimersByTime(dtMs);
    frames.flush();
  };
  return {
    anchor,
    scrollEl,
    win,
    doc,
    changes,
    scrollToCalls,
    setScrollHeight: (h: number) => {
      scrollHeight = h;
    },
    setClientWidth: (w: number) => {
      clientWidth = w;
    },
    setClientHeight: (h: number) => {
      clientHeight = h;
      scrollEl.scrollTop = scrollTop;
    },
    setReducedMotion: (v: boolean) => {
      reducedMotion = v;
    },
    setKeyBlocked: (fn: ((e: KeyboardEvent, el: HTMLElement) => boolean) | null) => {
      keyBlocked = fn;
    },
    triggerResize: () =>
      resizeCb?.([
        {
          target: contentEl,
          borderBoxSize: [{ blockSize: scrollHeight, inlineSize: clientWidth }],
          contentRect: { height: scrollHeight, width: clientWidth },
        } as unknown as ResizeObserverEntry,
      ]),
    flushFrame,
    pendingRafs: frames.pending,
    layoutReads: () => layoutReads,
    lastChange: () => changes.at(-1),
  };
}

describe("scrollAnchor", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("covers pure distance, pill, behavior cap, key, and arrival-mark helpers", () => {
    expect([
      distanceFromBottom({ scrollTop: 1200, scrollHeight: 1500, clientHeight: 500 }),
      distanceFromBottom({ scrollTop: 800, scrollHeight: 1500, clientHeight: 500 }),
    ]).toEqual([0, 200]);
    expect([
      showsJumpPill(true, 500),
      showsJumpPill(false, JUMP_PILL_DISTANCE_PX),
      showsJumpPill(false, JUMP_PILL_DISTANCE_PX + 1),
    ]).toEqual([false, false, true]);
    expect([
      resolveScrollBehavior(500 * SMOOTH_SCROLL_MAX_VIEWPORTS, 500, true, false),
      resolveScrollBehavior(500 * SMOOTH_SCROLL_MAX_VIEWPORTS + 1, 500, true, false),
      resolveScrollBehavior(100, 500, true, true),
    ]).toEqual(["smooth", "instant", "instant"]);
    expect([
      isScrollUpKey({ key: " ", shiftKey: true }),
      isScrollUpKey({ key: " ", shiftKey: false }),
      isScrollUpKey({ key: "ArrowUp", shiftKey: true }),
      isScrollUpKey({ key: "PageUp", shiftKey: false, metaKey: true }),
      isScrollUpKey({ key: "Home", shiftKey: false, ctrlKey: true }),
      isScrollUpKey({ key: "PageUp", shiftKey: false, altKey: true }),
      isScrollKey({ key: "End", shiftKey: false }),
      isScrollKey({ key: "ArrowDown", shiftKey: true }),
    ]).toEqual([true, false, false, false, false, false, true, false]);
    expect([
      opensPrompt({ threadId: "a", open: false }, { threadId: "a", open: true }),
      opensPrompt({ threadId: "a", open: false }, { threadId: "b", open: true }),
    ]).toEqual([true, false]);
    let now = 100;
    const mark = createArrivalMark(600, () => now);
    mark.mark();
    now = 650;
    expect([mark.take(), mark.take()]).toEqual([true, false]);
  });

  it("follows growth, exits to reading on upward wheel/scroll even during grace, and ignores non-scrollable wheel", () => {
    const h = makeHarness({ scrollHeight: 400, clientHeight: 500, scrollTop: 0 });
    h.anchor.wheel(-80);
    expect(h.anchor.mode()).toBe("follow");
    h.setScrollHeight(2000);
    h.triggerResize();
    h.flushFrame(16);
    expect(h.scrollEl.scrollTop).toBe(1500);
    h.anchor.grace(1000);
    h.anchor.wheel(-40);
    expect([h.anchor.mode(), h.anchor.isStuck()]).toEqual(["reading", false]);
    h.scrollEl.scrollTop = 1200;
    h.scrollEl.emit("scroll");
    h.setScrollHeight(2600);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.lastChange()]).toEqual([
      1200,
      { stuck: false, distance: 900, pill: true },
    ]);
    h.scrollEl.scrollTop = 2099;
    h.scrollEl.emit("scroll");
    h.flushFrame(16);
    expect([h.anchor.mode(), h.lastChange()?.pill]).toEqual(["follow", false]);

    const bar = makeHarness({ scrollHeight: 2300, clientHeight: 500, scrollTop: 1800 });
    bar.anchor.grace(1000);
    bar.scrollEl.scrollTop = 1500;
    bar.scrollEl.emit("scroll");
    expect(bar.anchor.mode()).toBe("reading");
    bar.setScrollHeight(2600);
    bar.triggerResize();
    expect([bar.scrollEl.scrollTop, bar.anchor.mode()]).toEqual([1500, "reading"]);
  });

  it("keeps the first small upward wheel detached through streaming growth", () => {
    const h = makeHarness();
    h.flushFrame(16);
    vi.advanceTimersByTime(600);
    h.anchor.wheel(-1);
    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("reading");
    h.scrollEl.scrollTop -= 1;
    h.scrollEl.emit("scroll");
    vi.advanceTimersByTime(900);
    h.scrollEl.emit("wheel", { deltaY: -1 });
    h.scrollEl.scrollTop -= 1;
    h.scrollEl.emit("scroll");
    h.setScrollHeight(2025);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.pendingRafs()]).toEqual(["reading", 1498, 0]);

    h.scrollEl.scrollTop = 1524;
    h.scrollEl.emit("scroll");
    h.flushFrame(16);
    expect(h.anchor.mode()).toBe("follow");
    h.anchor.dispose();
  });

  it("stays at the bottom when the viewport grows and shrinks back, whichever of scroll or resize lands first", () => {
    const h = makeHarness();
    h.setClientHeight(800);
    h.setScrollHeight(2032);
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["follow", 1232]);
    h.triggerResize();
    h.setClientHeight(500);
    h.setScrollHeight(2000);
    h.triggerResize();
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.lastChange()?.pill]).toEqual([
      "follow",
      1500,
      false,
    ]);

    h.anchor.wheel(-100);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    h.setClientHeight(800);
    h.triggerResize();
    h.setClientHeight(500);
    h.triggerResize();
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 900]);
  });

  it("snaps to the bottom without a chase when the viewport narrows and its content grows", () => {
    const h = makeHarness();
    h.flushFrame();
    vi.advanceTimersByTime(1000);
    h.setClientWidth(600);
    h.setScrollHeight(2160);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.pendingRafs()]).toEqual(["follow", 1660, 0]);
    h.setScrollHeight(2200);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.pendingRafs()]).toEqual(["follow", 1700, 0]);
  });

  it("keeps following when the viewport widens and the clamped scroll event lands short of the bottom", () => {
    const h = makeHarness();
    h.flushFrame();
    vi.advanceTimersByTime(1000);
    h.setClientWidth(800);
    h.setScrollHeight(1800);
    h.scrollEl.scrollTop = 1300;
    h.setScrollHeight(1840);
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.lastChange()]).toEqual([
      "follow",
      1340,
      { stuck: true, distance: 0, pill: false },
    ]);

    h.anchor.wheel(-100);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    h.setClientWidth(700);
    h.triggerResize();
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 900]);
  });

  it("returns to the bottom after a resize under a resting finger", () => {
    const h = makeHarness();
    h.scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 300 }],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    h.setClientHeight(800);
    h.setScrollHeight(2032);
    h.scrollEl.emit("scroll");
    h.setClientHeight(500);
    h.setScrollHeight(2000);
    h.triggerResize();
    h.scrollEl.emit("touchend", { touches: [], changedTouches: [{ identifier: 1, clientY: 300 }] });
    for (let i = 0; i < 120; i++) h.flushFrame();
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.lastChange()?.pill]).toEqual([
      "follow",
      1500,
      false,
    ]);
  });

  it("returns to the bottom on reopen after a hidden round-trip resize moved the scroll position", () => {
    const h = makeHarness();
    h.doc.hidden = true;
    h.doc.emit("visibilitychange");
    h.setClientHeight(800);
    h.setClientHeight(500);
    h.scrollEl.emit("scroll");
    expect(h.scrollEl.scrollTop).toBe(1200);
    h.doc.hidden = false;
    h.doc.emit("visibilitychange");
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.lastChange()?.pill]).toEqual([
      "follow",
      1500,
      false,
    ]);

    h.anchor.wheel(-100);
    h.scrollEl.scrollTop = 1300;
    h.scrollEl.emit("scroll");
    h.doc.hidden = true;
    h.doc.emit("visibilitychange");
    h.setClientHeight(800);
    h.scrollEl.emit("scroll");
    h.setClientHeight(500);
    h.doc.hidden = false;
    h.doc.emit("visibilitychange");
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 1200]);
  });

  it("defers follow snap during active touch and respects upward touch drag on end/blur", () => {
    const h = makeHarness();
    h.scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 400 }],
      changedTouches: [{ identifier: 1, clientY: 400 }],
    });
    h.setScrollHeight(2300);
    h.triggerResize();
    expect(h.scrollEl.scrollTop).toBe(1500);
    h.win.emit("blur");
    expect([h.scrollEl.scrollTop, h.anchor.mode()]).toEqual([1800, "follow"]);
    h.scrollEl.emit("touchstart", {
      touches: [{ identifier: 2, clientY: 300 }],
      changedTouches: [{ identifier: 2, clientY: 300 }],
    });
    h.scrollEl.emit("touchmove", { touches: [{ identifier: 2, clientY: 380 }] });
    h.scrollEl.scrollTop = 1700;
    h.scrollEl.emit("scroll");
    h.scrollEl.emit("touchend", { touches: [], changedTouches: [{ identifier: 2, clientY: 380 }] });
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 1700]);
  });

  it("caps smooth glide, interrupts on upward scroll, preserves reading on arrive/reveal, and holds toggle/offset", () => {
    const h = makeHarness();
    h.anchor.wheel(-100);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    h.anchor.glide(true);
    expect(h.scrollToCalls.at(-1)).toEqual({ top: 1500, behavior: "smooth" });
    h.scrollEl.scrollTop = 850;
    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("reading");

    h.scrollEl.scrollTop = 100;
    h.scrollEl.emit("scroll");
    h.scrollToCalls.length = 0;
    h.anchor.glide(true);
    expect([h.scrollToCalls.length, h.scrollEl.scrollTop]).toEqual([0, 1500]);

    h.anchor.wheel(-50);
    h.scrollEl.scrollTop = 600;
    h.scrollEl.emit("scroll");
    h.anchor.arrive(true);
    expect(h.anchor.mode()).toBe("reading");
    h.anchor.reveal(() => 1000, true);
    expect(h.scrollToCalls.at(-1)).toEqual({ top: 1000, behavior: "smooth" });
    h.anchor.holdOffset(() => h.setScrollHeight(2400));
    expect(h.scrollEl.scrollTop).toBe(1000);
    h.anchor.dispose();
  });

  it("swaps to the latest pill only after the reveal crosses the threshold and stays detached on growth", () => {
    const h = makeHarness();
    h.anchor.reveal(() => 950, true);
    expect([h.anchor.mode(), h.lastChange()?.pill]).toEqual(["reading", false]);
    h.scrollEl.scrollTop = 1500 - JUMP_PILL_DISTANCE_PX;
    h.scrollEl.emit("scroll");
    expect(h.lastChange()?.pill).toBe(false);
    h.scrollEl.scrollTop = 950;
    h.scrollEl.emit("scroll");
    expect(h.lastChange()?.pill).toBe(true);
    h.setScrollHeight(2400);
    h.anchor.sync();
    expect(h.scrollEl.scrollTop).toBe(950);
    h.anchor.dispose();
  });

  it("keeps a bottom reveal in follow mode without pinning until native motion ends", () => {
    const h = makeHarness();
    h.flushFrame();
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    h.anchor.reveal(() => 1500, true);
    h.anchor.write();
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["follow", 900]);

    h.scrollEl.scrollTop = 1100;
    h.scrollEl.emit("scrollend");
    h.anchor.write();
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 1100]);
    h.anchor.dispose();
  });

  it("leaves a replacement glide alone when the previous glide would have settled", () => {
    const h = makeHarness();
    h.flushFrame();
    vi.advanceTimersByTime(600);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    h.anchor.glide();
    h.scrollEl.scrollTop = 1100;
    h.scrollEl.emit("scrollend");
    h.setScrollHeight(2100);
    h.anchor.glide();
    vi.advanceTimersByTime(120);
    h.anchor.write();
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["follow", 1100]);
    h.scrollEl.scrollTop = 1600;
    h.scrollEl.emit("scroll");
    expect(h.lastChange()).toEqual({ stuck: true, distance: 0, pill: false });
    h.anchor.dispose();
  });

  it("lets a native glide reach its target before following new stream growth", () => {
    const h = makeHarness();
    h.flushFrame(16);
    vi.advanceTimersByTime(600);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    h.anchor.glide();
    h.scrollEl.scrollTop = 1100;
    h.scrollEl.emit("scroll");
    h.scrollEl.emit("scrollend");
    expect(h.anchor.mode()).toBe("follow");
    h.setScrollHeight(2070);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1100, 0]);

    vi.advanceTimersByTime(16);
    h.scrollEl.scrollTop = 1250;
    h.scrollEl.emit("scroll");
    h.scrollEl.scrollTop = 1500;
    h.scrollEl.emit("scroll");
    h.scrollEl.emit("scrollend");
    h.flushFrame(16);
    expect(h.scrollEl.scrollTop).toBeGreaterThan(1500);
    expect(h.scrollEl.scrollTop).toBeLessThan(1570);
    for (let i = 0; i < 40 && h.pendingRafs() > 0; i++) h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["follow", 1570]);
    h.anchor.dispose();
  });

  it("exits to reading when a native glide ends short of its target with no further progress", () => {
    const h = makeHarness();
    h.flushFrame(16);
    vi.advanceTimersByTime(600);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    h.anchor.glide();
    h.scrollEl.scrollTop = 1100;
    h.scrollEl.emit("scroll");
    h.scrollEl.emit("scrollend");
    vi.advanceTimersByTime(120);
    expect([h.anchor.mode(), h.lastChange()?.pill]).toEqual(["reading", true]);
    h.setScrollHeight(2200);
    h.triggerResize();
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 1100]);
    h.anchor.dispose();
  });

  it("resumes following after a stationary tap or cancel mid-glide while upward drag still exits to reading", () => {
    const h = makeHarness();
    h.flushFrame(16);
    vi.advanceTimersByTime(600);
    h.scrollEl.scrollTop = 650;
    h.scrollEl.emit("scroll");
    h.anchor.glide();
    h.scrollEl.scrollTop = 672;
    h.scrollEl.emit("scroll");

    const touch = [{ identifier: 1, clientY: 400 }];
    h.scrollEl.emit("touchstart", { touches: touch, changedTouches: touch });
    h.scrollEl.emit("touchend", { touches: [], changedTouches: touch });
    expect(h.anchor.mode()).toBe("follow");
    for (let i = 0; i < 60 && h.pendingRafs() > 0; i++) h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["follow", 1500]);

    h.scrollEl.scrollTop = 650;
    h.scrollEl.emit("scroll");
    h.anchor.glide();
    h.scrollEl.scrollTop = 700;
    h.scrollEl.emit("scroll");
    const touch2 = [{ identifier: 2, clientY: 400 }];
    h.scrollEl.emit("touchstart", { touches: touch2, changedTouches: touch2 });
    h.win.emit("blur");
    for (let i = 0; i < 60 && h.pendingRafs() > 0; i++) h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["follow", 1500]);

    h.scrollEl.scrollTop = 650;
    h.scrollEl.emit("scroll");
    h.anchor.glide();
    h.scrollEl.scrollTop = 700;
    h.scrollEl.emit("scroll");
    const touch3 = [{ identifier: 3, clientY: 400 }];
    h.scrollEl.emit("touchstart", { touches: touch3, changedTouches: touch3 });
    h.scrollEl.emit("touchmove", { touches: [{ identifier: 3, clientY: 460 }] });
    h.scrollEl.scrollTop = 640;
    h.scrollEl.emit("scroll");
    h.scrollEl.emit("touchend", { touches: [], changedTouches: [{ identifier: 3, clientY: 460 }] });
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.pendingRafs()]).toEqual(["reading", 640, 0]);
    h.anchor.dispose();
  });

  it("checks nested touch scrolling until the outer drag starts and skips reads while reading", () => {
    const h = makeHarness();
    const nested = { scrollTop: 100, scrollHeight: 600, clientHeight: 320 };
    const style = vi.fn(() => ({ overflowY: "auto" }));
    vi.stubGlobal("getComputedStyle", style);
    const composedPath = vi.fn(() => [nested, h.scrollEl]);
    const touches = (clientY: number) => [{ identifier: 1, clientY }];
    const move = (y: number) =>
      h.scrollEl.emit("touchmove", { touches: touches(y), target: nested, composedPath });
    h.scrollEl.emit("touchstart", { touches: touches(100), changedTouches: touches(100) });
    const reads = () => [composedPath.mock.calls.length, style.mock.calls.length, h.layoutReads()];
    const initial = h.layoutReads();
    move(120);
    expect(reads()).toEqual([1, 1, initial]);
    nested.scrollTop = 0;
    move(140);
    expect(reads()).toEqual([2, 2, initial]);
    move(160);
    expect(reads()).toEqual([2, 2, initial]);
    expect(h.anchor.mode()).toBe("follow");

    move(150);
    h.scrollEl.scrollTop -= 80;
    move(170);
    expect(h.anchor.mode()).toBe("reading");
    const detached = reads();
    move(150);
    move(180);
    expect(reads()).toEqual(detached);
    h.anchor.dispose();
  });

  it("skips nested layout checks for repeated wheels away from the bottom", () => {
    const h = makeHarness();
    const composedPath = vi.fn(() => [h.scrollEl]);
    const wheelUp = () => h.scrollEl.emit("wheel", { deltaY: -10, composedPath });
    wheelUp();
    expect(h.anchor.mode()).toBe("reading");
    const reads = h.layoutReads();
    wheelUp();
    expect([composedPath.mock.calls.length, h.layoutReads()]).toEqual([1, reads]);
    h.scrollEl.scrollTop = 1200;
    h.scrollEl.emit("scroll");
    h.scrollEl.emit("wheel", { deltaY: 10, composedPath });
    expect(composedPath).toHaveBeenCalledTimes(1);
    h.anchor.reveal(() => 1000, true);
    wheelUp();
    expect(composedPath).toHaveBeenCalledTimes(2);
    h.anchor.dispose();
  });

  it("ignores nested scroller wheel/PageUp until at top edge", () => {
    const h = makeHarness();
    const prev = (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
    vi.stubGlobal("getComputedStyle", () => ({ overflowY: "auto" }));
    try {
      const nested = {
        scrollTop: 100,
        scrollHeight: 600,
        clientHeight: 320,
        parentElement: h.scrollEl as unknown as Element,
        tagName: "DIV",
      };
      h.scrollEl.emit("wheel", { deltaY: -80, target: nested });
      expect(h.anchor.mode()).toBe("follow");
      h.scrollEl.emit("keydown", { key: "PageUp", shiftKey: false, target: nested });
      expect(h.anchor.mode()).toBe("follow");
      nested.scrollTop = 0;
      h.scrollEl.emit("keydown", { key: "PageUp", shiftKey: false, target: nested });
      expect(h.anchor.mode()).toBe("reading");

      h.anchor.stick();
      nested.scrollTop = 100;
      h.scrollEl.emit("wheel", { deltaY: -80, target: nested });
      expect(h.anchor.mode()).toBe("follow");
      nested.scrollTop = 0;
      h.scrollEl.emit("wheel", { deltaY: -80, target: nested });
      expect(h.anchor.mode()).toBe("reading");

      h.anchor.stick();
      const shadowHost = {
        scrollTop: 0,
        scrollHeight: 300,
        clientHeight: 300,
        parentElement: h.scrollEl as unknown as Element,
        tagName: "DIV",
      };
      const shadowScroller = {
        scrollTop: 120,
        scrollHeight: 600,
        clientHeight: 300,
        tagName: "DIV",
      };
      const composedPath = () => [shadowScroller, shadowHost, h.scrollEl];
      h.scrollEl.emit("keydown", {
        key: "PageUp",
        shiftKey: false,
        target: shadowHost,
        composedPath,
      });
      expect(h.anchor.mode()).toBe("follow");
      h.scrollEl.emit("wheel", { deltaY: -80, target: shadowHost, composedPath });
      expect(h.anchor.mode()).toBe("follow");
      shadowScroller.scrollTop = 0;
      h.scrollEl.emit("keydown", {
        key: "PageUp",
        shiftKey: false,
        target: shadowHost,
        composedPath,
      });
      expect(h.anchor.mode()).toBe("reading");
    } finally {
      if (prev === undefined)
        delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
      else vi.stubGlobal("getComputedStyle", prev);
    }
  });

  it("ignores external window keys, modified keys, and events behind an open modal while honoring keys inside its own modal or region", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);
    vi.advanceTimersByTime(600);
    h.setScrollHeight(2200);
    h.triggerResize();
    h.flushFrame(16);
    expect(h.pendingRafs()).toBe(1);

    h.win.emit("keydown", { key: "PageUp", shiftKey: false, target: { tagName: "BUTTON" } });
    h.win.emit("keydown", { key: "ArrowUp", shiftKey: false, target: { tagName: "BUTTON" } });
    h.win.emit("keydown", { key: "Home", shiftKey: false, target: { tagName: "DIV" } });
    expect([h.anchor.mode(), h.pendingRafs()]).toEqual(["follow", 1]);

    h.scrollEl.emit("keydown", {
      key: "PageUp",
      shiftKey: false,
      metaKey: true,
      target: { tagName: "DIV" },
    });
    h.scrollEl.emit("keydown", {
      key: "ArrowUp",
      shiftKey: true,
      target: { tagName: "DIV" },
    });
    h.scrollEl.emit("keydown", {
      key: "Home",
      shiftKey: false,
      ctrlKey: true,
      target: { tagName: "DIV" },
    });
    expect([h.anchor.mode(), h.pendingRafs()]).toEqual(["follow", 1]);

    h.setKeyBlocked((e) => e.isComposing);
    h.scrollEl.emit("keydown", {
      key: "PageUp",
      shiftKey: false,
      isComposing: true,
      target: { tagName: "DIV" },
    });
    expect([h.anchor.mode(), h.pendingRafs()]).toEqual(["follow", 1]);

    const otherModal = { contains: () => false } as unknown as HTMLElement;
    h.setKeyBlocked((_e, el) => !otherModal.contains(el));
    h.scrollEl.emit("keydown", { key: "PageUp", shiftKey: false, target: { tagName: "DIV" } });
    expect([h.anchor.mode(), h.pendingRafs()]).toEqual(["follow", 1]);

    const ownModal = {
      contains: (node: unknown) => node === h.scrollEl,
    } as unknown as HTMLElement;
    h.setKeyBlocked((_e, el) => !ownModal.contains(el));
    h.scrollEl.emit("keydown", { key: "PageUp", shiftKey: false, target: { tagName: "DIV" } });
    expect([h.anchor.mode(), h.pendingRafs()]).toEqual(["reading", 0]);
    h.setKeyBlocked(null);
    h.anchor.dispose();
  });

  it("preserves the first visible block offset in reading mode via holdReadingAnchor and skips reads while following", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    let reads = 0;
    const blockA = {
      isConnected: true,
      getAttribute: () => "k-a",
      getBoundingClientRect: () => (reads++, { top: -200, bottom: -50, height: 150 }),
    };
    let blockBTop = -20;
    const blockB = {
      isConnected: true,
      getAttribute: () => "k-b",
      getBoundingClientRect: () => (
        reads++,
        { top: blockBTop, bottom: blockBTop + 140, height: 140 }
      ),
    };
    const scrollElWithRect = h.scrollEl as unknown as {
      getBoundingClientRect: () => { top: number };
    };
    scrollElWithRect.getBoundingClientRect = () => ({ top: 0 });
    const contentEl = { children: [blockA, blockB] } as unknown as HTMLElement;
    h.anchor.dispose();

    const anchor = bindBottomAnchor({
      scrollEl: h.scrollEl as unknown as HTMLElement,
      contentEl,
      isEnabled: () => true,
      onChange: () => {},
    });

    anchor.holdReadingAnchor(() => {});
    expect(reads).toBe(0);

    anchor.wheel(-80);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    expect(anchor.mode()).toBe("reading");

    anchor.holdReadingAnchor(() => {
      h.setScrollHeight(2040);
      blockBTop = 16;
    });
    expect(h.scrollEl.scrollTop).toBe(936);

    anchor.holdReadingAnchor(() => {
      blockBTop = 16;
    });
    expect(h.scrollEl.scrollTop).toBe(936);
    anchor.dispose();
  });

  it("chases anchored bottom growth smoothly and stays in follow mode across transient scroll events", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);
    vi.advanceTimersByTime(600);

    h.setScrollHeight(2120);
    h.triggerResize();
    expect(h.scrollEl.scrollTop).toBe(1500);
    expect(h.pendingRafs()).toBe(1);

    const topReads = vi.spyOn(h.scrollEl, "scrollTop", "get");
    h.flushFrame(16);
    expect(topReads).toHaveBeenCalledTimes(1);
    topReads.mockRestore();
    const mid = h.scrollEl.scrollTop;
    expect(mid).toBeGreaterThan(1500);
    expect(mid).toBeLessThan(1620);

    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("follow");
    expect(h.lastChange()?.pill).toBe(false);

    h.setScrollHeight(2180);
    h.triggerResize();
    for (let i = 0; i < 40 && h.pendingRafs() > 0; i++) h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs(), h.anchor.mode()]).toEqual([1680, 0, "follow"]);
    h.anchor.dispose();
  });

  it.each(["wheel", "glide"])(
    "lands a held thread despite outgoing %s intent in follow mode",
    async (input) => {
      const h = makeHarness({ scrollHeight: 500, clientHeight: 500, scrollTop: 0 });
      h.flushFrame();
      const { stick, write, isStuck, reset } = h.anchor;
      const [settled, setSettled] = createSignal(true);
      const cached = input === "glide";
      const target = `long-${input}`;
      const t = mount(cached ? target : `short-${input}`, {
        settled,
        anchor: { stick, write, isStuck, reset },
      });
      const load = async () => {
        t.subs.at(-1)!.ready.resolve();
        await drain();
        t.requests
          .at(-1)!
          .respond(
            makeTimelinePage([makeTimelineEntry(1, { type: "user_message", text: "prompt" })]),
          );
        await drain();
        t.flushFrames();
      };
      if (cached) {
        await load();
        t.setThreadId(`short-${input}`);
      }
      await load();
      setSettled(!cached);
      t.setThreadId(target);
      expect(t.session.switching()).toBe(true);
      if (input === "wheel") h.anchor.wheel(-30);
      else {
        h.setScrollHeight(750);
        h.anchor.glide();
      }
      expect(h.scrollToCalls.at(-1)?.behavior).toBe(input === "glide" ? "smooth" : undefined);
      expect(h.anchor.isStuck()).toBe(true);
      h.setScrollHeight(2500);
      if (cached) {
        setSettled(true);
        await drain();
      } else await load();
      expect(t.session.renderedThreadId()).toBe(target);
      expect(h.scrollEl.scrollTop).toBe(2000);
      h.anchor.dispose();
    },
  );

  it("pins committed content immediately but defers during touch and leaves reading alone", () => {
    const settle = (h: ReturnType<typeof makeHarness>) => {
      for (let i = 0; i < 40 && h.pendingRafs() > 0; i++) h.flushFrame(16);
    };
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);
    vi.advanceTimersByTime(600);

    h.setScrollHeight(2120);
    h.anchor.write();
    expect([h.scrollEl.scrollTop, h.anchor.mode()]).toEqual([1620, "follow"]);

    h.scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 300 }],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    h.setScrollHeight(2220);
    h.anchor.write();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1620, 0]);
    h.scrollEl.emit("touchend", { touches: [], changedTouches: [{ identifier: 1, clientY: 300 }] });
    settle(h);
    expect([h.scrollEl.scrollTop, h.anchor.mode()]).toEqual([1720, "follow"]);

    h.anchor.wheel(-30);
    h.setScrollHeight(2320);
    h.anchor.write();
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.anchor.mode(), h.pendingRafs()]).toEqual([1720, "reading", 0]);
    h.anchor.dispose();
  });

  it("pins late growth before paint only while settling and yields to a glide", () => {
    const h = makeHarness();
    h.flushFrame();
    h.anchor.settleContent(450);
    h.setScrollHeight(2100);
    h.triggerResize();
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1600, 0]);
    vi.advanceTimersByTime(451);
    h.setScrollHeight(2200);
    h.triggerResize();
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1600, 1]);
    h.anchor.glide();
    h.anchor.settleContent(300);
    h.setScrollHeight(2300);
    h.anchor.write();
    h.triggerResize();
    expect(h.scrollEl.scrollTop).toBe(1600);
    h.anchor.dispose();
  });

  it("defers ResizeObserver layout reads and scroll writes to the next animation frame and skips no-op writes", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);
    const writes = vi.spyOn(h.scrollEl, "scrollTop", "set");

    h.anchor.grace(300);
    h.setScrollHeight(2100);
    const readsBefore = h.layoutReads();
    h.triggerResize();
    h.triggerResize();
    expect([h.layoutReads(), writes.mock.calls.length, h.pendingRafs()]).toEqual([
      readsBefore,
      0,
      1,
    ]);
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, writes.mock.calls.length, h.pendingRafs()]).toEqual([1600, 1, 0]);

    h.anchor.write();
    expect(writes).toHaveBeenCalledTimes(1);

    h.setScrollHeight(2200);
    h.triggerResize();
    expect([writes.mock.calls.length, h.pendingRafs()]).toEqual([1, 1]);
    h.anchor.wheel(-40);
    expect([h.anchor.mode(), h.pendingRafs()]).toEqual(["reading", 0]);
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, writes.mock.calls.length]).toEqual([1600, 1]);
    writes.mockRestore();
    h.anchor.dispose();
  });

  it("keeps following across a content shrink-clamp-grow before scroll delivery while still exiting on genuine upward drags", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.triggerResize();
    h.flushFrame(16);
    vi.advanceTimersByTime(600);

    h.setScrollHeight(1800);
    h.scrollEl.scrollTop = 1300;
    h.triggerResize();
    h.setScrollHeight(1900);
    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("follow");
    for (let i = 0; i < 40 && h.pendingRafs() > 0; i++) h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["follow", 1400]);

    h.setScrollHeight(1700);
    h.triggerResize();
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.pendingRafs()]).toEqual(["reading", 900, 0]);
    h.anchor.dispose();
  });

  it("exits to reading on a small upward drag during a non-clamping mid-chase shrink", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.triggerResize();
    h.flushFrame(16);
    vi.advanceTimersByTime(600);

    h.setScrollHeight(2200);
    h.triggerResize();
    h.flushFrame(16);
    const mid = h.scrollEl.scrollTop;
    expect(mid).toBeGreaterThan(1500);
    expect(mid).toBeLessThan(1650);

    h.setScrollHeight(2150);
    h.triggerResize();
    const draggedTop = mid - 20;
    h.scrollEl.scrollTop = draggedTop;
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([
      "reading",
      draggedTop,
      0,
    ]);
    h.flushFrame(16);
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", draggedTop]);
    h.anchor.dispose();

    const late = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    late.triggerResize();
    late.flushFrame(16);
    vi.advanceTimersByTime(600);

    late.setScrollHeight(2200);
    late.triggerResize();
    late.setScrollHeight(2080);
    late.flushFrame(16);
    const lateMid = late.scrollEl.scrollTop;
    expect(lateMid).toBeGreaterThan(1500);
    expect(lateMid).toBeLessThan(1580);

    late.triggerResize();
    const lateDragged = lateMid - 20;
    late.scrollEl.scrollTop = lateDragged;
    late.scrollEl.emit("scroll");
    expect([late.anchor.mode(), late.scrollEl.scrollTop, late.pendingRafs()]).toEqual([
      "reading",
      lateDragged,
      0,
    ]);
    late.flushFrame(16);
    expect([late.anchor.mode(), late.scrollEl.scrollTop]).toEqual(["reading", lateDragged]);
    late.anchor.dispose();
  });

  it("writes scrollTop on stick and reset to abort an active native smooth scroll even at equal position", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);
    const writes = vi.spyOn(h.scrollEl, "scrollTop", "set");

    h.anchor.reveal(() => 950, true);
    expect(h.scrollToCalls.at(-1)).toEqual({ top: 950, behavior: "smooth" });
    h.anchor.stick();
    expect([h.anchor.mode(), h.scrollEl.scrollTop, writes.mock.calls.length]).toEqual([
      "follow",
      1500,
      1,
    ]);

    h.anchor.stick();
    expect(writes).toHaveBeenCalledTimes(1);

    h.anchor.reveal(() => 950, true);
    h.anchor.reset();
    expect(writes).toHaveBeenCalledTimes(2);

    h.anchor.reset();
    expect(writes).toHaveBeenCalledTimes(2);
    writes.mockRestore();
    h.anchor.dispose();
  });

  it("keeps following when our own jump's queued scroll event lands after growth that the resize has not chased yet", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 400, scrollTop: 1600 });
    h.flushFrame(16);
    vi.advanceTimersByTime(600);
    h.anchor.wheel(-40);
    h.scrollEl.scrollTop = 200;
    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("reading");
    vi.advanceTimersByTime(600);

    h.anchor.glide(true);
    expect([h.scrollEl.scrollTop, h.anchor.mode()]).toEqual([1600, "follow"]);
    h.setScrollHeight(2180);
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.lastChange()?.pill]).toEqual(["follow", false]);
    h.triggerResize();
    for (let i = 0; i < 40 && h.pendingRafs() > 0; i++) h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.anchor.mode()]).toEqual([1780, "follow"]);

    h.scrollEl.scrollTop = 1700;
    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("reading");
    h.anchor.dispose();
  });

  it("snaps immediately inside grace, under reduced motion, for tiny or huge deltas, on shrink, and on stick/write/settle", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);
    vi.advanceTimersByTime(600);

    h.anchor.grace(300);
    h.setScrollHeight(2100);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1600, 0]);
    vi.advanceTimersByTime(400);

    h.setReducedMotion(true);
    h.setScrollHeight(2200);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1700, 0]);
    h.setReducedMotion(false);

    h.setScrollHeight(2202);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1702, 0]);

    h.setScrollHeight(2202 + 800);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([2502, 0]);

    h.setScrollHeight(2600);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([2100, 0]);

    h.setScrollHeight(2200);
    h.anchor.write();
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1700, 0]);

    h.setScrollHeight(2300);
    h.anchor.settle();
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1800, 0]);

    h.setScrollHeight(2400);
    h.anchor.stick();
    expect([h.scrollEl.scrollTop, h.pendingRafs()]).toEqual([1900, 0]);
    h.anchor.dispose();
  });

  it("cancels an active chase immediately on upward wheel, touchstart, scroll-up keydown, scrolledUp, reveal, and dispose", () => {
    const startChase = () => {
      const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
      h.flushFrame(16);
      vi.advanceTimersByTime(600);
      h.setScrollHeight(2200);
      h.triggerResize();
      h.flushFrame(16);
      expect(h.pendingRafs()).toBe(1);
      return h;
    };

    const byWheel = startChase();
    const wheelTop = byWheel.scrollEl.scrollTop;
    byWheel.anchor.wheel(-30);
    expect([byWheel.pendingRafs(), byWheel.anchor.mode()]).toEqual([0, "reading"]);
    byWheel.flushFrame(16);
    expect(byWheel.scrollEl.scrollTop).toBe(wheelTop);
    byWheel.anchor.dispose();

    const byTouch = startChase();
    const touchTop = byTouch.scrollEl.scrollTop;
    byTouch.scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 300 }],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    expect(byTouch.pendingRafs()).toBe(0);
    byTouch.flushFrame(16);
    expect(byTouch.scrollEl.scrollTop).toBe(touchTop);
    byTouch.anchor.dispose();

    const byKey = startChase();
    byKey.scrollEl.emit("keydown", { key: "PageUp", shiftKey: false, target: { tagName: "DIV" } });
    expect([byKey.pendingRafs(), byKey.anchor.mode()]).toEqual([0, "reading"]);
    byKey.anchor.dispose();

    const byScrollUp = startChase();
    byScrollUp.scrollEl.scrollTop -= 20;
    byScrollUp.scrollEl.emit("scroll");
    expect([byScrollUp.pendingRafs(), byScrollUp.anchor.mode()]).toEqual([0, "reading"]);
    byScrollUp.anchor.dispose();

    const byReveal = startChase();
    byReveal.anchor.reveal(() => 900, false);
    expect([byReveal.pendingRafs(), byReveal.scrollEl.scrollTop, byReveal.anchor.mode()]).toEqual([
      0,
      900,
      "reading",
    ]);
    byReveal.anchor.dispose();

    const byDispose = startChase();
    const disposeTop = byDispose.scrollEl.scrollTop;
    byDispose.anchor.dispose();
    expect(byDispose.pendingRafs()).toBe(0);
    byDispose.flushFrame(16);
    expect(byDispose.scrollEl.scrollTop).toBe(disposeTop);
  });

  it("resumes an active chase after a tap without movement, clears stale upward intent on return to bottom, snaps mid-chase shrink, and syncs reading distance", () => {
    const tap = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    tap.flushFrame(16);
    vi.advanceTimersByTime(600);
    tap.setScrollHeight(2300);
    tap.triggerResize();
    tap.flushFrame(16);
    expect(tap.scrollEl.scrollTop).toBeLessThan(1800);
    tap.scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 300 }],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    expect(tap.pendingRafs()).toBe(0);
    tap.scrollEl.emit("touchend", {
      touches: [],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    expect(tap.pendingRafs()).toBe(1);
    for (let i = 0; i < 40 && tap.pendingRafs() > 0; i++) tap.flushFrame(16);
    expect([tap.scrollEl.scrollTop, tap.pendingRafs(), tap.anchor.mode()]).toEqual([
      1800,
      0,
      "follow",
    ]);
    tap.anchor.dispose();

    const stale = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    stale.flushFrame(16);
    vi.advanceTimersByTime(600);
    stale.anchor.wheel(-40);
    stale.scrollEl.scrollTop = 1400;
    stale.scrollEl.emit("scroll");
    expect(stale.anchor.mode()).toBe("reading");
    vi.advanceTimersByTime(100);
    stale.scrollEl.scrollTop = 1500;
    stale.scrollEl.emit("scroll");
    stale.flushFrame(16);
    expect(stale.anchor.mode()).toBe("follow");
    vi.advanceTimersByTime(100);
    stale.setScrollHeight(2120);
    stale.triggerResize();
    stale.flushFrame(16);
    stale.scrollEl.emit("scroll");
    expect(stale.anchor.mode()).toBe("follow");
    for (let i = 0; i < 40 && stale.pendingRafs() > 0; i++) stale.flushFrame(16);
    expect([stale.scrollEl.scrollTop, stale.pendingRafs(), stale.anchor.mode()]).toEqual([
      1620,
      0,
      "follow",
    ]);
    stale.anchor.dispose();

    const shrink = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    shrink.flushFrame(16);
    vi.advanceTimersByTime(600);
    shrink.setScrollHeight(2300);
    shrink.triggerResize();
    shrink.flushFrame(16);
    expect(shrink.scrollEl.scrollTop).toBeGreaterThan(1500);
    expect(shrink.scrollEl.scrollTop).toBeLessThan(1700);
    shrink.setScrollHeight(2200);
    shrink.triggerResize();
    shrink.flushFrame(16);
    expect([shrink.scrollEl.scrollTop, shrink.pendingRafs(), shrink.anchor.mode()]).toEqual([
      1700,
      0,
      "follow",
    ]);
    shrink.anchor.dispose();

    const syncCheck = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    syncCheck.flushFrame(16);
    vi.advanceTimersByTime(600);
    syncCheck.setScrollHeight(2100);
    syncCheck.anchor.sync();
    expect(syncCheck.pendingRafs()).toBe(1);
    for (let i = 0; i < 40 && syncCheck.pendingRafs() > 0; i++) syncCheck.flushFrame(16);
    expect([syncCheck.scrollEl.scrollTop, syncCheck.anchor.mode()]).toEqual([1600, "follow"]);
    syncCheck.anchor.wheel(-40);
    syncCheck.scrollEl.scrollTop = 1500;
    syncCheck.scrollEl.emit("scroll");
    expect(syncCheck.lastChange()).toEqual({ stuck: false, distance: 100, pill: false });
    syncCheck.setScrollHeight(2300);
    syncCheck.anchor.sync();
    expect([syncCheck.scrollEl.scrollTop, syncCheck.lastChange()]).toEqual([
      1500,
      { stuck: false, distance: 300, pill: true },
    ]);
    syncCheck.anchor.dispose();
  });

  it("ignores a queued spring scroll event during a stationary tap and exits to reading on genuine touch scroll movement", () => {
    const tap = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    tap.flushFrame(16);
    vi.advanceTimersByTime(600);
    tap.setScrollHeight(2300);
    tap.triggerResize();
    tap.flushFrame(16);
    tap.scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 300 }],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    tap.scrollEl.emit("scroll");
    expect(tap.anchor.mode()).toBe("follow");
    tap.scrollEl.emit("touchend", {
      touches: [],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    expect(tap.pendingRafs()).toBe(1);
    for (let i = 0; i < 40 && tap.pendingRafs() > 0; i++) tap.flushFrame(16);
    expect([tap.scrollEl.scrollTop, tap.pendingRafs(), tap.anchor.mode()]).toEqual([
      1800,
      0,
      "follow",
    ]);
    tap.anchor.dispose();

    const moved = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    moved.flushFrame(16);
    vi.advanceTimersByTime(600);
    moved.setScrollHeight(2300);
    moved.triggerResize();
    moved.flushFrame(16);
    moved.scrollEl.emit("touchstart", {
      touches: [{ identifier: 2, clientY: 300 }],
      changedTouches: [{ identifier: 2, clientY: 300 }],
    });
    moved.scrollEl.scrollTop += 25;
    moved.scrollEl.emit("scroll");
    expect(moved.anchor.mode()).toBe("reading");
    moved.scrollEl.emit("touchend", {
      touches: [],
      changedTouches: [{ identifier: 2, clientY: 300 }],
    });
    expect([moved.anchor.mode(), moved.pendingRafs()]).toEqual(["reading", 0]);
    moved.anchor.dispose();
  });

  it("stays bounded on zero-height scrollers and keeps predictTop accurate across rapid resize and reading transitions", () => {
    const empty = makeHarness({ scrollHeight: 0, clientHeight: 0, scrollTop: 0 });
    expect(empty.anchor.predictTop()).toBe(0);
    empty.anchor.wheel(-40);
    empty.anchor.stick();
    empty.anchor.glide(true);
    empty.triggerResize();
    expect([empty.scrollEl.scrollTop, empty.anchor.predictTop(), empty.anchor.mode()]).toEqual([
      0,
      0,
      "follow",
    ]);
    expect(empty.lastChange()?.pill ?? false).toBe(false);
    empty.anchor.dispose();
    expect(empty.pendingRafs()).toBe(0);

    const h = makeHarness({ scrollHeight: 2400, clientHeight: 500, scrollTop: 1900 });
    h.flushFrame(16);
    vi.advanceTimersByTime(600);
    expect(h.anchor.predictTop()).toBe(1900);

    h.anchor.holdToggle(() => h.setScrollHeight(2600), { isLast: true });
    expect([h.anchor.mode(), h.scrollEl.scrollTop, h.anchor.predictTop()]).toEqual([
      "follow",
      2100,
      2100,
    ]);

    h.anchor.wheel(-60);
    h.scrollEl.scrollTop = 1200;
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.anchor.predictTop()]).toEqual(["reading", 1200]);

    h.anchor.holdToggle(() => h.setScrollHeight(2800), { isLast: true });
    expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 1200]);

    for (const [w, vh] of [
      [390, 360],
      [820, 680],
      [600, 500],
    ] as const) {
      h.setClientWidth(w);
      h.setClientHeight(vh);
      h.triggerResize();
      h.scrollEl.emit("scroll");
      expect(h.anchor.predictTop()).toBe(Math.min(h.scrollEl.scrollTop, 2800 - vh));
    }
    expect(h.anchor.mode()).toBe("reading");

    h.anchor.dispose();
    expect(h.pendingRafs()).toBe(0);
  });

  it("re-finds a remounted block by data-timeline-key inside holdReadingAnchor when content prepends above", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.anchor.dispose();

    const blocks = [
      { key: "k-0", height: 400, connected: true },
      { key: "k-1", height: 400, connected: true },
      { key: "k-2", height: 600, connected: true },
      { key: "k-3", height: 600, connected: true },
    ];
    const blockY = (target: (typeof blocks)[number]) => {
      let y = 0;
      for (const b of blocks) {
        if (b === target) return y;
        y += b.height;
      }
      return y;
    };
    const makeChildren = () =>
      blocks.map((b) => ({
        get isConnected() {
          return b.connected;
        },
        getAttribute: (attr: string) => (attr === "data-timeline-key" ? b.key : null),
        getBoundingClientRect: () => {
          const top = blockY(b) - h.scrollEl.scrollTop;
          return { top, bottom: top + b.height, height: b.height };
        },
      }));
    let children = makeChildren();
    (
      h.scrollEl as unknown as { getBoundingClientRect: () => { top: number } }
    ).getBoundingClientRect = () => ({ top: 0 });
    const contentEl = {
      get children() {
        return children;
      },
    } as unknown as HTMLElement;

    const anchor = bindBottomAnchor({
      scrollEl: h.scrollEl as unknown as HTMLElement,
      contentEl,
      isEnabled: () => true,
      onChange: () => {},
    });

    anchor.wheel(-80);
    h.scrollEl.scrollTop = 900;
    h.scrollEl.emit("scroll");
    expect(anchor.mode()).toBe("reading");

    anchor.holdReadingAnchor(() => {
      blocks.unshift({ key: "k-new", height: 150, connected: true });
      h.setScrollHeight(2150);
      const idx = blocks.findIndex((b) => b.key === "k-2");
      const old = blocks[idx]!;
      old.connected = false;
      blocks[idx] = { key: old.key, height: old.height, connected: true };
      children = makeChildren();
    });

    expect(anchor.mode()).toBe("reading");
    expect(h.scrollEl.scrollTop).toBe(1050);
    anchor.dispose();
  });

  it("compensates pending late growth above the reader when holdReadingAnchor, holdOffset, holdToggle, or settle runs before ResizeObserver", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.anchor.dispose();

    const blocks = [
      { key: "k-0", height: 400, connected: true },
      { key: "k-1", height: 400, connected: true },
      { key: "k-2", height: 600, connected: true },
      { key: "k-3", height: 600, connected: true },
    ];
    const totalHeight = () => blocks.reduce((sum, b) => sum + b.height, 0);
    const blockY = (target: (typeof blocks)[number]) => {
      let y = 0;
      for (const b of blocks) {
        if (b === target) return y;
        y += b.height;
      }
      return y;
    };
    const makeChildren = () =>
      blocks.map((b) => ({
        get isConnected() {
          return b.connected;
        },
        getAttribute: (attr: string) => (attr === "data-timeline-key" ? b.key : null),
        getBoundingClientRect: () => {
          const top = blockY(b) - h.scrollEl.scrollTop;
          return { top, bottom: top + b.height, height: b.height };
        },
      }));
    let children = makeChildren();
    (
      h.scrollEl as unknown as { getBoundingClientRect: () => { top: number } }
    ).getBoundingClientRect = () => ({ top: 0 });
    const contentEl = {
      get children() {
        return children;
      },
    } as unknown as HTMLElement;

    const anchor = bindBottomAnchor({
      scrollEl: h.scrollEl as unknown as HTMLElement,
      contentEl,
      isEnabled: () => true,
      onChange: () => {},
    });

    anchor.wheel(-80);
    h.scrollEl.scrollTop = 740;
    h.scrollEl.emit("scroll");
    expect(anchor.mode()).toBe("reading");
    const targetTop = () => blockY(blocks[2]!) - h.scrollEl.scrollTop;
    expect(targetTop()).toBe(60);

    blocks[0]!.height += 180;
    h.setScrollHeight(totalHeight());
    anchor.holdReadingAnchor(() => {
      blocks.push({ key: "k-4", height: 28, connected: true });
      children = makeChildren();
      h.setScrollHeight(totalHeight());
    });
    expect(targetTop()).toBe(60);
    h.triggerResize();
    expect(targetTop()).toBe(60);

    blocks[0]!.height += 90;
    h.setScrollHeight(totalHeight());
    anchor.holdOffset(() => {
      blocks.unshift({ key: "k-pre", height: 60, connected: true });
      children = makeChildren();
      h.setScrollHeight(totalHeight());
    });
    expect(blockY(blocks[3]!) - h.scrollEl.scrollTop).toBe(60);
    h.triggerResize();
    expect(blockY(blocks[3]!) - h.scrollEl.scrollTop).toBe(60);

    blocks[0]!.height += 70;
    h.setScrollHeight(totalHeight());
    anchor.holdToggle(() => {
      blocks[blocks.length - 1]!.height += 40;
      h.setScrollHeight(totalHeight());
    });
    expect(blockY(blocks[3]!) - h.scrollEl.scrollTop).toBe(60);

    blocks[0]!.height += 50;
    h.setScrollHeight(totalHeight());
    anchor.settle();
    expect(blockY(blocks[3]!) - h.scrollEl.scrollTop).toBe(60);

    anchor.dispose();
  });

  it("tracks nested markdown blocks and lists when earlier inline media grows inside the same segment", () => {
    const h = makeHarness({ scrollHeight: 2400, clientHeight: 500, scrollTop: 1900 });
    h.anchor.dispose();

    const mdBlocks = Array.from({ length: 8 }, (_, idx) => ({
      id: `b-${idx}`,
      height: idx === 0 ? 225 : 200,
      connected: true,
    }));
    const listItems = Array.from({ length: 10 }, (_, idx) => ({
      id: `li-${idx}`,
      height: 120,
      connected: true,
    }));
    const listTotal = () => listItems.reduce((sum, item) => sum + item.height, 0);
    const mdTotal = () => mdBlocks.reduce((sum, b) => sum + b.height, 0) + listTotal();
    const mdBlockY = (idx: number) => {
      let y = 0;
      for (let i = 0; i < idx; i++) y += mdBlocks[i]!.height;
      return y;
    };
    const listItemY = (idx: number) => {
      let y = mdBlocks.reduce((sum, b) => sum + b.height, 0);
      for (let i = 0; i < idx; i++) y += listItems[i]!.height;
      return y;
    };

    const liNodes = listItems.map((item, idx) => ({
      tagName: "LI",
      get isConnected() {
        return item.connected;
      },
      children: [],
      firstElementChild: null,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = listItemY(idx) - h.scrollEl.scrollTop;
        return { top, bottom: top + item.height, height: item.height };
      },
    }));
    const ulNode = {
      tagName: "UL",
      isConnected: true,
      children: liNodes,
      firstElementChild: liNodes[0]!,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = listItemY(0) - h.scrollEl.scrollTop;
        const height = listTotal();
        return { top, bottom: top + height, height };
      },
    };
    const listWrapperNode = {
      tagName: "DIV",
      isConnected: true,
      children: [ulNode],
      firstElementChild: ulNode,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => ulNode.getBoundingClientRect(),
    };
    const mdBlockNodes = mdBlocks.map((b, idx) => ({
      tagName: "DIV",
      get isConnected() {
        return b.connected;
      },
      children: [],
      firstElementChild: null,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = mdBlockY(idx) - h.scrollEl.scrollTop;
        return { top, bottom: top + b.height, height: b.height };
      },
    }));
    const markdownEl = {
      tagName: "DIV",
      isConnected: true,
      children: [...mdBlockNodes, listWrapperNode],
      firstElementChild: mdBlockNodes[0]!,
      hasAttribute: (attr: string) => attr === "data-markdown-blocks",
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = -h.scrollEl.scrollTop;
        const height = mdTotal();
        return { top, bottom: top + height, height };
      },
    };
    const segmentsEl = {
      tagName: "DIV",
      isConnected: true,
      children: [markdownEl],
      firstElementChild: markdownEl,
      hasAttribute: (attr: string) => attr === "data-timeline-segments",
      getAttribute: () => null,
      getBoundingClientRect: () => markdownEl.getBoundingClientRect(),
    };
    const rowEl = {
      tagName: "DIV",
      isConnected: true,
      children: [segmentsEl],
      firstElementChild: segmentsEl,
      hasAttribute: (attr: string) => attr === "data-timeline-anchor-stack",
      getAttribute: (attr: string) => (attr === "data-timeline-key" ? "row-0" : null),
      getBoundingClientRect: () => segmentsEl.getBoundingClientRect(),
    };

    h.setScrollHeight(mdTotal());
    (
      h.scrollEl as unknown as { getBoundingClientRect: () => { top: number } }
    ).getBoundingClientRect = () => ({ top: 0 });
    const contentEl = {
      children: [rowEl],
    } as unknown as HTMLElement;

    const anchor = bindBottomAnchor({
      scrollEl: h.scrollEl as unknown as HTMLElement,
      contentEl,
      isEnabled: () => true,
      onChange: () => {},
    });

    anchor.wheel(-80);
    h.scrollEl.scrollTop = mdBlockY(5) + 20;
    h.scrollEl.emit("scroll");
    h.flushFrame(16);
    expect(mdBlockNodes[5]!.getBoundingClientRect().top).toBe(-20);

    mdBlocks[4]!.height = 375;
    h.setScrollHeight(mdTotal());
    h.triggerResize();
    expect(mdBlockNodes[5]!.getBoundingClientRect().top).toBe(-20);

    h.scrollEl.scrollTop = listItemY(3) + 20;
    h.scrollEl.emit("scroll");
    h.flushFrame(16);
    expect(liNodes[3]!.getBoundingClientRect().top).toBe(-20);

    listItems[2]!.height = 295;
    h.setScrollHeight(mdTotal());
    h.triggerResize();
    expect(liNodes[3]!.getBoundingClientRect().top).toBe(-20);

    const ulTopBeforeDetach = ulNode.getBoundingClientRect().top;
    listItems[3]!.connected = false;
    mdBlocks[0]!.height = 480;
    h.setScrollHeight(mdTotal());
    h.triggerResize();
    expect(ulNode.getBoundingClientRect().top).toBe(ulTopBeforeDetach);

    anchor.dispose();
  });

  it("descends into nested lists inside an LI that also has a formatted parent label and retains the outer LI as fallback", () => {
    const h = makeHarness({ scrollHeight: 1600, clientHeight: 500, scrollTop: 1100 });
    h.anchor.dispose();

    const headerHeight = 200;
    const nestedItems = [
      { height: 225, connected: true },
      { height: 200, connected: true },
      { height: 200, connected: true },
      { height: 600, connected: true },
    ];
    const nestedY = (idx: number) => {
      let y = 300 + headerHeight;
      for (let i = 0; i < idx; i++) y += nestedItems[i]!.height;
      return y;
    };
    const nestedTotal = () => nestedItems.reduce((sum, item) => sum + item.height, 0);
    const totalHeight = () => 300 + headerHeight + nestedTotal();

    const innerLiNodes = nestedItems.map((item, idx) => ({
      tagName: "LI",
      get isConnected() {
        return item.connected;
      },
      children: [],
      firstElementChild: null,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = nestedY(idx) - h.scrollEl.scrollTop;
        return { top, bottom: top + item.height, height: item.height };
      },
    }));
    const nestedUl = {
      tagName: "UL",
      isConnected: true,
      children: innerLiNodes,
      firstElementChild: innerLiNodes[0]!,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = nestedY(0) - h.scrollEl.scrollTop;
        const height = nestedTotal();
        return { top, bottom: top + height, height };
      },
    };
    const strongLabel = {
      tagName: "STRONG",
      isConnected: true,
      children: [],
      firstElementChild: null,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = 300 - h.scrollEl.scrollTop;
        return { top, bottom: top + headerHeight, height: headerHeight };
      },
    };
    const outerLi = {
      tagName: "LI",
      isConnected: true,
      children: [strongLabel, nestedUl],
      firstElementChild: strongLabel,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = 300 - h.scrollEl.scrollTop;
        const height = headerHeight + nestedTotal();
        return { top, bottom: top + height, height };
      },
    };
    const outerUl = {
      tagName: "UL",
      isConnected: true,
      children: [outerLi],
      firstElementChild: outerLi,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => outerLi.getBoundingClientRect(),
    };
    const blockEl = {
      tagName: "DIV",
      isConnected: true,
      children: [outerUl],
      firstElementChild: outerUl,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => outerUl.getBoundingClientRect(),
    };
    let leadHeight = 300;
    const leadBlock = {
      tagName: "DIV",
      isConnected: true,
      children: [],
      firstElementChild: null,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = -h.scrollEl.scrollTop;
        return { top, bottom: top + leadHeight, height: leadHeight };
      },
    };
    const markdownEl = {
      tagName: "DIV",
      isConnected: true,
      children: [leadBlock, blockEl],
      firstElementChild: leadBlock,
      hasAttribute: (attr: string) => attr === "data-markdown-blocks",
      getAttribute: () => null,
      getBoundingClientRect: () => {
        const top = -h.scrollEl.scrollTop;
        const height = leadHeight + headerHeight + nestedTotal();
        return { top, bottom: top + height, height };
      },
    };
    const segmentsEl = {
      tagName: "DIV",
      isConnected: true,
      children: [markdownEl],
      firstElementChild: markdownEl,
      hasAttribute: (attr: string) => attr === "data-timeline-segments",
      getAttribute: () => null,
      getBoundingClientRect: () => markdownEl.getBoundingClientRect(),
    };
    const rowEl = {
      tagName: "DIV",
      isConnected: true,
      children: [segmentsEl],
      firstElementChild: segmentsEl,
      hasAttribute: (attr: string) => attr === "data-timeline-anchor-stack",
      getAttribute: (attr: string) => (attr === "data-timeline-key" ? "row-nested" : null),
      getBoundingClientRect: () => segmentsEl.getBoundingClientRect(),
    };

    h.setScrollHeight(totalHeight());
    (
      h.scrollEl as unknown as { getBoundingClientRect: () => { top: number } }
    ).getBoundingClientRect = () => ({ top: 0 });
    const contentEl = { children: [rowEl] } as unknown as HTMLElement;

    const anchor = bindBottomAnchor({
      scrollEl: h.scrollEl as unknown as HTMLElement,
      contentEl,
      isEnabled: () => true,
      onChange: () => {},
    });

    anchor.wheel(-80);
    h.scrollEl.scrollTop = nestedY(1) + 20;
    h.scrollEl.emit("scroll");
    expect(innerLiNodes[1]!.getBoundingClientRect().top).toBe(-20);

    nestedItems[0]!.height = 400;
    h.setScrollHeight(totalHeight());
    h.triggerResize();
    expect(innerLiNodes[1]!.getBoundingClientRect().top).toBe(-20);

    const outerLiTopBeforeDetach = outerLi.getBoundingClientRect().top;
    nestedItems[1]!.connected = false;
    nestedUl.isConnected = false;
    leadHeight = 420;
    h.setScrollHeight(leadHeight + headerHeight + nestedTotal());
    outerLi.getBoundingClientRect = () => {
      const top = leadHeight - h.scrollEl.scrollTop;
      const height = headerHeight + nestedTotal();
      return { top, bottom: top + height, height };
    };
    h.triggerResize();
    expect(outerLi.getBoundingClientRect().top).toBe(outerLiTopBeforeDetach);

    anchor.dispose();
  });

  it("shifts reading scrollTop without double-compensating on subsequent resize and ignores flight translate in reading anchors", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.anchor.dispose();
    const contentStyle = { translate: "" };
    const rowTop = () => 1350 - h.scrollEl.scrollTop + (contentStyle.translate ? -100 : 0);
    const row = {
      tagName: "DIV",
      isConnected: true,
      children: [],
      firstElementChild: null,
      hasAttribute: () => false,
      getAttribute: () => "row-1",
      getBoundingClientRect: () => ({ top: rowTop(), bottom: rowTop() + 200, height: 200 }),
    };
    (
      h.scrollEl as unknown as { getBoundingClientRect: () => { top: number } }
    ).getBoundingClientRect = () => ({ top: 0 });
    const contentEl = { children: [row], style: contentStyle } as unknown as HTMLElement;
    const anchor = bindBottomAnchor({
      scrollEl: h.scrollEl as unknown as HTMLElement,
      contentEl,
      isEnabled: () => true,
      onChange: () => {},
    });

    anchor.wheel(-100);
    h.scrollEl.scrollTop = 1400;
    h.scrollEl.emit("scroll");

    h.setClientHeight(700);
    anchor.shiftTop(0);
    contentStyle.translate = "0 -100px";
    h.triggerResize();
    expect(h.scrollEl.scrollTop).toBe(1300);

    contentStyle.translate = "";
    h.setClientHeight(500);
    anchor.shiftTop(100);
    h.triggerResize();
    expect(h.scrollEl.scrollTop).toBe(1400);

    anchor.dispose();
  });

  it("keeps reading mode and jump pill across expansion clamp, touch reversal, clamp scroll event, and cancel resize", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);

    h.anchor.wheel(-180);
    h.scrollEl.scrollTop = 1320;
    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.lastChange()?.distance, h.lastChange()?.pill]).toEqual([
      "reading",
      180,
      true,
    ]);

    h.scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 300 }],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    h.scrollEl.emit("touchmove", {
      touches: [{ identifier: 1, clientY: 360 }],
      changedTouches: [{ identifier: 1, clientY: 360 }],
    });
    h.setClientHeight(800);
    h.anchor.shiftTop(0, 180);
    expect([
      h.scrollEl.scrollTop,
      h.anchor.mode(),
      h.lastChange()?.distance,
      h.lastChange()?.pill,
    ]).toEqual([1200, "reading", 180, true]);

    h.scrollEl.emit("scroll");
    expect([h.anchor.mode(), h.lastChange()?.distance, h.lastChange()?.pill]).toEqual([
      "reading",
      180,
      true,
    ]);

    h.scrollEl.emit("touchmove", {
      touches: [{ identifier: 1, clientY: 350 }],
      changedTouches: [{ identifier: 1, clientY: 350 }],
    });
    h.scrollEl.emit("touchend", {
      touches: [],
      changedTouches: [{ identifier: 1, clientY: 350 }],
    });
    expect(h.anchor.mode()).toBe("reading");

    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("reading");

    h.anchor.shiftTop(0, 0);
    h.scrollEl.emit("touchstart", {
      touches: [{ identifier: 2, clientY: 360 }],
      changedTouches: [{ identifier: 2, clientY: 360 }],
    });
    h.scrollEl.emit("touchmove", {
      touches: [{ identifier: 2, clientY: 350 }],
      changedTouches: [{ identifier: 2, clientY: 350 }],
    });
    h.scrollEl.emit("touchend", {
      touches: [],
      changedTouches: [{ identifier: 2, clientY: 350 }],
    });
    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("reading");

    h.setClientHeight(500);
    h.anchor.shiftTop(120, null);
    h.triggerResize();
    h.flushFrame(16);
    expect([
      h.scrollEl.scrollTop,
      h.anchor.mode(),
      h.lastChange()?.distance,
      h.lastChange()?.pill,
    ]).toEqual([1320, "reading", 180, true]);

    h.scrollEl.scrollTop = 1500;
    h.scrollEl.emit("scroll");
    h.flushFrame(16);
    expect([h.anchor.mode(), h.lastChange()?.pill]).toEqual(["follow", false]);
    h.anchor.dispose();
  });

  it("accounts for obscured keyboard height in reading distance and streaming growth during a stationary hold", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);

    h.anchor.wheel(-350);
    h.scrollEl.scrollTop = 1150;
    h.scrollEl.emit("scroll");
    expect([h.lastChange()?.distance, h.lastChange()?.pill]).toEqual([350, true]);

    h.setClientHeight(800);
    h.anchor.shiftTop(0, 250);
    expect([h.lastChange()?.distance, h.lastChange()?.pill]).toEqual([300, true]);

    h.anchor.shiftTop(0, 80);
    expect([h.lastChange()?.distance, h.lastChange()?.pill]).toEqual([130, false]);

    h.setScrollHeight(2130);
    h.triggerResize();
    h.flushFrame(16);
    expect([h.lastChange()?.distance, h.lastChange()?.pill]).toEqual([260, true]);

    h.anchor.shiftTop(0, null);
    expect([h.lastChange()?.distance, h.lastChange()?.pill]).toEqual([180, true]);
    h.anchor.dispose();
  });

  it("subtracts unused expanded viewport space on short timelines so follow stays intact and no spurious jump button appears", () => {
    let clientHeight = 500;
    let columnHeight = 292;
    const clearanceHeight = 108;
    let clearanceMarginBottom = 0;
    let scrollTop = 0;
    let resizeCb: ((entries?: ResizeObserverEntry[]) => void) | null = null;
    const changes: Array<{ stuck: boolean; distance: number; pill: boolean }> = [];
    const win = createFakeTarget();
    const doc = Object.assign(createFakeTarget(), { hidden: false });
    const scrollTarget = createFakeTarget();
    const frames = stubFrames();
    vi.stubGlobal("window", {
      addEventListener: win.addEventListener,
      removeEventListener: win.removeEventListener,
      matchMedia: () => ({
        matches: false,
        media: "",
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    vi.stubGlobal("document", doc);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (entries?: ResizeObserverEntry[]) => void) {
          resizeCb = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {
          resizeCb = null;
        }
      },
    );
    const triggerResize = () => resizeCb?.();

    const contentHeight = () => columnHeight + clearanceHeight + clearanceMarginBottom;
    const scrollHeight = () => Math.max(clientHeight, contentHeight());
    const contentEl: Record<string, unknown> = {
      offsetTop: 0,
      get offsetHeight() {
        return columnHeight;
      },
    };
    const clearanceEl: Record<string, unknown> = {
      get offsetTop() {
        return columnHeight;
      },
      get offsetHeight() {
        return clearanceHeight;
      },
    };
    const scrollEl = {
      clientWidth: 390,
      clientTop: 0,
      offsetTop: 0,
      offsetParent: null,
      get clientHeight() {
        return clientHeight;
      },
      get scrollHeight() {
        return scrollHeight();
      },
      get scrollTop() {
        return scrollTop;
      },
      set scrollTop(next: number) {
        scrollTop = Math.max(0, Math.min(next, Math.max(0, scrollHeight() - clientHeight)));
      },
      lastElementChild: clearanceEl,
      addEventListener: scrollTarget.addEventListener,
      removeEventListener: scrollTarget.removeEventListener,
      emit: scrollTarget.emit,
    };
    contentEl.offsetParent = scrollEl;
    clearanceEl.offsetParent = scrollEl;
    vi.stubGlobal("getComputedStyle", (el: unknown) => ({
      marginBottom: el === clearanceEl ? `${clearanceMarginBottom}px` : "0px",
      paddingBottom: "0px",
      getPropertyValue: () => "",
    }));

    const anchor = bindBottomAnchor({
      scrollEl: scrollEl as unknown as HTMLElement,
      contentEl: contentEl as unknown as HTMLElement,
      isEnabled: () => true,
      onChange: (stuck, distance, pill) => changes.push({ stuck, distance, pill }),
    });
    frames.flush();
    vi.advanceTimersByTime(600);

    scrollEl.emit("touchstart", {
      touches: [{ identifier: 1, clientY: 300 }],
      changedTouches: [{ identifier: 1, clientY: 300 }],
    });
    clientHeight = 800;
    scrollEl.scrollTop = scrollTop;
    anchor.shiftTop(0, 250);
    scrollEl.emit("touchmove", {
      touches: [{ identifier: 1, clientY: 360 }],
      changedTouches: [{ identifier: 1, clientY: 360 }],
    });
    scrollEl.emit("touchend", {
      touches: [],
      changedTouches: [{ identifier: 1, clientY: 360 }],
    });
    expect([anchor.mode(), changes.at(-1)?.distance, changes.at(-1)?.pill]).toEqual([
      "follow",
      0,
      false,
    ]);

    clientHeight = 500;
    anchor.shiftTop(0, null);
    expect([anchor.mode(), scrollEl.scrollTop]).toEqual(["follow", 0]);

    columnHeight = 692;
    triggerResize();
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(16);
      frames.flush();
    }
    expect([anchor.mode(), scrollEl.scrollTop]).toEqual(["follow", 300]);

    columnHeight = 452;
    clearanceMarginBottom = 40;
    triggerResize();
    scrollEl.scrollTop = 0;
    anchor.wheel(-100);
    scrollEl.scrollTop = 0;
    scrollEl.emit("scroll");
    expect([anchor.mode(), changes.at(-1)?.distance, changes.at(-1)?.pill]).toEqual([
      "reading",
      100,
      false,
    ]);

    clientHeight = 800;
    scrollEl.scrollTop = scrollTop;
    anchor.shiftTop(0, 180);
    expect([changes.at(-1)?.distance, changes.at(-1)?.pill]).toEqual([0, false]);

    anchor.shiftTop(0, 250);
    expect([changes.at(-1)?.distance, changes.at(-1)?.pill]).toEqual([50, false]);

    clearanceMarginBottom = 0;
    columnHeight = 492;
    anchor.stick();
    clientHeight = 500;
    anchor.shiftTop(0, null);
    anchor.stick();
    expect(scrollEl.scrollTop).toBe(100);

    scrollEl.emit("touchstart", {
      touches: [{ identifier: 2, clientY: 300 }],
      changedTouches: [{ identifier: 2, clientY: 300 }],
    });
    clientHeight = 800;
    scrollEl.scrollTop = scrollTop;
    anchor.shiftTop(0, 200);
    scrollEl.emit("touchmove", {
      touches: [{ identifier: 2, clientY: 350 }],
      changedTouches: [{ identifier: 2, clientY: 350 }],
    });
    scrollEl.emit("touchend", {
      touches: [],
      changedTouches: [{ identifier: 2, clientY: 350 }],
    });
    expect([anchor.mode(), changes.at(-1)?.distance, changes.at(-1)?.pill]).toEqual([
      "follow",
      0,
      false,
    ]);

    clientHeight = 500;
    anchor.shiftTop(100, null);
    expect([anchor.mode(), scrollEl.scrollTop]).toEqual(["follow", 100]);

    columnHeight = 892;
    triggerResize();
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(16);
      frames.flush();
    }
    expect([anchor.mode(), scrollEl.scrollTop]).toEqual(["follow", 500]);

    columnHeight = 292;
    anchor.stick();
    clientHeight = 800;
    scrollEl.scrollTop = scrollTop;
    anchor.shiftTop(0, 250);
    columnHeight = 592;
    clientHeight = 500;
    anchor.shiftTop(0, null);
    expect([anchor.mode(), scrollEl.scrollTop]).toEqual(["follow", 200]);

    anchor.dispose();
  });

  it("avoids synchronous scrollTop reads in reset when idle and in stick(false) until write()", () => {
    const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    h.flushFrame(16);
    h.scrollEl.scrollTop = 400;
    h.scrollEl.emit("scroll");
    expect(h.anchor.mode()).toBe("reading");

    const reads = vi.spyOn(h.scrollEl, "scrollTop", "get");
    const writes = vi.spyOn(h.scrollEl, "scrollTop", "set");

    h.anchor.reset();
    expect(reads).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();

    h.anchor.stick(false);
    expect(h.anchor.mode()).toBe("follow");
    expect(h.anchor.isStuck()).toBe(true);
    expect(reads).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();

    h.anchor.write();
    expect(h.scrollEl.scrollTop).toBe(1500);
    expect(writes).toHaveBeenCalledTimes(1);

    reads.mockRestore();
    writes.mockRestore();
    h.anchor.dispose();
  });

  it("uses cached observed dimensions across burst scroll events without forcing layout reads", () => {
    const h = makeHarness({ scrollHeight: 2400, clientHeight: 500, scrollTop: 1900 });
    h.flushFrame(16);
    vi.advanceTimersByTime(600);

    h.anchor.wheel(-40);
    expect(h.anchor.mode()).toBe("reading");

    const clientHeightReads = vi.spyOn(h.scrollEl, "clientHeight", "get");
    const clientWidthReads = vi.spyOn(h.scrollEl, "clientWidth", "get");
    const readsBefore = h.layoutReads();

    for (const top of [1700, 1500, 1200, 900, 1400, 1899]) {
      h.scrollEl.scrollTop = top;
      h.scrollEl.emit("scroll");
    }

    expect(h.layoutReads()).toBe(readsBefore);
    expect(clientHeightReads).not.toHaveBeenCalled();
    expect(clientWidthReads).not.toHaveBeenCalled();
    expect(h.anchor.mode()).toBe("reading");
    h.flushFrame(16);
    expect(h.anchor.mode()).toBe("follow");
    expect(h.pendingRafs()).toBe(0);
    h.anchor.dispose();
  });

  it("confirms follow candidates before committing when content grows ahead of ResizeObserver", () => {
    for (const observerFirst of [true, false]) {
      const h = makeHarness({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
      h.flushFrame(16);
      vi.advanceTimersByTime(600);

      h.anchor.wheel(-40);
      h.scrollEl.scrollTop = 1450;
      h.scrollEl.emit("scroll");
      expect(h.anchor.mode()).toBe("reading");

      h.setScrollHeight(2300);
      h.scrollEl.scrollTop = 1500;
      h.scrollEl.emit("scroll");
      expect(h.anchor.mode()).toBe("reading");

      if (!observerFirst) h.flushFrame(16);
      h.triggerResize();
      h.flushFrame(16);

      expect([h.anchor.mode(), h.scrollEl.scrollTop]).toEqual(["reading", 1500]);
      expect(h.lastChange()?.distance).toBe(300);
      h.anchor.dispose();
    }
  });

  it("uses sampled metrics for repeated upward wheels on a short timeline without forcing layout reads", () => {
    const h = makeHarness({ scrollHeight: 400, clientHeight: 500, scrollTop: 0 });
    h.flushFrame(16);
    const clientHeightReads = vi.spyOn(h.scrollEl, "clientHeight", "get");
    const clientWidthReads = vi.spyOn(h.scrollEl, "clientWidth", "get");
    const readsBefore = h.layoutReads();

    for (let i = 0; i < 3; i++) {
      h.scrollEl.emit("wheel", { deltaY: -40 });
    }

    expect(h.anchor.mode()).toBe("follow");
    expect(h.layoutReads()).toBe(readsBefore);
    expect(clientHeightReads).not.toHaveBeenCalled();
    expect(clientWidthReads).not.toHaveBeenCalled();
    h.anchor.dispose();
  });

  it("coalesces fallback reading-anchor geometry per frame and preserves the anchor whether the frame runs before or after ResizeObserver", () => {
    for (const frameBeforeResize of [false, true]) {
      const rowHeights = [400, 400, 400, 400, 400];
      let rectReads = 0;
      const scrollRect = vi.fn(() => ({ top: 0 }));
      vi.stubGlobal("getComputedStyle", () => ({
        getPropertyValue: () => "none",
        scrollPaddingTop: "0px",
      }));
      const rows: Array<{
        isConnected: boolean;
        tagName: string;
        children: never[];
        firstElementChild: null;
        hasAttribute: () => boolean;
        getAttribute: (name: string) => string | null;
        getBoundingClientRect: () => { top: number; bottom: number; height: number };
      }> = [];
      const h = makeHarness({
        scrollHeight: 2000,
        clientHeight: 500,
        scrollTop: 1500,
        getBoundingClientRect: scrollRect,
        children: rows,
      });
      const rowTop = (index: number) => {
        let y = 0;
        for (let i = 0; i < index; i++) y += rowHeights[i]!;
        return y - h.scrollEl.scrollTop;
      };
      for (let i = 0; i < rowHeights.length; i++) {
        rows.push({
          isConnected: true,
          tagName: "DIV",
          children: [],
          firstElementChild: null,
          hasAttribute: () => false,
          getAttribute: (name: string) => (name === "data-timeline-key" ? `r-${i}` : null),
          getBoundingClientRect: () => {
            rectReads++;
            const top = rowTop(i);
            return { top, bottom: top + rowHeights[i]!, height: rowHeights[i]! };
          },
        });
      }
      h.flushFrame(16);

      h.anchor.wheel(-80);
      h.scrollEl.scrollTop = 900;
      h.scrollEl.emit("scroll");
      h.flushFrame(16);

      const layoutBefore = h.layoutReads();
      rectReads = 0;
      scrollRect.mockClear();

      for (const top of [860, 820, 780, 840, 880]) {
        h.scrollEl.scrollTop = top;
        h.scrollEl.emit("scroll");
      }

      expect(h.layoutReads()).toBe(layoutBefore);
      expect(rectReads).toBe(0);
      expect(scrollRect).not.toHaveBeenCalled();

      const flushPendingFirst = () => {
        if (frameBeforeResize) h.flushFrame(16);
        else h.triggerResize();
      };
      const flushRemaining = () => {
        if (frameBeforeResize) h.triggerResize();
        h.flushFrame(16);
      };

      const row2Before = rowTop(2);
      rowHeights[0] = 520;
      h.setScrollHeight(2120);
      flushPendingFirst();
      expect(rowTop(2)).toBe(row2Before);
      flushRemaining();
      expect(rowTop(2)).toBe(row2Before);

      const row2AfterUpScroll = rowTop(2) + 40;
      rowHeights[0] = 620;
      h.setScrollHeight(2220);
      h.scrollEl.scrollTop -= 40;
      h.scrollEl.emit("scroll");
      flushPendingFirst();
      expect(rowTop(2)).toBe(row2AfterUpScroll);
      flushRemaining();
      expect(rowTop(2)).toBe(row2AfterUpScroll);

      h.scrollEl.scrollTop = 1670;
      h.scrollEl.emit("scroll");
      h.flushFrame(16);
      expect(h.anchor.mode()).toBe("reading");

      const row3Expected = rowTop(3) - 50;
      rowHeights[0] = 740;
      rowHeights[4] = 580;
      h.setScrollHeight(2520);
      h.scrollEl.scrollTop = 1720;
      h.scrollEl.emit("scroll");
      expect(h.anchor.mode()).toBe("reading");

      flushPendingFirst();
      expect([h.anchor.mode(), h.scrollEl.scrollTop, rowTop(3)]).toEqual([
        "reading",
        1840,
        row3Expected,
      ]);
      expect(h.lastChange()?.distance).toBe(180);
      flushRemaining();
      expect([h.anchor.mode(), h.scrollEl.scrollTop, rowTop(3)]).toEqual([
        "reading",
        1840,
        row3Expected,
      ]);
      expect(h.lastChange()?.distance).toBe(180);

      h.anchor.dispose();
    }
  });

  it("avoids double-compensating fallback reading anchors when a tap or downward touch scroll ends before ResizeObserver", () => {
    for (const userScrollDelta of [0, 40]) {
      const rowHeights = [400, 400, 400, 400, 400];
      vi.stubGlobal("getComputedStyle", () => ({
        getPropertyValue: () => "none",
        scrollPaddingTop: "0px",
      }));
      const rows: Array<{
        isConnected: boolean;
        tagName: string;
        children: never[];
        firstElementChild: null;
        hasAttribute: () => boolean;
        getAttribute: (name: string) => string | null;
        getBoundingClientRect: () => { top: number; bottom: number; height: number };
      }> = [];
      const h = makeHarness({
        scrollHeight: 2000,
        clientHeight: 500,
        scrollTop: 1500,
        getBoundingClientRect: () => ({ top: 0 }),
        children: rows,
      });
      const rowTop = (index: number) => {
        let y = 0;
        for (let i = 0; i < index; i++) y += rowHeights[i]!;
        return y - h.scrollEl.scrollTop;
      };
      for (let i = 0; i < rowHeights.length; i++) {
        rows.push({
          isConnected: true,
          tagName: "DIV",
          children: [],
          firstElementChild: null,
          hasAttribute: () => false,
          getAttribute: (name: string) => (name === "data-timeline-key" ? `r-${i}` : null),
          getBoundingClientRect: () => {
            const top = rowTop(i);
            return { top, bottom: top + rowHeights[i]!, height: rowHeights[i]! };
          },
        });
      }
      h.flushFrame(16);

      h.anchor.wheel(-80);
      h.scrollEl.scrollTop = 900;
      h.scrollEl.emit("scroll");
      h.flushFrame(16);

      const expectedRow2Top = rowTop(2) - userScrollDelta;
      const expectedScrollTop = 900 + userScrollDelta + 120;

      h.scrollEl.emit("touchstart", {
        touches: [{ identifier: 1, clientY: 300 }],
        changedTouches: [{ identifier: 1, clientY: 300 }],
      });
      if (userScrollDelta !== 0) {
        h.scrollEl.emit("touchmove", {
          touches: [{ identifier: 1, clientY: 300 - userScrollDelta }],
          changedTouches: [{ identifier: 1, clientY: 300 - userScrollDelta }],
        });
        h.scrollEl.scrollTop = 900 + userScrollDelta;
        h.scrollEl.emit("scroll");
      }

      rowHeights[0] = 520;
      h.setScrollHeight(2120);

      h.scrollEl.emit("touchend", {
        touches: [],
        changedTouches: [{ identifier: 1, clientY: 300 - userScrollDelta }],
      });
      expect([h.anchor.mode(), h.scrollEl.scrollTop, rowTop(2), h.pendingRafs()]).toEqual([
        "reading",
        expectedScrollTop,
        expectedRow2Top,
        0,
      ]);

      h.flushFrame(16);
      expect([h.anchor.mode(), h.scrollEl.scrollTop, rowTop(2)]).toEqual([
        "reading",
        expectedScrollTop,
        expectedRow2Top,
      ]);

      h.triggerResize();
      h.flushFrame(16);
      expect([h.anchor.mode(), h.scrollEl.scrollTop, rowTop(2)]).toEqual([
        "reading",
        expectedScrollTop,
        expectedRow2Top,
      ]);

      h.anchor.dispose();
    }
  });
});
