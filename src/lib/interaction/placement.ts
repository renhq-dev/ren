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

const GAP = 8;
export const INSET = 8;
const ORIGIN_INSET = 16;
const ABOVE_CLEARANCE = 20;
export const SLIDE_UP = 4;
export const SLIDE_DOWN = -4;

export const MENU_GAP = 6;
export const MENU_ORIGIN_INSET = 12;

const LOCATION_HEIGHT = 380;
const TARGET_PICKER_HEIGHT = 344;
const LOCATION_MIN_BELOW = 180;
const LOCATION_SIDE_INSET = 12;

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

function originOver(anchor: Box, left: number, width: number): number {
  const inset = Math.min(ORIGIN_INSET, width / 2);
  return Math.round(clamp(anchor.left + anchor.width / 2 - left, inset, width - inset));
}

function roomAbove({ anchor, viewport, safeTop, clipTop = -Infinity }: PlacementMetrics): number {
  const floor = Math.max(viewport.top + safeTop + ABOVE_CLEARANCE, clipTop + GAP + INSET);
  return Math.floor(anchor.top - floor);
}

export function placeAbove(size: number, sizing: "fit" | "fixed" = "fit"): Place {
  return (metrics) => {
    const { anchor, panel, bounds } = metrics;
    const left = Math.round(clamp(anchor.left, INSET, bounds.width - panel.width - INSET));
    const room = clamp(roomAbove(metrics), 0, size);
    return {
      left,
      bottom: Math.round(bounds.height - anchor.top + GAP),
      ...(sizing === "fixed" ? { height: room } : { maxHeight: room }),
      origin: `${originOver(anchor, left, panel.width)}px bottom`,
    };
  };
}

export const placePicker = placeAbove(480);

export const placeModelPicker = placeAbove(360, "fixed");

export function createModelFieldPlacer(
  options: { maxHeight?: number; fixed?: boolean; minBelow?: number } = {},
): Place {
  const limit = options.maxHeight ?? 360;
  const minBelow = options.minBelow ?? (options.fixed ? 320 : 240);
  const gap = 6;
  const originInset = 12;
  return ({ anchor, panel, bounds, viewport, safeTop }) => {
    const viewLeft = Math.max(viewport.left, 0) + INSET;
    const viewRight = Math.min(viewport.left + viewport.width, bounds.width) - INSET;
    const viewTop = Math.max(viewport.top + safeTop, 0) + INSET;
    const viewBottom = Math.min(viewport.top + viewport.height, bounds.height) - INSET;
    const clampY = (y: number) => clamp(y, viewTop, viewBottom);
    const below = clampY(anchor.top + anchor.height + gap);
    const above = clampY(anchor.top - gap);
    const roomBelow = Math.floor(viewBottom - below);
    const roomAbove = Math.floor(above - viewTop);
    const opensBelow = roomBelow >= minBelow || roomBelow >= roomAbove;
    const left = Math.round(clamp(anchor.left, viewLeft, viewRight - panel.width));
    const originX = Math.round(
      clamp(
        anchor.left + anchor.width / 2 - left,
        Math.min(originInset, panel.width / 2),
        Math.max(Math.min(originInset, panel.width / 2), panel.width - originInset),
      ),
    );
    const room = Math.max(0, Math.min(limit, opensBelow ? roomBelow : roomAbove));
    const sizing = options.fixed ? { height: room } : { maxHeight: room };
    return opensBelow
      ? { left, top: Math.round(below), ...sizing, shift: SLIDE_DOWN, origin: `${originX}px top` }
      : {
          left,
          bottom: Math.round(bounds.height - above),
          ...sizing,
          shift: SLIDE_UP,
          origin: `${originX}px bottom`,
        };
  };
}

export const placeMentions: Place = (metrics) => ({
  maxHeight: clamp(roomAbove(metrics), 0, 280),
});

export const placeLocation: Place = ({ anchor, panel, viewport, safeTop }) => {
  const viewportBottom = viewport.top + viewport.height;
  const below = Math.round(anchor.top + anchor.height + GAP);
  const minTop = viewport.top + safeTop + INSET;
  const roomBelow = Math.floor(viewportBottom - below - GAP * 2);
  const fitsBelow = roomBelow >= LOCATION_MIN_BELOW;
  const room = fitsBelow ? roomBelow : Math.floor(viewportBottom - minTop - INSET);
  const height = clamp(room, 0, LOCATION_HEIGHT);
  const left = Math.round(
    clamp(
      anchor.left + anchor.width / 2 - panel.width / 2,
      viewport.left + LOCATION_SIDE_INSET,
      viewport.left + viewport.width - panel.width - LOCATION_SIDE_INSET,
    ),
  );
  return {
    left,
    top: fitsBelow ? below : Math.round(viewportBottom - height - INSET),
    height,
    shift: fitsBelow ? SLIDE_DOWN : SLIDE_UP,
    origin: `${originOver(anchor, left, panel.width)}px ${fitsBelow ? "top" : "bottom"}`,
  };
};

export const placeTargetPicker: Place = (metrics) => {
  const { anchor, panel, bounds, viewport, main } = metrics;
  const mainLeft = main ? Math.max(viewport.left, main.left) : viewport.left;
  const mainRight = main
    ? Math.min(viewport.left + viewport.width, main.left + main.width)
    : viewport.left + viewport.width;
  const hasMain = mainRight > mainLeft;
  const areaLeft = hasMain ? mainLeft : viewport.left;
  const areaRight = hasMain ? mainRight : viewport.left + viewport.width;
  const minLeft = Math.ceil(areaLeft + LOCATION_SIDE_INSET);
  const maxRight = Math.floor(areaRight - LOCATION_SIDE_INSET);
  const maxWidth = Math.max(0, maxRight - minLeft);
  const width = Math.min(panel.width, maxWidth);
  const left = clamp(Math.round(anchor.left), minLeft, Math.floor(maxRight - width));
  const originX = originOver(anchor, left, width);

  const above = roomAbove(metrics);
  const belowTop = Math.round(anchor.top + anchor.height + GAP);
  const below = Math.floor(viewport.top + viewport.height - LOCATION_SIDE_INSET - belowTop);
  const opensAbove = above >= LOCATION_MIN_BELOW || above >= below;

  if (opensAbove) {
    return {
      left,
      bottom: Math.round(bounds.height - anchor.top + GAP),
      height: clamp(above, 0, TARGET_PICKER_HEIGHT),
      maxWidth,
      shift: SLIDE_UP,
      origin: `${originX}px bottom`,
    };
  }
  return {
    left,
    top: belowTop,
    height: clamp(below, 0, TARGET_PICKER_HEIGHT),
    maxWidth,
    shift: SLIDE_DOWN,
    origin: `${originX}px top`,
  };
};

export const placeLocationList: Place = (metrics) => {
  const placed = placeLocation(metrics);
  if (placed.shift !== SLIDE_DOWN) return placed;
  return { ...placed, height: undefined, maxHeight: placed.height };
};

function menuAt(align: "start" | "end"): Place {
  return ({ anchor, panel, viewport, safeTop }) => {
    const isPoint = anchor.width === 0 && anchor.height === 0;
    const anchorBottom = anchor.top + anchor.height;
    const idealLeft =
      isPoint || align === "start" ? anchor.left : anchor.left + anchor.width - panel.width;
    const idealTop = isPoint ? anchor.top : anchorBottom + MENU_GAP;
    const left = Math.round(
      clamp(idealLeft, viewport.left + INSET, viewport.left + viewport.width - panel.width - INSET),
    );
    const top = Math.round(
      clamp(
        idealTop,
        viewport.top + safeTop + INSET,
        viewport.top + viewport.height - panel.height - INSET,
      ),
    );
    const originX = clamp(
      anchor.left + anchor.width / 2 - left,
      MENU_ORIGIN_INSET,
      panel.width - MENU_ORIGIN_INSET,
    );
    const originY = clamp(anchorBottom - top, 0, panel.height);
    return {
      left,
      top,
      shift: originY > panel.height / 2 ? SLIDE_UP : SLIDE_DOWN,
      origin: `${Math.round(originX)}px ${Math.round(originY)}px`,
    };
  };
}

function clipToBounds(metrics: PlacementMetrics): PlacementMetrics {
  const { viewport, bounds, safeTop } = metrics;
  const left = Math.max(viewport.left, 0);
  const top = Math.max(viewport.top, 0);
  const right = Math.min(viewport.left + viewport.width, bounds.width);
  const bottom = Math.min(viewport.top + viewport.height, bounds.height);
  return {
    ...metrics,
    viewport: { left, top, width: right - left, height: bottom - top },
    safeTop: Math.max(0, viewport.top + safeTop - top),
  };
}

function createMenuPlacer({
  align,
  clipped = false,
}: {
  align: "start" | "end";
  clipped?: boolean;
}): Place {
  const place = menuAt(align);
  return clipped ? (metrics) => place(clipToBounds(metrics)) : place;
}

export const placeMenu = createMenuPlacer({ align: "end" });

export const placeClippedMenu = createMenuPlacer({ align: "end", clipped: true });

export const placeClippedMenuStart = createMenuPlacer({ align: "start", clipped: true });

export const placeBarPopover: Place = ({ anchor, panel }) => ({
  shift: SLIDE_DOWN,
  origin: `${Math.round(anchor.left + anchor.width / 2 - panel.left)}px top`,
});

const LOCATION_MENU_HEIGHT = 440;
const LOCATION_MENU_MIN_ROOM = 320;

export const placeLocationMenu: Place = (metrics) => {
  const { anchor, panel, viewport, bounds, safeTop } = metrics;
  const top = Math.max(viewport.top, 0) + Math.max(0, safeTop + Math.min(viewport.top, 0));
  const bottom = Math.min(viewport.top + viewport.height, bounds.height);
  const roomBelow = bottom - (anchor.top + anchor.height) - MENU_GAP - INSET;
  const roomAbove = anchor.top - MENU_GAP - INSET - top;
  const above = roomBelow < LOCATION_MENU_MIN_ROOM && roomAbove > roomBelow;
  const maxHeight = Math.floor(clamp(above ? roomAbove : roomBelow, 0, LOCATION_MENU_HEIGHT));
  const height = Math.min(panel.height, maxHeight);
  const placed = placeClippedMenu({ ...metrics, panel: { ...panel, height } });
  if (!above) return { ...placed, maxHeight };
  return {
    ...placed,
    top: Math.round(anchor.top - MENU_GAP - height),
    maxHeight,
    shift: SLIDE_UP,
    origin: `${placed.origin?.split(" ")[0] ?? "50%"} bottom`,
  };
};
