import { createAnchoredPlacer, MENU_GAP, MENU_ORIGIN_INSET } from "../../lib/interaction/placement";

const statusPlacement = {
  side: "above-or-below",
  bounds: "viewport",
  gap: MENU_GAP,
  maxHeight: 360,
  minRoom: "panel",
  verticalAnchor: "top",
  respectClipTop: true,
  originInset: MENU_ORIGIN_INSET,
} as const;

export const placeStatusMenu = createAnchoredPlacer({
  ...statusPlacement,
  align: "start",
  origin: "start",
});
export const placeChecklist = createAnchoredPlacer({ ...statusPlacement, align: "end" });
