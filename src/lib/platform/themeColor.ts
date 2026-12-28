import { onSurfaceChange, type Surface } from "../surface";
import {
  PHONE_MEDIA_QUERY,
  subscribeMediaQuery,
  supportsMatchMedia,
  type MediaQueryHost,
} from "./media";

const DRAG_TINT_INTERVAL_MS = 80;
const PHONE_THEME_COLOR = "#161a20";
const PHONE_SHEET_THEME_COLOR = "#0b0d10";
const WIDE_THEME_COLOR = "#0e1116";
const BLACK_THEME_COLOR = "#000000";

function parseHexRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

const PHONE_THEME_RGB = parseHexRgb(PHONE_THEME_COLOR);
const PHONE_SHEET_THEME_RGB = parseHexRgb(PHONE_SHEET_THEME_COLOR);

function formatHexRgb(r: number, g: number, b: number): string {
  const channel = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return ["#", channel(r), channel(g), channel(b)].join("");
}

export function blendPhoneThemeColor(scrimProgress: number): string {
  const t = Number.isFinite(scrimProgress) ? Math.max(0, Math.min(1, scrimProgress)) : 0;
  if (t <= 0) return PHONE_THEME_COLOR;
  if (t >= 1) return PHONE_SHEET_THEME_COLOR;
  return formatHexRgb(
    PHONE_THEME_RGB[0] + (PHONE_SHEET_THEME_RGB[0] - PHONE_THEME_RGB[0]) * t,
    PHONE_THEME_RGB[1] + (PHONE_SHEET_THEME_RGB[1] - PHONE_THEME_RGB[1]) * t,
    PHONE_THEME_RGB[2] + (PHONE_SHEET_THEME_RGB[2] - PHONE_THEME_RGB[2]) * t,
  );
}

export function resolveThemeColor(
  isPhone: boolean,
  scrimProgress = 0,
  surface: Surface = "slate",
): string {
  if (surface === "amoled") return BLACK_THEME_COLOR;
  return isPhone ? blendPhoneThemeColor(scrimProgress) : WIDE_THEME_COLOR;
}

const sheetScrims = new Map<object, number>();
const themeColorSyncs = new Set<() => void>();

function activeSheetScrimProgress(): number {
  let max = 0;
  for (const progress of sheetScrims.values()) {
    if (progress > max) max = progress;
  }
  return max;
}

function notifyThemeColor(): void {
  for (const sync of themeColorSyncs) sync();
}

export function registerSheetThemeColor(): {
  setProgress: (progress: number) => void;
  dispose: () => void;
} {
  const token = {};
  let pending: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(pending);
    pending = undefined;
    notifyThemeColor();
  };
  return {
    setProgress: (progress: number) => {
      const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
      if (clamped <= 0) {
        if (!sheetScrims.delete(token)) return;
      } else {
        if (sheetScrims.get(token) === clamped) return;
        sheetScrims.set(token, clamped);
      }
      if (clamped === 0 || clamped === 1) flush();
      else pending ??= setTimeout(flush, DRAG_TINT_INTERVAL_MS);
    },
    dispose: () => {
      if (sheetScrims.delete(token)) flush();
    },
  };
}

export function bindThemeColor(
  doc: {
    querySelector: (selector: string) => Element | null;
    documentElement?: { dataset?: { surface?: string } };
  },
  win: MediaQueryHost,
): () => void {
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (!meta || !supportsMatchMedia(win)) return () => {};
  let isPhone = false;
  let last: string | null = null;
  let ready = false;
  const sync = () => {
    const activeSurface: Surface =
      doc.documentElement?.dataset?.surface === "amoled" ? "amoled" : "slate";
    const next = resolveThemeColor(isPhone, activeSheetScrimProgress(), activeSurface);
    if (next === last) return;
    last = next;
    meta.setAttribute("content", next);
  };
  const offPhone = subscribeMediaQuery(
    PHONE_MEDIA_QUERY,
    (matches) => {
      isPhone = matches;
      if (ready) sync();
    },
    { host: win, immediate: true },
  );
  themeColorSyncs.add(sync);
  const offSurface = onSurfaceChange(sync);
  ready = true;
  sync();
  return () => {
    themeColorSyncs.delete(sync);
    offSurface();
    offPhone();
  };
}
