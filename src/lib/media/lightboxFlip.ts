import {
  DRAG_HYSTERESIS_PX,
  invertRubberband,
  rubberband,
  rubberbandSlope,
} from "../motion/gestureMath";
import { clampUnit } from "../math";
import {
  createSpringSlot,
  projectMomentum,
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
import { classifyWheel, type PanState, type WheelInput, type WheelIntent } from "./zoom";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

type SourceFit = "cover" | "contain";

export interface SourceFrame {
  rect: Rect;
  fit: SourceFit;
  radius: number;
}

export interface FlightPose extends PanState {
  insetX: number;
  insetY: number;
  radius: number;
}

export const SWIPE_MIN_SCALE = 0.75;
export const CAROUSEL_GAP_PX = 24;
const DISMISS_DRAG_MIN_PX = 14;
const DISMISS_DRAG_MIN_THRESHOLD_PX = 80;
const DISMISS_DRAG_MAX_THRESHOLD_PX = 180;
const DISMISS_DRAG_RATIO = 0.22;
const DISMISS_REVERSE_VELOCITY_PX_S = 250;

const SWIPE_FULL_RATIO = 0.5;
const CAROUSEL_SNAP_RATIO = 0.35;
const CAROUSEL_SNAP_MAX_PX = 220;
const CAROUSEL_RUBBERBAND_MAX_PX = 220;
const CAROUSEL_RUBBERBAND_RATIO = 0.45;
const UPWARD_RUBBERBAND_MIN_PX = 120;
const UPWARD_RUBBERBAND_RATIO = 0.25;
const FALLBACK_DISMISS_SCALE = 0.9;
const FALLBACK_FADE_IN_SCALE = 0.96;

export function containRect(natural: Size, box: Rect, upscale: boolean): Rect {
  if (natural.width <= 0 || natural.height <= 0) return box;
  const fit = Math.min(box.width / natural.width, box.height / natural.height);
  const scale = upscale ? fit : Math.min(1, fit);
  const width = natural.width * scale;
  const height = natural.height * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

export function sourceFitOf(objectFit: string): SourceFit {
  return objectFit === "contain" || objectFit === "scale-down" ? "contain" : "cover";
}

export function isRectVisible(rect: Rect, viewport: Size): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  return right > 0 && bottom > 0 && rect.left < viewport.width && rect.top < viewport.height;
}

export function sourceSpringRect(source: SourceFrame, natural: Size): SpringRectValue {
  const visible = source.fit === "contain" ? containRect(natural, source.rect, true) : source.rect;
  return {
    x: visible.left,
    y: visible.top,
    w: visible.width,
    h: visible.height,
    radius: Math.max(0, source.radius),
  };
}

export function targetSpringRect(target: Rect, radius: number): SpringRectValue {
  return {
    x: target.left,
    y: target.top,
    w: target.width,
    h: target.height,
    radius: Math.max(0, radius),
  };
}

export function poseToSpringRect(pose: PanState, target: Rect, radius: number): SpringRectValue {
  const w = Math.max(1, target.width * pose.scale);
  const h = Math.max(1, target.height * pose.scale);
  return {
    x: target.left + target.width / 2 + pose.x - w / 2,
    y: target.top + target.height / 2 + pose.y - h / 2,
    w,
    h,
    radius: Math.max(0, radius * pose.scale),
  };
}

export function transformSpringRect(
  baseRect: SpringRectValue,
  basePose: PanState,
  currentPose: PanState,
): SpringRectValue {
  const ratio = currentPose.scale / Math.max(1e-4, basePose.scale);
  const w = Math.max(1, baseRect.w * ratio);
  const h = Math.max(1, baseRect.h * ratio);
  return {
    x: baseRect.x + baseRect.w / 2 + (currentPose.x - basePose.x) - w / 2,
    y: baseRect.y + baseRect.h / 2 + (currentPose.y - basePose.y) - h / 2,
    w,
    h,
    radius: Math.max(0, baseRect.radius * ratio),
  };
}

export function springRectToPose(rect: SpringRectValue, target: Rect): FlightPose {
  const tw = Math.max(1, target.width);
  const th = Math.max(1, target.height);
  const w = Math.max(1, rect.w);
  const h = Math.max(1, rect.h);
  const scale = Math.max(1e-4, Math.max(w / tw, h / th));
  return {
    x: rect.x + w / 2 - (target.left + tw / 2),
    y: rect.y + h / 2 - (target.top + th / 2),
    scale,
    insetX: Math.max(0, (tw - w / scale) / 2),
    insetY: Math.max(0, (th - h / scale) / 2),
    radius: Math.max(0, rect.radius / scale),
  };
}

export function fallbackDismissRect(
  rect: SpringRectValue,
  scaleFactor = FALLBACK_DISMISS_SCALE,
): SpringRectValue {
  const w = Math.max(1, rect.w * scaleFactor);
  const h = Math.max(1, rect.h * scaleFactor);
  return {
    x: rect.x + (rect.w - w) / 2,
    y: rect.y + (rect.h - h) / 2,
    w,
    h,
    radius: Math.max(0, rect.radius * scaleFactor),
  };
}

export function poseTransform({ x, y, scale }: PanState): string {
  return `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
}

export function insetClip(insetX: number, insetY: number, radius: number): string {
  return `inset(${insetY.toFixed(2)}px ${insetX.toFixed(2)}px round ${radius.toFixed(2)}px)`;
}

export interface SwipeGrab {
  pose: PanState;
  anchorX: number;
  anchorY: number;
}

export function swipeProgress(dy: number, height: number): number {
  return Math.min(1, Math.abs(dy) / Math.max(1, height * SWIPE_FULL_RATIO));
}

export function swipeDismissPose(
  grab: SwipeGrab,
  dx: number,
  dy: number,
  height: number,
): PanState {
  const shrink = 1 - (1 - SWIPE_MIN_SCALE) * swipeProgress(dy, height);
  const scale = grab.pose.scale * shrink;
  return {
    scale,
    x: grab.pose.x + dx + grab.anchorX * (1 - shrink),
    y: grab.pose.y + dy + grab.anchorY * (1 - shrink),
  };
}

export function dismissDragPose(
  grab: SwipeGrab,
  dx: number,
  dy: number,
  height: number,
  baseScrim = 1,
): { pose: PanState; scrim: number } {
  const scrimScale = clampUnit(baseScrim);
  if (dy >= 0) {
    return {
      pose: swipeDismissPose(grab, dx, dy, height),
      scrim: clampUnit(scrimScale * (1 - swipeProgress(dy, height))),
    };
  }
  const dampedY = -rubberband(
    -dy,
    Math.max(UPWARD_RUBBERBAND_MIN_PX, height * UPWARD_RUBBERBAND_RATIO),
  );
  return {
    pose: { scale: grab.pose.scale, x: grab.pose.x + dx, y: grab.pose.y + dampedY },
    scrim: scrimScale,
  };
}

export function shouldDismissLightboxDrag(
  dy: number,
  vyPxPerSec: number,
  viewportHeight: number,
): boolean {
  if (dy <= 0 || vyPxPerSec < -DISMISS_REVERSE_VELOCITY_PX_S) return false;
  const threshold = Math.max(
    DISMISS_DRAG_MIN_THRESHOLD_PX,
    Math.min(DISMISS_DRAG_MAX_THRESHOLD_PX, viewportHeight * DISMISS_DRAG_RATIO),
  );
  if (dy >= threshold) return true;
  return dy > DISMISS_DRAG_MIN_PX && projectMomentum(dy, vyPxPerSec) >= threshold;
}

export function carouselStride(width: number): number {
  return Math.max(1, width) + CAROUSEL_GAP_PX;
}

function carouselRubberbandDimension(stride: number): number {
  return Math.max(1, Math.min(stride * CAROUSEL_RUBBERBAND_RATIO, CAROUSEL_RUBBERBAND_MAX_PX));
}

export function carouselOffset(
  rawDx: number,
  index: number,
  count: number,
  stride: number,
): number {
  const dim = carouselRubberbandDimension(stride);
  if (count <= 1) return rubberband(rawDx, dim);
  if (index <= 0 && rawDx > 0) return rubberband(rawDx, dim);
  if (index >= count - 1 && rawDx < 0) return -rubberband(-rawDx, dim);
  return rawDx;
}

export function invertCarouselOffset(
  displayedOffset: number,
  index: number,
  count: number,
  stride: number,
): number {
  const inLeftBound = (count <= 1 || index <= 0) && displayedOffset > 0;
  const inRightBound = (count <= 1 || index >= count - 1) && displayedOffset < 0;
  if (!inLeftBound && !inRightBound) return displayedOffset;
  return invertRubberband(displayedOffset, carouselRubberbandDimension(stride));
}

export function carouselBoundaryVelocity(
  rawDx: number,
  vxPxPerSec: number,
  index: number,
  count: number,
  stride: number,
): number {
  const pushingLeftBound = index <= 0 && rawDx > 0 && vxPxPerSec > 0;
  const pushingRightBound = index >= count - 1 && rawDx < 0 && vxPxPerSec < 0;
  if (!pushingLeftBound && !pushingRightBound) return vxPxPerSec;
  return vxPxPerSec * rubberbandSlope(rawDx, carouselRubberbandDimension(stride));
}

export function planCarouselSnap(
  offsetPx: number,
  vxPxPerSec: number,
  stridePx: number,
  index: number,
  count: number,
): -1 | 0 | 1 {
  if (count <= 1 || stridePx <= 0) return 0;
  const threshold = Math.min(stridePx * CAROUSEL_SNAP_RATIO, CAROUSEL_SNAP_MAX_PX);
  const projected = projectMomentum(offsetPx, vxPxPerSec);
  if (projected <= -threshold && index < count - 1 && (offsetPx < 0 || vxPxPerSec < 0)) return 1;
  if (projected >= threshold && index > 0 && (offsetPx > 0 || vxPxPerSec > 0)) return -1;
  return 0;
}

export function visibleSlideIndices(index: number, count: number): number[] {
  if (count <= 0) return [];
  const clamped = Math.max(0, Math.min(count - 1, index));
  const out: number[] = [];
  if (clamped > 0) out.push(clamped - 1);
  out.push(clamped);
  if (clamped < count - 1) out.push(clamped + 1);
  return out;
}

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

interface LightboxFlightFrame {
  pose: FlightPose;
  clip: string | null;
  borderRadius: number | null;
  scrim: number;
  opacity: number;
}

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

const ZERO_RECT: SpringRectValue = { x: 0, y: 0, w: 0, h: 0, radius: 0 };

function rectFrom(values: readonly number[]): SpringRectValue {
  return {
    x: values[0] ?? 0,
    y: values[1] ?? 0,
    w: values[2] ?? 1,
    h: values[3] ?? 1,
    radius: values[4] ?? 0,
  };
}

export function createLightboxFlight(
  onApply: (frame: LightboxFlightFrame) => void,
  options: LightboxFlightOptions = {},
): LightboxFlightController {
  let target: Rect = { left: 0, top: 0, width: 1, height: 1 };
  let phase: FlightPhase = "idle";
  let useClip = false;

  const frameFrom = (values: readonly number[]): LightboxFlightFrame => {
    const pose = springRectToPose(rectFrom(values), target);
    const clip =
      useClip && hasClipInset(pose) ? insetClip(pose.insetX, pose.insetY, pose.radius) : null;
    return {
      pose,
      clip,
      borderRadius: clip === null ? pose.radius : null,
      scrim: clampUnit(values[5] ?? 0),
      opacity: clampUnit(values[6] ?? 1),
    };
  };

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
      rect: rectFrom(state.value),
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
        pose: (values) => {
          const pose = springRectToPose(rectFrom(values), target);
          const opacity = clampUnit(values[6] ?? 1).toFixed(3);
          return useClip
            ? {
                transform: poseTransform(pose),
                clipPath: insetClip(pose.insetX, pose.insetY, pose.radius),
                opacity,
              }
            : {
                transform: poseTransform(pose),
                borderRadius: `${pose.radius.toFixed(2)}px`,
                opacity,
              };
        },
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

  const rectChannels = (
    from: SpringRectValue,
    to: SpringRectValue,
    velocity: Partial<SpringRectValue>,
    scrimFrom: number,
    scrimTo: number,
    scrimVel: number,
    opacityFrom: number,
    opacityTo: number,
    opacityVel: number,
  ): SpringChannel[] => [
    { from: from.x, to: to.x, velocity: velocity.x ?? 0, rest: REST_PX },
    { from: from.y, to: to.y, velocity: velocity.y ?? 0, rest: REST_PX },
    { from: from.w, to: to.w, velocity: velocity.w ?? 0, rest: REST_PX },
    { from: from.h, to: to.h, velocity: velocity.h ?? 0, rest: REST_PX },
    { from: from.radius, to: to.radius, velocity: velocity.radius ?? 0, rest: REST_PX },
    { from: scrimFrom, to: scrimTo, velocity: scrimVel, rest: REST_UNIT },
    { from: opacityFrom, to: opacityTo, velocity: opacityVel, rest: REST_UNIT },
  ];

  return {
    openFrom(from, to, targetBox, opts = {}) {
      target = targetBox;
      useClip = hasClipInset(springRectToPose(from, targetBox));
      launch(
        rectChannels(from, to, ZERO_RECT, 0, 1, 0, 1, 1, 0),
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
        rectChannels(start, to, ZERO_RECT, opts.scrimFrom ?? 0, 1, 0, 0, 1, 0),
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
        ? { ...rectFrom(live.value), x: (live.value[0] ?? 0) + shiftX }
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
            : ZERO_RECT;
        const preset = opts.preset ?? (opts.velocity ? SPRING_FLICK : SPRING_UI);
        useClip =
          hasClipInset(springRectToPose(startRect, targetBox)) ||
          hasClipInset(springRectToPose(destination, targetBox));
        launch(
          rectChannels(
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
          rectChannels(
            startRect,
            fallback,
            ZERO_RECT,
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
        rectChannels(from, to, { x: velocity.vx, y: velocity.vy }, scrimFrom, 1, 0, 1, 1, 0),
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

export const CLIP_MIN_INSET_PX = 0.5;
const DECODE_WAIT_MS = 80;

export function hasClipInset({ insetX, insetY }: { insetX: number; insetY: number }): boolean {
  return insetX >= CLIP_MIN_INSET_PX || insetY >= CLIP_MIN_INSET_PX;
}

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

export type Gesture = "none" | "pending" | "pan" | "pinch" | "swipe" | "carousel" | "ignore";

export const TAP_SLOP_PX = 4;
const SWIPE_LOCK_RATIO = 0.75;

export function gestureOnPointerDown(count: number, current: Gesture, revealed: boolean): Gesture {
  if (count === 1) return "pending";
  if (count === 2) return revealed ? "pinch" : "ignore";
  return current;
}

interface DragInput {
  dx: number;
  dy: number;
  zoomed: boolean;
  revealed: boolean;
  hasMultiple?: boolean;
}

export function gestureOnDrag(
  gesture: Gesture,
  { dx, dy, zoomed, revealed, hasMultiple }: DragInput,
): Gesture {
  if (!revealed || gesture !== "pending") return gesture;
  const distance = Math.hypot(dx, dy);
  if (zoomed) return distance > TAP_SLOP_PX ? "pan" : gesture;
  if (distance < DRAG_HYSTERESIS_PX) return gesture;
  if (hasMultiple && Math.abs(dx) > Math.abs(dy)) return "carousel";
  return Math.abs(dy) >= Math.abs(dx) * SWIPE_LOCK_RATIO ? "swipe" : gesture;
}

export function lightboxWheel(e: WheelInput, zoomed: boolean, revealed: boolean): WheelIntent {
  return revealed ? classifyWheel(e, zoomed) : { kind: "none" };
}
