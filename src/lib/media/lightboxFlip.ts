import { clampUnit } from "../math";
import {
  createSpringSlot,
  REST_PX,
  REST_UNIT,
  SPRING_FLICK,
  SPRING_UI,
  type SpringAnimatable,
  type SpringChannel,
  type SpringLayer,
  type SpringPreset,
  type SpringRectValue,
} from "../motion/spring";
import type { PanState } from "./zoom";
import {
  buildFlightChannels,
  FALLBACK_DISMISS_SCALE,
  FALLBACK_FADE_IN_SCALE,
  fallbackDismissRect,
  flightFrameFromValues,
  flightImgLayerPose,
  hasClipInset,
  poseTransform,
  rectFromValues,
  springRectToPose,
  targetSpringRect,
  ZERO_SPRING_RECT,
  type FlightPose,
  type LightboxFlightFrame,
  type Rect,
} from "./lightboxGeometry";

interface ManagedSpringState {
  value: number[];
  velocity: number[];
}

interface ManagedSpringLaunch {
  channels: readonly SpringChannel[];
  layers: readonly SpringLayer[];
  preset: SpringPreset;
  onRest?: (() => void) | undefined;
}

interface ManagedSpring {
  launch: (spec: ManagedSpringLaunch) => void;
  set: (values: readonly number[]) => void;
  stop: () => ManagedSpringState;
  state: () => ManagedSpringState;
  isRunning: () => boolean;
}

function createManagedSpring(
  initial: readonly number[],
  onApply: (values: readonly number[]) => void,
  onFinish?: () => void,
): ManagedSpring {
  let restValues = [...initial];
  const motion = createSpringSlot();

  const state = (): ManagedSpringState =>
    motion.current()?.state() ?? { value: [...restValues], velocity: restValues.map(() => 0) };

  return {
    launch({ channels, layers, preset, onRest }) {
      motion.stop();
      restValues = channels.map((c) => c.to);
      onApply(restValues);

      motion.play({
        channels,
        layers,
        preset,
        onRest: () => {
          onFinish?.();
          onRest?.();
        },
      });
    },
    set(values) {
      motion.stop();
      restValues = [...values];
      onApply(restValues);
    },
    stop() {
      const live = state();
      if (motion.stop()) {
        restValues = [...live.value];
        onApply(restValues);
      }
      return live;
    },
    state,
    isRunning: () => motion.current() !== null,
  };
}

type FlightPhase = "idle" | "opening" | "closing" | "snapping";

interface LightboxFlightSnapshot {
  rect: SpringRectValue;
  pose: FlightPose;
  clip: string | null;
  borderRadius: number | null;
  scrim: number;
  opacity: number;
  phase: FlightPhase;
}

interface LightboxFlightCloseOptions {
  currentRect?: SpringRectValue | undefined;
  offsetX?: number | undefined;
  velocity?: { vx: number; vy: number } | undefined;
  scrimFrom?: number | undefined;
  opacityFrom?: number | undefined;
  preset?: SpringPreset | undefined;
  onRest?: (() => void) | undefined;
}

interface LightboxFlightController {
  openFrom: (
    from: SpringRectValue,
    to: SpringRectValue,
    target: Rect,
    options?: { preset?: SpringPreset; onRest?: () => void },
  ) => void;
  fadeIn: (
    to: SpringRectValue,
    target: Rect,
    options?: { scrimFrom?: number; onRest?: () => void },
  ) => void;
  closeTo: (
    destination: SpringRectValue | null,
    target: Rect,
    options: LightboxFlightCloseOptions,
  ) => void;
  snapBack: (
    from: SpringRectValue,
    to: SpringRectValue,
    target: Rect,
    velocity: { vx: number; vy: number },
    scrimFrom: number,
    onRest?: () => void,
  ) => void;
  stop: () => LightboxFlightSnapshot;
  snapshot: () => LightboxFlightSnapshot;
  phase: () => FlightPhase;
  isRunning: () => boolean;
}

interface LightboxFlightTargets {
  img?: SpringAnimatable | undefined;
  backdrop?: SpringAnimatable | undefined;
}

interface LightboxFlightOptions {
  targets?: () => LightboxFlightTargets;
}

export function createLightboxFlight(
  onApply: (frame: LightboxFlightFrame) => void,
  options: LightboxFlightOptions = {},
): LightboxFlightController {
  let target: Rect = { left: 0, top: 0, width: 1, height: 1 };
  let phase: FlightPhase = "idle";
  let useClip = false;

  const frameFrom = (values: readonly number[]): LightboxFlightFrame =>
    flightFrameFromValues(values, target, useClip);

  const spring = createManagedSpring(
    [0, 0, 1, 1, 0, 0, 1],
    (values) => onApply(frameFrom(values)),
    () => {
      phase = "idle";
    },
  );

  const snapshot = (): LightboxFlightSnapshot => {
    const state = spring.state();
    const frame = frameFrom(state.value);
    return {
      rect: rectFromValues(state.value),
      pose: frame.pose,
      clip: frame.clip,
      borderRadius: frame.borderRadius,
      scrim: frame.scrim,
      opacity: frame.opacity,
      phase,
    };
  };

  const launch = (
    channels: readonly SpringChannel[],
    preset: SpringPreset,
    nextPhase: FlightPhase,
    onRest?: () => void,
  ) => {
    phase = nextPhase;
    const targets = options.targets?.() ?? {};
    const layers: SpringLayer[] = [];
    if (targets.img) {
      layers.push({
        el: targets.img,
        pose: (values) => flightImgLayerPose(values, target, useClip),
      });
    }
    if (targets.backdrop) {
      layers.push({
        el: targets.backdrop,
        pose: (values) => ({ opacity: clampUnit(values[5] ?? 0).toFixed(3) }),
      });
    }
    spring.launch({ channels, layers, preset, onRest });
  };

  return {
    openFrom(from, to, targetBox, opts = {}) {
      target = targetBox;
      useClip = hasClipInset(springRectToPose(from, targetBox));
      launch(
        buildFlightChannels(from, to, ZERO_SPRING_RECT, 0, 1, 0, 1, 1, 0),
        opts.preset ?? SPRING_UI,
        "opening",
        opts.onRest,
      );
    },
    fadeIn(to, targetBox, opts = {}) {
      target = targetBox;
      useClip = false;
      const start = fallbackDismissRect(to, FALLBACK_FADE_IN_SCALE);
      launch(
        buildFlightChannels(start, to, ZERO_SPRING_RECT, opts.scrimFrom ?? 0, 1, 0, 0, 1, 0),
        SPRING_UI,
        "opening",
        opts.onRest,
      );
    },
    closeTo(destination, targetBox, opts) {
      const interrupting = (phase === "opening" || phase === "snapping") && !opts.currentRect;
      const live = interrupting ? spring.state() : null;
      spring.stop();
      target = targetBox;

      const shiftX = live ? (opts.offsetX ?? 0) : 0;
      const startRect = live
        ? { ...rectFromValues(live.value), x: (live.value[0] ?? 0) + shiftX }
        : (opts.currentRect ?? targetSpringRect(targetBox, 0));
      const startScrim = live ? (live.value[5] ?? 1) : (opts.scrimFrom ?? 1);
      const startOpacity = live ? (live.value[6] ?? 1) : (opts.opacityFrom ?? 1);
      const scrimVel = live ? (live.velocity[5] ?? 0) : 0;
      const opacityVel = live ? (live.velocity[6] ?? 0) : 0;

      if (destination) {
        const vel: Partial<SpringRectValue> = live
          ? {
              x: (live.velocity[0] ?? 0) + (opts.velocity?.vx ?? 0),
              y: (live.velocity[1] ?? 0) + (opts.velocity?.vy ?? 0),
              ...(live.velocity[2] !== undefined ? { w: live.velocity[2] } : {}),
              ...(live.velocity[3] !== undefined ? { h: live.velocity[3] } : {}),
              ...(live.velocity[4] !== undefined ? { radius: live.velocity[4] } : {}),
            }
          : opts.velocity
            ? { x: opts.velocity.vx, y: opts.velocity.vy }
            : ZERO_SPRING_RECT;
        const preset = opts.preset ?? (opts.velocity ? SPRING_FLICK : SPRING_UI);
        useClip =
          hasClipInset(springRectToPose(startRect, targetBox)) ||
          hasClipInset(springRectToPose(destination, targetBox));
        launch(
          buildFlightChannels(
            startRect,
            destination,
            vel,
            startScrim,
            0,
            scrimVel,
            startOpacity,
            1,
            opacityVel,
          ),
          preset,
          "closing",
          opts.onRest,
        );
      } else {
        const fallback = fallbackDismissRect(startRect, FALLBACK_DISMISS_SCALE);
        useClip = hasClipInset(springRectToPose(startRect, targetBox));
        launch(
          buildFlightChannels(
            startRect,
            fallback,
            ZERO_SPRING_RECT,
            startScrim,
            0,
            scrimVel,
            startOpacity,
            0,
            opacityVel,
          ),
          SPRING_UI,
          "closing",
          opts.onRest,
        );
      }
    },
    snapBack(from, to, targetBox, velocity, scrimFrom, onRest) {
      target = targetBox;
      useClip = hasClipInset(springRectToPose(from, targetBox));
      launch(
        buildFlightChannels(from, to, { x: velocity.vx, y: velocity.vy }, scrimFrom, 1, 0, 1, 1, 0),
        SPRING_FLICK,
        "snapping",
        onRest,
      );
    },
    stop() {
      const snap = snapshot();
      spring.stop();
      phase = "idle";
      return snap;
    },
    snapshot,
    phase: () => phase,
    isRunning: spring.isRunning,
  };
}

interface CarouselTrackController {
  setOffset: (offsetPx: number) => void;
  animateTo: (targetPx: number, velocityPxPerSec: number) => void;
  rebaseAndSettle: (rebasedOffsetPx: number, velocityPxPerSec: number) => void;
  stop: () => { offset: number; velocity: number };
  isRunning: () => boolean;
}

interface CarouselTrackOptions {
  target?: () => SpringAnimatable | undefined;
}

export function createCarouselTrack(
  onApply: (offsetPx: number) => void,
  options: CarouselTrackOptions = {},
): CarouselTrackController {
  const spring = createManagedSpring([0], ([x = 0]) => onApply(x));

  const launch = (from: number, to: number, velocityPxPerSec: number) => {
    spring.launch({
      channels: [{ from, to, velocity: velocityPxPerSec, rest: REST_PX }],
      layers: [
        {
          el: options.target?.(),
          pose: ([x = 0]) => ({ transform: `translate3d(${x.toFixed(2)}px, 0, 0)` }),
        },
      ],
      preset: SPRING_FLICK,
    });
  };

  return {
    setOffset: (offsetPx) => spring.set([offsetPx]),
    animateTo: (targetPx, velocityPxPerSec) =>
      launch(spring.state().value[0] ?? 0, targetPx, velocityPxPerSec),
    rebaseAndSettle: (rebasedOffsetPx, velocityPxPerSec) =>
      launch(rebasedOffsetPx, 0, velocityPxPerSec),
    stop: () => {
      const state = spring.stop();
      return { offset: state.value[0] ?? 0, velocity: state.velocity[0] ?? 0 };
    },
    isRunning: spring.isRunning,
  };
}

export interface ZoomSpringGlideOptions {
  vx?: number;
  vy?: number;
  preset?: SpringPreset;
}

interface ZoomSpringController {
  glide: (
    from: PanState,
    to: PanState,
    onRest?: () => void,
    options?: ZoomSpringGlideOptions,
  ) => void;
  stop: () => PanState;
  isRunning: () => boolean;
}

interface ZoomSpringOptions {
  target?: () => SpringAnimatable | undefined;
}

export function createZoomSpring(
  onApply: (pose: PanState) => void,
  options: ZoomSpringOptions = {},
): ZoomSpringController {
  const spring = createManagedSpring([1, 0, 0], ([scale = 1, x = 0, y = 0]) =>
    onApply({ scale, x, y }),
  );

  return {
    glide(from, to, onRest, glideOptions) {
      spring.launch({
        channels: [
          { from: from.scale, to: to.scale, rest: REST_UNIT },
          { from: from.x, to: to.x, velocity: glideOptions?.vx ?? 0, rest: REST_PX },
          { from: from.y, to: to.y, velocity: glideOptions?.vy ?? 0, rest: REST_PX },
        ],
        layers: [
          {
            el: options.target?.(),
            pose: ([scale = 1, x = 0, y = 0]) => ({ transform: poseTransform({ scale, x, y }) }),
          },
        ],
        preset: glideOptions?.preset ?? SPRING_UI,
        onRest,
      });
    },
    stop() {
      const [scale = 1, x = 0, y = 0] = spring.stop().value;
      return { scale, x, y };
    },
    isRunning: spring.isRunning,
  };
}

interface Concealable {
  style: { visibility: string };
}

interface SourceConcealer {
  hide: (el: Concealable) => void;
  restore: () => void;
}

export function createSourceConcealer(): SourceConcealer {
  let current: { el: Concealable; previous: string } | null = null;

  const restore = () => {
    if (!current) return;
    const { el, previous } = current;
    current = null;
    if (el.style.visibility === "hidden") el.style.visibility = previous;
  };

  return {
    hide(el) {
      if (current?.el === el) return;
      restore();
      current = { el, previous: el.style.visibility };
      el.style.visibility = "hidden";
    },
    restore,
  };
}

const DECODE_WAIT_MS = 80;

interface Decodable {
  decode?: () => Promise<void>;
}

interface GateTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
}

interface GateFrames {
  request: (fn: () => void) => unknown;
  cancel: (id: unknown) => void;
}

interface DecodeGate {
  run: (img: Decodable, ready: () => void) => void;
  cancel: () => void;
  pending: () => boolean;
}

const DEFAULT_TIMERS: GateTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

const DEFAULT_FRAMES: GateFrames = {
  request: (fn) => requestAnimationFrame(fn),
  cancel: (id) => cancelAnimationFrame(id as number),
};

export function createDecodeGate(
  timeoutMs = DECODE_WAIT_MS,
  timers: GateTimers = DEFAULT_TIMERS,
  frames: GateFrames = DEFAULT_FRAMES,
): DecodeGate {
  let generation = 0;
  let timer: unknown = null;
  let frame: unknown = null;
  let waiting = false;

  const cancel = () => {
    generation++;
    waiting = false;
    if (timer !== null) timers.clear(timer);
    if (frame !== null) frames.cancel(frame);
    timer = frame = null;
  };

  return {
    run(img, ready) {
      cancel();
      const token = generation;
      waiting = true;
      const proceed = () => {
        if (token !== generation || frame !== null) return;
        if (timer !== null) timers.clear(timer);
        timer = null;
        frame = frames.request(() => {
          if (token !== generation) return;
          frame = null;
          cancel();
          ready();
        });
      };
      const decoding = img.decode?.();
      if (!decoding) {
        proceed();
        return;
      }
      timer = timers.set(proceed, timeoutMs);
      void (async () => {
        try {
          await decoding;
        } catch {
          proceed();
          return;
        }
        proceed();
      })();
    },
    cancel,
    pending: () => waiting,
  };
}

interface MeasureCache<T> {
  capture: () => T;
  get: () => T;
  invalidate: () => void;
  release: () => void;
}

export function createMeasureCache<T>(measure: () => T): MeasureCache<T> {
  let active = false;
  let value: T | null = null;
  return {
    capture() {
      active = true;
      value = measure();
      return value;
    },
    get() {
      if (!active) return measure();
      value ??= measure();
      return value;
    },
    invalidate() {
      value = null;
    },
    release() {
      active = false;
      value = null;
    },
  };
}
