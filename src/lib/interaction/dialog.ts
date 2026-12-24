import {
  batch,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  getOwner,
  onCleanup,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js";
import { isCoarsePointer } from "../composer/composerKeys";
import { isKeyboardActivation } from "./keyGuards";
import { bindOverlay, canTakeFocus, popoverOpener, type OverlayCloseReason } from "./overlay";
import {
  MODAL_EXIT_MS,
  PRESENCE_EXIT_MS,
  PROMOTE_EXIT_MS,
  SHEET_EXIT_MS,
} from "../motion/presence";
import { prefersReducedMotion } from "../motion/spring";
import { isEditableElement } from "../platform/viewport";

export type DialogExitVariant = "dismiss" | "promote";

export function resolveDialogExitMs(options: {
  sheet: boolean;
  hasLeft?: boolean;
  exitMs?: number;
  exitVariant?: DialogExitVariant;
  motion?: "none";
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
  isOpen: Accessor<boolean>;
  host: () => HTMLElement | undefined;
  panel: () => HTMLElement | undefined;
  returnFocus: () => HTMLElement | null | undefined;
  restoreFocus?: () => boolean;
  openedByKeyboard?: () => boolean;
  initialFocus?: () => HTMLElement | null | undefined;
  passKey?: (e: KeyboardEvent) => boolean;
  deferRestoreMs?: () => number;
  registerFlushRestore?: (flush: () => void) => void;
  onClose: (reason: OverlayCloseReason) => void;
}

interface PendingRestore {
  opener: HTMLElement;
  cancel: () => void;
  flush: () => void;
}

let pendingRestore: PendingRestore | undefined;

function focusedElement(): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null;
  return active === document.body ? null : active;
}

function takePendingRestore(opener: HTMLElement | null): HTMLElement | null {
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

function claimFocus(
  returnFocus: DialogBinding["returnFocus"],
  byKeyboard: boolean,
): HTMLElement | null {
  const active = focusedElement();
  const popover = active ? popoverOpener(active) : undefined;
  const opener = takePendingRestore(returnFocus() ?? popover ?? active);
  if (!popover && !byKeyboard && isCoarsePointer() && isEditableElement(active)) active?.blur();
  return opener;
}

const FOCUS_KEY = "data-focus-key";

function liveOpener(opener: HTMLElement): HTMLElement {
  if (opener.isConnected) return opener;
  const key = opener.getAttribute(FOCUS_KEY);
  if (!key) return opener;
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(key) : key;
  const twins = Array.from(document.querySelectorAll<HTMLElement>(`[${FOCUS_KEY}="${escaped}"]`));
  return twins.find((el) => canTakeFocus(el) && !el.closest('[aria-hidden="true"]')) ?? opener;
}

function restoreFocus(
  opener: HTMLElement,
  byKeyboard: boolean,
  fallback?: () => HTMLElement | null | undefined,
): void {
  const active = focusedElement();
  if (active && !active.closest("[inert]")) return;
  if (isCoarsePointer() && !byKeyboard) return;
  let target = liveOpener(opener);
  if (!canTakeFocus(target) && fallback) {
    const next = fallback();
    if (next) target = liveOpener(next);
  }
  if (canTakeFocus(target)) target.focus({ preventScroll: true });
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
    escaped = false;
    pointerClosing = false;
  };

  const scheduleRestore = (target: HTMLElement, byKeyboard: boolean) => {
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

  createRenderEffect(() => {
    if (!dialog.isOpen()) return;
    keyboardAction = false;
    pointerClosing = false;
    const openedByKbd = Boolean(untrack(() => dialog.openedByKeyboard?.()));
    const claimed = untrack(() => dialog.returnFocus());
    const opener = untrack(() => claimFocus(() => claimed, openedByKbd));
    const onPanelPointerDown = () => {
      keyboardAction = false;
    };
    const onPanelKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") keyboardAction = true;
    };
    const onPanelClick = (e: MouseEvent) => {
      keyboardAction = isKeyboardActivation(e);
    };
    let boundPanel: HTMLElement | undefined;
    const bindPanelIntent = (el: HTMLElement | undefined) => {
      if (!el || boundPanel === el || typeof el.addEventListener !== "function") return;
      boundPanel = el;
      el.addEventListener("pointerdown", onPanelPointerDown, true);
      el.addEventListener("keydown", onPanelKeyDown, true);
      el.addEventListener("click", onPanelClick, true);
    };
    bindPanelIntent(untrack(dialog.panel));
    const focusFrame = requestAnimationFrame(() => {
      const panel = dialog.panel();
      bindPanelIntent(panel);
      if (!panel || containsAcrossShadows(panel, document.activeElement)) return;
      const target = dialog.initialFocus?.();
      if (target && containsAcrossShadows(panel, target)) target.focus({ preventScroll: true });
      if (!containsAcrossShadows(panel, document.activeElement))
        panel.focus({ preventScroll: true });
    });
    onCleanup(() => {
      cancelAnimationFrame(focusFrame);
      if (boundPanel) {
        boundPanel.removeEventListener("pointerdown", onPanelPointerDown, true);
        boundPanel.removeEventListener("keydown", onPanelKeyDown, true);
        boundPanel.removeEventListener("click", onPanelClick, true);
      }
      const byKeyboard = escaped || keyboardAction || (openedByKbd && !pointerClosing);
      keyboardAction = false;
      blurInsideClosingDialog(untrack(dialog.host), untrack(dialog.panel));
      const latest = untrack(() => dialog.returnFocus());
      const target = takePendingRestore(latest && latest !== claimed ? latest : opener);
      if (!target || untrack(() => dialog.restoreFocus?.() === false)) return;
      scheduleRestore(target, byKeyboard);
    });
    bindOverlay({
      modal: true,
      host: dialog.host,
      panel: dialog.panel,
      passKey: dialog.passKey,
      onClose: close,
    });
  });

  return close;
}

export function afterFirstPaint(run: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(run);
  });
  return () => cancelAnimationFrame(frame);
}

interface DeferredClose {
  pending: Accessor<boolean>;
  schedule: (close: () => void) => void;
  handoff: (commit: () => void, close: () => void) => boolean;
  cancel: () => void;
}

export function createDeferredClose(): DeferredClose {
  const [pending, setPending] = createSignal(false);
  let generation = 0;
  let cancelFrame: (() => void) | null = null;

  const cancel = () => {
    generation++;
    cancelFrame?.();
    cancelFrame = null;
    setPending(false);
  };

  if (getOwner()) onCleanup(cancel);

  const arm = (token: number, close: () => void) => {
    cancelFrame = afterFirstPaint(() => {
      cancelFrame = null;
      if (token !== generation) return;
      batch(() => {
        setPending(false);
        close();
      });
    });
  };

  const schedule = (close: () => void) => {
    const token = ++generation;
    cancelFrame?.();
    cancelFrame = null;
    setPending(true);
    arm(token, close);
  };

  const handoff = (commit: () => void, close: () => void): boolean => {
    if (untrack(pending)) return false;
    const token = ++generation;
    setPending(true);
    try {
      commit();
    } catch (err) {
      if (token === generation) setPending(false);
      throw err;
    }
    if (token !== generation) return true;
    arm(token, close);
    return true;
  };

  return { pending, schedule, handoff, cancel };
}

export function createEnterPhase(options: {
  mounted: Accessor<boolean>;
  visible: Accessor<boolean>;
  immediate: () => boolean;
}): Accessor<boolean> {
  const [entered, setEntered] = createSignal(false);
  const mounted = createMemo(() => options.mounted());
  const visible = createMemo(() => options.visible());
  createRenderEffect(() => {
    if (!mounted()) {
      setEntered(false);
      return;
    }
    if (!visible() || untrack(entered)) return;
    if (untrack(options.immediate)) {
      setEntered(true);
      return;
    }
    onCleanup(afterFirstPaint(() => setEntered(true)));
  });
  return () => visible() && entered();
}

interface DragDismissal {
  isActive: Accessor<boolean>;
  hasLeft: Accessor<boolean>;
  start: (durationMs: number) => void;
  cancel: () => void;
}

export function createDragDismissal(isOpen: Accessor<boolean>, close: () => void): DragDismissal {
  const [phase, setPhase] = createSignal<"idle" | "leaving" | "left">("idle");
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    if (untrack(phase) !== "leaving") return;
    clearTimeout(timer);
    setPhase("idle");
  };

  createEffect(() => {
    if (!isOpen()) cancel();
  });
  onCleanup(() => clearTimeout(timer));

  return {
    isActive: () => phase() !== "idle",
    hasLeft: () => phase() === "left",
    start: (durationMs) => {
      clearTimeout(timer);
      setPhase("leaving");
      timer = setTimeout(() => {
        setPhase("left");
        close();
        setPhase("idle");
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
