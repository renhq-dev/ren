import { batch, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHEEN_PROXIMITY_PX, SHEEN_QUERIES } from "../../lib/motion/glassSheen";
import { PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { onTooltipDismiss } from "../../lib/interaction/tooltip";
import { bindThemeColor } from "../../lib/platform/themeColor";
import { must } from "../../test/assert";
import { Dialog } from "./Dialog";
import overlay from "./Overlay.module.css";
import split from "./SplitDialog.module.css";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { FakeAnimatable } from "../../test/waapi";

let container: HTMLDivElement;
let dispose: (() => void) | null = null;
let frames: ReturnType<typeof stubFrames>;
const movePointer = (x: number, y: number) => {
  const e = new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(e, "pointerType", { value: "mouse" });
  window.dispatchEvent(e);
  frames.flush();
};
const mockBox = (el: HTMLElement, left: number, top: number, width: number, height: number) => {
  el.getBoundingClientRect = () => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  });
};

beforeEach(() => {
  frames = stubFrames();
  stubMatchMedia((q) => q === SHEEN_QUERIES.hover);
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Dialog contract", () => {
  const mountSurface = (surface: "split" | "opaque" | "glass", cls: string) => {
    dispose = render(
      () => (
        <Dialog when sheet={false} surface={surface} aria-label={surface} onClose={() => {}}>
          {() => <button type="button">OK</button>}
        </Dialog>
      ),
      container,
    );
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const rim = panel.querySelector<HTMLElement>(`.${cls}`)!;
    expect(rim.tagName).toBe("SPAN");
    expect(rim.getAttribute("aria-hidden")).toBe("true");
    mockBox(panel, 100, 100, 800, 600);
    mockBox(rim, 100, 100, 800, 600);
    return { panel, rim };
  };

  it.each([
    ["split", split.windowRim],
    ["opaque", overlay.modalGlint],
  ] as const)(
    "mounts leaf rim span for %s surface and lights perimeter sheen only near edges",
    (surface, cls) => {
      const { panel, rim } = mountSurface(surface, must(cls, "rim class"));
      movePointer(500, 400);
      expect(rim.style.getPropertyValue("--go")).toBe("");
      movePointer(100 + SHEEN_PROXIMITY_PX - 10, 400);
      expect(rim.style.getPropertyValue("--go")).toBe("1");
      expect(panel.style.getPropertyValue("--go")).toBe("");
      movePointer(500, 400);
      expect(rim.style.getPropertyValue("--go")).toBe("0");
    },
  );

  it("mounts leaf rim span for glass surface and lights only the leaf span", () => {
    const { panel, rim } = mountSurface("glass", must(overlay.dialogRim, "dialogRim"));
    movePointer(100 + SHEEN_PROXIMITY_PX - 10, 400);
    expect(rim.style.getPropertyValue("--go")).toBe("1");
    expect(panel.style.getPropertyValue("--go")).toBe("");
  });

  it("holds Escape while canDismiss is false and closes once it allows", () => {
    const [locked, setLocked] = createSignal(true);
    const onClose = vi.fn();
    dispose = render(
      () => (
        <Dialog when sheet={false} aria-label="Lock" canDismiss={() => !locked()} onClose={onClose}>
          {() => <button type="button">OK</button>}
        </Dialog>
      ),
      container,
    );
    frames.flush();
    const escape = () =>
      document
        .querySelector<HTMLElement>('[role="dialog"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
    escape();
    expect(onClose).not.toHaveBeenCalled();
    setLocked(false);
    escape();
    expect(onClose).toHaveBeenCalledWith("escape");
  });

  it("mounts no rim span on phone sheets", () => {
    const [surface, setSurface] = createSignal<"opaque" | "split">("opaque");
    dispose = render(
      () => (
        <Dialog when sheet surface={surface()} aria-label="Sheet" onClose={() => {}}>
          {() => <button type="button">Done</button>}
        </Dialog>
      ),
      container,
    );
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.querySelector(`.${split.windowRim}`)).toBeNull();
    expect(panel.querySelector(`.${overlay.modalGlint}`)).toBeNull();
    setSurface("split");
    expect(panel.querySelector(`.${split.windowRim}`)).toBeNull();
  });

  it("exits with aria-hidden (never inert), blurs synchronously, dismisses tooltips, blocks Tab re-entry, and unmounts on WAAPI finish", () => {
    const [open, setOpen] = createSignal(true);
    const opener = document.createElement("button");
    Object.defineProperty(opener, "offsetParent", { get: () => document.body });
    document.body.append(opener);
    opener.focus();
    const anims: Array<{
      keyframes: Keyframe[];
      duration?: number;
      onfinish: (() => void) | null;
    }> = [];
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const duration = typeof opts === "number" ? opts : (opts?.duration as number | undefined);
      const rec = {
        keyframes: kf,
        ...(duration !== undefined ? { duration } : {}),
        onfinish: null as (() => void) | null,
      };
      anims.push(rec);
      return {
        currentTime: 0,
        get onfinish() {
          return rec.onfinish;
        },
        set onfinish(fn) {
          rec.onfinish = fn;
        },
        cancel() {
          rec.onfinish = null;
        },
      } as unknown as Animation;
    };
    const tipDismiss = vi.fn();
    const stopTip = onTooltipDismiss(tipDismiss);
    try {
      dispose = render(
        () => (
          <Dialog
            when={open()}
            sheet={false}
            surface="glass"
            promoteExit
            aria-label="QS"
            onClose={() => setOpen(false)}
          >
            {() => (
              <button type="button" data-inner="">
                Item
              </button>
            )}
          </Dialog>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      for (const a of anims) a.onfinish?.();
      const host = document.querySelector<HTMLElement>("[data-dialog-host]")!;
      const inner = host.querySelector<HTMLButtonElement>("[data-inner]")!;
      inner.focus();
      anims.length = 0;
      setOpen(false);
      expect(host.hasAttribute("inert")).toBe(false);
      expect(host.getAttribute("aria-hidden")).toBe("true");
      expect(document.activeElement).toBe(document.body);
      expect(tipDismiss).toHaveBeenCalledOnce();
      expect(
        anims.some(
          (a) =>
            Number(
              /scale\(([\d.]+)\)/.exec(String(a.keyframes.at(-1)?.transform ?? ""))?.[1] ?? 1,
            ) > 1,
        ),
      ).toBe(true);
      opener.focus();
      const fwdTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      opener.dispatchEvent(fwdTab);
      expect(fwdTab.defaultPrevented).toBe(true);
      expect(host.contains(document.activeElement)).toBe(false);
      anims.find((a) => a.onfinish)?.onfinish?.();
      expect(document.querySelector("[data-dialog-host]")).toBeNull();
    } finally {
      stopTip();
      Element.prototype.animate = orig;
    }
  });

  it("drops data-catchable and unmounts on the short fade budget for reduced-motion sheet dismissal while keeping normal-motion sheets catchable", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      stubMatchMedia((q) => q.includes("prefers-reduced-motion"));
      const [reducedOpen, setReducedOpen] = createSignal(true);
      dispose = render(
        () => (
          <Dialog
            when={reducedOpen()}
            sheet
            aria-label="Reduced sheet"
            onClose={() => setReducedOpen(false)}
          >
            {() => <button type="button">Done</button>}
          </Dialog>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      const reducedPanel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(reducedPanel.getAttribute("data-state")).toBe("open");
      setReducedOpen(false);
      expect(reducedPanel.getAttribute("data-exiting")).toBe("true");
      expect(reducedPanel.hasAttribute("data-catchable")).toBe(false);
      vi.advanceTimersByTime(PRESENCE_EXIT_MS - 1);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      dispose();
      dispose = null;

      stubMatchMedia((q) => q === SHEEN_QUERIES.hover);
      const [normalOpen, setNormalOpen] = createSignal(true);
      dispose = render(
        () => (
          <Dialog
            when={normalOpen()}
            sheet
            aria-label="Normal sheet"
            onClose={() => setNormalOpen(false)}
          >
            {() => <button type="button">Done</button>}
          </Dialog>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      const normalPanel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      setNormalOpen(false);
      expect(normalPanel.getAttribute("data-exiting")).toBe("true");
      expect(normalPanel.getAttribute("data-catchable")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("exits reduced-motion desktop dialogs immediately whether WAAPI is available or not", () => {
    stubMatchMedia((q) => q.includes("prefers-reduced-motion"));
    const run = (withWaapi: boolean) => {
      const orig = Element.prototype.animate;
      if (withWaapi) {
        Element.prototype.animate = (() => ({
          currentTime: 0,
          onfinish: null,
          cancel() {},
        })) as unknown as typeof Element.prototype.animate;
      } else {
        Object.defineProperty(Element.prototype, "animate", {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }
      try {
        const [open, setOpen] = createSignal(true);
        dispose = render(
          () => (
            <Dialog when={open()} sheet={false} aria-label="Modal" onClose={() => setOpen(false)}>
              {() => <button type="button">OK</button>}
            </Dialog>
          ),
          container,
        );
        frames.flush();
        frames.flush();
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();
        setOpen(false);
        expect(document.querySelector('[role="dialog"]')).toBeNull();
      } finally {
        dispose?.();
        dispose = null;
        Element.prototype.animate = orig;
      }
    };
    run(false);
    run(true);
  });

  it("mounts immediately and exits in 0ms without WAAPI when motion=none on modals and sheets, restoring focus cleanly", () => {
    const animateSpy = vi.fn(() => ({
      currentTime: 0,
      onfinish: null,
      cancel() {},
    }));
    const orig = Element.prototype.animate;
    Element.prototype.animate = animateSpy as unknown as typeof Element.prototype.animate;
    try {
      const opener = document.createElement("button");
      Object.defineProperty(opener, "offsetParent", { get: () => document.body });
      document.body.append(opener);

      for (const sheet of [false, true]) {
        opener.focus();
        animateSpy.mockClear();
        const [open, setOpen] = createSignal(true);
        dispose = render(
          () => (
            <Dialog
              when={open()}
              sheet={sheet}
              motion="none"
              aria-label={sheet ? "Instant sheet" : "Instant modal"}
              onClose={() => setOpen(false)}
            >
              {() => <button type="button">OK</button>}
            </Dialog>
          ),
          container,
        );
        const host = document.querySelector<HTMLElement>("[data-dialog-host]")!;
        const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(host.getAttribute("data-motion")).toBe("none");
        expect(panel.getAttribute("data-motion")).toBe("none");
        expect(panel.getAttribute("data-state")).toBe("open");
        expect(animateSpy).not.toHaveBeenCalled();

        frames.flush();
        expect(panel.contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(opener);

        setOpen(false);
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(animateSpy).not.toHaveBeenCalled();
        frames.flush();
        expect(document.activeElement).toBe(opener);

        dispose();
        dispose = null;
      }
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("uses fast launched overlay springs (<250ms open, <170ms exit) on pointer desktop dialogs, drives split pseudo-layers, and preserves velocity on reversal", () => {
    const anims = new FakeAnimatable();
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      return anims.animate(kf, options) as unknown as Animation;
    };
    try {
      const [open, setOpen] = createSignal(true);
      dispose = render(
        () => (
          <Dialog
            when={open()}
            sheet={false}
            surface="split"
            aria-label="Pointer modal"
            onClose={() => setOpen(false)}
          >
            {() => <button type="button">OK</button>}
          </Dialog>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      const enterDur = Number(anims.last()!.options.duration);
      expect(enterDur).toBeGreaterThanOrEqual(210);
      expect(enterDur).toBeLessThan(250);
      expect(anims.animations.map((a) => a.options.pseudoElement).filter(Boolean)).toEqual([
        "::before",
        "::after",
      ]);
      for (const a of Array.from(anims.running)) a.finish();

      anims.animations.length = 0;
      setOpen(false);
      const exitAnims = Array.from(anims.running);
      const exitDur = Number(must(exitAnims[0], "exit anim").options.duration);
      expect(exitDur).toBeGreaterThanOrEqual(145);
      expect(exitDur).toBeLessThan(170);
      expect(exitDur).toBeLessThan(enterDur);

      for (const a of exitAnims) a.seek(40);
      anims.animations.length = 0;
      setOpen(true);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      expect(exitAnims.every((a) => a.cancelled)).toBe(true);
      const reopenScrim = must(anims.animations[0], "reopen scrim anim");
      const scrimFrames = reopenScrim.keyframes.map((frame) => Number(frame.opacity));
      expect(scrimFrames[0]).toBeGreaterThan(0.1);
      expect(scrimFrames[0]).toBeLessThan(0.5);
      expect(scrimFrames[1]).toBeLessThan(must(scrimFrames[0], "scrim frame 0"));
      expect(scrimFrames.at(-1)).toBe(1);
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("waits until a pointer sheet launches before moving focus inside", () => {
    dispose = render(
      () => (
        <Dialog when sheet aria-label="Sheet" onClose={() => {}}>
          {() => <button type="button">OK</button>}
        </Dialog>
      ),
      container,
    );
    const panel = document.querySelector('[role="dialog"]');
    frames.flush();
    expect(document.activeElement).not.toBe(panel);
    frames.flush();
    frames.flush();
    expect(document.activeElement).toBe(panel);
  });

  it("hides sheet content without inert during exit while preserving drag-handle catch-and-reverse", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const anims = new FakeAnimatable();
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      return anims.animate(kf, options) as unknown as Animation;
    };
    const pointer = (target: EventTarget, type: string, x: number, y: number, pointerId = 1) => {
      vi.advanceTimersByTime(16);
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
      Object.defineProperty(e, "pointerId", { value: pointerId });
      Object.defineProperty(e, "isPrimary", { value: true });
      Object.defineProperty(e, "pointerType", { value: "touch" });
      target.dispatchEvent(e);
    };
    try {
      const [open, setOpen] = createSignal(true);
      const onBodyClick = vi.fn();
      let handleEl: HTMLDivElement | undefined;
      dispose = render(
        () => (
          <Dialog
            when={open()}
            sheet
            dragHandle={() => handleEl}
            aria-label="Terminals"
            onClose={() => setOpen(false)}
          >
            {() => (
              <>
                <div
                  ref={(el) => {
                    handleEl = el;
                  }}
                  data-handle=""
                >
                  Terminals
                </div>
                <button type="button" data-body-btn="" onClick={onBodyClick}>
                  New terminal
                </button>
              </>
            )}
          </Dialog>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      await Promise.resolve();
      for (const a of Array.from(anims.running)) a.finish();

      const host = document.querySelector<HTMLElement>("[data-dialog-host]")!;
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const content = panel.querySelector<HTMLElement>(`.${overlay.content}`)!;
      const grabber = panel.querySelector<HTMLElement>(`.${overlay.grabber}`)!;
      const bodyBtn = panel.querySelector<HTMLButtonElement>("[data-body-btn]")!;
      Object.defineProperty(panel, "offsetHeight", { value: 400, configurable: true });
      mockBox(grabber, 0, 180, 390, 20);
      mockBox(handleEl!, 0, 200, 390, 44);
      mockBox(bodyBtn, 20, 300, 140, 44);

      expect(content.hasAttribute("aria-hidden")).toBe(false);
      bodyBtn.click();
      expect(onBodyClick).toHaveBeenCalledTimes(1);

      bodyBtn.focus();
      pointer(handleEl!, "pointerdown", 60, 220, 1);
      pointer(window, "pointermove", 60, 320, 1);
      pointer(window, "pointermove", 60, 440, 1);
      pointer(window, "pointerup", 60, 440, 1);
      expect(panel.getAttribute("data-catchable")).toBe("true");
      expect(content.getAttribute("aria-hidden")).toBe("true");
      expect(content.hasAttribute("inert")).toBe(false);
      expect(document.activeElement).toBe(panel);
      for (const shiftKey of [false, true]) {
        const tab = new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey,
          bubbles: true,
          cancelable: true,
        });
        panel.dispatchEvent(tab);
        expect(tab.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(panel);
      }
      expect(content.contains(grabber)).toBe(false);
      expect(bodyBtn.closest('[aria-hidden="true"]')).toBe(content);

      pointer(panel, "pointerdown", 60, 220, 2);
      expect(panel.getAttribute("data-swiping")).toBe("true");
      expect(content.hasAttribute("aria-hidden")).toBe(false);
      expect(panel.getAttribute("data-state")).toBe("open");
      pointer(window, "pointermove", 60, 200, 2);
      pointer(window, "pointerup", 60, 200, 2);
      for (const a of Array.from(anims.running)) a.finish();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      expect(content.hasAttribute("aria-hidden")).toBe(false);

      setOpen(false);
      await Promise.resolve();
      expect(host.hasAttribute("inert")).toBe(false);
      expect(panel.getAttribute("data-exiting")).toBe("true");
      expect(panel.getAttribute("data-catchable")).toBe("true");
      expect(content.getAttribute("aria-hidden")).toBe("true");
      expect(content.hasAttribute("inert")).toBe(false);
      expect(anims.running.size).toBeGreaterThan(0);

      pointer(panel, "pointerdown", 60, 320, 3);
      expect(panel.hasAttribute("data-swiping")).toBe(false);
      pointer(window, "pointerup", 60, 320, 3);

      pointer(panel, "pointerdown", 60, 220, 4);
      expect(panel.getAttribute("data-swiping")).toBe("true");
      expect(content.getAttribute("aria-hidden")).toBe("true");
      expect(content.hasAttribute("inert")).toBe(false);
      pointer(window, "pointerup", 60, 220, 4);
      for (const a of Array.from(anims.running)) a.finish();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      Element.prototype.animate = orig;
      vi.useRealTimers();
    }
  });

  it("keeps touch swipe-to-dismiss working on phone sheets with motion=none", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const anims = new FakeAnimatable();
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      return anims.animate(kf, options) as unknown as Animation;
    };
    const pointer = (target: EventTarget, type: string, x: number, y: number, pointerId = 1) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
      Object.defineProperty(e, "pointerId", { value: pointerId });
      Object.defineProperty(e, "isPrimary", { value: true });
      Object.defineProperty(e, "pointerType", { value: "touch" });
      target.dispatchEvent(e);
    };
    try {
      const [open, setOpen] = createSignal(true);
      const onClose = vi.fn(() => setOpen(false));
      dispose = render(
        () => (
          <Dialog
            when={open()}
            sheet
            motion="none"
            aria-label="Instant swipe sheet"
            onClose={onClose}
          >
            {() => <button type="button">Done</button>}
          </Dialog>
        ),
        container,
      );
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      Object.defineProperty(panel, "offsetHeight", { value: 400, configurable: true });
      expect(panel.getAttribute("data-state")).toBe("open");
      expect(anims.animations).toHaveLength(0);

      pointer(panel, "pointerdown", 60, 100, 1);
      pointer(window, "pointermove", 60, 240, 1);
      pointer(window, "pointermove", 60, 380, 1);
      pointer(window, "pointerup", 60, 380, 1);
      expect(panel.getAttribute("data-catchable")).toBe("true");
      vi.runAllTimers();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      Element.prototype.animate = orig;
      vi.useRealTimers();
    }
  });

  it("keeps one steady base backdrop across batched and consecutive synchronous replacements, including motion=none to animated", async () => {
    const anims = new FakeAnimatable();
    const animTargets = new Map<object, Element>();
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (
      this: Element,
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      const anim = anims.animate(kf, options);
      animTargets.set(anim, this);
      return anim as unknown as Animation;
    };
    try {
      const [first, setFirst] = createSignal(true);
      const [second, setSecond] = createSignal(false);
      const [third, setThird] = createSignal(false);
      dispose = render(
        () => (
          <>
            <Dialog
              when={second()}
              sheet={false}
              aria-label="Second"
              onClose={() => setSecond(false)}
            >
              {() => <button type="button">Second</button>}
            </Dialog>
            <Dialog when={first()} sheet={false} aria-label="First" onClose={() => setFirst(false)}>
              {() => <button type="button">First</button>}
            </Dialog>
            <Dialog
              when={third()}
              sheet={false}
              motion="none"
              aria-label="Third"
              onClose={() => setThird(false)}
            >
              {() => <button type="button">Third</button>}
            </Dialog>
          </>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      for (const a of Array.from(anims.running)) a.finish();

      const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
      expect(backdrop).not.toBeNull();
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(document.querySelectorAll("[data-dialog-backdrop]")).toHaveLength(1);
      expect(document.querySelectorAll(`[data-dialog-host] > .${overlay.scrim}`)).toHaveLength(0);

      anims.animations.length = 0;
      batch(() => {
        setFirst(false);
        setSecond(true);
      });
      await Promise.resolve();
      expect(document.querySelectorAll("[data-dialog-backdrop]")).toHaveLength(1);
      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(document.querySelectorAll(`[data-dialog-host] > .${overlay.scrim}`)).toHaveLength(0);
      expect(anims.animations.some((a) => animTargets.get(a) === backdrop)).toBe(false);

      frames.flush();
      frames.flush();
      expect(anims.animations.some((a) => animTargets.get(a) === backdrop)).toBe(false);
      for (const a of Array.from(anims.running)) a.finish();

      anims.animations.length = 0;
      batch(() => setSecond(false));
      setThird(true);
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(Array.from(anims.running).some((a) => animTargets.get(a) === backdrop)).toBe(false);
      for (const a of Array.from(anims.running)) a.finish();

      anims.animations.length = 0;
      batch(() => setThird(false));
      setFirst(true);
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(backdrop.hasAttribute("data-passive")).toBe(false);
      frames.flush();
      frames.flush();
      expect(anims.animations.some((a) => animTargets.get(a) === backdrop)).toBe(false);
      for (const a of Array.from(anims.running)) a.finish();

      setFirst(false);
      for (const a of Array.from(anims.running)) a.finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
      expect(document.querySelector("[data-dialog-host]")).toBeNull();
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("preserves backdrop continuity across a microtask between close and open and blocks stale pointerdown from dismissing replacement", async () => {
    const anims = new FakeAnimatable();
    const animTargets = new Map<object, Element>();
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (
      this: Element,
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      const anim = anims.animate(kf, options);
      animTargets.set(anim, this);
      return anim as unknown as Animation;
    };
    try {
      const [aOpen, setAOpen] = createSignal(true);
      const [bOpen, setBOpen] = createSignal(false);
      const onCloseA = vi.fn(() => setAOpen(false));
      const onCloseB = vi.fn(() => setBOpen(false));
      dispose = render(
        () => (
          <>
            <Dialog when={aOpen()} sheet={false} motion="none" aria-label="A" onClose={onCloseA}>
              {() => <button type="button">A</button>}
            </Dialog>
            <Dialog when={bOpen()} sheet={false} aria-label="B" onClose={onCloseB}>
              {() => <button type="button">B</button>}
            </Dialog>
          </>
        ),
        container,
      );
      const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
      backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

      setAOpen(false);
      await Promise.resolve();
      setBOpen(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(anims.animations.some((a) => animTargets.get(a) === backdrop)).toBe(false);

      backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(onCloseB).not.toHaveBeenCalled();

      frames.flush();
      frames.flush();
      for (const a of Array.from(anims.running)) a.finish();

      anims.animations.length = 0;
      setBOpen(false);
      await Promise.resolve();
      setAOpen(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(Array.from(anims.running).some((a) => animTargets.get(a) === backdrop)).toBe(false);

      setAOpen(false);
      for (const a of Array.from(anims.running)) a.finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("enters immediately under reduced motion on desktop and preserves backdrop continuity across replacements", async () => {
    stubMatchMedia((q) => q.includes("prefers-reduced-motion"));
    const [aOpen, setAOpen] = createSignal(true);
    const [bOpen, setBOpen] = createSignal(false);
    dispose = render(
      () => (
        <>
          <Dialog when={aOpen()} sheet={false} aria-label="A" onClose={() => setAOpen(false)}>
            {() => <button type="button">A</button>}
          </Dialog>
          <Dialog when={bOpen()} sheet={false} aria-label="B" onClose={() => setBOpen(false)}>
            {() => <button type="button">B</button>}
          </Dialog>
        </>
      ),
      container,
    );
    const panelA = document.querySelector<HTMLElement>('[role="dialog"][aria-label="A"]')!;
    const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
    expect(panelA.getAttribute("data-state")).toBe("open");
    expect(backdrop.getAttribute("data-state")).toBe("open");

    batch(() => setAOpen(false));
    setBOpen(true);
    await Promise.resolve();
    const panelB = document.querySelector<HTMLElement>('[role="dialog"][aria-label="B"]')!;
    expect(panelB.getAttribute("data-state")).toBe("open");
    expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
    expect(backdrop.getAttribute("data-state")).toBe("open");

    setBOpen(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
  });

  it("sets base backdrop data-state to closed during reduced-motion sheet swipe dismissal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    stubMatchMedia((q) => q.includes("prefers-reduced-motion"));
    const pointer = (target: EventTarget, type: string, x: number, y: number, pointerId = 1) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
      Object.defineProperty(e, "pointerId", { value: pointerId });
      Object.defineProperty(e, "isPrimary", { value: true });
      Object.defineProperty(e, "pointerType", { value: "touch" });
      target.dispatchEvent(e);
    };
    try {
      const [open, setOpen] = createSignal(true);
      dispose = render(
        () => (
          <Dialog when={open()} sheet aria-label="Reduced swipe" onClose={() => setOpen(false)}>
            {() => <button type="button">Done</button>}
          </Dialog>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
      Object.defineProperty(panel, "offsetHeight", { value: 400, configurable: true });
      expect(backdrop.getAttribute("data-state")).toBe("open");

      pointer(panel, "pointerdown", 60, 100, 1);
      pointer(window, "pointermove", 60, 260, 1);
      pointer(window, "pointermove", 60, 340, 1);
      frames.flush();
      pointer(window, "pointerup", 60, 340, 1);

      expect(backdrop.getAttribute("data-state")).toBe("closed");
      expect(backdrop.getAttribute("data-active")).toBe("true");

      vi.runAllTimers();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reverses shared base backdrop smoothly on mid-exit replacement without mounting a second backdrop", async () => {
    const anims = new FakeAnimatable();
    const animTargets = new Map<object, Element>();
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (
      this: Element,
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      const anim = anims.animate(kf, options);
      animTargets.set(anim, this);
      return anim as unknown as Animation;
    };
    try {
      const [aOpen, setAOpen] = createSignal(true);
      const [bOpen, setBOpen] = createSignal(false);
      dispose = render(
        () => (
          <>
            <Dialog when={aOpen()} sheet={false} aria-label="A" onClose={() => setAOpen(false)}>
              {() => <button type="button">A</button>}
            </Dialog>
            <Dialog when={bOpen()} sheet={false} aria-label="B" onClose={() => setBOpen(false)}>
              {() => <button type="button">B</button>}
            </Dialog>
          </>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      for (const a of Array.from(anims.running)) a.finish();
      const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;

      anims.animations.length = 0;
      setAOpen(false);
      await Promise.resolve();
      const exitAnims = Array.from(anims.running);
      for (const a of exitAnims) a.seek(40);

      anims.animations.length = 0;
      setBOpen(true);
      expect(document.querySelectorAll("[data-dialog-backdrop]")).toHaveLength(1);
      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      const backdropReversal = anims.animations.find((a) => animTargets.get(a) === backdrop)!;
      const opacities = backdropReversal.keyframes.map((frame) => Number(frame.opacity));
      expect(opacities[0]).toBeGreaterThan(0.1);
      expect(opacities[0]).toBeLessThan(0.5);
      expect(opacities[1]).toBeLessThan(must(opacities[0], "opacity 0"));
      expect(opacities.at(-1)).toBe(1);
      for (const a of Array.from(anims.running)) a.finish();

      setBOpen(false);
      for (const a of Array.from(anims.running)) a.finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it("dims the lower modal with an inter-layer scrim when stacked, routes clicks to the top modal, and restores base ownership on close", async () => {
    const [lowerOpen, setLowerOpen] = createSignal(true);
    const [upperOpen, setUpperOpen] = createSignal(false);
    const closeLower = vi.fn(() => setLowerOpen(false));
    const closeUpper = vi.fn(() => setUpperOpen(false));
    dispose = render(
      () => (
        <>
          <Dialog
            when={lowerOpen()}
            sheet={false}
            motion="none"
            aria-label="Lower"
            onClose={closeLower}
          >
            {() => <button type="button">Lower</button>}
          </Dialog>
          <Dialog
            when={upperOpen()}
            sheet={false}
            motion="none"
            aria-label="Upper"
            onClose={closeUpper}
          >
            {() => <button type="button">Upper</button>}
          </Dialog>
        </>
      ),
      container,
    );
    const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
    const lowerHost = document.querySelector<HTMLElement>("[data-dialog-host]")!;
    expect(lowerHost.querySelector(`.${overlay.scrim}`)).toBeNull();

    setUpperOpen(true);
    const hosts = document.querySelectorAll<HTMLElement>("[data-dialog-host]");
    expect(hosts).toHaveLength(2);
    const firstHost = must(hosts[0], "first host");
    const secondHost = must(hosts[1], "second host");
    expect(firstHost.inert).toBe(true);
    expect(firstHost.querySelector(`.${overlay.scrim}`)).toBeNull();
    const upperScrim = secondHost.querySelector<HTMLElement>(`.${overlay.scrim}`)!;
    expect(upperScrim).not.toBeNull();
    expect(secondHost.getAttribute("data-stacked")).toBe("true");

    backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(closeLower).not.toHaveBeenCalled();

    upperScrim.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    upperScrim.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(closeUpper).toHaveBeenCalledTimes(1);
    expect(closeLower).not.toHaveBeenCalled();
    expect(firstHost.inert).toBe(false);
    expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
    expect(backdrop.getAttribute("data-state")).toBe("open");

    backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(closeLower).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
  });

  it("keeps shared base backdrop and phone theme-color continuous across phone sheet swaps", async () => {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "theme-color");
    document.head.append(meta);
    const themeHistory: string[] = [];
    const origSetAttr = meta.setAttribute.bind(meta);
    meta.setAttribute = (name: string, value: string) => {
      if (name === "content") themeHistory.push(value);
      origSetAttr(name, value);
    };
    const unbindTheme = bindThemeColor(document, {
      matchMedia: () => ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });

    const anims = new FakeAnimatable();
    const animTargets = new Map<object, Element>();
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function (
      this: Element,
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      const anim = anims.animate(kf, options);
      animTargets.set(anim, this);
      return anim as unknown as Animation;
    };

    try {
      const [sheetA, setSheetA] = createSignal(true);
      const [sheetB, setSheetB] = createSignal(false);
      dispose = render(
        () => (
          <>
            <Dialog when={sheetA()} sheet aria-label="Sheet A" onClose={() => setSheetA(false)}>
              {() => <button type="button">A</button>}
            </Dialog>
            <Dialog when={sheetB()} sheet aria-label="Sheet B" onClose={() => setSheetB(false)}>
              {() => <button type="button">B</button>}
            </Dialog>
          </>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      await Promise.resolve();
      for (const a of Array.from(anims.running)) a.finish();

      const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
      expect(meta.getAttribute("content")).toBe("#0b0d10");

      themeHistory.length = 0;
      anims.animations.length = 0;
      batch(() => {
        setSheetA(false);
        setSheetB(true);
      });
      await Promise.resolve();
      frames.flush();
      frames.flush();
      await Promise.resolve();

      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(anims.animations.some((a) => animTargets.get(a) === backdrop)).toBe(false);
      expect(themeHistory.includes("#161a20")).toBe(false);
      expect(meta.getAttribute("content")).toBe("#0b0d10");

      for (const a of Array.from(anims.running)) a.finish();
      setSheetB(false);
      await Promise.resolve();
      const sheetExitAnims = Array.from(anims.running);
      expect(sheetExitAnims.some((a) => animTargets.get(a) === backdrop)).toBe(true);
      for (const a of sheetExitAnims) a.seek(60);

      anims.animations.length = 0;
      setSheetA(true);
      await Promise.resolve();
      expect(document.querySelectorAll("[data-dialog-backdrop]")).toHaveLength(1);
      expect(document.querySelector("[data-dialog-backdrop]")).toBe(backdrop);
      const sheetReversal = anims.animations.find((a) => animTargets.get(a) === backdrop)!;
      expect(sheetReversal).toBeDefined();
      const revFrames = sheetReversal.keyframes.map((frame) => Number(frame.opacity));
      expect(revFrames[0]).toBeGreaterThan(0);
      expect(revFrames[0]).toBeLessThan(1);
      expect(revFrames.at(-1)).toBe(1);
      expect(meta.getAttribute("content")).toBe("#0b0d10");

      frames.flush();
      frames.flush();
      await Promise.resolve();
      for (const a of Array.from(anims.running)) a.finish();

      setSheetA(false);
      await Promise.resolve();
      for (const a of Array.from(anims.running)) a.finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
      expect(meta.getAttribute("content")).toBe("#161a20");
    } finally {
      Element.prototype.animate = origAnimate;
      unbindTheme();
      meta.remove();
    }
  });

  it("starts backdrop fade from live opacity when interrupting an incoming replacement phone sheet", async () => {
    const anims = new FakeAnimatable();
    const animTargets = new Map<object, Element>();
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function (
      this: Element,
      kf: Keyframe[],
      opts?: KeyframeAnimationOptions | number,
    ) {
      const options = typeof opts === "number" ? { duration: opts } : (opts ?? {});
      const anim = anims.animate(kf, options);
      animTargets.set(anim, this);
      return anim as unknown as Animation;
    };
    try {
      const [sheetA, setSheetA] = createSignal(true);
      const [sheetB, setSheetB] = createSignal(false);
      dispose = render(
        () => (
          <>
            <Dialog
              when={sheetA()}
              sheet
              motion="none"
              aria-label="Instant A"
              onClose={() => setSheetA(false)}
            >
              {() => <button type="button">A</button>}
            </Dialog>
            <Dialog when={sheetB()} sheet aria-label="Animated B" onClose={() => setSheetB(false)}>
              {() => <button type="button">B</button>}
            </Dialog>
          </>
        ),
        container,
      );
      const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
      expect(backdrop.getAttribute("data-state")).toBe("open");

      batch(() => {
        setSheetA(false);
        setSheetB(true);
      });
      frames.flush();
      frames.flush();
      const panelB = document.querySelector<HTMLElement>(
        '[role="dialog"][aria-label="Animated B"]',
      )!;
      Object.defineProperty(panelB, "offsetHeight", { value: 400, configurable: true });
      await Promise.resolve();

      const enterPanelAnim = Array.from(anims.running).find((a) => animTargets.get(a) === panelB)!;
      expect(enterPanelAnim).toBeDefined();
      expect(Array.from(anims.running).some((a) => animTargets.get(a) === backdrop)).toBe(false);
      enterPanelAnim.seek(64);

      anims.animations.length = 0;
      setSheetB(false);
      await Promise.resolve();

      const exitBackdropAnim = anims.animations.find((a) => animTargets.get(a) === backdrop)!;
      expect(exitBackdropAnim).toBeDefined();
      const firstOpacity = Number(exitBackdropAnim.keyframes[0]?.opacity);
      const lastOpacity = Number(exitBackdropAnim.keyframes.at(-1)?.opacity);
      expect(firstOpacity).toBeGreaterThanOrEqual(0.95);
      expect(lastOpacity).toBeLessThanOrEqual(0.05);

      for (const a of Array.from(anims.running)) a.finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();

      let now = 1000;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        const pointer = (
          target: EventTarget,
          type: string,
          x: number,
          y: number,
          pointerId = 1,
        ) => {
          const e = new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
          });
          Object.defineProperty(e, "pointerId", { value: pointerId });
          Object.defineProperty(e, "isPrimary", { value: true });
          Object.defineProperty(e, "pointerType", { value: "touch" });
          target.dispatchEvent(e);
        };
        setSheetA(true);
        batch(() => {
          setSheetA(false);
          setSheetB(true);
        });
        frames.flush();
        frames.flush();
        const panelB2 = document.querySelector<HTMLElement>(
          '[role="dialog"][aria-label="Animated B"]',
        )!;
        const backdrop2 = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;
        Object.defineProperty(panelB2, "offsetHeight", { value: 400, configurable: true });
        await Promise.resolve();
        const enterAnim2 = Array.from(anims.running).find((a) => animTargets.get(a) === panelB2)!;
        enterAnim2.seek(100);

        pointer(panelB2, "pointerdown", 60, 200, 7);
        now += 16;
        pointer(window, "pointermove", 60, 224, 7);
        frames.flush();
        expect(Number(backdrop2.style.opacity)).toBeGreaterThanOrEqual(0.85);
        now += 48;
        pointer(window, "pointermove", 60, 340, 7);
        frames.flush();
        now += 16;
        pointer(window, "pointerup", 60, 340, 7);

        const dismissAnims = Array.from(anims.running);
        for (const a of dismissAnims) a.seek(40);

        now += 40;
        pointer(panelB2, "pointerdown", 60, 340, 8);
        const caughtOpacity = Number(backdrop2.style.opacity);
        expect(caughtOpacity).toBeGreaterThan(0);
        expect(caughtOpacity).toBeLessThan(0.95);
        now += 32;
        pointer(window, "pointermove", 60, 120, 8);
        frames.flush();
        const midOpacity = Number(backdrop2.style.opacity);
        expect(midOpacity).toBeGreaterThan(caughtOpacity + 0.1);
        now += 32;
        pointer(window, "pointermove", 60, -40, 8);
        frames.flush();
        expect(Number(backdrop2.style.opacity)).toBeGreaterThanOrEqual(0.99);
        now += 16;
        pointer(window, "pointerup", 60, -40, 8);
        for (const a of Array.from(anims.running)) a.finish();

        setSheetB(false);
        await Promise.resolve();
        for (const a of Array.from(anims.running)) a.finish();
        await Promise.resolve();
        await Promise.resolve();
        expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
      } finally {
        nowSpy.mockRestore();
      }
    } finally {
      Element.prototype.animate = origAnimate;
    }
  });
});
