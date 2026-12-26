export const NEUTRAL_PALETTE_BASE: Readonly<Record<string, string>> = {
  "--bg-media": "#090c10",
  "--bg-shell": "#0d1116",
  "--bg-surface": "#11151b",
  "--bg-canvas": "#151a20",
  "--bg-raised": "#1a1f26",
  "--bg-hover": "#1f242c",
  "--bg-control": "#232a32",
  "--bg-active": "#282f38",
  "--bg-surface-3": "#2d343f",
  "--bg-surface-4": "#3e4651",
  "--border-subtle": "#232a32",
  "--border-default": "#2b323c",
  "--border-strong": "#3e4651",
  "--text-primary": "#eef0f5",
  "--text-secondary": "#b4bbca",
  "--text-muted": "#8f97a6",
  "--text-muted-raised": "#9ea6b5",
  "--text-placeholder": "#7e8695",
};

export const OKLCH_CHROMA_PRESETS = [
  { id: "100", label: "Current slate (100%)", chroma: 100 },
  { id: "65", label: "Soft graphite (65%)", chroma: 65 },
  { id: "35", label: "Near-neutral (35%)", chroma: 35 },
  { id: "0", label: "Achromatic (0%)", chroma: 0 },
] as const;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : clean;
  const num = Number.parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const clamped = Math.min(1, Math.max(0, c));
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

export function hexToOklch(hex: string): { l: number; c: number; h: number } {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = srgbToLinear(r8 / 255);
  const g = srgbToLinear(g8 / 255);
  const b = srgbToLinear(b8 / 255);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bLab = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const C = Math.hypot(a, bLab);
  const H = C < 1e-6 ? 0 : ((Math.atan2(bLab, a) * 180) / Math.PI + 360) % 360;
  return { l: L, c: C, h: H };
}

function oklchToHex(l: number, c: number, h: number): string {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const bLab = c * Math.sin(rad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * bLab;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * bLab;
  const s_ = l - 0.0894841775 * a - 1.291485548 * bLab;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const b = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  return rgbToHex(linearToSrgb(r), linearToSrgb(g), linearToSrgb(b));
}

export function scaleHexChroma(hex: string, chromaPct: number): string {
  if (chromaPct === 100) return hex.toLowerCase();
  const scale = Math.min(1.2, Math.max(0, chromaPct / 100));
  const { l, c, h } = hexToOklch(hex);
  return oklchToHex(l, c * scale, h);
}

export function buildNeutralChromaOverrides(chromaPct: number): Record<string, string> {
  if (chromaPct === 100) return {};
  const map: Record<string, string> = {};
  for (const [token, hex] of Object.entries(NEUTRAL_PALETTE_BASE)) {
    map[token] = scaleHexChroma(hex, chromaPct);
  }
  const muted = map["--text-muted"];
  if (muted) map["--surface-muted-ink"] = muted;
  return map;
}

export function contrastRatioHex(fgHex: string, bgHex: string): number {
  const lum = (hex: string) => {
    const [r8, g8, b8] = hexToRgb(hex);
    return (
      0.2126 * srgbToLinear(r8 / 255) +
      0.7152 * srgbToLinear(g8 / 255) +
      0.0722 * srgbToLinear(b8 / 255)
    );
  };
  const l1 = lum(fgHex);
  const l2 = lum(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
