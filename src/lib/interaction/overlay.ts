import { createSignal, getOwner, onCleanup, untrack } from "solid-js";
import { isImeKeyEvent } from "./inputGuards";
import { isEditableTarget } from "../platform/viewport";

export type OverlayCloseReason = "escape" | "dismiss";

interface PopoverLayer {
  modal: false;
  persistent?: boolean | undefined;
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

interface ModalLayer {
  backdrop?: BackdropOptions | undefined;
  modal: true;
  host?: (() => HTMLElement | undefined) | undefined;
  panel?: (() => HTMLElement | undefined) | undefined;
  passKey?: ((e: KeyboardEvent) => boolean) | undefined;
  onClose: (reason: OverlayCloseReason) => void;
}

type PortaledLayer = ModalLayer & { host: () => HTMLElement | undefined };

type OverlayLayer = PopoverLayer | ModalLayer;

type OverlayEventTarget = Pick<
  Document,
  "activeElement" | "addEventListener" | "removeEventListener"
>;

type OverlayRoot = Pick<HTMLElement, "contains" | "inert" | "removeAttribute" | "setAttribute">;

interface TopPopoverInfo extends Pick<PopoverLayer, "panel" | "opener"> {
  close: PopoverLayer["onClose"];
}

const FOCUSABLE =
  "button, input, select, textarea, a[href], [tabindex], video[controls], audio[controls], iframe";
export const SHADOW_FOCUS_HOST = "data-shadow-focus";

function isPortaled(layer: OverlayLayer): layer is PortaledLayer {
  return layer.modal && layer.host !== undefined;
}

function isVisibleInTree(el: HTMLElement, view: Window): boolean {
  for (let cur: HTMLElement | null = el; cur; cur = cur.parentElement) {
    if (view.getComputedStyle(cur).display === "none") return false;
  }
  return true;
}

interface FocusabilityOptions {
  includeAriaHidden?: boolean;
  includeAriaDisabled?: boolean;
  requireLayout?: boolean;
}

export function canTakeFocus(
  el: HTMLElement | null | undefined,
  options?: FocusabilityOptions,
): el is HTMLElement {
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
  const view = (el as { ownerDocument?: Document | null }).ownerDocument?.defaultView ?? null;
  const style =
    view && typeof view.getComputedStyle === "function" ? view.getComputedStyle(el) : null;
  if (style && (style.visibility === "hidden" || style.visibility === "collapse")) return false;
  if (el.offsetParent !== null) return true;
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

export function firstFocusable(
  candidates: readonly (HTMLElement | null | undefined)[],
  options?: FocusabilityOptions,
): HTMLElement | undefined {
  return candidates.find((el): el is HTMLElement => el != null && canTakeFocus(el, options));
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

function trapTab(
  panel: HTMLElement,
  e: KeyboardEvent,
  hostActive: Element | null = panel.ownerDocument.activeElement,
): void {
  const focusables = tabbableIn(panel);
  const first = focusables.at(0);
  const last = focusables.at(-1);
  if (!first || !last) {
    e.preventDefault();
    panel.focus({ preventScroll: true });
    return;
  }
  const active = deepActiveElement(hostActive);
  const outside = !panel.contains(hostActive);
  const leaving = hostActive === panel || (e.shiftKey ? active === first : active === last);
  if (!outside && !leaving) return;
  const walksInner =
    !outside &&
    hasInnerControls(active) &&
    focusablesIn(panel).some((el) => el.hasAttribute(FOCUS_EDGE));
  if (walksInner) return;
  e.preventDefault();
  (e.shiftKey ? last : first).focus();
}

export function createOverlayRegistry(
  getTarget: () => OverlayEventTarget,
  getRoot: () => OverlayRoot | null = () => null,
) {
  const layers: OverlayLayer[] = [];
  const [dialogs, setDialogs] = createSignal<PortaledLayer[]>([], { ownedWrite: true });
  const modalsClosed = new Set<() => void>();
  let hiddenRoot: OverlayRoot | null = null;
  let inertRoot: OverlayRoot | null = null;

  const hasModal = () => layers.some((layer) => layer.modal);

  const topModal = () => layers.filter((entry): entry is ModalLayer => entry.modal).at(-1);

  const opensInTopModal = (layer: PopoverLayer): boolean =>
    untrack(() => {
      const opener = layer.opener?.();
      return Boolean(opener && topModal()?.panel?.()?.contains(opener));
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

  const syncInert = () => {
    const portaled = layers.filter(isPortaled);
    setDialogs(portaled.filter((layer) => layer.backdrop));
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
    const target = e.target as HTMLElement | null;
    if (!target || !root.contains(target)) {
      hideRoot(root);
      return;
    }
    const panel = topModal()?.panel?.();
    const previous = e.relatedTarget as HTMLElement | null;
    const back = previous && panel?.contains(previous) ? previous : panel;
    back?.focus({ preventScroll: true });
    if (root.contains(getTarget().activeElement)) target.blur();
  };

  const onPointerDown = (e: PointerEvent) => {
    const layer = layers.at(-1);
    if (!layer || layer.modal || layer.contains(e.target as Element)) return;
    layer.onClose("dismiss", e.target as Element);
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
    if (e.key === "Tab") {
      const active = getTarget().activeElement;
      const modalPanel = topModal()?.panel?.();
      if (!layer.modal && active) {
        const popoverPanel = layer.panel?.();
        if (popoverPanel?.contains(active)) {
          if (!modalPanel || !tabLeaves(popoverPanel, e.shiftKey, active)) return;
          layer.onClose("dismiss");
          const opener = layer.opener?.();
          if (opener && modalPanel.contains(opener) && canTakeFocus(opener)) {
            opener.focus({ preventScroll: true });
            if (e.shiftKey && getTarget().activeElement === opener) {
              e.preventDefault();
              return;
            }
          }
          trapTab(modalPanel, e, getTarget().activeElement);
          return;
        }
      }
      if (modalPanel) trapTab(modalPanel, e, active);
      return;
    }
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (!e.repeat) layer.onClose("escape");
  };

  return {
    add(layer: OverlayLayer) {
      if (!layer.modal && hasModal() && !opensInTopModal(layer)) {
        untrack(() => layer.onClose("dismiss"));
        return () => {};
      }
      if (layers.length === 0) {
        getTarget().addEventListener("pointerdown", onPointerDown);
        getTarget().addEventListener("keydown", onKeyDown);
        getTarget().addEventListener("focusin", onFocusIn, true);
      }
      const entry = { ...layer };
      const replaced = layers.filter((other) => !other.modal && !other.persistent);
      layers.push(entry);
      untrack(() => {
        syncInert();
        for (const other of replaced) {
          if (layers.includes(other)) other.onClose("dismiss");
        }
      });

      return () => {
        const index = layers.indexOf(entry);
        if (index < 0) return;
        layers.splice(index, 1);
        untrack(syncInert);
        if (layers.length === 0) {
          getTarget().removeEventListener("pointerdown", onPointerDown);
          getTarget().removeEventListener("keydown", onKeyDown);
          getTarget().removeEventListener("focusin", onFocusIn, true);
        }
        if (entry.modal) for (const listener of modalsClosed) listener();
      };
    },
    dialogs,
    hasModal,
    hasOpen: () => layers.length > 0,
    hasPopover: () => layers.at(-1)?.modal === false,
    popoverOpener(this: void, target: Element) {
      const layer = layers.at(-1);
      return layer && !layer.modal && !layer.persistent && layer.contains(target)
        ? untrack(() => layer.opener?.())
        : undefined;
    },
    topPopover(this: void): TopPopoverInfo | undefined {
      const layer = layers.at(-1);
      if (!layer || layer.modal) return undefined;
      return {
        panel: layer.panel,
        opener: layer.opener,
        close: layer.onClose,
      };
    },
    dismissTransientPopovers(this: void) {
      const transient = layers.filter((other) => !other.modal && !other.persistent);
      untrack(() => {
        for (const other of transient) {
          if (layers.includes(other)) other.onClose("dismiss");
        }
      });
    },
    topModalPanel: () => untrack(() => topModal()?.panel?.()),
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

  const onFocusIn = (e: FocusEvent) => {
    if (isModalOpen()) return;
    const target = e.target as Node | null;
    const blockedEl = options.blocked();
    if (!target || !blockedEl?.contains(target)) return;
    if (target instanceof HTMLElement) target.blur();
    const allowedEl = options.allowed();
    if (allowedEl && !allowedEl.inert) {
      const first = tabbableIn(allowedEl).at(0);
      if (first) {
        first.focus({ preventScroll: true });
        reveal(first);
      }
    }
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
    const stops = tabbableIn(allowedEl);
    if (stops.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (
      hasPopover() &&
      active &&
      !allowedEl.contains(active) &&
      !options.blocked()?.contains(active)
    ) {
      const popover = topPopover();
      const popoverPanel = popover?.panel?.();
      if (
        !popover ||
        !popoverPanel ||
        !popoverPanel.contains(active) ||
        !tabLeaves(popoverPanel, e.shiftKey, active)
      ) {
        return;
      }
      e.preventDefault();
      const opener = popover.opener?.();
      popover.close("dismiss");
      const openerIdx = opener && allowedEl.contains(opener) ? stops.indexOf(opener) : -1;
      const next =
        openerIdx >= 0
          ? e.shiftKey
            ? stops[openerIdx]
            : stops[(openerIdx + 1) % stops.length]
          : e.shiftKey
            ? last
            : first;
      if (!next) return;
      next.focus({ preventScroll: true });
      reveal(next);
      return;
    }
    if (!active || !allowedEl.contains(active) || active === (e.shiftKey ? first : last)) {
      e.preventDefault();
      const next = e.shiftKey ? last : first;
      if (!next) return;
      next.focus({ preventScroll: true });
      reveal(next);
    }
  };

  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}
