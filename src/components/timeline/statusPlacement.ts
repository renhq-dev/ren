import { createAnchoredPlacer } from "../../lib/interaction/placement";
export const placeStatusMenu = createAnchoredPlacer({
  kind: "status",
  align: "start",
  maxHeight: 360,
});
export const placeChecklist = createAnchoredPlacer({
  kind: "status",
  align: "end",
  maxHeight: 360,
});
