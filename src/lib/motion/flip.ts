import {
  animateSpring,
  springChannels,
  SPRING_UI,
  type SpringPreset,
  type SpringState,
  type WaapiSpringHandle,
} from "./spring";

export const FLIP_KEY = "data-flip-key";
export const FLIP_MIN_PX = 0.5;

export interface FlipRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FlipOptions {
  attribute?: string;
  preset?: SpringPreset;
  reducedMotion?: () => boolean;
  onRest?: () => void;
}

export interface FlipHandle {
  cancel(): void;
  isActive(): boolean;
}

interface FlipController {
  capture(container: HTMLElement | undefined): boolean;
  commit(container: HTMLElement | undefined): boolean;
  run<T>(container: HTMLElement | undefined, mutate: () => T): T;
  cancel(): void;
  clearPending(): void;
  isActive(): boolean;
  isCapturing(): boolean;
}

interface Flight {
  motion: WaapiSpringHandle;
  owner: Controller;
}

interface Controller {
  elements: Set<HTMLElement>;
}

const flights = new WeakMap<HTMLElement, Flight>();
const controllers = new WeakMap<HTMLElement, Controller>();

const keyed = (container: HTMLElement, attribute: string) => [
  ...container.querySelectorAll<HTMLElement>(`[${attribute}]`),
];

const round = (n: number) => Math.round(n * 1000) / 1000;

const REST: SpringState = { value: [0, 0], velocity: [0, 0] };

function offsetPose(base: string): (values: readonly number[]) => Keyframe {
  return ([x = 0, y = 0]) => {
    const translate = `translate3d(${round(x)}px, ${round(y)}px, 0)`;
    return { transform: base && base !== "none" ? `${translate} ${base}` : translate };
  };
}

function land(el: HTMLElement): void {
  flights.get(el)?.motion.stop();
  flights.delete(el);
}

export function captureRects(container: HTMLElement, attribute = FLIP_KEY): Map<string, FlipRect> {
  const rects = new Map<string, FlipRect>();
  for (const el of keyed(container, attribute)) {
    const key = el.getAttribute(attribute);
    if (!key) continue;
    const { left, top, width, height } = el.getBoundingClientRect();
    if (width === 0 && height === 0) continue;
    rects.set(key, { left, top, width, height });
  }
  return rects;
}

export function rowLeavesScrollport(scrollport: HTMLElement, row: HTMLElement): boolean {
  const box = scrollport.getBoundingClientRect();
  if (box.height === 0) return false;
  const rect = row.getBoundingClientRect();
  if (rect.height === 0) return false;
  const offset = flights.get(row)?.motion.state().value[1] ?? 0;
  const top = rect.top - offset;
  const bottom = rect.bottom - offset;
  return top < box.top || bottom > box.bottom;
}

export function playFlip(
  container: HTMLElement,
  before: ReadonlyMap<string, FlipRect>,
  options: FlipOptions = {},
): FlipHandle {
  const attribute = options.attribute ?? FLIP_KEY;
  const preset = options.preset ?? SPRING_UI;
  const measured = keyed(container, attribute).map((el) => ({
    el,
    from: before.get(el.getAttribute(attribute) ?? ""),
    rect: el.getBoundingClientRect(),
    live: flights.get(el)?.motion.state(),
  }));

  const elements = new Set<HTMLElement>();
  const controller: Controller = { elements };
  const previous = controllers.get(container);
  const arrive = (el: HTMLElement) => {
    if (flights.get(el)?.owner !== controller) return;
    flights.delete(el);
    elements.delete(el);
    if (elements.size === 0) options.onRest?.();
  };

  const moves = measured.flatMap(({ el, from, rect, live }) => {
    if (!from) return [];
    const offset = live ?? REST;
    const dx = from.left - (rect.left - (offset.value[0] ?? 0));
    const dy = from.top - (rect.top - (offset.value[1] ?? 0));
    if (!live && Math.abs(dx) < FLIP_MIN_PX && Math.abs(dy) < FLIP_MIN_PX) return [];
    return [{ el, state: { value: [dx, dy], velocity: offset.velocity } }];
  });

  for (const { el } of moves) {
    const flight = flights.get(el);
    flight?.owner.elements.delete(el);
    land(el);
  }
  if (previous) {
    for (const el of previous.elements) land(el);
    previous.elements.clear();
  }
  controllers.set(container, controller);

  for (const { el, state } of moves) {
    const motion = animateSpring({
      channels: springChannels(state, [0, 0]),
      layers: [{ el, pose: offsetPose(el.style.transform) }],
      preset,
      reducedMotion: options.reducedMotion,
      onRest: () => arrive(el),
    });
    if (!motion.isRunning()) continue;
    elements.add(el);
    flights.set(el, { motion, owner: controller });
  }
  if (moves.length > 0 && elements.size === 0) options.onRest?.();

  return {
    cancel() {
      for (const el of elements) {
        if (flights.get(el)?.owner === controller) land(el);
      }
      elements.clear();
    },
    isActive: () => elements.size > 0,
  };
}

export function createFlipController(options: FlipOptions = {}): FlipController {
  let pending: Map<string, FlipRect> | null = null;
  let handle: FlipHandle | undefined;
  let capturing = false;

  const capture = (container: HTMLElement | undefined): boolean => {
    if (!container) {
      pending = null;
      return false;
    }
    const rects = captureRects(container, options.attribute);
    pending = rects.size > 0 ? rects : null;
    return pending !== null;
  };

  const commit = (container: HTMLElement | undefined): boolean => {
    const before = pending;
    pending = null;
    if (!before || !container) return false;
    handle = playFlip(container, before, options);
    return handle.isActive();
  };

  return {
    capture,
    commit,
    run<T>(container: HTMLElement | undefined, mutate: () => T): T {
      if (capturing) return mutate();
      capturing = true;
      const armed = capture(container);
      try {
        const result = mutate();
        if (armed) commit(container);
        return result;
      } finally {
        capturing = false;
        pending = null;
      }
    },
    cancel() {
      pending = null;
      handle?.cancel();
      handle = undefined;
    },
    clearPending() {
      pending = null;
    },
    isActive: () => Boolean(handle?.isActive()),
    isCapturing: () => capturing,
  };
}
