import { flush } from "solid-js";
import { evaluateSpring } from "../platform/springPhysics";
import { prefersReducedMotion } from "../platform/media";
import { isEditableTarget } from "../platform/viewport";
import { onVisibilityChange } from "../platform/wake";
import type { SpringPreset, SpringRest } from "./spring";

type ScrollMode = "follow" | "reading";

type ScrollMetrics = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;

interface BottomAnchorOptions {
  scrollEl: HTMLElement;
  contentEl: HTMLElement;
  isEnabled?: () => boolean;
  isKeyBlocked?: (e: KeyboardEvent, scrollEl: HTMLElement) => boolean;
  onChange: (stuck: boolean, distance: number, pill: boolean) => void;
}

export interface BottomAnchor {
  grace: (ms?: number) => void;
  stick: () => void;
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
  predictTop: () => number;
  isStuck: () => boolean;
  reset: () => void;
  dispose: () => void;
}

export const JUMP_PILL_DISTANCE_PX = 140;
export const SMOOTH_SCROLL_MAX_VIEWPORTS = 2;
const FOLLOW_CHASE_SPRING: SpringPreset = { stiffness: 484, damping: 44, mass: 1 };
const FOLLOW_CHASE_REST: SpringRest = { restDelta: 0.6, restSpeed: 8 };
const STICK_EPSILON_PX = 2;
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
const maxScrollTop = (m: ScrollMetrics) => Math.max(0, m.scrollHeight - m.clientHeight);

interface ReadingAnchor {
  el: Element;
  key: string | null;
  top: number;
}

interface ReadingPosition {
  anchors: ReadingAnchor[];
  height: number;
}

const VERTICAL_STACK_TAGS = new Set(["UL", "OL", "BLOCKQUOTE"]);
const LI_ANCHOR_CHILD_TAGS = new Set(["UL", "OL", "BLOCKQUOTE", "P", "DIV", "PRE"]);
const MAX_ANCHOR_DEPTH = 12;

function findReadingAnchor(
  contentEl: Element,
  viewTop: number,
  inset: number,
): ReadingAnchor | null {
  const children = contentEl.children;
  if (!children.length) return null;
  let low = 0;
  let high = children.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const child = children[mid];
    if (!child || typeof child.getBoundingClientRect !== "function") return null;
    if (child.getBoundingClientRect().bottom <= viewTop + inset + 1) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < children.length; i++) {
    const child = children[i];
    if (!child || typeof child.getBoundingClientRect !== "function") continue;
    const rect = child.getBoundingClientRect();
    if (rect.height > 0) {
      return {
        el: child,
        key:
          typeof child.getAttribute === "function" ? child.getAttribute("data-timeline-key") : null,
        top: rect.top - viewTop,
      };
    }
  }
  return null;
}

function isAnchorStack(el: Element): boolean {
  if (
    typeof el.hasAttribute === "function" &&
    (el.hasAttribute("data-timeline-anchor-stack") ||
      el.hasAttribute("data-timeline-segments") ||
      el.hasAttribute("data-markdown-blocks"))
  ) {
    return true;
  }
  return VERTICAL_STACK_TAGS.has(el.tagName);
}

function nextAnchorContainer(el: Element): Element | null {
  if (isAnchorStack(el)) return el;
  const first = el.firstElementChild;
  if (!first) return null;
  if (
    typeof first.hasAttribute === "function" &&
    (first.hasAttribute("data-timeline-anchor-stack") ||
      first.hasAttribute("data-timeline-segments") ||
      first.hasAttribute("data-markdown-blocks"))
  ) {
    return first;
  }
  if (el.children.length === 1 && VERTICAL_STACK_TAGS.has(first.tagName)) return first;
  return null;
}

function nextAnchorChild(el: Element, viewTop: number, inset: number): ReadingAnchor | null {
  if (el.tagName === "LI") {
    for (let i = 0; i < el.children.length; i++) {
      const child = el.children[i];
      if (!child || typeof child.getBoundingClientRect !== "function") continue;
      const rect = child.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= viewTop + inset + 1) continue;
      if (!LI_ANCHOR_CHILD_TAGS.has(child.tagName)) return null;
      return { el: child, key: null, top: rect.top - viewTop };
    }
    return null;
  }
  const container = nextAnchorContainer(el);
  return container ? findReadingAnchor(container, viewTop, inset) : null;
}

function resolveReadingAnchorElement(
  contentEl: HTMLElement,
  anchor: ReadingAnchor,
): Element | null {
  if (anchor.el.isConnected) return anchor.el;
  if (!anchor.key) return null;
  for (let i = 0; i < contentEl.children.length; i++) {
    const child = contentEl.children[i];
    if (
      child &&
      typeof child.getAttribute === "function" &&
      child.getAttribute("data-timeline-key") === anchor.key
    ) {
      return child;
    }
  }
  return null;
}

function isElementOverflowing(el: Element, deltaY: number): boolean {
  if (el.scrollHeight <= el.clientHeight + 1 || typeof getComputedStyle !== "function")
    return false;
  const overflowY = getComputedStyle(el).overflowY;
  if (overflowY !== "auto" && overflowY !== "scroll" && overflowY !== "overlay") return false;
  if (deltaY < 0 && el.scrollTop > 0.5) return true;
  return deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

function parentAcrossShadow(node: Element): Element | null {
  if (node.parentElement) return node.parentElement;
  const root = node.parentNode as { host?: unknown } | null;
  return root?.host && typeof (root.host as Element).scrollHeight === "number"
    ? (root.host as Element)
    : null;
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
      if (
        typeof (node as Element).scrollHeight === "number" &&
        typeof (node as Element).clientHeight === "number" &&
        isElementOverflowing(node as Element, deltaY)
      ) {
        return true;
      }
    }
    return false;
  }
  let el: Element | null =
    target && typeof (target as Element).parentElement !== "undefined"
      ? (target as Element)
      : ((target as Node | null)?.parentElement ?? null);
  while (el && el !== boundary) {
    if (isElementOverflowing(el, deltaY)) return true;
    el = parentAcrossShadow(el);
  }
  return false;
}

export function bindBottomAnchor(options: BottomAnchorOptions): BottomAnchor {
  const { scrollEl, contentEl, isEnabled = () => true, onChange } = options;

  let mode: ScrollMode = "follow";
  let lastScrollTop = scrollEl.scrollTop;
  let lastClientWidth = scrollEl.clientWidth;
  let lastClientHeight = scrollEl.clientHeight;
  let graceUntil = 0;
  let settleUntil = 0;
  let intentUntil = 0;
  let smoothTarget: { kind: "glide" | "reveal"; top: number } | null = null;
  let glideEndTimer: ReturnType<typeof setTimeout> | null = null;
  let touchActive = false;
  let touchMovedUp = false;
  let deferredFollow = false;
  let lastTouchY = 0;
  const activeTouchIds = new Set<number>();
  let initRaf = 0;
  let resizeRaf = 0;
  let resizeQueuedAt = 0;
  let observedContentHeight: number | null = null;
  let contentToMaxOffset: number | null = null;
  let pendingClampFloor: number | null = null;
  let chaseValue = scrollEl.scrollTop;
  let chaseOffset = 0;
  let chaseVelocity = 0;
  let chasing = false;
  let chaseRaf = 0;
  let chaseLastMs = 0;
  let chaseTarget = 0;
  const scrollStyle = typeof getComputedStyle === "function" ? getComputedStyle(scrollEl) : null;

  const isFollowing = () => mode === "follow";
  const measure = (): ScrollMetrics => {
    const cur = readMetrics(scrollEl);
    const contentHeight =
      typeof contentEl.offsetHeight === "number" ? contentEl.offsetHeight : cur.scrollHeight;
    contentToMaxOffset = cur.scrollHeight - cur.clientHeight - contentHeight;
    return cur;
  };
  const enterFollow = () => {
    mode = "follow";
    intentUntil = 0;
  };
  let readingAnchor: ReadingPosition | null = null;
  const captureReadingAnchor = (): ReadingPosition | null => {
    if (typeof scrollEl.getBoundingClientRect !== "function") return null;
    const top = scrollEl.getBoundingClientRect().top;
    const inset = Number.parseFloat(scrollStyle?.scrollPaddingTop ?? "") || 0;
    const row = findReadingAnchor(contentEl, top, inset);
    if (!row) return null;
    const anchors: ReadingAnchor[] = [row];
    let current = row;
    for (let depth = 0; depth < MAX_ANCHOR_DEPTH && current.top < inset; depth++) {
      const child = nextAnchorChild(current.el, top, inset);
      if (!child || child.el === current.el) break;
      anchors.push(child);
      current = child;
    }
    return { anchors, height: scrollEl.scrollHeight };
  };
  const needsReadingAnchor = () =>
    !isFollowing() && !smoothTarget && scrollStyle?.getPropertyValue("overflow-anchor") !== "auto";
  const report = (distance: number) => {
    readingAnchor = needsReadingAnchor() ? captureReadingAnchor() : null;
    onChange(isFollowing(), distance, showsJumpPill(isFollowing(), distance));
  };
  const setTop = (top: number) => {
    scrollEl.scrollTop = top;
    lastScrollTop = scrollEl.scrollTop;
  };
  const restoreReadingAnchor = (position: ReadingPosition, movement = 0) => {
    const viewTop = scrollEl.getBoundingClientRect().top;
    for (let i = position.anchors.length - 1; i >= 0; i--) {
      const anchor = position.anchors[i];
      if (!anchor) continue;
      const el =
        i === 0
          ? resolveReadingAnchorElement(contentEl, anchor)
          : anchor.el.isConnected
            ? anchor.el
            : null;
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (i > 0 && rect.height <= 0) continue;
      const top = rect.top - viewTop;
      const delta = top - anchor.top + movement;
      if (Math.abs(delta) > 0.5) {
        grace();
        setTop(Math.max(0, scrollEl.scrollTop + delta));
      }
      return;
    }
  };
  const compensateReadingResize = (force = false) => {
    if (
      !readingAnchor ||
      !isEnabled() ||
      document.hidden ||
      !needsReadingAnchor() ||
      (!force && scrollEl.scrollHeight === readingAnchor.height)
    )
      return;
    const clampedTop = Math.min(lastScrollTop, maxScrollTop(scrollEl));
    restoreReadingAnchor(readingAnchor, scrollEl.scrollTop - clampedTop);
  };
  const activeGlide = () => (smoothTarget?.kind === "glide" ? smoothTarget : null);
  const clearGlideEndTimer = () => {
    if (glideEndTimer !== null) {
      clearTimeout(glideEndTimer);
      glideEndTimer = null;
    }
  };
  const clearSmooth = () => {
    clearGlideEndTimer();
    smoothTarget = null;
  };
  const interruptSmooth = () => {
    if (!smoothTarget) return;
    clearSmooth();
    setTop(scrollEl.scrollTop);
  };
  const cancelResizeRaf = () => {
    if (!resizeRaf) return;
    cancelAnimationFrame(resizeRaf);
    resizeRaf = 0;
  };
  const cancelChase = () => {
    if (chaseRaf) cancelAnimationFrame(chaseRaf);
    chaseRaf = 0;
    chasing = false;
    chaseOffset = 0;
    chaseVelocity = 0;
    chaseLastMs = 0;
    chaseTarget = 0;
  };
  const setFollowTop = (top: number) => {
    scrollEl.scrollTop = top;
    lastScrollTop = top;
  };
  const snapBottom = (target = maxScrollTop(measure())) => {
    cancelResizeRaf();
    pendingClampFloor = null;
    const hadSmooth = smoothTarget !== null;
    clearSmooth();
    cancelChase();
    deferredFollow = false;
    if (hadSmooth || scrollEl.scrollTop !== target) setFollowTop(target);
    else lastScrollTop = scrollEl.scrollTop;
    report(0);
  };
  const stepChase = (now: number, initial?: ScrollMetrics) => {
    chaseRaf = 0;
    if (!chasing || !isEnabled() || !isFollowing() || touchActive) {
      cancelChase();
      return;
    }
    if (!initial && keepBottomOnResize()) return;
    const cur = initial ?? measure();
    const target = maxScrollTop(cur);
    if (
      now < graceUntil ||
      prefersReducedMotion() ||
      target <= cur.scrollTop ||
      target - cur.scrollTop > cur.clientHeight * 1.5 ||
      target < chaseTarget - 0.5
    ) {
      snapBottom(target);
      return;
    }
    const targetChanged = target !== chaseTarget;
    chaseTarget = target;
    const dt = Math.min(0.05, Math.max(0, (now - chaseLastMs) / 1000));
    chaseLastMs = now;
    if (cur.scrollTop > chaseValue) {
      chaseValue = cur.scrollTop;
      chaseOffset = chaseValue - target;
    } else if (targetChanged) {
      chaseOffset = chaseValue - target;
    }
    if (dt > 0) {
      const [offset, velocity] = evaluateSpring(
        FOLLOW_CHASE_SPRING,
        chaseOffset,
        chaseVelocity,
        dt,
      );
      const nextValue = target + offset;
      if (
        !Number.isFinite(nextValue) ||
        !Number.isFinite(velocity) ||
        (Math.abs(offset) <= FOLLOW_CHASE_REST.restDelta &&
          Math.abs(velocity) <= FOLLOW_CHASE_REST.restSpeed)
      ) {
        snapBottom(target);
        return;
      }
      chaseOffset = offset;
      chaseValue = nextValue;
      chaseVelocity = velocity;
    } else if (chaseValue === target && chaseOffset === 0 && chaseVelocity === 0) {
      snapBottom(target);
      return;
    }
    const nextTop = Math.max(0, Math.min(chaseValue, target));
    if (Math.abs(nextTop - cur.scrollTop) >= 0.5) setFollowTop(nextTop);
    chaseRaf = requestAnimationFrame(stepChase);
  };
  const chaseBottom = (frameNow?: number) => {
    const cur = measure();
    const target = maxScrollTop(cur);
    const delta = target - cur.scrollTop;
    const now = frameNow ?? performance.now();
    const glide = activeGlide();
    if (
      glide &&
      now >= graceUntil &&
      isEnabled() &&
      !prefersReducedMotion() &&
      delta > STICK_EPSILON_PX &&
      target >= glide.top
    ) {
      return;
    }
    if (
      !isEnabled() ||
      now < graceUntil ||
      prefersReducedMotion() ||
      delta <= STICK_EPSILON_PX ||
      delta > cur.clientHeight * 1.5 ||
      (chasing && target < chaseTarget - 0.5)
    ) {
      snapBottom(target);
      return;
    }
    clearSmooth();
    deferredFollow = false;
    if (!chasing) {
      chaseValue = cur.scrollTop;
      chaseVelocity = 0;
      chaseOffset = cur.scrollTop - target;
      chasing = true;
      chaseLastMs =
        frameNow !== undefined && resizeQueuedAt > 0 ? Math.min(frameNow, resizeQueuedAt) : now;
    } else if (target !== chaseTarget) {
      chaseOffset = chaseValue - target;
    }
    chaseTarget = target;
    if (frameNow !== undefined && !chaseRaf) {
      stepChase(frameNow, cur);
      return;
    }
    if (!chaseRaf) chaseRaf = requestAnimationFrame(stepChase);
  };
  const grace = (ms = 300) => {
    graceUntil = Math.max(graceUntil, performance.now() + ms);
  };
  const write = () => {
    if (!isFollowing() || smoothTarget || performance.now() < intentUntil) return;
    if (touchActive) deferredFollow = true;
    else snapBottom();
  };
  const keepBottomOnResize = () => {
    const { clientWidth, clientHeight } = scrollEl;
    if (clientWidth === lastClientWidth && clientHeight === lastClientHeight) return false;
    lastClientWidth = clientWidth;
    lastClientHeight = clientHeight;
    if (!isFollowing() || touchMovedUp) return false;
    if (touchActive) {
      deferredFollow = true;
      return true;
    }
    grace();
    snapBottom();
    return true;
  };
  const exitToReading = (distance: number) => {
    cancelResizeRaf();
    pendingClampFloor = null;
    clearSmooth();
    cancelChase();
    deferredFollow = false;
    mode = "reading";
    report(distance);
  };
  const clearTouch = () => {
    touchActive = false;
    touchMovedUp = false;
    deferredFollow = false;
    activeTouchIds.clear();
  };
  const cancelTouch = () => {
    if (!touchActive) return;
    const movedUp = touchMovedUp;
    const hadDeferred = deferredFollow;
    clearTouch();
    if (!isEnabled()) return;
    if (movedUp) {
      const dist = distanceFromBottom(measure());
      if (dist > STICK_EPSILON_PX) exitToReading(dist);
      return;
    }
    if (hadDeferred && isFollowing()) chaseBottom();
  };
  const primaryTouchY = (touches: TouchList): number | null => {
    if (!touches.length) return null;
    for (let i = 0; i < touches.length; i++) {
      const touch = touches[i];
      if (touch && activeTouchIds.has(touch.identifier)) return touch.clientY;
    }
    return touches[0]?.clientY ?? null;
  };

  const navigateTo = (target: number, smooth: boolean, isGlide: boolean) => {
    clearSmooth();
    cancelChase();
    const cur = measure();
    const delta = target - cur.scrollTop;
    if (Math.abs(delta) <= 0.5) {
      setTop(target);
      report(isGlide ? 0 : distanceFromBottom(measure()));
      return;
    }
    const behavior = resolveScrollBehavior(delta, cur.clientHeight, smooth, prefersReducedMotion());
    if (behavior === "smooth" && typeof scrollEl.scrollTo === "function") {
      smoothTarget = { kind: isGlide ? "glide" : "reveal", top: target };
      report(distanceFromBottom(cur));
      scrollEl.scrollTo({ top: target, behavior: "smooth" });
      return;
    }
    setTop(target);
    report(isGlide ? 0 : Math.max(0, maxScrollTop(cur) - target));
  };

  const onScroll = () => {
    compensateReadingResize();
    const cur = measure();
    const distance = distanceFromBottom(cur);
    const deltaTop = cur.scrollTop - lastScrollTop;
    const scrolledUp = deltaTop < -1;
    lastScrollTop = cur.scrollTop;
    if (!isEnabled()) return;
    if (document.hidden) return;
    if (keepBottomOnResize()) return;
    if (deferredFollow && touchActive && Math.abs(deltaTop) <= 1) return;

    const now = performance.now();
    const hasIntent = touchActive || now < intentUntil;

    if (smoothTarget?.kind === "reveal") {
      if (Math.abs(cur.scrollTop - smoothTarget.top) <= STICK_EPSILON_PX) {
        clearSmooth();
        if (distance <= STICK_EPSILON_PX && !touchActive) {
          enterFollow();
          report(0);
          return;
        }
      }
      report(distance);
      return;
    }

    if (
      scrolledUp &&
      isFollowing() &&
      !hasIntent &&
      pendingClampFloor !== null &&
      cur.scrollTop >= pendingClampFloor - STICK_EPSILON_PX
    ) {
      pendingClampFloor = null;
      if (distance <= STICK_EPSILON_PX) report(0);
      else chaseBottom();
      return;
    }
    if (deltaTop >= 0) pendingClampFloor = null;

    if (scrolledUp) {
      pendingClampFloor = null;
      cancelChase();
      if (distance > STICK_EPSILON_PX) {
        if (touchActive) touchMovedUp = true;
        exitToReading(distance);
        return;
      }
    }

    const glide = activeGlide();
    if (glide) {
      if (deltaTop > 0) clearGlideEndTimer();
      if (distance <= STICK_EPSILON_PX) {
        clearSmooth();
        enterFollow();
        report(0);
      } else if (cur.scrollTop >= glide.top - STICK_EPSILON_PX) {
        clearSmooth();
        chaseBottom();
      } else report(distance);
      return;
    }

    const inGrace = now < graceUntil;

    const returnedToBottom = deltaTop > 0 || (distance === 0 && !hasIntent);
    if (distance <= STICK_EPSILON_PX && !touchActive && returnedToBottom) {
      enterFollow();
      report(0);
    } else if (
      isFollowing() &&
      distance > STICK_EPSILON_PX &&
      (hasIntent || (!inGrace && !chasing && Math.abs(deltaTop) > 1))
    ) {
      exitToReading(distance);
    } else {
      if (!isFollowing()) cancelResizeRaf();
      report(distance);
    }
  };

  const onScrollEnd = () => {
    if (!smoothTarget) return;
    if (smoothTarget.kind === "glide") {
      onScroll();
      const pending = activeGlide();
      if (pending && glideEndTimer === null) {
        const targetTop = pending.top;
        glideEndTimer = setTimeout(() => {
          glideEndTimer = null;
          if (!activeGlide()) return;
          const cur = measure();
          const distance = distanceFromBottom(cur);
          lastScrollTop = cur.scrollTop;
          clearSmooth();
          if (!isEnabled()) return;
          if (distance <= STICK_EPSILON_PX && !touchActive) {
            enterFollow();
            report(0);
          } else if (cur.scrollTop >= targetTop - STICK_EPSILON_PX) {
            chaseBottom();
          } else {
            exitToReading(distance);
          }
        }, GLIDE_END_SETTLE_MS);
      }
      return;
    }
    const cur = measure();
    const distance = distanceFromBottom(cur);
    lastScrollTop = cur.scrollTop;
    clearSmooth();
    if (!isEnabled()) return;
    if (distance <= STICK_EPSILON_PX && !touchActive) {
      enterFollow();
      report(0);
    } else {
      mode = "reading";
      report(distance);
    }
  };

  const onWheel = (deltaY: number) => {
    if (deltaY === 0) return;
    pendingClampFloor = null;
    interruptSmooth();
    if (!isEnabled()) return;
    const cur = measure();
    if (deltaY < 0) {
      cancelChase();
      intentUntil = performance.now() + 800;
      if (maxScrollTop(cur) > 0 && isFollowing()) exitToReading(distanceFromBottom(cur));
      return;
    }
    if (mode === "reading" && distanceFromBottom(cur) <= STICK_EPSILON_PX) {
      enterFollow();
      report(0);
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    const wasFollowingMotion = chasing || activeGlide() !== null;
    pendingClampFloor = null;
    interruptSmooth();
    cancelChase();
    if (wasFollowingMotion && isFollowing()) deferredFollow = true;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches[i];
      if (touch) activeTouchIds.add(touch.identifier);
    }
    touchActive = true;
    const y = primaryTouchY(e.touches);
    if (y !== null) lastTouchY = y;
  };

  const onTouchMove = (e: TouchEvent) => {
    const y = primaryTouchY(e.touches);
    if (y === null) return;
    const delta = y - lastTouchY;
    lastTouchY = y;
    if (delta < -2) touchMovedUp = false;
    if (delta <= 1 || touchMovedUp || !isEnabled() || !isFollowing()) return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : undefined;
    if (nestedScrollerConsumes(e.target, scrollEl, -1, path)) return;
    touchMovedUp = true;
    intentUntil = performance.now() + 800;
    const dist = distanceFromBottom(measure());
    if (dist > STICK_EPSILON_PX) exitToReading(dist);
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (!touchActive) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches[i];
      if (touch) activeTouchIds.delete(touch.identifier);
    }
    if (e.touches.length > 0 && activeTouchIds.size > 0) {
      const y = primaryTouchY(e.touches);
      if (y !== null) lastTouchY = y;
      return;
    }
    const movedUp = touchMovedUp;
    const hadDeferred = deferredFollow;
    clearTouch();
    if (!isEnabled()) return;
    const cur = measure();
    const dist = distanceFromBottom(cur);
    lastScrollTop = cur.scrollTop;
    if (movedUp) {
      if (dist > STICK_EPSILON_PX) exitToReading(dist);
      return;
    }
    if (hadDeferred && isFollowing()) {
      chaseBottom();
      return;
    }
    if (mode === "reading" && !smoothTarget && dist <= STICK_EPSILON_PX) {
      enterFollow();
      report(0);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || options.isKeyBlocked?.(e, scrollEl)) return;
    const target = e.target as HTMLElement | null;
    const path = typeof e.composedPath === "function" ? e.composedPath() : undefined;
    const origin = (path?.[0] ?? target) as HTMLElement | null;
    if (isEditableTarget(origin) || isEditableTarget(target)) return;
    if (
      !isScrollKey(e) ||
      (e.key === " " &&
        ((origin instanceof Element && origin.closest(SPACE_CONTROLS)) ||
          (target instanceof Element && target.closest(SPACE_CONTROLS))))
    )
      return;
    if (nestedScrollerConsumes(e.target, scrollEl, isScrollUpKey(e) ? -1 : 1, path)) return;
    pendingClampFloor = null;
    interruptSmooth();
    if (isScrollUpKey(e)) {
      cancelChase();
      intentUntil = performance.now() + 500;
      const cur = measure();
      if (isEnabled() && maxScrollTop(cur) > 0 && isFollowing())
        exitToReading(distanceFromBottom(cur));
    }
  };

  const onResize = (frameNow?: number) => {
    pendingClampFloor = null;
    if (!isEnabled()) return;
    if (keepBottomOnResize()) return;
    if (isFollowing()) {
      if (touchActive) {
        deferredFollow = true;
        return;
      }
      chaseBottom(frameNow);
      return;
    }
    compensateReadingResize(true);
    const cur = measure();
    lastScrollTop = cur.scrollTop;
    report(distanceFromBottom(cur));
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
    const nextHeight = readObservedContentHeight(entries);
    if (nextHeight !== null) {
      if (
        observedContentHeight !== null &&
        contentToMaxOffset !== null &&
        nextHeight < observedContentHeight - 0.5 &&
        isFollowing() &&
        !touchActive &&
        !touchMovedUp &&
        performance.now() >= intentUntil
      ) {
        const nextMaxTop = Math.max(0, nextHeight + contentToMaxOffset);
        if (nextMaxTop < lastScrollTop - 0.5) {
          pendingClampFloor =
            pendingClampFloor === null ? nextMaxTop : Math.min(pendingClampFloor, nextMaxTop);
        }
      }
      observedContentHeight = nextHeight;
    }
    if (!isEnabled()) return;
    if (touchActive && isFollowing()) {
      deferredFollow = true;
      return;
    }
    if (isFollowing() && performance.now() < settleUntil) {
      write();
      return;
    }
    if (readingAnchor && !isFollowing()) {
      onResize();
      return;
    }
    if (resizeRaf || chaseRaf) return;
    resizeQueuedAt = performance.now();
    resizeRaf = requestAnimationFrame((now) => {
      resizeRaf = 0;
      onResize(now);
      resizeQueuedAt = 0;
    });
  };

  const onVisibility = (hidden: boolean) => {
    if (hidden) {
      cancelTouch();
      return;
    }
    if (!isEnabled() || !isFollowing() || touchActive) return;
    grace();
    snapBottom();
  };

  const listeners = new AbortController();
  const passive = { passive: true, signal: listeners.signal };
  scrollEl.addEventListener(
    "wheel",
    (e) => {
      if (e.defaultPrevented || e.deltaY === 0) return;
      if (!smoothTarget) {
        if (e.deltaY < 0 && !isFollowing()) return;
        if (e.deltaY > 0 && (isFollowing() || distanceFromBottom(scrollEl) > STICK_EPSILON_PX))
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
  scrollEl.addEventListener("keydown", onKeyDown as EventListener, passive);
  scrollEl.addEventListener("scroll", onScroll, passive);
  scrollEl.addEventListener("scrollend", onScrollEnd, passive);

  const ro = new ResizeObserver(scheduleResize);
  ro.observe(contentEl);
  ro.observe(scrollEl);

  const reset = () => {
    cancelResizeRaf();
    readingAnchor = null;
    pendingClampFloor = null;
    observedContentHeight = null;
    contentToMaxOffset = null;
    interruptSmooth();
    cancelChase();
    clearTouch();
    intentUntil = 0;
    settleUntil = 0;
    lastScrollTop = scrollEl.scrollTop;
  };

  if (isEnabled()) {
    grace(450);
    snapBottom();
    initRaf = requestAnimationFrame(() => {
      if (isFollowing() && !touchActive) {
        grace(350);
        snapBottom();
      }
    });
  }

  return {
    grace,
    stick: () => {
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
      if (touchActive) {
        deferredFollow = true;
        return;
      }
      deferredFollow = false;
      navigateTo(maxScrollTop(measure()), smooth, true);
    },
    arrive: (smooth) => {
      if (!isFollowing()) return;
      if (touchActive) {
        deferredFollow = true;
        return;
      }
      navigateTo(maxScrollTop(measure()), smooth, true);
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
      mode = maxTop - target <= STICK_EPSILON_PX ? "follow" : "reading";
      navigateTo(target, smooth, false);
    },
    cancelReveal: () => {
      if (smoothTarget?.kind === "reveal") interruptSmooth();
    },
    atLatest: isFollowing,
    mode: () => mode,
    holdOffset(update, { flush: shouldFlush = true } = {}) {
      cancelResizeRaf();
      clearSmooth();
      cancelChase();
      compensateReadingResize(true);
      const beforeH = scrollEl.scrollHeight;
      const beforeTop = scrollEl.scrollTop;
      update();
      if (shouldFlush) flush();
      grace();
      setTop(Math.max(0, beforeTop + (scrollEl.scrollHeight - beforeH)));
      const dist = distanceFromBottom(measure());
      if (isFollowing() && dist > STICK_EPSILON_PX) mode = "reading";
      report(dist);
    },
    holdReadingAnchor(update, { flush: shouldFlush = true } = {}) {
      if (isFollowing()) {
        update();
        return;
      }
      compensateReadingResize(true);
      const captured = captureReadingAnchor();
      update();
      if (shouldFlush) flush();
      if (isFollowing()) return;
      if (captured) restoreReadingAnchor(captured);
      const cur = measure();
      lastScrollTop = cur.scrollTop;
      cancelResizeRaf();
      report(distanceFromBottom(cur));
    },
    holdToggle(update, { isLast = false, flush: shouldFlush = true } = {}) {
      if (isFollowing() && isLast) {
        update();
        if (shouldFlush) flush();
        grace();
        if (touchActive) {
          deferredFollow = true;
          return;
        }
        snapBottom();
        return;
      }
      cancelResizeRaf();
      clearSmooth();
      cancelChase();
      compensateReadingResize(true);
      const beforeTop = scrollEl.scrollTop;
      update();
      if (shouldFlush) flush();
      grace();
      setTop(beforeTop);
      const dist = distanceFromBottom(measure());
      mode = dist <= STICK_EPSILON_PX ? "follow" : "reading";
      report(dist);
    },
    wheel: onWheel,
    sync: () => {
      cancelResizeRaf();
      onResize();
    },
    settle: () => {
      if (isFollowing()) {
        if (touchActive) deferredFollow = true;
        else snapBottom();
      } else {
        compensateReadingResize(true);
        const cur = measure();
        lastScrollTop = cur.scrollTop;
        report(distanceFromBottom(cur));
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
      ro.disconnect();
      cancelAnimationFrame(initRaf);
      reset();
    },
  };
}
