import {
  DRAG_HYSTERESIS_PX,
  invertRubberband,
  rubberband,
  rubberbandSlope,
} from "../motion/gestureMath";
import { clampUnit } from "../math";
import {
  projectMomentum,
  REST_PX,
  REST_UNIT,
  type SpringChannel,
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
export const CLIP_MIN_INSET_PX = 0.5;
export const TAP_SLOP_PX = 4;
export const FALLBACK_DISMISS_SCALE = 0.9;
export const FALLBACK_FADE_IN_SCALE = 0.96;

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
const SWIPE_LOCK_RATIO = 0.75;

function safeFinite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function safeNonNeg(value: number, fallback = 0): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function safeMin(value: number, min: number): number {
  return Number.isFinite(value) ? Math.max(min, value) : min;
}

function safeUnit(value: number, fallback = 0): number {
  return Number.isFinite(value) ? clampUnit(value) : fallback;
}

function safeRect(box: Rect): Rect {
  return {
    left: safeFinite(box.left),
    top: safeFinite(box.top),
    width: safeNonNeg(box.width),
    height: safeNonNeg(box.height),
  };
}

export function containRect(natural: Size, box: Rect, upscale: boolean): Rect {
  const safeBox = safeRect(box);
  if (
    !Number.isFinite(natural.width) ||
    !Number.isFinite(natural.height) ||
    natural.width <= 0 ||
    natural.height <= 0
  ) {
    return safeBox;
  }
  const fit = Math.min(safeBox.width / natural.width, safeBox.height / natural.height);
  const scale = upscale ? fit : Math.min(1, fit);
  if (!Number.isFinite(scale) || scale < 0) return safeBox;
  const width = natural.width * scale;
  const height = natural.height * scale;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return safeBox;
  const left = safeBox.left + (safeBox.width - width) / 2;
  const top = safeBox.top + (safeBox.height - height) / 2;
  if (!Number.isFinite(left) || !Number.isFinite(top)) return safeBox;
  return {
    left,
    top,
    width: Math.max(0, width),
    height: Math.max(0, height),
  };
}

export function sourceFitOf(objectFit: string): SourceFit {
  return objectFit === "contain" || objectFit === "scale-down" ? "contain" : "cover";
}

export function isRectVisible(rect: Rect, viewport: Size): boolean {
  if (
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height)
  ) {
    return false;
  }
  if (rect.width <= 0 || rect.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return false;
  }
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  return right > 0 && bottom > 0 && rect.left < viewport.width && rect.top < viewport.height;
}

export function sourceSpringRect(source: SourceFrame, natural: Size): SpringRectValue {
  const visible =
    source.fit === "contain" ? containRect(natural, source.rect, true) : safeRect(source.rect);
  return {
    x: visible.left,
    y: visible.top,
    w: visible.width,
    h: visible.height,
    radius: safeNonNeg(source.radius),
  };
}

export function targetSpringRect(target: Rect, radius: number): SpringRectValue {
  const safe = safeRect(target);
  return {
    x: safe.left,
    y: safe.top,
    w: safe.width,
    h: safe.height,
    radius: safeNonNeg(radius),
  };
}

export function poseToSpringRect(pose: PanState, target: Rect, radius: number): SpringRectValue {
  const safeTarget = safeRect(target);
  const scale = safeNonNeg(pose.scale, 1);
  const rawW = safeTarget.width * scale;
  const rawH = safeTarget.height * scale;
  const w = safeMin(rawW, 1);
  const h = safeMin(rawH, 1);
  const x = safeTarget.left + safeTarget.width / 2 + safeFinite(pose.x) - w / 2;
  const y = safeTarget.top + safeTarget.height / 2 + safeFinite(pose.y) - h / 2;
  return {
    x: safeFinite(x),
    y: safeFinite(y),
    w,
    h,
    radius: safeNonNeg(safeNonNeg(radius) * scale),
  };
}

export function transformSpringRect(
  baseRect: SpringRectValue,
  basePose: PanState,
  currentPose: PanState,
): SpringRectValue {
  const bx = safeFinite(baseRect.x);
  const by = safeFinite(baseRect.y);
  const bw = safeNonNeg(baseRect.w);
  const bh = safeNonNeg(baseRect.h);
  const br = safeNonNeg(baseRect.radius);
  const denom = safeMin(basePose.scale, 1e-4);
  const ratio = safeNonNeg(currentPose.scale / denom, 1);
  const w = safeMin(bw * ratio, 1);
  const h = safeMin(bh * ratio, 1);
  const x = bx + bw / 2 + (safeFinite(currentPose.x) - safeFinite(basePose.x)) - w / 2;
  const y = by + bh / 2 + (safeFinite(currentPose.y) - safeFinite(basePose.y)) - h / 2;
  return {
    x: safeFinite(x),
    y: safeFinite(y),
    w,
    h,
    radius: safeNonNeg(br * ratio),
  };
}

export function springRectToPose(rect: SpringRectValue, target: Rect): FlightPose {
  const safeTarget = safeRect(target);
  const tw = Math.max(1, safeTarget.width);
  const th = Math.max(1, safeTarget.height);
  const w = safeMin(rect.w, 1);
  const h = safeMin(rect.h, 1);
  const rx = safeFinite(rect.x);
  const ry = safeFinite(rect.y);
  const scale = safeMin(Math.max(w / tw, h / th), 1e-4);
  return {
    x: safeFinite(rx + w / 2 - (safeTarget.left + tw / 2)),
    y: safeFinite(ry + h / 2 - (safeTarget.top + th / 2)),
    scale,
    insetX: safeNonNeg((tw - w / scale) / 2),
    insetY: safeNonNeg((th - h / scale) / 2),
    radius: safeNonNeg(safeNonNeg(rect.radius) / scale),
  };
}

export function fallbackDismissRect(
  rect: SpringRectValue,
  scaleFactor = FALLBACK_DISMISS_SCALE,
): SpringRectValue {
  const rx = safeFinite(rect.x);
  const ry = safeFinite(rect.y);
  const rw = safeNonNeg(rect.w);
  const rh = safeNonNeg(rect.h);
  const rr = safeNonNeg(rect.radius);
  const factor = safeNonNeg(scaleFactor, FALLBACK_DISMISS_SCALE);
  const w = safeMin(rw * factor, 1);
  const h = safeMin(rh * factor, 1);
  return {
    x: safeFinite(rx + (rw - w) / 2),
    y: safeFinite(ry + (rh - h) / 2),
    w,
    h,
    radius: safeNonNeg(rr * factor),
  };
}

export function poseTransform({ x, y, scale }: PanState): string {
  return `translate3d(${safeFinite(x).toFixed(2)}px, ${safeFinite(y).toFixed(2)}px, 0) scale(${safeNonNeg(scale, 1).toFixed(4)})`;
}

export function insetClip(insetX: number, insetY: number, radius: number): string {
  return `inset(${safeNonNeg(insetY).toFixed(2)}px ${safeNonNeg(insetX).toFixed(2)}px round ${safeNonNeg(radius).toFixed(2)}px)`;
}

export function hasClipInset({ insetX, insetY }: { insetX: number; insetY: number }): boolean {
  return safeNonNeg(insetX) >= CLIP_MIN_INSET_PX || safeNonNeg(insetY) >= CLIP_MIN_INSET_PX;
}

export interface SwipeGrab {
  pose: PanState;
  anchorX: number;
  anchorY: number;
}

export function swipeProgress(dy: number, height: number): number {
  if (Number.isNaN(dy)) return 0;
  const absDy = Math.abs(dy);
  if (!Number.isFinite(absDy)) return 1;
  const denom = safeMin(height * SWIPE_FULL_RATIO, 1);
  return Math.min(1, absDy / denom);
}

export function swipeDismissPose(
  grab: SwipeGrab,
  dx: number,
  dy: number,
  height: number,
): PanState {
  const shrink = 1 - (1 - SWIPE_MIN_SCALE) * swipeProgress(dy, height);
  const baseScale = safeNonNeg(grab.pose.scale, 1);
  const scale = safeNonNeg(baseScale * shrink, SWIPE_MIN_SCALE);
  return {
    scale,
    x: safeFinite(
      safeFinite(grab.pose.x) + safeFinite(dx) + safeFinite(grab.anchorX) * (1 - shrink),
    ),
    y: safeFinite(
      safeFinite(grab.pose.y) + safeFinite(dy) + safeFinite(grab.anchorY) * (1 - shrink),
    ),
  };
}

export function dismissDragPose(
  grab: SwipeGrab,
  dx: number,
  dy: number,
  height: number,
  baseScrim = 1,
): { pose: PanState; scrim: number } {
  const scrimScale = safeUnit(baseScrim, 1);
  const safeDy = safeFinite(dy);
  if (safeDy >= 0) {
    return {
      pose: swipeDismissPose(grab, dx, safeDy, height),
      scrim: safeUnit(scrimScale * (1 - swipeProgress(safeDy, height))),
    };
  }
  const dampedY = -rubberband(
    -safeDy,
    safeMin(height * UPWARD_RUBBERBAND_RATIO, UPWARD_RUBBERBAND_MIN_PX),
  );
  return {
    pose: {
      scale: safeNonNeg(grab.pose.scale, 1),
      x: safeFinite(safeFinite(grab.pose.x) + safeFinite(dx)),
      y: safeFinite(safeFinite(grab.pose.y) + dampedY),
    },
    scrim: scrimScale,
  };
}

export function shouldDismissLightboxDrag(
  dy: number,
  vyPxPerSec: number,
  viewportHeight: number,
): boolean {
  if (!Number.isFinite(dy) || !Number.isFinite(vyPxPerSec)) return false;
  if (dy <= 0 || vyPxPerSec < -DISMISS_REVERSE_VELOCITY_PX_S) return false;
  const scaled = Number.isFinite(viewportHeight)
    ? viewportHeight * DISMISS_DRAG_RATIO
    : DISMISS_DRAG_MAX_THRESHOLD_PX;
  const threshold = Math.max(
    DISMISS_DRAG_MIN_THRESHOLD_PX,
    Math.min(DISMISS_DRAG_MAX_THRESHOLD_PX, scaled),
  );
  if (dy >= threshold) return true;
  return dy > DISMISS_DRAG_MIN_PX && projectMomentum(dy, vyPxPerSec) >= threshold;
}

export function carouselStride(width: number): number {
  return safeMin(width, 1) + CAROUSEL_GAP_PX;
}

function carouselRubberbandDimension(stride: number): number {
  const safeStride = safeMin(stride, 1);
  return Math.max(1, Math.min(safeStride * CAROUSEL_RUBBERBAND_RATIO, CAROUSEL_RUBBERBAND_MAX_PX));
}

export function carouselOffset(
  rawDx: number,
  index: number,
  count: number,
  stride: number,
): number {
  if (!Number.isFinite(rawDx)) return 0;
  const dim = carouselRubberbandDimension(stride);
  if (!Number.isFinite(count) || count <= 1) return rubberband(rawDx, dim);
  const idx = safeFinite(index);
  if (idx <= 0 && rawDx > 0) return rubberband(rawDx, dim);
  if (idx >= count - 1 && rawDx < 0) return -rubberband(-rawDx, dim);
  return rawDx;
}

export function invertCarouselOffset(
  displayedOffset: number,
  index: number,
  count: number,
  stride: number,
): number {
  if (!Number.isFinite(displayedOffset)) return 0;
  const idx = safeFinite(index);
  const safeCount = Number.isFinite(count) ? count : 0;
  const inLeftBound = (safeCount <= 1 || idx <= 0) && displayedOffset > 0;
  const inRightBound = (safeCount <= 1 || idx >= safeCount - 1) && displayedOffset < 0;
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
  if (!Number.isFinite(vxPxPerSec)) return 0;
  if (!Number.isFinite(rawDx)) return vxPxPerSec;
  const idx = safeFinite(index);
  const safeCount = Number.isFinite(count) ? count : 0;
  const pushingLeftBound = idx <= 0 && rawDx > 0 && vxPxPerSec > 0;
  const pushingRightBound = idx >= safeCount - 1 && rawDx < 0 && vxPxPerSec < 0;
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
  if (
    !Number.isFinite(offsetPx) ||
    !Number.isFinite(vxPxPerSec) ||
    !Number.isFinite(stridePx) ||
    !Number.isFinite(index) ||
    !Number.isFinite(count) ||
    count <= 1 ||
    stridePx <= 0
  ) {
    return 0;
  }
  const threshold = Math.min(stridePx * CAROUSEL_SNAP_RATIO, CAROUSEL_SNAP_MAX_PX);
  const projected = projectMomentum(offsetPx, vxPxPerSec);
  if (projected <= -threshold && index < count - 1 && (offsetPx < 0 || vxPxPerSec < 0)) return 1;
  if (projected >= threshold && index > 0 && (offsetPx > 0 || vxPxPerSec > 0)) return -1;
  return 0;
}

export function visibleSlideIndices(index: number, count: number): number[] {
  if (!Number.isFinite(count) || count <= 0) return [];
  const total = Math.floor(count);
  if (total <= 0) return [];
  const raw = Number.isFinite(index) ? Math.trunc(index) : 0;
  const clamped = Math.max(0, Math.min(total - 1, raw));
  const out: number[] = [];
  if (clamped > 0) out.push(clamped - 1);
  out.push(clamped);
  if (clamped < total - 1) out.push(clamped + 1);
  return out;
}

export type Gesture = "none" | "pending" | "pan" | "pinch" | "swipe" | "carousel" | "ignore";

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

export const ZERO_SPRING_RECT: SpringRectValue = { x: 0, y: 0, w: 0, h: 0, radius: 0 };

export function rectFromValues(values: readonly number[]): SpringRectValue {
  return {
    x: safeFinite(values[0] ?? 0),
    y: safeFinite(values[1] ?? 0),
    w: safeNonNeg(values[2] ?? 1, 1),
    h: safeNonNeg(values[3] ?? 1, 1),
    radius: safeNonNeg(values[4] ?? 0),
  };
}

export interface LightboxFlightFrame {
  pose: FlightPose;
  clip: string | null;
  borderRadius: number | null;
  scrim: number;
  opacity: number;
}

export function flightFrameFromValues(
  values: readonly number[],
  target: Rect,
  useClip: boolean,
): LightboxFlightFrame {
  const pose = springRectToPose(rectFromValues(values), target);
  const clip =
    useClip && hasClipInset(pose) ? insetClip(pose.insetX, pose.insetY, pose.radius) : null;
  return {
    pose,
    clip,
    borderRadius: clip === null ? pose.radius : null,
    scrim: safeUnit(values[5] ?? 0, 0),
    opacity: safeUnit(values[6] ?? 1, 1),
  };
}

export function flightImgLayerPose(
  values: readonly number[],
  target: Rect,
  useClip: boolean,
): Record<string, string> {
  const pose = springRectToPose(rectFromValues(values), target);
  const opacity = safeUnit(values[6] ?? 1, 1).toFixed(3);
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
}

export function buildFlightChannels(
  from: SpringRectValue,
  to: SpringRectValue,
  velocity: Partial<SpringRectValue>,
  scrimFrom: number,
  scrimTo: number,
  scrimVel: number,
  opacityFrom: number,
  opacityTo: number,
  opacityVel: number,
): SpringChannel[] {
  return [
    { from: from.x, to: to.x, velocity: velocity.x ?? 0, rest: REST_PX },
    { from: from.y, to: to.y, velocity: velocity.y ?? 0, rest: REST_PX },
    { from: from.w, to: to.w, velocity: velocity.w ?? 0, rest: REST_PX },
    { from: from.h, to: to.h, velocity: velocity.h ?? 0, rest: REST_PX },
    { from: from.radius, to: to.radius, velocity: velocity.radius ?? 0, rest: REST_PX },
    { from: scrimFrom, to: scrimTo, velocity: scrimVel, rest: REST_UNIT },
    { from: opacityFrom, to: opacityTo, velocity: opacityVel, rest: REST_UNIT },
  ];
}

export function lightboxWheel(e: WheelInput, zoomed: boolean, revealed: boolean): WheelIntent {
  return revealed ? classifyWheel(e, zoomed) : { kind: "none" };
}
