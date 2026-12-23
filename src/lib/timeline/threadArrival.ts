export const ARRIVAL_AFTER_MS = 280;
export const ARRIVAL_DIMMED_OPACITY = 0.56;
export const ARRIVAL_MS = 190;
const ARRIVAL_RISE_PX = 4;
export const ARRIVAL_EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

export interface ThreadWait {
  since: number;
  left: boolean;
}

export function arrivesWithMotion(wait: ThreadWait | null, now: number): boolean {
  if (!wait) return false;
  return wait.left || now - wait.since > ARRIVAL_AFTER_MS;
}

export function threadArrivalStartOpacity(wait: ThreadWait | null): number {
  return wait?.left ? 0 : ARRIVAL_DIMMED_OPACITY;
}

export function resolveArrivalStartOpacity(
  fromOpacity: number,
  computedOpacity: number | null | undefined,
): number {
  if (fromOpacity <= 0) return 0;
  if (typeof computedOpacity !== "number" || !Number.isFinite(computedOpacity)) {
    return Math.max(ARRIVAL_DIMMED_OPACITY, Math.min(1, fromOpacity));
  }
  return Math.max(ARRIVAL_DIMMED_OPACITY, Math.min(1, computedOpacity));
}

export function threadArrivalFrames(reduced: boolean, fromOpacity = 0): Keyframe[] {
  if (reduced) return [{ opacity: fromOpacity }, { opacity: 1 }];
  return [
    { opacity: fromOpacity, transform: `translate3d(0, ${ARRIVAL_RISE_PX}px, 0)` },
    { opacity: 1, transform: "none" },
  ];
}

interface ArrivalTarget {
  animate: (frames: Keyframe[], options: KeyframeAnimationOptions) => Animation;
}

export function createThreadArrival() {
  let running: Animation | null = null;

  const cancel = () => {
    const animation = running;
    running = null;
    animation?.cancel();
  };

  const play = (el: ArrivalTarget, reduced: boolean, fromOpacity = 0) => {
    cancel();
    const animation = el.animate(threadArrivalFrames(reduced, fromOpacity), {
      duration: ARRIVAL_MS,
      easing: ARRIVAL_EASE,
    });
    running = animation;
    animation.addEventListener("finish", () => {
      if (running === animation) running = null;
    });
  };

  return { play, cancel };
}
