import {
  clamp,
  INSET,
  MENU_GAP,
  MENU_ORIGIN_INSET,
  SLIDE_DOWN,
  SLIDE_UP,
  type Place,
} from "../interaction/placement";

const STATUS_MENU_HEIGHT = 360;

export const placeStatusMenu: Place = ({
  anchor,
  panel,
  viewport,
  safeTop,
  clipTop = -Infinity,
}) => {
  const minTop = Math.max(viewport.top + safeTop, clipTop) + INSET;
  const maxBottom = viewport.top + viewport.height - INSET;
  const roomAbove = Math.floor(anchor.top - MENU_GAP - minTop);
  const roomBelow = Math.floor(maxBottom - anchor.top - anchor.height - MENU_GAP);
  const wanted = Math.min(panel.height, STATUS_MENU_HEIGHT);
  const above = roomAbove >= wanted || roomAbove >= roomBelow;
  const maxHeight = clamp(above ? roomAbove : roomBelow, 0, STATUS_MENU_HEIGHT);
  const height = Math.min(panel.height, maxHeight);
  const left = Math.round(
    clamp(anchor.left, viewport.left + INSET, viewport.left + viewport.width - panel.width - INSET),
  );
  const originX = clamp(
    anchor.left + MENU_ORIGIN_INSET - left,
    MENU_ORIGIN_INSET,
    panel.width - MENU_ORIGIN_INSET,
  );
  return {
    left,
    top: Math.round(above ? anchor.top - MENU_GAP - height : anchor.top + anchor.height + MENU_GAP),
    maxHeight,
    shift: above ? SLIDE_UP : SLIDE_DOWN,
    origin: `${Math.round(originX)}px ${above ? "bottom" : "top"}`,
  };
};
