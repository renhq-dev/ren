import { createRenderEffect, createRoot, createSignal, flush as flushSolid } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../test/resizeObserver";
import { createPresence } from "./presence";
import {
  attachEdgeFade,
  attachScrollFade,
  bindScrollFadeRefresh,
  computeEdgeFade,
  computeScrollFade,
  edgeFadeRef,
  readSheetSafeBottom,
  SCROLL_FADE_SM,
  scrollFadeRef,
  type ScrollFadeHandle,
} from "./scrollFade";

function createFakeEl(
  initial: Partial<
    Record<
      "scrollTop" | "scrollHeight" | "clientHeight" | "scrollLeft" | "scrollWidth" | "clientWidth",
      number
    >
  > = {},
) {
  const attrs = new Map<string, string>();
  const styleProps = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  const el = {
    isConnected: true,
    scrollTop: initial.scrollTop ?? 0,
    scrollHeight: initial.scrollHeight ?? 0,
    clientHeight: initial.clientHeight ?? 0,
    scrollLeft: initial.scrollLeft ?? 0,
    scrollWidth: initial.scrollWidth ?? 0,
    clientWidth: initial.clientWidth ?? 0,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    removeAttribute: (k: string) => attrs.delete(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    hasAttribute: (k: string) => attrs.has(k),
    style: {
      setProperty: (k: string, v: string) => styleProps.set(k, v),
      removeProperty: (k: string) => styleProps.delete(k),
      getPropertyValue: (k: string) => styleProps.get(k) ?? "",
    },
    addEventListener: (t: string, fn: () => void) => {
      let s = listeners.get(t);
      if (!s) listeners.set(t, (s = new Set()));
      s.add(fn);
    },
    removeEventListener: (t: string, fn: () => void) => listeners.get(t)?.delete(fn),
    dispatch: (t: string) => listeners.get(t)?.forEach((fn) => fn()),
  };
  return { el, attrs, styleProps, listeners };
}

function stubFrames() {
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((cb: FrameRequestCallback) => queue.push(cb)),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return {
    queue,
    flush: () => {
      while (queue.length > 0) queue.shift()!(0);
    },
  };
}

describe("scrollFade math & attachments", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("computes scroll fade depths, boundary ramps, caps, and edge-fade suppression", () => {
    expect(computeScrollFade({ scrollPos: 0, scrollSize: 301, clientSize: 300 }, 24)).toEqual({
      active: false,
      startPx: 0,
      endPx: 0,
      endFloorPx: 0,
    });
    expect(computeScrollFade({ scrollPos: 0, scrollSize: 600, clientSize: 200 }, 24)).toEqual({
      active: true,
      startPx: 0,
      endPx: 24,
      endFloorPx: 0,
    });
    expect(computeScrollFade({ scrollPos: 9, scrollSize: 600, clientSize: 200 }, 24)).toEqual({
      active: true,
      startPx: 9,
      endPx: 24,
      endFloorPx: 0,
    });
    expect(computeScrollFade({ scrollPos: 30, scrollSize: 200, clientSize: 36 }, 24)).toEqual({
      active: true,
      startPx: 12,
      endPx: 12,
      endFloorPx: 0,
    });
    expect(
      computeEdgeFade({ scrollPos: 150, scrollSize: 400, clientSize: 100 }, { start: true }),
    ).toEqual({ start: false, end: true });
    expect(computeEdgeFade({ scrollPos: 299.5, scrollSize: 400, clientSize: 100 })).toEqual({
      start: true,
      end: false,
    });
  });

  it("computes safe-area bottom floor and ramp with proportional collapse toward scroll end", () => {
    expect(computeScrollFade({ scrollPos: 0, scrollSize: 800, clientSize: 500 }, 24, 34)).toEqual({
      active: true,
      startPx: 0,
      endPx: 24,
      endFloorPx: 10,
    });
    expect(computeScrollFade({ scrollPos: 40, scrollSize: 800, clientSize: 500 }, 24, 34)).toEqual({
      active: true,
      startPx: 24,
      endPx: 24,
      endFloorPx: 10,
    });
    expect(computeScrollFade({ scrollPos: 283, scrollSize: 800, clientSize: 500 }, 24, 34)).toEqual(
      {
        active: true,
        startPx: 24,
        endPx: 12,
        endFloorPx: 5,
      },
    );
    expect(computeScrollFade({ scrollPos: 299, scrollSize: 800, clientSize: 500 }, 24, 34)).toEqual(
      {
        active: true,
        startPx: 24,
        endPx: 0,
        endFloorPx: 0,
      },
    );
    expect(computeScrollFade({ scrollPos: 0, scrollSize: 800, clientSize: 500 }, 24, 0)).toEqual({
      active: true,
      startPx: 0,
      endPx: 24,
      endFloorPx: 0,
    });
    expect(computeScrollFade({ scrollPos: 0, scrollSize: 800, clientSize: 500 }, 24, 20)).toEqual({
      active: true,
      startPx: 0,
      endPx: 24,
      endFloorPx: 0,
    });
    expect(computeScrollFade({ scrollPos: 0, scrollSize: 400, clientSize: 60 }, 24, 34)).toEqual({
      active: true,
      startPx: 0,
      endPx: 15,
      endFloorPx: 6,
    });
  });

  it("applies safe-area floor mask only on bottom-edge sheet scrollers and reacts to keyboard-open changes", () => {
    const { flush } = stubFrames();
    const docEl = {};
    const observedRootAttrs: MutationCallback[] = [];
    const windowListeners = new Map<string, Set<() => void>>();
    vi.stubGlobal("document", { documentElement: docEl });
    vi.stubGlobal("window", {
      visualViewport: null,
      addEventListener: (t: string, fn: () => void) => {
        let s = windowListeners.get(t);
        if (!s) windowListeners.set(t, (s = new Set()));
        s.add(fn);
      },
      removeEventListener: (t: string, fn: () => void) => windowListeners.get(t)?.delete(fn),
    });
    vi.stubGlobal(
      "MutationObserver",
      class {
        private cb: MutationCallback;
        constructor(cb: MutationCallback) {
          this.cb = cb;
        }
        observe(target: unknown) {
          if (target === docEl) observedRootAttrs.push(this.cb);
        }
        disconnect() {
          const i = observedRootAttrs.indexOf(this.cb);
          if (i >= 0) observedRootAttrs.splice(i, 1);
        }
      },
    );

    let safeBottom = "34px";
    const overflowByEl = new WeakMap<object, string>();
    vi.stubGlobal("getComputedStyle", (target: object) => ({
      overflowY: overflowByEl.get(target) ?? "visible",
      getPropertyValue: (prop: string) => {
        if (prop === "--sheet-safe-bottom") return safeBottom;
        return "";
      },
    }));

    const makeRect = (bottom: number, height: number): DOMRect => ({
      top: bottom - height,
      bottom,
      left: 0,
      right: 390,
      width: 390,
      height,
      x: 0,
      y: bottom - height,
      toJSON: () => ({}),
    });

    type FakeNode = ReturnType<typeof createFakeEl>["el"] & {
      parentElement: FakeNode | null;
      nextElementSibling: FakeNode | null;
      closest: (sel: string) => FakeNode | null;
      getBoundingClientRect: () => DOMRect;
    };

    const makeNode = (
      initial: Parameters<typeof createFakeEl>[0] = {},
      rect: DOMRect = makeRect(844, 600),
    ) => {
      const fake = createFakeEl(initial);
      const node: FakeNode = Object.assign(fake.el, {
        parentElement: null as FakeNode | null,
        nextElementSibling: null as FakeNode | null,
        closest: (sel: string): FakeNode | null => {
          const attr = sel === "[data-sheet-body]" ? "data-sheet-body" : null;
          let cur: FakeNode | null = node;
          while (cur) {
            if (attr && cur.hasAttribute(attr)) return cur;
            cur = cur.parentElement;
          }
          return null;
        },
        getBoundingClientRect: () => rect,
      });
      return { ...fake, node };
    };

    const sheetBody = makeNode({}, makeRect(844, 720));
    sheetBody.node.setAttribute("data-sheet-body", "");

    const frame = makeNode({}, makeRect(844, 600));
    frame.node.parentElement = sheetBody.node;

    const scroller = makeNode(
      { scrollTop: 0, scrollHeight: 1200, clientHeight: 600 },
      makeRect(844, 600),
    );
    scroller.node.parentElement = frame.node;

    expect(readSheetSafeBottom(scroller.node as unknown as HTMLElement)).toBe(34);

    const handle = attachScrollFade(scroller.node as unknown as HTMLElement, {
      observeMutations: false,
    });
    flush();
    const mask = scroller.styleProps.get("mask-image");
    expect(mask).toBe(scroller.styleProps.get("-webkit-mask-image"));
    expect(mask).toContain("#000 calc(100% - 34px)");
    expect(mask).toContain("transparent calc(100% - 10px), transparent 100%");

    const rect = vi.spyOn(sheetBody.node, "getBoundingClientRect");
    const style = vi.spyOn(globalThis, "getComputedStyle");
    const masks = new Set<string | undefined>();
    for (let pos = 1; pos <= 31; pos++) {
      scroller.node.scrollTop = pos;
      scroller.node.dispatch("scroll");
      flush();
      masks.add(scroller.styleProps.get("mask-image"));
    }
    expect(masks.size).toBe(24);
    expect(rect).not.toHaveBeenCalled();
    expect(style).not.toHaveBeenCalled();
    style.mockRestore();

    safeBottom = "0px";
    for (const cb of observedRootAttrs) cb([], {} as MutationObserver);
    flush();
    const keyboardMask = scroller.styleProps.get("mask-image");
    expect(keyboardMask).toContain("#000 calc(100% - 24px)");
    expect(keyboardMask).not.toContain("transparent calc(100% - 10px)");

    safeBottom = "34px";
    const footer = makeNode({}, makeRect(844, 83));
    footer.node.setAttribute("data-dialog-footer", "");
    footer.node.parentElement = sheetBody.node;
    frame.node.nextElementSibling = footer.node;
    expect(readSheetSafeBottom(scroller.node as unknown as HTMLElement)).toBe(0);
    handle.refresh();
    expect(scroller.styleProps.get("mask-image")).toContain("#000 calc(100% - 24px)");

    frame.node.nextElementSibling = null;
    scroller.node.getBoundingClientRect = () => makeRect(780, 536);
    expect(readSheetSafeBottom(scroller.node as unknown as HTMLElement)).toBe(0);

    scroller.node.getBoundingClientRect = () => makeRect(844, 600);
    const nested = makeNode({}, makeRect(844, 120));
    nested.node.parentElement = scroller.node;
    overflowByEl.set(scroller.node, "auto");
    expect(readSheetSafeBottom(nested.node as unknown as HTMLElement)).toBe(0);

    const xScroller = makeNode(
      { scrollLeft: 40, scrollWidth: 900, clientWidth: 390 },
      makeRect(844, 48),
    );
    xScroller.node.parentElement = sheetBody.node;
    const xHandle = attachScrollFade(xScroller.node as unknown as HTMLElement, {
      axis: "x",
      observeMutations: false,
    });
    flush();
    expect(xScroller.styleProps.get("mask-image")).toContain("#000 calc(100% - 24px)");
    expect(xScroller.styleProps.get("mask-image")).not.toContain("34px");

    const modalScroller = makeNode({}, makeRect(844, 600));
    expect(readSheetSafeBottom(modalScroller.node as unknown as HTMLElement)).toBe(0);

    handle.stop();
    xHandle.stop();
    expect(observedRootAttrs.length).toBe(0);
    expect(windowListeners.get("resize")?.size ?? 0).toBe(0);
  });

  it("applies matching mask-image/-webkit-mask-image on rAF, updates on x/y scroll and sync ResizeObserver, and cleans up on Solid dispose", () => {
    const { queue, flush } = stubFrames();
    let roCb: (() => void) | null = null;
    const observed = new Set<object>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe(t: object) {
          observed.add(t);
        }
        disconnect() {
          observed.clear();
        }
      },
    );
    let moObserved = 0;
    vi.stubGlobal(
      "MutationObserver",
      class {
        observe() {
          moObserved++;
        }
        disconnect() {}
      },
    );

    const { el, attrs, styleProps, listeners } = createFakeEl({
      scrollHeight: 200,
      clientHeight: 200,
    });
    const dispose = createRoot((d) => {
      scrollFadeRef({ contentEl: {} as HTMLElement })(el as unknown as HTMLElement);
      return d;
    });
    expect(moObserved).toBe(0);
    flush();
    expect(attrs.has("data-scroll-fade")).toBe(false);
    el.scrollHeight = 420;
    roCb!();
    expect([
      queue.length,
      attrs.get("data-scroll-fade"),
      styleProps.get("mask-image") === styleProps.get("-webkit-mask-image"),
    ]).toEqual([0, "y", true]);
    dispose();
    expect([listeners.get("scroll")?.size, observed.size, attrs.size, styleProps.size]).toEqual([
      0, 0, 0, 0,
    ]);

    const h = createFakeEl({ scrollLeft: 40, scrollWidth: 400, clientWidth: 200 });
    const handle = attachScrollFade(h.el as unknown as HTMLElement, {
      axis: "x",
      size: SCROLL_FADE_SM,
      observeMutations: false,
    });
    flush();
    expect([
      h.attrs.get("data-scroll-fade"),
      h.styleProps.get("mask-image")?.includes("16px"),
    ]).toEqual(["x", true]);
    handle.stop();
    handle.stop();
    expect(h.attrs.size).toBe(0);
  });

  it("refreshes synchronously after Disclosure collapse and coalesces refresh signals", async () => {
    const { queue, flush } = stubFrames();
    const { el, attrs } = createFakeEl({ scrollHeight: 140, clientHeight: 200 });
    let setExpanded!: (next: Record<string, boolean>) => void;
    const refreshSpy = vi.fn();
    const fakeHandle: ScrollFadeHandle = { update: vi.fn(), refresh: refreshSpy, stop: vi.fn() };
    const dispose = createRoot((d) => {
      const [expanded, setE] = createSignal<Record<string, boolean>>({});
      setExpanded = setE;
      const handle = attachScrollFade(el as unknown as HTMLElement, { observeMutations: false });
      bindScrollFadeRefresh(expanded, () => handle);
      bindScrollFadeRefresh(expanded, () => fakeHandle);
      const presence = createPresence(() => expanded()["a"] ?? false, 0);
      createRenderEffect(presence.mounted, (mounted) => {
        el.scrollHeight = mounted ? 420 : 140;
      });
      return d;
    });
    flushSolid();
    flush();
    setExpanded({ a: true });
    flushSolid();
    await Promise.resolve();
    expect(attrs.get("data-scroll-fade")).toBe("y");
    queue.length = 0;
    setExpanded({ a: false });
    setExpanded({ b: false });
    flushSolid();
    await Promise.resolve();
    expect([queue.length, attrs.has("data-scroll-fade"), refreshSpy.mock.calls.length]).toEqual([
      0,
      false,
      2,
    ]);
    dispose();
  });

  it("toggles data-fade attributes without redundant writes or inline styles and honors suppression signals", () => {
    const { flush } = stubFrames();
    const scroller = createFakeEl({ scrollTop: 0, scrollHeight: 400, clientHeight: 100 });
    const frame = createFakeEl();
    let writes = 0;
    const set = frame.el.setAttribute;
    const rem = frame.el.removeAttribute;
    frame.el.setAttribute = (k, v) => {
      writes++;
      return set(k, v);
    };
    frame.el.removeAttribute = (k) => {
      writes++;
      return rem(k);
    };
    const [stuck, setStuck] = createSignal(true);
    const dispose = createRoot((d) => {
      const ref = edgeFadeRef({
        frameEl: () => frame.el as unknown as HTMLElement,
        suppressEnd: stuck,
      });
      ref(scroller.el as unknown as HTMLElement);
      return d;
    });
    flushSolid();
    flush();
    expect([frame.attrs.size, frame.styleProps.size, scroller.styleProps.size]).toEqual([0, 0, 0]);
    scroller.el.scrollTop = 150;
    setStuck(false);
    flushSolid();
    expect([frame.attrs.has("data-fade-start"), frame.attrs.has("data-fade-end")]).toEqual([
      true,
      true,
    ]);
    const settled = writes;
    scroller.el.scrollTop = 160;
    scroller.el.dispatch("scroll");
    flush();
    expect(writes).toBe(settled);
    dispose();
    expect(frame.attrs.size).toBe(0);
  });

  it("uses readMetrics without reading DOM geometry when present and falls back to DOM metrics when null", () => {
    const { flush } = stubFrames();
    const { el, attrs, styleProps } = createFakeEl({
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 400,
    });
    let domReads = 0;
    const realMetrics = { scrollTop: 0, scrollHeight: 2000, clientHeight: 400 };
    Object.defineProperties(el, {
      scrollTop: {
        get: () => {
          domReads++;
          return realMetrics.scrollTop;
        },
        set: (v: number) => {
          realMetrics.scrollTop = v;
        },
      },
      scrollHeight: {
        get: () => {
          domReads++;
          return realMetrics.scrollHeight;
        },
      },
      clientHeight: {
        get: () => {
          domReads++;
          return realMetrics.clientHeight;
        },
      },
    });

    const ref = createFakeEl({ scrollTop: 0, scrollHeight: 2000, clientHeight: 400 });
    let virtual: { scrollPos: number; scrollSize: number; clientSize: number } | null = {
      scrollPos: 0,
      scrollSize: 2000,
      clientSize: 400,
    };

    const handle = attachScrollFade(el as unknown as HTMLElement, {
      observeMutations: false,
      readMetrics: () => virtual,
    });
    const refHandle = attachScrollFade(ref.el as unknown as HTMLElement, {
      observeMutations: false,
    });

    for (const pos of [0, 800, 1600]) {
      virtual = { scrollPos: pos, scrollSize: 2000, clientSize: 400 };
      ref.el.scrollTop = pos;
      el.dispatch("scroll");
      ref.el.dispatch("scroll");
      flush();
      expect(domReads).toBe(0);
      expect(attrs.get("data-scroll-fade")).toBe(ref.attrs.get("data-scroll-fade"));
      expect(styleProps.get("mask-image")).toBe(ref.styleProps.get("mask-image"));
    }

    virtual = null;
    realMetrics.scrollTop = 500;
    realMetrics.scrollHeight = 1200;
    realMetrics.clientHeight = 400;
    el.dispatch("scroll");
    flush();
    expect(domReads).toBeGreaterThan(0);
    expect(attrs.get("data-scroll-fade")).toBe("y");

    handle.stop();
    refHandle.stop();
  });

  it("toggles focusable region attributes via focusLabel only while overflowing and clears on stop", () => {
    const { flush } = stubFrames();
    const xEl = createFakeEl({ scrollWidth: 200, clientWidth: 200 });
    const xHandle = attachScrollFade(xEl.el as unknown as HTMLElement, {
      axis: "x",
      observeMutations: false,
      focusLabel: "Scrollable table",
    });
    flush();
    expect([xEl.attrs.get("tabindex"), xEl.attrs.get("role"), xEl.attrs.get("aria-label")]).toEqual(
      [undefined, undefined, undefined],
    );

    xEl.el.scrollWidth = 480;
    xHandle.refresh();
    expect([xEl.attrs.get("tabindex"), xEl.attrs.get("role"), xEl.attrs.get("aria-label")]).toEqual(
      ["0", "region", "Scrollable table"],
    );

    xEl.el.scrollWidth = 200;
    xHandle.refresh();
    expect([xEl.attrs.get("tabindex"), xEl.attrs.get("role"), xEl.attrs.get("aria-label")]).toEqual(
      [undefined, undefined, undefined],
    );

    xEl.el.scrollWidth = 480;
    xHandle.refresh();
    xHandle.stop();
    expect([xEl.attrs.get("tabindex"), xEl.attrs.get("role"), xEl.attrs.get("aria-label")]).toEqual(
      [undefined, undefined, undefined],
    );

    const yEl = createFakeEl({ scrollHeight: 150, clientHeight: 200 });
    const frame = createFakeEl();
    const edgeHandle = attachEdgeFade(yEl.el as unknown as HTMLElement, {
      frameEl: frame.el as unknown as HTMLElement,
      focusLabel: "Steps",
    });
    flush();
    expect(yEl.attrs.get("tabindex")).toBeUndefined();
    yEl.el.scrollHeight = 420;
    edgeHandle.refresh();
    expect([yEl.attrs.get("tabindex"), yEl.attrs.get("role"), yEl.attrs.get("aria-label")]).toEqual(
      ["0", "region", "Steps"],
    );
    edgeHandle.stop();
    expect(yEl.attrs.get("tabindex")).toBeUndefined();

    let disposeRoot = () => {};
    const [label, setLabel] = createSignal("Steps");
    const reactiveEl = createFakeEl({ scrollHeight: 420, clientHeight: 200 });
    const reactiveFrame = createFakeEl();
    let reactiveHandle: ReturnType<typeof attachEdgeFade> | null = null;
    createRoot((dispose) => {
      disposeRoot = dispose;
      const ref = edgeFadeRef(
        {
          frameEl: () => reactiveFrame.el as unknown as HTMLElement,
          focusLabel: label,
        },
        (handle) => {
          reactiveHandle = handle;
        },
      );
      ref(reactiveEl.el as unknown as HTMLElement);
    });
    flushSolid();
    flush();
    expect(reactiveEl.attrs.get("aria-label")).toBe("Steps");
    setLabel("Localized steps");
    flushSolid();
    flush();
    expect(reactiveEl.attrs.get("aria-label")).toBe("Localized steps");
    reactiveHandle!.stop();
    disposeRoot();
  });

  it("suspends scroll-fade mask during :focus-visible on self-ringed scrollers, caches --focus-ring-frame, and preserves mask on framed panes", () => {
    const { flush } = stubFrames();
    let focusVisible = false;
    let frameFlag = "";
    const getComputedStyleSpy = vi.fn(() => ({
      getPropertyValue: (prop: string) => (prop === "--focus-ring-frame" ? frameFlag : ""),
    }));
    vi.stubGlobal("getComputedStyle", getComputedStyleSpy);

    const region = createFakeEl({ scrollTop: 80, scrollHeight: 480, clientHeight: 200 });
    Object.assign(region.el, {
      matches: (sel: string) => sel === ":focus-visible" && focusVisible,
    });
    const handle = attachScrollFade(region.el as unknown as HTMLElement, {
      observeMutations: false,
    });
    flush();
    expect(region.attrs.get("data-scroll-fade")).toBe("y");
    expect(region.styleProps.has("mask-image")).toBe(true);

    focusVisible = true;
    region.el.dispatch("focus");
    expect(region.attrs.has("data-scroll-fade")).toBe(false);
    expect(region.styleProps.has("mask-image")).toBe(false);
    expect(getComputedStyleSpy).toHaveBeenCalledTimes(1);

    region.el.scrollTop = 120;
    region.el.dispatch("scroll");
    flush();
    region.el.scrollTop = 160;
    region.el.dispatch("scroll");
    flush();
    expect(getComputedStyleSpy).toHaveBeenCalledTimes(1);

    focusVisible = false;
    region.el.dispatch("blur");
    expect(region.attrs.get("data-scroll-fade")).toBe("y");
    expect(region.styleProps.has("mask-image")).toBe(true);

    region.el.dispatch("focus");
    expect(region.attrs.get("data-scroll-fade")).toBe("y");
    focusVisible = true;
    region.el.dispatch("keydown");
    expect(region.attrs.has("data-scroll-fade")).toBe(false);
    expect(region.styleProps.has("mask-image")).toBe(false);

    focusVisible = false;
    region.el.dispatch("pointerdown");
    expect(region.attrs.get("data-scroll-fade")).toBe("y");
    expect(region.styleProps.has("mask-image")).toBe(true);

    handle.stop();
    expect(region.listeners.get("focus")?.size ?? 0).toBe(0);
    expect(region.listeners.get("blur")?.size ?? 0).toBe(0);
    expect(region.listeners.get("keydown")?.size ?? 0).toBe(0);
    expect(region.listeners.get("pointerdown")?.size ?? 0).toBe(0);

    frameFlag = "1";
    const cssFramed = createFakeEl({ scrollTop: 80, scrollHeight: 480, clientHeight: 200 });
    Object.assign(cssFramed.el, {
      matches: (sel: string) => sel === ":focus-visible" && focusVisible,
    });
    const cssFramedHandle = attachScrollFade(cssFramed.el as unknown as HTMLElement, {
      observeMutations: false,
    });
    flush();
    focusVisible = true;
    cssFramed.el.dispatch("focus");
    expect(cssFramed.attrs.get("data-scroll-fade")).toBe("y");
    expect(cssFramed.styleProps.has("mask-image")).toBe(true);
    cssFramedHandle.stop();

    frameFlag = "";
    const framed = createFakeEl({ scrollTop: 80, scrollHeight: 480, clientHeight: 200 });
    Object.assign(framed.el, { matches: (sel: string) => sel === ":focus-visible" });
    const framedHandle = attachScrollFade(framed.el as unknown as HTMLElement, {
      observeMutations: false,
      framedFocus: true,
    });
    flush();
    expect(framed.attrs.get("data-scroll-fade")).toBe("y");
    expect(framed.styleProps.has("mask-image")).toBe(true);
    expect(framed.listeners.get("focus")?.size ?? 0).toBe(0);
    expect(framed.listeners.get("keydown")?.size ?? 0).toBe(0);
    framedHandle.stop();
  });

  it("targets a separate maskEl for mask styles while keeping observers, focus suspension, region attributes, and sheet safe-bottom on the scroller", () => {
    const { flush } = stubFrames();
    let focusVisible = false;
    vi.stubGlobal("getComputedStyle", () => ({
      overflowY: "visible",
      getPropertyValue: (prop: string) => (prop === "--sheet-safe-bottom" ? "34px" : ""),
    }));

    const rect: DOMRect = {
      top: 244,
      bottom: 844,
      left: 0,
      right: 390,
      width: 390,
      height: 600,
      x: 0,
      y: 244,
      toJSON: () => ({}),
    };

    type FakeNode = ReturnType<typeof createFakeEl>["el"] & {
      parentElement: FakeNode | null;
      nextElementSibling: FakeNode | null;
      closest: (sel: string) => FakeNode | null;
      getBoundingClientRect: () => DOMRect;
      matches: (sel: string) => boolean;
    };

    const makeNode = (initial: Parameters<typeof createFakeEl>[0] = {}) => {
      const fake = createFakeEl(initial);
      const node: FakeNode = Object.assign(fake.el, {
        parentElement: null as FakeNode | null,
        nextElementSibling: null as FakeNode | null,
        closest: (sel: string): FakeNode | null => {
          const attr = sel === "[data-sheet-body]" ? "data-sheet-body" : null;
          let cur: FakeNode | null = node;
          while (cur) {
            if (attr && cur.hasAttribute(attr)) return cur;
            cur = cur.parentElement;
          }
          return null;
        },
        getBoundingClientRect: () => rect,
        matches: (sel: string) => sel === ":focus-visible" && focusVisible,
      });
      return { ...fake, node };
    };

    const sheetBody = makeNode();
    sheetBody.node.setAttribute("data-sheet-body", "");

    const wrapper = makeNode();
    wrapper.node.parentElement = sheetBody.node;

    const scroller = makeNode({ scrollTop: 0, scrollHeight: 800, clientHeight: 200 });
    scroller.node.parentElement = wrapper.node;

    const handle = attachScrollFade(scroller.node as unknown as HTMLElement, {
      maskEl: wrapper.node as unknown as HTMLElement,
      observeMutations: false,
      focusLabel: "Threads",
    });
    flush();

    expect(scroller.attrs.has("data-scroll-fade")).toBe(false);
    expect(scroller.styleProps.size).toBe(0);
    expect(scroller.attrs.get("tabindex")).toBe("0");
    expect(scroller.attrs.get("role")).toBe("region");
    expect(scroller.attrs.get("aria-label")).toBe("Threads");

    expect(wrapper.attrs.get("data-scroll-fade")).toBe("y");
    expect(wrapper.attrs.has("tabindex")).toBe(false);
    const initialMask = wrapper.styleProps.get("mask-image");
    expect(initialMask).toBe(wrapper.styleProps.get("-webkit-mask-image"));
    expect(initialMask).toContain("#000 calc(100% - 34px)");
    expect(initialMask).toContain("transparent calc(100% - 10px), transparent 100%");

    handle.refresh();
    expect(wrapper.styleProps.get("mask-image")).toContain("#000 calc(100% - 34px)");
    expect(scroller.attrs.has("data-scroll-fade")).toBe(false);

    scroller.node.scrollTop = 60;
    scroller.node.dispatch("scroll");
    flush();
    expect(wrapper.styleProps.get("mask-image")).toContain("transparent 0");
    expect(wrapper.styleProps.get("mask-image")).toContain("#000 24px");
    expect(scroller.styleProps.size).toBe(0);

    focusVisible = true;
    scroller.node.dispatch("focus");
    expect(wrapper.attrs.has("data-scroll-fade")).toBe(false);
    expect(wrapper.styleProps.size).toBe(0);
    expect(scroller.styleProps.size).toBe(0);

    focusVisible = false;
    scroller.node.dispatch("blur");
    expect(wrapper.attrs.get("data-scroll-fade")).toBe("y");
    expect(wrapper.styleProps.has("mask-image")).toBe(true);

    handle.stop();
    expect(wrapper.attrs.size).toBe(0);
    expect(wrapper.styleProps.size).toBe(0);
    expect(scroller.attrs.size).toBe(0);
    expect(scroller.styleProps.size).toBe(0);
  });
});
