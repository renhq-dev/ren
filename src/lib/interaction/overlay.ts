import { createRenderEffect, createSignal, getOwner, onCleanup, untrack } from "solid-js";
import { isImeKeyEvent } from "./inputGuards";
import { isEditableTarget } from "../platform/viewport";

export type OverlayCloseReason = "escape" | "dismiss";

interface PopoverLayer {
  modal: false;
  persistent?: boolean | undefined;
  absorbs?: boolean | undefined;
  contains: (target: Element) => boolean;
  panel?: (() => HTMLElement | undefined) | undefined;
  opener?: (() => HTMLElement | undefined) | undefined;
  onClose: (reason: OverlayCloseReason, pressed?: Element) => void;
}

export interface BackdropOptions {
  sheet: () => boolean;
  motion: () => "none" | undefined;
  progress: () => number;
}

export interface OverlayOfflineNotice {
  message: string;
  busy: boolean;
  connecting: boolean;
}

export interface ModalOfflineMeta {
  hostId?: (() => string | null) | undefined;
  notice?: (() => OverlayOfflineNotice | null | undefined) | undefined;
  hasOwnOfflinePane?: (() => boolean) | undefined;
  suppressesHostNotice?: (() => boolean) | undefined;
  suppressesQuietConnection?: (() => boolean) | undefined;
  hostsReturnFocus?: (() => HTMLElement | null | undefined) | undefined;
}

interface ModalLayer {
  backdrop?: BackdropOptions | undefined;
  modal: true;
  host?: (() => HTMLElement | undefined) | undefined;
  panel?: (() => HTMLElement | undefined) | undefined;
  tabStops?: (() => HTMLElement[] | undefined) | undefined;
  passKey?: ((e: KeyboardEvent) => boolean) | undefined;
  offline?: ModalOfflineMeta | undefined;
  onClose: (reason: OverlayCloseReason) => void;
}

type PortaledLayer = ModalLayer & { host: () => HTMLElement | undefined };

type OverlayLayer = PopoverLayer | ModalLayer;

type OverlayEventTarget = Pick<
  Document,
  "activeElement" | "defaultView" | "addEventListener" | "removeEventListener"
>;

type OverlayRoot = Pick<HTMLElement, "contains" | "inert" | "removeAttribute" | "setAttribute">;

const FOCUSABLE =
  "button, input, select, textarea, a[href], [tabindex], video[controls], audio[controls], iframe";
export const SHADOW_FOCUS_HOST = "data-shadow-focus";

function isPortaled(layer: OverlayLayer): layer is PortaledLayer {
  return layer.modal && layer.host !== undefined;
}

export function focusTarget(target: EventTarget | null, view = globalThis) {
  return target && (target instanceof view.HTMLElement || target instanceof view.SVGElement)
    ? target
    : null;
}

function isVisibleInTree(el: Element, view: Window): boolean {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (view.getComputedStyle(cur).display === "none") return false;
  }
  return true;
}

interface FocusabilityOptions {
  includeAriaHidden?: boolean;
  includeAriaDisabled?: boolean;
  requireLayout?: boolean;
}

export function canTakeFocus<T extends HTMLElement | SVGElement>(
  el: T | null | undefined,
  options?: FocusabilityOptions,
): el is T {
  if (!el || ("isConnected" in el && !el.isConnected)) return false;
  const canMatch = typeof el.matches === "function";
  const canClosest = typeof el.closest === "function";
  if (
    (canMatch && el.matches(":disabled")) ||
    (options?.includeAriaDisabled === false && canMatch && el.matches('[aria-disabled="true"]')) ||
    (canClosest && el.closest("[inert]")) ||
    (!options?.includeAriaHidden && canClosest && el.closest('[aria-hidden="true"]'))
  ) {
    return false;
  }
  const view = "ownerDocument" in el ? el.ownerDocument.defaultView : null;
  const style =
    view && typeof view.getComputedStyle === "function" ? view.getComputedStyle(el) : null;
  if (style && (style.visibility === "hidden" || style.visibility === "collapse")) return false;
  if (!("offsetParent" in el) || el.offsetParent !== null) return true;
  if (options?.requireLayout === false) {
    return !style || !view || isVisibleInTree(el, view);
  }
  return Boolean(
    view && style?.position === "fixed" && el.isConnected && isVisibleInTree(el, view),
  );
}

const FOCUS_EDGE = "data-focus-edge";

function focusablesIn(panel: Pick<ParentNode, "querySelectorAll">): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const el of Array.from(
    panel.querySelectorAll<HTMLElement>(`${FOCUSABLE}, [${SHADOW_FOCUS_HOST}]`),
  )) {
    if (el.shadowRoot) found.push(...focusablesIn(el.shadowRoot));
    else found.push(el);
  }
  return found;
}

function deepActiveElement(active: Element | null): Element | null {
  let current = active;
  while (current?.shadowRoot?.activeElement) current = current.shadowRoot.activeElement;
  return current;
}

export function tabbableIn(
  panel: Pick<ParentNode, "querySelectorAll">,
  options?: FocusabilityOptions,
): HTMLElement[] {
  return focusablesIn(panel).filter(
    (el) =>
      !el.hasAttribute(FOCUS_EDGE) &&
      (!el.hasAttribute("tabindex") || el.tabIndex >= 0) &&
      canTakeFocus(el, options),
  );
}

export function tabLeaves(
  panel: HTMLElement,
  backward: boolean,
  hostActive: Element | null = panel.ownerDocument.activeElement,
): boolean {
  const active = deepActiveElement(hostActive);
  if (!active || !panel.contains(hostActive)) return false;
  const stops = tabbableIn(panel);
  if (stops.length === 0) return true;
  return active === (backward ? stops[0] : stops.at(-1));
}

export function nearestFocusable(from: Element, stop: string): HTMLElement | undefined {
  for (let el: Element | null = from; el && !el.matches(stop); el = el.parentElement) {
    const found = el instanceof HTMLElement && el.matches(FOCUSABLE) ? el : tabbableIn(el).at(0);
    if (found && canTakeFocus(found)) return found;
  }
  return undefined;
}

export function firstFocusable<T extends HTMLElement | SVGElement>(
  candidates: readonly (T | null | undefined)[],
  options?: FocusabilityOptions,
): T | undefined {
  return candidates.find((el): el is T => el != null && canTakeFocus(el, options));
}

function reachesPage(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return false;
  const key = e.key.toLowerCase();
  const firstTarget = typeof e.composedPath === "function" ? e.composedPath().at(0) : undefined;
  return key === "f" || (key === "a" && !isEditableTarget(firstTarget ?? e.target));
}

function hasInnerControls(el: Element | null): boolean {
  return (
    el?.tagName === "IFRAME" ||
    ((el?.tagName === "VIDEO" || el?.tagName === "AUDIO") && el.hasAttribute("controls"))
  );
}

export function wrapFocus(panel: HTMLElement, from: "start" | "end"): void {
  const focusables = tabbableIn(panel);
  const target = from === "start" ? focusables.at(-1) : focusables[0];
  (target ?? panel).focus();
}

export function globalNoticeTabbables(doc: Document | null | undefined): HTMLElement[] {
  const host =
    doc && typeof (doc as { querySelector?: unknown }).querySelector === "function"
      ? doc.querySelector<HTMLElement>("[data-global-notices]")
      : null;
  return host ? tabbableIn(host) : [];
}

function trapTab(
  panel: HTMLElement,
  e: KeyboardEvent,
  hostActive: Element | null = panel.ownerDocument.activeElement,
  customStops?: () => HTMLElement[] | undefined,
): void {
  const panelStops = customStops?.() ?? tabbableIn(panel);
  const noticeStops = globalNoticeTabbables(panel.ownerDocument);
  const focusables = noticeStops.length ? [...panelStops, ...noticeStops] : panelStops;
  const first = focusables.at(0);
  const last = focusables.at(-1);
  if (!first || !last) {
    e.preventDefault();
    panel.focus({ preventScroll: true });
    return;
  }
  const active = deepActiveElement(hostActive);
  const noticeIndex = noticeStops.findIndex((el) => el === active || el.contains(hostActive));
  if (noticeIndex >= 0) {
    const fullIndex = panelStops.length + noticeIndex;
    e.preventDefault();
    const nextIndex = e.shiftKey
      ? (fullIndex - 1 + focusables.length) % focusables.length
      : (fullIndex + 1) % focusables.length;
    focusables[nextIndex]?.focus();
    return;
  }
  const outside = !panel.contains(hostActive);
  const panelFirst = panelStops.at(0);
  const panelLast = panelStops.at(-1);
  const leaving =
    hostActive === panel || (e.shiftKey ? active === panelFirst : active === panelLast);
  if (!outside && !leaving) return;
  const walksInner =
    !outside &&
    hasInnerControls(active) &&
    focusablesIn(panel).some((el) => el.hasAttribute(FOCUS_EDGE));
  if (walksInner) return;
  e.preventDefault();
  if (!outside && !e.shiftKey && noticeStops.length > 0 && active === panelLast) {
    noticeStops[0]?.focus();
    return;
  }
  (e.shiftKey ? last : first).focus();
}

export function createOverlayRegistry(
  getTarget: () => OverlayEventTarget,
  getRoot: () => OverlayRoot | null = () => null,
) {
  const layers: OverlayLayer[] = [];
  const [dialogs, setDialogs] = createSignal<PortaledLayer[]>([]);
  const [modals, setModals] = createSignal<readonly PortaledLayer[]>([]);
  const [absorbingPopover, setAbsorbingPopover] = createSignal(false);
  let absorbing = false;
  const modalsClosed = new Set<() => void>();
  let hiddenRoot: OverlayRoot | null = null;
  let inertRoot: OverlayRoot | null = null;

  const topModal = () => layers.findLast((layer) => layer.modal);
  const topModalPanel = () => untrack(() => topModal()?.panel?.());
  const topPopover = () => {
    const layer = layers.at(-1);
    return layer && !layer.modal ? layer : undefined;
  };

  const transientPopovers = () => layers.filter((layer) => !layer.modal && !layer.persistent);
  const dismiss = (popovers: readonly OverlayLayer[]) => {
    for (const layer of popovers) {
      if (layers.includes(layer)) layer.onClose("dismiss");
    }
  };

  const opensInTopModal = (layer: PopoverLayer): boolean =>
    untrack(() => {
      const opener = layer.opener?.();
      return Boolean(opener && topModalPanel()?.contains(opener));
    });

  const hideRoot = (root: OverlayRoot) => {
    if (hiddenRoot) return;
    root.setAttribute("aria-hidden", "true");
    hiddenRoot = root;
  };

  const syncRoot = (portaled: readonly PortaledLayer[]) => {
    if (portaled.length === 0) {
      hiddenRoot?.removeAttribute("aria-hidden");
      hiddenRoot = null;
      if (inertRoot) inertRoot.inert = false;
      inertRoot = null;
      return;
    }
    const root = getRoot();
    if (root && !root.contains(getTarget().activeElement)) hideRoot(root);
  };

  const syncInert = (changed: OverlayLayer) => {
    const portaled = layers.filter(isPortaled);
    if (isPortaled(changed)) {
      setModals(portaled);
      if (changed.backdrop) setDialogs(portaled.filter((layer) => layer.backdrop));
    }
    const nextAbsorbing = Boolean(topPopover()?.absorbs);
    if (nextAbsorbing !== absorbing) {
      setAbsorbingPopover(nextAbsorbing);
      absorbing = nextAbsorbing;
    }
    syncRoot(portaled);
    const top = portaled.at(-1);
    for (const layer of portaled) {
      const host = layer.host();
      if (host) host.inert = layer !== top;
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    const root = getRoot();
    if (!root || !layers.some(isPortaled)) return;
    const view = getTarget().defaultView ?? globalThis;
    const target = focusTarget(e.target, view);
    if (!target || !root.contains(target)) {
      hideRoot(root);
      return;
    }
    const panel = topModalPanel();
    const previous = focusTarget(e.relatedTarget, view);
    const back = previous && panel?.contains(previous) ? previous : panel;
    back?.focus({ preventScroll: true });
    if (root.contains(getTarget().activeElement)) target.blur();
  };

  const onPointerDown = (e: PointerEvent) => {
    const popover = topPopover();
    if (!popover) return;
    const view = getTarget().defaultView ?? globalThis;
    const target = e.target instanceof view.Element ? e.target : undefined;
    if (
      popover.absorbs &&
      target &&
      typeof target.hasAttribute === "function" &&
      (target.hasAttribute("data-popover-backdrop") || target.hasAttribute("data-dialog-backdrop"))
    ) {
      return;
    }
    if (!target || !popover.contains(target)) popover.onClose("dismiss", target);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e)) return;
    const root = getRoot();
    if (root && !inertRoot && reachesPage(e) && layers.some(isPortaled)) {
      root.inert = true;
      inertRoot = root;
    }
    const layer = layers.at(-1);
    if (!layer || (layer.modal && layer.passKey?.(e))) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (!e.repeat) layer.onClose("escape");
      return;
    }
    if (e.key !== "Tab") return;
    const modalPanel = topModalPanel();
    if (!modalPanel) return;
    let active = getTarget().activeElement;
    if (!layer.modal && active) {
      const panel = layer.panel?.();
      if (panel?.contains(active)) {
        if (!tabLeaves(panel, e.shiftKey, active)) return;
        layer.onClose("dismiss");
        const opener = layer.opener?.();
        if (opener && modalPanel.contains(opener) && canTakeFocus(opener)) {
          opener.focus({ preventScroll: true });
          if (e.shiftKey && getTarget().activeElement === opener) {
            e.preventDefault();
            return;
          }
        }
        active = getTarget().activeElement;
      }
    }
    trapTab(modalPanel, e, active, topModal()?.tabStops);
  };

  return {
    add(layer: OverlayLayer) {
      if (!layer.modal && topModal() && !opensInTopModal(layer)) {
        untrack(() => layer.onClose("dismiss"));
        return () => {};
      }
      if (layers.length === 0) {
        getTarget().addEventListener("pointerdown", onPointerDown);
        getTarget().addEventListener("keydown", onKeyDown);
        getTarget().addEventListener("focusin", onFocusIn, true);
      }
      const entry = { ...layer };
      const replaced = transientPopovers();
      layers.push(entry);
      untrack(() => {
        syncInert(entry);
        dismiss(replaced);
      });

      return () => {
        const index = layers.indexOf(entry);
        if (index < 0) return;
        layers.splice(index, 1);
        untrack(() => syncInert(entry));
        if (layers.length === 0) {
          getTarget().removeEventListener("pointerdown", onPointerDown);
          getTarget().removeEventListener("keydown", onKeyDown);
          getTarget().removeEventListener("focusin", onFocusIn, true);
        }
        if (entry.modal) for (const listener of modalsClosed) listener();
      };
    },
    dialogs,
    modals,
    hasAbsorbingPopover: absorbingPopover,
    hasModal: () => Boolean(topModal()),
    hasOpen: () => layers.length > 0,
    hasPopover: () => Boolean(topPopover()),
    topPopover,
    topModalPanel,
    popoverOpener(this: void, target: Element) {
      const layer = topPopover();
      return layer && !layer.persistent && layer.contains(target)
        ? untrack(() => layer.opener?.())
        : undefined;
    },
    dismissTransientPopovers: () => untrack(() => dismiss(transientPopovers())),
    onModalClosed(this: void, listener: () => void): () => void {
      modalsClosed.add(listener);
      return () => modalsClosed.delete(listener);
    },
  };
}

const registry = createOverlayRegistry(
  () => document,
  () => document.getElementById("root"),
);

export function attachOverlay(layer: OverlayLayer): () => void {
  return registry.add(layer);
}

export function bindOverlay(layer: OverlayLayer): () => void {
  const remove = registry.add(layer);
  if (getOwner()) onCleanup(remove);
  return remove;
}

export function escapeStepsBack(reason: OverlayCloseReason, step: (() => boolean) | null): boolean {
  return reason === "escape" && step?.() === true;
}

export const dialogLayers = registry.dialogs;
export const modalLayers = registry.modals;
export const hasAbsorbingPopover = registry.hasAbsorbingPopover;
export const isModalOpen = registry.hasModal;
export const isOverlayOpen = registry.hasOpen;
export const hasPopover = registry.hasPopover;
export const popoverOpener = registry.popoverOpener;
export const topPopover = registry.topPopover;
export const dismissTransientPopovers = registry.dismissTransientPopovers;
export const onModalClosed = registry.onModalClosed;
export const topModalPanel = registry.topModalPanel;

export function isScrollKeyBlocked(e: KeyboardEvent, scrollEl: HTMLElement): boolean {
  if (isImeKeyEvent(e)) return true;
  const modal = topModalPanel();
  return Boolean(modal && typeof modal.contains === "function" && !modal.contains(scrollEl));
}

interface FocusTrapOptions {
  allowed: () => HTMLElement | undefined;
  blocked: () => HTMLElement | undefined;
  onReachesPage?: (() => void) | undefined;
  reveal?: ((el: HTMLElement) => void) | undefined;
}

export function attachFocusTrap(options: FocusTrapOptions): () => void {
  if (typeof document.addEventListener !== "function") return () => {};
  const reveal =
    options.reveal ??
    ((el: HTMLElement) => {
      if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
    });

  const focus = (element: HTMLElement | undefined) => {
    if (!element) return;
    element.focus({ preventScroll: true });
    reveal(element);
  };

  const onFocusIn = (e: FocusEvent) => {
    if (isModalOpen()) return;
    const target = focusTarget(e.target);
    if (!target || !options.blocked()?.contains(target)) return;
    target.blur();
    const allowedEl = options.allowed();
    if (allowedEl && !allowedEl.inert) focus(tabbableIn(allowedEl)[0]);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e)) return;
    if (options.onReachesPage && reachesPage(e)) {
      options.onReachesPage();
      return;
    }
    if (e.key !== "Tab" || isModalOpen()) return;
    const allowedEl = options.allowed();
    if (!allowedEl || allowedEl.inert) return;
    const allowedStops = tabbableIn(allowedEl);
    const noticeStops = globalNoticeTabbables(document);
    const stops = noticeStops.length ? [...allowedStops, ...noticeStops] : allowedStops;
    if (stops.length === 0) return;
    const active = document.activeElement;
    const first = stops[0];
    const last = stops.at(-1);
    const noticeIndex = noticeStops.findIndex((el) => el === active || el.contains(active));
    if (noticeIndex >= 0) {
      e.preventDefault();
      const fullIndex = allowedStops.length + noticeIndex;
      const nextIndex = e.shiftKey
        ? (fullIndex - 1 + stops.length) % stops.length
        : (fullIndex + 1) % stops.length;
      focus(stops[nextIndex]);
      return;
    }
    const inside = allowedEl.contains(active);
    const popover = topPopover();
    if (popover && active && !inside && !options.blocked()?.contains(active)) {
      const panel = popover.panel?.();
      if (!panel || !tabLeaves(panel, e.shiftKey, active)) return;
      e.preventDefault();
      const opener = popover.opener?.();
      popover.onClose("dismiss");
      const index = opener && allowedEl.contains(opener) ? allowedStops.indexOf(opener) : -1;
      if (index >= 0) {
        focus(e.shiftKey ? opener : stops[(index + 1) % stops.length]);
        return;
      }
    } else {
      const allowedFirst = allowedStops[0];
      const allowedLast = allowedStops.at(-1);
      if (inside && active !== (e.shiftKey ? allowedFirst : allowedLast)) return;
      e.preventDefault();
      if (inside && !e.shiftKey && noticeStops.length > 0 && active === allowedLast) {
        focus(noticeStops[0]);
        return;
      }
    }
    focus(e.shiftKey ? last : first);
  };

  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}

export function bindDialogScrim() {
  const top = () => dialogLayers().at(-1);
  let pressed: PortaledLayer | undefined;
  let pressedPopover: PopoverLayer | undefined;
  createRenderEffect(top, () => {
    pressed = undefined;
    pressedPopover = undefined;
  });
  return (el: HTMLElement) => {
    const onPointerDown = (e: Event) => {
      const pop = topPopover();
      if (pop) {
        pressed = undefined;
        const mouse = e instanceof MouseEvent;
        pressedPopover =
          pop.absorbs && (!mouse || (e.button === 0 && !e.ctrlKey)) ? pop : undefined;
        return;
      }
      pressedPopover = undefined;
      pressed = top();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0 && !e.ctrlKey && topPopover()?.absorbs) e.preventDefault();
    };
    const onPointerCancel = () => {
      pressed = undefined;
      pressedPopover = undefined;
    };
    const onClick = () => {
      const pop = pressedPopover;
      pressedPopover = undefined;
      if (pop) {
        pressed = undefined;
        if (pop === topPopover()) pop.onClose("dismiss", el);
        return;
      }
      const owner = pressed;
      pressed = undefined;
      if (owner && owner === top() && !owner.host()?.inert) owner.onClose("dismiss");
    };
    const onContextMenu = (e: MouseEvent) => {
      const pop = topPopover();
      if (!pop?.absorbs) return;
      e.preventDefault();
      pressed = undefined;
      pressedPopover = undefined;
      pop.onClose("dismiss", el);
    };
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("mousedown", onMouseDown);
    el.addEventListener("pointercancel", onPointerCancel);
    el.addEventListener("click", onClick);
    el.addEventListener("contextmenu", onContextMenu);
    return () => {
      pressed = undefined;
      pressedPopover = undefined;
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("mousedown", onMouseDown);
      el.removeEventListener("pointercancel", onPointerCancel);
      el.removeEventListener("click", onClick);
      el.removeEventListener("contextmenu", onContextMenu);
    };
  };
}
