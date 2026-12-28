import {
  batch,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  onCleanup,
  untrack,
} from "solid-js";
import { createDeferredClose } from "../interaction/dialog";
import { focusFirstAvailable, isFocusLost } from "../interaction/focusHandoff";
import { attachFocusTrap, isModalOpen } from "../interaction/overlay";
import { bindMobileDrawerDrag } from "../motion/gestures";
import { isCoarsePointer, prefersReducedMotion } from "../platform/media";
import { isEditableElement } from "../platform/viewport";

export type GlideIntent = Event | "shortcut";

export function isPointerGlideIntent(intent?: GlideIntent): boolean {
  if (!intent || intent === "shortcut") return false;
  const event = intent as Partial<Pick<MouseEvent, "detail">> & { pointerType?: string };
  return (event.detail ?? 0) > 0 || Boolean(event.pointerType);
}

export function asFocusableEl(node: unknown): HTMLElement | null {
  if (!node || typeof node !== "object") return null;
  if (typeof HTMLElement !== "undefined") {
    return node instanceof HTMLElement ? node : null;
  }
  return "focus" in node && typeof (node as HTMLElement).focus === "function"
    ? (node as HTMLElement)
    : null;
}

export type MobileDrawerPhase =
  | { kind: "closed"; motion: "none" | undefined }
  | { kind: "open"; motion: "none" | undefined }
  | { kind: "closing"; motion: "none" | undefined };

export type MobileDrawerEvent =
  | { type: "open"; motion: "none" | undefined }
  | { type: "close-immediate"; motion: "none" | undefined }
  | { type: "close-animated"; motion: "none" | undefined }
  | { type: "settle" }
  | { type: "clear-motion" };

export function reduceMobileDrawerPhase(
  prev: MobileDrawerPhase,
  event: MobileDrawerEvent,
): MobileDrawerPhase {
  switch (event.type) {
    case "open":
      return { kind: "open", motion: event.motion };
    case "close-immediate":
      return { kind: "closed", motion: event.motion };
    case "close-animated":
      return { kind: "closing", motion: event.motion };
    case "settle":
      return prev.kind === "closing" ? { kind: "closed", motion: prev.motion } : prev;
    case "clear-motion":
      return prev.motion === undefined ? prev : { ...prev, motion: undefined };
    default:
      return prev;
  }
}

interface MobileDrawerRefs {
  shell: () => HTMLDivElement | undefined;
  aside: () => HTMLElement | undefined;
  main: () => HTMLElement | undefined;
  scrim: () => HTMLDivElement | undefined;
  chrome: () => HTMLDivElement | undefined;
}

interface MobileDrawerControllerOptions {
  isMobile: () => boolean;
  hasBooted: () => boolean;
  refs: MobileDrawerRefs;
}

function queryHtml(el: HTMLElement | undefined, selector: string): HTMLElement | null {
  const fn = (el as { querySelector?: (s: string) => Element | null } | undefined)?.querySelector;
  const found = typeof fn === "function" ? fn.call(el, selector) : null;
  return found instanceof HTMLElement ? found : null;
}

function setAriaHidden(el: HTMLElement | undefined, hidden: boolean) {
  if (!el || typeof el.getAttribute !== "function") return;
  if (hidden) {
    if (el.getAttribute("aria-hidden") !== "true") el.setAttribute("aria-hidden", "true");
  } else if (el.getAttribute("aria-hidden") !== null) {
    el.removeAttribute("aria-hidden");
  }
}

export function createMobileDrawerController(options: MobileDrawerControllerOptions) {
  const [phase, setPhase] = createSignal<MobileDrawerPhase>({
    kind: "closed",
    motion: undefined,
  });
  const deferredClose = createDeferredClose();

  const dispatch = (event: MobileDrawerEvent) =>
    setPhase((prev) => reduceMobileDrawerPhase(prev, event));

  const mobileLeftSidebarOpen = createMemo(() => phase().kind === "open");
  const mobileLeftSidebarMotion = createMemo(() => phase().motion);
  const mobileLeftSidebarSettled = createMemo(() => phase().kind !== "closing");

  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let inertMain: HTMLElement | null = null;
  let pendingMainFocus: (() => void) | null = null;
  let opener: HTMLElement | null = null;
  let openedByKeyboard = false;
  let closeByKeyboard = false;
  let restoreOnClose = true;
  let focusFrame = 0;
  let pendingReveal: HTMLElement | null = null;
  let lastOpen = false;
  let lastIsMobile = untrack(options.isMobile);

  const flushPendingMainFocus = () => {
    const mainEl = options.refs.main();
    if (!pendingMainFocus || mainEl?.inert || (options.isMobile() && mobileLeftSidebarOpen())) {
      return;
    }
    const run = pendingMainFocus;
    pendingMainFocus = null;
    run();
  };

  const runWhenMainInteractive = (run: () => void) => {
    const mainEl = options.refs.main();
    if (!options.isMobile() || (!mobileLeftSidebarOpen() && !mainEl?.inert)) {
      pendingMainFocus = null;
      run();
      return;
    }
    pendingMainFocus = run;
  };

  const clearSettleTimer = () => {
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
      settleTimer = undefined;
    }
  };

  const settle = () => {
    clearSettleTimer();
    dispatch({ type: "settle" });
  };

  const engageMainInert = () => {
    const mainEl = options.refs.main();
    if (!mainEl || inertMain === mainEl) return;
    mainEl.inert = true;
    inertMain = mainEl;
  };

  const clearMainInert = () => {
    if (!inertMain) return;
    inertMain.inert = false;
    inertMain = null;
  };

  const cancelFocusFrame = () => {
    if (!focusFrame) return;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(focusFrame);
    focusFrame = 0;
  };

  const focusEntry = () => {
    cancelFocusFrame();
    if (typeof requestAnimationFrame !== "function") return;
    focusFrame = requestAnimationFrame(() => {
      focusFrame = 0;
      const asideEl = options.refs.aside();
      if (
        !options.isMobile() ||
        !mobileLeftSidebarOpen() ||
        isModalOpen() ||
        !asideEl ||
        asideEl.inert
      ) {
        return;
      }
      const active = document.activeElement;
      if (active && asideEl.contains(active)) return;
      const activeThread = queryHtml(
        asideEl,
        '[data-thread-row-active="true"] button:not(:disabled)',
      );
      const moving = asideEl.getAttribute("data-gliding") || asideEl.getAttribute("data-swiping");
      const focus = (candidate: HTMLElement | null) => {
        if (!focusFirstAvailable([candidate], { reveal: !moving })) return false;
        if (moving) pendingReveal = candidate;
        return true;
      };
      if (focus(activeThread)) return;
      for (const control of asideEl.querySelectorAll("button")) {
        if (control.tabIndex >= 0 && focus(control)) return;
      }
    });
  };

  const restoreOpener = (targetOpener: HTMLElement | null, byKeyboard: boolean) => {
    cancelFocusFrame();
    if (typeof requestAnimationFrame !== "function") return;
    focusFrame = requestAnimationFrame(() => {
      focusFrame = 0;
      const asideEl = options.refs.aside();
      if ((options.isMobile() && mobileLeftSidebarOpen()) || isModalOpen() || pendingMainFocus) {
        return;
      }
      if (!isFocusLost(asideEl)) return;
      const toggle =
        queryHtml(options.refs.chrome(), '[data-focus-key="left-sidebar"]') ??
        queryHtml(options.refs.main(), '[data-focus-key="left-sidebar"]');
      const coarse = isCoarsePointer();
      const allowOpener =
        Boolean(targetOpener) &&
        !asideEl?.contains(targetOpener) &&
        (!coarse || byKeyboard || !isEditableElement(targetOpener));
      focusFirstAvailable([allowOpener ? targetOpener : null, toggle], { reveal: true });
    });
  };

  const captureOpener = (intent?: GlideIntent) => {
    const mainEl = options.refs.main();
    const activeEl = asFocusableEl(document.activeElement);
    const active = activeEl && activeEl !== document.body ? activeEl : null;
    const eventTarget =
      intent && intent !== "shortcut" && "currentTarget" in intent
        ? asFocusableEl(intent.currentTarget)
        : null;
    opener = active && mainEl?.contains(active) ? active : (eventTarget ?? active);
    openedByKeyboard = !isPointerGlideIntent(intent);
    closeByKeyboard = false;
    restoreOnClose = true;
  };

  const blurMainFocus = () => {
    const mainEl = options.refs.main();
    if (
      mainEl &&
      document.activeElement instanceof HTMLElement &&
      mainEl.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
  };

  const blurLeftSidebarFocus = () => {
    const asideEl = options.refs.aside();
    if (
      asideEl &&
      document.activeElement instanceof HTMLElement &&
      asideEl.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
  };

  const applyOpen = (next: boolean | ((prev: boolean) => boolean), motion?: "none") =>
    batch(() => {
      deferredClose.cancel();
      const prevOpen = untrack(mobileLeftSidebarOpen);
      const target = typeof next === "function" ? next(prevOpen) : next;
      if (target) {
        dispatch({ type: "open", motion });
        return true;
      }
      const immediate =
        !untrack(options.isMobile) || !prevOpen || prefersReducedMotion() || motion === "none";
      dispatch({ type: immediate ? "close-immediate" : "close-animated", motion });
      return false;
    });

  const setMobileLeftSidebarOpen = (next: boolean | ((prev: boolean) => boolean)) =>
    applyOpen(next, undefined);

  const open = (intent?: GlideIntent) => {
    if (mobileLeftSidebarOpen()) return;
    captureOpener(intent);
    blurMainFocus();
    applyOpen(true, isPointerGlideIntent(intent) ? undefined : "none");
  };

  const toggle = (intent?: GlideIntent) => {
    const opening = !mobileLeftSidebarOpen();
    if (opening) {
      captureOpener(intent);
      blurMainFocus();
    } else {
      restoreOnClose = true;
      closeByKeyboard = !isPointerGlideIntent(intent);
    }
    applyOpen(opening, isPointerGlideIntent(intent) ? undefined : "none");
  };

  const close = (opts?: { restoreFocus?: boolean; byKeyboard?: boolean }) => {
    deferredClose.cancel();
    if (!options.isMobile()) return;
    restoreOnClose = Boolean(opts?.restoreFocus);
    closeByKeyboard = Boolean(opts?.byKeyboard);
    applyOpen(false, untrack(mobileLeftSidebarMotion));
  };

  const deferClose = (onClosed?: () => void) => {
    if (!options.isMobile() || !mobileLeftSidebarOpen()) {
      deferredClose.cancel();
      return;
    }
    deferredClose.schedule(() => {
      if (!options.isMobile()) return;
      restoreOnClose = false;
      closeByKeyboard = false;
      applyOpen(false, untrack(mobileLeftSidebarMotion));
      onClosed?.();
    });
  };

  createEffect(() => {
    const mobile = options.isMobile();
    const isOpen = mobileLeftSidebarOpen();
    const settled = mobileLeftSidebarSettled();
    const overlayLeft = mobile && isOpen;
    const hideAside = mobile && !isOpen;
    const openingOnMobile = mobile && isOpen && (!lastOpen || !lastIsMobile);
    const closingOnMobile = mobile && lastIsMobile && !isOpen && lastOpen;
    lastIsMobile = mobile;
    lastOpen = isOpen;

    const mainEl = options.refs.main();
    const asideEl = options.refs.aside();

    if (overlayLeft) pendingMainFocus = null;
    setAriaHidden(mainEl, overlayLeft);
    setAriaHidden(asideEl, hideAside);

    if (!overlayLeft) {
      pendingReveal = null;
      clearMainInert();
    }

    const maybeRestoreMobileFocus = () => {
      const shouldRestore = closingOnMobile && restoreOnClose && !pendingMainFocus;
      const savedOpener = opener;
      const byKeyboard = closeByKeyboard || openedByKeyboard;
      if (closingOnMobile) {
        opener = null;
        openedByKeyboard = false;
        closeByKeyboard = false;
        restoreOnClose = true;
      }
      if (shouldRestore) restoreOpener(savedOpener, byKeyboard);
    };

    if (!mobile) {
      cancelFocusFrame();
      settle();
      if (asideEl) asideEl.inert = false;
      flushPendingMainFocus();
      return;
    }

    if (overlayLeft) {
      blurMainFocus();
      if (asideEl) asideEl.inert = false;
      if (openingOnMobile) focusEntry();
      settle();
    } else if (settled) {
      if (closingOnMobile) {
        blurLeftSidebarFocus();
        clearSettleTimer();
      }
      if (asideEl) asideEl.inert = true;
      flushPendingMainFocus();
      if (closingOnMobile) maybeRestoreMobileFocus();
      return;
    } else if (closingOnMobile) {
      blurLeftSidebarFocus();
      clearSettleTimer();
      settleTimer = setTimeout(settle, 900);
      flushPendingMainFocus();
      maybeRestoreMobileFocus();
    } else {
      flushPendingMainFocus();
    }

    const unbindTrap = attachFocusTrap({
      allowed: () => (isOpen ? options.refs.aside() : options.refs.main()),
      blocked: () => (isOpen ? options.refs.main() : options.refs.aside()),
      onReachesPage: overlayLeft ? engageMainInert : undefined,
    });
    onCleanup(unbindTrap);
  });

  const mountDrag = () =>
    createRoot((dispose) => {
      createEffect(() => {
        if (!options.isMobile()) return;
        const unbind = untrack(() => {
          const shellEl = options.refs.shell();
          const mainEl = options.refs.main();
          const asideEl = options.refs.aside();
          if (!shellEl || !mainEl || !asideEl) return undefined;
          return bindMobileDrawerDrag({
            shellEl,
            mainEl,
            asideEl,
            getScrimEl: options.refs.scrim,
            isDrawer: options.isMobile,
            isEnabled: () => options.isMobile() && options.hasBooted() && !isModalOpen(),
            isOpen: mobileLeftSidebarOpen,
            ignoreTarget: (target) => {
              if (target.closest("[data-picker-popover], [data-sidebar-menu]") !== null)
                return true;
              const dialog = target.closest('[role="dialog"]');
              return dialog !== null && dialog !== asideEl;
            },
            onOpen: () => {
              blurMainFocus();
              setMobileLeftSidebarOpen(true);
            },
            onClose: () => setMobileLeftSidebarOpen(false),
            onOpenCommit: blurMainFocus,
            onDragStart: () => {
              dispatch({ type: "clear-motion" });
              deferredClose.cancel();
            },
            onSettle: (open) => {
              settle();
              if (open && pendingReveal && pendingReveal === document.activeElement) {
                pendingReveal.scrollIntoView({ block: "nearest" });
              }
              pendingReveal = null;
            },
          });
        });
        if (unbind) onCleanup(unbind);
      });
      return dispose;
    });

  const cleanup = () => {
    cancelFocusFrame();
    clearSettleTimer();
    clearMainInert();
  };

  return {
    mobileLeftSidebarOpen,
    mobileLeftSidebarMotion,
    setMobileLeftSidebarOpen,
    open,
    toggle,
    close,
    deferClose,
    runWhenMainInteractive,
    blurMainFocus,
    mountDrag,
    cleanup,
  };
}
