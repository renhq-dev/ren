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
  if (scale <= 1.001) return { x: 0, y: 0 };
  const maxX = Math.max(0, (contentW * scale - viewportW) / 2);
  const maxY = Math.max(0, (contentH * scale - viewportH) / 2);
  return {
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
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
  const startScale = startView.scale > 0 ? startView.scale : MIN_ZOOM;
  const nextScale = clampScale(startScale * scaleFactor);
  if (nextScale <= 1.001) {
    return { scale: 1, x: 0, y: 0 };
  }
  const ratio = nextScale / startScale;
  const rawX = curOffsetX - (startOffsetX - startView.x) * ratio;
  const rawY = curOffsetY - (startOffsetY - startView.y) * ratio;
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
  const step = Math.max(
    KEY_PAN_MIN_PX,
    Math.round(Math.min(viewport.vw, viewport.vh) * KEY_PAN_VIEWPORT_RATIO),
  );
  let dx = 0;
  let dy = 0;
  if (key === "ArrowLeft") dx = step;
  else if (key === "ArrowRight") dx = -step;
  else if (key === "ArrowUp") dy = step;
  else if (key === "ArrowDown") dy = -step;
  else return null;
  return settleView({ ...view, x: view.x + dx, y: view.y + dy }, viewport);
}

function panBounds(scale: number, { vw, vh, cw, ch }: Viewport): { maxX: number; maxY: number } {
  if (scale <= 1.001) return { maxX: 0, maxY: 0 };
  return {
    maxX: Math.max(0, (cw * scale - vw) / 2),
    maxY: Math.max(0, (ch * scale - vh) / 2),
  };
}

function elasticAxis(value: number, max: number, dimension: number): number {
  if (value > max) return max + rubberband(value - max, dimension);
  if (value < -max) return -max - rubberband(-max - value, dimension);
  return value;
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
  const startScale = startView.scale > 0 ? startView.scale : MIN_ZOOM;
  const scale = elasticScale(startScale * scaleFactor);
  const ratio = scale / startScale;
  const rawX = curOffsetX - (startOffsetX - startView.x) * ratio;
  const rawY = curOffsetY - (startOffsetY - startView.y) * ratio;
  return { scale, ...elasticPan(rawX, rawY, scale, viewport) };
}

export function settleView(view: PanState, viewport: Viewport): PanState {
  if (view.scale <= MIN_ZOOM + 0.001) return FIT_VIEW;
  const scale = Math.min(MAX_ZOOM, view.scale);
  const ratio = scale / view.scale;
  const { x, y } = clampPan(
    view.x * ratio,
    view.y * ratio,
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
  if (scale > MAX_ZOOM || scale < MIN_ZOOM) return { kind: "settle" };
  const { maxX, maxY } = panBounds(scale, viewport);
  const outX = Math.abs(raw.x) > maxX + EDGE_EPSILON_PX;
  const outY = Math.abs(raw.y) > maxY + EDGE_EPSILON_PX;
  const vx = outX ? 0 : velocity.x;
  const vy = outY ? 0 : velocity.y;
  if (Math.hypot(vx, vy) >= minSpeed) return { kind: "coast", vx, vy };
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
  if (e.ctrlKey || e.metaKey) {
    const px = e.deltaMode === 0 ? e.deltaY : e.deltaY * 16;
    const clamped = Math.max(-50, Math.min(50, px));
    return { kind: "pinch", factor: Math.exp(-clamped * WHEEL_PINCH_RATE) };
  }
  const step = (): WheelIntent =>
    e.deltaY === 0
      ? { kind: "none" }
      : { kind: "step", factor: e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP };
  if (e.deltaMode !== 0) return step();
  if (zoomed) return { kind: "pan", dx: -e.deltaX, dy: -e.deltaY };
  if (e.deltaX === 0 && Math.abs(e.deltaY) >= WHEEL_TICK_PX) return step();
  return { kind: "none" };
}
