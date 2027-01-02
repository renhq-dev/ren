import { flush } from "solid-js";
import { observeSize } from "./observeSize";
import { prefersReducedMotion } from "../platform/media";
import { isEditableTarget } from "../platform/viewport";
import { onVisibilityChange } from "../platform/wake";
import {
  createFollowChase,
  maxScrollTop,
  STICK_EPSILON_PX,
  type ScrollMetrics,
} from "./followChase";
import { createReadingAnchor } from "./readingAnchor";

type ScrollMode = "follow" | "reading";
type SmoothMotion =
  | { kind: "glide"; top: number; endTimer: ReturnType<typeof setTimeout> | null }
  | { kind: "reveal"; top: number; destination: ScrollMode };

const FOLLOW = { kind: "follow" } as const;
const READING = { kind: "reading" } as const;
type ScrollState = typeof FOLLOW | typeof READING | SmoothMotion;

function scrollMode(state: ScrollState): ScrollMode {
  if (state.kind === "glide") return "follow";
  if (state.kind === "reveal") return state.destination;
  return state.kind;
}

interface BottomAnchorOptions {
  scrollEl: HTMLElement;
  contentEl: HTMLElement;
  isEnabled?: () => boolean;
  isKeyBlocked?: (e: KeyboardEvent, scrollEl: HTMLElement) => boolean;
  onChange: (stuck: boolean, distance: number, pill: boolean) => void;
}

export interface BottomAnchor {
  grace: (ms?: number) => void;
  stick: (snap?: boolean) => void;
  write: () => void;
  settleContent: (ms: number) => void;
  glide: (smooth?: boolean) => void;
  arrive: (smooth: boolean) => void;
  reveal: (resolveTop: () => number | null, smooth: boolean) => void;
  cancelReveal: () => void;
  atLatest: () => boolean;
  mode: () => ScrollMode;
  holdOffset: (update: () => void, options?: { flush?: boolean }) => void;
  holdReadingAnchor: (update: () => void, options?: { flush?: boolean }) => void;
  holdToggle: (update: () => void, options?: { isLast?: boolean; flush?: boolean }) => void;
  wheel: (deltaY: number) => void;
  sync: () => void;
  settle: () => void;
  shiftTop: (delta: number, obscured?: number | null) => void;
  predictTop: () => number;
  isStuck: () => boolean;
  reset: () => void;
  dispose: () => void;
}

export const JUMP_PILL_DISTANCE_PX = 140;
export const SMOOTH_SCROLL_MAX_VIEWPORTS = 2;
const GLIDE_END_SETTLE_MS = 100;
const SPACE_CONTROLS =
  'button, summary, [role="button"], a[href], input, textarea, select, [contenteditable]';

interface PromptMark {
  threadId: string | null;
  open: boolean;
}

export function opensPrompt(prev: PromptMark, next: PromptMark): boolean {
  return next.open && !prev.open && next.threadId !== null && next.threadId === prev.threadId;
}

export function createArrivalMark(windowMs = 600, now: () => number = () => performance.now()) {
  let until = -Infinity;
  return {
    mark: () => {
      until = now() + windowMs;
    },
    take: () => {
      const hit = now() <= until;
      until = -Infinity;
      return hit;
    },
  };
}

export function distanceFromBottom(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.clientHeight - m.scrollTop);
}

export function showsJumpPill(stuck: boolean, distance: number): boolean {
  return !stuck && distance > JUMP_PILL_DISTANCE_PX;
}

export function resolveScrollBehavior(
  distance: number,
  clientHeight: number,
  smooth: boolean,
  reducedMotion: boolean,
): ScrollBehavior {
  if (!smooth || reducedMotion || clientHeight <= 0) return "instant";
  return Math.abs(distance) <= clientHeight * SMOOTH_SCROLL_MAX_VIEWPORTS ? "smooth" : "instant";
}

type ScrollKeyEvent = Pick<KeyboardEvent, "key" | "shiftKey"> &
  Partial<Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey">>;

export function isScrollUpKey(e: ScrollKeyEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.shiftKey) return e.key === " ";
  return e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home";
}

export function isScrollKey(e: ScrollKeyEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.shiftKey) return e.key === " ";
  return (
    isScrollUpKey(e) ||
    e.key === "ArrowDown" ||
    e.key === "PageDown" ||
    e.key === "End" ||
    e.key === " "
  );
}

const readMetrics = (el: HTMLElement): ScrollMetrics => ({
  scrollTop: el.scrollTop,
  scrollHeight: el.scrollHeight,
  clientHeight: el.clientHeight,
});

function isElementOverflowing(el: Element, deltaY: number): boolean {
  if (el.scrollHeight <= el.clientHeight + 1 || typeof getComputedStyle !== "function")
    return false;
  const overflowY = getComputedStyle(el).overflowY;
  if (overflowY !== "auto" && overflowY !== "scroll" && overflowY !== "overlay") return false;
  if (deltaY < 0 && el.scrollTop > 0.5) return true;
  return deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

function hasScrollMetrics(node: unknown): node is Element {
  return (
    typeof node === "object" &&
    node !== null &&
    "scrollHeight" in node &&
    "clientHeight" in node &&
    "scrollTop" in node
  );
}

function parentAcrossShadow(node: Element): Element | null {
  if (node.parentElement) return node.parentElement;
  const root = node.parentNode;
  return root && "host" in root && hasScrollMetrics(root.host) ? root.host : null;
}

function nestedScrollerConsumes(
  target: EventTarget | null,
  boundary: HTMLElement,
  deltaY: number,
  path?: readonly EventTarget[],
): boolean {
  if (deltaY === 0) return false;
  if (path && path.length > 0) {
    for (const node of path) {
      if (node === boundary) return false;
      if (hasScrollMetrics(node) && isElementOverflowing(node, deltaY)) {
        return true;
      }
    }
    return false;
  }
  let el = hasScrollMetrics(target)
    ? target
    : target && "parentElement" in target && hasScrollMetrics(target.parentElement)
      ? target.parentElement
      : null;
  while (el && el !== boundary) {
    if (isElementOverflowing(el, deltaY)) return true;
    el = parentAcrossShadow(el);
  }
  return false;
}

function isLayoutBox(
  el: Element | null,
): el is Element & Pick<HTMLElement, "offsetTop" | "offsetHeight" | "offsetParent"> {
  return (
    el !== null &&
    "offsetTop" in el &&
    "offsetHeight" in el &&
    "offsetParent" in el &&
    typeof el.offsetTop === "number" &&
    typeof el.offsetHeight === "number"
  );
}

function layoutBottom(scrollEl: HTMLElement, child: Element | null): number | null {
  if (!isLayoutBox(child)) return null;
  if (child.offsetParent === scrollEl) return child.offsetTop + child.offsetHeight;
  if (child.offsetParent && child.offsetParent === scrollEl.offsetParent) {
    return child.offsetTop - scrollEl.offsetTop - scrollEl.clientTop + child.offsetHeight;
  }
  return null;
}

function measureContentHeight(
  scrollEl: HTMLElement,
  contentEl: HTMLElement,
  m: ScrollMetrics,
): number {
  if (m.scrollHeight > m.clientHeight) return m.scrollHeight;
  const last = scrollEl.lastElementChild ?? contentEl;
  const tail = layoutBottom(scrollEl, last);
  if (tail === null) return m.scrollHeight;
  const style = typeof getComputedStyle === "function" ? getComputedStyle : null;
  const lastMargin = style ? Math.max(0, Number.parseFloat(style(last).marginBottom) || 0) : 0;
  const padBottom = style ? Math.max(0, Number.parseFloat(style(scrollEl).paddingBottom) || 0) : 0;
  const contentBottom = last === contentEl ? tail : (layoutBottom(scrollEl, contentEl) ?? 0);
  return Math.min(m.scrollHeight, Math.max(contentBottom, tail + lastMargin) + padBottom);
}

export function bindBottomAnchor(options: BottomAnchorOptions): BottomAnchor {
  const { scrollEl, contentEl, isEnabled = () => true, onChange } = options;

  let state: ScrollState = FOLLOW;
  let graceUntil = 0;
  let settleUntil = 0;
  let intentUntil = 0;
  let initRaf = 0;
  let rememberFrame = 0;
  let followConfirmFrame = 0;
  let pendingFollow = false;
  let interactiveObscured: number | null = null;
  const viewport: { top: number | null; width: number; height: number } = {
    top: scrollEl.scrollTop,
    width: scrollEl.clientWidth,
    height: scrollEl.clientHeight,
  };
  const dims = {
    scrollHeight: scrollEl.scrollHeight,
    clientWidth: scrollEl.clientWidth,
    clientHeight: scrollEl.clientHeight,
    contentHeight: scrollEl.scrollHeight,
    dirty: scrollEl.clientHeight <= 0,
  };
  const resize = {
    frame: 0,
    queuedAt: 0,
    observedHeight: null as number | null,
    contentToMaxOffset: null as number | null,
    clampFloor: null as number | null,
  };
  const gesture = {
    ids: new Set<number>(),
    active: false,
    lastY: 0,
    movedUp: false,
    deferredFollow: false,
  };

  const isFollowing = () => scrollMode(state) === "follow";
  const isSmooth = () => state.kind === "glide" || state.kind === "reveal";
  const activeGlide = () => (state.kind === "glide" ? state : null);

  const enterFollow = () => {
    if (state.kind === "reveal") state.destination = "follow";
    else if (state.kind === "reading") state = FOLLOW;
    intentUntil = 0;
  };
  const clearGlideEndTimer = () => {
    if (state.kind !== "glide" || state.endTimer === null) return;
    clearTimeout(state.endTimer);
    state.endTimer = null;
  };
  const clearSmooth = () => {
    clearGlideEndTimer();
    state = isFollowing() ? FOLLOW : READING;
  };
  const interruptSmooth = () => {
    if (!isSmooth()) return;
    clearSmooth();
    setTop(scrollEl.scrollTop);
  };

  const measure = (): ScrollMetrics => {
    const cur = readMetrics(scrollEl);
    const contentHeight =
      typeof contentEl.offsetHeight === "number" ? contentEl.offsetHeight : cur.scrollHeight;
    resize.contentToMaxOffset = cur.scrollHeight - cur.clientHeight - contentHeight;
    dims.scrollHeight = cur.scrollHeight;
    dims.clientHeight = cur.clientHeight;
    dims.clientWidth = scrollEl.clientWidth;
    dims.contentHeight =
      interactiveObscured === null
        ? cur.scrollHeight
        : measureContentHeight(scrollEl, contentEl, cur);
    dims.dirty = cur.clientHeight <= 0;
    return cur;
  };
  const sampledMetrics = (): ScrollMetrics =>
    dims.dirty
      ? measure()
      : {
          scrollTop: scrollEl.scrollTop,
          scrollHeight: dims.scrollHeight,
          clientHeight: dims.clientHeight,
        };
  const effectiveDistance = (m: ScrollMetrics, useCachedContent = false): number =>
    interactiveObscured === null
      ? distanceFromBottom(m)
      : Math.max(
          0,
          (useCachedContent ? dims.contentHeight : measureContentHeight(scrollEl, contentEl, m)) -
            m.clientHeight +
            interactiveObscured -
            m.scrollTop,
        );
  const setTop = (top: number) => {
    scrollEl.scrollTop = top;
    viewport.top = scrollEl.scrollTop;
  };
  const setFollowTop = (top: number) => {
    scrollEl.scrollTop = top;
    viewport.top = top;
  };
  const grace = (ms = 300) => {
    graceUntil = Math.max(graceUntil, performance.now() + ms);
  };

  const reading = createReadingAnchor({
    scrollEl,
    contentEl,
    isEnabled,
    adjustBy: (delta) => {
      grace();
      setTop(Math.max(0, scrollEl.scrollTop + delta));
    },
  });
  const compensateReadingResize = (force = false, live = false): boolean => {
    if (state.kind !== "reading" || viewport.top === null) return false;
    const adjusted = reading.compensate(
      viewport.top,
      force,
      force || live || dims.dirty ? undefined : dims.scrollHeight,
    );
    if (adjusted) cancelRememberFrame();
    return adjusted;
  };
  const refreshReadingState = (force = false) => {
    compensateReadingResize(force, true);
    const cur = measure();
    viewport.top = cur.scrollTop;
    return cur;
  };
  const cancelRememberFrame = () => {
    if (!rememberFrame) return;
    cancelAnimationFrame(rememberFrame);
    rememberFrame = 0;
  };
  const scheduleRemember = () => {
    if (!reading.needsFallback() || rememberFrame) return;
    rememberFrame = requestAnimationFrame(() => {
      rememberFrame = 0;
      if (!isEnabled() || document.hidden || state.kind !== "reading") return;
      const adjusted = compensateReadingResize(false, true);
      const cur = measure();
      viewport.top = cur.scrollTop;
      if (!adjusted) reading.remember();
    });
  };
  const cancelFollowConfirm = () => {
    pendingFollow = false;
    if (!followConfirmFrame) return;
    cancelAnimationFrame(followConfirmFrame);
    followConfirmFrame = 0;
  };
  const confirmFollow = () => {
    cancelFollowConfirm();
    if (!isEnabled() || document.hidden || state.kind !== "reading" || gesture.active) return;
    const cur = refreshReadingState();
    const dist = effectiveDistance(cur, true);
    if (interactiveObscured === null && dist <= STICK_EPSILON_PX) {
      enterFollow();
      report(0);
    } else {
      report(dist);
    }
  };
  const scheduleFollowConfirm = () => {
    pendingFollow = true;
    if (followConfirmFrame) return;
    followConfirmFrame = requestAnimationFrame(confirmFollow);
  };
  const notify = (distance: number) => {
    const stuck = isFollowing();
    onChange(stuck, distance, showsJumpPill(stuck, distance));
  };
  const report = (distance: number, deferRemember = false) => {
    if (state.kind === "reading") {
      if (deferRemember && reading.hasPosition()) {
        scheduleRemember();
      } else {
        cancelRememberFrame();
        reading.remember();
      }
    } else {
      cancelRememberFrame();
      reading.clear();
    }
    notify(distance);
  };

  const deferForTouch = () => {
    if (!gesture.active) return false;
    gesture.deferredFollow = true;
    return true;
  };

  const cancelResizeRaf = () => {
    if (!resize.frame) return;
    cancelAnimationFrame(resize.frame);
    resize.frame = 0;
  };
  const stopMotion = () => {
    cancelResizeRaf();
    cancelFollowConfirm();
    resize.clampFloor = null;
    clearSmooth();
    chase.cancelChase();
    gesture.deferredFollow = false;
  };
  const snapBottom = (target = maxScrollTop(measure())) => {
    const hadSmooth = isSmooth();
    stopMotion();
    if (hadSmooth || scrollEl.scrollTop !== target) setFollowTop(target);
    else viewport.top = scrollEl.scrollTop;
    report(0);
  };
  const write = () => {
    if (state.kind !== "follow" || performance.now() < intentUntil) return;
    if (!deferForTouch()) snapBottom();
  };
  const keepBottomOnResize = () => {
    const { clientWidth, clientHeight } = scrollEl;
    if (clientWidth === viewport.width && clientHeight === viewport.height) return false;
    viewport.width = clientWidth;
    viewport.height = clientHeight;
    if (!isFollowing() || gesture.movedUp) return false;
    if (deferForTouch()) return true;
    grace();
    snapBottom();
    return true;
  };

  const chase = createFollowChase({
    measure,
    isEnabled,
    canFollow: () => isFollowing() && !gesture.active,
    inGrace: (now) => now < graceUntil,
    keepBottomOnResize,
    begin: () => {
      clearSmooth();
      gesture.deferredFollow = false;
    },
    setFollowTop,
    snapBottom,
  });
  const chaseBottom = (frameNow?: number) =>
    chase.chaseBottom(activeGlide()?.top ?? null, frameNow, resize.queuedAt);

  const exitToReading = (distance: number, deferRemember = false) => {
    stopMotion();
    state = READING;
    report(distance, deferRemember);
  };

  const clearTouch = () => {
    gesture.active = false;
    gesture.movedUp = false;
    gesture.deferredFollow = false;
    gesture.ids.clear();
  };

  const finishTouch = (interrupted: boolean) => {
    if (!gesture.active) return;
    const { movedUp, deferredFollow: hadDeferred } = gesture;
    clearTouch();
    if (!isEnabled()) return;
    if (interrupted && !movedUp) {
      if (hadDeferred && isFollowing()) chaseBottom();
      return;
    }
    const cur = interrupted ? measure() : refreshReadingState();
    const dist = effectiveDistance(cur, !interrupted);
    if (movedUp) {
      if (dist > STICK_EPSILON_PX) exitToReading(dist);
      else if (!interrupted && state.kind === "reading") report(dist);
      return;
    }
    if (hadDeferred && isFollowing()) {
      chaseBottom();
      return;
    }
    if (interactiveObscured === null && state.kind === "reading" && dist <= STICK_EPSILON_PX) {
      enterFollow();
      report(0);
    } else if (!interrupted && state.kind === "reading") {
      report(dist);
    }
  };
  const cancelTouch = () => finishTouch(true);
  const primaryTouchY = (touches: TouchList): number | null => {
    if (!touches.length) return null;
    for (let i = 0; i < touches.length; i++) {
      const touch = touches[i];
      if (touch && gesture.ids.has(touch.identifier)) return touch.clientY;
    }
    return touches[0]?.clientY ?? null;
  };

  const navigateTo = (target: number, smooth: boolean, kind: SmoothMotion["kind"]) => {
    clearSmooth();
    chase.cancelChase();
    const cur = measure();
    const delta = target - cur.scrollTop;
    if (Math.abs(delta) <= 0.5) {
      setTop(target);
      report(kind === "glide" ? 0 : effectiveDistance(measure()));
      return;
    }
    const behavior = resolveScrollBehavior(delta, cur.clientHeight, smooth, prefersReducedMotion());
    if (behavior === "smooth" && typeof scrollEl.scrollTo === "function") {
      state =
        kind === "glide"
          ? { kind, top: target, endTimer: null }
          : { kind, top: target, destination: scrollMode(state) };
      report(effectiveDistance(cur));
      scrollEl.scrollTo({ top: target, behavior: "smooth" });
      return;
    }
    setTop(target);
    report(kind === "glide" ? 0 : effectiveDistance({ ...cur, scrollTop: target }));
  };

  const glideToBottom = (smooth: boolean) => {
    if (!deferForTouch()) navigateTo(maxScrollTop(measure()), smooth, "glide");
  };

  const handleRevealScroll = (scrollTop: number, distance: number) => {
    if (state.kind !== "reveal") return;
    if (Math.abs(scrollTop - state.top) <= STICK_EPSILON_PX) {
      clearSmooth();
      if (interactiveObscured === null && distance <= STICK_EPSILON_PX && !gesture.active) {
        enterFollow();
        report(0);
        return;
      }
    }
    report(distance);
  };

  const handleGlideScroll = (
    glide: Extract<SmoothMotion, { kind: "glide" }>,
    scrollTop: number,
    deltaTop: number,
    distance: number,
  ) => {
    if (deltaTop > 0) clearGlideEndTimer();
    if (distance <= STICK_EPSILON_PX) {
      clearSmooth();
      enterFollow();
      report(0);
    } else if (scrollTop >= glide.top - STICK_EPSILON_PX) {
      clearSmooth();
      chaseBottom();
    } else report(distance);
  };

  const commitReturnedToBottom = (live: boolean) => {
    if (state.kind === "reading" && !live) {
      notify(0);
      scheduleFollowConfirm();
      return;
    }
    cancelFollowConfirm();
    enterFollow();
    report(0);
  };

  const onScroll = () => {
    compensateReadingResize();
    const scrollTop = scrollEl.scrollTop;
    const deltaTop = viewport.top === null ? 0 : scrollTop - viewport.top;
    const scrolledUp = deltaTop < -1;
    viewport.top = scrollTop;
    if (!isEnabled() || document.hidden) return;
    const now = performance.now();
    const hasIntent = gesture.active || now < intentUntil;
    const noUpwardIntent = !gesture.movedUp && now >= intentUntil;
    const shouldCheckResize = dims.dirty || (isFollowing() && noUpwardIntent && scrolledUp);
    if (shouldCheckResize && keepBottomOnResize()) return;
    if (gesture.active && gesture.deferredFollow && Math.abs(deltaTop) <= 1) return;

    const cur = shouldCheckResize
      ? measure()
      : {
          scrollTop,
          scrollHeight: dims.scrollHeight,
          clientHeight: dims.clientHeight,
        };
    const distance = effectiveDistance(cur, !shouldCheckResize);

    if (state.kind === "reveal") {
      handleRevealScroll(cur.scrollTop, distance);
      return;
    }

    if (
      scrolledUp &&
      isFollowing() &&
      !hasIntent &&
      resize.clampFloor !== null &&
      cur.scrollTop >= resize.clampFloor - STICK_EPSILON_PX
    ) {
      resize.clampFloor = null;
      if (distance <= STICK_EPSILON_PX) report(0);
      else chaseBottom();
      return;
    }
    if (deltaTop >= 0) resize.clampFloor = null;

    if (scrolledUp) {
      cancelFollowConfirm();
      resize.clampFloor = null;
      chase.cancelChase();
      if (distance > STICK_EPSILON_PX) {
        if (gesture.active) gesture.movedUp = true;
        exitToReading(distance, true);
        return;
      }
    }

    const glide = activeGlide();
    if (glide) {
      handleGlideScroll(glide, cur.scrollTop, deltaTop, distance);
      return;
    }

    const inGrace = now < graceUntil;
    const returnedToBottom =
      interactiveObscured === null && (deltaTop > 0 || (distance === 0 && !hasIntent));
    if (distance <= STICK_EPSILON_PX && !gesture.active && returnedToBottom) {
      commitReturnedToBottom(shouldCheckResize);
    } else if (
      isFollowing() &&
      distance > STICK_EPSILON_PX &&
      (hasIntent || (!inGrace && !chase.active() && Math.abs(deltaTop) > 1))
    ) {
      exitToReading(distance, true);
    } else {
      cancelFollowConfirm();
      if (!isFollowing()) cancelResizeRaf();
      report(distance, true);
    }
  };

  const finishSmooth = (motion: SmoothMotion) => {
    const cur = measure();
    const distance = effectiveDistance(cur);
    viewport.top = cur.scrollTop;
    clearSmooth();
    if (!isEnabled()) return;
    if (
      distance <= STICK_EPSILON_PX &&
      !gesture.active &&
      (interactiveObscured === null || isFollowing())
    ) {
      enterFollow();
      report(0);
    } else if (motion.kind === "reveal") {
      state = READING;
      report(distance);
    } else if (cur.scrollTop >= motion.top - STICK_EPSILON_PX) {
      chaseBottom();
    } else {
      exitToReading(distance);
    }
  };

  const onScrollEnd = () => {
    if (state.kind === "reveal") {
      finishSmooth(state);
      return;
    }
    if (state.kind !== "glide") return;
    onScroll();
    const glide = activeGlide();
    if (glide?.endTimer !== null) return;
    glide.endTimer = setTimeout(() => {
      glide.endTimer = null;
      if (state === glide) finishSmooth(glide);
    }, GLIDE_END_SETTLE_MS);
  };

  const onWheel = (deltaY: number) => {
    if (deltaY === 0) return;
    resize.clampFloor = null;
    interruptSmooth();
    if (!isEnabled()) return;
    const fresh = dims.dirty;
    const cur = sampledMetrics();
    if (deltaY < 0) {
      cancelFollowConfirm();
      chase.cancelChase();
      intentUntil = performance.now() + 800;
      if (maxScrollTop(cur) > 0 && isFollowing()) exitToReading(effectiveDistance(cur, !fresh));
      return;
    }
    if (
      interactiveObscured === null &&
      state.kind === "reading" &&
      effectiveDistance(cur, !fresh) <= STICK_EPSILON_PX
    ) {
      commitReturnedToBottom(fresh);
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    const wasFollowingMotion = chase.active() || activeGlide() !== null;
    cancelFollowConfirm();
    resize.clampFloor = null;
    interruptSmooth();
    chase.cancelChase();
    gesture.active = true;
    if (wasFollowingMotion && isFollowing()) gesture.deferredFollow = true;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches[i];
      if (touch) gesture.ids.add(touch.identifier);
    }
    const y = primaryTouchY(e.touches);
    if (y !== null) gesture.lastY = y;
  };

  const onTouchMove = (e: TouchEvent) => {
    const y = primaryTouchY(e.touches);
    if (y === null) return;
    const delta = y - gesture.lastY;
    gesture.lastY = y;
    if (delta < -2) gesture.movedUp = false;
    if (delta <= 1 || gesture.movedUp || !isEnabled() || !isFollowing()) return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : undefined;
    if (nestedScrollerConsumes(e.target, scrollEl, -1, path)) return;
    gesture.movedUp = true;
    intentUntil = performance.now() + 800;
    const dist = effectiveDistance(sampledMetrics(), !dims.dirty);
    if (dist > STICK_EPSILON_PX) exitToReading(dist);
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (!gesture.active) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches[i];
      if (touch) gesture.ids.delete(touch.identifier);
    }
    if (e.touches.length > 0 && gesture.ids.size > 0) {
      const y = primaryTouchY(e.touches);
      if (y !== null) gesture.lastY = y;
      return;
    }
    finishTouch(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || options.isKeyBlocked?.(e, scrollEl)) return;
    const target = e.target;
    const path = typeof e.composedPath === "function" ? e.composedPath() : undefined;
    const origin = path?.[0] ?? target;
    if (isEditableTarget(origin) || isEditableTarget(target)) return;
    if (
      !isScrollKey(e) ||
      (e.key === " " &&
        ((origin instanceof Element && origin.closest(SPACE_CONTROLS)) ||
          (target instanceof Element && target.closest(SPACE_CONTROLS))))
    )
      return;
    if (nestedScrollerConsumes(e.target, scrollEl, isScrollUpKey(e) ? -1 : 1, path)) return;
    resize.clampFloor = null;
    interruptSmooth();
    if (isScrollUpKey(e)) {
      chase.cancelChase();
      intentUntil = performance.now() + 500;
      const cur = measure();
      if (isEnabled() && maxScrollTop(cur) > 0 && isFollowing())
        exitToReading(effectiveDistance(cur));
    }
  };

  const settleReading = () => {
    const hadPendingFollow = pendingFollow;
    cancelFollowConfirm();
    const cur = refreshReadingState(true);
    const dist = effectiveDistance(cur, true);
    if (
      hadPendingFollow &&
      interactiveObscured === null &&
      !gesture.active &&
      dist <= STICK_EPSILON_PX
    ) {
      enterFollow();
      report(0);
      return;
    }
    report(dist);
  };

  const onResize = (frameNow?: number) => {
    resize.clampFloor = null;
    if (!isEnabled()) return;
    if (keepBottomOnResize()) return;
    if (isFollowing()) {
      if (!deferForTouch()) chaseBottom(frameNow);
    } else settleReading();
  };

  const readObservedContentHeight = (entries?: readonly ResizeObserverEntry[]): number | null => {
    if (!entries) return null;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry || entry.target !== contentEl) continue;
      const box = entry.borderBoxSize[0]?.blockSize;
      if (typeof box === "number" && Number.isFinite(box)) return box;
      const rect = entry.contentRect.height;
      if (Number.isFinite(rect)) return rect;
    }
    return null;
  };
  const scheduleResize = (entries?: readonly ResizeObserverEntry[]) => {
    dims.dirty = true;
    if (entries) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (!entry || entry.target !== scrollEl) continue;
        const box = entry.borderBoxSize[0];
        const width = box ? box.inlineSize : entry.contentRect.width;
        const height = box ? box.blockSize : entry.contentRect.height;
        if (Number.isFinite(width) && width > 0) dims.clientWidth = width;
        if (Number.isFinite(height) && height > 0) dims.clientHeight = height;
        break;
      }
    }
    const nextHeight = readObservedContentHeight(entries);
    if (nextHeight !== null) {
      if (resize.contentToMaxOffset !== null) {
        dims.scrollHeight = Math.max(
          dims.clientHeight,
          nextHeight + resize.contentToMaxOffset + dims.clientHeight,
        );
      }
      if (
        resize.observedHeight !== null &&
        resize.contentToMaxOffset !== null &&
        nextHeight < resize.observedHeight - 0.5 &&
        isFollowing() &&
        !gesture.active &&
        !gesture.movedUp &&
        performance.now() >= intentUntil
      ) {
        const nextMaxTop = Math.max(0, nextHeight + resize.contentToMaxOffset);
        if (viewport.top !== null && nextMaxTop < viewport.top - 0.5) {
          resize.clampFloor =
            resize.clampFloor === null ? nextMaxTop : Math.min(resize.clampFloor, nextMaxTop);
        }
      }
      resize.observedHeight = nextHeight;
    }
    if (!isEnabled()) return;
    if (isFollowing() && deferForTouch()) return;
    if (isFollowing() && performance.now() < settleUntil) {
      write();
      return;
    }
    if (reading.hasPosition() && !isFollowing()) {
      onResize();
      return;
    }
    if (resize.frame || chase.pending()) return;
    resize.queuedAt = performance.now();
    resize.frame = requestAnimationFrame((now) => {
      resize.frame = 0;
      onResize(now);
      resize.queuedAt = 0;
    });
  };

  const holdPosition = (kind: "offset" | "toggle", update: () => void, shouldFlush: boolean) => {
    cancelResizeRaf();
    clearSmooth();
    chase.cancelChase();
    compensateReadingResize(false, true);
    const height = kind === "offset" ? scrollEl.scrollHeight : null;
    const top = scrollEl.scrollTop;
    update();
    if (shouldFlush) flush();
    grace();
    setTop(height === null ? top : Math.max(0, top + (scrollEl.scrollHeight - height)));
    const distance = effectiveDistance(measure());
    if (kind === "toggle")
      state =
        (interactiveObscured === null || isFollowing()) && distance <= STICK_EPSILON_PX
          ? FOLLOW
          : READING;
    else if (isFollowing() && distance > STICK_EPSILON_PX) state = READING;
    report(distance);
  };

  const onVisibility = (hidden: boolean) => {
    if (hidden) {
      cancelTouch();
      return;
    }
    dims.dirty = true;
    if (!isEnabled() || !isFollowing() || gesture.active) return;
    grace();
    snapBottom();
  };

  const listeners = new AbortController();
  const passive = { passive: true, signal: listeners.signal };
  scrollEl.addEventListener(
    "wheel",
    (e) => {
      if (e.defaultPrevented || e.deltaY === 0) return;
      if (!isSmooth()) {
        if (e.deltaY < 0 && !isFollowing()) return;
        if (
          e.deltaY > 0 &&
          (isFollowing() ||
            interactiveObscured !== null ||
            effectiveDistance(sampledMetrics(), !dims.dirty) > STICK_EPSILON_PX)
        )
          return;
      }
      const path = typeof e.composedPath === "function" ? e.composedPath() : undefined;
      if (!nestedScrollerConsumes(e.target, scrollEl, e.deltaY, path)) onWheel(e.deltaY);
    },
    passive,
  );
  scrollEl.addEventListener("touchstart", onTouchStart, passive);
  scrollEl.addEventListener("touchmove", onTouchMove, passive);
  scrollEl.addEventListener("touchend", onTouchEnd, passive);
  scrollEl.addEventListener("touchcancel", onTouchEnd, passive);
  window.addEventListener("touchend", onTouchEnd, passive);
  window.addEventListener("touchcancel", onTouchEnd, passive);
  window.addEventListener("blur", cancelTouch, passive);
  onVisibilityChange(onVisibility, passive);
  scrollEl.addEventListener("keydown", onKeyDown, passive);
  scrollEl.addEventListener("scroll", onScroll, passive);
  scrollEl.addEventListener("scrollend", onScrollEnd, passive);

  const stopResize = observeSize([contentEl, scrollEl], scheduleResize, { immediate: false });

  const reset = () => {
    cancelResizeRaf();
    cancelRememberFrame();
    cancelFollowConfirm();
    reading.clear();
    resize.clampFloor = null;
    resize.observedHeight = null;
    resize.contentToMaxOffset = null;
    interruptSmooth();
    chase.cancelChase();
    clearTouch();
    intentUntil = 0;
    settleUntil = 0;
    interactiveObscured = null;
    viewport.top = null;
    dims.dirty = true;
  };

  if (isEnabled()) {
    grace(450);
    snapBottom();
    initRaf = requestAnimationFrame(() => {
      if (isFollowing() && !gesture.active) {
        grace(350);
        snapBottom();
      }
    });
  }

  return {
    grace,
    stick: (snap = true) => {
      if (!snap) {
        stopMotion();
        state = FOLLOW;
        intentUntil = 0;
        return;
      }
      enterFollow();
      snapBottom();
    },
    write,
    settleContent: (ms) => {
      settleUntil = Math.max(settleUntil, performance.now() + ms);
      grace(ms);
    },
    glide: (smooth = true) => {
      enterFollow();
      glideToBottom(smooth);
    },
    arrive: (smooth) => {
      if (isFollowing()) glideToBottom(smooth);
    },
    reveal: (resolveTop, smooth) => {
      const top = resolveTop();
      if (top === null) {
        interruptSmooth();
        return;
      }
      clearSmooth();
      const maxTop = maxScrollTop(measure());
      const target = Math.max(0, Math.min(top, maxTop));
      state =
        interactiveObscured === null && maxTop - target <= STICK_EPSILON_PX ? FOLLOW : READING;
      navigateTo(target, smooth, "reveal");
    },
    cancelReveal: () => {
      if (state.kind === "reveal") interruptSmooth();
    },
    atLatest: isFollowing,
    mode: () => scrollMode(state),
    holdOffset(update, { flush: shouldFlush = true } = {}) {
      holdPosition("offset", update, shouldFlush);
    },
    holdReadingAnchor(update, { flush: shouldFlush = true } = {}) {
      if (isFollowing() || !reading.needsFallback()) {
        update();
        return;
      }
      compensateReadingResize(false, true);
      const captured = reading.capture();
      update();
      if (shouldFlush) flush();
      if (isFollowing()) return;
      if (captured) reading.restore(captured);
      const cur = measure();
      viewport.top = cur.scrollTop;
      cancelResizeRaf();
      report(effectiveDistance(cur));
    },
    holdToggle(update, { isLast = false, flush: shouldFlush = true } = {}) {
      if (!isFollowing() || !isLast) {
        holdPosition("toggle", update, shouldFlush);
        return;
      }
      update();
      if (shouldFlush) flush();
      grace();
      if (!deferForTouch()) snapBottom();
    },
    wheel: onWheel,
    sync: () => {
      cancelResizeRaf();
      onResize();
    },
    settle: () => {
      if (!isFollowing()) settleReading();
      else if (!deferForTouch()) snapBottom();
    },
    shiftTop: (delta, obscured) => {
      const prevObscured = interactiveObscured;
      if (obscured !== undefined) {
        interactiveObscured = obscured === null ? null : Math.max(0, obscured);
      }
      const resized =
        scrollEl.clientWidth !== viewport.width ||
        scrollEl.clientHeight !== viewport.height ||
        scrollEl.scrollTop !== viewport.top;
      viewport.width = scrollEl.clientWidth;
      viewport.height = scrollEl.clientHeight;
      if (obscured === null && isFollowing() && !deferForTouch()) {
        grace();
        snapBottom();
        return;
      }
      if (delta !== 0) {
        grace();
        const cur = measure();
        setTop(Math.max(0, Math.min(maxScrollTop(cur), cur.scrollTop + delta)));
      } else {
        viewport.top = scrollEl.scrollTop;
      }
      if (delta !== 0 || resized || obscured === null) {
        report(effectiveDistance(measure()));
      } else if (interactiveObscured !== prevObscured) {
        notify(effectiveDistance(measure()));
      }
    },
    predictTop: () => {
      const cur = measure();
      const maxTop = maxScrollTop(cur);
      return isFollowing() ? maxTop : Math.min(cur.scrollTop, maxTop);
    },
    isStuck: isFollowing,
    reset,
    dispose: () => {
      listeners.abort();
      stopResize();
      cancelAnimationFrame(initRaf);
      reset();
    },
  };
}
