import { flush, createSignal, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHEEN_PROXIMITY_PX, SHEEN_QUERIES } from "../../lib/motion/glassSheen";
import { PRESENCE_EXIT_MS, SHEET_EXIT_MS } from "../../lib/motion/presence";
import { onTooltipDismiss } from "../../lib/interaction/tooltip";
import { bindThemeColor } from "../../lib/platform/themeColor";
import { must } from "../../test/assert";
import { Dialog } from "./Dialog";
import { DialogBackdrop } from "./DialogBackdrop";
import { Popover } from "./Popover";
import { SplitDialog } from "./SplitDialog";
import backdropStyles from "./DialogBackdrop.module.css";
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
      () =>
        surface === "split" ? (
          <SplitDialog when sheet={false} split aria-label={surface} onClose={() => {}}>
            {() => <button type="button">OK</button>}
          </SplitDialog>
        ) : (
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
      const spot = rim.querySelector<HTMLElement>("[data-sheen-spot]")!;
      expect(spot).not.toBeNull();
      movePointer(500, 400);
      expect(spot.style.getPropertyValue("opacity")).toBe("");
      movePointer(100 + SHEEN_PROXIMITY_PX - 10, 400);
      expect(spot.style.getPropertyValue("opacity")).toBe("1");
      expect(spot.style.getPropertyValue("transform")).toMatch(
        new RegExp(`^translate3d\\(${SHEEN_PROXIMITY_PX - 10}px, 300px, 0(?:px)?\\)$`),
      );
      expect(rim.style.getPropertyValue("--go")).toBe("");
      expect(panel.style.getPropertyValue("--go")).toBe("");
      movePointer(500, 400);
      expect(spot.style.getPropertyValue("opacity")).toBe("0");
    },
  );

  it("mounts leaf rim span for glass surface and lights only the leaf span", () => {
    const { panel, rim } = mountSurface("glass", must(overlay.dialogRim, "dialogRim"));
    const spot = rim.querySelector<HTMLElement>("[data-sheen-spot]")!;
    expect(spot).not.toBeNull();
    movePointer(100 + SHEEN_PROXIMITY_PX - 10, 400);
    expect(spot.style.getPropertyValue("opacity")).toBe("1");
    expect(rim.style.getPropertyValue("--go")).toBe("");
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
    flush();
    escape();
    expect(onClose).toHaveBeenCalledWith("escape");
  });

  it("mounts no rim span on phone sheets", () => {
    const [useSplit, setUseSplit] = createSignal(false);
    dispose = render(
      () => (
        <SplitDialog when sheet split={useSplit()} aria-label="Sheet" onClose={() => {}}>
          {() => <button type="button">Done</button>}
        </SplitDialog>
      ),
      container,
    );
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.querySelector(`.${split.windowRim}`)).toBeNull();
    expect(panel.querySelector(`.${overlay.modalGlint}`)).toBeNull();
    setUseSplit(true);
    flush();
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
      flush();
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
      flush();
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
      flush();
      expect(reducedPanel.getAttribute("data-exiting")).toBe("true");
      expect(reducedPanel.hasAttribute("data-catchable")).toBe(false);
      vi.advanceTimersByTime(PRESENCE_EXIT_MS - 1);
      flush();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      vi.advanceTimersByTime(1);
      flush();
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
      flush();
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
        flush();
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
        flush();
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
          <SplitDialog
            when={open()}
            sheet={false}
            split
            aria-label="Pointer modal"
            onClose={() => setOpen(false)}
          >
            {() => <button type="button">OK</button>}
          </SplitDialog>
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
      flush();
      const exitAnims = Array.from(anims.running);
      const exitDur = Number(must(exitAnims[0], "exit anim").options.duration);
      expect(exitDur).toBeGreaterThanOrEqual(145);
      expect(exitDur).toBeLessThan(170);
      expect(exitDur).toBeLessThan(enterDur);

      for (const a of exitAnims) a.seek(40);
      anims.animations.length = 0;
      setOpen(true);
      flush();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      expect(exitAnims.every((a) => a.cancelled)).toBe(true);
      const reopened = must(
        anims.animations.find((anim) => anim.keyframes[0]?.opacity !== undefined),
        "reopen layer",
      );
      const opacityFrames = reopened.keyframes.map((frame) => Number(frame.opacity));
      expect(opacityFrames[0]).toBeGreaterThan(0.1);
      expect(opacityFrames[0]).toBeLessThan(0.5);
      expect(opacityFrames[1]).toBeLessThan(must(opacityFrames[0], "scrim frame 0"));
      expect(opacityFrames.at(-1)).toBe(1);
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
      flush();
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
      flush();
      pointer(window, "pointermove", 60, 320, 1);
      flush();
      pointer(window, "pointermove", 60, 440, 1);
      flush();
      pointer(window, "pointerup", 60, 440, 1);
      flush();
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
      flush();
      expect(panel.getAttribute("data-swiping")).toBe("true");
      expect(content.hasAttribute("aria-hidden")).toBe(false);
      expect(panel.getAttribute("data-state")).toBe("open");
      pointer(window, "pointermove", 60, 200, 2);
      flush();
      pointer(window, "pointerup", 60, 200, 2);
      flush();
      for (const a of Array.from(anims.running)) a.finish();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      expect(content.hasAttribute("aria-hidden")).toBe(false);

      setOpen(false);
      flush();
      await Promise.resolve();
      expect(host.hasAttribute("inert")).toBe(false);
      expect(panel.getAttribute("data-exiting")).toBe("true");
      expect(panel.getAttribute("data-catchable")).toBe("true");
      expect(content.getAttribute("aria-hidden")).toBe("true");
      expect(content.hasAttribute("inert")).toBe(false);
      expect(anims.running.size).toBeGreaterThan(0);

      pointer(panel, "pointerdown", 60, 320, 3);
      flush();
      expect(panel.hasAttribute("data-swiping")).toBe(false);
      pointer(window, "pointerup", 60, 320, 3);
      flush();

      pointer(panel, "pointerdown", 60, 220, 4);
      flush();
      expect(panel.getAttribute("data-swiping")).toBe("true");
      expect(content.getAttribute("aria-hidden")).toBe("true");
      expect(content.hasAttribute("inert")).toBe(false);
      pointer(window, "pointerup", 60, 220, 4);
      flush();
      for (const a of Array.from(anims.running)) a.finish();
      flush();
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
      flush();
      pointer(window, "pointermove", 60, 240, 1);
      flush();
      pointer(window, "pointermove", 60, 380, 1);
      flush();
      pointer(window, "pointerup", 60, 380, 1);
      flush();
      expect(panel.getAttribute("data-catchable")).toBe("true");
      vi.runAllTimers();
      flush();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      Element.prototype.animate = orig;
      vi.useRealTimers();
    }
  });

  it("keeps one backdrop through replacements and stacking, dismissing only the current unlocked owner", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const [first, setFirst] = createSignal(true);
    const [second, setSecond] = createSignal(false);
    const [locked, setLocked] = createSignal(true);
    const scrim = () => document.querySelector<HTMLElement>("[data-dialog-backdrop]");
    const press = (node: HTMLElement) =>
      node.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    try {
      dispose = render(
        () => (
          <>
            <DialogBackdrop />
            <Dialog
              when={first()}
              sheet={false}
              aria-label="First"
              motion="none"
              onClose={() => setFirst(false)}
            >
              {() => <button type="button">First</button>}
            </Dialog>
            <Dialog
              when={second()}
              sheet={false}
              aria-label="Second"
              canDismiss={() => !locked()}
              onClose={() => setSecond(false)}
            >
              {() => <button type="button">Second</button>}
            </Dialog>
          </>
        ),
        container,
      );
      const backdrop = scrim()!;
      expect(backdrop.dataset.state).toBe("open");
      press(backdrop);
      setFirst(false);
      flush();
      await Promise.resolve();
      setSecond(true);
      setLocked(false);
      flush();
      backdrop.click();
      flush();
      expect(
        document.querySelector('[aria-label="Second"]')?.parentElement?.hasAttribute("aria-hidden"),
      ).toBe(false);
      expect(scrim()).toBe(backdrop);
      expect(backdrop.dataset.state).toBe("open");
      flush(() => {
        setSecond(false);
        setFirst(true);
      });
      setLocked(true);
      flush();
      setSecond(true);
      flush();
      frames.flush();
      frames.flush();
      expect(document.querySelectorAll("[data-dialog-backdrop]")).toHaveLength(1);
      expect(
        document.querySelectorAll(`[data-dialog-host] > .${backdropStyles.scrim}`),
      ).toHaveLength(0);
      const lower = document.querySelector<HTMLElement>('[aria-label="First"]')!.parentElement!;
      expect(lower.inert).toBe(true);
      press(backdrop);
      backdrop.click();
      flush();
      expect(
        document.querySelector('[aria-label="Second"]')?.parentElement?.hasAttribute("aria-hidden"),
      ).toBe(false);
      setLocked(false);
      flush();
      press(backdrop);
      backdrop.click();
      flush();
      expect(
        document.querySelector('[aria-label="Second"]')?.parentElement?.getAttribute("aria-hidden"),
      ).toBe("true");
      expect(lower.isConnected).toBe(true);
      expect(lower.inert).toBe(false);
      expect(scrim()).toBe(backdrop);
      expect(backdrop.dataset.state).toBe("open");
      press(backdrop);
      backdrop.click();
      flush();
      expect(lower.isConnected).toBe(false);
      expect(backdrop.dataset.state).toBe("closed");
      vi.advanceTimersByTime(50);
      flush();
      setFirst(true);
      flush();
      expect(scrim()).toBe(backdrop);
      expect(backdrop.dataset.state).toBe("open");
      setFirst(false);
      flush();
      vi.advanceTimersByTime(SHEET_EXIT_MS);
      flush();
      expect(scrim()).toBeNull();
      expect(document.querySelector("[data-dialog-host]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("dims phone chrome continuously across sheet swaps and restores it on close and unmount", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
    const unbind = bindThemeColor(document, {
      matchMedia: () => ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    try {
      const [a, setA] = createSignal(true);
      const [b, setB] = createSignal(false);
      dispose = render(
        () => (
          <>
            <DialogBackdrop />
            <Dialog when={a()} sheet aria-label="A" onClose={() => setA(false)}>
              {() => <button type="button">A</button>}
            </Dialog>
            <Dialog when={b()} sheet aria-label="B" onClose={() => setB(false)}>
              {() => <button type="button">B</button>}
            </Dialog>
          </>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      expect(meta.content).toBe("#0b0d10");
      const history = vi.spyOn(meta, "setAttribute");
      for (let i = 0; i < 10; i++) {
        setA(false);
        flush();
        setB(true);
        flush();
        setA(true);
        flush();
        setB(false);
        flush();
      }
      expect(history).not.toHaveBeenCalled();
      expect(document.querySelectorAll("[data-dialog-backdrop]")).toHaveLength(1);
      setA(false);
      flush();
      vi.advanceTimersByTime(SHEET_EXIT_MS);
      flush();
      expect(meta.content).toBe("#161a20");
      setB(true);
      flush();
      expect(meta.content).toBe("#0b0d10");
      dispose();
      dispose = null;
      expect(meta.content).toBe("#161a20");
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
    } finally {
      unbind();
      meta.remove();
      vi.useRealTimers();
    }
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
          <>
            <DialogBackdrop />
            <Dialog when={open()} sheet aria-label="Reduced swipe" onClose={() => setOpen(false)}>
              {() => <button type="button">Done</button>}
            </Dialog>
          </>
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
      flush();
      pointer(window, "pointermove", 60, 260, 1);
      flush();
      pointer(window, "pointermove", 60, 340, 1);
      flush();
      frames.flush();
      pointer(window, "pointerup", 60, 340, 1);
      flush();

      expect(backdrop.getAttribute("data-state")).toBe("closed");
      expect(backdrop.getAttribute("data-active")).toBe("true");

      await vi.runAllTimersAsync();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("dismisses only a nested absorbing popover on outer DialogBackdrop click or contextmenu before closing the dialog", () => {
    const [dialogOpen, setDialogOpen] = createSignal(true);
    const [menuOpen, setMenuOpen] = createSignal(true);
    let trigger!: HTMLButtonElement;
    dispose = render(
      () => (
        <>
          <DialogBackdrop />
          <Dialog
            when={dialogOpen()}
            sheet={false}
            motion="none"
            aria-label="Settings"
            onClose={() => setDialogOpen(false)}
          >
            {() => (
              <>
                <button type="button" ref={(el) => (trigger = el)}>
                  Model
                </button>
                <Popover
                  when={menuOpen()}
                  anchor={() => trigger}
                  place={() => ({ left: 0, top: 0 })}
                  portal="dialog"
                  motion="none"
                  onClose={() => setMenuOpen(false)}
                >
                  {() => <button type="button">Option</button>}
                </Popover>
              </>
            )}
          </Dialog>
        </>
      ),
      container,
    );
    frames.flush();
    const outer = document.querySelector<HTMLElement>("[data-dialog-backdrop]")!;

    outer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    flush();
    expect([untrack(menuOpen), untrack(dialogOpen)]).toEqual([true, true]);

    outer.dispatchEvent(new Event("pointercancel", { bubbles: true }));
    outer.click();
    flush();
    expect([untrack(menuOpen), untrack(dialogOpen)]).toEqual([true, true]);

    outer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    outer.click();
    flush();
    expect([untrack(menuOpen), untrack(dialogOpen)]).toEqual([false, true]);

    setMenuOpen(true);
    flush();
    const ctx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    outer.dispatchEvent(ctx);
    flush();
    expect(ctx.defaultPrevented).toBe(true);
    expect([untrack(menuOpen), untrack(dialogOpen)]).toEqual([false, true]);

    outer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    outer.click();
    flush();
    expect(untrack(dialogOpen)).toBe(false);
  });
});
