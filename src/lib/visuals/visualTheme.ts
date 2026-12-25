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

export function readBlackVisualThemeVars<E extends SurfaceRootElement>(
  doc?: SurfaceDocumentLike<E> | null,
): VisualThemeVars | null {
  const g = globalThis as unknown as {
    document?: SurfaceDocumentLike<E>;
    getComputedStyle?: (el: E) => StyleLookup;
  };
  const target = doc ?? g.document ?? null;
  const root = target?.documentElement;
  if (!root || root.dataset?.surface !== "amoled") return null;
  const view = target?.defaultView;
  const computed =
    typeof view?.getComputedStyle === "function"
      ? view.getComputedStyle(root)
      : typeof g.getComputedStyle === "function"
        ? g.getComputedStyle(root)
        : null;
  if (!computed) return null;
  const out: VisualThemeVars = {};
  let count = 0;
  for (const [visualVar, appToken] of VISUAL_THEME_TOKEN_MAP) {
    const raw = computed.getPropertyValue(appToken).trim();
    if (!HEX_COLOR_RE.test(raw)) continue;
    out[visualVar] = raw;
    count++;
  }
  return count > 0 ? out : null;
}
