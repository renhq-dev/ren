import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  onCleanup,
  onFlush,
  untrack,
  type Accessor,
} from "solid-js";
import { focusOverlayFallback } from "./focusHandoff";
import { isImeKeyEvent, isKeyboardActivation } from "./inputGuards";
import {
  attachOverlay,
  canTakeFocus,
  focusTarget,
  popoverOpener,
  type BackdropOptions,
  type ModalOfflineMeta,
  type OverlayCloseReason,
} from "./overlay";
import {
  afterFirstPaint,
  MODAL_EXIT_MS,
  PRESENCE_EXIT_MS,
  PROMOTE_EXIT_MS,
  SHEET_EXIT_MS,
} from "../motion/presence";
import { isCoarsePointer, prefersReducedMotion } from "../platform/media";
import { isEditableElement } from "../platform/viewport";

export interface DialogFooterConfirm {
  prompt: string;
  keepLabel: string;
  confirmLabel: string;
  onKeep: () => void;
  onConfirm: () => void;
}

export type DialogExitVariant = "dismiss" | "promote";

export function resolveDialogExitMs(options: {
  sheet: boolean;
  hasLeft?: boolean | undefined;
  exitMs?: number | undefined;
  exitVariant?: DialogExitVariant | undefined;
  motion?: "none" | undefined;
}): number {
  if (options.hasLeft || options.motion === "none") return 0;
  if (options.exitVariant === "promote") {
    return prefersReducedMotion() ? 0 : (options.exitMs ?? PROMOTE_EXIT_MS);
  }
  if (!options.sheet && prefersReducedMotion()) return 0;
  const defaultExitMs = options.sheet
    ? prefersReducedMotion()
      ? PRESENCE_EXIT_MS
      : SHEET_EXIT_MS
    : MODAL_EXIT_MS;
  return options.exitMs ?? defaultExitMs;
}

export function createExitVariant(
  exiting: Accessor<boolean>,
  variant: () => DialogExitVariant | undefined,
): Accessor<DialogExitVariant | undefined> {
  return createMemo<DialogExitVariant | undefined>((previous) => {
    if (!exiting()) return undefined;
    if (previous !== undefined) return previous;
    return untrack(variant) === "promote" ? "promote" : "dismiss";
  });
}

interface DialogBinding {
  backdrop?: BackdropOptions;
  isOpen: Accessor<boolean>;
  host: () => HTMLElement | undefined;
  panel: () => HTMLElement | undefined;
  returnFocus: () => HTMLElement | null | undefined;
  restoreFocus?: (() => boolean) | undefined;
  openedByKeyboard?: (() => boolean) | undefined;
  focusReady?: () => boolean;
  initialFocus?: (() => HTMLElement | null | undefined) | undefined;
  tabStops?: (() => HTMLElement[] | undefined) | undefined;
  passKey?: ((e: KeyboardEvent) => boolean) | undefined;
  offline?: ModalOfflineMeta | undefined;
  deferRestoreMs?: (() => number) | undefined;
  registerFlushRestore?: ((flush: () => void) => void) | undefined;
  onClose: (reason: OverlayCloseReason) => void;
}

type Opener = HTMLElement | SVGElement;

interface PendingRestore {
  opener: Opener | null;
  cancel: () => void;
  flush: () => void;
}

let pendingRestore: PendingRestore | undefined;

function focusedElement() {
  const active = document.activeElement;
  return active === document.body ? null : focusTarget(active);
}

function takePendingRestore(opener: Opener | null): Opener | null {
  const pending = pendingRestore;
  if (!pending) return opener;
  pending.cancel();
  pendingRestore = undefined;
  return opener && !opener.closest("[inert]") ? opener : pending.opener;
}

function blurInsideClosingDialog(
  host: HTMLElement | undefined,
  panel: HTMLElement | undefined,
): void {
  const active = focusedElement();
  if (!active) return;
  if (
    (host && containsAcrossShadows(host, active)) ||
    (panel && containsAcrossShadows(panel, active))
  ) {
    active.blur();
  }
}

function claimFocus(returnFocus: DialogBinding["returnFocus"], byKeyboard: boolean): Opener | null {
  const active = focusedElement();
  const popover = active ? popoverOpener(active) : undefined;
  const opener = takePendingRestore(returnFocus() ?? popover ?? active);
  if (!popover && !byKeyboard && isCoarsePointer() && isEditableElement(active)) active?.blur();
  return opener;
}

const FOCUS_KEY = "data-focus-key";

function liveOpener(opener: Opener): Opener {
  const key = opener.getAttribute(FOCUS_KEY);
  if (!key || canTakeFocus(opener)) return opener;
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(key) : key;
  const twins = Array.from(document.querySelectorAll<HTMLElement>(`[${FOCUS_KEY}="${escaped}"]`));
  return twins.find((el) => canTakeFocus(el) && !el.closest('[aria-hidden="true"]')) ?? opener;
}

function restoreFocus(
  opener: Opener | null,
  byKeyboard: boolean,
  fallback?: () => HTMLElement | null | undefined,
): void {
  const active = focusedElement();
  if (active && !active.closest("[inert]")) return;
  if (isCoarsePointer() && !byKeyboard) return;
  let target = opener && liveOpener(opener);
  if (!canTakeFocus(target) && fallback) {
    const next = fallback();
    if (next) target = liveOpener(next);
  }
  if (canTakeFocus(target)) target.focus({ preventScroll: true });
  if (byKeyboard) focusOverlayFallback();
}

export function containsAcrossShadows(
  container: Pick<Node, "contains">,
  node: Node | null | undefined,
): boolean {
  let current: (Node & { host?: Node }) | null = node ?? null;
  while (current) {
    if (container.contains(current)) return true;
    const next = current.parentNode ?? current.host ?? null;
    if (next === current) return false;
    current = next;
  }
  return false;
}

export function bindDialog(dialog: DialogBinding): (reason: OverlayCloseReason) => void {
  let escaped = false;
  let pointerClosing = false;
  let keyboardAction = false;
  let ownFlush: (() => void) | undefined;

  const close = (reason: OverlayCloseReason) => {
    if (!untrack(dialog.isOpen)) return;
    escaped = reason === "escape";
    pointerClosing = reason === "dismiss" && !keyboardAction;
    dialog.onClose(reason);
    onFlush(() => {
      escaped = false;
      pointerClosing = false;
    });
  };

  const scheduleRestore = (target: Opener | null, byKeyboard: boolean) => {
    const deferMs =
      byKeyboard || prefersReducedMotion() ? 0 : (untrack(() => dialog.deferRestoreMs?.()) ?? 0);
    let settled = false;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKeyDown = () => flush();
    const cancel = () => {
      if (settled) return;
      settled = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown, true);
      if (ownFlush === flush) ownFlush = undefined;
    };
    const flush = () => {
      if (settled) return;
      cancel();
      if (pendingRestore?.opener === target) pendingRestore = undefined;
      restoreFocus(target, byKeyboard, dialog.returnFocus);
    };
    ownFlush = flush;
    if (deferMs > 0) {
      document.addEventListener("keydown", onKeyDown, true);
      timer = setTimeout(flush, deferMs);
    } else {
      frame = requestAnimationFrame(flush);
    }
    pendingRestore = { opener: target, cancel, flush };
  };

  dialog.registerFlushRestore?.(() => {
    ownFlush?.();
  });

  let bindPanelIntent: ((el: HTMLElement | undefined) => void) | null = null;

  createEffect(dialog.isOpen, (open) => {
    if (!open) return undefined;
    keyboardAction = false;
    pointerClosing = false;
    const openedByKbd = Boolean(untrack(() => dialog.openedByKeyboard?.()));
    const claimed = untrack(() => dialog.returnFocus());
    const opener = untrack(() => claimFocus(() => claimed, openedByKbd));
    const onPanelPointerDown = () => {
      keyboardAction = false;
    };
    const onPanelKeyDown = (e: KeyboardEvent) => {
      if (isImeKeyEvent(e)) return;
      if (e.key === "Enter" || e.key === " ") keyboardAction = true;
    };
    const onPanelClick = (e: MouseEvent) => {
      keyboardAction = isKeyboardActivation(e);
    };
    let boundPanel: HTMLElement | undefined;
    const attachPanel = (el: HTMLElement | undefined) => {
      if (!el || boundPanel === el || typeof el.addEventListener !== "function") return;
      boundPanel = el;
      el.addEventListener("pointerdown", onPanelPointerDown, true);
      el.addEventListener("keydown", onPanelKeyDown, true);
      el.addEventListener("click", onPanelClick, true);
    };
    bindPanelIntent = attachPanel;
    attachPanel(untrack(dialog.panel));
    const removeOverlay = attachOverlay({
      modal: true,
      backdrop: dialog.backdrop,
      host: dialog.host,
      panel: dialog.panel,
      tabStops: dialog.tabStops,
      passKey: dialog.passKey,
      offline: dialog.offline,
      onClose: close,
    });
    return () => {
      if (bindPanelIntent === attachPanel) bindPanelIntent = null;
      removeOverlay();
      if (boundPanel) {
        boundPanel.removeEventListener("pointerdown", onPanelPointerDown, true);
        boundPanel.removeEventListener("keydown", onPanelKeyDown, true);
        boundPanel.removeEventListener("click", onPanelClick, true);
      }
      const byKeyboard = escaped || keyboardAction || (openedByKbd && !pointerClosing);
      escaped = false;
      pointerClosing = false;
      keyboardAction = false;
      blurInsideClosingDialog(untrack(dialog.host), untrack(dialog.panel));
      const latest = untrack(() => dialog.returnFocus());
      const target = takePendingRestore(latest && latest !== claimed ? latest : opener);
      if ((!target && !byKeyboard) || untrack(() => dialog.restoreFocus?.() === false)) return;
      scheduleRestore(target, byKeyboard);
    };
  });

  const canFocus = createMemo(
    () => dialog.isOpen() && (dialog.focusReady ? dialog.focusReady() : true),
  );
  createEffect(canFocus, (ready) => {
    if (!ready) return undefined;
    const focusFrame = requestAnimationFrame(() => {
      const panel = untrack(dialog.panel);
      bindPanelIntent?.(panel);
      if (!panel || containsAcrossShadows(panel, document.activeElement)) return;
      const target = untrack(() => dialog.initialFocus?.());
      if (target && containsAcrossShadows(panel, target)) target.focus({ preventScroll: true });
      if (!containsAcrossShadows(panel, document.activeElement))
        panel.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(focusFrame);
  });

  return close;
}

export function createDeferredClose() {
  let isPending = false;
  const [pending, setPending] = createSignal(false);
  let generation = 0;
  let cancelFrame: (() => void) | null = null;

  const stopFrame = () => {
    generation++;
    cancelFrame?.();
    cancelFrame = null;
    isPending = false;
  };

  const cancel = () => {
    stopFrame();
    setPending(false);
  };

  if (getOwner()) onCleanup(stopFrame);

  const arm = (token: number, close: () => void) => {
    cancelFrame = afterFirstPaint(() => {
      cancelFrame = null;
      if (token !== generation) return;
      isPending = false;
      setPending(false);
      close();
    });
  };

  const schedule = (close: () => void) => {
    const token = ++generation;
    cancelFrame?.();
    cancelFrame = null;
    isPending = true;
    setPending(true);
    arm(token, close);
  };

  const handoff = (commit: () => void, close: () => void): boolean => {
    if (isPending) return false;
    const token = ++generation;
    isPending = true;
    setPending(true);
    try {
      commit();
    } catch (err) {
      if (token === generation) {
        isPending = false;
        setPending(false);
      }
      throw err;
    }
    if (token !== generation) return true;
    arm(token, close);
    return true;
  };

  return { pending, schedule, handoff, cancel };
}

export function createDragDismissal(isOpen: Accessor<boolean>, close: () => void) {
  let currentPhase: "idle" | "leaving" | "left" = "idle";
  const [phase, setPhase] = createSignal<"idle" | "leaving" | "left">("idle");
  let timer: ReturnType<typeof setTimeout> | undefined;

  const updatePhase = (next: "idle" | "leaving" | "left") => {
    currentPhase = next;
    setPhase(next);
  };

  const cancel = () => {
    if (currentPhase !== "leaving") return;
    clearTimeout(timer);
    updatePhase("idle");
  };

  createEffect(isOpen, (open) => {
    if (!open) cancel();
  });
  onCleanup(() => clearTimeout(timer));

  return {
    isActive: () => phase() !== "idle",
    hasLeft: () => phase() === "left",
    start: (durationMs: number) => {
      clearTimeout(timer);
      updatePhase("leaving");
      timer = setTimeout(() => {
        updatePhase("left");
        close();
        onFlush(() => {
          if (currentPhase === "left") updatePhase("idle");
        });
      }, durationMs);
    },
    cancel,
  };
}

type KeyDownEvent = Parameters<JSX.EventHandler<HTMLDivElement, KeyboardEvent>>[0];

export function forwardKeyDown(
  handler: () => JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent> | undefined,
  isDismissing: Accessor<boolean>,
): (e: KeyDownEvent) => void {
  return (e) => {
    const target = handler();
    if (!target || isDismissing()) return;
    if (typeof target === "function") target(e);
    else target[0](target[1], e);
  };
}
