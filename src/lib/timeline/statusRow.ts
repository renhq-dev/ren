import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import {
  createSpringSlot,
  REST_PX,
  REST_UNIT,
  SPRING_UI,
  type SpringAnimatable,
} from "../motion/spring";

const STATUS_LABEL_OUT_MS = 150;
export const STATUS_TIMER_EXIT_MS = 150;
export const REPLY_HANDOFF_MS = 320;
export const REPLY_SETTLE_MS = 2500;
const STATUS_LABEL_OUT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";

export const SHIMMER_PERIOD_MS = 1600;

export function shimmerPhaseDelay(nowMs = performance.now()): string {
  return `-${Math.round(nowMs % SHIMMER_PERIOD_MS)}ms`;
}

export function createShimmerDelay(active: () => boolean): () => string | undefined {
  const running = createMemo(active);
  return createMemo(() => (running() ? shimmerPhaseDelay() : undefined));
}

export function syncShimmerPhase(event: AnimationEvent & { currentTarget: HTMLElement }) {
  const el = event.currentTarget;
  const target = event.target as HTMLElement | null;
  if (!target || target.parentElement !== el || target.dataset?.shimmerWindow === undefined) return;
  const startTime = el
    .getAnimations({ subtree: true })
    .find(
      (anim) =>
        (anim as CSSAnimation).animationName === event.animationName &&
        (anim.effect as KeyframeEffect | null)?.target === target,
    )?.startTime;
  if (typeof startTime === "number") {
    el.style.setProperty("--shimmer-delay", shimmerPhaseDelay(startTime));
  }
}

const STATUS_LABEL_OUT_FRAMES: Keyframe[] = [
  { opacity: 1, transform: "translate3d(0, 0, 0)", filter: "blur(0px)" },
  { opacity: 0, transform: "translate3d(0, -3px, 0)", filter: "blur(1.4px)" },
];

export interface StatusAnimTarget {
  animate?: (frames: Keyframe[], options: KeyframeAnimationOptions) => Animation;
  getBoundingClientRect?: () => { width: number };
  style?: { width: string };
}

export interface StatusLabelMirror {
  currentEl?: StatusAnimTarget;
  exitingEl?: StatusAnimTarget;
}

interface StatusLabelPlayInput {
  trackEl: StatusAnimTarget;
  currentEl: StatusAnimTarget;
  exitingEl?: StatusAnimTarget | null;
  mirror?: StatusLabelMirror | null;
  fromWidth: number;
  toWidth: number;
  fromWidthVelocity?: number;
}

interface StatusWidthState {
  width: number;
  velocity: number;
}

export function createStatusLabelTransition(onClearExiting: () => void) {
  let gen = 0;
  let outAnims: Animation[] = [];
  const inMotion = createSpringSlot();
  const widthMotion = createSpringSlot();
  let lockedEls: StatusAnimTarget[] = [];

  const unlockWidth = () => {
    for (const el of lockedEls) if (el.style) el.style.width = "";
    lockedEls = [];
  };

  const captureWidth = (): StatusWidthState | null => {
    const live = widthMotion.current()?.state();
    return live ? { width: live.value[0], velocity: live.velocity[0] } : null;
  };

  const cancel = (): StatusWidthState | null => {
    const live = captureWidth();
    gen += 1;
    const prevOut = outAnims;
    outAnims = [];
    for (const anim of prevOut) anim.cancel();
    inMotion.stop();
    widthMotion.stop();
    unlockWidth();
    return live;
  };

  const play = (input: StatusLabelPlayInput) => {
    const live = cancel();
    const myGen = gen;
    const { trackEl, currentEl, exitingEl, mirror, toWidth } = input;
    const fromWidth = live ? live.width : input.fromWidth;
    const fromWidthVelocity = live ? live.velocity : (input.fromWidthVelocity ?? 0);

    if (exitingEl && typeof exitingEl.animate === "function") {
      const fadeOut = (el: StatusAnimTarget) =>
        el.animate!(STATUS_LABEL_OUT_FRAMES, {
          duration: STATUS_LABEL_OUT_MS,
          easing: STATUS_LABEL_OUT_EASE,
          fill: "forwards",
        });
      const anim = fadeOut(exitingEl);
      outAnims = [anim];
      if (typeof mirror?.exitingEl?.animate === "function")
        outAnims.push(fadeOut(mirror.exitingEl));
      const done = () => {
        if (gen !== myGen) return;
        outAnims = [];
        onClearExiting();
      };
      anim.addEventListener("finish", done, { once: true });
      anim.addEventListener("cancel", done, { once: true });
    } else {
      onClearExiting();
    }

    if (typeof currentEl.animate === "function") {
      const pose = ([p]: readonly number[]) => {
        const q = Math.max(0, Math.min(1, p));
        const y = (1 - p) * 4;
        const blur = (1 - q) * 1.6;
        return {
          opacity: q.toFixed(4),
          transform: `translate3d(0, ${y.toFixed(2)}px, 0)`,
          filter: `blur(${blur.toFixed(2)}px)`,
        };
      };
      const inEls =
        typeof mirror?.currentEl?.animate === "function"
          ? [currentEl, mirror.currentEl]
          : [currentEl];
      inMotion.play({
        channels: [{ from: 0, to: 1, velocity: 0, rest: REST_UNIT }],
        layers: inEls.map((el) => ({ el: el as unknown as SpringAnimatable, pose })),
        preset: SPRING_UI,
        reducedMotion: () => false,
      });
    }

    if (
      typeof trackEl.animate === "function" &&
      fromWidth > 0 &&
      toWidth > 0 &&
      (Math.abs(toWidth - fromWidth) >= 0.5 || Math.abs(fromWidthVelocity) >= 2)
    ) {
      if (toWidth > fromWidth) {
        for (const el of [currentEl, mirror?.currentEl]) {
          if (!el?.style) continue;
          el.style.width = `${toWidth}px`;
          lockedEls.push(el);
        }
      }
      widthMotion.play({
        channels: [{ from: fromWidth, to: toWidth, velocity: fromWidthVelocity, rest: REST_PX }],
        layers: [
          {
            el: trackEl as unknown as SpringAnimatable,
            pose: ([w]) => ({ width: `${Math.max(0, w).toFixed(2)}px` }),
          },
        ],
        preset: SPRING_UI,
        reducedMotion: () => false,
        onRest: unlockWidth,
      });
    }
  };

  return { play, cancel, captureWidth };
}

interface StatusLabelStateOptions {
  label: () => string | null;
  resetKey?: () => unknown;
  reducedMotion: () => boolean;
  elements: () => {
    trackEl: StatusAnimTarget | undefined;
    currentEl: StatusAnimTarget | undefined;
    exitingEl: StatusAnimTarget | undefined;
    mirror?: StatusLabelMirror | null;
  };
}

export function createStatusLabelState(options: StatusLabelStateOptions) {
  const initialLabel = untrack(options.label);
  const [displayed, setDisplayed] = createSignal<string | null>(initialLabel);
  const [exiting, setExiting] = createSignal<string | null>(null);

  let mounted = false;
  let prevLabel = initialLabel;
  let prevResetKey = untrack(() => options.resetKey?.());
  let pendingPlay: { fromWidth: number; fromWidthVelocity: number; gen: number } | null = null;
  let playSeq = 0;

  const transition = createStatusLabelTransition(() => setExiting(null));
  onCleanup(() => {
    pendingPlay = null;
    transition.cancel();
  });

  createEffect(() => {
    const next = options.label();
    const nextResetKey = options.resetKey?.();
    if (!mounted) {
      mounted = true;
      prevLabel = next;
      prevResetKey = nextResetKey;
      if (next !== untrack(displayed)) {
        setDisplayed(next);
      }
      return;
    }

    const resetChanged = nextResetKey !== prevResetKey;
    const prev = prevLabel;
    prevLabel = next;
    prevResetKey = nextResetKey;

    if (resetChanged || next === prev) {
      if (resetChanged) {
        pendingPlay = null;
        transition.cancel();
        batch(() => {
          setDisplayed(next);
          setExiting(null);
        });
      }
      return;
    }

    const { trackEl, currentEl } = options.elements();
    if (prev === null || next === null || options.reducedMotion() || !trackEl || !currentEl) {
      pendingPlay = null;
      transition.cancel();
      batch(() => {
        setDisplayed(next);
        setExiting(null);
      });
      return;
    }

    const live = transition.cancel();
    const fromWidth = live ? live.width : (trackEl.getBoundingClientRect?.().width ?? 0);
    const fromWidthVelocity = live ? live.velocity : 0;
    playSeq += 1;
    pendingPlay = { fromWidth, fromWidthVelocity, gen: playSeq };
    batch(() => {
      setDisplayed(next);
      setExiting(prev);
    });
  });

  createEffect(() => {
    const current = displayed();
    const out = exiting();
    const pending = pendingPlay;
    if (!pending || pending.gen !== playSeq) return;
    pendingPlay = null;
    const { trackEl, currentEl, exitingEl, mirror } = options.elements();
    if (current === null || out === null || !trackEl || !currentEl || !exitingEl) {
      setExiting(null);
      return;
    }
    const toWidth = trackEl.getBoundingClientRect?.().width ?? 0;
    transition.play({
      trackEl,
      currentEl,
      exitingEl,
      mirror,
      fromWidth: pending.fromWidth,
      fromWidthVelocity: pending.fromWidthVelocity,
      toWidth,
    });
  });

  return { displayed, exiting };
}
