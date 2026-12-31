import type { JSX } from "@solidjs/web";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
  onCleanup,
  untrack,
  useContext,
} from "solid-js";
import { prefersReducedMotion } from "../../lib/platform/media";
import { createTimeouts } from "../../lib/platform/clock";
import {
  animateSpring,
  REST_OVERLAY,
  REST_PX,
  SPRING_CONTROL,
  type WaapiSpringHandle,
} from "../../lib/motion/spring";

export interface TrailStep {
  label: () => string;
  icon?: () => JSX.Element;
  back: (byKeyboard: boolean) => void;
  busy?: () => boolean;
  confirming?: () => boolean;
  action?: () => JSX.Element;
}

type TrailRoot = Pick<TrailStep, "action" | "busy">;

interface TrailStepInput extends TrailStep {
  when?: () => boolean;
  focus?: boolean;
}

let registered = 0;

type TrailMove = "push" | "pop";

interface TrailPlace {
  tab: string;
  depth: number;
}

const TRAIL_SLIDE_PX = 18;
export const TRAIL_FADE_MS = 150;

export function trailMove(prev: TrailPlace, next: TrailPlace): TrailMove | null {
  if (prev.tab !== next.tab || prev.depth === next.depth) return null;
  return next.depth > prev.depth ? "push" : "pop";
}

const clampOpacity = (value: number) => Math.max(0, Math.min(1, value));

function createTrailSlide() {
  let current: {
    el: HTMLElement;
    motion: WaapiSpringHandle | null;
    fade: Animation | null;
  } | null = null;

  let frame = 0;
  const cancel = () => {
    cancelAnimationFrame(frame);
    const running = current;
    current = null;
    running?.motion?.stop();
    running?.fade?.cancel();
  };

  const fadeIn = (el: HTMLElement) => {
    const style = getComputedStyle(el);
    let from: string | number = 0;
    if (current?.el === el) {
      if (current.motion?.isRunning()) from = clampOpacity(current.motion.state().value[1] ?? 0);
      else if (current.fade?.playState === "running") from = style.opacity;
    }
    cancel();
    const fade = el.animate([{ opacity: from }, { opacity: 1 }], {
      duration: TRAIL_FADE_MS,
      easing: style.getPropertyValue("--ease-out").trim() || "ease-out",
    });
    current = { el, motion: null, fade };
    fade.addEventListener("finish", () => {
      if (current?.fade === fade) current = null;
    });
  };

  const slideIn = (el: HTMLElement, move: TrailMove) => {
    const live = current?.el === el && current.motion?.isRunning() ? current.motion.state() : null;
    cancel();
    const defaultFromX = move === "push" ? TRAIL_SLIDE_PX : -TRAIL_SLIDE_PX;
    const motion = animateSpring({
      channels: [
        {
          from: live?.value[0] ?? defaultFromX,
          to: 0,
          velocity: live?.velocity[0] ?? 0,
          rest: REST_PX,
        },
        {
          from: live?.value[1] ?? 0,
          to: 1,
          velocity: live?.velocity[1] ?? 0,
          rest: REST_OVERLAY,
        },
      ],
      preset: SPRING_CONTROL,
      layers: [
        {
          el,
          pose: ([x = 0, opacity = 1]) => ({
            opacity: String(Number(clampOpacity(opacity).toFixed(4))),
            transform: `translate3d(${Number(x.toFixed(2))}px, 0, 0)`,
          }),
        },
      ],
      onRest: () => {
        current = null;
      },
    });
    if (motion.isRunning()) current = { el, motion, fade: null };
  };

  return {
    play: (el: HTMLElement, move: TrailMove) => {
      cancelAnimationFrame(frame);
      if (prefersReducedMotion()) fadeIn(el);
      else frame = requestAnimationFrame(() => slideIn(el, move));
    },
    cancel,
  };
}

function createTrailIntent() {
  const timers = createTimeouts();
  let marks = 0;
  return {
    mark: () => {
      const mark = ++marks;
      timers.replace(() => {
        if (mark === marks) marks = 0;
      }, 0);
    },
    clear: () => {
      timers.cancel();
      marks = 0;
    },
    active: () => marks > 0,
  };
}

interface TrailSlideBinding {
  host: () => HTMLElement | undefined;
  content: () => HTMLElement | undefined;
  place: () => TrailPlace;
  open?: () => boolean;
}

const samePlace = (a: TrailPlace, b: TrailPlace) => a.tab === b.tab && a.depth === b.depth;

export function bindTrailSlide(binding: TrailSlideBinding) {
  const intent = createTrailIntent();
  const slide = createTrailSlide();
  const isOpen = () => !binding.open || binding.open();
  onCleanup(slide.cancel);

  createEffect(binding.host, (host) => {
    if (!host) return undefined;
    const onClick = (e: MouseEvent) => {
      const pointerType = "pointerType" in e ? (e as PointerEvent).pointerType : "";
      if (e.detail > 0 || Boolean(pointerType)) intent.mark();
      else intent.clear();
    };
    host.addEventListener("click", onClick, true);
    host.addEventListener("keydown", intent.clear, true);
    return () => {
      host.removeEventListener("click", onClick, true);
      host.removeEventListener("keydown", intent.clear, true);
    };
  });

  createEffect(createMemo(binding.place, { equals: samePlace }), (next, prev) => {
    const move = prev && trailMove(prev, next);
    const el = untrack(binding.content);
    if (!move || !el || !intent.active() || !untrack(isOpen)) {
      slide.cancel();
      return;
    }
    slide.play(el, move);
  });

  createEffect(isOpen, (open) => {
    if (!open) slide.cancel();
  });

  return { cancel: slide.cancel };
}

interface TrailTarget {
  depth: number;
  byKeyboard: boolean;
  step: TrailStep;
  below: readonly TrailStep[];
}

const sameSteps = (a: readonly TrailStep[], b: readonly TrailStep[]) =>
  a.length === b.length && a.every((step, index) => step === b[index]);

export function createDialogTrail() {
  const [steps, setSteps] = createSignal<readonly TrailStep[]>([]);
  const [root, setRoot] = createSignal<TrailRoot | null>(null);
  const [target, setTarget] = createSignal<TrailTarget | null>(null);
  const order = new WeakMap<TrailStep, number>();
  let header: HTMLElement | undefined;

  const push = (step: TrailStep, rank: number) => {
    order.set(step, rank);
    setSteps((prev) => [...prev, step].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)));
    return () => setSteps((prev) => prev.filter((entry) => entry !== step));
  };

  const backTo = (depth: number, byKeyboard: boolean) => {
    const current = steps();
    const step = current.at(-1);
    if (!step || current.length <= depth) {
      setTarget(null);
      return;
    }
    step.back(byKeyboard);
    setTarget({ depth, byKeyboard, step, below: current.slice(0, -1) });
  };

  createEffect(
    () => {
      const pending = target();
      if (!pending) return null;
      const current = steps();
      const stillOpen = current.includes(pending.step);
      if (stillOpen && pending.step.confirming?.()) return null;
      return { pending, stillOpen, proceed: sameSteps(current, pending.below) };
    },
    (result) => {
      if (!result) return;
      const { pending, stillOpen, proceed } = result;
      queueMicrotask(() => {
        if (target() !== pending) return;
        if (stillOpen) {
          if (steps().includes(pending.step)) setTarget(null);
          return;
        }
        if (proceed && sameSteps(steps(), pending.below)) backTo(pending.depth, pending.byKeyboard);
        else setTarget(null);
      });
    },
  );

  return {
    steps,
    root,
    holdRoot: (next: TrailRoot) => {
      setRoot(next);
      return () => setRoot((prev) => (prev === next ? null : prev));
    },
    push,
    backTo,
    cancel: () => setTarget(null),
    setHeader: (el: HTMLElement) => {
      header = el;
    },
    backEl: () => header?.querySelector<HTMLElement>("[data-crumb-back]") ?? undefined,
  };
}

export type DialogTrail = ReturnType<typeof createDialogTrail>;

export const DialogTrailContext = createContext<DialogTrail | null>(null);

export const useDialogTrail = () => useContext(DialogTrailContext);

export function useTrailRoot(root: TrailRoot): void {
  const trail = useDialogTrail();
  if (trail) onSettled(() => trail.holdRoot(root));
}

export function useTrailStep(step: TrailStepInput): void {
  const trail = useDialogTrail();
  if (!trail) return;
  const rank = ++registered;
  const active = createMemo(() => !step.when || step.when());
  createEffect(active, (shown) => {
    if (!shown) return undefined;
    const remove = trail.push(step, rank);
    const frame =
      step.focus === false
        ? null
        : requestAnimationFrame(() => trail.backEl()?.focus({ preventScroll: true }));
    return () => {
      remove();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  });
}
