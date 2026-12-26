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

export function containRect(natural: Size, box: Rect, upscale: boolean): Rect {
  const bw = Math.max(0, box.width);
  const bh = Math.max(0, box.height);
  if (natural.width <= 0 || natural.height <= 0) {
    return { left: box.left, top: box.top, width: bw, height: bh };
  }
  const fit = Math.min(bw / natural.width, bh / natural.height);
  const scale = upscale ? fit : Math.min(1, fit);
  const width = natural.width * scale;
  const height = natural.height * scale;
  return {
    left: box.left + (bw - width) / 2,
    top: box.top + (bh - height) / 2,
    width,
    height,
  };
}

export function sourceFitOf(objectFit: string): SourceFit {
  return objectFit === "contain" || objectFit === "scale-down" ? "contain" : "cover";
}

export function isRectVisible(rect: Rect, viewport: Size): boolean {
  if (rect.width <= 0 || rect.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return false;
  }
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

export function hasClipInset({ insetX, insetY }: { insetX: number; insetY: number }): boolean {
  return insetX >= CLIP_MIN_INSET_PX || insetY >= CLIP_MIN_INSET_PX;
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
    x: values[0] ?? 0,
    y: values[1] ?? 0,
    w: values[2] ?? 1,
    h: values[3] ?? 1,
    radius: values[4] ?? 0,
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
    scrim: clampUnit(values[5] ?? 0),
    opacity: clampUnit(values[6] ?? 1),
  };
}

export function flightImgLayerPose(
  values: readonly number[],
  target: Rect,
  useClip: boolean,
): Record<string, string> {
  const pose = springRectToPose(rectFromValues(values), target);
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
