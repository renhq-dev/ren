export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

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

export interface AnchoredPlacerOptions {
  side: "above" | "below" | "above-or-below" | "below-or-above" | "below-or-bottom";
  align?: "start" | "end" | "center";
  bounds?: "bounds" | "viewport" | "clipped" | "main";
  gap?: number;
  inset?: number;
  maxHeight?: number;
  sizing?: "fit" | "fixed" | "fit-below" | "none";
  minRoom?: number | "panel";
  verticalAnchor?: "top" | "edge";
  clampAnchorY?: boolean;
  respectClipTop?: boolean;
  aboveClearance?: number;
  constrainWidth?: boolean;
  origin?: "center" | "start" | "menu";
  originInset?: number;
  includeShift?: boolean;
  heightOnly?: boolean;
}

const GAP = 8;
const INSET = 8;
const ORIGIN_INSET = 16;
const ABOVE_CLEARANCE = 20;
export const SLIDE_UP = 4;
export const SLIDE_DOWN = -4;

export const MENU_GAP = 6;
export const MENU_ORIGIN_INSET = 12;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function clampUnit(value: number): number {
  return clamp(value, 0, 1);
}

export function restingBox(rect: Box, size: Pick<Box, "width" | "height">): Box {
  const { width, height } = size;
  return {
    left: rect.left + (rect.width - width) / 2,
    top: rect.top + (rect.height - height) / 2,
    width,
    height,
  };
}

function originXFor(
  anchor: Box,
  left: number,
  width: number,
  mode: "center" | "start" | "menu",
  originInset: number,
): number {
  if (mode === "start") {
    return Math.round(clamp(anchor.left + originInset - left, originInset, width - originInset));
  }
  if (mode === "menu") {
    return Math.round(
      clamp(anchor.left + anchor.width / 2 - left, originInset, width - originInset),
    );
  }
  const inset = Math.min(originInset, width / 2);
  return Math.round(clamp(anchor.left + anchor.width / 2 - left, inset, width - inset));
}

function roomAboveClearance(
  { anchor, viewport, safeTop, clipTop = -Infinity }: PlacementMetrics,
  gap: number,
  clearance: number,
  respectClipTop: boolean,
): number {
  const floor = respectClipTop
    ? Math.max(viewport.top + safeTop + clearance, clipTop + gap + INSET)
    : viewport.top + safeTop + clearance;
  return Math.floor(anchor.top - floor);
}

export function createAnchoredPlacer(options: AnchoredPlacerOptions): Place {
  const {
    side,
    align = "start",
    bounds: boundsMode = "bounds",
    gap = GAP,
    inset = INSET,
    maxHeight: maxLimit,
    sizing = maxLimit === undefined ? "none" : "fit",
    minRoom = 0,
    verticalAnchor = "edge",
    clampAnchorY = false,
    respectClipTop = false,
    aboveClearance,
    constrainWidth = false,
    origin: originMode = "center",
    originInset = ORIGIN_INSET,
    includeShift = side !== "above",
    heightOnly = false,
  } = options;

  return (metrics) => {
    const { anchor, panel, bounds, viewport, safeTop, clipTop = -Infinity, main } = metrics;

    if (heightOnly) {
      const room = roomAboveClearance(
        metrics,
        gap,
        aboveClearance ?? ABOVE_CLEARANCE,
        respectClipTop,
      );
      return { maxHeight: clamp(room, 0, maxLimit ?? Infinity) };
    }

    const isPoint = originMode === "menu" && anchor.width === 0 && anchor.height === 0;
    const clippedLeft = Math.max(viewport.left, 0);
    const clippedRight = Math.min(viewport.left + viewport.width, bounds.width);
    const clippedTop = Math.max(viewport.top, 0);
    const clippedBottom = Math.min(viewport.top + viewport.height, bounds.height);
    const clippedSafeTop = Math.max(0, viewport.top + safeTop - clippedTop);

    let minLeft: number;
    let maxRight: number;
    if (boundsMode === "bounds") {
      minLeft = inset;
      maxRight = bounds.width - inset;
    } else if (boundsMode === "clipped") {
      minLeft = clippedLeft + inset;
      maxRight = clippedRight - inset;
    } else if (boundsMode === "main") {
      const mainLeft = main ? Math.max(viewport.left, main.left) : viewport.left;
      const mainRight = main
        ? Math.min(viewport.left + viewport.width, main.left + main.width)
        : viewport.left + viewport.width;
      const hasMain = mainRight > mainLeft;
      minLeft = Math.ceil((hasMain ? mainLeft : viewport.left) + inset);
      maxRight = Math.floor((hasMain ? mainRight : viewport.left + viewport.width) - inset);
    } else {
      minLeft = viewport.left + inset;
      maxRight = viewport.left + viewport.width - inset;
    }

    const maxWidth = constrainWidth ? Math.max(0, maxRight - minLeft) : undefined;
    const width = maxWidth === undefined ? panel.width : Math.min(panel.width, maxWidth);

    const idealLeft = isPoint
      ? anchor.left
      : align === "end"
        ? anchor.left + anchor.width - width
        : align === "center"
          ? anchor.left + anchor.width / 2 - width / 2
          : anchor.left;

    const left = constrainWidth
      ? clamp(Math.round(idealLeft), minLeft, Math.floor(maxRight - width))
      : Math.round(clamp(idealLeft, minLeft, maxRight - width));

    const originX = originXFor(anchor, left, width, originMode, originInset);

    const viewTop =
      boundsMode === "clipped"
        ? clippedTop + clippedSafeTop + INSET
        : viewport.top + safeTop + INSET;
    const viewBottom =
      boundsMode === "clipped" ? clippedBottom - INSET : viewport.top + viewport.height - INSET;

    if (side === "below" && sizing === "none") {
      const anchorBottom = anchor.top + anchor.height;
      const idealTop = isPoint ? anchor.top : anchorBottom + gap;
      const top = Math.round(clamp(idealTop, viewTop, viewBottom - panel.height));
      const originY = clamp(anchorBottom - top, 0, panel.height);
      return {
        left,
        top,
        shift: originY > panel.height / 2 ? SLIDE_UP : SLIDE_DOWN,
        origin: `${originX}px ${Math.round(originY)}px`,
      };
    }

    if (side === "above") {
      const room = clamp(
        roomAboveClearance(metrics, gap, aboveClearance ?? ABOVE_CLEARANCE, true),
        0,
        maxLimit ?? Infinity,
      );
      return {
        left,
        bottom: Math.round(bounds.height - anchor.top + gap),
        ...(sizing === "fixed" ? { height: room } : { maxHeight: room }),
        ...(includeShift ? { shift: SLIDE_UP } : {}),
        origin: `${originX}px bottom`,
      };
    }

    if (side === "below-or-bottom") {
      const viewportBottom = viewport.top + viewport.height;
      const below = Math.round(anchor.top + anchor.height + gap);
      const roomBelow = Math.floor(viewportBottom - below - gap * 2);
      const minBelow = typeof minRoom === "number" ? minRoom : 0;
      const fitsBelow = roomBelow >= minBelow;
      const room = fitsBelow ? roomBelow : Math.floor(viewportBottom - viewTop - INSET);
      const size = clamp(room, 0, maxLimit ?? Infinity);
      const sizeProp = sizing === "fit-below" && fitsBelow ? { maxHeight: size } : { height: size };
      return {
        left,
        top: fitsBelow ? below : Math.round(viewportBottom - size - INSET),
        ...sizeProp,
        shift: fitsBelow ? SLIDE_DOWN : SLIDE_UP,
        origin: `${originX}px ${fitsBelow ? "top" : "bottom"}`,
      };
    }

    const belowEdge = clampAnchorY
      ? clamp(anchor.top + anchor.height + gap, viewTop, viewBottom)
      : anchor.top + anchor.height + gap;
    const aboveEdge = clampAnchorY
      ? clamp(anchor.top - gap, viewTop, viewBottom)
      : anchor.top - gap;

    const roomAbove =
      aboveClearance !== undefined
        ? roomAboveClearance(metrics, gap, aboveClearance, respectClipTop)
        : Math.floor(aboveEdge - (respectClipTop ? Math.max(viewTop, clipTop + INSET) : viewTop));

    const belowFloor = boundsMode === "main" ? viewport.top + viewport.height - inset : viewBottom;
    const roomBelow =
      boundsMode === "main"
        ? Math.floor(belowFloor - Math.round(belowEdge))
        : Math.floor(belowFloor - belowEdge);

    const limit = maxLimit ?? Infinity;
    const minNeeded = minRoom === "panel" ? Math.min(panel.height, limit) : minRoom;
    const opensAbove =
      side === "above-or-below"
        ? roomAbove >= minNeeded || roomAbove >= roomBelow
        : roomBelow < minNeeded && roomAbove > roomBelow;

    const room = Math.max(0, Math.min(limit, opensAbove ? roomAbove : roomBelow));
    const sizeProp = sizing === "fixed" ? { height: room } : { maxHeight: room };

    if (opensAbove) {
      const height = Math.min(panel.height, room);
      return {
        left,
        ...(verticalAnchor === "top"
          ? { top: Math.round(aboveEdge - height) }
          : { bottom: Math.round(bounds.height - aboveEdge) }),
        ...sizeProp,
        ...(maxWidth === undefined ? {} : { maxWidth }),
        shift: SLIDE_UP,
        origin: `${originX}px bottom`,
      };
    }

    if (originMode === "menu") {
      const height = Math.min(panel.height, room);
      const anchorBottom = anchor.top + anchor.height;
      const top = Math.round(clamp(belowEdge, viewTop, viewBottom - height));
      const originY = clamp(anchorBottom - top, 0, height);
      return {
        left,
        top,
        ...sizeProp,
        ...(maxWidth === undefined ? {} : { maxWidth }),
        shift: originY > height / 2 ? SLIDE_UP : SLIDE_DOWN,
        origin: `${originX}px ${Math.round(originY)}px`,
      };
    }

    return {
      left,
      top: Math.round(belowEdge),
      ...sizeProp,
      ...(maxWidth === undefined ? {} : { maxWidth }),
      shift: SLIDE_DOWN,
      origin: `${originX}px top`,
    };
  };
}

export const placeMenu = createAnchoredPlacer({
  side: "below",
  align: "end",
  bounds: "viewport",
  gap: MENU_GAP,
  sizing: "none",
  origin: "menu",
  originInset: MENU_ORIGIN_INSET,
});

export const placeClippedMenu = createAnchoredPlacer({
  side: "below",
  align: "end",
  bounds: "clipped",
  gap: MENU_GAP,
  sizing: "none",
  origin: "menu",
  originInset: MENU_ORIGIN_INSET,
});
