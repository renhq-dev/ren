import { moveListIndex, type ListMove } from "./listNav";
import {
  createSpringSlot,
  springChannels,
  SPRING_CONTROL,
  type SpringAnimatable,
  type SpringRest,
  type SpringState,
} from "../motion/spring";
import { prefersReducedMotion } from "../platform/media";

const REST_TAB: SpringRest = { restDelta: 0.5, restSpeed: 8 };

export type TabsRole = "tablist" | "radiogroup";

interface TabIndicatorRect {
  x: number;
  width: number;
}

export interface TabIndicatorPose {
  width: string;
  transform: string;
}

interface TabIndicatorOptions {
  variant: () => "underline" | "rail";
  write: (pose: TabIndicatorPose, ready: boolean) => void;
  target?: () => SpringAnimatable | undefined;
  playbackRate?: () => number;
  reducedMotion?: () => boolean;
  onRest?: () => void;
}

interface TabIndicatorController {
  place: (next: TabIndicatorRect | null, animate: boolean) => void;
  resize: (next: TabIndicatorRect | null) => void;
  stop: () => void;
  isRunning: () => boolean;
  current: () => TabIndicatorRect | null;
}

const STEPS: Partial<Record<string, ListMove>> = { ArrowLeft: "previous", ArrowRight: "next" };
const RADIO_STEPS: Partial<Record<string, ListMove>> = {
  ...STEPS,
  ArrowUp: "previous",
  ArrowDown: "next",
};

const roundPx = (n: number) => Math.round(n * 100) / 100;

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
  const move = `translate3d(${tab.x}px, 0, 0)`;
  if (variant === "rail") return { width: `${tab.width}px`, transform: move };
  const scale = Math.round((tab.width / UNDERLINE_BASE_PX) * 10000) / 10000;
  return { width: `${UNDERLINE_BASE_PX}px`, transform: `${move} scaleX(${scale})` };
}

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

export function createTabIndicator(options: TabIndicatorOptions): TabIndicatorController {
  const reduced = options.reducedMotion ?? prefersReducedMotion;
  let placed: TabIndicatorRect | null = null;
  const motion = createSpringSlot();

  const resting = (): SpringState => ({
    value: placed ? [placed.x, placed.width] : [0, 0],
    velocity: [0, 0],
  });

  const live = (): SpringState => motion.current()?.state() ?? resting();

  const halt = (): SpringState => motion.stop() ?? resting();

  const keyframe = ([x, width]: readonly number[]): Keyframe => {
    const pose = indicatorPose(options.variant(), {
      x: roundPx(x),
      width: Math.max(0, roundPx(width)),
    });
    return options.variant() === "rail"
      ? { width: pose.width, transform: pose.transform }
      : { transform: pose.transform };
  };

  const snapTo = (next: TabIndicatorRect) => {
    halt();
    placed = next;
    options.write(indicatorPose(options.variant(), next), true);
  };

  const clear = () => {
    halt();
    placed = null;
    options.write({ width: "", transform: "" }, false);
  };

  return {
    place(next, animate) {
      if (!next) {
        clear();
        return;
      }
      if (!placed || !animate || reduced()) {
        snapTo(next);
        return;
      }
      if (placed.x === next.x && placed.width === next.width && !motion.current()) return;
      const from = halt();
      placed = next;
      options.write(indicatorPose(options.variant(), next), true);
      const channels = springChannels(from, [next.x, next.width], REST_TAB);
      if (channels.every((c) => Math.abs(c.from - c.to) <= 0.5 && c.velocity === 0)) return;
      motion.play({
        channels,
        layers: [{ el: options.target?.(), pose: keyframe }],
        preset: SPRING_CONTROL,
        playbackRate: options.playbackRate?.(),
        reducedMotion: reduced,
        onRest: options.onRest,
      });
    },
    resize(next) {
      if (!next) {
        clear();
        return;
      }
      if (placed && placed.x === next.x && placed.width === next.width) return;
      snapTo(next);
    },
    stop: () => {
      halt();
    },
    isRunning: () => Boolean(motion.current()),
    current: () => {
      if (!placed) return null;
      const [x, width] = live().value;
      return { x: roundPx(x), width: Math.max(0, roundPx(width)) };
    },
  };
}
