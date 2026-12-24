import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHEEN_PROXIMITY_PX, SHEEN_QUERIES } from "../../lib/motion/glassSheen";
import { PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { onTooltipDismiss } from "../../lib/interaction/tooltip";
import { Dialog } from "./Dialog";
import overlay from "./Overlay.module.css";
import split from "./SplitDialog.module.css";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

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
  it.each([
    ["split", split.windowRim, true],
    ["opaque", overlay.modalGlint, true],
    ["glass", overlay.dialogRim, false],
  ] as const)(
    "mounts leaf rim span for %s surface and lights only the leaf span",
    (surface, cls, perimeter) => {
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
      if (perimeter) {
        movePointer(500, 400);
        expect(rim.style.getPropertyValue("--go")).toBe("");
      }
      movePointer(100 + SHEEN_PROXIMITY_PX - 10, 400);
      expect(rim.style.getPropertyValue("--go")).toBe("1");
      expect(panel.style.getPropertyValue("--go")).toBe("");
      if (perimeter) {
        movePointer(500, 400);
        expect(rim.style.getPropertyValue("--go")).toBe("0");
      }
    },
  );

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
      const rec = {
        keyframes: kf,
        duration: typeof opts === "number" ? opts : (opts?.duration as number | undefined),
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
            exitVariant="promote"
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

  it("preserves data-motion=fade on phone sheets, skips slide-catch, and unmounts on PRESENCE_EXIT_MS even with WAAPI", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const orig = Element.prototype.animate;
    Element.prototype.animate = (() => ({
      currentTime: 0,
      onfinish: null,
      cancel() {},
    })) as unknown as typeof Element.prototype.animate;
    try {
      const [open, setOpen] = createSignal(true);
      dispose = render(
        () => (
          <Dialog
            when={open()}
            sheet
            motion="fade"
            aria-label="Fade sheet"
            onClose={() => setOpen(false)}
          >
            {() => <button type="button">OK</button>}
          </Dialog>
        ),
        container,
      );
      frames.flush();
      frames.flush();
      const host = document.querySelector<HTMLElement>("[data-dialog-host]")!;
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(host.getAttribute("data-motion")).toBe("fade");
      expect(panel.getAttribute("data-motion")).toBe("fade");
      setOpen(false);
      expect(panel.getAttribute("data-exiting")).toBe("true");
      expect(panel.hasAttribute("data-catchable")).toBe(false);
      vi.advanceTimersByTime(PRESENCE_EXIT_MS - 1);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      Element.prototype.animate = orig;
      vi.useRealTimers();
    }
  });
});
