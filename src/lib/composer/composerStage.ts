import {
  animateSpring,
  launchVelocity,
  REST_PX,
  SPRING_UI,
  type SpringAnimatable,
  type WaapiSpringHandle,
} from "../motion/spring";

const GHOST_LINGER_MS = 400;

interface StageBox {
  getBoundingClientRect(): { bottom: number };
  getClientRects(): { length: number };
}

export function composerLift(stageBottom: number, slotBottom: number): number {
  if (!Number.isFinite(stageBottom) || !Number.isFinite(slotBottom)) return 0;
  return Math.max(0, Math.round(stageBottom - slotBottom));
}

export function measureComposerLift(
  stage: StageBox | undefined,
  slot: StageBox | undefined,
): number {
  if (!stage || !slot || slot.getClientRects().length === 0) return 0;
  return composerLift(stage.getBoundingClientRect().bottom, slot.getBoundingClientRect().bottom);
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
    layers: [{ el, pose: ([y]) => ({ transform: `translate3d(0, ${px(y)}px, 0)` }) }],
    preset: SPRING_UI,
    reducedMotion: options.reducedMotion,
    onRest: options.onRest,
  });
}

export function ghostExit(source: HTMLElement, host: HTMLElement, className: string): () => void {
  const hostRect = host.getBoundingClientRect();
  const rect = source.getBoundingClientRect();
  const ghost = source.cloneNode(true) as HTMLElement;
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("inert", "");
  ghost.classList.add(className);
  ghost.style.position = "absolute";
  ghost.style.left = `${rect.left - hostRect.left}px`;
  ghost.style.top = `${rect.top - hostRect.top}px`;
  ghost.style.width = `${rect.width}px`;
  ghost.style.margin = "0";
  const timer = window.setTimeout(() => ghost.remove(), GHOST_LINGER_MS);
  host.append(ghost);
  return () => {
    window.clearTimeout(timer);
    ghost.remove();
  };
}
