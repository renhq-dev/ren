import { moveListIndex, type ListMove } from "./listNav";
import {
  createSpringSlot,
  springChannels,
  springPeak,
  SPRING_CONTROL,
  type SpringAnimatable,
  type SpringLayer,
  type SpringRest,
  type SpringState,
} from "../motion/spring";
import { prefersReducedMotion } from "../platform/media";

const REST_TAB: SpringRest = { restDelta: 0.5, restSpeed: 8 };

export type TabsRole = "tablist" | "radiogroup";

interface TabIndicatorClipBounds {
  containerWidth: number;
  insetY?: number | undefined;
  radius?: number | undefined;
}

interface TabIndicatorRect {
  x: number;
  width: number;
  clip?: TabIndicatorClipBounds | undefined;
}

export interface TabIndicatorPose {
  width: string;
  transform: string;
}

interface TabIndicatorOptions {
  variant: () => "underline" | "rail";
  write: (pose: TabIndicatorPose, ready: boolean) => void;
  writeFill?: ((transform: string) => void) | undefined;
  writeClip?: ((clipPath: string | null) => void) | undefined;
  target?: (() => SpringAnimatable | undefined) | undefined;
  fillTarget?: (() => SpringAnimatable | undefined) | undefined;
  clipTarget?: (() => SpringAnimatable | undefined) | undefined;
  reducedMotion?: (() => boolean) | undefined;
  onMotionChange?: ((running: boolean) => void) | undefined;
  onRest?: (() => void) | undefined;
}

const STEPS: Partial<Record<string, ListMove>> = { ArrowLeft: "previous", ArrowRight: "next" };
const RADIO_STEPS: Partial<Record<string, ListMove>> = {
  ...STEPS,
  ArrowUp: "previous",
  ArrowDown: "next",
};

const roundPx = (n: number) => Math.round(n * 100) / 100;
const translateX = (x: number) => `translate3d(${x}px, 0, 0)`;
const scaleTransform = (x: number, scale: number) => [translateX(x), `scaleX(${scale})`].join(" ");

export function isPointerTabActivation(
  event: Pick<MouseEvent, "detail"> & { pointerType?: string },
): boolean {
  return event.detail > 0 || Boolean(event.pointerType);
}

export function resolveTabKey(
  key: string,
  enabled: readonly boolean[],
  current: number,
  role: TabsRole = "tablist",
): number | null {
  const move =
    key === "Home"
      ? "first"
      : key === "End"
        ? "last"
        : (role === "radiogroup" ? RADIO_STEPS : STEPS)[key];
  if (!move) return null;
  const next = moveListIndex(enabled, current, move, true);
  return next < 0 ? null : next;
}

export function rovingIndex(enabled: readonly boolean[], current: number): number {
  if (enabled[current]) return current;
  return enabled.indexOf(true);
}

interface ListBox {
  left: number;
  width: number;
  layoutWidth: number;
  borderLeft: number;
  scrollLeft: number;
}

export function measureIndicator(
  tab: { left: number; width: number; layoutWidth: number },
  list: ListBox,
): { x: number; width: number } | null {
  if (tab.layoutWidth <= 0 || list.width <= 0 || list.layoutWidth <= 0) return null;
  const scale = list.width / list.layoutWidth;
  const center = tab.left + tab.width / 2;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    x: round(
      (center - list.left) / scale - tab.layoutWidth / 2 - list.borderLeft + list.scrollLeft,
    ),
    width: round(tab.layoutWidth),
  };
}

export const UNDERLINE_BASE_PX = 100;

export function indicatorPose(
  variant: "underline" | "rail",
  tab: { x: number; width: number },
): { width: string; transform: string } {
  const move = translateX(tab.x);
  if (variant === "rail") return { width: `${tab.width}px`, transform: move };
  const scale = Math.round((tab.width / UNDERLINE_BASE_PX) * 10000) / 10000;
  return { width: `${UNDERLINE_BASE_PX}px`, transform: `${move} scaleX(${scale})` };
}

export function indicatorClipPath(
  tab: { x: number; width: number },
  clip: TabIndicatorClipBounds,
): string {
  const left = Math.max(0, roundPx(tab.x));
  const right = Math.max(0, roundPx(clip.containerWidth - (tab.x + tab.width)));
  const insetY =
    clip.insetY !== undefined ? `${roundPx(Math.max(0, clip.insetY))}px` : "var(--rail-frame)";
  const radius =
    clip.radius !== undefined ? `${roundPx(Math.max(0, clip.radius))}px` : "var(--tab-r)";
  const args = [insetY, `${right}px`, insetY, `${left}px`, "round", radius].join(" ");
  return ["inset(", args, ")"].join("");
}

const sameClipBounds = (
  a: TabIndicatorClipBounds | undefined,
  b: TabIndicatorClipBounds | undefined,
) => a?.containerWidth === b?.containerWidth && a?.insetY === b?.insetY && a?.radius === b?.radius;

export function revealScrollLeft(
  view: { scrollLeft: number; clientWidth: number; scrollWidth: number },
  tab: { x: number; width: number },
  inset: number,
): number {
  const max = Math.max(0, view.scrollWidth - view.clientWidth);
  const start = tab.x - inset;
  const end = tab.x + tab.width + inset - view.clientWidth;
  const next = start < view.scrollLeft ? start : end > view.scrollLeft ? end : view.scrollLeft;
  return Math.min(max, Math.max(0, next));
}

export function createTabIndicator(options: TabIndicatorOptions) {
  const reduced = options.reducedMotion ?? prefersReducedMotion;
  let placed: TabIndicatorRect | null = null;
  let runningMotion = false;
  const motion = createSpringSlot();

  const setRunning = (next: boolean) => {
    if (next === runningMotion) return;
    runningMotion = next;
    options.onMotionChange?.(next);
  };

  const resting = (): SpringState => ({
    value: placed ? [placed.x, placed.width] : [0, 0],
    velocity: [0, 0],
  });

  const live = (): SpringState => motion.current()?.state() ?? resting();

  const halt = (): SpringState => motion.stop() ?? resting();

  const syncClip = (rect: TabIndicatorRect | null) => {
    if (!options.writeClip) return;
    if (options.variant() !== "rail" || !rect?.clip || rect.clip.containerWidth <= 0) {
      options.writeClip(null);
      return;
    }
    options.writeClip(indicatorClipPath(rect, rect.clip));
  };

  const snapTo = (next: TabIndicatorRect) => {
    halt();
    setRunning(false);
    placed = next;
    options.write(indicatorPose(options.variant(), next), true);
    options.writeFill?.("");
    syncClip(next);
  };

  const clear = () => {
    halt();
    setRunning(false);
    placed = null;
    options.write({ width: "", transform: "" }, false);
    options.writeFill?.("");
    syncClip(null);
  };

  return {
    place(next: TabIndicatorRect | null, animate: boolean) {
      if (!next) {
        clear();
        return;
      }
      if (!placed || !animate || reduced()) {
        snapTo(next);
        return;
      }
      if (
        placed.x === next.x &&
        placed.width === next.width &&
        sameClipBounds(placed.clip, next.clip) &&
        !motion.current()
      ) {
        return;
      }
      const from = halt();
      const variant = options.variant();
      placed = next;
      const channels = springChannels(from, [next.x, next.width], REST_TAB);
      if (channels.every((c) => Math.abs(c.from - c.to) <= 0.5 && c.velocity === 0)) {
        options.write(indicatorPose(variant, next), true);
        options.writeFill?.("");
        syncClip(next);
        setRunning(false);
        return;
      }
      const fromW = from.value[1] ?? next.width;
      const vw = from.velocity[1] ?? 0;
      const widthChanged = fromW !== next.width || vw !== 0;
      const fillEl = variant === "rail" ? options.fillTarget?.() : undefined;
      const spanW =
        variant === "rail" && fillEl && widthChanged
          ? roundPx(springPeak(SPRING_CONTROL, fromW, next.width, vw))
          : next.width;
      if (variant === "rail" && fillEl) {
        options.write({ width: `${spanW}px`, transform: translateX(next.x) }, true);
        options.writeFill?.(spanW > next.width ? translateX(roundPx(next.width - spanW)) : "");
      } else {
        options.write(indicatorPose(variant, next), true);
        options.writeFill?.("");
      }
      syncClip(next);
      const layers: SpringLayer[] = [];
      if (variant === "rail" && fillEl) {
        layers.push({
          el: options.target?.(),
          pose: ([x = 0]) => ({ transform: translateX(roundPx(x)) }),
        });
        if (widthChanged) {
          layers.push({
            el: fillEl,
            pose: ([, width = 0]) => ({
              transform: translateX(roundPx(Math.max(0, width) - spanW)),
            }),
          });
        }
      } else if (variant === "rail") {
        const targetWidth = next.width || 1;
        layers.push({
          el: options.target?.(),
          pose: ([x = 0, width = targetWidth]) => {
            const pos = roundPx(x);
            if (!widthChanged) return { transform: translateX(pos) };
            const scale = Math.round((Math.max(0, width) / targetWidth) * 10000) / 10000;
            return { transform: scaleTransform(pos, scale) };
          },
        });
      } else {
        layers.push({
          el: options.target?.(),
          pose: ([x = 0, width = 0]) => ({
            transform: indicatorPose("underline", {
              x: roundPx(x),
              width: Math.max(0, roundPx(width)),
            }).transform,
          }),
        });
      }
      const clipBounds = variant === "rail" ? next.clip : undefined;
      const clipEl =
        clipBounds && clipBounds.containerWidth > 0 ? options.clipTarget?.() : undefined;
      if (clipEl && clipBounds) {
        layers.push({
          el: clipEl,
          pose: ([x = 0, width = 0]) => ({
            clipPath: indicatorClipPath(
              { x: roundPx(x), width: Math.max(0, roundPx(width)) },
              clipBounds,
            ),
          }),
        });
      }
      const handle = motion.play({
        channels,
        layers,
        preset: SPRING_CONTROL,
        reducedMotion: reduced,
        onRest: () => {
          if (variant === "rail" && fillEl && spanW !== next.width) {
            options.write(indicatorPose("rail", next), true);
            options.writeFill?.("");
          }
          setRunning(false);
          options.onRest?.();
        },
      });
      setRunning(handle.isRunning());
    },
    resize(next: TabIndicatorRect | null) {
      if (!next) {
        clear();
        return;
      }
      if (
        placed &&
        placed.x === next.x &&
        placed.width === next.width &&
        sameClipBounds(placed.clip, next.clip)
      ) {
        return;
      }
      snapTo(next);
    },
    stop: () => {
      halt();
      setRunning(false);
    },
    isRunning: () => Boolean(motion.current()),
    current: (): TabIndicatorRect | null => {
      if (!placed) return null;
      const [x = 0, width = 0] = live().value;
      return { x: roundPx(x), width: Math.max(0, roundPx(width)) };
    },
  };
}
