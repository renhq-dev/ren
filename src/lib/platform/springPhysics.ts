export interface SpringPreset {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

const CRITICAL_BAND = 1e-6;

export function dampingRatio(preset: SpringPreset): number {
  if (preset.stiffness <= 0 || preset.mass <= 0) return 1;
  return preset.damping / (2 * Math.sqrt(preset.stiffness * preset.mass));
}

export function evaluateSpring(
  preset: SpringPreset,
  displacement: number,
  velocity: number,
  t: number,
): [displacement: number, velocity: number] {
  if (preset.stiffness <= 0 || preset.mass <= 0) return [0, 0];
  if (t <= 0) return [displacement, velocity];
  if (!Number.isFinite(t)) return [0, 0];
  const w0 = Math.sqrt(preset.stiffness / preset.mass);
  const zeta = dampingRatio(preset);
  if (Math.abs(zeta - 1) < CRITICAL_BAND) {
    const decay = Math.exp(-w0 * t);
    if (decay === 0) return [0, 0];
    const a = displacement;
    const b = velocity + w0 * displacement;
    const poly = a + b * t;
    return [decay * poly, decay * (b - w0 * poly)];
  }
  if (zeta < 1) {
    const decay = Math.exp(-zeta * w0 * t);
    if (decay === 0) return [0, 0];
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const a = displacement;
    const b = (velocity + zeta * w0 * displacement) / wd;
    const cos = Math.cos(wd * t);
    const sin = Math.sin(wd * t);
    return [
      decay * (a * cos + b * sin),
      decay * ((wd * b - zeta * w0 * a) * cos - (wd * a + zeta * w0 * b) * sin),
    ];
  }
  const root = Math.sqrt(zeta * zeta - 1);
  const sum = zeta + root;
  const r1 = -w0 / sum;
  const r2 = -w0 * sum;
  const c2 = (velocity - r1 * displacement) / (r2 - r1);
  const c1 = displacement - c2;
  const e1 = Math.exp(r1 * t);
  const e2 = Math.exp(r2 * t);
  return [c1 * e1 + c2 * e2, r1 * c1 * e1 + r2 * c2 * e2];
}
