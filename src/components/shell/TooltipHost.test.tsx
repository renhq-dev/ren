import { createRoot, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { PREVIEW_LEAVE_DELAY_MS, SHARED_HOVER_CHANNEL } from "../../lib/interaction/linkPreview";
import {
  dismissActiveTooltips,
  isElementOverflowing,
  TOOLTIP_EXIT_MS,
  TOOLTIP_HOVER_DELAY_MS,
} from "../../lib/interaction/tooltip";
import { REST_PX, settleMs, SPRING_CONTROL, SPRING_UI } from "../../lib/motion/spring";
import { bindOverlay } from "../../lib/interaction/overlay";
import { createRowTooltip } from "../../lib/threads/rightSidebarView";
import { Button } from "../ui/Button";
import { LinkPreview } from "./LinkPreview";
import { TooltipHost } from "./TooltipHost";
import { stubMatchMedia } from "../../test/domStubs";

interface FakeAnimation {
  el: Element;
  frames: Keyframe[] | Record<string, unknown>;
  options: KeyframeAnimationOptions;
  currentTime: number | null;
  onfinish: (() => void) | null;
  canceled: boolean;
  finish: () => void;
}
let host: HTMLDivElement;
let dispose: (() => void) | null = null;
let media: Record<string, boolean>;
let animations: FakeAnimation[];

beforeEach(() => {
  vi.useFakeTimers();
  media = {
    "(any-hover: hover)": true,
    "(any-pointer: fine)": true,
    "(prefers-reduced-motion: reduce)": false,
  };
  animations = [];
  stubMatchMedia((q) => media[q] ?? false);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return (this.textContent ?? "").length * 10;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => 28);
  Element.prototype.animate = function (this: Element, frames, options) {
    const listeners: Record<string, (() => void)[]> = {};
    const record: FakeAnimation = {
      el: this,
      frames: frames as Keyframe[] | Record<string, unknown>,
      options: options as KeyframeAnimationOptions,
      currentTime: 0,
      onfinish: null,
      canceled: false,
      finish: () => {
        record.onfinish?.();
        listeners.finish?.forEach((r) => r());
      },
    };
    animations.push(record);
    return {
      get currentTime() {
        return record.currentTime;
      },
      set currentTime(v) {
        record.currentTime = v;
      },
      get onfinish() {
        return record.onfinish;
      },
      set onfinish(fn) {
        record.onfinish = fn;
      },
      cancel: () => {
        record.canceled = true;
      },
      addEventListener: (type: string, run: () => void) => (listeners[type] ??= []).push(run),
    } as unknown as Animation;
  };
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <TooltipHost />, host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  SHARED_HOVER_CHANNEL.deactivate(() => {}, null);
  Reflect.deleteProperty(Element.prototype, "animate");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const trigger = (label: string, left: number, top = 400) => {
  const b = document.createElement("button");
  b.dataset.tooltip = label;
  b.getBoundingClientRect = () => new DOMRect(left, top, 40, 40);
  document.body.append(b);
  return b;
};
const pointer = (type: string, el: Element, relatedTarget: Element | null, pointerType = "mouse") =>
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, relatedTarget, pointerType }));
const move = (from: Element, to: Element) => {
  pointer("pointerout", from, to);
  pointer("pointerover", to, from);
  flush();
};
const tip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const positioner = () => tip()?.parentElement ?? null;
const openCold = (el: Element) => {
  pointer("pointerover", el, document.body);
  vi.advanceTimersByTime(420);
  flush();
  vi.advanceTimersByTime(40);
  flush();
};

describe("TooltipHost", () => {
  it("opens after 420ms without gliding, glides warm neighbors, and cancels on distant jump or dismiss", () => {
    const a = trigger("Search", 400);
    const b = trigger("New thread", 440);
    const far = trigger("Model", 760);
    pointer("pointerover", a, document.body);
    vi.advanceTimersByTime(419);
    flush();
    expect(tip()).toBeNull();
    vi.advanceTimersByTime(1);
    flush();
    vi.advanceTimersByTime(40);
    flush();
    expect([
      tip()?.dataset.state,
      positioner()?.hasAttribute("data-glide"),
      animations.length,
    ]).toEqual(["open", false, 0]);

    move(a, b);
    expect([tip()?.textContent, positioner()?.hasAttribute("data-glide")]).toEqual([
      "New thread",
      true,
    ]);
    expect(animations.filter((an) => an.el === tip())).toEqual([]);
    const glideAnim = animations.find((an) => an.el === positioner());
    expect(glideAnim).toBeDefined();
    const glideFrames = glideAnim!.frames as Keyframe[];
    const xs = glideFrames.map((frame) => {
      const match = /translate3d\(([-\d.]+)px,/.exec(String(frame.transform));
      return Number(match?.[1]);
    });
    const firstX = xs[0] ?? 0;
    const lastX = xs.at(-1) ?? 0;
    const dx = firstX - lastX;
    expect(Number(glideAnim!.options.duration)).toBe(settleMs(SPRING_CONTROL, dx, 0, REST_PX));
    expect(Number(glideAnim!.options.duration)).toBeLessThan(settleMs(SPRING_UI, dx, 0, REST_PX));
    const minX = Math.min(firstX, lastX);
    const maxX = Math.max(firstX, lastX);
    expect(xs.every((val) => val >= minX && val <= maxX)).toBe(true);

    move(b, far);
    expect([
      positioner()?.hasAttribute("data-glide"),
      tip()?.hasAttribute("data-instant"),
      animations.every((an) => an.canceled),
    ]).toEqual([false, true, true]);
    dismissActiveTooltips();
    flush();
    expect(tip()).toBeNull();
  });

  it("ignores touch, snaps under reduced motion or coarse pointer, and follows live label edits without gliding", async () => {
    const a = trigger("Search", 400);
    const b = trigger("Copy path", 440);
    pointer("pointerover", a, document.body, "touch");
    vi.advanceTimersByTime(600);
    flush();
    expect(tip()).toBeNull();

    openCold(a);
    move(a, b);
    b.dataset.tooltip = "Copied";
    await vi.advanceTimersByTimeAsync(0);
    flush();
    expect([tip()?.textContent, positioner()?.hasAttribute("data-glide")]).toEqual([
      "Copied",
      false,
    ]);

    dismissActiveTooltips();
    flush();
    media["(prefers-reduced-motion: reduce)"] = true;
    openCold(a);
    move(a, b);
    expect(positioner()?.hasAttribute("data-glide")).toBe(false);

    pointer("pointerout", b, document.body);
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
    flush();
    vi.advanceTimersByTime(TOOLTIP_EXIT_MS - 1);
    flush();
    expect(tip()?.dataset.state).toBe("closed");
    vi.advanceTimersByTime(1);
    flush();
    expect(tip()).toBeNull();
  });

  it("does not hover-lock on the tooltip bubble, still dismisses on Escape, and suppresses warm cascades on overflow rows", () => {
    const a = trigger("Long tooltip description", 400);
    openCold(a);
    const bubble = tip()!;
    expect(bubble.tabIndex).toBe(-1);

    expect(pressEscape().defaultPrevented).toBe(true);
    expect(tip()).toBeNull();

    openCold(a);
    pointer("pointerout", a, document.body);
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
    flush();
    vi.advanceTimersByTime(TOOLTIP_EXIT_MS);
    flush();
    expect(tip()).toBeNull();

    const row1 = trigger("First overflow row", 400, 300);
    const row2 = trigger("Second overflow row", 400, 340);
    row1.dataset.tooltipOverflow = "true";
    row2.dataset.tooltipOverflow = "true";
    clip(row1);
    clip(row2);

    openCold(row1);
    expect(tip()?.textContent).toBe("First overflow row");

    move(row1, row2);
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
    flush();
    vi.advanceTimersByTime(TOOLTIP_EXIT_MS);
    flush();
    expect(tip()).toBeNull();
    vi.advanceTimersByTime(420 - (PREVIEW_LEAVE_DELAY_MS + TOOLTIP_EXIT_MS) - 1);
    flush();
    expect(tip()).toBeNull();
    vi.advanceTimersByTime(1);
    flush();
    expect(tip()?.textContent).toBe("Second overflow row");
  });

  it("waits the full delay for manually detected sibling overflow after a warm control", () => {
    const control = trigger("Search", 400);
    const row = trigger("Branch", 440);
    row.dataset.tooltipNoWarm = "true";
    openCold(control);
    move(control, row);
    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS - 1);
    flush();
    expect(tip()?.textContent).not.toBe(row.dataset.tooltip);
    vi.advanceTimersByTime(1);
    flush();
    expect(tip()?.textContent).toBe(row.dataset.tooltip);
  });

  it("ignores a screen-reader-only subtree when checking for collapsed labels", () => {
    const button = trigger("Choose host", 400);
    const hidden = document.createElement("span");
    const label = document.createElement("span");
    label.dataset.tooltipCollapsible = "";
    label.style.display = "none";
    hidden.append(label);
    button.append(hidden);
    expect(isElementOverflowing(button)).toBe(true);
    hidden.style.clipPath = "inset(50%)";
    expect(isElementOverflowing(button)).toBe(false);
    expect(isElementOverflowing(hidden)).toBe(false);
  });

  it("gates pointerover and overflow layout reads during scroll and wheel 250ms cooldowns", () => {
    const overflowEl = trigger("Long title", 400);
    overflowEl.dataset.tooltipOverflow = "true";
    const scrollWidthGetter = vi.spyOn(overflowEl, "scrollWidth", "get").mockReturnValue(200);
    const clientWidthGetter = vi.spyOn(overflowEl, "clientWidth", "get").mockReturnValue(40);

    window.dispatchEvent(new Event("scroll"));
    pointer("pointerover", overflowEl, document.body);
    vi.advanceTimersByTime(249);
    pointer("pointerover", overflowEl, document.body);
    vi.advanceTimersByTime(500);
    flush();
    expect(tip()).toBeNull();
    expect(scrollWidthGetter).not.toHaveBeenCalled();
    expect(clientWidthGetter).not.toHaveBeenCalled();

    pointer("pointerover", overflowEl, document.body);
    expect(scrollWidthGetter).not.toHaveBeenCalled();
    expect(clientWidthGetter).not.toHaveBeenCalled();
    vi.advanceTimersByTime(460);
    flush();
    expect(tip()?.textContent).toBe("Long title");
    expect(scrollWidthGetter).toHaveBeenCalled();

    scrollWidthGetter.mockClear();
    clientWidthGetter.mockClear();
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 32 }));
    flush();
    expect(tip()).toBeNull();
    pointer("pointerover", overflowEl, document.body);
    vi.advanceTimersByTime(249);
    pointer("pointerover", overflowEl, document.body);
    vi.advanceTimersByTime(500);
    flush();
    expect(tip()).toBeNull();
    expect(scrollWidthGetter).not.toHaveBeenCalled();
    expect(clientWidthGetter).not.toHaveBeenCalled();
  });

  it("promotes overflow text and detail only when truncated or collapsed", () => {
    const pill = trigger("Copy branch", 400);
    pill.dataset.tooltipOverflowText = "feat/very-long-branch";
    openCold(pill);
    expect(tip()?.textContent).toBe("Copy branch");
    dismissActiveTooltips();
    flush();

    clip(pill);
    openCold(pill);
    expect(tip()?.textContent).toBe("feat/very-long-branchCopy branch");
    dismissActiveTooltips();
    flush();

    const reasoning = trigger("Reasoning", 440);
    reasoning.dataset.tooltipOverflowDetail = "High";
    const label = document.createElement("span");
    label.dataset.tooltipCollapsible = "";
    label.textContent = "High";
    reasoning.append(label);
    openCold(reasoning);
    expect(tip()?.textContent).toBe("Reasoning");
    dismissActiveTooltips();
    flush();

    label.style.display = "none";
    openCold(reasoning);
    expect(tip()?.textContent).toBe("ReasoningHigh");
  });

  const pressEscape = () => {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    flush();
    return event;
  };
  const focusByKeyboard = (el: HTMLElement) => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    el.focus();
    vi.advanceTimersByTime(200);
    flush();
  };
  const clip = (el: HTMLElement) => {
    vi.spyOn(el, "scrollWidth", "get").mockReturnValue(200);
    vi.spyOn(el, "clientWidth", "get").mockReturnValue(40);
  };

  it("spends Escape on an open tooltip before the overlay under it", () => {
    const onClose = vi.fn();
    const stop = render(() => {
      bindOverlay({ modal: true, onClose });
      return null;
    }, host);
    const a = trigger("Search", 400);
    openCold(a);
    expect(pressEscape().defaultPrevented).toBe(true);
    expect([tip(), onClose.mock.calls.length]).toEqual([null, 0]);

    pointer("pointerout", a, document.body);
    pointer("pointerover", a, document.body);
    vi.advanceTimersByTime(100);
    pressEscape();
    expect(onClose.mock.calls).toEqual([["escape"]]);
    stop();
  });

  it("shows a disabled button's reason on hover and focus, and blocks every activation", () => {
    const run = vi.fn();
    const outer = vi.fn();
    const submit = vi.fn((e: Event) => e.preventDefault());
    const [blocked, setBlocked] = createSignal(true);
    const form = document.createElement("form");
    document.body.append(form);
    form.addEventListener("click", outer);
    form.addEventListener("submit", submit);
    const stop = render(
      () => (
        <Button
          type="submit"
          disabled={blocked()}
          data-tooltip="Reconnect before forking"
          onClick={run}
        >
          Fork
        </Button>
      ),
      form,
    );
    const button = form.querySelector("button")!;
    button.getBoundingClientRect = () => new DOMRect(400, 400, 40, 40);
    expect([button.disabled, button.getAttribute("aria-disabled")]).toEqual([false, "true"]);

    openCold(button);
    expect(tip()?.textContent).toBe("Reconnect before forking");
    dismissActiveTooltips();
    vi.advanceTimersByTime(1000);

    focusByKeyboard(button);
    expect([document.activeElement, tip()?.textContent]).toEqual([
      button,
      "Reconnect before forking",
    ]);
    expect(button.getAttribute("aria-describedby")).toBe(tip()?.id);

    button.querySelector("span")!.click();
    expect([run, outer, submit].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0]);

    setBlocked(false);
    flush();
    expect([document.activeElement, button.hasAttribute("aria-disabled")]).toEqual([button, false]);
    button.click();
    expect([run, outer, submit].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    stop();
  });

  it("explains a focused control without a hover device only after keyboard navigation", () => {
    dispose?.();
    media["(any-hover: hover)"] = false;
    dispose = render(() => <TooltipHost />, host);
    const a = trigger("Reconnect before forking", 400);
    a.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    a.focus();
    vi.advanceTimersByTime(600);
    flush();
    expect(tip()).toBeNull();
    a.blur();
    focusByKeyboard(a);
    expect(tip()?.textContent).toBe("Reconnect before forking");
    a.parentElement!.dispatchEvent(new Event("scroll"));
    flush();
    expect(tip()).toBeNull();
    const b = trigger("Other", 460);
    b.dispatchEvent(new Event("touchstart", { bubbles: true }));
    b.focus();
    vi.advanceTimersByTime(600);
    flush();
    expect(tip()).toBeNull();
  });

  it("closes a tooltip on the first Escape and cancels every armed confirmation on the next", () => {
    const arms: ReturnType<typeof createArmConfirm>[] = [];
    const stop = render(() => {
      arms.push(
        createArmConfirm({ onConfirm: () => {} }),
        createArmConfirm({ onConfirm: () => {} }),
      );
      return null;
    }, host);
    for (const arm of arms) arm.arm("remove");
    flush();
    openCold(trigger("Search", 400));
    pressEscape();
    expect([tip(), ...arms.map((arm) => arm.isArmed("remove"))]).toEqual([null, true, true]);
    pressEscape();
    expect(arms.map((arm) => arm.isArmed("remove"))).toEqual([false, false]);
    stop();
  });

  it("keeps a disabled button without a tooltip natively disabled", () => {
    const stop = render(() => <Button disabled>Save</Button>, host);
    const button = host.querySelector("button")!;
    expect([button.disabled, button.hasAttribute("aria-disabled")]).toEqual([true, false]);
    stop();
  });

  it("keeps hover and focus tooltips on expanded panes and hides them on open popups", () => {
    const pane = trigger("Toggle pane", 400);
    const popup = trigger("Choose account", 440);
    pane.setAttribute("aria-expanded", "true");
    popup.setAttribute("aria-expanded", "true");
    popup.setAttribute("aria-haspopup", "listbox");
    openCold(pane);
    expect(tip()?.textContent).toBe(pane.dataset.tooltip);
    pressEscape();
    openCold(popup);
    expect(tip()).toBeNull();
    focusByKeyboard(pane);
    expect(tip()?.textContent).toBe(pane.dataset.tooltip);
    focusByKeyboard(popup);
    expect(tip()).toBeNull();
  });

  it("shows a focused button's clipped label, including disclosures but excluding open popup triggers", () => {
    const row = document.createElement("button");
    const label = document.createElement("span");
    label.dataset.tooltip = "A long thread title";
    label.dataset.tooltipOverflow = "true";
    label.getBoundingClientRect = () => new DOMRect(400, 400, 40, 20);
    row.append(label);
    const wrapper = document.createElement("div");
    wrapper.dataset.tooltip = "Wrapper";
    wrapper.append(row);
    document.body.append(wrapper);

    focusByKeyboard(row);
    expect(tip()).toBeNull();

    row.blur();
    clip(label);
    focusByKeyboard(row);
    expect(tip()?.textContent).toBe("A long thread title");

    row.blur();
    flush();
    expect(tip()).toBeNull();
    row.setAttribute("aria-expanded", "true");
    focusByKeyboard(row);
    expect(tip()?.textContent).toBe(label.dataset.tooltip);
    row.blur();
    row.setAttribute("aria-haspopup", "menu");
    focusByKeyboard(row);
    expect(tip()).toBeNull();
  });

  it("hides a clipped label inside an open popup's trigger, but keeps it inside an open disclosure", () => {
    const row = document.createElement("button");
    const label = document.createElement("span");
    label.dataset.tooltip = "A long folder name";
    label.dataset.tooltipOverflow = "true";
    label.getBoundingClientRect = () => new DOMRect(400, 400, 40, 20);
    clip(label);
    row.append(label);
    document.body.append(row);
    row.setAttribute("aria-expanded", "true");
    openCold(label);
    expect(tip()?.textContent).toBe("A long folder name");

    dismissActiveTooltips();
    flush();
    pointer("pointerout", label, document.body);
    row.setAttribute("aria-haspopup", "listbox");
    openCold(label);
    expect(tip()).toBeNull();
  });

  it("keeps pass-through bubble open across the transit bridge and over the bubble, then closes cleanly once pointer leaves", () => {
    const a = trigger("Inspect details", 400, 400);
    openCold(a);
    const bubble = tip()!;
    bubble.getBoundingClientRect = () => new DOMRect(350, 366, 140, 28);

    a.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        relatedTarget: document.body,
        clientX: 420,
        clientY: 397,
        pointerType: "mouse",
      }),
    );
    document.body.dispatchEvent(
      new PointerEvent("pointerover", {
        bubbles: true,
        relatedTarget: a,
        clientX: 420,
        clientY: 397,
        pointerType: "mouse",
      }),
    );
    document.body.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        clientX: 420,
        clientY: 380,
        pointerType: "mouse",
      }),
    );
    vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS + TOOLTIP_EXIT_MS + 200);
    expect(tip()?.dataset.state).toBe("open");

    for (let step = 0; step < 5; step++) {
      document.body.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 600 + step * 10,
          clientY: 380,
          pointerType: "mouse",
        }),
      );
      vi.advanceTimersByTime(30);
      flush();
    }
    vi.advanceTimersByTime(TOOLTIP_EXIT_MS);
    flush();
    expect(tip()).toBeNull();
  });

  it("ignores IME composition Escape without dismissing the tooltip", () => {
    const a = trigger("Search", 400, 400);
    openCold(a);
    expect(tip()?.dataset.state).toBe("open");

    const composingEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    document.dispatchEvent(composingEsc);
    flush();
    expect(composingEsc.defaultPrevented).toBe(false);
    expect(tip()?.dataset.state).toBe("open");

    const keyCode229Esc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(keyCode229Esc, "keyCode", { value: 229 });
    document.dispatchEvent(keyCode229Esc);
    flush();
    expect(keyCode229Esc.defaultPrevented).toBe(false);
    expect(tip()?.dataset.state).toBe("open");

    const realEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(realEsc);
    flush();
    expect(realEsc.defaultPrevented).toBe(true);
    expect(tip()).toBeNull();
  });

  it("keeps an active tooltip open when moving through its transit bridge onto an overlapping Markdown link", () => {
    const root = document.createElement("div");
    const scope = document.createElement("div");
    scope.dataset.selectable = "true";
    const link = document.createElement("a");
    link.href = "https://example.com/overlap";
    link.textContent = "Overlap link";
    link.getClientRects = () => [new DOMRect(360, 380, 120, 18)] as unknown as DOMRectList;
    link.getBoundingClientRect = () => new DOMRect(360, 380, 120, 18);
    scope.append(link);
    root.append(scope);
    document.body.append(root);
    const stopPreview = render(() => <LinkPreview root={() => root} />, root);

    try {
      const copyBtn = trigger("Copy message", 400, 400);
      openCold(copyBtn);
      const bubble = tip()!;
      bubble.getBoundingClientRect = () => new DOMRect(350, 366, 140, 28);

      copyBtn.dispatchEvent(
        new PointerEvent("pointerout", {
          bubbles: true,
          relatedTarget: link,
          clientX: 420,
          clientY: 396,
          pointerType: "mouse",
        }),
      );
      link.dispatchEvent(
        new PointerEvent("pointerover", {
          bubbles: true,
          relatedTarget: copyBtn,
          clientX: 420,
          clientY: 396,
          pointerType: "mouse",
        }),
      );
      link.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 420,
          clientY: 382,
          pointerType: "mouse",
        }),
      );
      vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS + 250);
      flush();
      expect(tip()?.dataset.state).toBe("open");
      expect(document.querySelector('[data-kind="external"][data-state="open"]')).toBeNull();

      link.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 520,
          clientY: 382,
          pointerType: "mouse",
        }),
      );
      vi.advanceTimersByTime(PREVIEW_LEAVE_DELAY_MS);
      flush();
      vi.advanceTimersByTime(TOOLTIP_EXIT_MS + 200);
      flush();
      expect(tip()).toBeNull();
      expect(document.querySelector('[data-kind="external"][data-state="open"]')).not.toBeNull();
    } finally {
      stopPreview();
    }
  });

  it("defers overflow tooltip measurement off pointerover and falls back to outer tooltips", () => {
    const outer = document.createElement("div");
    outer.dataset.tooltip = "Outer tip";
    outer.getBoundingClientRect = () => new DOMRect(120, 400, 120, 32);
    const inner = document.createElement("span");
    inner.dataset.tooltip = "Inner full label";
    inner.dataset.tooltipOverflow = "true";
    inner.getBoundingClientRect = () => new DOMRect(120, 400, 80, 20);
    let innerScrollWidth = 80;
    const scrollReads = vi.fn(() => innerScrollWidth);
    const clientReads = vi.fn(() => 80);
    Object.defineProperty(inner, "scrollWidth", { get: scrollReads, configurable: true });
    Object.defineProperty(inner, "clientWidth", { get: clientReads, configurable: true });
    outer.append(inner);
    document.body.append(outer);

    pointer("pointerover", inner, document.body);
    flush();
    expect(scrollReads).not.toHaveBeenCalled();
    expect(clientReads).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 40);
    flush();
    expect(tip()?.textContent).toBe("Outer tip");

    dismissActiveTooltips();
    flush();
    vi.advanceTimersByTime(TOOLTIP_EXIT_MS + 40);
    flush();

    scrollReads.mockClear();
    clientReads.mockClear();
    innerScrollWidth = 140;
    pointer("pointerover", inner, document.body);
    flush();
    expect(scrollReads).not.toHaveBeenCalled();
    expect(clientReads).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 40);
    flush();
    expect(tip()?.textContent).toBe("Inner full label");
  });

  it("resolves createRowTooltip dynamically on open with zero layout reads on pointerover", () => {
    let clipped = false;
    const scrollReads = vi.fn(() => (clipped ? 180 : 80));
    const clientReads = vi.fn(() => 80);
    const row = document.createElement("button");
    row.getBoundingClientRect = () => new DOMRect(200, 400, 140, 28);
    const label = document.createElement("span");
    Object.defineProperty(label, "scrollWidth", { get: scrollReads, configurable: true });
    Object.defineProperty(label, "clientWidth", { get: clientReads, configurable: true });
    row.append(label);
    document.body.append(row);

    const stopRow = createRoot((disposeRoot) => {
      const rowTip = createRowTooltip(
        () => [label],
        (isClipped) =>
          isClipped
            ? { text: "feature/very-long-branch", detail: "origin/main" }
            : { text: "origin/main" },
      );
      rowTip.ref(row);
      return disposeRoot;
    });

    try {
      pointer("pointerover", row, document.body);
      flush();
      expect(scrollReads).not.toHaveBeenCalled();
      expect(clientReads).not.toHaveBeenCalled();

      vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 40);
      flush();
      expect(tip()?.textContent).toBe("origin/main");

      dismissActiveTooltips();
      flush();
      vi.advanceTimersByTime(TOOLTIP_EXIT_MS + 40);
      flush();

      clipped = true;
      scrollReads.mockClear();
      clientReads.mockClear();
      pointer("pointerover", row, document.body);
      flush();
      expect(scrollReads).not.toHaveBeenCalled();
      expect(clientReads).not.toHaveBeenCalled();

      vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 40);
      flush();
      expect(tip()?.textContent).toContain("feature/very-long-branch");
      expect(tip()?.textContent).toContain("origin/main");
    } finally {
      stopRow();
    }
  });

  it("caches bubble and anchor geometry across pointermove bursts within one animation frame", () => {
    const btn = trigger("Copy", 400, 400);
    openCold(btn);
    const bubble = tip()!;
    const bubbleRect = vi.fn(() => new DOMRect(360, 366, 120, 28));
    const anchorRect = vi.fn(() => new DOMRect(400, 400, 40, 40));
    bubble.getBoundingClientRect = bubbleRect;
    btn.getBoundingClientRect = anchorRect;

    btn.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        relatedTarget: document.body,
        clientX: 420,
        clientY: 396,
        pointerType: "mouse",
      }),
    );

    for (let i = 0; i < 5; i++) {
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 420 + i,
          clientY: 392 - i,
          pointerType: "mouse",
        }),
      );
    }
    expect(bubbleRect).toHaveBeenCalledTimes(1);
    expect(anchorRect).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(16);
    document.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        clientX: 425,
        clientY: 386,
        pointerType: "mouse",
      }),
    );
    expect(bubbleRect).toHaveBeenCalledTimes(2);
    expect(anchorRect).toHaveBeenCalledTimes(2);
  });

  it("defers overflow-text and overflow-detail measurement off warm pointerover transitions", () => {
    const start = trigger("Copy", 100, 400);

    const branchPill = document.createElement("button");
    branchPill.dataset.tooltip = "Branch";
    branchPill.dataset.tooltipOverflowText = "feature/very-long-branch-name";
    branchPill.getBoundingClientRect = () => new DOMRect(150, 400, 80, 28);
    const branchScroll = vi.fn(() => 180);
    const branchClient = vi.fn(() => 80);
    Object.defineProperty(branchPill, "scrollWidth", { get: branchScroll, configurable: true });
    Object.defineProperty(branchPill, "clientWidth", { get: branchClient, configurable: true });
    document.body.append(branchPill);

    const reasoningPicker = document.createElement("button");
    reasoningPicker.dataset.tooltip = "Reasoning";
    reasoningPicker.dataset.tooltipOverflowDetail = "High effort";
    reasoningPicker.getBoundingClientRect = () => new DOMRect(240, 400, 80, 28);
    const reasoningScroll = vi.fn(() => 140);
    const reasoningClient = vi.fn(() => 80);
    Object.defineProperty(reasoningPicker, "scrollWidth", {
      get: reasoningScroll,
      configurable: true,
    });
    Object.defineProperty(reasoningPicker, "clientWidth", {
      get: reasoningClient,
      configurable: true,
    });
    document.body.append(reasoningPicker);

    openCold(start);
    expect(tip()?.textContent).toBe("Copy");

    move(start, branchPill);
    expect(branchScroll).not.toHaveBeenCalled();
    expect(branchClient).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 40);
    flush();
    expect(tip()?.textContent).toContain("feature/very-long-branch-name");

    move(branchPill, reasoningPicker);
    expect(reasoningScroll).not.toHaveBeenCalled();
    expect(reasoningClient).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 40);
    flush();
    expect(tip()?.textContent).toContain("Reasoning");
    expect(tip()?.textContent).toContain("High effort");
  });
});
