import {
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  flush,
  onCleanup,
  untrack,
} from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindDialog,
  createDeferredClose,
  createDragDismissal,
  createExitVariant,
  forwardKeyDown,
  resolveDialogExitMs,
  type DialogExitVariant,
} from "./dialog";
import { stubFrames } from "../../test/domStubs";
import {
  attachFocusTrap,
  bindOverlay,
  isModalOpen,
  modalLayers,
  wrapFocus,
  type ModalOfflineMeta,
} from "./overlay";
import {
  createEnterPhase,
  createPresence,
  MODAL_EXIT_MS,
  PRESENCE_EXIT_MS,
  PROMOTE_EXIT_MS,
  SHEET_EXIT_MS,
} from "../motion/presence";
import { must } from "../../test/assert";

let active: FakeElement;
class FakeElement {
  parent: FakeElement | null = null;
  children: FakeElement[] = [];
  hidden = false;
  tabIndex: number;
  #inert = false;
  #events = new EventTarget();
  readonly tagName: string;
  readonly attributes: Record<string, number | string | true>;
  constructor(tagName: string, attributes: Record<string, number | string | true> = {}) {
    this.tagName = tagName;
    this.attributes = attributes;
    this.tabIndex = typeof attributes.tabindex === "number" ? attributes.tabindex : 0;
  }
  get ownerDocument() {
    return document;
  }
  get inert() {
    return this.#inert;
  }
  set inert(next: boolean) {
    this.#inert = next;
    if (next && this.contains(active)) active = body;
  }
  get isRendered(): boolean {
    return !this.hidden && (this === body || Boolean(this.parent?.isRendered));
  }
  get isConnected(): boolean {
    return this === body || Boolean(this.parent?.isConnected);
  }
  get offsetParent(): FakeElement | null {
    return this.isRendered ? this.parent : null;
  }
  append(...children: FakeElement[]) {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
    return this;
  }
  remove() {
    if (this.contains(active)) active = body;
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  contains(other: unknown): boolean {
    return other === this || this.children.some((c) => c.contains(other));
  }
  closest(selector: "[inert]" | '[aria-hidden="true"]'): FakeElement | null {
    const hit = selector === "[inert]" ? this.inert : this.attributes["aria-hidden"] === "true";
    return hit ? this : (this.parent?.closest(selector) ?? null);
  }
  hasAttribute(name: string) {
    return name in this.attributes;
  }
  getAttribute(name: string) {
    return name in this.attributes ? String(this.attributes[name]) : null;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  descendants(): FakeElement[] {
    return this.children.flatMap((c) => [c, ...c.descendants()]);
  }
  matches(selector: string) {
    return selector === ":disabled" && this.hasAttribute("disabled");
  }
  querySelectorAll(): FakeElement[] {
    return this.children.flatMap((c) => [
      ...(c.tagName === "DIV" ? [] : [c]),
      ...c.querySelectorAll(),
    ]);
  }
  focus() {
    focusFake(this);
  }
  blur() {
    if (active === this) active = body;
  }
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) {
    this.#events.addEventListener(type, listener, options);
  }
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) {
    this.#events.removeEventListener(type, listener, options);
  }
  dispatchEvent(event: Event) {
    return this.#events.dispatchEvent(event);
  }
}

function focusFake(el: FakeElement) {
  if (!el.offsetParent || el.closest("[inert]") || el.hasAttribute("disabled")) return;
  const from = active;
  active = el;
  const ev = new Event("focusin");
  Object.defineProperty(ev, "target", { value: el });
  Object.defineProperty(ev, "relatedTarget", { value: from === body ? null : from });
  events.dispatchEvent(ev);
}

const asEl = (el: FakeElement) => el as unknown as HTMLElement;
let body: FakeElement;
let root: FakeElement;
let coarse: boolean;
let reducedMotion: boolean;
let events: EventTarget;
let frames: ReturnType<typeof stubFrames>;
let disposers: (() => void)[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("HTMLElement", FakeElement);
  body = new FakeElement("BODY");
  root = new FakeElement("DIV");
  body.append(root);
  active = body;
  coarse = false;
  reducedMotion = false;
  events = new EventTarget();
  frames = stubFrames();
  disposers = [];
  vi.stubGlobal("window", {
    matchMedia: (q: string) => ({
      matches: q.includes("prefers-reduced-motion") ? reducedMotion : coarse,
    }),
  });
  vi.stubGlobal("document", {
    body,
    get activeElement() {
      return active;
    },
    getElementById: (id: string) => (id === "root" ? root : null),
    querySelector: (sel: string) => {
      const bare = /^\[([\w-]+)\]$/.exec(sel);
      if (bare?.[1]) return body.descendants().find((el) => el.hasAttribute(bare[1]!)) ?? null;
      const [, name, value] = /^\[([\w-]+)="([^"]*)"\]$/.exec(sel) ?? [];
      return (
        body.descendants().find((el) => name !== undefined && el.getAttribute(name) === value) ??
        null
      );
    },
    querySelectorAll: (sel: string) => {
      const [, name, value] = /^\[([\w-]+)="([^"]*)"\]$/.exec(sel) ?? [];
      return body
        .descendants()
        .filter((el) => name !== undefined && el.getAttribute(name) === value);
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
});

afterEach(() => {
  for (const dispose of disposers.toReversed()) dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const pageHidden = () => root.getAttribute("aria-hidden") === "true";
const key = (name: string, init: Partial<KeyboardEvent> = {}) => {
  const ev = Object.assign(new Event("keydown", { cancelable: true }), { key: name, ...init });
  events.dispatchEvent(ev);
  return ev;
};
const focusIn = (parent: FakeElement, tag = "BUTTON") => {
  const el = new FakeElement(tag);
  parent.append(el);
  el.focus();
  return el;
};

function mountDialog(
  opts: {
    contents?: FakeElement[];
    returnFocus?: () => FakeElement | null;
    restoreFocus?: () => boolean;
    initialFocus?: () => FakeElement | null | undefined;
    passKey?: (e: KeyboardEvent) => boolean;
    offline?: ModalOfflineMeta;
  } = {},
) {
  const host = new FakeElement("DIV");
  const panel = new FakeElement("DIV").append(...(opts.contents ?? [new FakeElement("BUTTON")]));
  host.append(panel);
  body.append(host);
  const [isOpen, setOpen] = createSignal(false);
  let veto = false;
  let close!: ReturnType<typeof bindDialog>;
  createRoot((dispose) => {
    disposers.push(dispose);
    onCleanup(() => host.remove());
    close = bindDialog({
      isOpen,
      host: () => asEl(host),
      panel: () => asEl(panel),
      returnFocus: () => opts.returnFocus?.() as unknown as HTMLElement | null | undefined,
      restoreFocus: opts.restoreFocus,
      initialFocus: opts.initialFocus
        ? () => opts.initialFocus!() as unknown as HTMLElement | null | undefined
        : undefined,
      passKey: opts.passKey,
      offline: opts.offline,
      onClose: () => {
        if (!veto) setOpen(false);
      },
    });
    createRenderEffect(isOpen, (open) => {
      host.inert = !open;
    });
  });
  flush();
  return {
    host,
    panel,
    contents: opts.contents ?? panel.children,
    isOpen,
    setOpen: (next: boolean) => {
      setOpen(next);
      flush();
    },
    open: () => (setOpen(true), flush(), frames.flush()),
    close: () => (close("dismiss"), flush(), frames.flush()),
    escape: () => (key("Escape"), flush(), frames.flush()),
    refuse: (next: boolean) => (veto = next),
  };
}

describe("bindDialog focus and stacking", () => {
  it("moves focus in on the first frame, hides page after focus leaves, traps focus, and restores opener", () => {
    const opener = focusIn(root);
    const dialog = mountDialog();
    dialog.setOpen(true);
    expect([pageHidden(), isModalOpen(), active]).toEqual([false, true, opener]);
    frames.flush();
    expect([pageHidden(), active]).toEqual([true, dialog.panel]);
    opener.focus();
    expect(active).toBe(dialog.panel);
    dialog.escape();
    expect([pageHidden(), active]).toEqual([false, opener]);
  });

  it("handles coarse-pointer rules, refused Escape, restoreFocus:false, and rapid close-before-focus", () => {
    const field = focusIn(root, "TEXTAREA");
    coarse = true;
    const dialog = mountDialog();
    dialog.open();
    dialog.close();
    expect(active).toBe(body);

    dialog.open();
    dialog.refuse(true);
    dialog.escape();
    expect(dialog.isOpen()).toBe(true);
    dialog.refuse(false);
    dialog.setOpen(false);
    frames.flush();
    expect(active).toBe(body);

    field.focus();
    dialog.open();
    dialog.escape();
    expect(active).toBe(field);

    coarse = false;
    field.focus();
    for (let i = 0; i < 3; i++) {
      dialog.setOpen(true);
      dialog.close();
      expect([pageHidden(), isModalOpen(), active]).toEqual([false, false, field]);
    }

    const noRestore = mountDialog({ restoreFocus: () => false });
    noRestore.open();
    noRestore.close();
    expect(active).toBe(body);

    const opener = focusIn(root);
    const composer = new FakeElement("TEXTAREA");
    root.append(composer);
    const queued = mountDialog({ returnFocus: () => opener });
    queued.open();
    queued.setOpen(false);
    requestAnimationFrame(() => {
      composer.focus();
      return 0;
    });
    frames.flush();
    expect(active).toBe(composer);
  });

  it.each<[string, (opener: FakeElement) => void]>([
    ["disconnected", (o) => o.remove()],
    ["hidden", (o) => (o.hidden = true)],
    ["disabled", (o) => (o.attributes.disabled = true)],
    ["inert", (o) => (o.parent!.inert = true)],
  ])("skips a %s opener", (_label, change) => {
    const pane = new FakeElement("DIV");
    root.append(pane);
    const opener = focusIn(pane);
    const dialog = mountDialog();
    dialog.open();
    change(opener);
    dialog.escape();
    expect(active).toBe(body);
  });

  it("returns focus to a moved data-focus-key utility twin and skips aria-hidden ghosts", () => {
    const from = new FakeElement("DIV");
    const to = new FakeElement("DIV");
    root.append(from);
    const opener = new FakeElement("BUTTON", { "data-focus-key": "settings" });
    from.append(opener);
    opener.focus();
    const dialog = mountDialog({ returnFocus: () => opener });
    dialog.open();
    from.remove();
    const ghostWrap = new FakeElement("DIV", { "aria-hidden": "true" });
    ghostWrap.append(new FakeElement("BUTTON", { "data-focus-key": "settings" }));
    const twin = new FakeElement("BUTTON", { "data-focus-key": "settings" });
    to.append(twin);
    root.append(ghostWrap, to);
    dialog.escape();
    expect(active).toBe(twin);
  });

  it("returns to covered dialog, hands opener across back-to-back dialogs, and releases on dispose", () => {
    const opener = focusIn(root);
    const lower = mountDialog();
    lower.open();
    must(lower.contents[0]).focus();
    const upper = mountDialog();
    upper.open();
    expect([lower.host.inert, active]).toEqual([true, upper.panel]);
    upper.escape();
    expect([lower.host.inert, pageHidden(), active]).toEqual([false, true, lower.contents[0]]);

    const next = mountDialog();
    lower.setOpen(false);
    active = must(lower.contents[0]);
    next.setOpen(true);
    frames.flush();
    next.escape();
    expect(active).toBe(opener);

    const solo = mountDialog();
    solo.open();
    disposers.pop()!();
    frames.flush();
    expect([isModalOpen(), pageHidden(), active]).toEqual([false, false, opener]);
  });

  it("restores to the latest return target when it changes while open", () => {
    const first = focusIn(root);
    const second = new FakeElement("BUTTON");
    root.append(second);
    let target = first;
    const dialog = mountDialog({ returnFocus: () => target });
    dialog.open();
    target = second;
    dialog.escape();
    expect(active).toBe(second);
  });

  it.each([true, false])(
    "returns to a persistent search field or the dismissed popover's trigger (persistent %s)",
    (persistent) => {
      const trigger = new FakeElement("BUTTON");
      root.append(trigger);
      const popover = new FakeElement("DIV");
      body.append(popover);
      const input = focusIn(popover, "INPUT");
      createRoot((dispose) => {
        disposers.push(dispose);
        bindOverlay({
          modal: false,
          persistent,
          contains: (el) => popover.contains(el),
          opener: () => asEl(trigger),
          onClose: () => popover.remove(),
        });
      });
      const dialog = mountDialog();
      dialog.open();
      dialog.escape();
      expect(active).toBe(persistent ? input : trigger);
    },
  );

  it("handles initialFocus including shadow roots and falls back when target is outside", () => {
    const innerHost = new FakeElement("DIV");
    const textarea = new FakeElement("TEXTAREA");
    Object.defineProperty(textarea, "parentNode", { value: { parentNode: null, host: innerHost } });
    textarea.parent = innerHost;
    const dialog = mountDialog({ contents: [innerHost], initialFocus: () => textarea });
    dialog.open();
    expect(active).toBe(textarea);

    const outside = new FakeElement("BUTTON");
    root.append(outside);
    const bad = mountDialog({ initialFocus: () => outside });
    bad.open();
    expect(active).toBe(bad.panel);
  });

  it("includes interactive global top-layer notice buttons in modal Tab wrapping", () => {
    const first = new FakeElement("BUTTON");
    const second = new FakeElement("BUTTON");
    const dialog = mountDialog({ contents: [first, second] });
    const globalHost = new FakeElement("DIV", { "data-global-notices": "" });
    const openHosts = new FakeElement("BUTTON");
    globalHost.append(openHosts);
    body.append(globalHost);

    dialog.open();
    second.focus();
    const fwdToNotice = key("Tab");
    expect([fwdToNotice.defaultPrevented, active]).toEqual([true, openHosts]);

    const fwdWrap = key("Tab");
    expect([fwdWrap.defaultPrevented, active]).toEqual([true, first]);

    const backToNotice = key("Tab", { shiftKey: true });
    expect([backToNotice.defaultPrevented, active]).toEqual([true, openHosts]);

    const backToPanel = key("Tab", { shiftKey: true });
    expect([backToPanel.defaultPrevented, active]).toEqual([true, second]);
  });

  it("includes interactive global top-layer notice buttons in drawer attachFocusTrap Tab wrapping", () => {
    const aside = new FakeElement("ASIDE");
    const first = new FakeElement("BUTTON");
    const second = new FakeElement("BUTTON");
    aside.append(first, second);
    const main = new FakeElement("MAIN");
    const globalHost = new FakeElement("DIV", { "data-global-notices": "" });
    const retry = new FakeElement("BUTTON");
    globalHost.append(retry);
    body.append(aside, main, globalHost);

    const stop = attachFocusTrap({
      allowed: () => asEl(aside),
      blocked: () => asEl(main),
    });
    disposers.push(stop);

    second.focus();
    const fwdToNotice = key("Tab");
    expect([fwdToNotice.defaultPrevented, active]).toEqual([true, retry]);

    const fwdWrap = key("Tab");
    expect([fwdWrap.defaultPrevented, active]).toEqual([true, first]);

    const backToNotice = key("Tab", { shiftKey: true });
    expect([backToNotice.defaultPrevented, active]).toEqual([true, retry]);

    const backToDrawer = key("Tab", { shiftKey: true });
    expect([backToDrawer.defaultPrevented, active]).toEqual([true, second]);
  });

  it("tracks modal stacking order reactively in modalLayers across stacked overlays", () => {
    const [lowerHost, setLowerHost] = createSignal<string | null>("srv_mini");
    const [upperPane, setUpperPane] = createSignal(false);
    const lower = mountDialog({ offline: { hostId: lowerHost } });
    const upper = mountDialog({
      offline: { hostId: () => "srv_gpu", hasOwnOfflinePane: upperPane },
    });
    expect(modalLayers()).toHaveLength(0);
    lower.open();
    expect(modalLayers().at(-1)?.panel?.()).toBe(asEl(lower.panel));
    expect(modalLayers().at(-1)?.offline?.hostId?.()).toBe("srv_mini");
    setLowerHost("srv_dev");
    flush();
    expect(modalLayers().at(-1)?.offline?.hostId?.()).toBe("srv_dev");
    upper.open();
    expect(modalLayers().at(-1)?.panel?.()).toBe(asEl(upper.panel));
    expect(modalLayers().at(-1)?.offline?.hostId?.()).toBe("srv_gpu");
    expect(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.()).toBe(false);
    setUpperPane(true);
    flush();
    expect(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.()).toBe(true);
    upper.close();
    expect(modalLayers().at(-1)?.panel?.()).toBe(asEl(lower.panel));
    expect(modalLayers().at(-1)?.offline?.hostId?.()).toBe("srv_dev");
    lower.close();
    expect(modalLayers()).toHaveLength(0);
  });

  it("ignores IME composition keys (isComposing and keyCode 229) when tracking panel keyboard intent", () => {
    const field = focusIn(root, "TEXTAREA");
    coarse = true;
    const dialog = mountDialog();
    const panelKey = (name: string, init: { isComposing?: boolean; keyCode?: number } = {}) => {
      dialog.panel.dispatchEvent(
        Object.assign(new Event("keydown", { cancelable: true }), { key: name, ...init }),
      );
    };

    dialog.open();
    panelKey("Enter", { isComposing: true });
    dialog.close();
    expect(active).toBe(body);

    field.focus();
    dialog.open();
    panelKey("Enter", { keyCode: 229 });
    dialog.close();
    expect(active).toBe(body);

    field.focus();
    dialog.open();
    panelKey(" ", { keyCode: 229 });
    dialog.close();
    expect(active).toBe(body);

    field.focus();
    dialog.open();
    panelKey("Enter", { isComposing: false, keyCode: 13 });
    dialog.close();
    expect(active).toBe(field);

    dialog.open();
    panelKey("Enter", { isComposing: false, keyCode: 13 });
    dialog.panel.dispatchEvent(new Event("pointerdown"));
    dialog.close();
    expect(active).toBe(body);
  });
});

describe("Tab trap and passKey", () => {
  it("wraps Tab at ends, respects media/iframe focus edges, honors passKey, and ignores handled Tab", () => {
    const edge = () => new FakeElement("SPAN", { "data-focus-edge": true, tabindex: 0 });
    const btn = new FakeElement("BUTTON");
    const frame = new FakeElement("IFRAME", { tabindex: 0 });
    const { open, panel } = mountDialog({ contents: [edge(), btn, frame, edge()] });
    open();
    frame.focus();
    expect(key("Tab").defaultPrevented).toBe(false);
    wrapFocus(asEl(panel), "end");
    expect(active).toBe(btn);
    expect(key("Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(active).toBe(frame);

    const term = new FakeElement("TEXTAREA");
    const other = new FakeElement("BUTTON");
    const pass = mountDialog({ contents: [other, term], passKey: () => active === term });
    pass.open();
    term.focus();
    expect([key("Escape").defaultPrevented, key("Tab").defaultPrevented, pass.isOpen()]).toEqual([
      false,
      false,
      true,
    ]);
    other.focus();
    const handled = Object.assign(new Event("keydown", { cancelable: true }), { key: "Tab" });
    handled.preventDefault();
    events.dispatchEvent(handled);
    expect(active).toBe(other);
    expect(key("Escape").defaultPrevented).toBe(true);
    flush();
    expect(pass.isOpen()).toBe(false);
  });

  it("swaps popover/sheet responsively and closes sheet turning into popover under a dialog", () => {
    const trigger = focusIn(root);
    const host = new FakeElement("DIV").append(new FakeElement("DIV"));
    body.append(host);
    const [open, setOpen] = createSignal(false);
    const [isShort, setShort] = createSignal(false);
    const surface = () => (open() ? (isShort() ? "sheet" : "popover") : "closed");
    createRoot((dispose) => {
      disposers.push(dispose);
      const isSheetOpen = createMemo(() => surface() === "sheet");
      bindDialog({
        isOpen: isSheetOpen,
        host: () => asEl(host),
        panel: () => asEl(must(host.children[0])),
        returnFocus: () => asEl(trigger),
        onClose: () => setOpen(false),
      });
      createEffect(
        () => surface() === "popover",
        (isPopover) => {
          if (!isPopover) return undefined;
          return bindOverlay({
            modal: false,
            contains: () => false,
            onClose: () => {
              if (untrack(surface) === "popover") setOpen(false);
            },
          });
        },
      );
    });
    flush();
    setOpen(true);
    flush();
    frames.flush();
    expect([untrack(surface), pageHidden()]).toEqual(["popover", false]);
    setShort(true);
    flush();
    frames.flush();
    expect([untrack(surface), pageHidden()]).toEqual(["sheet", true]);
    mountDialog().open();
    setShort(false);
    flush();
    expect([untrack(open), pageHidden()]).toEqual([false, true]);
  });
});

describe("lifecycle helpers", () => {
  it("runs enter phase after two frames, immediately when immediate, and cancels cleanly", () => {
    const [mounted, setMounted] = createSignal(false);
    const [visible, setVisible] = createSignal(false);
    let entered!: () => boolean;
    createRoot((dispose) => {
      disposers.push(dispose);
      entered = createEnterPhase({ mounted, visible, immediate: () => false });
    });
    flush();
    setMounted(true);
    setVisible(true);
    flush();
    expect(entered()).toBe(false);
    frames.flush();
    flush();
    expect(entered()).toBe(false);
    frames.flush();
    flush();
    expect(entered()).toBe(true);
    setVisible(false);
    flush();
    setVisible(true);
    flush();
    expect(entered()).toBe(true);
  });

  it("defers drag dismissal, withholds keys while leaving, and cancels on catch/dispose", () => {
    const [isOpen, setOpen] = createSignal(true);
    const onClose = vi.fn(() => setOpen(false));
    const dismissal = createRoot(
      (dispose) => (disposers.push(dispose), createDragDismissal(isOpen, onClose)),
    );
    flush();
    const onKey = vi.fn();
    const fwd = forwardKeyDown(() => onKey, dismissal.isActive);
    dismissal.start(200);
    flush();
    fwd({ key: "Enter" } as Parameters<typeof fwd>[0]);
    expect(onKey).not.toHaveBeenCalled();
    dismissal.cancel();
    flush();
    fwd({ key: "Enter" } as Parameters<typeof fwd>[0]);
    expect(onKey).toHaveBeenCalledTimes(1);
    dismissal.start(200);
    flush();
    vi.advanceTimersByTime(200);
    flush();
    expect([onClose.mock.calls.length, untrack(isOpen)]).toEqual([1, false]);
  });

  it("resolves and latches promote vs dismiss exit timings including reduced motion", () => {
    expect([
      resolveDialogExitMs({ sheet: false }),
      resolveDialogExitMs({ sheet: true }),
      resolveDialogExitMs({ sheet: false, motion: "none" }),
      resolveDialogExitMs({ sheet: true, motion: "none" }),
      resolveDialogExitMs({ sheet: false, exitVariant: "promote", motion: "none" }),
      resolveDialogExitMs({ sheet: false, exitVariant: "promote" }),
    ]).toEqual([MODAL_EXIT_MS, SHEET_EXIT_MS, 0, 0, 0, PROMOTE_EXIT_MS]);
    reducedMotion = true;
    expect([
      resolveDialogExitMs({ sheet: false }),
      resolveDialogExitMs({ sheet: true }),
      resolveDialogExitMs({ sheet: true, exitVariant: "promote" }),
      resolveDialogExitMs({ sheet: true, exitMs: 0 }),
    ]).toEqual([0, PRESENCE_EXIT_MS, 0, 0]);
    reducedMotion = false;

    const [open, setOpen] = createSignal(true);
    const [variant, setVariant] = createSignal<DialogExitVariant>("dismiss");
    let presence!: ReturnType<typeof createPresence>;
    let activeExit!: ReturnType<typeof createExitVariant>;
    createRoot((dispose) => {
      disposers.push(dispose);
      presence = createPresence(open, () =>
        resolveDialogExitMs({ sheet: false, exitVariant: untrack(variant) }),
      );
      activeExit = createExitVariant(presence.exiting, variant);
    });
    flush();
    setVariant("promote");
    setOpen(false);
    flush();
    setVariant("dismiss");
    flush();
    vi.advanceTimersByTime(249);
    flush();
    expect([presence.mounted(), activeExit()]).toEqual([true, "promote"]);
    vi.advanceTimersByTime(1);
    flush();
    expect([presence.mounted(), activeExit()]).toEqual([false, undefined]);
  });

  it("defers close by two frames, deduplicates handoff, and cancels on error or cleanup", () => {
    let cleanup!: () => void;
    const deferred = createRoot((dispose) => ((cleanup = dispose), createDeferredClose()));
    const log: string[] = [];
    expect(
      deferred.handoff(
        () => log.push("commit"),
        () => log.push("close"),
      ),
    ).toBe(true);
    expect(
      deferred.handoff(
        () => log.push("dup"),
        () => log.push("dup-close"),
      ),
    ).toBe(false);
    frames.flush();
    expect(log).toEqual(["commit"]);
    frames.flush();
    expect(log).toEqual(["commit", "close"]);
    expect(() =>
      deferred.handoff(
        () => {
          throw new Error("boom");
        },
        () => log.push("never"),
      ),
    ).toThrow("boom");
    expect(deferred.pending()).toBe(false);
    deferred.schedule(() => log.push("drop"));
    cleanup();
    frames.flush();
    frames.flush();
    expect(log).toEqual(["commit", "close"]);
  });
});
