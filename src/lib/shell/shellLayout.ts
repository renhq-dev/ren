import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import { createDeferredClose } from "../interaction/dialog";
import { isImeComposing } from "../interaction/ime";
import { focusFirstAvailable, isFocusLost } from "../interaction/focusHandoff";
import { bindMobileDrawerDrag, prefersReducedMotion } from "../motion/gestures";
import {
  canDockRightSidebar,
  clampRightSidebarWidth,
  clampLeftWidth,
  defaultLayoutPrefs,
  LEFT_MIN,
  loadLayoutPrefs,
  MACOS_LEFT_MIN,
  maxRightSidebarWidthForViewport,
  saveLayoutPrefs,
} from "./layout";
import { MOBILE_BREAKPOINT } from "../platform/media";
import {
  hasPopover,
  isModalOpen,
  isOverlayOpen,
  reachesPage,
  tabbableIn,
  tabLeaves,
  topPopover,
} from "../interaction/overlay";
import { isMacShell } from "../platform/platform";
import {
  type ChromeSide,
  glideChrome,
  glidePanes,
  livePaneWidth,
  PANE_GLIDE_MS,
  readChromePose,
  stopChromeGlide,
  stopPaneGlide,
  type PaneGlideRequest,
} from "./paneGlide";
import {
  bindVisualViewport,
  isEditableElement,
  onVisualViewportResize,
} from "../platform/viewport";

const DOUBLE_CLICK_SLOP_PX = 4;

type ShellSidebar = "left" | "right";
type BarPopover = "title" | "rightSidebar";
type GlideIntent = Event | "shortcut";

interface ShellLayoutOptions {
  hasBooted: () => boolean;
  hasThread: () => boolean;
  hasDraft: () => boolean;
  readyThreadId: () => string | undefined;
}

export type ShellLayout = ReturnType<typeof createShellLayout>;

export function createShellLayout(options: ShellLayoutOptions) {
  const leftMin = isMacShell() ? MACOS_LEFT_MIN : LEFT_MIN;
  const initial = loadLayoutPrefs(undefined, leftMin);
  const [leftSidebarWidth, setLeftSidebarWidth] = createSignal(initial.leftWidth);
  const [leftSidebarOpen, setLeftSidebarOpen] = createSignal(initial.leftOpen);
  const [rightSidebarOpen, setRightSidebarOpen] = createSignal(initial.detailsOpen);
  const [rightSidebarWidth, setRightSidebarWidth] = createSignal(initial.detailsWidth);
  const [barPopover, setBarPopover] = createSignal<BarPopover | null>(null);
  const [barPopoverMotion, setBarPopoverMotion] = createSignal<"none" | undefined>(undefined);
  const [barPopoverByKeyboard, setBarPopoverByKeyboard] = createSignal(false);
  const [barPopoverReturnFocus, setBarPopoverReturnFocus] = createSignal<HTMLElement | null>(null);
  const [viewportWidth, setViewportWidth] = createSignal(window.innerWidth);
  const [isMobile, setIsMobile] = createSignal(
    typeof window !== "undefined" ? window.innerWidth < MOBILE_BREAKPOINT : false,
  );
  const [mobileLeftSidebarOpen, setMobileLeftSidebarOpen] = createSignal(false);
  const [mobileLeftSidebarMotion, setMobileLeftSidebarMotion] = createSignal<"none" | undefined>(
    undefined,
  );
  const [draggingPane, setDraggingPane] = createSignal<ShellSidebar | null>(null);
  const [dragLeftWidth, setDragLeftWidth] = createSignal<number | null>(null);
  const [leftSidebarGliding, setLeftSidebarGliding] = createSignal(false);
  const [rightSidebarGliding, setRightSidebarGliding] = createSignal(false);
  const [mobileLeftSidebarSettled, setMobileLeftSidebarSettled] = createSignal(true);
  const mobileLeftSidebarClose = createDeferredClose();
  const barPopoverClose = createDeferredClose();

  let shellEl: HTMLDivElement | undefined;
  let asideEl: HTMLElement | undefined;
  let paneScrollEl: HTMLDivElement | undefined;
  let rightAsideEl: HTMLElement | undefined;
  let mainEl: HTMLElement | undefined;
  let mainLeftEdgeEl: HTMLElement | undefined;
  let mainRightEdgeEl: HTMLElement | undefined;
  let mainInnerEl: HTMLElement | undefined;
  let leftDividerEl: HTMLElement | undefined;
  let rightDividerEl: HTMLElement | undefined;
  let scrimEl: HTMLDivElement | undefined;
  let chromeEl: HTMLDivElement | undefined;
  let activeDragCleanup: (() => void) | null = null;
  let activeRightGlideWidth: number | null = null;
  let mobileLeftSidebarSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let inertMain: HTMLElement | null = null;
  let pendingMainFocus: (() => void) | null = null;
  let mobileDrawerOpener: HTMLElement | null = null;
  let mobileDrawerOpenedByKeyboard = false;
  let mobileDrawerCloseByKeyboard = false;
  let mobileDrawerRestoreOnClose = true;
  let mobileDrawerFocusFrame = 0;
  let lastMobileLeftSidebarOpen = untrack(mobileLeftSidebarOpen);
  let lastIsMobile = untrack(isMobile);
  let dragTravel = 0;

  const revealElement = (el: Element | null | undefined) => {
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  };

  const queryHtml = (el: HTMLElement | undefined, selector: string): HTMLElement | null => {
    const fn = (el as { querySelector?: (s: string) => Element | null } | undefined)?.querySelector;
    const found = typeof fn === "function" ? fn.call(el, selector) : null;
    return found instanceof HTMLElement ? found : null;
  };

  const setAriaHidden = (el: HTMLElement | undefined, hidden: boolean) => {
    if (!el || typeof el.getAttribute !== "function") return;
    if (hidden) {
      if (el.getAttribute("aria-hidden") !== "true") el.setAttribute("aria-hidden", "true");
    } else if (el.getAttribute("aria-hidden") !== null) {
      el.removeAttribute("aria-hidden");
    }
  };

  const flushPendingMainFocus = () => {
    if (!pendingMainFocus || mainEl?.inert || (isMobile() && mobileLeftSidebarOpen())) return;
    const run = pendingMainFocus;
    pendingMainFocus = null;
    run();
  };

  const runWhenMainInteractive = (run: () => void) => {
    if (!isMobile() || (!mobileLeftSidebarOpen() && !mainEl?.inert)) {
      pendingMainFocus = null;
      run();
      return;
    }
    pendingMainFocus = run;
  };

  const clearMobileLeftSidebarSettleTimer = () => {
    if (mobileLeftSidebarSettleTimer !== undefined) {
      clearTimeout(mobileLeftSidebarSettleTimer);
      mobileLeftSidebarSettleTimer = undefined;
    }
  };

  const settleMobileLeftSidebar = () => {
    clearMobileLeftSidebarSettleTimer();
    setMobileLeftSidebarSettled(true);
  };

  const engageMainInert = () => {
    if (!mainEl || inertMain === mainEl) return;
    mainEl.inert = true;
    inertMain = mainEl;
  };

  const clearMainInert = () => {
    if (!inertMain) return;
    inertMain.inert = false;
    inertMain = null;
  };

  const cancelMobileDrawerFocus = () => {
    if (!mobileDrawerFocusFrame) return;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(mobileDrawerFocusFrame);
    mobileDrawerFocusFrame = 0;
  };

  const focusMobileDrawerEntry = () => {
    cancelMobileDrawerFocus();
    if (typeof requestAnimationFrame !== "function") return;
    mobileDrawerFocusFrame = requestAnimationFrame(() => {
      mobileDrawerFocusFrame = 0;
      if (!isMobile() || !mobileLeftSidebarOpen() || isModalOpen() || !asideEl || asideEl.inert) {
        return;
      }
      const active = document.activeElement;
      if (active && asideEl.contains(active)) return;
      const activeThread = queryHtml(
        asideEl,
        '[data-thread-row-active="true"] button:not(:disabled)',
      );
      const first = tabbableIn(asideEl)[0];
      focusFirstAvailable([activeThread, first], { reveal: true });
    });
  };

  const restoreMobileDrawerOpener = (opener: HTMLElement | null, byKeyboard: boolean) => {
    cancelMobileDrawerFocus();
    if (typeof requestAnimationFrame !== "function") return;
    mobileDrawerFocusFrame = requestAnimationFrame(() => {
      mobileDrawerFocusFrame = 0;
      if ((isMobile() && mobileLeftSidebarOpen()) || isModalOpen() || pendingMainFocus) return;
      if (!isFocusLost(asideEl)) return;
      const toggle =
        queryHtml(chromeEl, '[data-focus-key="left-sidebar"]') ??
        queryHtml(mainEl, '[data-focus-key="left-sidebar"]');
      const coarse =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches;
      const allowOpener =
        Boolean(opener) &&
        !asideEl?.contains(opener) &&
        (!coarse || byKeyboard || !isEditableElement(opener));
      focusFirstAvailable([allowOpener ? opener : null, toggle], { reveal: true });
    });
  };

  const asFocusableEl = (node: unknown): HTMLElement | null => {
    if (!node || typeof node !== "object") return null;
    if (typeof HTMLElement !== "undefined") {
      return node instanceof HTMLElement ? node : null;
    }
    return "focus" in node && typeof (node as HTMLElement).focus === "function"
      ? (node as HTMLElement)
      : null;
  };

  const captureMobileDrawerOpener = (intent?: GlideIntent) => {
    const activeEl = asFocusableEl(document.activeElement);
    const active = activeEl && activeEl !== document.body ? activeEl : null;
    const eventTarget =
      intent && intent !== "shortcut" && "currentTarget" in intent
        ? asFocusableEl(intent.currentTarget)
        : null;
    mobileDrawerOpener = active && mainEl?.contains(active) ? active : (eventTarget ?? active);
    mobileDrawerOpenedByKeyboard = !isPointerGlideIntent(intent);
    mobileDrawerCloseByKeyboard = false;
    mobileDrawerRestoreOnClose = true;
  };

  const blurLeftSidebarFocus = () => {
    if (
      asideEl &&
      document.activeElement instanceof HTMLElement &&
      asideEl.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
  };

  const leftSidebarVisible = createMemo(() =>
    isMobile() ? mobileLeftSidebarOpen() : leftSidebarOpen(),
  );
  const leftSidebarPresent = createMemo(() => leftSidebarVisible() || leftSidebarGliding());
  const leftSidebarResizer = createMemo(
    () => !isMobile() && leftSidebarOpen() && !leftSidebarGliding(),
  );
  const mainGliding = createMemo(() => leftSidebarGliding() || rightSidebarGliding());
  const widthBeside = (left: boolean) =>
    viewportWidth() - (!isMobile() && left ? (dragLeftWidth() ?? leftSidebarWidth()) : 0);
  const widthBesideLeftSidebar = createMemo(() => widthBeside(leftSidebarOpen()));
  const rightSidebarDockable = createMemo(() => canDockRightSidebar(widthBesideLeftSidebar()));
  const maxRightSidebarWidth = createMemo(() =>
    maxRightSidebarWidthForViewport(widthBesideLeftSidebar()),
  );
  const effectiveRightSidebarWidth = createMemo(() =>
    Math.min(rightSidebarWidth(), maxRightSidebarWidth()),
  );
  const hasRightSidebarContent = createMemo(() => options.hasThread() || options.hasDraft());
  const rightSidebarSlot = createMemo(
    () => rightSidebarDockable() && rightSidebarOpen() && hasRightSidebarContent(),
  );
  const rightSidebarPresent = createMemo(() => rightSidebarSlot() || rightSidebarGliding());
  const rightSidebarResizer = createMemo(() => rightSidebarSlot() && !rightSidebarGliding());
  const rightSidebarDocked = createMemo(() => rightSidebarSlot() && options.hasThread());
  const rightSidebarVisible = createMemo(
    () => rightSidebarDocked() || barPopover() === "rightSidebar",
  );

  createEffect(() => {
    if (!hasRightSidebarContent() && barPopover() === "rightSidebar") {
      barPopoverClose.cancel();
      setBarPopover(null);
    }
  });

  createEffect(
    on(
      [rightSidebarDockable, leftSidebarVisible],
      () => {
        barPopoverClose.cancel();
        setBarPopover(null);
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      options.readyThreadId,
      () => {
        const current = barPopover();
        if (current === "rightSidebar") {
          barPopoverClose.schedule(() =>
            setBarPopover((open) => (open === "rightSidebar" ? null : open)),
          );
          return;
        }
        barPopoverClose.cancel();
        if (current !== null) setBarPopover(null);
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    const prefs = {
      leftWidth: leftSidebarWidth(),
      leftOpen: leftSidebarOpen(),
      detailsOpen: rightSidebarOpen(),
      detailsWidth: rightSidebarWidth(),
    };
    saveLayoutPrefs(prefs);
    document.documentElement.style.setProperty("--left-w", `${prefs.leftWidth}px`);
  });

  createEffect(() => {
    const width = effectiveRightSidebarWidth();
    if (draggingPane() || rightSidebarGliding()) return;
    document.documentElement.style.setProperty("--right-w", `${width}px`);
  });

  createEffect(() => {
    if (shellEl) shellEl.inert = !options.hasBooted();
  });

  createEffect(() => {
    const mobile = isMobile();
    const open = mobileLeftSidebarOpen();
    const settled = mobileLeftSidebarSettled();
    const overlayLeft = mobile && open;
    const hideAside = mobile && !open;
    const openingOnMobile = mobile && open && (!lastMobileLeftSidebarOpen || !lastIsMobile);
    const closingOnMobile = mobile && lastIsMobile && !open && lastMobileLeftSidebarOpen;
    lastIsMobile = mobile;
    lastMobileLeftSidebarOpen = open;

    if (overlayLeft) pendingMainFocus = null;
    setAriaHidden(mainEl, overlayLeft);
    setAriaHidden(asideEl, hideAside);

    if (!overlayLeft) clearMainInert();

    const maybeRestoreMobileFocus = () => {
      const shouldRestore = closingOnMobile && mobileDrawerRestoreOnClose && !pendingMainFocus;
      const opener = mobileDrawerOpener;
      const byKeyboard = mobileDrawerCloseByKeyboard || mobileDrawerOpenedByKeyboard;
      if (closingOnMobile) {
        mobileDrawerOpener = null;
        mobileDrawerOpenedByKeyboard = false;
        mobileDrawerCloseByKeyboard = false;
        mobileDrawerRestoreOnClose = true;
      }
      if (shouldRestore) restoreMobileDrawerOpener(opener, byKeyboard);
    };

    if (!mobile) {
      cancelMobileDrawerFocus();
      settleMobileLeftSidebar();
      if (asideEl) asideEl.inert = false;
      flushPendingMainFocus();
      return;
    }

    if (overlayLeft) {
      blurMainFocus();
      if (asideEl) asideEl.inert = false;
      if (openingOnMobile) focusMobileDrawerEntry();
      settleMobileLeftSidebar();
      if (!settled) return;
    } else if (prefersReducedMotion() || mobileLeftSidebarMotion() === "none") {
      blurLeftSidebarFocus();
      settleMobileLeftSidebar();
      if (asideEl) asideEl.inert = true;
      flushPendingMainFocus();
      maybeRestoreMobileFocus();
      return;
    } else if (closingOnMobile) {
      blurLeftSidebarFocus();
      clearMobileLeftSidebarSettleTimer();
      mobileLeftSidebarSettleTimer = setTimeout(settleMobileLeftSidebar, 900);
      flushPendingMainFocus();
      maybeRestoreMobileFocus();
      if (settled) {
        setMobileLeftSidebarSettled(false);
        return;
      }
    } else if (settled) {
      if (asideEl) asideEl.inert = true;
      flushPendingMainFocus();
      return;
    } else {
      flushPendingMainFocus();
    }

    if (typeof document.addEventListener !== "function") return;
    const allowed = () => (open ? asideEl : mainEl);
    const blocked = () => (open ? mainEl : asideEl);
    const onFocusIn = (e: FocusEvent) => {
      if (isModalOpen()) return;
      const target = e.target as Node | null;
      const blockedEl = blocked();
      if (!target || !blockedEl?.contains(target)) return;
      if (target instanceof HTMLElement) target.blur();
      const allowedEl = allowed();
      if (allowedEl && !allowedEl.inert) {
        const first = tabbableIn(allowedEl).at(0);
        first?.focus({ preventScroll: true });
        revealElement(first);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposing(e)) return;
      if (overlayLeft && reachesPage(e)) {
        engageMainInert();
        return;
      }
      if (e.key !== "Tab" || isModalOpen()) return;
      const allowedEl = allowed();
      if (!allowedEl || allowedEl.inert) return;
      const stops = tabbableIn(allowedEl);
      if (stops.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (hasPopover() && active && !allowedEl.contains(active) && !blocked()?.contains(active)) {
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
        next.focus({ preventScroll: true });
        revealElement(next);
        return;
      }
      if (!active || !allowedEl.contains(active) || active === (e.shiftKey ? first : last)) {
        e.preventDefault();
        const next = e.shiftKey ? last : first;
        next.focus({ preventScroll: true });
        revealElement(next);
      }
    };
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
    });
  });

  const applyMobileLeftSidebarOpen = (
    next: boolean | ((prev: boolean) => boolean),
    motion?: "none",
  ) =>
    batch(() => {
      mobileLeftSidebarClose.cancel();
      setMobileLeftSidebarMotion(motion);
      return setMobileLeftSidebarOpen(next);
    });

  const changeMobileLeftSidebarOpen = ((next: boolean | ((prev: boolean) => boolean)) =>
    applyMobileLeftSidebarOpen(next, undefined)) as typeof setMobileLeftSidebarOpen;

  const closeMobileLeftSidebar = (opts?: { restoreFocus?: boolean; byKeyboard?: boolean }) => {
    mobileLeftSidebarClose.cancel();
    if (!isMobile()) return;
    mobileDrawerRestoreOnClose = Boolean(opts?.restoreFocus);
    mobileDrawerCloseByKeyboard = Boolean(opts?.byKeyboard);
    setMobileLeftSidebarOpen(false);
  };

  const deferCloseMobileLeftSidebar = (onClosed?: () => void) => {
    if (!isMobile() || !mobileLeftSidebarOpen()) {
      mobileLeftSidebarClose.cancel();
      return;
    }
    mobileLeftSidebarClose.schedule(() => {
      if (!isMobile()) return;
      mobileDrawerRestoreOnClose = false;
      mobileDrawerCloseByKeyboard = false;
      setMobileLeftSidebarOpen(false);
      onClosed?.();
    });
  };

  const blurMainFocus = () => {
    if (
      mainEl &&
      document.activeElement instanceof HTMLElement &&
      mainEl.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
  };

  const stopGlides = () =>
    batch(() => {
      settleGlide("left");
      settleGlide("right");
    });

  onMount(() => {
    const unbindViewport = bindVisualViewport({
      instantKeyboard: () => isModalOpen() || (isMobile() && mobileLeftSidebarOpen()),
    });
    const mq = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const syncMobile = () => {
      const mobile = mq.matches;
      batch(() => {
        if (mobile) stopGlides();
        setIsMobile(mobile);
        if (!mobile) changeMobileLeftSidebarOpen(false);
      });
    };
    syncMobile();
    mq.addEventListener("change", syncMobile);
    const onResize = () => {
      if (window.innerWidth !== viewportWidth()) stopGlides();
      setViewportWidth(window.innerWidth);
    };
    onResize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    const stopViewport = onVisualViewportResize(onResize);

    const unbindDrawerDrag =
      shellEl && mainEl && asideEl
        ? bindMobileDrawerDrag({
            shellEl,
            mainEl,
            asideEl,
            getScrimEl: () => scrimEl,
            isDrawer: isMobile,
            isEnabled: () => isMobile() && options.hasBooted() && !isModalOpen(),
            isOpen: mobileLeftSidebarOpen,
            onOpen: () => {
              blurMainFocus();
              changeMobileLeftSidebarOpen(true);
            },
            onClose: () => changeMobileLeftSidebarOpen(false),
            onOpenCommit: blurMainFocus,
            onDragStart: () => {
              setMobileLeftSidebarMotion(undefined);
              mobileLeftSidebarClose.cancel();
            },
            onSettle: settleMobileLeftSidebar,
          })
        : null;

    onCleanup(() => {
      cancelMobileDrawerFocus();
      clearMobileLeftSidebarSettleTimer();
      clearMainInert();
      activeDragCleanup?.();
      unbindViewport();
      unbindDrawerDrag?.();
      mq.removeEventListener("change", syncMobile);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      stopViewport();
    });
  });

  createEffect(() => {
    const pane = draggingPane();
    if (pane === "right" && !rightSidebarSlot()) activeDragCleanup?.();
    else if (pane === "left" && (isMobile() || !leftSidebarOpen())) activeDragCleanup?.();
  });

  const startPaneResize = (pane: ShellSidebar, e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (draggingPane() || !(pane === "left" ? leftSidebarOpen() : rightSidebarSlot())) return;
    e.preventDefault();
    stopGlides();
    const target = e.currentTarget as HTMLElement;
    const paneEl = pane === "left" ? asideEl : rightAsideEl;
    const startX = e.clientX;
    const startWidth = pane === "left" ? leftSidebarWidth() : effectiveRightSidebarWidth();
    let currentWidth = startWidth;
    let ended = false;
    dragTravel = 0;

    target.setPointerCapture(e.pointerId);
    setDraggingPane(pane);

    const preventSelect = (ev: Event) => ev.preventDefault();

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      dragTravel = Math.max(dragTravel, Math.abs(ev.clientX - startX));
      const next =
        pane === "left"
          ? Math.min(
              Math.max(leftMin, window.innerWidth - 380),
              clampLeftWidth(startWidth + (ev.clientX - startX), leftMin),
            )
          : Math.min(
              maxRightSidebarWidth(),
              clampRightSidebarWidth(startWidth + (startX - ev.clientX)),
            );
      if (next === currentWidth) return;
      currentWidth = next;
      if (paneEl) paneEl.style.width = `${next}px`;
      chromeEl?.style.setProperty(pane === "left" ? "--left-w" : "--right-w", `${next}px`);
      if (pane === "left") {
        setDragLeftWidth(next);
        const right = `${effectiveRightSidebarWidth()}px`;
        if (rightAsideEl) rightAsideEl.style.width = right;
        chromeEl?.style.setProperty("--right-w", right);
      }
      target.setAttribute("aria-valuenow", String(next));
    };

    const finish = (commit: boolean) => {
      if (ended) return;
      ended = true;
      activeDragCleanup = null;
      if (target.hasPointerCapture(e.pointerId)) {
        target.releasePointerCapture(e.pointerId);
      }
      document.removeEventListener("selectstart", preventSelect, true);
      window.removeEventListener("blur", onBlur);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onEnd);
      target.removeEventListener("pointercancel", onEnd);
      target.removeEventListener("lostpointercapture", onEnd);
      batch(() => {
        setDragLeftWidth(null);
        setDraggingPane(null);
        if (commit && currentWidth !== startWidth) {
          if (pane === "left") setLeftSidebarWidth(currentWidth);
          else setRightSidebarWidth(currentWidth);
        } else if (currentWidth !== startWidth) {
          target.setAttribute(
            "aria-valuenow",
            String(pane === "left" ? leftSidebarWidth() : effectiveRightSidebarWidth()),
          );
        }
      });
      if (paneEl) paneEl.style.width = "";
      if (pane === "left" && rightAsideEl) rightAsideEl.style.width = "";
      chromeEl?.style.removeProperty("--left-w");
      chromeEl?.style.removeProperty("--right-w");
    };

    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      finish(ev.type !== "pointercancel");
    };

    const onBlur = () => finish(false);

    activeDragCleanup = () => finish(false);
    document.addEventListener("selectstart", preventSelect, true);
    window.addEventListener("blur", onBlur);
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onEnd);
    target.addEventListener("pointercancel", onEnd);
    target.addEventListener("lostpointercapture", onEnd);
  };

  const resetPaneWidth = (pane: ShellSidebar, options?: { fromDoubleClick?: boolean }) => {
    if (
      (options?.fromDoubleClick && dragTravel > DOUBLE_CLICK_SLOP_PX) ||
      !(pane === "left" ? leftSidebarOpen() : rightSidebarSlot())
    )
      return;
    activeDragCleanup?.();
    const defaults = defaultLayoutPrefs();
    if (pane === "left") setLeftSidebarWidth(defaults.leftWidth);
    else setRightSidebarWidth(defaults.detailsWidth);
  };

  const resizeLeftBy = (delta: number) =>
    setLeftSidebarWidth((w) => clampLeftWidth(w + delta, leftMin));

  const resizeRightSidebarBy = (delta: number) => {
    const cur = effectiveRightSidebarWidth();
    const next = Math.min(maxRightSidebarWidth(), clampRightSidebarWidth(cur + delta));
    if (next !== cur) setRightSidebarWidth(next);
  };

  const paneEl = (pane: ShellSidebar) => (pane === "left" ? asideEl : rightAsideEl);
  const setGliding = (pane: ShellSidebar, value: boolean) =>
    (pane === "left" ? setLeftSidebarGliding : setRightSidebarGliding)(value);
  const chromeUnits = (pane?: ShellSidebar) => [
    ...(shellEl?.querySelectorAll<HTMLElement>(
      pane ? `[data-chrome-side="${pane}"]` : "[data-chrome-side]",
    ) ?? []),
  ];
  const armMorph = (pane: ShellSidebar, ms: number) =>
    chromeEl?.style.setProperty(`--chrome-morph-${pane}`, `${ms}ms`);
  const endGlide = (pane: ShellSidebar) => {
    if (pane === "right") {
      activeRightGlideWidth = null;
      if (rightAsideEl) rightAsideEl.style.width = "";
      if (!draggingPane()) chromeEl?.style.removeProperty("--right-w");
    }
    setGliding(pane, false);
  };
  const settleGlide = (pane: ShellSidebar) => {
    stopPaneGlide(pane);
    stopChromeGlide(pane);
    armMorph(pane, 0);
    for (const unit of chromeUnits(pane)) {
      const animations =
        typeof unit.getAnimations === "function" ? unit.getAnimations({ subtree: true }) : [];
      for (const run of animations) {
        if ("transitionProperty" in run) run.finish();
      }
    }
    endGlide(pane);
  };

  const focusToggle = (pane: ShellSidebar) =>
    chromeEl
      ?.querySelector<HTMLElement>(
        `[data-focus-key="${pane === "left" ? "left-sidebar" : "right-sidebar"}"]`,
      )
      ?.focus({ preventScroll: true });
  const holdsFocus = (el: HTMLElement | undefined) =>
    Boolean(document.activeElement && el?.contains(document.activeElement));

  const isPointerGlideIntent = (intent?: GlideIntent): boolean => {
    if (!intent || intent === "shortcut") return false;
    const event = intent as Partial<Pick<MouseEvent, "detail">> & { pointerType?: string };
    return (event.detail ?? 0) > 0 || Boolean(event.pointerType);
  };

  const canGlide = (intent?: GlideIntent) =>
    isPointerGlideIntent(intent) &&
    !isMobile() &&
    !draggingPane() &&
    !prefersReducedMotion() &&
    !isOverlayOpen() &&
    !document.querySelector("[data-dialog-host]");

  const commitPanes = (next: { left?: boolean; right?: boolean }, intent?: GlideIntent) => {
    const glide = canGlide(intent);
    const before = glide ? readChromePose(chromeUnits()) : null;
    const left = next.left ?? leftSidebarOpen();
    const right = next.right ?? rightSidebarOpen();
    const slot = right && hasRightSidebarContent() && canDockRightSidebar(widthBeside(left));
    const prevRightSidebarWidth = effectiveRightSidebarWidth();
    const leftTrackActive = leftSidebarGliding();
    const rightTrackActive = rightSidebarGliding();
    const from = {
      left: livePaneWidth("left", leftSidebarOpen() ? leftSidebarWidth() : 0),
      right: livePaneWidth("right", rightSidebarSlot() ? prevRightSidebarWidth : 0),
    };
    const to = {
      left: left ? leftSidebarWidth() : 0,
      right: slot
        ? Math.min(rightSidebarWidth(), maxRightSidebarWidthForViewport(widthBeside(left)))
        : 0,
    };
    const moved = {
      left: left !== leftSidebarOpen() || leftTrackActive,
      right:
        slot !== rightSidebarSlot() ||
        rightTrackActive ||
        (slot && Math.round(from.right) !== to.right),
    };
    const rightTrackWidth =
      glide && moved.right
        ? Math.max(
            rightTrackActive && activeRightGlideWidth !== null
              ? activeRightGlideWidth
              : rightSidebarSlot()
                ? prevRightSidebarWidth
                : 0,
            to.right,
          )
        : null;
    const focusIn = { left: holdsFocus(asideEl), right: holdsFocus(rightAsideEl) };
    for (const pane of ["left", "right"] as const) {
      if (moved[pane]) armMorph(pane, glide ? PANE_GLIDE_MS : 0);
    }
    if (rightTrackWidth !== null) {
      activeRightGlideWidth = rightTrackWidth;
    }
    batch(() => {
      setLeftSidebarOpen(left);
      setRightSidebarOpen(right);
      if (moved.left) setLeftSidebarGliding(glide);
      if (moved.right) setRightSidebarGliding(glide);
    });
    if (rightTrackWidth !== null) {
      if (rightAsideEl) rightAsideEl.style.width = `${rightTrackWidth}px`;
      chromeEl?.style.setProperty("--right-w", `${slot ? to.right : rightTrackWidth}px`);
    }
    const requests: Partial<Record<ChromeSide, PaneGlideRequest>> = {};
    for (const pane of ["left", "right"] as const) {
      if (!moved[pane]) continue;
      const el = paneEl(pane);
      const closing = to[pane] === 0;
      if (closing && focusIn[pane]) focusToggle(pane);
      if (!glide) continue;
      requests[pane] = {
        from: from[pane],
        to: to[pane],
        width: pane === "left" ? leftSidebarWidth() : (rightTrackWidth ?? prevRightSidebarWidth),
        onSettle: () => {
          if (closing && holdsFocus(el)) focusToggle(pane);
          armMorph(pane, 0);
          endGlide(pane);
        },
      };
    }
    if (before) {
      glideChrome(before, moved);
    }
    if (requests.left || requests.right) {
      glidePanes(
        {
          left: asideEl,
          right: rightAsideEl,
          leftDivider: leftDividerEl,
          rightDivider: rightDividerEl,
          mainLeftEdge: mainLeftEdgeEl,
          mainRightEdge: mainRightEdgeEl,
          mainInner: mainInnerEl,
        },
        requests,
      );
    }
    if (!glide) stopGlides();
  };

  const openLeftSidebar = (intent?: GlideIntent) => {
    if (isMobile()) {
      if (mobileLeftSidebarOpen()) return;
      captureMobileDrawerOpener(intent);
      blurMainFocus();
      applyMobileLeftSidebarOpen(true, isPointerGlideIntent(intent) ? undefined : "none");
      return;
    }
    if (leftSidebarOpen()) return;
    commitPanes({ left: true }, intent);
  };

  const toggleLeftSidebar = (intent?: GlideIntent) => {
    if (isMobile()) {
      const opening = !mobileLeftSidebarOpen();
      if (opening) {
        captureMobileDrawerOpener(intent);
        blurMainFocus();
      } else {
        mobileDrawerRestoreOnClose = true;
        mobileDrawerCloseByKeyboard = !isPointerGlideIntent(intent);
      }
      applyMobileLeftSidebarOpen(opening, isPointerGlideIntent(intent) ? undefined : "none");
      return;
    }
    commitPanes({ left: !leftSidebarOpen() }, intent);
  };

  const setBarPopoverOpen = (
    name: BarPopover,
    open: boolean,
    motion?: "none",
    byKeyboard?: boolean,
    returnFocus?: HTMLElement | null,
  ) => {
    barPopoverClose.cancel();
    batch(() => {
      if (open || motion !== undefined) setBarPopoverMotion(motion);
      if (open) {
        setBarPopoverByKeyboard(byKeyboard ?? motion === "none");
        setBarPopoverReturnFocus(returnFocus ?? null);
      }
      setBarPopover((current) => (open ? name : current === name ? null : current));
    });
  };

  const commitRightSidebarOpen = (open: boolean, intent?: GlideIntent) =>
    commitPanes({ right: open }, intent);

  const toggleRightSidebar = (intent?: GlideIntent) => {
    if (!hasRightSidebarContent()) return;
    if (rightSidebarDockable()) commitRightSidebarOpen(!rightSidebarOpen(), intent);
    else if (!isModalOpen()) {
      const nextOpen = barPopover() !== "rightSidebar";
      const byKeyboard = !isPointerGlideIntent(intent);
      const activeEl = asFocusableEl(document.activeElement);
      const origin =
        nextOpen && byKeyboard && activeEl && activeEl !== document.body ? activeEl : null;
      setBarPopoverOpen(
        "rightSidebar",
        nextOpen,
        byKeyboard ? "none" : undefined,
        byKeyboard,
        origin,
      );
    }
  };

  const openRightSidebar = (intent?: GlideIntent) => {
    if (!hasRightSidebarContent()) return;
    if (rightSidebarDockable()) {
      commitRightSidebarOpen(true, intent);
    } else if (!isModalOpen()) {
      const byKeyboard = !isPointerGlideIntent(intent);
      setBarPopoverOpen("rightSidebar", true, byKeyboard ? "none" : undefined, byKeyboard, null);
    }
  };

  const revealFolder = (folderId: string, options?: { focus?: boolean }) => {
    if (isMobile() && !mobileLeftSidebarOpen())
      toggleLeftSidebar(options?.focus ? "shortcut" : undefined);
    else if (!isMobile()) commitPanes({ left: true }, options?.focus ? "shortcut" : undefined);
    requestAnimationFrame(() => {
      const folderEl = asideEl?.querySelector<HTMLElement>(
        `[data-folder-id="${CSS.escape(folderId)}"]`,
      );
      const top = folderEl?.getBoundingClientRect().top;
      const scrollEl = paneScrollEl;
      const bounds = scrollEl?.getBoundingClientRect();
      if (
        scrollEl &&
        top !== undefined &&
        bounds &&
        (top < bounds.top || top > bounds.bottom - 72)
      ) {
        scrollEl.scrollTop += top - bounds.top - 24;
      }
      if (options?.focus) {
        const btn = folderEl?.querySelector<HTMLElement>(
          "[data-disclosure] > button:first-of-type",
        );
        btn?.focus({ preventScroll: true });
      }
    });
  };

  return {
    leftMin,
    leftSidebarWidth,
    leftSidebarOpen,
    isMobile,
    mobileLeftSidebarOpen,
    mobileLeftSidebarMotion,
    setMobileLeftSidebarOpen: changeMobileLeftSidebarOpen,
    draggingPane,
    barPopover,
    barPopoverMotion,
    barPopoverByKeyboard,
    barPopoverReturnFocus,
    leftSidebarVisible,
    leftSidebarPresent,
    leftSidebarResizer,
    leftSidebarGliding,
    rightSidebarGliding,
    mainGliding,
    rightSidebarPresent,
    rightSidebarResizer,
    rightSidebarDockable,
    widthBesideLeftSidebar,
    maxRightSidebarWidth,
    effectiveRightSidebarWidth,
    rightSidebarSlot,
    rightSidebarDocked,
    rightSidebarVisible,
    closeMobileLeftSidebar,
    deferCloseMobileLeftSidebar,
    runWhenMainInteractive,
    blurMainFocus,
    startPaneResize,
    resetPaneWidth,
    resizeLeftBy,
    resizeRightSidebarBy,
    openLeftSidebar,
    toggleLeftSidebar,
    setBarPopoverOpen,
    openRightSidebar,
    toggleRightSidebar,
    revealFolder,
    main: () => mainEl,
    aside: () => asideEl,
    rightAside: () => rightAsideEl,
    refs: {
      shell: (el: HTMLDivElement) => {
        shellEl = el;
      },
      aside: (el: HTMLElement) => {
        asideEl = el;
      },
      paneScroll: (el: HTMLDivElement) => {
        paneScrollEl = el;
      },
      rightAside: (el: HTMLElement) => {
        rightAsideEl = el;
      },
      main: (el: HTMLElement) => {
        mainEl = el;
      },
      mainLeftEdge: (el: HTMLElement) => {
        mainLeftEdgeEl = el;
      },
      mainRightEdge: (el: HTMLElement) => {
        mainRightEdgeEl = el;
      },
      mainInner: (el: HTMLElement) => {
        mainInnerEl = el;
      },
      leftDivider: (el: HTMLElement | undefined) => {
        leftDividerEl = el;
      },
      rightDivider: (el: HTMLElement | undefined) => {
        rightDividerEl = el;
      },
      scrim: (el: HTMLDivElement) => {
        scrimEl = el;
      },
      chrome: (el: HTMLDivElement) => {
        chromeEl = el;
      },
    },
  };
}
