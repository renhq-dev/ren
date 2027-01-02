import { createSignal, flush, For, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MENU_ITEM_FIRST, SELECTED_OPTION_FIRST } from "../../lib/interaction/menuKeys";
import { PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { bindOverlay } from "../../lib/interaction/overlay";
import type { Place } from "../../lib/interaction/placement";
import { Popover, type VirtualAnchor } from "./Popover";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;
const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia();
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get(this: HTMLElement) {
      return this.isConnected ? this.parentElement : null;
    },
  });
});
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
});

const place: Place = () => ({ left: 0, top: 0 });
const frame = async () => {
  await vi.advanceTimersByTimeAsync(16);
  flush();
};
const exit = async () => {
  await vi.advanceTimersByTimeAsync(PRESENCE_EXIT_MS);
  flush();
};

type FakeAnim = {
  finish: () => void;
  cancel: () => void;
  duration?: number;
  keyframes: Keyframe[];
};

function mockAnimate() {
  const anims: FakeAnim[] = [];
  const original = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = vi.fn(
    (kf: Keyframe[], opts?: KeyframeAnimationOptions | number) => {
      let onfinish: (() => void) | null = null;
      const duration = typeof opts === "number" ? opts : (opts?.duration as number | undefined);
      const anim = {
        currentTime: 0,
        ...(duration !== undefined ? { duration } : {}),
        keyframes: kf,
        cancel: vi.fn(() => {
          const index = anims.indexOf(anim);
          if (index >= 0) anims.splice(index, 1);
        }),
        finish() {
          onfinish?.();
        },
        set onfinish(fn: (() => void) | null) {
          onfinish = fn;
        },
        get onfinish() {
          return onfinish;
        },
      };
      anims.push(anim);
      return anim as unknown as Animation;
    },
  );
  const settle = () => {
    for (const a of anims.splice(0)) a.finish();
    flush();
  };
  return { anims, settle, restore: () => (HTMLElement.prototype.animate = original) };
}

function mount(initialFocus?: readonly string[]) {
  const [open, setOpen] = createSignal(false);
  let trigger!: HTMLButtonElement;
  dispose = render(
    () => (
      <>
        <button type="button" ref={(el) => (trigger = el)} onClick={() => setOpen(true)}>
          Reasoning
        </button>
        <Popover
          when={open()}
          anchor={() => trigger}
          place={place}
          onClose={() => setOpen(false)}
          initialFocus={initialFocus}
        >
          {() => (
            <div role="listbox">
              <For each={["low", "medium", "high"]}>
                {(id) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={id === "medium" ? "true" : "false"}
                    onClick={() => setOpen(false)}
                  >
                    {id}
                  </button>
                )}
              </For>
            </div>
          )}
        </Popover>
        <button type="button">After</button>
      </>
    ),
    document.body,
  );
  const opts = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  const opt = (index: number) => must(opts()[index], `option[${index}]`);
  const tab = (shiftKey = false) => {
    const e = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    document.activeElement!.dispatchEvent(e);
    flush();
    return e;
  };
  return {
    open,
    setOpen: (next: boolean) => {
      setOpen(next);
      flush();
    },
    trigger,
    opts,
    opt,
    tab,
  };
}

describe("Popover contract", () => {
  it("focuses selected option on open, returns focus on choice, and closes on Tab/Shift+Tab/outside focus", async () => {
    const m = mount(SELECTED_OPTION_FIRST);
    m.trigger.focus();
    m.setOpen(true);
    await frame();
    expect(document.activeElement).toBe(m.opt(1));

    const after = [...document.querySelectorAll("button")].find((b) => b.textContent === "After")!;
    m.opt(2).focus();
    expect(m.tab().defaultPrevented).toBe(true);
    expect(m.open()).toBe(false);
    expect(document.activeElement).toBe(after);

    m.setOpen(true);
    m.opt(0).focus();
    expect(m.tab(true).defaultPrevented).toBe(true);
    expect(m.open()).toBe(false);
    expect(document.activeElement).toBe(m.trigger);

    m.setOpen(true);
    m.opt(2).focus();
    m.opt(2).click();
    await exit();
    expect(document.activeElement).toBe(m.trigger);

    m.setOpen(true);
    m.opt(0).focus();
    after.focus();
    flush();
    expect(m.open()).toBe(false);
    expect(document.activeElement).toBe(after);
  });

  it("reconciles focus after a press loses focus to an ancestor (restore inside vs dismiss on drag-out)", async () => {
    const m = mount();
    const after = [...document.querySelectorAll("button")].find((b) => b.textContent === "After")!;
    m.setOpen(true);
    await frame();
    const opt = m.opt(0);
    opt.focus();
    opt.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    opt.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: after }));
    after.focus();
    expect(m.open()).toBe(true);
    opt.dispatchEvent(new Event("pointerup", { bubbles: true }));
    await frame();
    expect(m.open()).toBe(true);
    expect(document.activeElement).toBe(opt);

    opt.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    opt.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: after }));
    after.focus();
    after.dispatchEvent(new Event("pointerup", { bubbles: true }));
    await frame();
    expect(m.open()).toBe(false);

    m.setOpen(true);
    await frame();
    m.opt(0).focus();
    after.focus();
    flush();
    expect(m.open()).toBe(false);
  });

  it("keeps focus and the click inside when a touch tap moves focus to the dialog around it after pointerup", async () => {
    const [open, setOpen] = createSignal(true);
    const picked = vi.fn();
    const onClose = vi.fn(() => setOpen(false));
    let trigger!: HTMLButtonElement;
    dispose = render(
      () => (
        <div role="dialog" tabindex={-1}>
          <button type="button" ref={(el) => (trigger = el)}>
            Model
          </button>
          <Popover
            when={open()}
            anchor={() => trigger}
            place={place}
            portal="dialog"
            onClose={onClose}
          >
            {() => (
              <>
                <button type="button" role="tab">
                  Claude
                </button>
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  onClick={() => picked(open())}
                >
                  Haiku
                </button>
              </>
            )}
          </Popover>
        </div>
      ),
      document.body,
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const option = dialog.querySelector<HTMLButtonElement>('[role="option"]')!;
    const tab = dialog.querySelector<HTMLButtonElement>('[role="tab"]')!;
    const tap = async (from: HTMLElement, target: HTMLElement) => {
      from.focus();
      for (const type of ["pointerdown", "pointerup", "mousedown"])
        target.dispatchEvent(new Event(type, { bubbles: true }));
      dialog.focus();
      target.dispatchEvent(new Event("mouseup", { bubbles: true }));
      target.click();
      await frame();
    };

    for (const from of [trigger, tab]) {
      await tap(from, option);
      expect(document.activeElement).toBe(option);
    }
    expect(picked.mock.calls).toEqual([[true], [true]]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("returns focus to the trigger after a press on content with nothing to focus, so leaving it closes", async () => {
    const onClose = vi.fn();
    let trigger!: HTMLButtonElement;
    dispose = render(
      () => (
        <div role="dialog" tabindex={-1}>
          <button type="button" ref={(el) => (trigger = el)}>
            Info
          </button>
          <button type="button">After</button>
          <Popover when anchor={() => trigger} place={place} portal="dialog" onClose={onClose}>
            {() => <p>Text only</p>}
          </Popover>
        </div>
      ),
      document.body,
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const text = dialog.querySelector("p")!;
    trigger.focus();
    text.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    dialog.focus();
    text.dispatchEvent(new Event("pointerup", { bubbles: true }));
    await frame();
    expect(document.activeElement).toBe(trigger);
    expect(onClose).not.toHaveBeenCalled();
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === "After")!.focus();
    expect(onClose).toHaveBeenCalledWith("dismiss");
  });

  it("closes when focus moves from the trigger to the dialog without a press inside", () => {
    const [open, setOpen] = createSignal(true);
    const onClose = vi.fn(() => setOpen(false));
    let trigger!: HTMLButtonElement;
    dispose = render(
      () => (
        <div role="dialog" tabindex={-1}>
          <button type="button" ref={(el) => (trigger = el)}>
            Model
          </button>
          <Popover
            when={open()}
            anchor={() => trigger}
            place={place}
            portal="dialog"
            onClose={onClose}
          >
            {() => <button type="button">Haiku</button>}
          </Popover>
        </div>
      ),
      document.body,
    );
    trigger.focus();
    document.querySelector<HTMLElement>('[role="dialog"]')!.focus();
    expect(onClose).toHaveBeenCalledWith("dismiss");
  });

  it("yields focus to a modal opened from inside, tracks virtual anchor moves, and stays inside modals on Tab", async () => {
    const m = mount();
    m.setOpen(true);
    m.opt(0).focus();
    const panel = document.createElement("div");
    panel.tabIndex = -1;
    document.body.append(panel);
    const closeModal = bindOverlay({ modal: true, panel: () => panel, onClose: () => {} });
    flush();
    expect(m.open()).toBe(false);
    expect(document.activeElement).not.toBe(m.trigger);
    closeModal();
    dispose?.();

    const first = document.createElement("button");
    const second = document.createElement("button");
    document.body.append(first, second);
    const anchor: VirtualAnchor = {
      element: first,
      rect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
    };
    const [open, setOpen] = createSignal(true);
    dispose = render(
      () => (
        <Popover
          when={open()}
          anchor={() => (open() ? anchor : undefined)}
          place={place}
          onClose={() => setOpen(false)}
        >
          {() => <button type="button">Pin</button>}
        </Popover>
      ),
      document.body,
    );
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Pin")!.focus();
    anchor.element = second;
    first.remove();
    setOpen(false);
    await frame();
    expect(document.activeElement).toBe(second);
  });

  it("portals into enclosing dialog or body and keeps mount until exit finishes", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const scroller = document.createElement("div");
    const trigger = document.createElement("button");
    scroller.append(trigger);
    dialog.append(scroller);
    document.body.append(dialog);
    const [open, setOpen] = createSignal(false);
    dispose = render(
      () => (
        <Popover
          when={open()}
          anchor={() => trigger}
          place={place}
          portal="dialog"
          onClose={() => setOpen(false)}
          aria-label="Tip"
        >
          {() => <button type="button">OK</button>}
        </Popover>
      ),
      scroller,
    );
    const pop = () => document.querySelector<HTMLElement>('[aria-label="Tip"]');
    setOpen(true);
    flush();
    expect(scroller.contains(pop())).toBe(false);
    expect(dialog.contains(pop())).toBe(true);
    setOpen(false);
    flush();
    expect(dialog.contains(pop())).toBe(true);
    expect(pop()!.getAttribute("aria-hidden")).toBe("true");
    expect(pop()!.getAttribute("data-popover-exiting")).toBe("true");
    expect(pop()!.hasAttribute("inert")).toBe(false);
    await exit();
    expect(pop()).toBeNull();
  });

  it("waits for the browser to move focus on an outside press before restoring it, even when reduced motion exits at once", async () => {
    for (const withWaapi of [true, false]) {
      const waapi = withWaapi ? mockAnimate() : null;
      stubMatchMedia((query) => query.includes("prefers-reduced-motion"));
      try {
        const m = mount();
        m.trigger.focus();
        m.setOpen(true);
        m.opt(1).focus();
        document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        flush();
        expect(document.querySelector("[data-popover]")).toBeNull();
        expect(document.activeElement).toBe(document.body);
        await frame();
        expect(document.activeElement).toBe(m.trigger);
      } finally {
        dispose?.();
        dispose = null;
        document.body.replaceChildren();
        waapi?.restore();
      }
    }
  });

  it("drives WAAPI exit without inert, blurs focus synchronously, guards exiting focus re-entry, and restores focus on settle", () => {
    const { anims, restore } = mockAnimate();
    try {
      const m = mount();
      m.trigger.focus();
      m.setOpen(true);
      const pop = () => document.querySelector<HTMLElement>("[data-popover]");
      expect(pop()).not.toBeNull();
      for (const a of anims.splice(0)) a.finish();
      flush();
      m.opt(1).focus();
      expect(document.activeElement).toBe(m.opt(1));

      anims.length = 0;
      m.setOpen(false);
      expect(pop()!.getAttribute("aria-hidden")).toBe("true");
      expect(pop()!.getAttribute("data-popover-exiting")).toBe("true");
      expect(pop()!.hasAttribute("inert")).toBe(false);
      expect(document.activeElement).toBe(document.body);
      expect(anims.length).toBeGreaterThan(0);

      m.opt(0).focus();
      expect(pop()!.contains(document.activeElement)).toBe(false);

      for (const a of anims.splice(0)) a.finish();
      flush();
      expect(pop()).toBeNull();
      expect(document.activeElement).toBe(m.trigger);

      anims.length = 0;
      m.setOpen(true);
      for (const a of anims.splice(0)) a.finish();
      flush();
      m.opt(1).focus();
      anims.length = 0;
      m.setOpen(false);
      expect(document.activeElement).toBe(document.body);

      m.trigger.focus();
      const tabForward = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      });
      m.trigger.dispatchEvent(tabForward);
      expect(tabForward.defaultPrevented).toBe(true);
      expect(document.activeElement?.textContent).toBe("After");

      const tabBack = new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.activeElement!.dispatchEvent(tabBack);
      expect(tabBack.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(m.trigger);

      for (const a of anims.splice(0)) a.finish();
      flush();
      expect(pop()).toBeNull();

      m.setOpen(true);
      for (const a of anims.splice(0)) a.finish();
      flush();
      m.opt(2).focus();
      anims.length = 0;
      const forwardFromLast = m.tab(false);
      expect(forwardFromLast.defaultPrevented).toBe(true);
      expect(m.open()).toBe(false);
      expect(pop()!.getAttribute("aria-hidden")).toBe("true");
      expect(pop()!.contains(document.activeElement)).toBe(false);
      expect(document.activeElement?.textContent).toBe("After");

      for (const a of anims.splice(0)) a.finish();
      flush();
      expect(pop()).toBeNull();
    } finally {
      restore();
    }
  });

  it("returns focus to the trigger one frame after a choice or a blank outside dismiss, and yields it to a pressed outside control", async () => {
    const { settle, restore } = mockAnimate();
    try {
      const m = mount();
      const pop = () => document.querySelector<HTMLElement>("[data-popover]");
      const after = [...document.querySelectorAll("button")].find(
        (b) => b.textContent === "After",
      )!;
      const openWithFocus = (index: number) => {
        m.setOpen(true);
        settle();
        m.opt(index).focus();
      };

      m.trigger.focus();
      openWithFocus(1);
      m.opt(1).click();
      flush();
      expect(m.open()).toBe(false);
      await frame();
      expect(pop()?.getAttribute("data-popover-exiting")).toBe("true");
      expect(document.activeElement).toBe(m.trigger);
      settle();

      openWithFocus(0);
      const blank = document.createElement("div");
      document.body.append(blank);
      blank.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      flush();
      expect(m.open()).toBe(false);
      await frame();
      expect(pop()).not.toBeNull();
      expect(document.activeElement).toBe(m.trigger);
      settle();

      openWithFocus(2);
      after.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      flush();
      after.focus();
      await frame();
      expect(document.activeElement).toBe(after);
      settle();

      openWithFocus(0);
      after.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      flush();
      await frame();
      expect(document.activeElement).not.toBe(m.trigger);
      settle();

      openWithFocus(0);
      after.disabled = true;
      after.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      flush();
      await frame();
      expect(document.activeElement).toBe(m.trigger);
    } finally {
      restore();
    }
  });

  it("restores focus in a microtask on choice close, closes a non-tabbable details popover on Shift+Tab, and resumes Tab from anchor even with custom returnFocus", async () => {
    const { settle, restore } = mockAnimate();
    try {
      const m = mount();
      m.trigger.focus();
      m.setOpen(true);
      settle();
      m.opt(1).focus();

      m.opt(1).click();
      flush();
      expect(m.open()).toBe(false);
      await Promise.resolve();
      expect(document.activeElement).toBe(m.trigger);
      settle();
    } finally {
      restore();
    }
    const reset = () => {
      dispose?.();
      dispose = null;
      document.body.replaceChildren();
    };
    reset();

    const mountDetails = () => {
      const [open, setOpen] = createSignal(false);
      let input!: HTMLTextAreaElement;
      let trigger!: HTMLButtonElement;
      let after!: HTMLButtonElement;
      dispose = render(
        () => (
          <>
            <textarea ref={(el) => (input = el)} />
            <button type="button">Before</button>
            <button type="button" ref={(el) => (trigger = el)} onClick={() => setOpen(true)}>
              Context
            </button>
            <Popover
              when={open()}
              anchor={() => trigger}
              returnFocus={() => input}
              place={place}
              onClose={() => setOpen(false)}
            >
              {() => (
                <div data-details="" tabindex={-1}>
                  Read-only
                </div>
              )}
            </Popover>
            <button type="button" ref={(el) => (after = el)}>
              After
            </button>
          </>
        ),
        document.body,
      );
      return { open, setOpen, trigger, after };
    };
    const d = mountDetails();
    const details = () => document.querySelector<HTMLElement>("[data-details]")!;
    d.setOpen(true);
    flush();
    details().focus();
    const back = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    details().dispatchEvent(back);
    flush();
    expect([d.open(), back.defaultPrevented, document.activeElement === d.trigger]).toEqual([
      false,
      true,
      true,
    ]);

    d.setOpen(true);
    flush();
    details().focus();
    const forward = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    details().dispatchEvent(forward);
    flush();
    expect([d.open(), forward.defaultPrevented, document.activeElement === d.after]).toEqual([
      false,
      true,
      true,
    ]);
    reset();

    const mountContextStyle = () => {
      const [open, setOpen] = createSignal(true);
      let opener!: HTMLButtonElement;
      let nextBtn!: HTMLButtonElement;
      let anchorSpan!: HTMLSpanElement;
      dispose = render(
        () => (
          <>
            <button type="button" ref={(el) => (opener = el)}>
              Row
            </button>
            <button type="button" ref={(el) => (nextBtn = el)}>
              Next
            </button>
            <span ref={(el) => (anchorSpan = el)} />
            <Popover
              when={open()}
              anchor={() => anchorSpan}
              returnFocus={() => opener}
              place={place}
              onClose={() => setOpen(false)}
            >
              {() => <button type="button">Rename</button>}
            </Popover>
          </>
        ),
        document.body,
      );
      return { open, setOpen, opener, nextBtn };
    };
    const cm = mountContextStyle();
    const rename = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent === "Rename",
      )!;
    rename().focus();
    rename().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
    );
    flush();
    expect([cm.open(), document.activeElement === cm.opener]).toEqual([false, true]);

    cm.setOpen(true);
    flush();
    rename().focus();
    rename().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    );
    flush();
    expect([cm.open(), document.activeElement === cm.nextBtn]).toEqual([false, true]);
  });

  it("reads offsetParent before writing placement styles, observes it, and skips post-placement offsetHeight reflow when WAAPI is available", () => {
    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    const observed: Element[] = [];
    let resize: (entries: Partial<ResizeObserverEntry>[]) => void;
    class SpyResizeObserver {
      constructor(callback: typeof resize) {
        resize = callback;
      }
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", SpyResizeObserver);

    const runCase = (withWaapi: boolean) => {
      observed.length = 0;
      const offsetParentReads: boolean[] = [];
      const offsetHeightReads: boolean[] = [];
      Object.defineProperty(HTMLElement.prototype, "offsetParent", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.hasAttribute("data-popover")) {
            offsetParentReads.push(this.style.left !== "");
          }
          return this.isConnected ? this.parentElement : null;
        },
      });
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.hasAttribute("data-popover")) {
            offsetHeightReads.push(this.style.left !== "");
          }
          return 40;
        },
      });

      const waapi = withWaapi ? mockAnimate() : null;
      try {
        const m = mount();
        m.setOpen(true);
        const pop = document.querySelector<HTMLElement>("[data-popover]")!;
        expect(offsetParentReads).toEqual([false]);
        expect(observed).toContain(pop);
        expect(observed).toContain(document.body);
        expect(offsetHeightReads).toEqual(withWaapi ? [false] : [false, true]);
        resize([{ target: pop, borderBoxSize: [{ inlineSize: pop.offsetWidth, blockSize: 40 }] }]);
        vi.advanceTimersToNextFrame();
        expect(offsetParentReads).toEqual([false]);
        resize([{ target: pop }]);
        resize([{ target: pop }]);
        expect(offsetParentReads).toEqual([false]);
        vi.advanceTimersToNextFrame();
        expect(offsetParentReads).toEqual([false, true]);
      } finally {
        waapi?.restore();
        dispose?.();
        dispose = null;
        document.body.replaceChildren();
        if (offsetHeightDesc) {
          Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeightDesc);
        }
      }
    };

    runCase(true);
    runCase(false);
  });

  it("skips WAAPI, unmounts in 0ms, and restores focus cleanly when motion=none", async () => {
    const waapi = mockAnimate();
    try {
      const [open, setOpen] = createSignal(false);
      let trigger!: HTMLButtonElement;
      dispose = render(
        () => (
          <>
            <button type="button" ref={(el) => (trigger = el)}>
              Trigger
            </button>
            <Popover
              when={open()}
              anchor={() => trigger}
              place={place}
              motion="none"
              onClose={() => setOpen(false)}
            >
              {() => (
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  onClick={() => setOpen(false)}
                >
                  One
                </button>
              )}
            </Popover>
          </>
        ),
        document.body,
      );
      trigger.focus();
      setOpen(true);
      flush();
      const pop = document.querySelector<HTMLElement>("[data-popover]")!;
      expect(pop.getAttribute("data-motion")).toBe("none");
      expect(pop.getAttribute("data-state")).toBe("open");
      expect(waapi.anims).toHaveLength(0);

      const opt = pop.querySelector<HTMLButtonElement>('[role="option"]')!;
      opt.focus();
      opt.click();
      flush();
      expect(document.querySelector("[data-popover]")).toBeNull();
      expect(waapi.anims).toHaveLength(0);
      expect(document.activeElement).toBe(trigger);

      setOpen(true);
      flush();
      document.querySelector<HTMLButtonElement>('[role="option"]')!.focus();
      document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      flush();
      expect(document.querySelector("[data-popover]")).toBeNull();
      await frame();
      expect(document.activeElement).toBe(trigger);
    } finally {
      waapi.restore();
    }
  });

  it("uses fast launched overlay springs (<250ms open, <170ms exit) on pointer popovers", () => {
    const waapi = mockAnimate();
    try {
      const m = mount();
      m.setOpen(true);
      const enterDur = waapi.anims[0]?.duration ?? 0;
      expect(enterDur).toBeGreaterThanOrEqual(210);
      expect(enterDur).toBeLessThan(250);
      waapi.settle();

      m.setOpen(false);
      const exitDur = waapi.anims[0]?.duration ?? 0;
      expect(exitDur).toBeGreaterThanOrEqual(145);
      expect(exitDur).toBeLessThan(170);
      expect(exitDur).toBeLessThan(enterDur);
      waapi.settle();
    } finally {
      waapi.restore();
    }
  });

  it("opens instantly and fades opacity-only on close when instantOpen is set without motion=none", () => {
    const waapi = mockAnimate();
    try {
      const [open, setOpen] = createSignal(false);
      let trigger!: HTMLButtonElement;
      dispose = render(
        () => (
          <>
            <button type="button" ref={(el) => (trigger = el)}>
              Trigger
            </button>
            <Popover
              when={open()}
              anchor={() => trigger}
              place={place}
              instantOpen
              onClose={() => setOpen(false)}
            >
              {() => <div>Menu</div>}
            </Popover>
          </>
        ),
        document.body,
      );

      setOpen(true);
      flush();
      const pop = document.querySelector<HTMLElement>("[data-popover]")!;
      expect(pop.hasAttribute("data-instant-open")).toBe(true);
      expect(pop.getAttribute("data-state")).toBe("open");
      expect(waapi.anims).toHaveLength(0);

      setOpen(false);
      flush();
      expect(document.querySelector("[data-popover]")).toBe(pop);
      expect(waapi.anims.length).toBeGreaterThan(0);
      const hasTransform = waapi.anims.some((anim) =>
        anim.keyframes.some((frame) => "transform" in frame),
      );
      expect(hasTransform).toBe(false);

      setOpen(true);
      flush();
      expect(waapi.anims).toHaveLength(0);
      expect(pop.getAttribute("data-state")).toBe("open");

      setOpen(false);
      flush();
      expect(waapi.anims.length).toBeGreaterThan(0);
      waapi.settle();
      expect(document.querySelector("[data-popover]")).toBeNull();
    } finally {
      waapi.restore();
    }
  });

  it("keeps motion=none dominant over instantOpen for 0ms open and 0ms close", () => {
    const waapi = mockAnimate();
    try {
      const [open, setOpen] = createSignal(false);
      let trigger!: HTMLButtonElement;
      dispose = render(
        () => (
          <>
            <button type="button" ref={(el) => (trigger = el)}>
              Trigger
            </button>
            <Popover
              when={open()}
              anchor={() => trigger}
              place={place}
              motion="none"
              instantOpen
              onClose={() => setOpen(false)}
            >
              {() => <div>Menu</div>}
            </Popover>
          </>
        ),
        document.body,
      );

      setOpen(true);
      flush();
      const pop = document.querySelector<HTMLElement>("[data-popover]")!;
      expect(pop.getAttribute("data-motion")).toBe("none");
      expect(pop.hasAttribute("data-instant-open")).toBe(true);
      expect(waapi.anims).toHaveLength(0);

      setOpen(false);
      flush();
      expect(document.querySelector("[data-popover]")).toBeNull();
      expect(waapi.anims).toHaveLength(0);
    } finally {
      waapi.restore();
    }
  });

  it("removes all listeners attached in the panel ref on cleanup", async () => {
    const added: Array<{
      el: EventTarget;
      type: string;
      listener: EventListenerOrEventListenerObject | null;
      capture: boolean;
    }> = [];
    const removed: Array<{
      el: EventTarget;
      type: string;
      listener: EventListenerOrEventListenerObject | null;
      capture: boolean;
    }> = [];
    const origAdd = EventTarget.prototype.addEventListener;
    const origRemove = EventTarget.prototype.removeEventListener;
    const isCapture = (options?: boolean | AddEventListenerOptions) =>
      typeof options === "boolean" ? options : Boolean(options?.capture);

    const addSpy = vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      added.push({ el: this, type, listener, capture: isCapture(options) });
      return origAdd.call(this, type, listener, options);
    });
    const removeSpy = vi
      .spyOn(EventTarget.prototype, "removeEventListener")
      .mockImplementation(function (
        this: EventTarget,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | EventListenerOptions,
      ) {
        removed.push({ el: this, type, listener, capture: isCapture(options) });
        return origRemove.call(this, type, listener, options);
      });

    try {
      const m = mount();
      m.setOpen(true);
      const pop = document.querySelector<HTMLElement>("[data-popover]")!;
      const attached = added.filter((entry) => entry.el === pop);
      expect(attached.map((entry) => entry.type).sort()).toEqual([
        "click",
        "focusin",
        "focusout",
        "keydown",
        "keydown",
        "mousedown",
        "pointerdown",
      ]);

      m.setOpen(false);
      await exit();
      expect(document.querySelector("[data-popover]")).toBeNull();

      const detached = removed.filter((entry) => entry.el === pop);
      const remaining = attached.filter(
        (entry) =>
          !detached.some(
            (r) =>
              r.type === entry.type && r.listener === entry.listener && r.capture === entry.capture,
          ),
      );
      expect(remaining).toEqual([]);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it("restores editable focus on coarse-pointer Escape while suppressing it on outside pointer dismiss", async () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    const mountCoarse = () => {
      const [open, setOpen] = createSignal(false);
      let input!: HTMLTextAreaElement;
      let trigger!: HTMLButtonElement;
      let itemBtn!: HTMLButtonElement;
      dispose = render(
        () => (
          <>
            <textarea ref={(el) => (input = el)} />
            <button type="button" ref={(el) => (trigger = el)}>
              Open
            </button>
            <Popover
              when={open()}
              anchor={() => trigger}
              returnFocus={() => input}
              place={place}
              motion="none"
              onClose={() => setOpen(false)}
            >
              {() => (
                <button type="button" ref={(el) => (itemBtn = el)}>
                  Action
                </button>
              )}
            </Popover>
          </>
        ),
        document.body,
      );
      return { open, setOpen, input, itemBtn: () => itemBtn };
    };
    const m = mountCoarse();

    m.setOpen(true);
    flush();
    m.itemBtn().focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flush();
    expect(m.open()).toBe(false);
    expect(document.activeElement).toBe(m.input);

    m.setOpen(true);
    flush();
    m.itemBtn().focus();
    const outside = document.createElement("div");
    document.body.append(outside);
    outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flush();
    await frame();
    expect(m.open()).toBe(false);
    expect(document.activeElement).not.toBe(m.input);
  });

  it("skips aria-disabled anchors when focusing MENU_ITEM_FIRST", async () => {
    const [open, setOpen] = createSignal(false);
    let trigger!: HTMLButtonElement;
    let enabledBtn!: HTMLButtonElement;
    dispose = render(
      () => (
        <>
          <button type="button" ref={(el) => (trigger = el)}>
            Open
          </button>
          <Popover
            when={open()}
            anchor={() => trigger}
            place={place}
            motion="none"
            initialFocus={MENU_ITEM_FIRST}
            onClose={() => setOpen(false)}
          >
            {() => (
              <div>
                <a href="https://example.com" aria-disabled="true">
                  Disabled link
                </a>
                <button type="button" ref={(el) => (enabledBtn = el)}>
                  Enabled action
                </button>
              </div>
            )}
          </Popover>
        </>
      ),
      document.body,
    );
    trigger.focus();
    setOpen(true);
    flush();
    await frame();
    expect(document.activeElement).toBe(enabledBtn);
  });

  it("ignores IME keyCode 229 boundary Tab without closing the popover", () => {
    const m = mount();
    m.setOpen(true);
    const last = m.opts().at(-1)!;
    last.focus();
    const imeTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    Object.defineProperty(imeTab, "keyCode", { value: 229 });
    last.dispatchEvent(imeTab);
    expect(imeTab.defaultPrevented).toBe(false);
    expect(m.open()).toBe(true);
  });

  it("marks only explicit pointer-opened popovers with data-pointer-open until the first keyboard event", () => {
    const [open, setOpen] = createSignal(false);
    const [byKeyboard, setByKeyboard] = createSignal<boolean | undefined>(false);
    let trigger!: HTMLButtonElement;
    dispose = render(
      () => (
        <>
          <button type="button" ref={(el) => (trigger = el)}>
            Open
          </button>
          <Popover
            when={open()}
            anchor={() => trigger}
            place={place}
            byKeyboard={byKeyboard()}
            onClose={() => setOpen(false)}
          >
            {() => <button type="button">Option</button>}
          </Popover>
        </>
      ),
      document.body,
    );

    setByKeyboard(false);
    setOpen(true);
    flush();
    const panel = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(panel.getAttribute("data-pointer-open")).toBe("true");

    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    flush();
    expect(panel.getAttribute("data-pointer-open")).toBeNull();

    setOpen(false);
    flush();
    setByKeyboard(true);
    setOpen(true);
    flush();
    const kbdPanel = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(kbdPanel.getAttribute("data-pointer-open")).toBeNull();

    setOpen(false);
    flush();
    setByKeyboard(undefined);
    setOpen(true);
    flush();
    const defaultPanel = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(defaultPanel.getAttribute("data-pointer-open")).toBeNull();
  });

  it("portals inside an enclosing dialog for portal='dialog' and into document.body for boolean portal", async () => {
    const [openDialog, setOpenDialog] = createSignal(false);
    const [openBody, setOpenBody] = createSignal(false);
    let dialogEl!: HTMLDivElement;
    let triggerDialog!: HTMLButtonElement;
    let triggerBody!: HTMLButtonElement;
    dispose = render(
      () => (
        <div ref={(el) => (dialogEl = el)} role="dialog" aria-modal="true">
          <button
            type="button"
            ref={(el) => (triggerDialog = el)}
            onClick={() => setOpenDialog(true)}
          >
            Modal menu
          </button>
          <Popover
            when={openDialog()}
            anchor={() => triggerDialog}
            place={place}
            portal="dialog"
            onClose={() => setOpenDialog(false)}
          >
            {() => <div role="menu">Inside</div>}
          </Popover>
          <button type="button" ref={(el) => (triggerBody = el)} onClick={() => setOpenBody(true)}>
            Drawer menu
          </button>
          <Popover
            when={openBody()}
            anchor={() => triggerBody}
            place={place}
            portal
            onClose={() => setOpenBody(false)}
          >
            {() => <div role="menu">Body</div>}
          </Popover>
        </div>
      ),
      document.body,
    );
    triggerDialog.click();
    flush();
    const modalPanel = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(dialogEl.contains(modalPanel)).toBe(true);
    setOpenDialog(false);
    flush();
    await exit();

    triggerBody.click();
    flush();
    const bodyPanel = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(dialogEl.contains(bodyPanel)).toBe(false);
    expect(document.body.contains(bodyPanel)).toBe(true);
  });

  it("absorbs outside clicks on a pointerdown-latched backdrop, cancels on pointercancel, dismisses on contextmenu, and drops data-active on exit", async () => {
    const [open, setOpen] = createSignal(false);
    let trigger!: HTMLButtonElement;
    dispose = render(
      () => (
        <>
          <button type="button" ref={(el) => (trigger = el)}>
            Open
          </button>
          <Popover
            when={open()}
            anchor={() => trigger}
            place={place}
            portal
            backdrop="mobile-dim"
            onClose={() => setOpen(false)}
          >
            {() => <button type="button">Item</button>}
          </Popover>
        </>
      ),
      document.body,
    );

    setOpen(true);
    flush();
    const backdrop = () => document.querySelector<HTMLElement>("[data-popover-backdrop]");
    expect(backdrop()).not.toBeNull();
    expect(backdrop()!.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop()!.getAttribute("data-active")).toBe("true");
    expect(backdrop()!.getAttribute("data-backdrop-scrim")).toBe("mobile-dim");
    expect(backdrop()!.hasAttribute("data-gesture-ignore")).toBe(true);

    backdrop()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    flush();
    expect(untrack(open)).toBe(true);

    backdrop()!.dispatchEvent(new Event("pointercancel", { bubbles: true }));
    backdrop()!.click();
    flush();
    expect(untrack(open)).toBe(true);

    backdrop()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    backdrop()!.dispatchEvent(mousedown);
    expect(mousedown.defaultPrevented).toBe(true);
    backdrop()!.click();
    flush();
    expect(untrack(open)).toBe(false);
    expect(backdrop()?.getAttribute("data-active")).toBeNull();
    await exit();
    expect(backdrop()).toBeNull();

    setOpen(true);
    flush();
    const ctx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    backdrop()!.dispatchEvent(ctx);
    flush();
    expect(ctx.defaultPrevented).toBe(true);
    expect(untrack(open)).toBe(false);
  });

  it("omits the backdrop for passthrough popovers and places an inner backdrop inside enclosing dialogs for portal='dialog'", () => {
    const [passOpen, setPassOpen] = createSignal(true);
    const [nestedOpen, setNestedOpen] = createSignal(true);
    let dialogEl!: HTMLDivElement;
    let triggerA!: HTMLButtonElement;
    let triggerB!: HTMLButtonElement;
    dispose = render(
      () => (
        <>
          <button type="button" ref={(el) => (triggerA = el)}>
            Suggest
          </button>
          <Popover
            when={passOpen()}
            anchor={() => triggerA}
            place={place}
            backdrop="none"
            motion="none"
            onClose={() => setPassOpen(false)}
          >
            {() => <div>Suggestions</div>}
          </Popover>
          <div ref={(el) => (dialogEl = el)} role="dialog" aria-modal="true">
            <button type="button" ref={(el) => (triggerB = el)}>
              Nested
            </button>
            <Popover
              when={nestedOpen()}
              anchor={() => triggerB}
              place={place}
              portal="dialog"
              motion="none"
              onClose={() => setNestedOpen(false)}
            >
              {() => <button type="button">Option</button>}
            </Popover>
          </div>
        </>
      ),
      document.body,
    );

    const backdrops = document.querySelectorAll<HTMLElement>("[data-popover-backdrop]");
    expect(backdrops).toHaveLength(1);
    expect(dialogEl.contains(backdrops[0]!)).toBe(true);

    backdrops[0]!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(untrack(nestedOpen)).toBe(true);
    backdrops[0]!.click();
    flush();
    expect(untrack(nestedOpen)).toBe(false);

    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    flush();
    expect(untrack(passOpen)).toBe(false);
  });

  it("stops pointerdown, mousedown, click, and contextmenu on the absorbing backdrop from bubbling to delegated portal ancestors", () => {
    const [open, setOpen] = createSignal(true);
    const parentPointerDown = vi.fn();
    const parentMouseDown = vi.fn();
    const parentClick = vi.fn();
    let trigger!: HTMLButtonElement;
    dispose = render(
      () => (
        <div onPointerDown={parentPointerDown} onMouseDown={parentMouseDown} onClick={parentClick}>
          <button type="button" ref={(el) => (trigger = el)}>
            Open
          </button>
          <Popover
            when={open()}
            anchor={() => trigger}
            place={place}
            portal
            motion="none"
            onClose={() => setOpen(false)}
          >
            {() => <button type="button">Option</button>}
          </Popover>
        </div>
      ),
      document.body,
    );
    flush();

    const backdrop = document.querySelector<HTMLElement>("[data-popover-backdrop]")!;
    backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    backdrop.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
    );
    backdrop.click();
    flush();
    expect(untrack(open)).toBe(false);
    expect([
      parentPointerDown.mock.calls.length,
      parentMouseDown.mock.calls.length,
      parentClick.mock.calls.length,
    ]).toEqual([0, 0, 0]);
  });
});
