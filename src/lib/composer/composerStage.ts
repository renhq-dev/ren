import { createMemo, createEffect, onCleanup, onSettled, untrack } from "solid-js";
import { observeSize } from "../motion/observeSize";
import { addFlightPart } from "../platform/keyboardFlight";
import {
  animateSpring,
  launchVelocity,
  REST_PX,
  SPRING_UI,
  type SpringAnimatable,
  type WaapiSpringHandle,
} from "../motion/spring";

const GHOST_FALLBACK_MS = 250;
const COMPOSER_SLOT_HEIGHT = 108;

export interface ComposerStageAnchor {
  top: number;
  lift: number;
}

interface StageRectBox {
  getBoundingClientRect(): { top: number; bottom: number };
  getClientRects(): { length: number };
}

function composerLift(room: number, dockHeight: number): number {
  const overflow = Math.max(0, dockHeight - COMPOSER_SLOT_HEIGHT);
  return Math.max(0, Math.round(room - overflow));
}

export function centeredComposerTravel(room: number, dockHeight: number, distance: number): number {
  const next = composerLift(room - distance * 0.53, dockHeight);
  return distance + next - composerLift(room, dockHeight);
}

export function composerStageAnchor(
  stageTop: number,
  stageBottom: number,
  slotTop: number,
  slotBottom: number,
  dockHeight: number,
): ComposerStageAnchor | null {
  if (
    !Number.isFinite(stageTop) ||
    !Number.isFinite(stageBottom) ||
    !Number.isFinite(slotTop) ||
    !Number.isFinite(slotBottom) ||
    !Number.isFinite(dockHeight)
  ) {
    return null;
  }
  const lift = composerLift(stageBottom - slotBottom, dockHeight);
  if (lift <= 0) return null;
  return { top: Math.round(slotTop - stageTop), lift };
}

export function measureComposerAnchor(
  stage: StageRectBox | undefined,
  slot: StageRectBox | undefined,
  dockHeight: number,
): ComposerStageAnchor | null {
  if (!stage || !slot || slot.getClientRects().length === 0) return null;
  const stageRect = stage.getBoundingClientRect();
  const slotRect = slot.getBoundingClientRect();
  return composerStageAnchor(
    stageRect.top,
    stageRect.bottom,
    slotRect.top,
    slotRect.bottom,
    dockHeight,
  );
}

export function glideDistance(
  launchTop: number | null,
  dockedTop: number | null,
  fallbackLift: number,
): number {
  if (
    launchTop !== null &&
    dockedTop !== null &&
    Number.isFinite(launchTop) &&
    Number.isFinite(dockedTop) &&
    dockedTop > launchTop
  ) {
    return Math.max(0, Math.round(dockedTop - launchTop));
  }
  return Math.max(0, Math.round(fallbackLift));
}

export function glidesToDock(from: number, to: number, launching: boolean): boolean {
  return launching && from > 0 && to === 0;
}

const px = (value: number) => Math.round(value * 100) / 100;

export function glideToDock(
  el: SpringAnimatable | undefined,
  from: number,
  options: { reducedMotion?: () => boolean; onRest?: () => void } = {},
): WaapiSpringHandle {
  return animateSpring({
    channels: [
      { from: -from, to: 0, velocity: launchVelocity(SPRING_UI, -from, 0), rest: REST_PX },
    ],
    layers: [{ el, pose: ([y = 0]) => ({ transform: `translate3d(0, ${px(y)}px, 0)` }) }],
    preset: SPRING_UI,
    reducedMotion: options.reducedMotion,
    onRest: options.onRest,
  });
}

export function ghostExit(source: HTMLElement, host: HTMLElement, className: string): () => void {
  const hostRect = host.getBoundingClientRect();
  const rect = source.getBoundingClientRect();
  const ghost = source.ownerDocument.importNode(source, true);
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("inert", "");
  ghost.classList.add(className);
  ghost.style.position = "absolute";
  ghost.style.left = `${rect.left - hostRect.left}px`;
  ghost.style.top = `${rect.top - hostRect.top}px`;
  ghost.style.width = `${rect.width}px`;
  ghost.style.margin = "0";
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    window.clearTimeout(timer);
    ghost.removeEventListener("animationend", onEnd);
    ghost.removeEventListener("animationcancel", onEnd);
    ghost.remove();
  };
  const onEnd = (e: Event) => {
    if (e.target === ghost) finish();
  };
  const timer = window.setTimeout(finish, GHOST_FALLBACK_MS);
  ghost.addEventListener("animationend", onEnd);
  ghost.addEventListener("animationcancel", onEnd);
  host.append(ghost);
  return finish;
}

let lingeringGhost: (() => void) | null = null;
let activeCanvasToken = 0;

export interface ComposerCanvasOptions {
  bottomInset: number;
  centered?: boolean | undefined;
  noHarnesses?: boolean;
  onLift?: ((lift: number) => void) | undefined;
  onAnchor?: (anchor: ComposerStageAnchor | null) => void;
  exitRef?: ((exit: (() => void) | null) => void) | undefined;
}

export function createComposerCanvas(props: ComposerCanvasOptions, ghostClass: string) {
  let canvasEl: HTMLDivElement | undefined;
  let innerEl: HTMLDivElement | undefined;
  let slotEl: HTMLDivElement | undefined;
  let belowEl: HTMLDivElement | undefined;
  const bottomInset = createMemo(() => props.bottomInset);
  const centered = createMemo(() => Boolean(props.centered) && !props.noHarnesses);
  const canvasToken = ++activeCanvasToken;
  let liftFrame = 0;

  const cancelLiftFrame = () => {
    if (!liftFrame) return;
    cancelAnimationFrame(liftFrame);
    liftFrame = 0;
  };

  const syncLiftNow = () => {
    cancelLiftFrame();
    const anchor = untrack(centered)
      ? measureComposerAnchor(canvasEl, slotEl, untrack(bottomInset))
      : null;
    props.onAnchor?.(anchor);
    props.onLift?.(anchor?.lift ?? 0);
  };

  const syncLift = () => {
    if (!untrack(centered) || liftFrame) return;
    liftFrame = requestAnimationFrame(() => {
      liftFrame = 0;
      syncLiftNow();
    });
  };

  const measure = () => {
    if (!untrack(centered)) return;
    if (canvasEl && slotEl) {
      canvasEl.scrollTop += Math.max(
        0,
        slotEl.getBoundingClientRect().bottom - canvasEl.getBoundingClientRect().bottom,
      );
    }
    syncLiftNow();
  };

  onCleanup(
    addFlightPart({
      order: -1,
      el: () => innerEl,
      y: () => innerEl?.getBoundingClientRect().bottom ?? null,
      centeredTravel: (distance) => {
        if (!centered() || !canvasEl || !slotEl) return distance;
        const room =
          canvasEl.getBoundingClientRect().bottom - slotEl.getBoundingClientRect().bottom;
        return centeredComposerTravel(room, bottomInset(), distance);
      },
      travel: (distance) => (centered() ? distance : distance * 0.47),
      settle: measure,
    }),
  );

  createEffect(
    () => [bottomInset(), centered()] as const,
    ([, isCentered]) => {
      if (isCentered) measure();
    },
  );

  createEffect(centered, (isCentered) => {
    if (!isCentered) {
      cancelLiftFrame();
      props.onAnchor?.(null);
      props.onLift?.(0);
      return undefined;
    }
    const elements = [canvasEl, innerEl, slotEl, belowEl].filter((el) => el !== undefined);
    const stop = observeSize(elements, measure, { immediate: false });
    untrack(measure);
    return stop;
  });

  onSettled(() => {
    lingeringGhost?.();
    lingeringGhost = null;
  });

  const exit = () => {
    const host = canvasEl?.parentElement;
    if (!centered() || !innerEl || !host) return;
    lingeringGhost?.();
    lingeringGhost = ghostExit(innerEl, host, ghostClass);
  };
  untrack(() => props.exitRef?.(exit));

  onCleanup(() => {
    cancelLiftFrame();
    props.exitRef?.(null);
    const clearAnchor = props.onAnchor;
    const clearLift = props.onLift;
    if (!clearAnchor && !clearLift) return;
    queueMicrotask(() => {
      if (activeCanvasToken !== canvasToken) return;
      clearAnchor?.(null);
      clearLift?.(0);
    });
  });

  return {
    syncLift,
    bottomInset,
    centered,
    canvasRef: (el: HTMLDivElement) => {
      canvasEl = el;
    },
    innerRef: (el: HTMLDivElement) => {
      innerEl = el;
    },
    slotRef: (el: HTMLDivElement) => {
      slotEl = el;
    },
    belowRef: (el: HTMLDivElement) => {
      belowEl = el;
    },
  };
}
