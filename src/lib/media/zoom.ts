import { rubberband } from "../motion/gestureMath";

const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
export const FIT_VIEW: PanState = { scale: 1, x: 0, y: 0 };
export const DOUBLE_TAP_SCALE = 2.5;
export const KEY_ZOOM_STEP = 1.5;
const KEY_PAN_MIN_PX = 80;
const KEY_PAN_VIEWPORT_RATIO = 0.15;
const EDGE_EPSILON_PX = 0.5;
const WHEEL_STEP = Math.exp(0.35);
const WHEEL_PINCH_RATE = 0.01;
const WHEEL_TICK_PX = 50;
const ZOOMED_EPSILON = 1.01;

export interface PanState {
  scale: number;
  x: number;
  y: number;
}

function safeNum(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function safeNonNeg(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

export function clampPan(
  x: number,
  y: number,
  scale: number,
  viewportW: number,
  viewportH: number,
  contentW = viewportW,
  contentH = viewportH,
): { x: number; y: number } {
  if (!Number.isFinite(scale) || scale <= 1.001) return { x: 0, y: 0 };
  const vw = safeNonNeg(viewportW);
  const vh = safeNonNeg(viewportH);
  const cw = safeNonNeg(contentW);
  const ch = safeNonNeg(contentH);
  const rawMaxX = (cw * scale - vw) / 2;
  const rawMaxY = (ch * scale - vh) / 2;
  const maxX = Number.isFinite(rawMaxX) ? Math.max(0, rawMaxX) : 0;
  const maxY = Number.isFinite(rawMaxY) ? Math.max(0, rawMaxY) : 0;
  return {
    x: Math.min(maxX, Math.max(-maxX, safeNum(x))),
    y: Math.min(maxY, Math.max(-maxY, safeNum(y))),
  };
}

export function pinchZoomFromStart(
  startView: PanState,
  startOffsetX: number,
  startOffsetY: number,
  curOffsetX: number,
  curOffsetY: number,
  scaleFactor: number,
  viewportW: number,
  viewportH: number,
  contentW = viewportW,
  contentH = viewportH,
): PanState {
  const startScale =
    Number.isFinite(startView.scale) && startView.scale > 0 ? startView.scale : MIN_ZOOM;
  const nextScale = clampScale(startScale * scaleFactor);
  if (nextScale <= 1.001) {
    return { scale: 1, x: 0, y: 0 };
  }
  const ratio = nextScale / startScale;
  const rawX = safeNum(curOffsetX) - (safeNum(startOffsetX) - safeNum(startView.x)) * ratio;
  const rawY = safeNum(curOffsetY) - (safeNum(startOffsetY) - safeNum(startView.y)) * ratio;
  const clamped = clampPan(rawX, rawY, nextScale, viewportW, viewportH, contentW, contentH);
  return { scale: nextScale, x: clamped.x, y: clamped.y };
}

export interface Viewport {
  vw: number;
  vh: number;
  cw: number;
  ch: number;
}

export function isZoomed(view: PanState): boolean {
  return view.scale > ZOOMED_EPSILON;
}

export function panByKey(view: PanState, key: string, viewport: Viewport): PanState | null {
  if (!isZoomed(view)) return null;
  const minDim = Math.min(safeNonNeg(viewport.vw), safeNonNeg(viewport.vh));
  const step = Math.max(KEY_PAN_MIN_PX, Math.round(minDim * KEY_PAN_VIEWPORT_RATIO));
  let dx = 0;
  let dy = 0;
  if (key === "ArrowLeft") dx = step;
  else if (key === "ArrowRight") dx = -step;
  else if (key === "ArrowUp") dy = step;
  else if (key === "ArrowDown") dy = -step;
  else return null;
  return settleView({ ...view, x: safeNum(view.x) + dx, y: safeNum(view.y) + dy }, viewport);
}

function panBounds(scale: number, { vw, vh, cw, ch }: Viewport): { maxX: number; maxY: number } {
  if (!Number.isFinite(scale) || scale <= 1.001) return { maxX: 0, maxY: 0 };
  const rawMaxX = (safeNonNeg(cw) * scale - safeNonNeg(vw)) / 2;
  const rawMaxY = (safeNonNeg(ch) * scale - safeNonNeg(vh)) / 2;
  return {
    maxX: Number.isFinite(rawMaxX) ? Math.max(0, rawMaxX) : 0,
    maxY: Number.isFinite(rawMaxY) ? Math.max(0, rawMaxY) : 0,
  };
}

function elasticAxis(value: number, max: number, dimension: number): number {
  const safeVal = safeNum(value);
  const dim = safeNonNeg(dimension);
  if (safeVal > max) return max + rubberband(safeVal - max, dim);
  if (safeVal < -max) return -max - rubberband(-max - safeVal, dim);
  return safeVal;
}

export function elasticPan(
  x: number,
  y: number,
  scale: number,
  viewport: Viewport,
): { x: number; y: number } {
  const { maxX, maxY } = panBounds(scale, viewport);
  return { x: elasticAxis(x, maxX, viewport.vw), y: elasticAxis(y, maxY, viewport.vh) };
}

export function elasticScale(raw: number): number {
  if (!Number.isFinite(raw)) return MIN_ZOOM;
  if (raw < MIN_ZOOM) return Math.max(1e-4, MIN_ZOOM - rubberband(MIN_ZOOM - raw, MIN_ZOOM));
  if (raw > MAX_ZOOM) return MAX_ZOOM + rubberband(raw - MAX_ZOOM, MAX_ZOOM);
  return raw;
}

export function pinchZoomElastic(
  startView: PanState,
  startOffsetX: number,
  startOffsetY: number,
  curOffsetX: number,
  curOffsetY: number,
  scaleFactor: number,
  viewport: Viewport,
): PanState {
  const startScale =
    Number.isFinite(startView.scale) && startView.scale > 0 ? startView.scale : MIN_ZOOM;
  const scale = elasticScale(startScale * scaleFactor);
  const ratio = scale / startScale;
  const rawX = safeNum(curOffsetX) - (safeNum(startOffsetX) - safeNum(startView.x)) * ratio;
  const rawY = safeNum(curOffsetY) - (safeNum(startOffsetY) - safeNum(startView.y)) * ratio;
  return { scale, ...elasticPan(rawX, rawY, scale, viewport) };
}

export function settleView(view: PanState, viewport: Viewport): PanState {
  if (!Number.isFinite(view.scale) || view.scale <= MIN_ZOOM + 0.001) return FIT_VIEW;
  const scale = Math.min(MAX_ZOOM, view.scale);
  const ratio = scale / view.scale;
  const { x, y } = clampPan(
    safeNum(view.x) * ratio,
    safeNum(view.y) * ratio,
    scale,
    viewport.vw,
    viewport.vh,
    viewport.cw,
    viewport.ch,
  );
  return { scale, x, y };
}

export function isSettled(view: PanState, viewport: Viewport): boolean {
  const settled = settleView(view, viewport);
  return (
    Math.abs(settled.scale - view.scale) < 0.001 &&
    Math.abs(settled.x - view.x) < 0.5 &&
    Math.abs(settled.y - view.y) < 0.5
  );
}

type PanRelease =
  | { kind: "settle" }
  | { kind: "rest" }
  | { kind: "rebound" }
  | { kind: "coast"; vx: number; vy: number };

export function planPanRelease(
  raw: { x: number; y: number },
  velocity: { x: number; y: number },
  scale: number,
  viewport: Viewport,
  minSpeed: number,
): PanRelease {
  if (!Number.isFinite(scale) || scale > MAX_ZOOM || scale < MIN_ZOOM) return { kind: "settle" };
  const { maxX, maxY } = panBounds(scale, viewport);
  const outX = Math.abs(safeNum(raw.x)) > maxX + EDGE_EPSILON_PX;
  const outY = Math.abs(safeNum(raw.y)) > maxY + EDGE_EPSILON_PX;
  const vx = outX ? 0 : safeNum(velocity.x);
  const vy = outY ? 0 : safeNum(velocity.y);
  const threshold = Number.isFinite(minSpeed) && minSpeed >= 0 ? minSpeed : 0;
  if (Math.hypot(vx, vy) >= threshold) return { kind: "coast", vx, vy };
  return outX || outY ? { kind: "rebound" } : { kind: "rest" };
}

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
}

export type WheelIntent =
  | { kind: "pinch"; factor: number }
  | { kind: "step"; factor: number }
  | { kind: "pan"; dx: number; dy: number }
  | { kind: "none" };

export function classifyWheel(e: WheelInput, zoomed: boolean): WheelIntent {
  const deltaX = safeNum(e.deltaX);
  const deltaY = safeNum(e.deltaY);
  if (e.ctrlKey || e.metaKey) {
    const px = e.deltaMode === 0 ? deltaY : deltaY * 16;
    const clamped = Math.max(-50, Math.min(50, px));
    return { kind: "pinch", factor: Math.exp(-clamped * WHEEL_PINCH_RATE) };
  }
  const step = (): WheelIntent =>
    deltaY === 0
      ? { kind: "none" }
      : { kind: "step", factor: deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP };
  if (e.deltaMode !== 0) return step();
  if (zoomed) return { kind: "pan", dx: -deltaX, dy: -deltaY };
  if (deltaX === 0 && Math.abs(deltaY) >= WHEEL_TICK_PX) return step();
  return { kind: "none" };
}
