export interface ImageDims {
  w: number;
  h: number;
}

export type ImageErrorLayout = "full" | "compact" | "bar" | "tile";

const IMAGE_ERROR_BAR_MIN_H = 44;

export function imageErrorLayout(
  dims: ImageDims | null,
  contain = false,
  maxWidth?: number | null,
): ImageErrorLayout {
  if (contain) return "compact";
  if (!dims) return "full";
  const scale = maxWidth && maxWidth > 0 && dims.w > maxWidth ? maxWidth / dims.w : 1;
  const w = dims.w * scale;
  const h = dims.h * scale;
  if (w < 220 && h < 120) return "tile";
  if (h < IMAGE_ERROR_BAR_MIN_H) return scale < 1 && w >= 220 ? "bar" : "tile";
  if (h < 140 || w / h > 2.4) return w < 220 ? "tile" : "bar";
  if (w < 220) return w < 140 ? "tile" : "compact";
  return "full";
}
