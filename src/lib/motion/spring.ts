import { prefersReducedMotion } from "../platform/media";

export interface SpringPreset {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export interface SpringRest {
  readonly restDelta: number;
  readonly restSpeed: number;
}

export const SPRING_UI: SpringPreset = { stiffness: 360, damping: 2 * Math.sqrt(360), mass: 1 };
export const SPRING_FLICK: SpringPreset = { stiffness: 310, damping: 29, mass: 1 };
export const SPRING_CONTROL: SpringPreset = {
  stiffness: 1100,
  damping: 2 * Math.sqrt(1100),
  mass: 1,
};
export const SPRING_OVERLAY_IN: SpringPreset = {
  stiffness: 1400,
  damping: 2 * Math.sqrt(1400),
  mass: 1,
};
export const SPRING_OVERLAY_OUT: SpringPreset = {
  stiffness: 1600,
  damping: 2 * Math.sqrt(1600),
  mass: 1,
};

export const REST_PX: SpringRest = { restDelta: 0.5, restSpeed: 2 };
export const REST_UNIT: SpringRest = { restDelta: 0.001, restSpeed: 0.01 };
export const REST_OVERLAY: SpringRest = { restDelta: 0.015, restSpeed: 0.12 };

const CRITICAL_BAND = 1e-6;

export function dampingRatio(preset: SpringPreset): number {
  if (preset.stiffness <= 0 || preset.mass <= 0) return 1;
  return preset.damping / (2 * Math.sqrt(preset.stiffness * preset.mass));
}

export function launchVelocity(preset: SpringPreset, from: number, to: number): number {
  if (preset.stiffness <= 0 || preset.mass <= 0) return 0;
  return Math.sqrt(preset.stiffness / preset.mass) * (to - from);
}

export function evaluateSpring(
  preset: SpringPreset,
  displacement: number,
  velocity: number,
  t: number,
): [displacement: number, velocity: number] {
  if (preset.stiffness <= 0 || preset.mass <= 0) return [0, 0];
  if (t <= 0) return [displacement, velocity];
  if (!Number.isFinite(t)) return [0, 0];
  const w0 = Math.sqrt(preset.stiffness / preset.mass);
  const zeta = dampingRatio(preset);
  if (Math.abs(zeta - 1) < CRITICAL_BAND) {
    const decay = Math.exp(-w0 * t);
    if (decay === 0) return [0, 0];
    const a = displacement;
    const b = velocity + w0 * displacement;
    const poly = a + b * t;
    return [decay * poly, decay * (b - w0 * poly)];
  }
  if (zeta < 1) {
    const decay = Math.exp(-zeta * w0 * t);
    if (decay === 0) return [0, 0];
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const a = displacement;
    const b = (velocity + zeta * w0 * displacement) / wd;
    const cos = Math.cos(wd * t);
    const sin = Math.sin(wd * t);
    return [
      decay * (a * cos + b * sin),
      decay * ((wd * b - zeta * w0 * a) * cos - (wd * a + zeta * w0 * b) * sin),
    ];
  }
  const root = Math.sqrt(zeta * zeta - 1);
  const sum = zeta + root;
  const r1 = -w0 / sum;
  const r2 = -w0 * sum;
  const c2 = (velocity - r1 * displacement) / (r2 - r1);
  const c1 = displacement - c2;
  const e1 = Math.exp(r1 * t);
  const e2 = Math.exp(r2 * t);
  return [c1 * e1 + c2 * e2, r1 * c1 * e1 + r2 * c2 * e2];
}

const SETTLE_STEP_SEC = 1 / 120;
const SETTLE_LIMIT_MS = 2000;

export function settleMs(
  preset: SpringPreset,
  displacement: number,
  velocity: number,
  rest: SpringRest = REST_PX,
): number {
  for (let t = 0; t * 1000 < SETTLE_LIMIT_MS; t += SETTLE_STEP_SEC) {
    const [x, v] = evaluateSpring(preset, displacement, velocity, t);
    if (Math.abs(x) <= rest.restDelta && Math.abs(v) <= rest.restSpeed) return Math.round(t * 1000);
  }
  return SETTLE_LIMIT_MS;
}

export interface SpringRectValue {
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
}

export const VELOCITY_WINDOW_MS = 90;
const MIN_VELOCITY_SPAN_MS = 12;
const MIN_VELOCITY_SPAN_PX = 14;

export interface Velocity {
  vx: number;
  vy: number;
}

interface Displacement {
  dx: number;
  dy: number;
}

interface Sample {
  x: number;
  y: number;
  t: number;
}

export class VelocityTracker {
  private samples: Sample[] = [];
  private readonly windowMs: number;

  constructor(windowMs = VELOCITY_WINDOW_MS) {
    this.windowMs = windowMs > 0 ? windowMs : VELOCITY_WINDOW_MS;
  }

  add(x: number, y = 0, timeMs = performance.now()): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(timeMs)) return;
    const last = this.samples.at(-1);
    if (last && timeMs < last.t) this.samples = [];
    if (timeMs === last?.t) this.samples.pop();
    this.samples.push({ x, y, t: timeMs });
    const cutoff = timeMs - this.windowMs;
    const minSpanCutoff = timeMs - MIN_VELOCITY_SPAN_MS;
    const maxAgeCutoff = timeMs - this.windowMs * 2;
    while (this.samples.length > 2) {
      const oldest = this.samples[0];
      const next = this.samples[1];
      if (!oldest || oldest.t >= cutoff) break;
      if (oldest.t >= maxAgeCutoff && next && next.t > minSpanCutoff) break;
      this.samples.shift();
    }
  }

  private resolveWindow(nowMs?: number): { first: Sample; last: Sample; dt: number } | null {
    const last = this.samples.at(-1);
    if (!last) return null;
    const now = nowMs ?? last.t;
    const cutoff = now - this.windowMs;
    if (last.t < cutoff) return null;
    let firstIdx = this.samples.findIndex((sample) => sample.t >= cutoff);
    if (firstIdx < 0) firstIdx = this.samples.length - 1;
    let first = this.samples[firstIdx] ?? last;
    while (
      firstIdx > 0 &&
      last.t - first.t < MIN_VELOCITY_SPAN_MS &&
      Math.hypot(last.x - first.x, last.y - first.y) < MIN_VELOCITY_SPAN_PX
    ) {
      const prev = this.samples[firstIdx - 1];
      if (!prev || last.t - prev.t > this.windowMs * 2) break;
      firstIdx--;
      first = prev;
    }
    const dt = last.t - first.t;
    if (dt <= 0) return null;
    return { first, last, dt };
  }

  velocity(nowMs?: number): Velocity {
    const span = this.resolveWindow(nowMs);
    if (!span) return { vx: 0, vy: 0 };
    return {
      vx: ((span.last.x - span.first.x) / span.dt) * 1000,
      vy: ((span.last.y - span.first.y) / span.dt) * 1000,
    };
  }

  displacement(nowMs?: number): Displacement {
    const span = this.resolveWindow(nowMs);
    if (!span) return { dx: 0, dy: 0 };
    return {
      dx: span.last.x - span.first.x,
      dy: span.last.y - span.first.y,
    };
  }

  reset(): void {
    this.samples = [];
  }
}

const DECELERATION_NORMAL = 0.998;

export function projectMomentum(
  position: number,
  velocityPxPerSec: number,
  decelerationRate = DECELERATION_NORMAL,
): number {
  if (decelerationRate <= 0 || decelerationRate >= 1) return position;
  return position + ((velocityPxPerSec / 1000) * decelerationRate) / (1 - decelerationRate);
}

const FRAME_SEC = 1 / 120;

export interface SpringAnimation {
  currentTime: CSSNumberish | null;
  oncancel: ((...args: never[]) => unknown) | null;
  onfinish: ((...args: never[]) => unknown) | null;
  cancel(): void;
}

export interface SpringAnimatable {
  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions): SpringAnimation;
}

export interface SpringLayer {
  el: SpringAnimatable | undefined;
  pseudoElement?: string;
  pose: (values: readonly number[]) => Keyframe;
}

export interface SpringChannel {
  from: number;
  to: number;
  velocity?: number | undefined;
  rest?: SpringRest | undefined;
}

export interface SpringState {
  value: number[];
  velocity: number[];
}

export interface WaapiSpringOptions {
  channels: readonly SpringChannel[];
  layers: readonly SpringLayer[];
  preset?: SpringPreset | undefined;
  playbackRate?: number | undefined;
  reducedMotion?: (() => boolean) | undefined;
  onRest?: (() => void) | undefined;
}

export interface WaapiSpringHandle {
  readonly duration: number;
  target(): number[];
  state(): SpringState;
  isRunning(): boolean;
  stop(): SpringState;
}

export function springChannels(
  state: SpringState,
  to: readonly number[],
  rest?: SpringRest,
): SpringChannel[] {
  return to.map((target, i) => ({
    from: state.value[i] ?? target,
    to: target,
    velocity: state.velocity[i] ?? 0,
    rest,
  }));
}

const animatable = (el: SpringAnimatable | undefined): el is SpringAnimatable =>
  typeof el?.animate === "function";

export function animateSpring(options: WaapiSpringOptions): WaapiSpringHandle {
  const preset = options.preset ?? SPRING_UI;
  const playbackRate = options.playbackRate && options.playbackRate > 0 ? options.playbackRate : 1;
  const channels = options.channels.map((c) => ({
    from: c.from,
    to: c.to,
    velocity: c.velocity ?? 0,
    rest: c.rest ?? REST_PX,
  }));
  const targets = channels.map((c) => c.to);
  const duration = Math.max(
    0,
    ...channels.map((c) => settleMs(preset, c.from - c.to, c.velocity, c.rest)),
  );
  const layers = options.layers.filter((layer): layer is SpringLayer & { el: SpringAnimatable } =>
    animatable(layer.el),
  );
  let animations: SpringAnimation[] = [];
  let startedAt = 0;

  const at = (ms: number): SpringState => {
    if (ms >= duration) return { value: [...targets], velocity: channels.map(() => 0) };
    const sampled = channels.map((c) =>
      evaluateSpring(preset, c.from - c.to, c.velocity, ms / 1000),
    );
    return {
      value: sampled.map(([x], i) => (targets[i] ?? 0) + x),
      velocity: sampled.map(([, v]) => v),
    };
  };

  const elapsed = () => {
    const time = animations[0]?.currentTime;
    const wallMs = typeof time === "number" ? time : performance.now() - startedAt;
    return wallMs * playbackRate;
  };

  const release = () => {
    const running = animations;
    animations = [];
    for (const animation of running) {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
    }
  };

  const handle: WaapiSpringHandle = {
    duration,
    target: () => [...targets],
    state: () => (animations.length > 0 ? at(elapsed()) : at(duration)),
    isRunning: () => animations.length > 0,
    stop() {
      const live = handle.state();
      release();
      return live;
    },
  };

  const reduced = (options.reducedMotion ?? prefersReducedMotion)();
  if (duration === 0 || reduced || layers.length === 0) {
    options.onRest?.();
    return handle;
  }

  const count = Math.max(1, Math.round(duration / 1000 / FRAME_SEC));
  const samples = Array.from({ length: count + 1 }, (_, i) => at((i / count) * duration).value);

  const wallDuration = Math.max(1, Math.round(duration / playbackRate));
  const timing: KeyframeAnimationOptions = {
    duration: wallDuration,
    easing: "linear",
    fill: "none",
  };
  startedAt = performance.now();
  animations = layers.map((layer) =>
    layer.el.animate(
      samples.map((values) => layer.pose(values)),
      layer.pseudoElement ? { ...timing, pseudoElement: layer.pseudoElement } : timing,
    ),
  );
  const firstAnim = animations[0];
  if (firstAnim) {
    const settle = () => {
      if (animations.length === 0) return;
      release();
      options.onRest?.();
    };
    firstAnim.onfinish = settle;
    firstAnim.oncancel = settle;
  }
  return handle;
}

type SpringSlot = ReturnType<typeof createSpringSlot>;

export function createSpringSlot() {
  let running: WaapiSpringHandle | null = null;

  const stop = () => {
    const live = running?.stop() ?? null;
    running = null;
    return live;
  };

  return {
    play(options: WaapiSpringOptions) {
      stop();
      const next = animateSpring({
        ...options,
        onRest: () => {
          running = null;
          options.onRest?.();
        },
      });
      if (next.isRunning()) running = next;
      return next;
    },
    current: () => running,
    stop,
  };
}

interface OverlaySpringOptions {
  slot: SpringSlot;
  open: boolean;
  preset: SpringPreset;
  launch?: boolean;
  layers: readonly SpringLayer[];
  reducedMotion?: () => boolean;
  onStart?: () => void;
  onRest?: () => void;
}

export function playOverlaySpring(options: OverlaySpringOptions): WaapiSpringHandle | null {
  const target = options.open ? 1 : 0;
  const current = options.slot.current();
  if (current?.target()[0] === target) return null;
  const interrupted = options.slot.stop();
  const from = interrupted
    ? (interrupted.value[0] ?? (options.open ? 0 : 1))
    : options.open
      ? 0
      : 1;
  const velocity = interrupted
    ? (interrupted.velocity[0] ?? 0)
    : options.launch
      ? launchVelocity(options.preset, from, target)
      : 0;
  options.onStart?.();
  return options.slot.play({
    channels: [{ from, to: target, velocity, rest: target === 0 ? REST_OVERLAY : REST_UNIT }],
    layers: options.layers,
    preset: options.preset,
    reducedMotion: options.reducedMotion ?? prefersReducedMotion,
    onRest: options.onRest,
  });
}
