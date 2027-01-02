const VISUAL_THEME_TOKEN_MAP = [
  ["--bg", "--bg-raised"],
  ["--surface", "--bg-group-card"],
  ["--surface-subtle", "--bg-control"],
  ["--hairline", "--border-default"],
  ["--ink", "--text-primary"],
  ["--muted", "--text-secondary"],
  ["--fill-muted", "--visual-fill-muted"],
  ["--accent-soft", "--visual-accent-soft"],
  ["--success-soft", "--visual-success-soft"],
  ["--warn-soft", "--visual-warn-soft"],
  ["--danger-soft", "--visual-danger-soft"],
] as const;

export const VISUAL_THEME_VAR_NAMES = VISUAL_THEME_TOKEN_MAP.map(([name]) => name);

type VisualThemeVarName = (typeof VISUAL_THEME_TOKEN_MAP)[number][0];
export type VisualThemeVars = Partial<Record<VisualThemeVarName, string>>;

interface StyleLookup {
  getPropertyValue(name: string): string;
}

interface SurfaceRootElement {
  dataset?: Record<string, string | undefined>;
}

interface SurfaceDocumentLike<E extends SurfaceRootElement = SurfaceRootElement> {
  documentElement?: E | null;
  defaultView?: {
    getComputedStyle?: (el: E) => StyleLookup;
  } | null;
}

const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i;

function sanitizeVisualThemeVars(
  vars: Record<string, unknown> | null | undefined,
): VisualThemeVars | null {
  if (!vars) return null;
  const out: VisualThemeVars = {};
  let count = 0;
  for (const [name] of VISUAL_THEME_TOKEN_MAP) {
    const raw = vars[name];
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!HEX_COLOR_RE.test(trimmed)) continue;
    out[name] = trimmed;
    count++;
  }
  return count > 0 ? out : null;
}

export function formatVisualThemeCss(
  selector: ":root" | ":host",
  vars: VisualThemeVars | null | undefined,
): string | null {
  const clean = sanitizeVisualThemeVars(vars);
  if (!clean) return null;
  const body = VISUAL_THEME_TOKEN_MAP.flatMap(([name]) => {
    const value = clean[name];
    return value ? [`${name}:${value};`] : [];
  }).join("");
  return body ? `${selector}{${body}}` : null;
}

function readGlobalDocument(): SurfaceDocumentLike | null {
  const value: unknown = Reflect.get(globalThis, "document");
  if (!value || typeof value !== "object") return null;
  return value;
}

function isStyleLookup(value: unknown): value is StyleLookup {
  return (
    typeof value === "object" &&
    value !== null &&
    "getPropertyValue" in value &&
    typeof value.getPropertyValue === "function"
  );
}

function readGlobalComputedStyle(el: SurfaceRootElement): StyleLookup | null {
  const fn: unknown = Reflect.get(globalThis, "getComputedStyle");
  if (typeof fn !== "function") return null;
  const result: unknown = Reflect.apply(fn, globalThis, [el]);
  return isStyleLookup(result) ? result : null;
}

function readComputedFromDocument<E extends SurfaceRootElement>(
  target: SurfaceDocumentLike<E>,
  highContrast: boolean,
): { computed: StyleLookup; amoled: boolean } | null {
  const root = target.documentElement;
  if (!root) return null;
  const amoled = root.dataset?.surface === "amoled";
  if (!amoled && !highContrast) return null;
  const view = target.defaultView;
  const computed =
    typeof view?.getComputedStyle === "function"
      ? view.getComputedStyle(root)
      : readGlobalComputedStyle(root);
  return computed ? { computed, amoled } : null;
}

export function readBlackVisualThemeVars<E extends SurfaceRootElement>(
  doc?: SurfaceDocumentLike<E> | null,
  options?: { highContrast?: boolean },
): VisualThemeVars | null {
  const target = doc ?? null;
  const highContrast = Boolean(options?.highContrast);
  const resolved = target
    ? readComputedFromDocument(target, highContrast)
    : (() => {
        const globalDoc = readGlobalDocument();
        return globalDoc ? readComputedFromDocument(globalDoc, highContrast) : null;
      })();
  if (!resolved) return null;
  const out: VisualThemeVars = {};
  let count = 0;
  for (const [visualVar, appToken] of VISUAL_THEME_TOKEN_MAP) {
    if (!resolved.amoled && visualVar !== "--hairline") continue;
    const raw = resolved.computed.getPropertyValue(appToken).trim();
    if (!HEX_COLOR_RE.test(raw)) continue;
    out[visualVar] = raw;
    count++;
  }
  return count > 0 ? out : null;
}
