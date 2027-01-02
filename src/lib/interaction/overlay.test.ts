import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createOverlayRegistry, escapeStepsBack, tabbableIn } from "./overlay";

interface FakeNode {
  name: string;
  focus: (options?: FocusOptions) => void;
  blur: () => void;
  contains: (other: unknown) => boolean;
}

function setup() {
  const target = new EventTarget();
  let current = new Event("none");
  const listeners: [string, EventListener, boolean][] = [];
  let active: FakeNode | null = null;
  const inRoot = new Set<unknown>();
  const root = {
    hidden: null as string | null,
    inert: false,
    contains: (other: unknown) => inRoot.has(other),
    setAttribute: (name: string, value: string) => {
      if (name === "aria-hidden") root.hidden = value;
    },
    removeAttribute: (name: string) => {
      if (name === "aria-hidden") root.hidden = null;
    },
  };
  const focusIn = (next: FakeNode, from: FakeNode | null = active) => {
    active = next;
    const event = new Event("focusin");
    Object.defineProperty(event, "target", { value: next });
    Object.defineProperty(event, "relatedTarget", { value: from });
    target.dispatchEvent(event);
  };
  const node = (name: string, children: FakeNode[] = []): FakeNode => {
    const self: FakeNode = Object.assign(new EventTarget(), {
      name,
      focus: () => focusIn(self),
      blur: () => {
        if (active === self) active = null;
      },
      contains: (other: unknown) => other === self || children.some((c) => c.contains(other)),
    });
    return self;
  };
  const rooted = (name: string) => {
    const el = node(name);
    inRoot.add(el);
    return el;
  };
  const registry = createOverlayRegistry(
    () =>
      ({
        defaultView: { Element: EventTarget, HTMLElement: EventTarget },
        get activeElement() {
          return active;
        },
        addEventListener: (type: string, l: EventListener, cap?: boolean) => {
          listeners.push([type, l, cap === true]);
          target.addEventListener(type, l);
        },
        removeEventListener: (type: string, l: EventListener, cap?: boolean) => {
          const i = listeners.findIndex(
            ([t, fn, c]) => t === type && fn === l && c === (cap === true),
          );
          if (i >= 0) {
            listeners.splice(i, 1);
            target.removeEventListener(type, l);
          }
        },
      }) as unknown as Document,
    () => root,
  );
  const key = (
    name: string,
    { target: on, ...init }: Partial<Omit<KeyboardEvent, "keyCode">> & { keyCode?: number } = {},
    prevented = false,
  ) => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key: name,
      repeat: false,
      isComposing: false,
      keyCode: 0,
      ...init,
    });
    if (on) {
      Object.defineProperty(event, "target", { value: on });
      if (!init.composedPath) event.composedPath = () => [on];
    }
    if (prevented) event.preventDefault();
    current = event;
    target.dispatchEvent(event);
    return event;
  };
  const press = (on: string, init: Partial<PointerEvent> = {}) => {
    const event = Object.assign(new Event("pointerdown", { cancelable: true }), init);
    Object.defineProperty(event, "target", { value: Object.assign(new EventTarget(), { id: on }) });
    target.dispatchEvent(event);
    return event;
  };
  const closed: string[] = [];
  const preventedAtCallback: boolean[] = [];
  const popover = (name: string, inside: string[] = []) => {
    let remove = () => {};
    remove = registry.add({
      modal: false,
      contains: (el) => inside.includes(el.id),
      onClose: (r) => {
        closed.push(`${name}:${r}`);
        remove();
      },
    });
    return remove;
  };
  const modal = (name: string, refuse = false) => {
    const remove = registry.add({
      modal: true,
      onClose: (r) => {
        preventedAtCallback.push(current.defaultPrevented);
        closed.push(`${name}:${r}`);
        if (!refuse) remove();
      },
    });
    return remove;
  };
  const dialog = (name = "dialog", { withPanel = true } = {}) => {
    const host = { inert: false };
    const field = node(`${name}-field`);
    const panel = node(`${name}-panel`, [field]);
    const remove = registry.add({
      modal: true,
      host: () => host as HTMLElement,
      panel: withPanel ? () => panel as unknown as HTMLElement : undefined,
      onClose: () => {},
    });
    return { host, panel, field, remove };
  };
  return {
    registry,
    root,
    active: () => active,
    focusIn,
    node,
    rooted,
    bound: () => listeners.map(([t, , c]) => (c ? `${t}:capture` : t)),
    key,
    press,
    closed,
    preventedAtCallback,
    popover,
    modal,
    dialog,
  };
}

describe("createOverlayRegistry", () => {
  it("steps Escape back before closing, binds listeners only while open, and notifies modal-closed listeners only", () => {
    const { registry, bound, key, modal, popover } = setup();
    const onClosed = vi.fn();
    registry.onModalClosed(onClosed);
    let view: "main" | "folders" = "folders";
    const closed: string[] = [];
    const rm = registry.add({
      modal: false,
      contains: () => false,
      onClose: (r) => {
        if (escapeStepsBack(r, view === "folders" ? () => ((view = "main"), true) : null)) return;
        closed.push(r);
        rm();
      },
    });
    expect(bound()).toHaveLength(3);
    key("Escape");
    expect([view, closed]).toEqual(["main", []]);
    key("Escape");
    expect([closed, bound()]).toEqual([["escape"], []]);
    expect(escapeStepsBack("dismiss", () => true)).toBe(false);

    popover("p")();
    expect(onClosed).not.toHaveBeenCalled();
    const m = modal("m");
    m();
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it("enforces single-Escape consumption, repeat/IME guards, and LIFO modal stack removal", () => {
    const { key, closed, preventedAtCallback, modal } = setup();
    const a = modal("a");
    modal("dirty", true);
    expect(key("Escape").defaultPrevented).toBe(true);
    expect([closed, preventedAtCallback]).toEqual([["dirty:escape"], [true]]);
    expect(key("Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(key("Escape", { isComposing: true }).defaultPrevented).toBe(false);
    expect(key("Escape", { keyCode: 229 }).defaultPrevented).toBe(false);
    a();
    a();
  });

  it("handles popover dismissal, rejects popovers behind modals, admits popovers from top modal, and keeps Tab inside", () => {
    const { registry, key, press, closed, popover, modal } = setup();
    popover("p1", ["panel"]);
    press("panel");
    expect(closed).toEqual([]);
    popover("p2");
    expect(closed).toEqual(["p1:dismiss"]);
    modal("sheet");
    expect(closed).toEqual(["p1:dismiss", "p2:dismiss"]);
    expect(registry.hasPopover()).toBe(false);

    const focused: string[] = [];
    const topPanel = {
      contains: (el: unknown) => el === "btn",
      querySelectorAll: () => [],
      focus: () => focused.push("top"),
    } as unknown as HTMLElement;
    registry.add({
      modal: true,
      panel: () => topPanel,
      passKey: () => true,
      onClose: (r) => closed.push(`top:${r}`),
    });
    registry.add({
      modal: false,
      contains: () => false,
      opener: () => "other" as unknown as HTMLElement,
      onClose: (r) => closed.push(`behind:${r}`),
    });
    expect(closed.at(-1)).toBe("behind:dismiss");
    let rmMenu = () => {};
    rmMenu = registry.add({
      modal: false,
      contains: (el) => (el as unknown as string) === "menu",
      opener: () => "btn" as unknown as HTMLElement,
      onClose: (r) => {
        closed.push(`menu:${r}`);
        rmMenu();
      },
    });
    expect(registry.hasPopover()).toBe(true);
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(focused).toEqual(["top"]);
    expect(key("Escape").defaultPrevented).toBe(true);
    expect(closed.at(-1)).toBe("menu:escape");
    expect(key("Escape").defaultPrevented).toBe(false);
  });

  it("defers backdrop pointerdown dismissal for absorbing popovers so backdrop click owns the gesture", () => {
    const { registry, closed } = setup();
    const pressAttr = (attr?: string) => {
      const targetEl = Object.assign(new EventTarget(), {
        hasAttribute: (name: string) => name === attr,
      });
      const event = new Event("pointerdown", { cancelable: true });
      Object.defineProperty(event, "target", { value: targetEl });
      return { event, targetEl };
    };
    const hostTarget = new EventTarget();
    const localRegistry = createOverlayRegistry(() => ({
      defaultView: { Element: EventTarget, HTMLElement: EventTarget } as unknown as Window &
        typeof globalThis,
      activeElement: null,
      addEventListener: (type: string, fn: EventListenerOrEventListenerObject) =>
        hostTarget.addEventListener(type, fn),
      removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) =>
        hostTarget.removeEventListener(type, fn),
    }));
    const localClosed: string[] = [];
    expect(localRegistry.hasAbsorbingPopover()).toBe(false);
    const rmAbsorb = localRegistry.add({
      modal: false,
      absorbs: true,
      contains: () => false,
      onClose: (r) => localClosed.push(`absorb:${r}`),
    });
    flush();
    expect(localRegistry.hasAbsorbingPopover()).toBe(true);
    hostTarget.dispatchEvent(pressAttr("data-popover-backdrop").event);
    hostTarget.dispatchEvent(pressAttr("data-dialog-backdrop").event);
    expect(localClosed).toEqual([]);
    hostTarget.dispatchEvent(pressAttr().event);
    expect(localClosed).toEqual(["absorb:dismiss"]);
    rmAbsorb();
    flush();
    expect(localRegistry.hasAbsorbingPopover()).toBe(false);

    const rmPass = localRegistry.add({
      modal: false,
      absorbs: false,
      contains: () => false,
      onClose: (r) => localClosed.push(`pass:${r}`),
    });
    flush();
    expect(localRegistry.hasAbsorbingPopover()).toBe(false);
    hostTarget.dispatchEvent(pressAttr("data-popover-backdrop").event);
    expect(localClosed).toEqual(["absorb:dismiss", "pass:dismiss"]);
    rmPass();
    let disposeOwned: (() => void) | undefined;
    createRoot((dispose) => {
      disposeOwned = dispose;
      const removeOwned = localRegistry.add({ modal: true, onClose: () => {} });
      removeOwned();
    });
    disposeOwned?.();
    expect(localRegistry.hasAbsorbingPopover()).toBe(false);
    expect(closed).toEqual([]);
    expect(registry.hasOpen()).toBe(false);
  });

  it("keeps Tab inside a modal when leaving a portaled non-modal popover opened from it", () => {
    const { registry, key, focusIn, active, closed } = setup();
    const makeControl = (name: string) => {
      const el = {
        name,
        selector: "button",
        tabIndex: 0,
        hasAttribute: () => false,
        matches: () => false,
        offsetParent: {},
        closest: () => null,
        contains: (other: unknown) => other === el,
        focus: () => focusIn(el),
        blur: () => {},
      };
      return el;
    };
    const modalFirst = makeControl("modal-first");
    const modalOpener = makeControl("modal-opener");
    const popFirst = makeControl("pop-first");
    const popLast = makeControl("pop-last");

    const modalPanel = {
      contains: (other: unknown) =>
        other === modalPanel || other === modalFirst || other === modalOpener,
      querySelectorAll: () => [modalFirst, modalOpener],
      focus: () => {},
    } as unknown as HTMLElement;
    const popPanel = {
      contains: (other: unknown) => other === popPanel || other === popFirst || other === popLast,
      querySelectorAll: () => [popFirst, popLast],
      focus: () => {},
    } as unknown as HTMLElement;

    registry.add({
      modal: true,
      panel: () => modalPanel,
      onClose: () => {},
    });
    let rmPopover = () => {};
    rmPopover = registry.add({
      modal: false,
      contains: (el) => popPanel.contains(el),
      panel: () => popPanel,
      opener: () => modalOpener as unknown as HTMLElement,
      onClose: (r) => {
        closed.push(`pop:${r}`);
        rmPopover();
      },
    });

    popFirst.focus();
    expect(key("Tab").defaultPrevented).toBe(false);
    expect(closed).toEqual([]);

    popLast.focus();
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(closed).toEqual(["pop:dismiss"]);
    expect(active()).toBe(modalFirst);
  });

  it("manages root aria-hidden, focus trap, portaled menu escape, covered-modal inert, and shadow-aware Select All/Find inert", () => {
    const { root, rooted, node, dialog, focusIn, key, active, registry } = setup();
    const opener = rooted("opener");
    opener.focus();
    const loc = dialog("loc");
    expect([root.hidden, loc.host.inert]).toEqual([null, false]);
    loc.field.focus();
    expect(root.hidden).toBe("true");
    const menu = node("menu");
    menu.focus();
    expect([active(), root.hidden]).toEqual([menu, "true"]);

    const settings = dialog("settings");
    expect([loc.host.inert, settings.host.inert]).toEqual([true, false]);
    focusIn(opener);
    expect(active()).toBe(settings.panel);

    const shadowHost = { tagName: "DIV" } as unknown as EventTarget;
    const innerInput = { tagName: "TEXTAREA" } as unknown as EventTarget;
    key("a", { metaKey: true, target: shadowHost, composedPath: () => [innerInput, shadowHost] });
    expect(root.inert).toBe(false);
    key("a", {
      metaKey: true,
      target: shadowHost,
      composedPath: () => [{ tagName: "DIV" } as unknown as EventTarget, shadowHost],
    });
    expect(root.inert).toBe(true);

    settings.remove();
    loc.remove();
    expect([root.inert, root.hidden]).toEqual([false, null]);

    const runs = vi.fn();
    const [host, setHost] = createSignal<HTMLElement>();
    const dispose = createRoot((d) => {
      createEffect(
        () => true,
        () => {
          runs();
          return registry.add({ modal: true, host, onClose: () => {} });
        },
      );
      return d;
    });
    flush();
    setHost({ inert: false } as HTMLElement);
    flush();
    expect(runs).toHaveBeenCalledTimes(1);
    dispose();
  });
});

describe("tabbableIn", () => {
  const fake = (
    name: string,
    opts: {
      selector: string;
      tabindex?: number;
      disabled?: boolean;
      hidden?: boolean;
      inert?: boolean;
      ariaHidden?: boolean;
      visibility?: string;
      position?: string;
      display?: string;
      edge?: boolean;
    },
  ) =>
    ({
      name,
      selector: opts.selector,
      tabIndex: opts.tabindex ?? (opts.selector.startsWith("video") ? -1 : 0),
      isConnected: true,
      parentElement: null,
      ownerDocument:
        opts.visibility || opts.position || opts.display
          ? {
              defaultView: {
                getComputedStyle: () => ({
                  visibility: opts.visibility ?? "visible",
                  position: opts.position ?? "static",
                  display: opts.display ?? "block",
                }),
              },
            }
          : { defaultView: null },
      hasAttribute: (attr: string) =>
        (attr === "tabindex" && opts.tabindex !== undefined) ||
        (attr === "data-focus-edge" && Boolean(opts.edge)),
      matches: (sel: string) => sel === ":disabled" && Boolean(opts.disabled),
      offsetParent: opts.hidden ? null : {},
      closest: (sel: string) =>
        (sel === "[inert]" && opts.inert) || (sel === '[aria-hidden="true"]' && opts.ariaHidden)
          ? {}
          : null,
    }) as unknown as HTMLElement & { name: string; selector: string };
  const panelOf = (els: ReturnType<typeof fake>[]) => ({
    querySelectorAll: (sel: string) => {
      const parts = new Set(sel.split(",").map((p) => p.trim()));
      return els.filter((el) => parts.has(el.selector));
    },
  });
  const names = (els: HTMLElement[]) => els.map((el) => (el as unknown as { name: string }).name);

  it("includes media/tabbable iframe/shadow/fixed controls and skips disabled, hidden, visibility-hidden, aria-hidden, inert, roving, and focus edges", () => {
    const inner = panelOf([fake("check", { selector: "input" })]);
    const host = Object.assign(fake("host", { selector: "[data-shadow-focus]" }), {
      shadowRoot: inner,
    });
    const panel = panelOf([
      fake("edge", { selector: "[tabindex]", tabindex: 0, edge: true }),
      fake("close", { selector: "button" }),
      fake("disabled", { selector: "input", disabled: true }),
      fake("hidden", { selector: "button", hidden: true }),
      fake("vis-hidden", { selector: "button", visibility: "hidden" }),
      fake("aria-hidden", { selector: "button", ariaHidden: true }),
      fake("fixed-visible", { selector: "button", hidden: true, position: "fixed" }),
      fake("fixed-none", { selector: "button", hidden: true, position: "fixed", display: "none" }),
      fake("inert", { selector: "button", inert: true }),
      fake("roving", { selector: "[tabindex]", tabindex: -1 }),
      fake("video", { selector: "video[controls]" }),
      fake("frame", { selector: "iframe", tabindex: 0 }),
      fake("inert-frame", { selector: "iframe", tabindex: -1 }),
      host,
    ]);
    expect(names(tabbableIn(panel as unknown as ParentNode))).toEqual([
      "close",
      "fixed-visible",
      "video",
      "frame",
      "check",
    ]);
  });

  it("keeps persistent popovers mounted under transient popovers, closes top layer first on Escape, and dismisses only transient popovers via dismissTransientPopovers", () => {
    const target = new EventTarget() as unknown as Document;
    const registry = createOverlayRegistry(() => target);
    const events: string[] = [];

    let rmSearch = () => {};
    rmSearch = registry.add({
      modal: false,
      persistent: true,
      contains: () => true,
      onClose: (r) => {
        events.push(`search:${r}`);
        rmSearch();
      },
    });
    let rmMenu = () => {};
    rmMenu = registry.add({
      modal: false,
      contains: () => false,
      onClose: (r) => {
        events.push(`menu:${r}`);
        rmMenu();
      },
    });
    expect(events).toEqual([]);
    expect(registry.hasPopover()).toBe(true);

    registry.dismissTransientPopovers();
    expect(events).toEqual(["menu:dismiss"]);
    expect(registry.hasPopover()).toBe(true);

    let rmCtx = () => {};
    rmCtx = registry.add({
      modal: false,
      contains: () => false,
      onClose: (r) => {
        events.push(`ctx:${r}`);
        rmCtx();
      },
    });
    expect(events).toEqual(["menu:dismiss"]);

    const esc1 = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "Escape",
      repeat: false,
      isComposing: false,
    });
    target.dispatchEvent(esc1);
    expect(events).toEqual(["menu:dismiss", "ctx:escape"]);
    expect(registry.hasPopover()).toBe(true);

    const esc2 = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "Escape",
      repeat: false,
      isComposing: false,
    });
    target.dispatchEvent(esc2);
    expect(events).toEqual(["menu:dismiss", "ctx:escape", "search:escape"]);
    expect(registry.hasPopover()).toBe(false);
  });

  it("detaches listeners before onModalClosed fires so follow-up overlays do not double-bind and throwing listeners do not leak", () => {
    const { registry, bound } = setup();
    const second = { remove: null as (() => void) | null };
    const offFollowup = registry.onModalClosed(() => {
      if (!second.remove) {
        second.remove = registry.add({ modal: true, onClose: () => {} });
      }
    });

    const rmFirst = registry.add({ modal: true, onClose: () => {} });
    expect(bound()).toHaveLength(3);
    rmFirst();
    expect(bound()).toHaveLength(3);
    offFollowup();
    second.remove?.();
    expect(bound()).toHaveLength(0);

    const offThrow = registry.onModalClosed(() => {
      throw new Error("listener boom");
    });
    const rmThird = registry.add({ modal: true, onClose: () => {} });
    expect(bound()).toHaveLength(3);
    expect(() => rmThird()).toThrow("listener boom");
    offThrow();
    expect(bound()).toHaveLength(0);
    expect(registry.hasOpen()).toBe(false);
  });
});
