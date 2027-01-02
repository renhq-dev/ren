import { createEffect } from "solid-js";
import {
  createPreviewIntent,
  SHARED_HOVER_CHANNEL,
  SHARED_WARM_MS,
  type ClipBox,
  type HoverChannel,
  type PointerPoint,
  type PreviewIntent,
  type PreviewIntentOptions,
} from "./linkPreview";
import { clamp } from "../math";

type TooltipSide = "top" | "bottom";
type TooltipTone = "warn" | "danger";

export interface TooltipContent {
  text: string;
  detail: string | null;
  tone: TooltipTone | null;
  overflowOnly: boolean;
  overflowText: string | null;
  overflowDetail: string | null;
}

const TOOLTIP_TARGET_SELECTOR = "[data-tooltip],[data-tooltip-dynamic]";
const dynamicResolvers = new WeakMap<HTMLElement, () => TooltipContent | null>();

export function registerTooltipResolver(
  el: HTMLElement,
  resolve: () => TooltipContent | null,
): () => void {
  dynamicResolvers.set(el, resolve);
  el.setAttribute("data-tooltip-dynamic", "");
  return () => {
    if (dynamicResolvers.get(el) === resolve) {
      dynamicResolvers.delete(el);
      el.removeAttribute("data-tooltip-dynamic");
    }
  };
}

export function isDynamicTooltipTarget(el: Element): boolean {
  return el instanceof HTMLElement && dynamicResolvers.has(el);
}

export function tooltipRequiresMeasurement(el: Element): boolean {
  if (isDynamicTooltipTarget(el)) return true;
  const content = readTooltipContent(el);
  if (!content) return true;
  return content.overflowOnly || content.overflowText !== null || content.overflowDetail !== null;
}

export interface TooltipAnchor extends ClipBox {
  width: number;
  height: number;
}

interface TooltipPlacement {
  left: number;
  top: number;
  side: TooltipSide;
  originX: number;
  originY: number;
}

export const TOOLTIP_HOVER_DELAY_MS = 420;
export const TOOLTIP_WARM_MS = SHARED_WARM_MS;
export const TOOLTIP_FOCUS_DELAY_MS = 150;
export const TOOLTIP_EXIT_MS = 100;
const TOOLTIP_GLIDE_MAX_DIST_PX = 220;
const TOOLTIP_GLIDE_EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
const TOOLTIP_TEXT_FADE_MS = 90;
export const TOOLTIP_INSET = 12;
const TOOLTIP_GAP = 6;

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

export function isModifierKey(key: string): boolean {
  return MODIFIER_KEYS.has(key);
}

function parseTooltipTone(value: string | null | undefined): TooltipTone | null {
  if (value === "warn" || value === "danger") return value;
  return null;
}

export function readTooltipContent(el: Element): TooltipContent | null {
  if (el.getAttribute("aria-expanded") === "true" && el.hasAttribute("aria-haspopup")) return null;
  const text = el.getAttribute("data-tooltip")?.trim() ?? "";
  if (!text) return null;
  const rawDetail = el.getAttribute("data-tooltip-detail")?.trim() ?? "";
  const rawOverflowText = el.getAttribute("data-tooltip-overflow-text")?.trim() ?? "";
  const rawOverflowDetail = el.getAttribute("data-tooltip-overflow-detail")?.trim() ?? "";
  return {
    text,
    detail: rawDetail || null,
    tone: parseTooltipTone(el.getAttribute("data-tooltip-tone")),
    overflowOnly: el.getAttribute("data-tooltip-overflow") === "true",
    overflowText: rawOverflowText || null,
    overflowDetail: rawOverflowDetail || null,
  };
}

export function resolveTooltipContent(el: HTMLElement): TooltipContent | null {
  const dynamic = dynamicResolvers.get(el);
  if (dynamic) {
    if (el.getAttribute("aria-expanded") === "true" && el.hasAttribute("aria-haspopup")) {
      return null;
    }
    return dynamic();
  }
  const content = readTooltipContent(el);
  if (!content) return null;
  if (!content.overflowOnly && !content.overflowText && !content.overflowDetail) return content;
  const overflowing = isElementOverflowing(el);
  if (content.overflowOnly && !overflowing) return null;
  if (!overflowing) return content;
  const text = content.overflowText ?? content.text;
  const detail =
    content.overflowDetail ??
    (content.overflowText
      ? content.detail
        ? `${content.text}\n${content.detail}`
        : content.text
      : content.detail);
  return { ...content, text, detail };
}

export function resolveTooltipTarget(
  el: HTMLElement,
): { target: HTMLElement; content: TooltipContent } | null {
  let current: HTMLElement | null = el;
  while (current) {
    if (!current.closest(OPEN_POPUP_TRIGGER)) {
      const content = resolveTooltipContent(current);
      if (content) return { target: current, content };
    }
    current = current.parentElement?.closest<HTMLElement>(TOOLTIP_TARGET_SELECTOR) ?? null;
  }
  return null;
}

function isVisuallyHidden(style: CSSStyleDeclaration) {
  return (
    style.clipPath === "inset(50%)" || style.getPropertyValue("clip") === "rect(0px, 0px, 0px, 0px)"
  );
}

export function isElementOverflowing(el: HTMLElement): boolean {
  const rootStyle = getComputedStyle(el);
  if (isVisuallyHidden(rootStyle)) return false;
  if (el.scrollWidth > el.clientWidth + 1) return true;
  if (
    (rootStyle.overflowY === "hidden" || rootStyle.overflowY === "clip") &&
    el.scrollHeight > el.clientHeight + 1
  ) {
    return true;
  }
  if (el.children.length === 0) return false;
  const stack: Element[] = Array.from(el.children);
  while (stack.length > 0) {
    const node = stack.pop();
    if (!(node instanceof HTMLElement)) continue;
    if (node.hasAttribute("data-tooltip")) continue;
    if (node.getAttribute("aria-hidden") === "true") continue;
    if (
      node.hasAttribute("data-tooltip-collapsible") &&
      getComputedStyle(node).display === "none"
    ) {
      return true;
    }
    if (node.offsetWidth > 0 || node.offsetHeight > 0) {
      const style = getComputedStyle(node);
      if (isVisuallyHidden(style)) continue;
      if (
        (style.textOverflow === "ellipsis" ||
          style.overflowX === "hidden" ||
          style.overflowX === "clip") &&
        node.scrollWidth > node.clientWidth + 1
      ) {
        return true;
      }
      if (
        (style.overflowY === "hidden" || style.overflowY === "clip") &&
        node.scrollHeight > node.clientHeight + 1
      ) {
        return true;
      }
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) stack.push(child);
    }
  }
  return false;
}

const OPEN_POPUP_TRIGGER = '[aria-haspopup][aria-expanded="true"]';

const isEligible = (el: HTMLElement): boolean => {
  if (el.closest(OPEN_POPUP_TRIGGER)) return false;
  if (dynamicResolvers.has(el)) return resolveTooltipContent(el) !== null;
  const content = readTooltipContent(el);
  if (!content) return false;
  return !content.overflowOnly || isElementOverflowing(el);
};

export function findTooltipTarget(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  let current = node.closest<HTMLElement>(TOOLTIP_TARGET_SELECTOR);
  while (current) {
    if (!current.closest(OPEN_POPUP_TRIGGER)) {
      if (dynamicResolvers.has(current) || readTooltipContent(current)) return current;
    }
    current = current.parentElement?.closest<HTMLElement>(TOOLTIP_TARGET_SELECTOR) ?? null;
  }
  return null;
}

const TOOLTIP_CONTROL = "button,a[href],[role='button']";

export function tooltipFocusRef(enabled: () => boolean) {
  let target: HTMLElement;
  createEffect(enabled, (active) => {
    if (!active) return undefined;
    const el = target;
    if (el.closest(TOOLTIP_CONTROL)) {
      el.dataset.tooltipFocus = "parent";
      return () => el.removeAttribute("data-tooltip-focus");
    }
    el.tabIndex = 0;
    return () => el.removeAttribute("tabindex");
  });
  return (el: HTMLElement) => {
    target = el;
  };
}

export function findFocusTooltipTarget(focused: EventTarget | null): HTMLElement | null {
  if (!(focused instanceof HTMLElement)) return null;
  if (isEligible(focused)) return focused;
  if (focused.matches(OPEN_POPUP_TRIGGER) || !focused.matches(TOOLTIP_CONTROL)) return null;
  for (const label of focused.querySelectorAll<HTMLElement>(
    '[data-tooltip][data-tooltip-overflow="true"], [data-tooltip-focus="parent"]',
  )) {
    if (isEligible(label)) return label;
  }
  return null;
}

export function placeTooltip(
  anchor: TooltipAnchor,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  inset = TOOLTIP_INSET,
  gap = TOOLTIP_GAP,
): TooltipPlacement {
  const maxLeft = Math.max(inset, viewport.width - size.width - inset);
  const maxTop = Math.max(inset, viewport.height - size.height - inset);
  const centerX = anchor.left + anchor.width / 2;
  const above = anchor.top - gap - size.height;
  const below = anchor.bottom + gap;
  const fitsAbove = above >= inset;
  const fitsBelow = below + size.height <= viewport.height - inset;
  const roomierAbove = anchor.top - inset >= viewport.height - inset - anchor.bottom;
  const side = fitsAbove || (!fitsBelow && roomierAbove) ? "top" : "bottom";
  const left = Math.round(clamp(centerX - size.width / 2, inset, maxLeft));
  return {
    left,
    top: Math.round(clamp(side === "top" ? above : below, inset, maxTop)),
    side,
    originX: Math.round(clamp(centerX - left, 0, size.width)),
    originY: side === "top" ? size.height : 0,
  };
}

export function shouldGlideTooltip(
  prevAnchor: TooltipAnchor | null,
  nextAnchor: TooltipAnchor,
  state: { warm: boolean; finePointer: boolean; reducedMotion: boolean },
): boolean {
  if (!prevAnchor || !state.warm || !state.finePointer || state.reducedMotion) return false;
  const dx = nextAnchor.left + nextAnchor.width / 2 - (prevAnchor.left + prevAnchor.width / 2);
  const dy = nextAnchor.top + nextAnchor.height / 2 - (prevAnchor.top + prevAnchor.height / 2);
  return Math.hypot(dx, dy) <= TOOLTIP_GLIDE_MAX_DIST_PX;
}

interface MorphTarget {
  animate?: (frames: PropertyIndexedKeyframes, options: KeyframeAnimationOptions) => Animation;
}

interface TooltipMorphInput {
  lines: MorphTarget;
  textChanged: boolean;
}

export function createTooltipMorph() {
  const running = new Set<Animation>();

  const cancel = () => {
    for (const animation of running) animation.cancel();
    running.clear();
  };

  const play = ({ lines, textChanged }: TooltipMorphInput) => {
    cancel();
    if (!textChanged || typeof lines.animate !== "function") return;
    const animation = lines.animate(
      { opacity: [0, 1] },
      { duration: TOOLTIP_TEXT_FADE_MS, easing: TOOLTIP_GLIDE_EASE },
    );
    running.add(animation);
    animation.addEventListener("finish", () => running.delete(animation), { once: true });
  };

  return { play, cancel, active: () => running.size > 0 };
}

export function addDescribedBy(target: Element, id: string): () => void {
  const el =
    target.getAttribute("data-tooltip-focus") === "parent"
      ? (target.closest(TOOLTIP_CONTROL) ?? target)
      : target;
  const prev = el.getAttribute("aria-describedby");
  const tokens = prev ? prev.split(/\s+/).filter(Boolean) : [];
  if (!tokens.includes(id)) {
    el.setAttribute("aria-describedby", [...tokens, id].join(" "));
  }
  return () => {
    const current = el.getAttribute("aria-describedby");
    if (!current) return;
    const remaining = current.split(/\s+/).filter((token) => token && token !== id);
    if (remaining.length > 0) el.setAttribute("aria-describedby", remaining.join(" "));
    else el.removeAttribute("aria-describedby");
  };
}

interface TooltipIntentOptions<T> extends Pick<
  PreviewIntentOptions<T>,
  "close" | "stillFocused" | "setTimer" | "clearTimer" | "now"
> {
  open: (target: T, instant: boolean) => boolean;
  stillHovered?: (target: T) => boolean;
  isPointInBubble?: (target: T, point: PointerPoint) => boolean;
  allowWarm?: (target: T) => boolean;
  channel?: HoverChannel;
}

const tooltipEscapes = new WeakSet<Event>();

export function claimTooltipEscape(e: Event): void {
  tooltipEscapes.add(e);
  e.preventDefault();
}

export function closedTooltip(e: Event): boolean {
  return tooltipEscapes.has(e);
}

const dismissListeners = new Set<() => void>();

export function onTooltipDismiss(listener: () => void): () => void {
  dismissListeners.add(listener);
  return () => {
    dismissListeners.delete(listener);
  };
}

export function dismissActiveTooltips(): void {
  for (const listener of dismissListeners) listener();
}

export function createTooltipIntent<T>(options: TooltipIntentOptions<T>): PreviewIntent<T> {
  return createPreviewIntent<T>({
    open: (target, instant) => options.open(target, instant),
    close: options.close,
    stillFocused: options.stillFocused,
    stillHovered: options.stillHovered,
    isPointInBubble: options.isPointInBubble,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
    now: options.now,
    hoverDelayMs: TOOLTIP_HOVER_DELAY_MS,
    warmMs: TOOLTIP_WARM_MS,
    focusDelayMs: TOOLTIP_FOCUS_DELAY_MS,
    focusInstant: false,
    allowWarm: options.allowWarm,
    channel: options.channel ?? SHARED_HOVER_CHANNEL,
  });
}
