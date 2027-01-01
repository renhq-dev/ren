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
