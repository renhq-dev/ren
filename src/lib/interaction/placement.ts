import type { Rect } from "../platform/geometry";
import { clamp } from "../math";

export type Box = Rect;

export interface PlacementMetrics {
  anchor: Box;
  panel: Pick<Box, "left" | "width" | "height">;
  bounds: Pick<Box, "width" | "height">;
  viewport: Box;
  safeTop: number;
  clipTop?: number;
  main?: Box;
}

interface Placement {
  left?: number;
  top?: number;
  bottom?: number;
  height?: number;
  maxHeight?: number;
  maxWidth?: number;
  shift?: number;
  origin?: string;
}

export type Place = (metrics: PlacementMetrics) => Placement;

type Align = "start" | "end";
type Room = { maxHeight: number; minRoom: number };
type AnchoredPlacerOptions =
  | { kind: "above"; maxHeight: number; sizing?: "fixed" | "height-only" }
  | ({ kind: "centered"; sizing: "fixed" | "fit-below" } & Room)
  | ({ kind: "main" } & Room)
  | { kind: "menu"; clipped: boolean; align: Align }
  | ({ kind: "menu-list" } & Room)
  | ({ kind: "select"; fixed?: boolean } & Room)
  | { kind: "status"; maxHeight: number; align: Align };

const GAP = 8;
const INSET = 8;
const MENU_GAP = 6;
const MENU_INSET = 12;
export const SLIDE_UP = 4;
export const SLIDE_DOWN = -4;

export function restingBox(rect: Box, size: Pick<Box, "width" | "height">): Box {
  const { width, height } = size;
  return {
    left: rect.left + (rect.width - width) / 2,
    top: rect.top + (rect.height - height) / 2,
    width,
    height,
  };
}

function originX(
  anchor: Box,
  left: number,
  width: number,
  mode: "picker" | "menu" | "start" | "center",
) {
  const inset =
    mode === "menu" || mode === "start"
      ? MENU_INSET
      : Math.min(mode === "picker" ? 16 : MENU_INSET, width / 2);
  const x = anchor.left + (mode === "start" ? MENU_INSET : anchor.width / 2);
  return Math.round(clamp(x - left, inset, width - inset));
}

function roomAbove({ anchor, viewport, safeTop, clipTop = -Infinity }: PlacementMetrics) {
  return Math.floor(anchor.top - Math.max(viewport.top + safeTop + 20, clipTop + GAP + INSET));
}

function above(options: Extract<AnchoredPlacerOptions, { kind: "above" }>): Place {
  return (metrics) => {
    const { anchor, panel, bounds, main } = metrics;
    const room = clamp(roomAbove(metrics), 0, options.maxHeight);
    if (options.sizing === "height-only") return { maxHeight: room };
    const minLeft = main ? Math.max(INSET, main.left + INSET) : INSET;
    const maxRight = main
      ? Math.min(bounds.width - INSET, main.left + main.width - INSET)
      : bounds.width - INSET;
    const maxWidth = main ? Math.max(0, Math.floor(maxRight - minLeft)) : undefined;
    const width = maxWidth !== undefined ? Math.min(panel.width, maxWidth) : panel.width;
    const left = Math.round(clamp(anchor.left, minLeft, Math.max(minLeft, maxRight - width)));
    return {
      left,
      bottom: Math.round(bounds.height - anchor.top + GAP),
      ...(maxWidth !== undefined ? { maxWidth } : {}),
      ...(options.sizing === "fixed" ? { height: room } : { maxHeight: room }),
      origin: `${originX(anchor, left, width, "picker")}px bottom`,
    };
  };
}

function centered(options: Extract<AnchoredPlacerOptions, { kind: "centered" }>): Place {
  return ({ anchor, panel, viewport, safeTop }) => {
    const ideal = anchor.left + anchor.width / 2 - panel.width / 2;
    const left = Math.round(
      clamp(
        ideal,
        viewport.left + MENU_INSET,
        viewport.left + viewport.width - MENU_INSET - panel.width,
      ),
    );
    const bottom = viewport.top + viewport.height;
    const below = Math.round(anchor.top + anchor.height + GAP);
    const available = Math.floor(bottom - below - GAP * 2);
    const fits = available >= options.minRoom;
    const room = fits ? available : Math.floor(bottom - (viewport.top + safeTop + INSET) - INSET);
    const size = clamp(room, 0, options.maxHeight);
    return {
      left,
      top: fits ? below : Math.round(bottom - size - INSET),
      ...(options.sizing === "fit-below" && fits ? { maxHeight: size } : { height: size }),
      shift: fits ? SLIDE_DOWN : SLIDE_UP,
      origin: `${originX(anchor, left, panel.width, "picker")}px ${fits ? "top" : "bottom"}`,
    };
  };
}

function inMain({ maxHeight, minRoom }: Room): Place {
  return (metrics) => {
    const { anchor, panel, bounds, viewport, main } = metrics;
    const right = viewport.left + viewport.width;
    const start = main ? Math.max(viewport.left, main.left) : viewport.left;
    const end = main ? Math.min(right, main.left + main.width) : right;
    const minLeft = Math.ceil((end > start ? start : viewport.left) + MENU_INSET);
    const maxRight = Math.floor((end > start ? end : right) - MENU_INSET);
    const maxWidth = Math.max(0, maxRight - minLeft);
    const width = Math.min(panel.width, maxWidth);
    const left = clamp(Math.round(anchor.left), minLeft, Math.floor(maxRight - width));
    const top = Math.round(anchor.top + anchor.height + GAP);
    const up = roomAbove(metrics);
    const down = Math.floor(viewport.top + viewport.height - MENU_INSET - top);
    const opensAbove = up >= minRoom || up >= down;
    return {
      left,
      maxWidth,
      ...(opensAbove ? { bottom: Math.round(bounds.height - (anchor.top - GAP)) } : { top }),
      height: clamp(opensAbove ? up : down, 0, maxHeight),
      shift: opensAbove ? SLIDE_UP : SLIDE_DOWN,
      origin: `${originX(anchor, left, width, "picker")}px ${opensAbove ? "bottom" : "top"}`,
    };
  };
}

export function createAnchoredPlacer(options: AnchoredPlacerOptions): Place {
  if (options.kind === "above") return above(options);
  if (options.kind === "centered") return centered(options);
  if (options.kind === "main") return inMain(options);
  const menu = options.kind === "menu" || options.kind === "menu-list";
  const clipped = options.kind === "menu" ? options.clipped : options.kind !== "status";
  const align = "align" in options ? options.align : options.kind === "select" ? "start" : "end";
  const origin = menu
    ? "menu"
    : options.kind === "status" && align === "start"
      ? "start"
      : "center";

  return ({ anchor, panel, viewport, bounds, safeTop, clipTop = -Infinity }) => {
    const right = viewport.left + viewport.width;
    const bottom = viewport.top + viewport.height;
    const minLeft = (clipped ? Math.max(viewport.left, 0) : viewport.left) + INSET;
    const maxRight = (clipped ? Math.min(right, bounds.width) : right) - INSET;
    const safe = viewport.top + safeTop;
    const viewTop = (clipped ? Math.max(safe, viewport.top, 0) : safe) + INSET;
    const viewBottom = (clipped ? Math.min(bottom, bounds.height) : bottom) - INSET;
    const point = menu && anchor.width === 0 && anchor.height === 0;
    const ideal =
      point || align === "start" ? anchor.left : anchor.left + anchor.width - panel.width;
    const left = Math.round(clamp(ideal, minLeft, maxRight - panel.width));
    const x = originX(anchor, left, panel.width, origin);
    const edge = anchor.top + anchor.height;

    const belowMenu = (y: number, height: number) => {
      const top = Math.round(clamp(y, viewTop, viewBottom - height));
      const originY = clamp(edge - top, 0, height);
      return {
        left,
        top,
        shift: originY > height / 2 ? SLIDE_UP : SLIDE_DOWN,
        origin: `${x}px ${Math.round(originY)}px`,
      };
    };
    if (options.kind === "menu")
      return belowMenu(point ? anchor.top : edge + MENU_GAP, panel.height);

    const select = options.kind === "select";
    const limit = (y: number) => (select ? clamp(y, viewTop, viewBottom) : y);
    const below = limit(edge + MENU_GAP);
    const above = limit(anchor.top - MENU_GAP);
    const status = options.kind === "status";
    const up = Math.floor(above - (status ? Math.max(viewTop, clipTop + INSET) : viewTop));
    const down = Math.floor(viewBottom - below);
    const opensAbove = status
      ? up >= Math.min(panel.height, options.maxHeight) || up >= down
      : down < options.minRoom && up > down;
    const room = clamp(opensAbove ? up : down, 0, options.maxHeight);
    const height = Math.min(panel.height, room);
    const size = select && options.fixed ? { height: room } : { maxHeight: room };
    if (!opensAbove && menu) return { ...belowMenu(below, height), ...size };
    const position =
      opensAbove && select
        ? { bottom: Math.round(bounds.height - above) }
        : { top: Math.round(opensAbove ? above - height : below) };
    return {
      left,
      ...position,
      ...size,
      shift: opensAbove ? SLIDE_UP : SLIDE_DOWN,
      origin: `${x}px ${opensAbove ? "bottom" : "top"}`,
    };
  };
}

export const placeMenu = createAnchoredPlacer({ kind: "menu", align: "end", clipped: false });
export const placeClippedMenu = createAnchoredPlacer({ kind: "menu", align: "end", clipped: true });
