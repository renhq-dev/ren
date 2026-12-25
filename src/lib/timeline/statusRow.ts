import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import {
  createSpringSlot,
  REST_PX,
  REST_UNIT,
  SPRING_UI,
  type SpringAnimatable,
} from "../motion/spring";
import {
  ACTION_SWITCH_HOLD_MS,
  createDwellHold,
  createStatusHold,
  sameNullableWorkingStatus,
  sameStepsGroupHeader,
  type StepsGroupHeader,
  type WorkingStatus,
} from "./turnStatus";

const STATUS_LABEL_OUT_MS = 150;
export const STATUS_TIMER_EXIT_MS = 150;
export const REPLY_HANDOFF_MS = 320;
export const REPLY_SETTLE_MS = 2500;
const STATUS_LABEL_OUT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";
const EARLY_INTERRUPT_OPACITY = 0.35;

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
  if (!target || target.parentElement !== el || target.dataset.shimmerWindow === undefined) return;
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

const STATUS_LABEL_OUT_END: Keyframe = {
  opacity: 0,
  transform: "translate3d(0, -3px, 0)",
  filter: "blur(1.4px)",
};

const STATUS_LABEL_OUT_FRAMES: Keyframe[] = [
  { opacity: 1, transform: "translate3d(0, 0, 0)", filter: "blur(0px)" },
  STATUS_LABEL_OUT_END,
];

export interface StatusAnimTarget {
  animate?: (frames: Keyframe[], options: KeyframeAnimationOptions) => Animation;
  getBoundingClientRect?: () => { width: number };
  style?: { width: string; flexShrink?: string; maxWidth?: string };
}

function isSpringAnimatable(
  target: StatusAnimTarget | undefined,
): target is StatusAnimTarget & SpringAnimatable {
  return typeof target?.animate === "function";
}

export interface StatusLabelMirror {
  currentEl?: StatusAnimTarget | undefined;
  exitingEl?: StatusAnimTarget | undefined;
}

interface StatusLabelPlayInput {
  trackEl: StatusAnimTarget;
  currentEl: StatusAnimTarget;
  exitingEl?: StatusAnimTarget | null | undefined;
  mirror?: StatusLabelMirror | null | undefined;
  fromWidth: number;
  toWidth: number;
  fromWidthVelocity?: number | undefined;
  exitingMaxWidth?: number | undefined;
  exitingStartOpacity?: number | undefined;
  inStartProgress?: number | undefined;
  keepExiting?: boolean | undefined;
}

interface StatusWidthState {
  width: number;
  velocity: number;
}

interface StatusTransitionSnapshot {
  width: StatusWidthState | null;
  layoutWidth: number;
  inProgress: number;
  hasOutAnim: boolean;
  outOpacity: number;
}

export function createStatusLabelTransition(onClearExiting: () => void) {
  let gen = 0;
  let outAnims: Animation[] = [];
  const inMotion = createSpringSlot();
  const widthMotion = createSpringSlot();
  let lockedEls: StatusAnimTarget[] = [];
  let lockedOutEls: StatusAnimTarget[] = [];
  let layoutWidth = 0;

  const unlockWidth = () => {
    for (const el of lockedEls) {
      if (!el.style) continue;
      el.style.width = "";
      if ("flexShrink" in el.style) el.style.flexShrink = "";
      if ("maxWidth" in el.style) el.style.maxWidth = "";
    }
    lockedEls = [];
  };

  const unlockOut = () => {
    for (const el of lockedOutEls) {
      if (el.style && "maxWidth" in el.style) el.style.maxWidth = "";
    }
    lockedOutEls = [];
  };

  const captureWidth = (): StatusWidthState | null => {
    const live = widthMotion.current()?.state();
    return live ? { width: live.value[0] ?? 0, velocity: live.velocity[0] ?? 0 } : null;
  };

  const capture = (): StatusTransitionSnapshot => {
    const liveIn = inMotion.current()?.state();
    const hasOutAnim = outAnims.length > 0;
    const rawOutTime = outAnims[0]?.currentTime;
    const outOpacity = hasOutAnim
      ? typeof rawOutTime === "number"
        ? Math.max(0, Math.min(1, 1 - rawOutTime / STATUS_LABEL_OUT_MS))
        : 1
      : 0;
    return {
      width: captureWidth(),
      layoutWidth,
      inProgress: liveIn ? Math.max(0, Math.min(1, liveIn.value[0] ?? 0)) : 1,
      hasOutAnim,
      outOpacity,
    };
  };

  const cancel = (options?: { keepExiting?: boolean | undefined }): StatusWidthState | null => {
    const live = captureWidth();
    if (!options?.keepExiting) {
      gen += 1;
      const prevOut = outAnims;
      outAnims = [];
      for (const anim of prevOut) anim.cancel();
      unlockOut();
    }
    inMotion.stop();
    widthMotion.stop();
    unlockWidth();
    layoutWidth = 0;
    return live;
  };

  const play = (input: StatusLabelPlayInput) => {
    const live = cancel({ keepExiting: input.keepExiting });
    const myGen = gen;
    const { trackEl, currentEl, exitingEl, mirror, toWidth } = input;
    const fromWidth = live ? live.width : input.fromWidth;
    const fromWidthVelocity = live ? live.velocity : (input.fromWidthVelocity ?? 0);
    const outMaxWidth = input.exitingMaxWidth ?? fromWidth;
    const outStartOpacity = input.exitingStartOpacity ?? 1;

    if (!input.keepExiting) {
      if (exitingEl && typeof exitingEl.animate === "function") {
        if (outMaxWidth > 0) {
          for (const el of [exitingEl, mirror?.exitingEl]) {
            if (!el?.style || !("maxWidth" in el.style)) continue;
            el.style.maxWidth = `${outMaxWidth}px`;
            lockedOutEls.push(el);
          }
        }
        const frames: Keyframe[] =
          outStartOpacity < 1
            ? [
                {
                  opacity: outStartOpacity,
                  transform: `translate3d(0, ${((1 - outStartOpacity) * 4).toFixed(2)}px, 0)`,
                  filter: `blur(${((1 - outStartOpacity) * 1.6).toFixed(2)}px)`,
                },
                STATUS_LABEL_OUT_END,
              ]
            : STATUS_LABEL_OUT_FRAMES;
        const fadeOut = (el: StatusAnimTarget) =>
          typeof el.animate === "function"
            ? el.animate(frames, {
                duration: STATUS_LABEL_OUT_MS,
                easing: STATUS_LABEL_OUT_EASE,
                fill: "forwards",
              })
            : null;
        const anim = fadeOut(exitingEl);
        if (anim) {
          outAnims = [anim];
          const mirrorAnim = mirror?.exitingEl ? fadeOut(mirror.exitingEl) : null;
          if (mirrorAnim) outAnims.push(mirrorAnim);
          const done = () => {
            if (gen !== myGen) return;
            outAnims = [];
            unlockOut();
            onClearExiting();
          };
          anim.addEventListener("finish", done, { once: true });
          anim.addEventListener("cancel", done, { once: true });
        } else {
          unlockOut();
          onClearExiting();
        }
      } else {
        onClearExiting();
      }
    }

    const inStart = Math.max(0, Math.min(1, input.inStartProgress ?? 0));
    if (isSpringAnimatable(currentEl) && inStart < 0.98) {
      const pose = ([p = 0]: readonly number[]) => {
        const q = Math.max(0, Math.min(1, p));
        const y = (1 - p) * 4;
        const blur = (1 - q) * 1.6;
        return {
          opacity: q.toFixed(4),
          transform: `translate3d(0, ${y.toFixed(2)}px, 0)`,
          filter: `blur(${blur.toFixed(2)}px)`,
        };
      };
      const inEls: SpringAnimatable[] = isSpringAnimatable(mirror?.currentEl)
        ? [currentEl, mirror.currentEl]
        : [currentEl];
      inMotion.play({
        channels: [{ from: inStart, to: 1, velocity: 0, rest: REST_UNIT }],
        layers: inEls.map((el) => ({ el, pose })),
        preset: SPRING_UI,
        reducedMotion: () => false,
      });
    }

    if (
      isSpringAnimatable(trackEl) &&
      fromWidth > 0 &&
      toWidth > 0 &&
      (Math.abs(toWidth - fromWidth) >= 0.5 || Math.abs(fromWidthVelocity) >= 2)
    ) {
      layoutWidth = toWidth;
      if (toWidth > fromWidth) {
        for (const el of [currentEl, mirror?.currentEl]) {
          if (!el?.style) continue;
          el.style.width = `${toWidth}px`;
          if ("flexShrink" in el.style) el.style.flexShrink = "0";
          if ("maxWidth" in el.style) el.style.maxWidth = "none";
          lockedEls.push(el);
        }
      }
      widthMotion.play({
        channels: [{ from: fromWidth, to: toWidth, velocity: fromWidthVelocity, rest: REST_PX }],
        layers: [
          {
            el: trackEl,
            pose: ([w = 0]) => ({ width: `${Math.max(0, w).toFixed(2)}px` }),
          },
        ],
        preset: SPRING_UI,
        reducedMotion: () => false,
        onRest: () => {
          unlockWidth();
          layoutWidth = 0;
        },
      });
    } else {
      layoutWidth = 0;
    }
  };

  return { play, cancel, captureWidth, capture };
}

interface StatusLabelStateOptions<T = string> {
  label: () => T | null;
  equals?: ((a: T, b: T) => boolean) | undefined;
  resetKey?: (() => unknown) | undefined;
  reducedMotion: () => boolean;
  elements: () => {
    trackEl: StatusAnimTarget | undefined;
    currentEl: StatusAnimTarget | undefined;
    exitingEl: StatusAnimTarget | undefined;
    mirror?: StatusLabelMirror | null | undefined;
  };
}

export function createStatusLabelState<T = string>(options: StatusLabelStateOptions<T>) {
  const equals = options.equals ?? Object.is;
  const same = (a: T | null, b: T | null) => a === b || (a !== null && b !== null && equals(a, b));
  const initialLabel = untrack(options.label);
  const [displayed, setDisplayed] = createSignal<T | null>(initialLabel, { equals: same });
  const [exiting, setExiting] = createSignal<T | null>(null, { equals: same });

  let mounted = false;
  let prevLabel = initialLabel;
  let prevResetKey = untrack(() => options.resetKey?.());
  let pendingPlay: {
    fromWidth: number;
    fromWidthVelocity: number;
    exitingMaxWidth: number;
    exitingStartOpacity: number;
    inStartProgress: number;
    keepExiting: boolean;
    skipExiting: boolean;
    gen: number;
  } | null = null;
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
      if (!same(next, untrack(displayed))) {
        setDisplayed(() => next);
      }
      return;
    }

    const resetChanged = nextResetKey !== prevResetKey;
    const prev = prevLabel;
    prevLabel = next;
    prevResetKey = nextResetKey;

    if (resetChanged || same(next, prev)) {
      if (resetChanged) {
        pendingPlay = null;
        transition.cancel();
        batch(() => {
          setDisplayed(() => next);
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
        setDisplayed(() => next);
        setExiting(null);
      });
      return;
    }

    const snap = transition.capture();
    const currentExiting = untrack(exiting);
    const restoringExiting =
      snap.hasOutAnim &&
      currentExiting !== null &&
      snap.inProgress < EARLY_INTERRUPT_OPACITY &&
      same(next, currentExiting);
    const keepExiting =
      snap.hasOutAnim &&
      currentExiting !== null &&
      snap.inProgress < EARLY_INTERRUPT_OPACITY &&
      !same(next, currentExiting);
    const skipExiting = !keepExiting && snap.inProgress < EARLY_INTERRUPT_OPACITY;
    const live = transition.cancel({ keepExiting });
    const fromWidth = live ? live.width : (trackEl.getBoundingClientRect?.().width ?? 0);
    const fromWidthVelocity = live ? live.velocity : 0;
    const exitingMaxWidth = snap.layoutWidth > 0 ? snap.layoutWidth : fromWidth;
    playSeq += 1;
    pendingPlay = {
      fromWidth,
      fromWidthVelocity,
      exitingMaxWidth,
      exitingStartOpacity: snap.inProgress,
      inStartProgress: restoringExiting ? snap.outOpacity : 0,
      keepExiting,
      skipExiting,
      gen: playSeq,
    };
    batch(() => {
      setDisplayed(() => next);
      if (skipExiting) setExiting(null);
      else if (!keepExiting) setExiting(() => prev);
    });
  });

  createEffect(() => {
    const current = displayed();
    const out = exiting();
    const pending = pendingPlay;
    if (!pending || pending.gen !== playSeq) return;
    pendingPlay = null;
    const { trackEl, currentEl, exitingEl, mirror } = options.elements();
    if (
      current === null ||
      !trackEl ||
      !currentEl ||
      (!pending.skipExiting && (out === null || !exitingEl))
    ) {
      if (!pending.keepExiting) setExiting(null);
      return;
    }
    const toWidth = trackEl.getBoundingClientRect?.().width ?? 0;
    transition.play({
      trackEl,
      currentEl,
      exitingEl: pending.skipExiting ? null : exitingEl,
      mirror,
      fromWidth: pending.fromWidth,
      fromWidthVelocity: pending.fromWidthVelocity,
      toWidth,
      exitingMaxWidth: pending.exitingMaxWidth,
      exitingStartOpacity: pending.exitingStartOpacity,
      inStartProgress: pending.inStartProgress,
      keepExiting: pending.keepExiting,
    });
  });

  return { displayed, exiting };
}

export function createWorkingStatusHold(options: {
  status: () => WorkingStatus | null;
  resetKey?: () => unknown;
}): () => WorkingStatus | null {
  const initial = untrack(options.status);
  const [held, setHeld] = createSignal<WorkingStatus | null>(initial, {
    equals: sameNullableWorkingStatus,
  });
  const hold = createStatusHold(setHeld);
  let prevResetKey = untrack(() => options.resetKey?.());
  if (initial !== null) hold.update(initial);
  createEffect(() => {
    const nextResetKey = options.resetKey?.();
    if (nextResetKey !== prevResetKey) {
      prevResetKey = nextResetKey;
      hold.reset();
    }
    hold.update(options.status());
  });
  onCleanup(() => hold.reset());
  return () => {
    const raw = options.status();
    return raw === null ? null : (held() ?? raw);
  };
}

export function createStepsHeaderHold(options: {
  header: () => StepsGroupHeader;
  active: () => boolean;
}): () => StepsGroupHeader {
  const initial = untrack(options.header);
  const [paced, setPaced] = createSignal<StepsGroupHeader>(initial, {
    equals: sameStepsGroupHeader,
  });
  const hold = createDwellHold<StepsGroupHeader>({
    onChange: (next) => {
      if (next !== null) setPaced(next);
    },
    holdMs: () => (untrack(options.active) ? ACTION_SWITCH_HOLD_MS : 0),
    equals: sameStepsGroupHeader,
  });
  hold.update(initial);
  createEffect(() => {
    const next = options.header();
    const isActive = options.active();
    hold.update(next);
    if (!isActive) hold.flush();
  });
  onCleanup(() => hold.reset());
  return paced;
}
