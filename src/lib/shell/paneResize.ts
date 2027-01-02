import { createEffect, createMemo, createSignal, flush, untrack } from "solid-js";
import { isOverlayOpen } from "../interaction/overlay";
import { prefersReducedMotion } from "../platform/media";
import { isMacShell } from "../platform/platform";
import {
  canDockRightSidebar,
  clampLeftWidth,
  clampRightSidebarWidth,
  defaultLayoutPrefs,
  LEFT_MIN,
  loadLayoutPrefs,
  MACOS_LEFT_MIN,
  maxRightSidebarWidthForViewport,
  saveLayoutPrefs,
} from "./layout";
import {
  attachNoticeOverlay,
  glideChrome,
  glidePanes,
  isPaneGliding,
  livePaneWidth,
  PANE_GLIDE_MS,
  readChromePose,
  stopChromeGlide,
  stopPaneGlide,
  type BarEdgeGlide,
  type BarFadeGlide,
  type BarGlidePlan,
  type BarInnerGlide,
  type ChromeSide,
  type PaneGlideRequest,
} from "./paneGlide";
import { isPointerGlideIntent, type GlideIntent } from "./mobileDrawer";

const DOUBLE_CLICK_SLOP_PX = 4;

type ShellSidebar = ChromeSide;

interface PaneResizeRefs {
  shell: () => HTMLDivElement | undefined;
  aside: () => HTMLElement | undefined;
  rightAside: () => HTMLElement | undefined;
  mainLeftEdge: () => HTMLElement | undefined;
  mainRightEdge: () => HTMLElement | undefined;
  mainInner: () => HTMLElement | undefined;
  leftDivider: () => HTMLElement | undefined;
  rightDivider: () => HTMLElement | undefined;
  chrome: () => HTMLDivElement | undefined;
  leftTools: () => HTMLDivElement | undefined;
  rightTools: () => HTMLDivElement | undefined;
  globalNotices: () => HTMLDivElement | undefined;
}

interface PaneResizeControllerOptions {
  isMobile: () => boolean;
  viewportWidth: () => number;
  hasThread: () => boolean;
  hasDraft: () => boolean;
  hasEmptyDraft?: () => boolean;
  refs: PaneResizeRefs;
}

export function createPaneResizeController(options: PaneResizeControllerOptions) {
  const leftMin = isMacShell() ? MACOS_LEFT_MIN : LEFT_MIN;
  const initial = loadLayoutPrefs(undefined, leftMin);
  const [leftSidebarWidth, setLeftSidebarWidth] = createSignal(initial.leftWidth);
  const [leftSidebarOpen, setLeftSidebarOpen] = createSignal(initial.leftOpen);
  const [rightSidebarOpen, setRightSidebarOpen] = createSignal(initial.rightSidebarOpen);
  const [rightSidebarWidth, setRightSidebarWidth] = createSignal(initial.rightSidebarWidth);
  const [draggingPane, setDraggingPane] = createSignal<ShellSidebar | null>(null);
  const [dragLeftWidth, setDragLeftWidth] = createSignal<number | null>(null);
  const [dragRightWidth, setDragRightWidth] = createSignal<number | null>(null);
  const [leftSidebarGliding, setLeftSidebarGliding] = createSignal(false);
  const [rightSidebarGliding, setRightSidebarGliding] = createSignal(false);

  let activeDragCleanup: (() => void) | null = null;
  let activeDragLeftWidth: number | null = null;
  let activeDragRightWidth: number | null = null;
  let activeRightGlideWidth: number | null = null;
  let activeRightGlideChromeWidth: number | null = null;
  let activeBarClipInset = 0;
  let dragTravel = 0;
  const morphArmed: Record<ShellSidebar, boolean> = { left: false, right: false };
  const appliedVars = new WeakMap<HTMLElement, Partial<Record<"--left-w" | "--right-w", string>>>();

  const setWidth = (el: HTMLElement | undefined, width: string) => {
    if (!el?.style) return;
    if ((el.style.width || "") !== width) el.style.width = width;
  };

  const setVar = (el: HTMLElement | undefined, prop: "--left-w" | "--right-w", value: string) => {
    if (!el?.style || typeof el.style.setProperty !== "function") return;
    let cache = appliedVars.get(el);
    if (cache?.[prop] === value) return;
    el.style.setProperty(prop, value);
    if (!cache) {
      cache = {};
      appliedVars.set(el, cache);
    }
    cache[prop] = value;
  };

  const mainGliding = createMemo(() => leftSidebarGliding() || rightSidebarGliding());
  const widthBeside = (left: boolean) =>
    options.viewportWidth() -
    (!options.isMobile() && left ? (dragLeftWidth() ?? leftSidebarWidth()) : 0);
  const widthBesideLeftSidebar = createMemo(() => widthBeside(leftSidebarOpen()));
  const rightSidebarDockable = createMemo(() => canDockRightSidebar(widthBesideLeftSidebar()));
  const maxRightSidebarWidth = createMemo(() =>
    maxRightSidebarWidthForViewport(widthBesideLeftSidebar()),
  );
  const effectiveRightSidebarWidth = createMemo(() =>
    Math.min(rightSidebarWidth(), maxRightSidebarWidth()),
  );
  const hasRightSidebarContent = createMemo(() => options.hasThread() || options.hasDraft());
  const hasRightSidebarSurface = createMemo(
    () => hasRightSidebarContent() || Boolean(options.hasEmptyDraft?.()),
  );
  const rightSidebarAvailable = createMemo(() =>
    rightSidebarDockable() ? hasRightSidebarSurface() : hasRightSidebarContent(),
  );
  const rightSidebarSlot = createMemo(
    () => rightSidebarDockable() && rightSidebarOpen() && hasRightSidebarSurface(),
  );
  const stageWidth = createMemo(
    () =>
      widthBesideLeftSidebar() -
      (rightSidebarSlot() ? (dragRightWidth() ?? effectiveRightSidebarWidth()) : 0),
  );
  const rightSidebarPresent = createMemo(() => rightSidebarSlot() || rightSidebarGliding());
  const rightSidebarResizer = createMemo(() => rightSidebarSlot() && !rightSidebarGliding());
  const rightSidebarDocked = createMemo(() => rightSidebarSlot() && options.hasThread());

  const currentLeftWidth = () => activeDragLeftWidth ?? untrack(leftSidebarWidth);
  const currentRightAsideWidth = () =>
    activeDragRightWidth ?? activeRightGlideWidth ?? untrack(effectiveRightSidebarWidth);
  const currentRightChromeWidth = () =>
    activeDragRightWidth ?? activeRightGlideChromeWidth ?? untrack(effectiveRightSidebarWidth);

  const applyLeft = (width: number, mobile: boolean) => {
    const next = `${width}px`;
    setWidth(options.refs.aside(), mobile ? "" : next);
    setVar(options.refs.leftTools(), "--left-w", next);
    setVar(options.refs.globalNotices(), "--left-w", next);
  };

  const applyRight = (asideWidth: number, chromeWidth: number) => {
    setWidth(options.refs.rightAside(), `${asideWidth}px`);
    const nextChrome = `${chromeWidth}px`;
    setVar(options.refs.rightTools(), "--right-w", nextChrome);
    setVar(options.refs.globalNotices(), "--right-w", nextChrome);
  };

  const syncAside = () => {
    setWidth(options.refs.aside(), untrack(options.isMobile) ? "" : `${currentLeftWidth()}px`);
  };

  const syncRightAside = () => {
    setWidth(options.refs.rightAside(), `${currentRightAsideWidth()}px`);
  };

  const syncLeftTools = () => {
    setVar(options.refs.leftTools(), "--left-w", `${currentLeftWidth()}px`);
  };

  const syncRightTools = () => {
    setVar(options.refs.rightTools(), "--right-w", `${currentRightChromeWidth()}px`);
  };

  const syncGlobalNotices = () => {
    const noticesEl = options.refs.globalNotices();
    if (noticesEl) {
      setVar(noticesEl, "--left-w", `${currentLeftWidth()}px`);
      setVar(noticesEl, "--right-w", `${currentRightChromeWidth()}px`);
    }
    attachNoticeOverlay(noticesEl);
  };

  createEffect(
    () => ({
      leftWidth: leftSidebarWidth(),
      leftOpen: leftSidebarOpen(),
      rightSidebarOpen: rightSidebarOpen(),
      rightSidebarWidth: rightSidebarWidth(),
    }),
    (prefs) => {
      saveLayoutPrefs(prefs);
    },
  );

  createEffect(
    () => [leftSidebarWidth(), options.isMobile(), draggingPane() === "left"] as const,
    ([width, mobile, draggingLeft]) => {
      if (draggingLeft) return;
      applyLeft(width, mobile);
    },
  );

  const syncedRightWidth = createMemo(() =>
    draggingPane() || rightSidebarGliding() ? null : effectiveRightSidebarWidth(),
  );
  createEffect(syncedRightWidth, (width) => {
    if (width === null) return;
    applyRight(width, width);
  });

  createEffect(
    () => {
      const pane = draggingPane();
      return (
        (pane === "right" && !rightSidebarSlot()) ||
        (pane === "left" && (options.isMobile() || !leftSidebarOpen()))
      );
    },
    (shouldCancel) => {
      if (shouldCancel) activeDragCleanup?.();
    },
  );

  const paneEl = (pane: ShellSidebar) =>
    pane === "left" ? options.refs.aside() : options.refs.rightAside();
  const isGliding = (pane: ShellSidebar) =>
    pane === "left" ? leftSidebarGliding() : rightSidebarGliding();
  const setGliding = (pane: ShellSidebar, value: boolean) =>
    (pane === "left" ? setLeftSidebarGliding : setRightSidebarGliding)(value);
  const chromeUnits = (pane?: ShellSidebar) => [
    ...(options.refs
      .shell()
      ?.querySelectorAll<HTMLElement>(
        pane ? `[data-chrome-side="${pane}"]` : "[data-chrome-side]",
      ) ?? []),
  ];
  const armMorph = (pane: ShellSidebar, ms: number) => {
    morphArmed[pane] = ms > 0;
    options.refs.chrome()?.style.setProperty(`--chrome-morph-${pane}`, `${ms}ms`);
  };
  const headerElement = () =>
    [...(options.refs.shell()?.querySelectorAll<HTMLElement>("[data-top-bar-header]") ?? [])].find(
      (el) => el.dataset.topBarHeader !== undefined,
    ) ?? null;
  const clearBarClip = () => {
    activeBarClipInset = 0;
    const startEl = headerElement()?.querySelector<HTMLElement>('[data-top-bar-edge="start"]');
    if (startEl) delete startEl.dataset.topBarClip;
  };
  const endGlide = (pane: ShellSidebar) => {
    if (pane === "right") {
      activeRightGlideWidth = null;
      activeRightGlideChromeWidth = null;
      if (!untrack(draggingPane)) {
        const settled = untrack(effectiveRightSidebarWidth);
        applyRight(settled, settled);
      }
    }
    setGliding(pane, false);
    if (!isPaneGliding()) clearBarClip();
  };
  const settleGlide = (pane: ShellSidebar) => {
    const armed = morphArmed[pane];
    const gliding =
      isPaneGliding(pane) ||
      isGliding(pane) ||
      (pane === "right" && activeRightGlideWidth !== null);
    stopChromeGlide(pane);
    if (!armed && !gliding) return;
    stopPaneGlide(pane);
    if (armed) {
      armMorph(pane, 0);
      for (const unit of chromeUnits(pane)) {
        const animations =
          typeof unit.getAnimations === "function" ? unit.getAnimations({ subtree: true }) : [];
        for (const run of animations) {
          if ("transitionProperty" in run) run.finish();
        }
      }
    }
    endGlide(pane);
  };

  const stopGlides = () => {
    settleGlide("left");
    settleGlide("right");
  };

  const focusToggle = (pane: ShellSidebar) =>
    options.refs
      .chrome()
      ?.querySelector<HTMLElement>(
        `[data-focus-key="${pane === "left" ? "left-sidebar" : "right-sidebar"}"]`,
      )
      ?.focus({ preventScroll: true });
  const holdsFocus = (el: HTMLElement | undefined) =>
    Boolean(document.activeElement && el?.contains(document.activeElement));

  const barEdgeElements = () => [
    ...(options.refs.shell()?.querySelectorAll<HTMLElement>("[data-top-bar-edge]") ?? []),
  ];
  const readBarSnapshot = () => {
    const coords: {
      start?: number;
      startRight?: number;
      end?: number;
      triggerOffset?: number;
      backOpacity: number;
    } = { backOpacity: 0 };
    const header = headerElement();
    const startEl = header?.querySelector<HTMLElement>('[data-top-bar-edge="start"]');
    const trackEl = startEl?.firstElementChild ?? startEl;
    const endEl = header?.querySelector<HTMLElement>('[data-top-bar-edge="end"]');
    const endRect = endEl?.getBoundingClientRect();
    const backEl = startEl?.querySelector<HTMLElement>("[data-top-bar-back]");
    const triggerEl = startEl?.querySelector<HTMLElement>('[data-focus-key="thread-title"]');
    if (backEl) {
      const opacity =
        typeof getComputedStyle === "function" ? Number(getComputedStyle(backEl).opacity) : 1;
      coords.backOpacity = Number.isFinite(opacity) ? opacity : 1;
    }
    if (startEl) {
      const startRect = startEl.getBoundingClientRect();
      if (startRect.width > 0) coords.startRight = startRect.right + activeBarClipInset;
    }
    if (trackEl) {
      const rect = trackEl.getBoundingClientRect();
      if (rect.width > 0) {
        coords.start = rect.left;
        if (triggerEl) {
          const triggerRect = triggerEl.getBoundingClientRect();
          if (triggerRect.width > 0) coords.triggerOffset = triggerRect.left - rect.left;
        }
      }
    }
    if (endRect && endRect.width > 0) coords.end = endRect.right;
    return coords;
  };
  const canGlide = (intent?: GlideIntent) =>
    isPointerGlideIntent(intent) &&
    !options.isMobile() &&
    !draggingPane() &&
    !prefersReducedMotion() &&
    !isOverlayOpen() &&
    !document.querySelector("[data-dialog-host]");

  const commitPanes = (next: { left?: boolean; right?: boolean }, intent?: GlideIntent) => {
    const glide = canGlide(intent);
    const before = glide ? readChromePose(chromeUnits()) : null;
    const beforeBar = glide ? readBarSnapshot() : null;
    const left = next.left ?? leftSidebarOpen();
    const right = next.right ?? rightSidebarOpen();
    const slot = right && hasRightSidebarSurface() && canDockRightSidebar(widthBeside(left));
    const prevRightSidebarWidth = rightSidebarSlot() ? effectiveRightSidebarWidth() : 0;
    const from = {
      left: livePaneWidth("left", leftSidebarOpen() ? leftSidebarWidth() : 0),
      right: livePaneWidth("right", prevRightSidebarWidth),
    };
    const to = {
      left: left ? leftSidebarWidth() : 0,
      right: slot
        ? Math.min(rightSidebarWidth(), maxRightSidebarWidthForViewport(widthBeside(left)))
        : 0,
    };
    const moved = {
      left: left !== leftSidebarOpen() || leftSidebarGliding(),
      right:
        slot !== rightSidebarSlot() ||
        rightSidebarGliding() ||
        (slot && Math.round(from.right) !== to.right),
    };
    const panes = (["left", "right"] as const).filter((pane) => moved[pane]);
    const glideRight = glide && moved.right;
    const rightTrackWidth = Math.max(activeRightGlideWidth ?? prevRightSidebarWidth, to.right);
    const focusIn = {
      left: holdsFocus(options.refs.aside()),
      right: holdsFocus(options.refs.rightAside()),
    };
    for (const pane of panes) {
      setGliding(pane, glide);
      if (glide) armMorph(pane, PANE_GLIDE_MS);
      else if (morphArmed[pane]) {
        options.refs.chrome()?.style.setProperty(`--chrome-morph-${pane}`, "0ms");
      }
    }
    const rightChromeTarget = slot ? to.right : rightTrackWidth;
    if (glideRight) {
      activeRightGlideWidth = rightTrackWidth;
      activeRightGlideChromeWidth = rightChromeTarget;
    }
    setLeftSidebarOpen(left);
    setRightSidebarOpen(right);
    if (glide) flush();
    const asideEl = options.refs.aside();
    const rightAsideEl = options.refs.rightAside();
    if (glideRight) applyRight(rightTrackWidth, rightChromeTarget);
    const requests: Partial<Record<ChromeSide, PaneGlideRequest>> = {};
    for (const pane of panes) {
      const el = paneEl(pane);
      const closing = to[pane] === 0;
      if (closing && focusIn[pane]) focusToggle(pane);
      if (!glide) continue;
      requests[pane] = {
        from: from[pane],
        to: to[pane],
        width: pane === "left" ? leftSidebarWidth() : rightTrackWidth,
        onSettle: () => {
          if (closing && holdsFocus(el)) focusToggle(pane);
          armMorph(pane, 0);
          endGlide(pane);
        },
      };
    }
    if (before) {
      glideChrome(before, moved, slot && glideRight ? { right: rightTrackWidth } : undefined);
    }
    if (requests.left || requests.right) {
      glidePanes(
        {
          left: asideEl,
          right: rightAsideEl,
          leftDivider: options.refs.leftDivider(),
          rightDivider: options.refs.rightDivider(),
          mainLeftEdge: options.refs.mainLeftEdge(),
          mainRightEdge: options.refs.mainRightEdge(),
          mainInner: options.refs.mainInner(),
          noticeOverlay: options.refs.globalNotices(),
          noticeRest: { left: to.left, right: to.right },
          resolveBarPlan: beforeBar
            ? (fromInsets, toInsets): BarGlidePlan => {
                const edges: BarEdgeGlide[] = [];
                const inners: BarInnerGlide[] = [];
                const fades: BarFadeGlide[] = [];
                const leftSettledShift = toInsets.left > 0 ? toInsets.left + 1 : 0;
                const rightSettledShift = toInsets.right > 0 ? -(toInsets.right + 1) : 0;
                const rightMoving = Math.abs(toInsets.right - fromInsets.right) >= 0.5;
                clearBarClip();
                for (const el of barEdgeElements()) {
                  const kind = el.dataset.topBarEdge;
                  if (kind !== "start" && kind !== "end") continue;
                  const side: ChromeSide = kind === "start" ? "left" : "right";
                  const trackEl = side === "left" ? (el.firstElementChild ?? undefined) : undefined;
                  const outerRect = el.getBoundingClientRect();
                  const rect = trackEl ? trackEl.getBoundingClientRect() : outerRect;
                  if (rect.width <= 0) continue;
                  const beforePos = beforeBar[kind];
                  const afterPos = side === "left" ? rect.left : rect.right;
                  const toShift = side === "left" ? leftSettledShift : rightSettledShift;
                  const fromShift = beforePos !== undefined ? beforePos - afterPos : toShift;
                  let trailingInset = 0;
                  let fromEndShift = rightSettledShift;
                  if (side === "left") {
                    fromEndShift =
                      beforeBar.startRight !== undefined
                        ? beforeBar.startRight - outerRect.right
                        : rightSettledShift;
                    const triggerEl = el.querySelector<HTMLElement>(
                      '[data-focus-key="thread-title"]',
                    );
                    const beforeSpace =
                      beforeBar.startRight !== undefined && beforeBar.start !== undefined
                        ? beforeBar.startRight - beforeBar.start
                        : outerRect.width;
                    const settledSpace =
                      outerRect.right + rightSettledShift - (rect.left + leftSettledShift);
                    if (triggerEl && rect.width > Math.min(beforeSpace, settledSpace) + 1) {
                      const triggerRect = triggerEl.getBoundingClientRect();
                      const chevron = triggerEl.querySelector<SVGElement>("svg:last-of-type");
                      const chevronRect = chevron?.getBoundingClientRect();
                      const gap =
                        typeof getComputedStyle === "function"
                          ? Number.parseFloat(getComputedStyle(triggerEl).columnGap) || 4
                          : 4;
                      trailingInset =
                        chevronRect && chevronRect.width > 0
                          ? Math.max(0, triggerRect.right - chevronRect.left + gap)
                          : 6;
                      if (trailingInset > 0) {
                        el.dataset.topBarClip = "true";
                        activeBarClipInset = trailingInset;
                      }
                    }
                  }
                  edges.push({
                    el,
                    trackEl,
                    side,
                    fromShift,
                    toShift,
                    fromInset: fromInsets[side],
                    toInset: toInsets[side],
                    ...(side === "left"
                      ? {
                          fromEndShift,
                          toEndShift: rightSettledShift,
                          endFromInset: fromInsets.right,
                          endToInset: toInsets.right,
                          trailingInset,
                        }
                      : {}),
                  });
                  if (kind === "start" && rightMoving) {
                    const backEl = el.querySelector<HTMLElement>("[data-top-bar-back]");
                    const triggerEl = el.querySelector<HTMLElement>(
                      '[data-focus-key="thread-title"]',
                    );
                    if (triggerEl && beforeBar.triggerOffset !== undefined) {
                      const triggerRect = triggerEl.getBoundingClientRect();
                      const innerDelta = beforeBar.triggerOffset - (triggerRect.left - rect.left);
                      if (Math.abs(innerDelta) > 0.5) {
                        inners.push({
                          el: triggerEl,
                          side: "right",
                          delta: innerDelta,
                          fromInset: fromInsets.right,
                          toInset: toInsets.right,
                        });
                      }
                    }
                    if (backEl) {
                      const toOpacity = backEl.dataset.topBarBack === "exit" ? 0 : 1;
                      if (Math.abs(beforeBar.backOpacity - toOpacity) > 0.01) {
                        fades.push({
                          el: backEl,
                          side: "right",
                          from: beforeBar.backOpacity,
                          to: toOpacity,
                          fromInset: fromInsets.right,
                          toInset: toInsets.right,
                        });
                      }
                    }
                  }
                }
                return { edges, inners, fades };
              }
            : undefined,
        },
        requests,
      );
    }
    if (!glide) stopGlides();
  };

  const startPaneResize = (
    pane: ShellSidebar,
    e: PointerEvent & { currentTarget: HTMLElement },
  ) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (draggingPane() || !(pane === "left" ? leftSidebarOpen() : rightSidebarSlot())) return;
    e.preventDefault();
    stopGlides();
    const target = e.currentTarget;
    const startX = e.clientX;
    const startWidth = untrack(() =>
      pane === "left" ? leftSidebarWidth() : effectiveRightSidebarWidth(),
    );
    let currentWidth = startWidth;
    let frame = 0;
    let latestX = startX;
    let ended = false;
    dragTravel = 0;

    target.setPointerCapture(e.pointerId);
    setDraggingPane(pane);

    const preventSelect = (ev: Event) => ev.preventDefault();

    const applyMove = () => {
      frame = 0;
      const next =
        pane === "left"
          ? Math.min(
              Math.max(leftMin, window.innerWidth - 380),
              clampLeftWidth(startWidth + (latestX - startX), leftMin),
            )
          : Math.min(
              maxRightSidebarWidth(),
              clampRightSidebarWidth(startWidth + (startX - latestX)),
            );
      if (next === currentWidth) return;
      currentWidth = next;
      if (pane === "left") {
        activeDragLeftWidth = next;
        setDragLeftWidth(next);
        const beside =
          options.viewportWidth() - (!options.isMobile() && untrack(leftSidebarOpen) ? next : 0);
        const clampedRight = Math.min(
          untrack(rightSidebarWidth),
          maxRightSidebarWidthForViewport(beside),
        );
        activeDragRightWidth = clampedRight;
        applyLeft(next, untrack(options.isMobile));
        applyRight(clampedRight, clampedRight);
      } else {
        activeDragRightWidth = next;
        setDragRightWidth(next);
        applyRight(next, next);
      }
      target.setAttribute("aria-valuenow", String(next));
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      latestX = ev.clientX;
      dragTravel = Math.max(dragTravel, Math.abs(latestX - startX));
      if (!frame) frame = requestAnimationFrame(applyMove);
    };

    const finish = (commit: boolean) => {
      if (ended) return;
      ended = true;
      if (frame) {
        cancelAnimationFrame(frame);
        if (commit) applyMove();
      }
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
      activeDragLeftWidth = null;
      activeDragRightWidth = null;
      setDragLeftWidth(null);
      setDragRightWidth(null);
      setDraggingPane(null);
      if (commit && currentWidth !== startWidth) {
        if (pane === "left") setLeftSidebarWidth(currentWidth);
        else setRightSidebarWidth(currentWidth);
      } else if (!commit) {
        if (currentWidth !== startWidth) {
          target.setAttribute(
            "aria-valuenow",
            String(
              untrack(() => (pane === "left" ? leftSidebarWidth() : effectiveRightSidebarWidth())),
            ),
          );
        }
        applyLeft(untrack(leftSidebarWidth), untrack(options.isMobile));
        const settledRight = untrack(effectiveRightSidebarWidth);
        applyRight(settledRight, settledRight);
      }
    };

    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      finish(ev.type !== "pointercancel");
    };

    const onBlur = () => finish(false);

    activeDragCleanup = onBlur;
    document.addEventListener("selectstart", preventSelect, true);
    window.addEventListener("blur", onBlur);
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onEnd);
    target.addEventListener("pointercancel", onEnd);
    target.addEventListener("lostpointercapture", onEnd);
  };

  const resetPaneWidth = (pane: ShellSidebar, resetOptions?: { fromDoubleClick?: boolean }) => {
    if (
      (resetOptions?.fromDoubleClick && dragTravel > DOUBLE_CLICK_SLOP_PX) ||
      !(pane === "left" ? leftSidebarOpen() : rightSidebarSlot())
    ) {
      return;
    }
    activeDragCleanup?.();
    const defaults = defaultLayoutPrefs();
    if (pane === "left") setLeftSidebarWidth(defaults.leftWidth);
    else setRightSidebarWidth(defaults.rightSidebarWidth);
  };

  const resizeLeftBy = (delta: number) =>
    setLeftSidebarWidth((w) => clampLeftWidth(w + delta, leftMin));

  const resizeRightSidebarBy = (delta: number) => {
    const cur = effectiveRightSidebarWidth();
    const next = Math.min(maxRightSidebarWidth(), clampRightSidebarWidth(cur + delta));
    if (next !== cur) setRightSidebarWidth(next);
  };

  const cleanup = () => {
    activeDragCleanup?.();
  };

  return {
    leftMin,
    leftSidebarWidth,
    leftSidebarOpen,
    rightSidebarOpen,
    draggingPane,
    leftSidebarGliding,
    rightSidebarGliding,
    mainGliding,
    stageWidth,
    rightSidebarDockable,
    maxRightSidebarWidth,
    effectiveRightSidebarWidth,
    hasRightSidebarContent,
    rightSidebarAvailable,
    rightSidebarSlot,
    rightSidebarPresent,
    rightSidebarResizer,
    rightSidebarDocked,
    commitPanes,
    stopGlides,
    startPaneResize,
    resetPaneWidth,
    resizeLeftBy,
    resizeRightSidebarBy,
    syncAside,
    syncRightAside,
    syncLeftTools,
    syncRightTools,
    syncGlobalNotices,
    cleanup,
  };
}
