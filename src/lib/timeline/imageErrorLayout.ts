import type { ImageDims } from "../media/mediaCache";

export type ImageErrorLayout = "full" | "compact" | "bar" | "tile";

export function imageErrorLayout(dims: ImageDims | null, contain = false): ImageErrorLayout {
  if (contain) return "compact";
  if (!dims) return "full";
  if (dims.h < 44 || (dims.w < 220 && dims.h < 120)) return "tile";
  if (dims.h < 140 || dims.w / dims.h > 2.4) return dims.w < 220 ? "tile" : "bar";
  if (dims.w < 220) return dims.w < 140 ? "tile" : "compact";
  return "full";
}
