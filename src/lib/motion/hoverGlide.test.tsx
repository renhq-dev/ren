import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hoverGlideRef,
  HOVER_GLIDE_GRACE_MS,
  HOVER_GLIDE_LEAVE_MS,
  HOVER_GLIDE_SCROLL_COOLDOWN_MS,
  type HoverGlideHandle,
  type HoverGlideOptions,
} from "./hoverGlide";
import { REST_PX, settleMs, SPRING_CONTROL, SPRING_UI } from "./spring";
import { must } from "../../test/assert";

const ROW_H = 30;
const GAP = 10;
let media: Record<string, boolean>;
let mediaListeners: Set<() => void>;
let resized: Map<Element, () => void>;
let box: HTMLDivElement;
let dispose: (() => void) | null;
const flush = () => Promise.resolve();
const plane = () => box.querySelector<HTMLElement>("[data-hover-glide-plane]");
const shown = () => plane()?.hasAttribute("data-shown") ?? false;
const instant = () => plane()?.hasAttribute("data-instant") ?? false;
const y = () =>
  /translate3d\(([^,]+), ([^,]+), 0(?:px)?\)/.exec(plane()?.style.transform ?? "")?.[2];
const row = (id: string) => box.querySelector<HTMLElement>(`#${id}`)!;
const pointer = (type: string, target: Element, x: number, yPos: number, pointerType = "mouse") =>
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: type !== "pointerleave",
      clientX: x,
      clientY: yPos,
      pointerType,
    }),
  );
const move = (id: string, at = 1) => pointer("pointermove", row(id), at, at);
const key = (name: string, target: Element = row("a")) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
const addRow = (id: string, attrs: Record<string, string> = {}) => {
  const el = document.createElement("button");
  el.id = id;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  box.append(el);
  return el;
};
const attach = (options?: HoverGlideOptions) =>
  createRoot((stop) => {
    dispose = stop;
    let handle!: HoverGlideHandle;
    hoverGlideRef(options, (next) => {
      if (next) handle = next;
    })(box);
    return handle;
  });

beforeEach(() => {
  vi.useFakeTimers();
  media = { "(any-hover: hover)": true, "(prefers-reduced-motion: reduce)": false };
  mediaListeners = new Set();
  resized = new Map();
  dispose = null;
  vi.stubGlobal("matchMedia", (q: string) => ({
    get matches() {
      return media[q] ?? false;
    },
    addEventListener: (_: string, fn: () => void) => mediaListeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => mediaListeners.delete(fn),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private fn: () => void;
      constructor(fn: () => void) {
        this.fn = fn;
      }
      observe(el: Element) {
        resized.set(el, this.fn);
      }
      unobserve(el: Element) {
        resized.delete(el);
      }
      disconnect() {
        resized.clear();
      }
    },
  );
  box = document.createElement("div");
  document.body.append(box);
  Object.defineProperty(box, "offsetWidth", { get: () => 200 });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this === box) return new DOMRect(50, 100, 200, 300);
    const index = [...box.querySelectorAll("button, hr")].indexOf(this);
    const top = index * (ROW_H + GAP) - box.scrollTop;
    const height = Number(this.getAttribute("data-h") ?? ROW_H);
    return index < 0 ? new DOMRect() : new DOMRect(50, 100 + top, 200, height);
  });
});

afterEach(() => {
  dispose?.();
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("attachHoverGlide", () => {
  it("shows without reflow, tracks danger tone, and handles pressed state release/cancel/blur/leave", async () => {
    addRow("a");
    addRow("b", { "data-hover-tone": "danger" });
    attach();
    move("b");
    expect([shown(), y(), plane()!.dataset.tone]).toEqual([true, "40px", "danger"]);
    for (const end of ["pointerup", "pointercancel", "blur", "pointerleave"] as const) {
      pointer("pointerdown", row("b"), 1, 1);
      expect(plane()!.hasAttribute("data-pressed")).toBe(true);
      if (end === "pointerleave") pointer("pointerleave", box, 0, 0);
      else if (end === "blur") window.dispatchEvent(new Event("blur"));
      else window.dispatchEvent(new PointerEvent(end, { pointerType: "mouse" }));
      expect(plane()!.hasAttribute("data-pressed")).toBe(false);
    }
    move("a", 2);
    expect(plane()!.dataset.tone).toBeUndefined();
    row("a").dataset.hoverTone = "danger";
    await flush();
    expect(plane()!.dataset.tone).toBe("danger");
  });

  it("drives warm glides with WAAPI using SPRING_CONTROL (zero overshoot, snappier than SPRING_UI) and survives A -> B -> A retargets", () => {
    addRow("a");
    addRow("b");
    const orig = Element.prototype.animate;
    const calls: { frames: Keyframe[]; duration: number }[] = [];
    Element.prototype.animate = function (frames, options) {
      calls.push({
        frames: frames as Keyframe[],
        duration: Number((options as KeyframeAnimationOptions).duration),
      });
      return { currentTime: 0, onfinish: null, cancel() {} } as unknown as Animation;
    };
    try {
      const handle = attach();
      move("a", 1);
      expect(calls).toHaveLength(0);
      move("b", 2);
      expect(calls).toHaveLength(1);
      const expectedMs = settleMs(SPRING_CONTROL, -40, 0, REST_PX);
      const slowUiMs = settleMs(SPRING_UI, -40, 0, REST_PX);
      expect(must(calls[0]).duration).toBe(expectedMs);
      expect(must(calls[0]).duration).toBeLessThan(slowUiMs);
      const ys = must(calls[0]).frames.map((frame) => {
        const match = /translate3d\([^,]+,\s*([-\d.]+)px,\s*0\)/.exec(String(frame.transform));
        return Number(match?.[1]);
      });
      expect(ys.every((val) => val >= 0 && val <= 40)).toBe(true);
      expect(
        must(calls[0]).frames.every((frame) => !("width" in frame) && !("height" in frame)),
      ).toBe(true);
      expect(() => move("a", 3)).not.toThrow();
      expect([y(), shown()]).toEqual(["0px", true]);
      handle.reset();
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("glides across unequal row heights with pure translate3d clip layers (no width/height or scale keyframes)", () => {
    addRow("a", { "data-h": "30" });
    addRow("b", { "data-h": "56" });
    const orig = Element.prototype.animate;
    const calls: { el: Element; frames: Keyframe[]; duration: number; finish: () => void }[] = [];
    Element.prototype.animate = function (this: Element, frames, options) {
      const anim: {
        currentTime: number;
        onfinish: (() => void) | null;
        oncancel: (() => void) | null;
        cancel: () => void;
      } = {
        currentTime: 0,
        onfinish: null,
        oncancel: null,
        cancel() {},
      };
      const duration = typeof options === "number" ? options : Number(options?.duration ?? 0);
      const list = Array.isArray(frames) ? frames : [];
      calls.push({
        el: this,
        frames: list,
        duration,
        finish: () => anim.onfinish?.(),
      });
      return anim as unknown as Animation;
    };
    try {
      const handle = attach();
      move("a", 1);
      expect(plane()!.style.height).toBe("30px");
      move("b", 2);
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(
          call.frames.every(
            (frame) =>
              !("width" in frame) &&
              !("height" in frame) &&
              !String(frame.transform).includes("scale("),
          ),
        ).toBe(true);
      }
      expect(must(calls[0]).el).toBe(plane());
      expect(must(calls[1]).frames[0]).toEqual({ transform: "translate3d(0, -26px, 0)" });
      expect(must(calls[1]).frames.at(-1)).toEqual({ transform: "translate3d(0, 0px, 0)" });
      expect(plane()!.style.height).toBe("56px");
      must(calls[0]).finish();

      calls.length = 0;
      move("a", 3);
      expect(calls).toHaveLength(2);
      expect(plane()!.style.height).toBe("56px");
      expect(must(calls[1]).frames[0]).toEqual({ transform: "translate3d(0, 0px, 0)" });
      expect(must(calls[1]).frames.at(-1)).toEqual({ transform: "translate3d(0, -26px, 0)" });
      must(calls[0]).finish();
      expect(plane()!.style.height).toBe("30px");
      handle.reset();
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("restores measured plane dimensions when a position-only snap interrupts a shrinking glide", async () => {
    addRow("tall", { "data-h": "56" });
    addRow("short", { "data-h": "30" });
    addRow("other", { "data-h": "30" });
    const orig = Element.prototype.animate;
    Element.prototype.animate = function () {
      return {
        currentTime: 50,
        onfinish: null,
        oncancel: null,
        cancel() {},
      } as unknown as Animation;
    };
    try {
      const handle = attach();
      move("tall", 1);
      expect(plane()!.style.height).toBe("56px");

      move("short", 2);
      expect(plane()!.style.height).toBe("56px");

      const inserted = document.createElement("button");
      inserted.id = "inserted";
      box.prepend(inserted);
      await flush();

      expect(plane()!.style.height).toBe("30px");
      expect(y()).toBe("80px");
      expect(
        [...plane()!.querySelectorAll<HTMLElement>("span")].every((el) => !el.style.transform),
      ).toBe(true);

      move("other", 3);
      expect(plane()!.style.height).toBe("30px");
      handle.reset();
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("keeps warm across grace period, parks after leave fade, and hides on selected/disabled rows", async () => {
    addRow("a");
    addRow("b", { "aria-selected": "true" });
    addRow("c");
    attach();
    move("a");
    move("b", 2);
    expect([shown(), row("b").hasAttribute("data-hover-glide-row")]).toEqual([false, false]);
    move("c", 3);
    pointer("pointerleave", box, 0, 0);
    expect([shown(), y()]).toEqual([false, "80px"]);
    vi.advanceTimersByTime(HOVER_GLIDE_GRACE_MS);
    expect(y()).toBe("80px");
    vi.advanceTimersByTime(HOVER_GLIDE_LEAVE_MS - HOVER_GLIDE_GRACE_MS);
    expect(y()).toBeUndefined();
    move("c", 4);
    row("c").setAttribute("disabled", "");
    await flush();
    expect(shown()).toBe(false);
  });

  it("yields to keyboard until real pointer move, suspends cleanly, and detaches on reduce/dispose/touch", async () => {
    let paused = false;
    addRow("a");
    addRow("b");
    attach({ suspended: () => paused });
    pointer("pointermove", row("a"), 1, 1, "touch");
    expect(plane()).toBeNull();
    move("a", 5);
    key("ArrowDown");
    expect([shown(), instant()]).toEqual([false, true]);
    move("b", 5);
    expect(shown()).toBe(false);
    move("b", 6);
    expect([shown(), y()]).toEqual([true, "40px"]);
    paused = true;
    move("a", 7);
    expect(shown()).toBe(false);
    paused = false;
    move("a", 8);
    expect(shown()).toBe(true);
    row("a").remove();
    await flush();
    expect(shown()).toBe(false);
    media["(prefers-reduced-motion: reduce)"] = true;
    for (const fn of mediaListeners) fn();
    expect([box.hasAttribute("data-hover-glide"), plane()]).toEqual([false, null]);
  });

  it("follows active cursor rows only after pointer movement and clears on leave", async () => {
    addRow("a", { "aria-selected": "true" });
    addRow("b", { "aria-selected": "false" });
    attach({ cursor: '[aria-selected="true"]', isSelected: () => false });
    const activate = (id: string) =>
      box
        .querySelectorAll("button")
        .forEach((el) => el.setAttribute("aria-selected", String(el.id === id)));
    move("b", 1);
    expect(shown()).toBe(false);
    move("b", 2);
    activate("b");
    await flush();
    expect(shown()).toBe(true);
    activate("a");
    await flush();
    expect([shown(), instant()]).toEqual([false, true]);
  });

  it("parks on container scroll, gates pointerover/pointermove during 150ms cooldown, and resumes afterward", () => {
    addRow("a");
    addRow("b");
    const rectSpy = vi.mocked(Element.prototype.getBoundingClientRect);
    const origAnimate = Element.prototype.animate;
    let animateCalls = 0;
    Element.prototype.animate = function () {
      animateCalls++;
      return { currentTime: 0, onfinish: null, cancel() {} } as unknown as Animation;
    };
    try {
      const handle = attach();
      move("a", 1);
      expect(shown()).toBe(true);
      rectSpy.mockClear();
      animateCalls = 0;

      box.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect([shown(), y()]).toEqual([false, undefined]);

      pointer("pointerover", row("b"), 2, 2);
      move("b", 3);
      vi.advanceTimersByTime(HOVER_GLIDE_SCROLL_COOLDOWN_MS - 1);
      pointer("pointerover", row("b"), 4, 4);
      move("b", 5);
      expect([shown(), rectSpy.mock.calls.length, animateCalls]).toEqual([false, 0, 0]);

      vi.advanceTimersByTime(1);
      move("b", 6);
      expect([shown(), y()]).toEqual([true, "40px"]);
      expect(rectSpy).toHaveBeenCalled();

      handle.stop();
    } finally {
      Element.prototype.animate = origAnimate;
    }
  });

  it("gates pointerover/pointermove on unrelated scroll without parking the active row", () => {
    addRow("a");
    addRow("b");
    const sibling = document.createElement("div");
    document.body.append(sibling);
    const rectSpy = vi.mocked(Element.prototype.getBoundingClientRect);
    try {
      attach();
      move("a", 1);
      expect(shown()).toBe(true);
      rectSpy.mockClear();

      sibling.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(shown()).toBe(true);
      move("b", 2);
      expect([shown(), y(), rectSpy.mock.calls.length]).toEqual([true, "0px", 0]);

      vi.advanceTimersByTime(HOVER_GLIDE_SCROLL_COOLDOWN_MS - 1);
      sibling.dispatchEvent(new Event("scroll", { bubbles: false }));
      vi.advanceTimersByTime(1);
      move("b", 3);
      expect([y(), rectSpy.mock.calls.length]).toEqual(["0px", 0]);

      vi.advanceTimersByTime(HOVER_GLIDE_SCROLL_COOLDOWN_MS - 1);
      move("b", 4);
      expect(y()).toBe("40px");
    } finally {
      sibling.remove();
    }
  });

  it("reconciles active cursor row when unrelated scroll cooldown expires", async () => {
    addRow("a", { "aria-selected": "true" });
    addRow("b", { "aria-selected": "false" });
    const unrelated = document.createElement("div");
    document.body.append(unrelated);
    try {
      attach({ cursor: '[aria-selected="true"]', isSelected: () => false });
      move("a", 1);
      move("a", 2);
      expect([shown(), y()]).toEqual([true, "0px"]);

      unrelated.dispatchEvent(new Event("scroll", { bubbles: false }));
      move("b", 3);
      row("a").setAttribute("aria-selected", "false");
      row("b").setAttribute("aria-selected", "true");
      await flush();

      vi.advanceTimersByTime(HOVER_GLIDE_SCROLL_COOLDOWN_MS);
      expect([shown(), y(), box.querySelectorAll("[data-hover-glide-row]").length]).toEqual([
        false,
        undefined,
        0,
      ]);
    } finally {
      unrelated.remove();
    }
  });

  it("skips cooldown timers on idle scroll while still gating hover during the cooldown window", () => {
    addRow("a");
    const unrelated = document.createElement("div");
    document.body.append(unrelated);
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      attach();
      timeoutSpy.mockClear();

      for (let i = 0; i < 10; i++) {
        unrelated.dispatchEvent(new Event("scroll", { bubbles: false }));
      }
      expect(timeoutSpy).not.toHaveBeenCalled();

      pointer("pointerover", row("a"), 1, 1);
      move("a", 2);
      expect(shown()).toBe(false);

      vi.advanceTimersByTime(HOVER_GLIDE_SCROLL_COOLDOWN_MS - 1);
      move("a", 3);
      expect(shown()).toBe(false);

      vi.advanceTimersByTime(1);
      move("a", 4);
      expect([shown(), y()]).toEqual([true, "0px"]);
    } finally {
      unrelated.remove();
    }
  });

  it("tracks row shape and skips no-op resize ticks", () => {
    for (let i = 0; i < 6; i++) addRow(`r${i}`, { class: "row" });
    row("r3").style.borderRadius = "2px";
    const rectSpy = vi.mocked(Element.prototype.getBoundingClientRect);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      const htmlEl = el as HTMLElement;
      const borderRadius =
        htmlEl.style.borderRadius ||
        (htmlEl.previousElementSibling === null
          ? "12px 12px 0px 0px"
          : htmlEl.nextElementSibling === null || htmlEl.nextElementSibling === plane()
            ? "0px 0px 12px 12px"
            : "0px");
      return {
        borderRadius,
        getPropertyValue: (prop: string) => (prop === "corner-shape" ? "squircle" : ""),
      } as CSSStyleDeclaration;
    });

    attach();
    move("r5");
    expect(plane()!.style.borderRadius).toBe("0px 0px 12px 12px");

    move("r0", 10);
    expect(plane()!.style.borderRadius).toBe("12px 12px 0px 0px");
    move("r1", 11);
    expect(plane()!.style.borderRadius).toBe("0px");
    move("r2", 12);
    expect(plane()!.style.borderRadius).toBe("0px");
    move("r3", 13);
    expect(plane()!.style.borderRadius).toBe("2px");
    rectSpy.mockClear();
    const roCb = resized.get(row("r3")) as unknown as (entries?: ResizeObserverEntry[]) => void;
    roCb([
      {
        target: row("r3"),
        borderBoxSize: [{ inlineSize: 200, blockSize: ROW_H }],
      } as unknown as ResizeObserverEntry,
    ]);
    expect(rectSpy).not.toHaveBeenCalled();

    row("r3").setAttribute("data-h", "44");
    roCb([
      {
        target: row("r3"),
        borderBoxSize: [{ inlineSize: 200, blockSize: 44 }],
      } as unknown as ResizeObserverEntry,
    ]);
    expect(plane()!.style.height).toBe("44px");
  });

  it("keeps the pill aligned as the container moves between rows", () => {
    addRow("a", { class: "row" });
    addRow("b", { class: "row" });
    addRow("c", { class: "row" });
    let boxLeft = 50;
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      if (this === box) return new DOMRect(boxLeft, 100, 200, 300);
      const index = [...box.querySelectorAll("button")].indexOf(this as HTMLButtonElement);
      return index < 0
        ? new DOMRect()
        : new DOMRect(boxLeft, 100 + index * (ROW_H + GAP), 200, ROW_H);
    });
    const x = () =>
      /translate3d\(([^,]+), ([^,]+), 0(?:px)?\)/.exec(plane()?.style.transform ?? "")?.[1];

    attach();
    boxLeft = 36;
    move("a", 1);
    expect(x()).toBe("0px");

    boxLeft = 44;
    move("b", 2);
    expect(x()).toBe("0px");

    boxLeft = 50;
    move("c", 3);
    expect(x()).toBe("0px");

    boxLeft = 180;
    move("a", 4);
    expect(x()).toBe("0px");
  });
});
