export const ARRIVAL_AFTER_MS = 280;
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

export function threadArrivalFrames(): Keyframe[] {
  return [{ transform: `translate3d(0, ${ARRIVAL_RISE_PX}px, 0)` }, { transform: "none" }];
}

interface ArrivalTarget {
  animate?: (frames: Keyframe[], options: KeyframeAnimationOptions) => Animation;
}

export function createThreadArrival() {
  let running: Animation | null = null;

  const cancel = () => {
    const animation = running;
    running = null;
    animation?.cancel();
  };

  const play = (el: ArrivalTarget, reduced: boolean) => {
    cancel();
    if (reduced || typeof el.animate !== "function") return;
    const animation = el.animate(threadArrivalFrames(), {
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
