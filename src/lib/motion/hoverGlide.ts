import { getOwner, onCleanup } from "solid-js";
import styles from "./HoverGlide.module.css";
import {
  ANY_HOVER_QUERY,
  REDUCED_MOTION_QUERY,
  subscribeMediaQuery,
  supportsMatchMedia,
} from "../platform/media";
import { createSpringSlot, REST_PX, SPRING_CONTROL } from "./spring";

export const HOVER_GLIDE_GRACE_MS = 120;
export const HOVER_GLIDE_LEAVE_MS = 150;
export const HOVER_GLIDE_SCROLL_COOLDOWN_MS = 150;

const DEFAULT_ROWS = ["button", '[role="option"]', '[role="menuitem"]']
  .map((row) => `${row}:not(:disabled):not([aria-disabled="true"])`)
  .join(", ");
const SELECTED = '[aria-selected="true"], [aria-current]:not([aria-current="false"])';
const NAV_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Tab",
]);
const WATCHED_ATTRIBUTES = [
  "class",
  "disabled",
  "aria-disabled",
  "aria-selected",
  "aria-current",
  "data-active",
  "data-hover-tone",
];
const SCALE_EPSILON = 0.005;

export interface HoverGlideOptions {
  rows?: string | undefined;
  cursor?: string | undefined;
  isSelected?: ((row: HTMLElement) => boolean) | undefined;
  isDanger?: ((row: HTMLElement) => boolean) | undefined;
  suspended?: (() => boolean) | undefined;
}

export interface HoverGlideHandle {
  reset: () => void;
  stop: () => void;
}

type Phase = "idle" | "on" | "gap" | "leaving" | "fading";

interface Pose {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: string;
  corner: string;
}

interface ContainerFrame {
  left: number;
  top: number;
  scale: number;
  scrollLeft: number;
  scrollTop: number;
  clientLeft: number;
  clientTop: number;
}

interface RowShape {
  radius: string;
  corner: string;
}

const PRESS_TARGET = 'button, a, label, [role="option"], [role="menuitem"]';

const px = (value: number) => `${Math.round(value * 100) / 100}px`;

const samePose = (a: Pose | null, b: Pose) =>
  a !== null &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height &&
  a.radius === b.radius &&
  a.corner === b.corner;

const activeGlides = new Set<{
  container: HTMLElement;
  park: () => void;
  invalidateFrame: () => void;
}>();
let frameCacheSuspended = 0;

export function cancelHoverGlidesWithin(root: Node): void {
  for (const entry of activeGlides) {
    if (root.contains(entry.container)) entry.park();
  }
}

export function invalidateHoverGlideFrames(): void {
  for (const entry of activeGlides) entry.invalidateFrame();
}

export function disableHoverGlideFrameCache(): () => void {
  frameCacheSuspended++;
  invalidateHoverGlideFrames();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    frameCacheSuspended = Math.max(0, frameCacheSuspended - 1);
    invalidateHoverGlideFrames();
  };
}

export function attachHoverGlide(
  container: HTMLElement,
  options: HoverGlideOptions = {},
): HoverGlideHandle {
  if (!supportsMatchMedia()) {
    return { reset() {}, stop() {} };
  }

  const rows = options.rows ?? DEFAULT_ROWS;
  const { cursor } = options;
  const isSelected = options.isSelected ?? ((el: HTMLElement) => el.matches(SELECTED));
  const isDanger = options.isDanger ?? ((el: HTMLElement) => el.dataset.hoverTone === "danger");
  const isSuspended = options.suspended ?? (() => false);

  const plane = document.createElement("span");
  plane.className = styles.plane ?? "";
  plane.setAttribute("aria-hidden", "true");
  plane.setAttribute("data-hover-glide-plane", "");

  let enabled = false;
  let phase: Phase = "idle";
  let row: HTMLElement | null = null;
  let marked: HTMLElement | null = null;
  let pose: Pose | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollUntil = 0;
  let inside = false;
  let pressed = false;
  const glideMotion = createSpringSlot();
  let yielded = cursor !== undefined;
  let last: { x: number; y: number } | null = null;
  let containerFrame: ContainerFrame | null = null;
  const shapeCache = new Map<string, RowShape>();

  const clearMeasureCache = () => {
    containerFrame = null;
    shapeCache.clear();
  };

  const invalidateContainerFrame = () => {
    containerFrame = null;
  };

  const isScrollCoolingDown = () => scrollUntil > 0 && performance.now() < scrollUntil;

  const mutations = new MutationObserver((records) => {
    const childList = records.some((record) => record.type === "childList");
    if (childList) clearMeasureCache();
    sync(childList);
  });
  const sizes = new ResizeObserver((entries) => {
    const entry = entries.find((item) => item.target === row);
    const boxSize = entry?.borderBoxSize[0];
    if (
      entry &&
      boxSize &&
      pose &&
      Math.abs(boxSize.inlineSize - pose.width) < 0.5 &&
      Math.abs(boxSize.blockSize - pose.height) < 0.5
    ) {
      return;
    }
    clearMeasureCache();
    sync(true);
  });

  const readContainerFrame = (): ContainerFrame => {
    if (frameCacheSuspended === 0 && containerFrame) return containerFrame;
    const box = container.getBoundingClientRect();
    const ratio = container.offsetWidth > 0 ? box.width / container.offsetWidth : 1;
    const scale = Math.abs(ratio - 1) < SCALE_EPSILON ? 1 : ratio;
    const frame: ContainerFrame = {
      left: box.left,
      top: box.top,
      scale,
      scrollLeft: container.scrollLeft,
      scrollTop: container.scrollTop,
      clientLeft: container.clientLeft,
      clientTop: container.clientTop,
    };
    if (frameCacheSuspended === 0 && scale === 1 && box.width > 0 && box.height > 0) {
      containerFrame = frame;
    }
    return frame;
  };

  const readShape = (el: HTMLElement): RowShape => {
    if (el.style.cssText !== "") {
      const computed = getComputedStyle(el);
      return {
        radius: computed.borderRadius,
        corner: computed.getPropertyValue("corner-shape"),
      };
    }
    const isFirst = el.previousElementSibling === null;
    const next = el.nextElementSibling;
    const isLast = next === null || (next === plane && next.nextElementSibling === null);
    const edge = isFirst ? (isLast ? "o" : "f") : isLast ? "l" : "m";
    const key = `${el.tagName}|${el.className}|${el.parentElement?.className ?? ""}|${edge}`;
    const cached = shapeCache.get(key);
    if (cached) return cached;
    const computed = getComputedStyle(el);
    const shape: RowShape = {
      radius: computed.borderRadius,
      corner: computed.getPropertyValue("corner-shape"),
    };
    shapeCache.set(key, shape);
    return shape;
  };

  const measure = (el: HTMLElement): Pose | null => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const frame = readContainerFrame();
    const x = (rect.left - frame.left) / frame.scale + frame.scrollLeft - frame.clientLeft;
    const y = (rect.top - frame.top) / frame.scale + frame.scrollTop - frame.clientTop;
    const shape = readShape(el);
    return {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      width: Math.round((rect.width / frame.scale) * 100) / 100,
      height: Math.round((rect.height / frame.scale) * 100) / 100,
      radius: shape.radius,
      corner: shape.corner,
    };
  };

  const write = (next: Pose) => {
    pose = next;
    plane.style.transform = `translate3d(${px(next.x)}, ${px(next.y)}, 0)`;
    plane.style.width = px(next.width);
    plane.style.height = px(next.height);
    plane.style.borderRadius = next.radius;
    plane.style.setProperty("corner-shape", next.corner);
  };

  const glideTo = (next: Pose) => {
    const live = glideMotion.current()?.state();
    const fromX = live ? (live.value[0] ?? next.x) : (pose?.x ?? next.x);
    const fromY = live ? (live.value[1] ?? next.y) : (pose?.y ?? next.y);
    const fromW = live ? (live.value[2] ?? next.width) : (pose?.width ?? next.width);
    const fromH = live ? (live.value[3] ?? next.height) : (pose?.height ?? next.height);
    const vx = live?.velocity[0] ?? 0;
    const vy = live?.velocity[1] ?? 0;
    const vw = live?.velocity[2] ?? 0;
    const vh = live?.velocity[3] ?? 0;
    glideMotion.stop();
    write(next);
    if (typeof plane.animate !== "function") return;
    const tw = next.width || 1;
    const th = next.height || 1;
    const sizeChanged = fromW !== next.width || fromH !== next.height || vw !== 0 || vh !== 0;
    glideMotion.play({
      channels: [
        { from: fromX, to: next.x, velocity: vx, rest: REST_PX },
        { from: fromY, to: next.y, velocity: vy, rest: REST_PX },
        { from: fromW, to: next.width, velocity: vw, rest: REST_PX },
        { from: fromH, to: next.height, velocity: vh, rest: REST_PX },
      ],
      layers: [
        {
          el: plane,
          pose: ([x = 0, y = 0, w = tw, h = th]) =>
            sizeChanged
              ? {
                  transform: `translate3d(${px(x)}, ${px(y)}, 0)`,
                  width: px(Math.max(0, w)),
                  height: px(Math.max(0, h)),
                }
              : {
                  transform: `translate3d(${px(x)}, ${px(y)}, 0)`,
                },
        },
      ],
      preset: SPRING_CONTROL,
      reducedMotion: () => reducedMotion,
    });
  };

  const clearPressed = () => {
    if (!pressed) return;
    pressed = false;
    plane.removeAttribute("data-pressed");
    window.removeEventListener("pointerup", clearPressed);
    window.removeEventListener("pointercancel", clearPressed);
    window.removeEventListener("blur", clearPressed);
  };

  const isPressTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element) || !marked?.contains(target)) return false;
    if (marked.matches(PRESS_TARGET)) return true;
    const first = marked.firstElementChild;
    return first instanceof HTMLButtonElement && first.contains(target);
  };

  const setInstant = (on: boolean) => plane.toggleAttribute("data-instant", on);

  const snap = (next: Pose) => {
    glideMotion.stop();
    setInstant(true);
    write(next);
    setInstant(false);
  };

  const mark = (next: HTMLElement | null) => {
    if (next === marked) return;
    clearPressed();
    marked?.removeAttribute("data-hover-glide-row");
    next?.setAttribute("data-hover-glide-row", "");
    marked = next;
  };

  const tint = (el: HTMLElement) => {
    if (isDanger(el)) plane.dataset.tone = "danger";
    else delete plane.dataset.tone;
  };

  const show = (el: HTMLElement) => {
    const seated = isSelected(el);
    plane.toggleAttribute("data-seated", seated);
    plane.toggleAttribute("data-shown", !seated);
    mark(seated ? null : el);
  };

  const hide = () => {
    plane.removeAttribute("data-seated");
    plane.removeAttribute("data-shown");
    mark(null);
  };

  const mount = () => {
    if (plane.parentNode === container) return;
    container.append(plane);
    mutations.takeRecords();
  };

  const park = () => {
    clearTimeout(timer);
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    glideMotion.stop();
    clearPressed();
    clearMeasureCache();
    window.removeEventListener("resize", invalidateContainerFrame);
    phase = "idle";
    row = null;
    pose = null;
    mutations.disconnect();
    sizes.disconnect();
    setInstant(true);
    hide();
    plane.removeAttribute("style");
  };

  const release = () => {
    clearTimeout(timer);
    phase = "leaving";
    if (cursor) setInstant(true);
    hide();
    timer = setTimeout(() => {
      phase = "fading";
      timer = setTimeout(park, HOVER_GLIDE_LEAVE_MS - HOVER_GLIDE_GRACE_MS);
    }, HOVER_GLIDE_GRACE_MS);
  };

  const yieldPlane = () => {
    yielded = true;
    park();
  };

  const track = (next: HTMLElement) => {
    if (next === row && phase === "on") return;
    const target = measure(next);
    if (!target) return;
    clearTimeout(timer);
    mount();
    const cold = phase === "idle" || phase === "fading";
    if (phase === "idle") {
      window.addEventListener("resize", invalidateContainerFrame, { passive: true });
    }
    phase = "on";
    if (cold) {
      tint(next);
      snap(target);
      if (cursor && next.matches(cursor)) setInstant(true);
      mutations.observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: WATCHED_ATTRIBUTES,
      });
    } else {
      setInstant(false);
      tint(next);
      if (!samePose(pose, target)) glideTo(target);
    }
    if (next !== row) {
      if (row) sizes.unobserve(row);
      sizes.observe(next);
      row = next;
    }
    show(next);
  };

  const clearScrollCooldown = () => {
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    scrollUntil = 0;
  };

  const endScrollCooldown = () => {
    const remaining = scrollUntil - performance.now();
    if (remaining > 0) {
      scrollTimer = setTimeout(endScrollCooldown, remaining);
      return;
    }
    scrollTimer = undefined;
    sync(true);
  };

  const onScroll = (e: Event) => {
    scrollUntil = performance.now() + HOVER_GLIDE_SCROLL_COOLDOWN_MS;
    if (phase === "idle") return;
    containerFrame = null;
    const scrolled = e.target;
    if (
      scrolled === document ||
      (scrolled instanceof Node && (scrolled.contains(container) || container.contains(scrolled)))
    ) {
      park();
      return;
    }
    scrollTimer ??= setTimeout(endScrollCooldown, HOVER_GLIDE_SCROLL_COOLDOWN_MS);
  };

  function sync(layout: boolean) {
    if (phase === "idle" || !row || isScrollCoolingDown()) return;
    if (isSuspended()) {
      park();
      return;
    }
    const exiting = phase === "leaving" || phase === "fading";
    if (!exiting) {
      if (cursor && !row.matches(cursor)) {
        yieldPlane();
        return;
      }
      if (!row.matches(rows)) {
        release();
        return;
      }
    }
    if (layout) {
      mount();
      const next = measure(row);
      if (!next) {
        park();
        return;
      }
      if (!samePose(pose, next)) snap(next);
    }
    if (exiting) return;
    tint(row);
    show(row);
  }

  let keyTarget: EventTarget | null = null;
  let keyTimer: ReturnType<typeof setTimeout> | undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    if (!(e.target instanceof Node) || !container.contains(e.target)) return;
    if (NAV_KEYS.has(e.key)) {
      yieldPlane();
      return;
    }
    keyTarget = e.target;
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => {
      keyTarget = null;
    });
  };

  const onFocusIn = (e: FocusEvent) => {
    if (!keyTarget || e.target === keyTarget) return;
    if (e.target instanceof Node && container.contains(e.target)) yieldPlane();
  };

  const setInside = (next: boolean) => {
    if (next === inside) return;
    inside = next;
    if (next) {
      document.addEventListener("keydown", onKeyDown, true);
      document.addEventListener("focusin", onFocusIn, true);
      return;
    }
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocusIn, true);
    clearTimeout(keyTimer);
    keyTarget = null;
  };

  const rowAt = (target: EventTarget | null): HTMLElement | null => {
    const found = target instanceof Element ? target.closest<HTMLElement>(rows) : null;
    return found && found !== container && container.contains(found) ? found : null;
  };

  const follow = (target: EventTarget | null) => {
    if (isSuspended()) {
      if (phase !== "idle") park();
      return;
    }
    const next = rowAt(target);
    if (next) {
      track(next);
    } else if (phase === "on") {
      phase = "gap";
      timer = setTimeout(release, HOVER_GLIDE_GRACE_MS);
    }
  };

  const onPointerOver = (e: PointerEvent) => {
    if (e.pointerType === "touch" || isScrollCoolingDown()) return;
    setInside(true);
    if (!cursor && !yielded) follow(e.target);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "touch" || isScrollCoolingDown()) return;
    setInside(true);
    const moved = last !== null && (last.x !== e.clientX || last.y !== e.clientY);
    last = { x: e.clientX, y: e.clientY };
    if (yielded && !moved) return;
    yielded = false;
    follow(e.target);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "touch" || e.button !== 0) return;
    if (!isPressTarget(e.target)) return;
    pressed = true;
    plane.setAttribute("data-pressed", "");
    window.addEventListener("pointerup", clearPressed, { passive: true });
    window.addEventListener("pointercancel", clearPressed, { passive: true });
    window.addEventListener("blur", clearPressed);
  };

  const onPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    clearPressed();
    setInside(false);
    if (phase === "on" || phase === "gap") release();
  };

  const entry = { container, park, invalidateFrame: invalidateContainerFrame };

  const enable = () => {
    if (enabled) return;
    enabled = true;
    activeGlides.add(entry);
    container.setAttribute("data-hover-glide", cursor ? "cursor" : "");
    container.addEventListener("pointerover", onPointerOver, { passive: true });
    container.addEventListener("pointermove", onPointerMove, { passive: true });
    container.addEventListener("pointerdown", onPointerDown, { passive: true });
    container.addEventListener("pointerleave", onPointerLeave, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
  };

  const disable = () => {
    if (!enabled) return;
    enabled = false;
    activeGlides.delete(entry);
    container.removeEventListener("pointerover", onPointerOver);
    container.removeEventListener("pointermove", onPointerMove);
    container.removeEventListener("pointerdown", onPointerDown);
    container.removeEventListener("pointerleave", onPointerLeave);
    window.removeEventListener("scroll", onScroll, true);
    clearScrollCooldown();
    clearPressed();
    setInside(false);
    park();
    plane.remove();
    container.removeAttribute("data-hover-glide");
  };

  let canHover = false;
  let reducedMotion = false;
  let started = false;
  const syncEnabled = () => {
    if (canHover && !reducedMotion) enable();
    else disable();
  };

  const offHover = subscribeMediaQuery(
    ANY_HOVER_QUERY,
    (matches) => {
      canHover = matches;
      if (started) syncEnabled();
    },
    { immediate: true },
  );
  const offReducedMotion = subscribeMediaQuery(
    REDUCED_MOTION_QUERY,
    (matches) => {
      reducedMotion = matches;
      if (started) syncEnabled();
    },
    { immediate: true },
  );
  started = true;
  syncEnabled();

  const stop = () => {
    offHover();
    offReducedMotion();
    disable();
  };

  if (getOwner()) onCleanup(stop);

  return { reset: park, stop };
}
