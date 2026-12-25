import { FLIP_KEY, FLIP_MIN_PX, type FlipRect } from "../motion/flip";
import type { QueueExit } from "./queueRows";
import { prefersReducedMotion } from "../platform/media";
import {
  animateSpring,
  REST_PX,
  REST_UNIT,
  SPRING_UI,
  type SpringLayer,
  type SpringPreset,
  type WaapiSpringHandle,
} from "../motion/spring";

interface CardPose {
  readonly y: number;
  readonly scale: number;
  readonly alpha: number;
}

export const PEEK_POSES: Readonly<Record<0 | 1 | 2, CardPose>> = {
  0: { y: 0, scale: 1, alpha: 1 },
  1: { y: -6, scale: 0.96, alpha: 0.65 },
  2: { y: -12, scale: 0.92, alpha: 0.38 },
};

const EXIT_TARGETS: Readonly<Record<QueueExit, CardPose>> = {
  launch: { y: -18, scale: 0.985, alpha: 0 },
  withdraw: { y: 16, scale: 0.97, alpha: 0 },
  remove: { y: 0, scale: 0.95, alpha: 0 },
};

const ENTER_FROM: CardPose = { y: 12, scale: 0.97, alpha: 0 };
const ALPHA_REST = { restDelta: 0.02, restSpeed: 0.35 } as const;

interface CardSnapshot {
  id: string;
  el: HTMLElement;
  rect: FlipRect;
  centerX: number;
  centerY: number;
  unscaledWidth: number;
  unscaledHeight: number;
  pose: CardPose;
  inViewport: boolean;
}

interface PendingCapture {
  zoneRect: FlipRect;
  cards: Map<string, CardSnapshot>;
}

interface LiveFlight {
  el: HTMLElement;
  motion: WaapiSpringHandle;
  rest: CardPose;
}

interface GhostFlight {
  el: HTMLElement;
  baseLeft: number;
  baseTop: number;
  motion: WaapiSpringHandle;
}

interface QueueDeckMotionOptions {
  preset?: SpringPreset;
  reducedMotion?: () => boolean;
  onGhostsChange?: (count: number) => void;
  onRest?: () => void;
}

interface QueueDeckCommitParams {
  zoneEl: HTMLElement | undefined;
  listEl: HTMLElement | undefined;
  ghostLayerEl: HTMLElement | undefined;
  enteredIds: ReadonlySet<string>;
  exited: readonly { id: string; exit: QueueExit }[];
  animateEnter: boolean;
  fanOutFromDeck: boolean;
  ghostClass: string;
}

interface QueueDeckMotion {
  capture(
    zoneEl: HTMLElement | undefined,
    listEl: HTMLElement | undefined,
    clipped?: boolean,
  ): boolean;
  hasCapturedCard(id: string): boolean;
  commit(params: QueueDeckCommitParams): void;
  cancelLive(): void;
  reset(): void;
  isRunning(): boolean;
  liveCount(): number;
  ghostCount(): number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

function readPeekDepth(el: HTMLElement): 0 | 1 | 2 {
  const raw = el.getAttribute("data-peek");
  if (raw === "1") return 1;
  if (raw === "2") return 2;
  return 0;
}

function readRect(el: HTMLElement): FlipRect {
  const { left, top, width, height } = el.getBoundingClientRect();
  return { left, top, width, height };
}

function poseOf(values: readonly number[]): CardPose {
  return { y: values[0] ?? 0, scale: values[1] ?? 1, alpha: values[2] ?? 1 };
}

const transformPose = ([y = 0, scale = 1]: readonly number[]): Keyframe => ({
  transform: `translate3d(0, ${round(y)}px, 0) scale(${round(scale)})`,
});

const opacityPose = ([, , alpha = 1]: readonly number[]): Keyframe => ({
  opacity: String(round(Math.max(0, Math.min(1, alpha)))),
});

function cardLayers(el: HTMLElement): SpringLayer[] {
  const layers: SpringLayer[] = [{ el, pose: transformPose }];
  for (const child of el.children) {
    layers.push({ el: child, pose: opacityPose });
  }
  layers.push({ el, pseudoElement: "::before", pose: opacityPose });
  layers.push({ el, pseudoElement: "::after", pose: opacityPose });
  return layers;
}

function keyedCards(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(`[${FLIP_KEY}]`)];
}

export function createQueueDeckMotion(options: QueueDeckMotionOptions = {}): QueueDeckMotion {
  const preset = options.preset ?? SPRING_UI;
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion;
  const liveFlights = new Map<HTMLElement, LiveFlight>();
  const ghosts = new Map<HTMLElement, GhostFlight>();
  let pending: PendingCapture | null = null;
  let lastReportedGhosts = 0;

  const notifyGhosts = () => {
    const next = ghosts.size;
    if (next === lastReportedGhosts) return;
    lastReportedGhosts = next;
    options.onGhostsChange?.(next);
  };

  const checkRest = () => {
    if (liveFlights.size === 0 && ghosts.size === 0) options.onRest?.();
  };

  const cancelLive = () => {
    for (const flight of liveFlights.values()) flight.motion.stop();
    liveFlights.clear();
  };

  const clearGhosts = () => {
    for (const ghost of ghosts.values()) {
      ghost.motion.stop();
      ghost.el.remove();
    }
    ghosts.clear();
    notifyGhosts();
  };

  const reset = () => {
    pending = null;
    cancelLive();
    clearGhosts();
  };

  const capture = (
    zoneEl: HTMLElement | undefined,
    listEl: HTMLElement | undefined,
    clipped = false,
  ): boolean => {
    if (!zoneEl || !listEl || reducedMotion()) {
      pending = null;
      return false;
    }
    const zoneRect = readRect(zoneEl);
    const clipRect = clipped ? readRect(listEl) : null;
    const cards = new Map<string, CardSnapshot>();
    for (const el of keyedCards(listEl)) {
      const id = el.getAttribute(FLIP_KEY);
      if (!id) continue;
      const rect = readRect(el);
      if (rect.width === 0 && rect.height === 0) continue;
      const flight = liveFlights.get(el);
      const pose = flight ? poseOf(flight.motion.state().value) : PEEK_POSES[readPeekDepth(el)];
      const unscaledWidth =
        el.offsetWidth || (pose.scale > 0 ? rect.width / pose.scale : rect.width);
      const unscaledHeight =
        el.offsetHeight || (pose.scale > 0 ? rect.height / pose.scale : rect.height);
      const inViewport =
        !clipRect ||
        clipRect.height === 0 ||
        (rect.top + rect.height > clipRect.top && rect.top < clipRect.top + clipRect.height);
      cards.set(id, {
        id,
        el,
        rect,
        centerX: rect.left + rect.width / 2,
        centerY: rect.top + rect.height / 2,
        unscaledWidth,
        unscaledHeight,
        pose,
        inViewport,
      });
    }
    pending = { zoneRect, cards };
    return cards.size > 0;
  };

  const commit = ({
    zoneEl,
    listEl,
    ghostLayerEl,
    enteredIds,
    exited,
    animateEnter,
    fanOutFromDeck,
    ghostClass,
  }: QueueDeckCommitParams): void => {
    const before = pending;
    pending = null;

    if (!zoneEl || reducedMotion()) {
      reset();
      return;
    }

    const afterZoneRect = readRect(zoneEl);

    if (before && ghosts.size > 0) {
      const dzTop = afterZoneRect.top - before.zoneRect.top;
      const dzLeft = afterZoneRect.left - before.zoneRect.left;
      if (dzTop !== 0 || dzLeft !== 0) {
        for (const ghost of ghosts.values()) {
          ghost.baseTop -= dzTop;
          ghost.baseLeft -= dzLeft;
          ghost.el.style.top = `${round(ghost.baseTop)}px`;
          ghost.el.style.left = `${round(ghost.baseLeft)}px`;
        }
      }
    }

    if (before && ghostLayerEl && exited.length > 0) {
      for (const { id, exit } of exited) {
        const snap = before.cards.get(id);
        if (!snap?.inViewport) continue;
        const clone = snap.el.cloneNode(true) as HTMLElement;
        clone.removeAttribute(FLIP_KEY);
        clone.removeAttribute("data-peek");
        clone.removeAttribute("data-front");
        clone.setAttribute("aria-hidden", "true");
        clone.inert = true;
        clone.classList.add(ghostClass);
        clone.style.removeProperty("--go");
        clone.style.removeProperty("--gx");
        clone.style.removeProperty("--gy");
        clone.style.removeProperty("z-index");
        for (const child of clone.children) {
          const style = (child as { style?: CSSStyleDeclaration }).style;
          style?.removeProperty("--go");
          style?.removeProperty("--gx");
          style?.removeProperty("--gy");
        }
        const baseLeft = snap.centerX - snap.unscaledWidth / 2 - afterZoneRect.left;
        const baseTop = snap.centerY - snap.unscaledHeight / 2 - afterZoneRect.top;
        clone.style.left = `${round(baseLeft)}px`;
        clone.style.top = `${round(baseTop)}px`;
        clone.style.width = `${round(snap.unscaledWidth)}px`;
        clone.style.height = `${round(snap.unscaledHeight)}px`;
        ghostLayerEl.appendChild(clone);

        const target = EXIT_TARGETS[exit];
        const motion = animateSpring({
          channels: [
            { from: 0, to: target.y, rest: REST_PX },
            { from: snap.pose.scale, to: target.scale, rest: REST_UNIT },
            { from: snap.pose.alpha, to: target.alpha, rest: ALPHA_REST },
          ],
          layers: cardLayers(clone),
          preset,
          reducedMotion,
          onRest: () => {
            clone.remove();
            if (!ghosts.delete(clone)) return;
            notifyGhosts();
            checkRest();
          },
        });
        if (motion.isRunning()) ghosts.set(clone, { el: clone, baseLeft, baseTop, motion });
      }
      notifyGhosts();
    }

    const currentEls = listEl ? keyedCards(listEl) : [];
    const currentSet = new Set(currentEls);
    for (const [el, flight] of liveFlights) {
      if (!currentSet.has(el)) {
        flight.motion.stop();
        liveFlights.delete(el);
      }
    }

    const measured = currentEls.map((el) => {
      const id = el.getAttribute(FLIP_KEY) ?? "";
      const depth = readPeekDepth(el);
      const rest = PEEK_POSES[depth];
      const rect = readRect(el);
      const prevFlight = liveFlights.get(el);
      const prevState = prevFlight?.motion.state();
      return { id, el, depth, rest, rect, prevFlight, prevState };
    });

    let deckCenterY: number | null = null;
    if (fanOutFromDeck && before && before.cards.size > 0) {
      deckCenterY = before.cards.values().next().value?.centerY ?? null;
    }

    for (const { id, el, depth, rest, rect, prevFlight, prevState } of measured) {
      if (rect.width === 0 && rect.height === 0) continue;
      const afterCenterY = rect.top + rect.height / 2;
      const layoutCenterY = prevState
        ? afterCenterY - (prevState.value[0] ?? 0)
        : afterCenterY - rest.y;
      const snap = before?.cards.get(id);

      let startPose: CardPose | null = null;
      if (snap) {
        const startY = snap.centerY - layoutCenterY;
        const startScale = snap.pose.scale;
        const startAlpha = snap.pose.alpha;
        const moved =
          Math.abs(startY - rest.y) >= FLIP_MIN_PX ||
          Math.abs(startScale - rest.scale) >= 0.002 ||
          Math.abs(startAlpha - rest.alpha) >= 0.01;
        if (moved || prevFlight) {
          startPose = { y: startY, scale: startScale, alpha: startAlpha };
        }
      } else if (fanOutFromDeck && deckCenterY !== null) {
        startPose = { y: deckCenterY - layoutCenterY, scale: 0.92, alpha: 0 };
      } else if (animateEnter && enteredIds.has(id)) {
        startPose =
          depth === 0
            ? ENTER_FROM
            : { y: rest.y + 8, scale: Math.max(0.88, rest.scale - 0.03), alpha: 0 };
      }

      if (!startPose) continue;

      const prevVelocity = prevState?.velocity ?? [0, 0, 0];
      if (prevFlight) {
        prevFlight.motion.stop();
        liveFlights.delete(el);
      }

      const motion = animateSpring({
        channels: [
          { from: startPose.y, to: rest.y, velocity: prevVelocity[0], rest: REST_PX },
          { from: startPose.scale, to: rest.scale, velocity: prevVelocity[1], rest: REST_UNIT },
          { from: startPose.alpha, to: rest.alpha, velocity: prevVelocity[2], rest: ALPHA_REST },
        ],
        layers: cardLayers(el),
        preset,
        reducedMotion,
        onRest: () => {
          if (liveFlights.delete(el)) checkRest();
        },
      });
      if (motion.isRunning()) liveFlights.set(el, { el, motion, rest });
    }
  };

  return {
    capture,
    hasCapturedCard: (id) => Boolean(pending?.cards.get(id)?.inViewport),
    commit,
    cancelLive,
    reset,
    isRunning: () => liveFlights.size > 0 || ghosts.size > 0,
    liveCount: () => liveFlights.size,
    ghostCount: () => ghosts.size,
  };
}
