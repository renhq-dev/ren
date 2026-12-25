export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

export function clampUnit(value: number): number {
  return clamp(value, 0, 1);
}
