import { describe, expect, it } from "vitest";
import { VISUAL_THEME_VAR_NAMES } from "../../lib/visuals/visualTheme";
import { isNode, parseTsModule, unwrapExpr, walk } from "../../test/ast";
import {
  HIGH_CONTRAST,
  label,
  NON_TEST_SOURCES,
  parseRules,
  REDUCED_TRANSPARENCY,
  RULES,
  splitSelectorList,
  splitTopLevel,
  TOKENS,
  type Rule,
} from "./parse";

interface TokenMode {
  name: string;
  surface: "slate" | "amoled";
  highContrast: boolean;
  reducedTransparency: boolean;
}

const SLATE_MODE: TokenMode = {
  name: "slate",
  surface: "slate",
  highContrast: false,
  reducedTransparency: false,
};

const BLACK_MODE: TokenMode = {
  name: "black",
  surface: "amoled",
  highContrast: false,
  reducedTransparency: false,
};

const ALL_MODES: readonly TokenMode[] = [
  SLATE_MODE,
  { name: "slate+high-contrast", surface: "slate", highContrast: true, reducedTransparency: false },
  {
    name: "slate+reduced-transparency",
    surface: "slate",
    highContrast: false,
    reducedTransparency: true,
  },
  {
    name: "slate+high-contrast+reduced-transparency",
    surface: "slate",
    highContrast: true,
    reducedTransparency: true,
  },
  BLACK_MODE,
  {
    name: "black+high-contrast",
    surface: "amoled",
    highContrast: true,
    reducedTransparency: false,
  },
  {
    name: "black+reduced-transparency",
    surface: "amoled",
    highContrast: false,
    reducedTransparency: true,
  },
  {
    name: "black+high-contrast+reduced-transparency",
    surface: "amoled",
    highContrast: true,
    reducedTransparency: true,
  },
];

const HIGH_CONTRAST_AND_REDUCED = new Set([
  "@media (prefers-contrast: more) and (prefers-reduced-transparency: reduce)",
  "@media (prefers-reduced-transparency: reduce) and (prefers-contrast: more)",
]);

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const OPAQUE_HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const VAR_RE = /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*(.+))?\s*\)$/i;
const COLOR_MIX_RE = /^color-mix\(\s*in\s+srgb\s*,(.+)\)$/i;
const RGB_RE = /^rgba?\((.+)\)$/i;

const TOKEN_RULES = RULES.filter((rule) => rule.file === TOKENS);

function matchesModeContext(context: readonly string[], mode: TokenMode): boolean {
  for (const entry of context) {
    if (entry === HIGH_CONTRAST) {
      if (!mode.highContrast) return false;
      continue;
    }
    if (entry === REDUCED_TRANSPARENCY) {
      if (!mode.reducedTransparency) return false;
      continue;
    }
    if (HIGH_CONTRAST_AND_REDUCED.has(entry)) {
      if (!mode.highContrast || !mode.reducedTransparency) return false;
      continue;
    }
    return false;
  }
  return true;
}

function selectorTier(selector: string, surface: "slate" | "amoled"): 1 | 2 | 0 {
  if (selector === ":root") return 1;
  if (surface === "amoled" && selector === ':root[data-surface="amoled"]') return 2;
  return 0;
}

function resolveTokenMap(rules: readonly Rule[], mode: TokenMode): Map<string, string> {
  const matched = rules
    .map((rule, index) => ({
      rule,
      index,
      tier: selectorTier(rule.selector, mode.surface),
    }))
    .filter((item) => item.tier > 0 && matchesModeContext(item.rule.context, mode))
    .sort((a, b) => a.tier - b.tier || a.index - b.index);

  const map = new Map<string, string>();
  for (const { rule } of matched) {
    for (const [prop, val] of rule.entries) {
      if (prop.startsWith("--")) map.set(prop, val);
    }
  }
  return map;
}

function resolveVarChain(
  valueOrToken: string,
  tokens: ReadonlyMap<string, string>,
  seen: ReadonlySet<string> = new Set(),
): string {
  const trimmed = valueOrToken.trim();
  if (trimmed.startsWith("--")) {
    if (seen.has(trimmed)) throw new Error(`Cyclic CSS variable reference: ${trimmed}`);
    const raw = tokens.get(trimmed);
    if (!raw) throw new Error(`Undefined CSS token: ${trimmed}`);
    const nextSeen = new Set(seen);
    nextSeen.add(trimmed);
    return resolveVarChain(raw, tokens, nextSeen);
  }
  const match = VAR_RE.exec(trimmed);
  if (!match) return trimmed;
  const name = match[1];
  if (!name) return trimmed;
  const fallback = match[2]?.trim();
  if (seen.has(name)) throw new Error(`Cyclic CSS variable reference: ${name}`);
  const raw = tokens.get(name);
  if (!raw) {
    if (fallback) return resolveVarChain(fallback, tokens, seen);
    throw new Error(`Undefined CSS token: ${name}`);
  }
  const nextSeen = new Set(seen);
  nextSeen.add(name);
  return resolveVarChain(raw, tokens, nextSeen);
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function parseOpaqueHexToRgb(hex: string): [number, number, number] {
  const clean = hex.slice(1).toLowerCase();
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

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function hexToOklch(hex: string): { l: number; c: number; h: number } {
  const [r8, g8, b8] = parseOpaqueHexToRgb(hex);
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

function contrastRatioHex(fgHex: string, bgHex: string): number {
  const lum = (hex: string) => {
    const [r8, g8, b8] = parseOpaqueHexToRgb(hex);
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

function parseColorMixArg(
  raw: string,
  tokens: ReadonlyMap<string, string>,
  seen: ReadonlySet<string>,
): { rgb: [number, number, number]; pct: number | null } {
  const trimmed = raw.trim();
  const pctMatch = trimmed.match(/^(.*\S)\s+(\d+(?:\.\d+)?)%$/);
  const colorExpr = pctMatch?.[1]?.trim() ?? trimmed;
  const pct = pctMatch?.[2] !== undefined ? Number(pctMatch[2]) : null;
  const resolvedHex = resolveOpaqueHex(colorExpr, tokens, seen);
  return { rgb: parseOpaqueHexToRgb(resolvedHex), pct };
}

function resolveOpaqueHex(
  valueOrToken: string,
  tokens: ReadonlyMap<string, string>,
  seen: ReadonlySet<string> = new Set(),
): string {
  const resolved = resolveVarChain(valueOrToken, tokens, seen);
  if (OPAQUE_HEX_RE.test(resolved)) {
    const [r, g, b] = parseOpaqueHexToRgb(resolved);
    return rgbToHex(r, g, b);
  }
  const rgbMatch = RGB_RE.exec(resolved);
  const rgbInner = rgbMatch?.[1];
  if (rgbInner !== undefined) {
    const parts = rgbInner.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) {
      throw new Error(`Unsupported rgb() color: ${resolved}`);
    }
    const alpha = parts[3] !== undefined ? Number(parts[3]) : 1;
    if (alpha !== 1) throw new Error(`Expected opaque color, got alpha=${alpha}: ${resolved}`);
    const parseChannel = (part: string) =>
      part.endsWith("%") ? (Number.parseFloat(part) / 100) * 255 : Number(part);
    const [rPart, gPart, bPart] = parts;
    if (!rPart || !gPart || !bPart) throw new Error(`Unsupported rgb() color: ${resolved}`);
    return rgbToHex(parseChannel(rPart), parseChannel(gPart), parseChannel(bPart));
  }
  const mixMatch = COLOR_MIX_RE.exec(resolved);
  const mixInner = mixMatch?.[1];
  if (mixInner !== undefined) {
    const args = splitTopLevel(mixInner);
    const [arg0, arg1] = args;
    if (args.length !== 2 || !arg0 || !arg1) {
      throw new Error(`Expected 2 color-mix() arguments: ${resolved}`);
    }
    const left = parseColorMixArg(arg0, tokens, seen);
    const right = parseColorMixArg(arg1, tokens, seen);
    let w1 = left.pct;
    let w2 = right.pct;
    if (w1 === null && w2 === null) {
      w1 = 50;
      w2 = 50;
    } else if (w1 !== null && w2 === null) {
      w2 = 100 - w1;
    } else if (w1 === null && w2 !== null) {
      w1 = 100 - w2;
    }
    if (w1 === null || w2 === null || Math.abs(w1 + w2 - 100) > 1e-6) {
      throw new Error(`Expected opaque 100% color-mix(), got: ${resolved}`);
    }
    const ratio1 = w1 / 100;
    const ratio2 = w2 / 100;
    return rgbToHex(
      left.rgb[0] * ratio1 + right.rgb[0] * ratio2,
      left.rgb[1] * ratio1 + right.rgb[1] * ratio2,
      left.rgb[2] * ratio1 + right.rgb[2] * ratio2,
    );
  }
  throw new Error(`Cannot resolve opaque color from "${valueOrToken}" -> "${resolved}"`);
}

function readVisualThemeTokenMap(): readonly (readonly [string, string])[] {
  const file = "src/lib/visuals/visualTheme.ts";
  const source = NON_TEST_SOURCES[file];
  if (!source) throw new Error(`Missing source file ${file}`);
  const { program } = parseTsModule(file, source);
  const pairs: [string, string][] = [];
  walk(program, (node) => {
    if (node.type !== "VariableDeclarator" || !isNode(node.id) || !isNode(node.init)) return;
    if (node.id.type !== "Identifier" || node.id.name !== "VISUAL_THEME_TOKEN_MAP") return;
    const arrayExpr = unwrapExpr(node.init);
    if (arrayExpr.type !== "ArrayExpression" || !Array.isArray(arrayExpr.elements)) return;
    for (const el of arrayExpr.elements) {
      if (!isNode(el)) continue;
      const tuple = unwrapExpr(el);
      if (tuple.type !== "ArrayExpression" || !Array.isArray(tuple.elements)) continue;
      const [first, second] = tuple.elements;
      if (
        isNode(first) &&
        isNode(second) &&
        first.type === "Literal" &&
        second.type === "Literal" &&
        typeof first.value === "string" &&
        typeof second.value === "string"
      ) {
        pairs.push([first.value, second.value]);
      }
    }
  });
  return pairs;
}

const TEXT_SURFACE_PAIRS: readonly (readonly [fg: string, bg: string])[] = [
  ["--text-primary", "--bg-surface"],
  ["--text-primary", "--bg-canvas"],
  ["--text-primary", "--bg-raised"],
  ["--text-primary", "--bg-dialog-canvas"],
  ["--text-primary", "--bg-group-card"],
  ["--text-primary", "--bg-control"],
  ["--text-primary", "--bg-hover"],
  ["--text-primary", "--bg-active"],
  ["--text-primary", "--bg-user-bubble"],
  ["--text-primary", "--bg-card-soft"],
  ["--text-secondary", "--bg-surface"],
  ["--text-secondary", "--bg-canvas"],
  ["--text-secondary", "--bg-raised"],
  ["--text-secondary", "--bg-dialog-canvas"],
  ["--text-secondary", "--bg-group-card"],
  ["--text-secondary", "--bg-control"],
  ["--text-secondary", "--bg-hover"],
  ["--text-secondary", "--bg-active"],
  ["--text-secondary", "--bg-user-bubble"],
  ["--text-secondary", "--bg-card-soft"],
  ["--text-muted", "--bg-surface"],
  ["--text-muted", "--bg-canvas"],
  ["--text-muted", "--bg-raised"],
  ["--text-muted", "--bg-dialog-canvas"],
  ["--text-muted", "--bg-card-soft"],
  ["--text-muted-raised", "--bg-raised"],
  ["--text-muted-raised", "--bg-dialog-canvas"],
  ["--text-muted-raised", "--bg-group-card"],
  ["--text-muted-raised", "--bg-hover"],
  ["--text-muted-raised", "--bg-user-bubble"],
  ["--text-placeholder", "--bg-surface"],
  ["--accent-text", "--bg-surface"],
  ["--accent-text", "--bg-canvas"],
  ["--accent-text", "--bg-raised"],
  ["--accent-text", "--bg-dialog-canvas"],
  ["--accent-text", "--bg-group-card"],
  ["--danger-text", "--bg-surface"],
  ["--danger-text", "--bg-canvas"],
  ["--danger-text", "--bg-raised"],
  ["--danger-text", "--bg-dialog-canvas"],
  ["--danger-text", "--bg-group-card"],
  ["--text-on-accent", "--accent"],
  ["--text-on-accent", "--accent-hover"],
  ["--text-on-accent", "--accent-active"],
  ["--text-on-accent", "--danger"],
  ["--text-on-accent", "--danger-hover"],
  ["--text-on-accent", "--danger-active"],
];

const REDUCED_TRANSPARENCY_GLASS_PAIRS: readonly (readonly [fg: string, bg: string])[] = [
  ["--on-glass-text-secondary", "--glass-pill-bg"],
  ["--on-glass-text-secondary", "--glass-bar-bg"],
  ["--on-glass-text-secondary", "--glass-smoked-bg"],
  ["--on-glass-text-secondary", "--glass-queue-bg"],
  ["--on-glass-text-secondary", "--glass-rail-bg"],
  ["--on-glass-text-pill", "--glass-pill-bg"],
  ["--on-glass-text-muted", "--glass-pill-bg"],
  ["--on-glass-text-muted", "--glass-bar-bg"],
  ["--on-glass-text-muted", "--glass-smoked-bg"],
  ["--on-glass-text-muted", "--glass-queue-bg"],
  ["--on-glass-text-muted", "--glass-rail-bg"],
  ["--on-glass-text-muted", "--on-glass-active"],
  ["--on-glass-text-muted-raised", "--glass-smoked-bg"],
  ["--on-glass-text-placeholder", "--glass-bar-bg"],
  ["--on-glass-text-placeholder", "--glass-smoked-bg"],
  ["--on-glass-text-placeholder", "--bg-control"],
];

const CONTROL_STROKE_PAIRS: readonly (readonly [fg: string, bg: string])[] = [
  ["--border-control", "--bg-surface"],
  ["--border-control", "--bg-canvas"],
  ["--border-control", "--bg-raised"],
  ["--border-control", "--bg-dialog-canvas"],
  ["--border-control", "--bg-group-card"],
  ["--border-control", "--bg-control"],
  ["--ring", "--bg-surface"],
  ["--ring", "--bg-canvas"],
  ["--ring", "--bg-raised"],
  ["--ring", "--bg-dialog-canvas"],
  ["--ring", "--bg-group-card"],
  ["--ring", "--bg-control"],
];

const SCROLLBAR_THUMB_PAIRS: readonly (readonly [fg: string, bg: string])[] = [
  ["--scrollbar-thumb", "--bg-shell"],
  ["--scrollbar-thumb", "--bg-surface"],
  ["--scrollbar-thumb", "--bg-canvas"],
  ["--scrollbar-thumb", "--bg-raised"],
  ["--scrollbar-thumb", "--bg-dialog-canvas"],
  ["--scrollbar-thumb", "--bg-group-card"],
  ["--scrollbar-thumb", "--bg-control"],
];

const REDUCED_TRANSPARENCY_SCROLLBAR_PAIRS: readonly (readonly [fg: string, bg: string])[] = [
  ["--scrollbar-thumb", "--glass-bar-bg"],
  ["--scrollbar-thumb", "--glass-smoked-bg"],
  ["--scrollbar-thumb", "--glass-rail-bg"],
];

const INK_LADDER = [
  "--text-placeholder",
  "--text-muted",
  "--text-muted-raised",
  "--text-secondary",
  "--text-primary",
] as const;

const REDUCED_ON_GLASS_INK_LADDER = [
  "--on-glass-text-placeholder",
  "--on-glass-text-muted",
  "--on-glass-text-secondary",
] as const;

const SLATE_SURFACE_LADDER = [
  "--bg-media",
  "--bg-shell",
  "--bg-surface",
  "--bg-canvas",
  "--bg-raised",
  "--bg-hover",
  "--bg-user-bubble",
  "--bg-control",
  "--bg-active",
  "--bg-surface-3",
  "--bg-surface-4",
] as const;

const BLACK_SURFACE_LADDER = [
  "--bg-canvas",
  "--bg-surface",
  "--bg-card-soft",
  "--bg-raised",
  "--bg-user-bubble",
  "--bg-group-card",
  "--bg-hover",
  "--bg-control",
  "--bg-active",
  "--bg-surface-3",
  "--bg-surface-4",
] as const;

function findContrastFailures(
  rules: readonly Rule[],
  modes: readonly TokenMode[],
  pairs: readonly (readonly [string, string])[],
  minRatio: number,
): string[] {
  const failures: string[] = [];
  for (const mode of modes) {
    const tokens = resolveTokenMap(rules, mode);
    for (const [fg, bg] of pairs) {
      const fgHex = resolveOpaqueHex(fg, tokens);
      const bgHex = resolveOpaqueHex(bg, tokens);
      const ratio = contrastRatioHex(fgHex, bgHex);
      if (ratio < minRatio) {
        failures.push(
          `${mode.name}: ${fg} (${fgHex}) on ${bg} (${bgHex}) = ${ratio.toFixed(2)}:1 < ${minRatio}:1`,
        );
      }
    }
  }
  return failures;
}

function parseColorRgba(
  valueOrToken: string,
  tokens: ReadonlyMap<string, string>,
): { rgb: [number, number, number]; alpha: number } {
  const resolved = resolveVarChain(valueOrToken, tokens);
  const mix = COLOR_MIX_RE.exec(resolved)?.[1];
  if (mix) {
    const [color, background] = splitTopLevel(mix);
    if (color && background?.trim() === "transparent") {
      const { rgb, pct } = parseColorMixArg(color, tokens, new Set());
      return { rgb, alpha: (pct ?? 50) / 100 };
    }
  }
  const rgbMatch = RGB_RE.exec(resolved);
  const rgbInner = rgbMatch?.[1];
  if (rgbInner !== undefined) {
    const parts = rgbInner.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) {
      throw new Error(`Unsupported rgb() color: ${resolved}`);
    }
    const parseChannel = (part: string) =>
      part.endsWith("%") ? (Number.parseFloat(part) / 100) * 255 : Number(part);
    const [rPart, gPart, bPart, aPart] = parts;
    if (!rPart || !gPart || !bPart) throw new Error(`Unsupported rgb() color: ${resolved}`);
    const alpha =
      aPart === undefined
        ? 1
        : aPart.endsWith("%")
          ? Number.parseFloat(aPart) / 100
          : Number(aPart);
    return { rgb: [parseChannel(rPart), parseChannel(gPart), parseChannel(bPart)], alpha };
  }
  return { rgb: parseOpaqueHexToRgb(resolveOpaqueHex(resolved, tokens)), alpha: 1 };
}

function compositeOverHex(
  valueOrToken: string,
  bgHex: string,
  tokens: ReadonlyMap<string, string>,
): string {
  const fg = parseColorRgba(valueOrToken, tokens);
  const bg = parseOpaqueHexToRgb(bgHex);
  const alpha = Math.min(1, Math.max(0, fg.alpha));
  return rgbToHex(
    fg.rgb[0] * alpha + bg[0] * (1 - alpha),
    fg.rgb[1] * alpha + bg[1] * (1 - alpha),
    fg.rgb[2] * alpha + bg[2] * (1 - alpha),
  );
}

function findBlackGlassHierarchyOffenders(
  black: ReadonlyMap<string, string>,
  slateCanvasL: number,
): string[] {
  const offenders: string[] = [];
  const canvasHex = resolveOpaqueHex("--bg-canvas", black);
  const barHex = compositeOverHex("--glass-bar-bg", canvasHex, black);
  const pillHex = compositeOverHex("--glass-pill-bg", canvasHex, black);
  const smokedHex = compositeOverHex("--glass-smoked-bg", canvasHex, black);
  const barL = hexToOklch(barHex).l;
  const pillL = hexToOklch(pillHex).l;
  const smokedL = hexToOklch(smokedHex).l;

  if (!(barL < pillL && pillL < smokedL)) {
    offenders.push(
      `Expected composited bar (${barHex}, L=${barL.toFixed(4)}) < pill (${pillHex}, L=${pillL.toFixed(4)}) < smoked (${smokedHex}, L=${smokedL.toFixed(4)})`,
    );
  }
  const deltaL = smokedL - barL;
  if (deltaL > 0.02) {
    offenders.push(
      `Composer->Popover delta L=${deltaL.toFixed(4)} (${barHex} -> ${smokedHex}) exceeds 0.02`,
    );
  }
  if (!(smokedL < slateCanvasL)) {
    offenders.push(
      `Black popover (${smokedHex}, L=${smokedL.toFixed(4)}) must stay calmer than Slate canvas (L=${slateCanvasL.toFixed(4)})`,
    );
  }

  for (const [glassToken, tintToken] of [
    ["--glass-hover", "--glass-tint-hover"],
    ["--glass-active", "--glass-tint-active"],
  ] as const) {
    const directHex = compositeOverHex(glassToken, canvasHex, black);
    const tintedHex = compositeOverHex(tintToken, pillHex, black);
    const diff = Math.abs(hexToOklch(directHex).l - hexToOklch(tintedHex).l);
    if (diff > 0.01) {
      offenders.push(
        `${glassToken} (${directHex}) diverges from ${tintToken} over pill (${tintedHex}) by dL=${diff.toFixed(4)}`,
      );
    }
  }
  return offenders;
}

function findLadderFailures(
  tokens: ReadonlyMap<string, string>,
  ladder: readonly string[],
  label: string,
): string[] {
  const failures: string[] = [];
  for (let i = 1; i < ladder.length; i++) {
    const prev = ladder[i - 1];
    const next = ladder[i];
    if (!prev || !next) continue;
    const prevHex = resolveOpaqueHex(prev, tokens);
    const nextHex = resolveOpaqueHex(next, tokens);
    const prevL = hexToOklch(prevHex).l;
    const nextL = hexToOklch(nextHex).l;
    if (!(nextL > prevL)) {
      failures.push(
        `${label}: ${next} (${nextHex}, L=${nextL.toFixed(4)}) must be lighter than ${prev} (${prevHex}, L=${prevL.toFixed(4)})`,
      );
    }
  }
  return failures;
}

describe("static token contrast, ladder, polarity, and workbench sync contracts", () => {
  it("resolves keyboard-dependent custom properties below the document root", () => {
    const scoped = new Set(
      RULES.filter(
        (rule) => rule.file === "src/styles/base.css" && rule.selector.includes("keyboard"),
      )
        .flatMap((rule) => [...rule.decls.keys()])
        .filter((name) => name.startsWith("--")),
    );
    expect(scoped.has("--safe-bottom")).toBe(true);
    const offenders = RULES.filter(
      (rule) =>
        rule.selector.includes(":root") &&
        splitSelectorList(rule.selector).some((selector) =>
          /^:root(?:\[[^\]]+\])*$/.test(selector),
        ),
    ).flatMap((rule) =>
      rule.entries.flatMap(([name, value]) =>
        name.startsWith("--") &&
        [...value.matchAll(/var\(\s*(--[\w-]+)/g)].some(([, ref]) => ref && scoped.has(ref))
          ? [`${label(rule)} ${name}`]
          : [],
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("clears WCAG AA (>= 4.5:1) for canonical opaque text-on-surface pairs across all surface and preference modes", () => {
    expect(findContrastFailures(TOKEN_RULES, ALL_MODES, TEXT_SURFACE_PAIRS, 4.5)).toEqual([]);

    const reducedModes = ALL_MODES.filter((mode) => mode.reducedTransparency);
    expect(
      findContrastFailures(TOKEN_RULES, reducedModes, REDUCED_TRANSPARENCY_GLASS_PAIRS, 4.5),
    ).toEqual([]);

    const synthetic = parseRules(
      TOKENS,
      `:root { --bg-surface: #11151b; --text-placeholder: #6b7688; }`,
    );
    expect(
      findContrastFailures(synthetic, [SLATE_MODE], [["--text-placeholder", "--bg-surface"]], 4.5),
    ).toHaveLength(1);
  });

  it("clears WCAG AA (>= 4.5:1) for composited translucent on-glass text and tinted-surface ink pairs", () => {
    const glassModes = ALL_MODES.filter((mode) => !mode.reducedTransparency);
    for (const mode of glassModes) {
      const tokens = resolveTokenMap(TOKEN_RULES, mode);
      const canvas = resolveOpaqueHex("--bg-canvas", tokens);
      const glassBgs = ["--glass-bar-bg", "--glass-smoked-bg", "--glass-pill-bg"].map(
        (name) => [name, compositeOverHex(name, canvas, tokens)] as const,
      );
      for (const [glassName, glassHex] of glassBgs) {
        for (const fg of [
          "--on-glass-text-placeholder",
          "--on-glass-text-muted",
          "--on-glass-text-muted-raised",
        ]) {
          const fgHex = compositeOverHex(fg, glassHex, tokens);
          expect(
            contrastRatioHex(fgHex, glassHex),
            `${mode.name} ${fg} (${fgHex}) on ${glassName} (${glassHex})`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      const smoked = compositeOverHex("--glass-smoked-bg", canvas, tokens);
      for (const layer of ["--on-glass-surface", "--on-glass-control", "--on-glass-active"]) {
        const layerHex = compositeOverHex(layer, smoked, tokens);
        for (const fg of ["--on-glass-text-muted", "--on-glass-text-muted-raised"]) {
          const fgHex = compositeOverHex(fg, layerHex, tokens);
          expect(
            contrastRatioHex(fgHex, layerHex),
            `${mode.name} ${fg} (${fgHex}) on ${layer} (${layerHex})`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    for (const mode of ALL_MODES) {
      const tokens = resolveTokenMap(TOKEN_RULES, mode);
      const checks: readonly (readonly [string, string, string])[] = [
        ["--accent-tint-ink", "--accent-tint", "--bg-raised"],
        ["--accent-muted-ink", "--accent-tint", "--bg-group-card"],
        ["--success-muted-ink", "--success-tint", "--bg-group-card"],
        ["--warn-muted-ink", "--warn-soft", "--bg-canvas"],
        ["--warn-muted-ink", "--warn-tint", "--bg-group-card"],
      ];
      for (const [ink, wash, base] of checks) {
        const bgHex = compositeOverHex(wash, resolveOpaqueHex(base, tokens), tokens);
        const fgHex = resolveOpaqueHex(ink, tokens);
        expect(
          contrastRatioHex(fgHex, bgHex),
          `${mode.name} ${ink} (${fgHex}) on ${wash}/${base} (${bgHex})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps diff signs and text legible over stacked washes and marks", () => {
    for (const mode of ALL_MODES) {
      const tokens = resolveTokenMap(TOKEN_RULES, mode);
      for (const surface of ["--bg-surface", "--bg-canvas"]) {
        const base = resolveOpaqueHex(surface, tokens);
        for (const side of ["add", "del"]) {
          const wash = compositeOverHex(`--diff-${side}-bg`, base, tokens);
          const mark = compositeOverHex(`--diff-${side}-mark`, wash, tokens);
          const check = (fg: string, bg: string, min = 4.5) =>
            expect(
              contrastRatioHex(resolveOpaqueHex(fg, tokens), bg),
              `${mode.name} ${fg} on ${bg}`,
            ).toBeGreaterThanOrEqual(min);
          check("--text-primary", mark);
          check("--text-primary", wash);
          check("--text-secondary", wash);
          check(side === "add" ? "--diff-add" : "--diff-del-sign", wash, 5.5);
        }
      }
    }
  });

  it("clears WCAG non-text contrast (>= 3:1) for control strokes, focus rings, and scrollbar thumbs across all modes", () => {
    const reducedModes = ALL_MODES.filter((mode) => mode.reducedTransparency);
    expect(findContrastFailures(TOKEN_RULES, ALL_MODES, CONTROL_STROKE_PAIRS, 3)).toEqual([]);
    expect(findContrastFailures(TOKEN_RULES, ALL_MODES, SCROLLBAR_THUMB_PAIRS, 3)).toEqual([]);
    expect(
      findContrastFailures(TOKEN_RULES, reducedModes, REDUCED_TRANSPARENCY_SCROLLBAR_PAIRS, 3),
    ).toEqual([]);

    for (const mode of ALL_MODES) {
      const tokens = resolveTokenMap(TOKEN_RULES, mode);
      const normalArc = resolveOpaqueHex("--text-muted", tokens);
      const warnArc = resolveOpaqueHex("--warn", tokens);
      const dangerArc = resolveOpaqueHex("--danger", tokens);
      for (const surface of ["--bg-surface", "--bg-canvas"]) {
        const base = resolveOpaqueHex(surface, tokens);
        const trackHex = compositeOverHex("--context-ring-track", base, tokens);
        expect(
          contrastRatioHex(normalArc, base),
          `${mode.name} context arc (${normalArc}) on ${surface} (${base})`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatioHex(normalArc, trackHex),
          `${mode.name} context arc (${normalArc}) vs track (${trackHex})`,
        ).toBeGreaterThanOrEqual(2.5);
        expect(
          contrastRatioHex(warnArc, trackHex),
          `${mode.name} warn arc (${warnArc}) vs track (${trackHex})`,
        ).toBeGreaterThanOrEqual(3);
        const dangerBg = compositeOverHex("--danger-soft", base, tokens);
        const dangerTrack = compositeOverHex("--context-ring-track-danger", dangerBg, tokens);
        expect(
          contrastRatioHex(dangerArc, dangerBg),
          `${mode.name} danger arc (${dangerArc}) on danger-soft/${surface} (${dangerBg})`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatioHex(dangerArc, dangerTrack),
          `${mode.name} danger arc (${dangerArc}) vs danger track (${dangerTrack})`,
        ).toBeGreaterThanOrEqual(2.5);
      }
    }

    const p3Decls = new Map(
      TOKEN_RULES.filter(
        (r) => r.selector === ":root" && r.context.includes("@media (color-gamut: p3)"),
      ).flatMap((r) => r.entries),
    );
    for (const token of [
      "--accent",
      "--accent-text",
      "--accent-sky",
      "--ring",
      "--success",
      "--warn",
      "--danger",
      "--danger-text",
    ]) {
      expect(p3Decls.get(token), `Provide P3 OKLCH override for ${token}`).toMatch(/^oklch\(/);
    }

    for (const surface of ["slate", "amoled"] as const) {
      const base = resolveTokenMap(TOKEN_RULES, {
        name: surface,
        surface,
        highContrast: false,
        reducedTransparency: false,
      });
      const high = resolveTokenMap(TOKEN_RULES, {
        name: `${surface}+high-contrast`,
        surface,
        highContrast: true,
        reducedTransparency: false,
      });
      const baseHex = resolveOpaqueHex("--scrollbar-thumb", base);
      const highHex = resolveOpaqueHex("--scrollbar-thumb", high);
      expect(
        hexToOklch(highHex).l,
        `${surface}: high-contrast --scrollbar-thumb (${highHex}) must step strictly lighter than default (${baseHex})`,
      ).toBeGreaterThan(hexToOklch(baseHex).l);
    }

    const scrollbarOffenders: string[] = [];
    for (const rule of RULES) {
      for (const [prop, val] of rule.entries) {
        if (
          prop === "scrollbar-color" &&
          val !== "var(--scrollbar-thumb) transparent" &&
          val !== "transparent transparent"
        ) {
          scrollbarOffenders.push(`${rule.file}:${rule.line} ${rule.selector} ${prop}: ${val}`);
        }
        if (
          (prop === "transition" || prop === "transition-property") &&
          /\bscrollbar-color\b/i.test(val)
        ) {
          scrollbarOffenders.push(`${rule.file}:${rule.line} ${rule.selector} ${prop}: ${val}`);
        }
      }
    }
    expect(scrollbarOffenders).toEqual([]);

    const synthetic = parseRules(
      TOKENS,
      `:root { --bg-group-card: #1e242b; --border-control: #3e4651; --bg-canvas: #151a20; --scrollbar-thumb: #2d343f; }`,
    );
    expect(
      findContrastFailures(synthetic, [SLATE_MODE], [["--border-control", "--bg-group-card"]], 3),
    ).toHaveLength(1);
    expect(
      findContrastFailures(synthetic, [SLATE_MODE], [["--scrollbar-thumb", "--bg-canvas"]], 3),
    ).toHaveLength(1);
  });

  it("maintains monotonic OKLCH lightness ladders and surface polarity on both Slate and Black", () => {
    const slate = resolveTokenMap(TOKEN_RULES, SLATE_MODE);
    const black = resolveTokenMap(TOKEN_RULES, BLACK_MODE);

    expect(findLadderFailures(slate, SLATE_SURFACE_LADDER, "slate surfaces")).toEqual([]);
    expect(findLadderFailures(slate, INK_LADDER, "slate inks")).toEqual([]);

    expect(resolveOpaqueHex("--bg-media", black)).toBe("#000000");
    expect(resolveOpaqueHex("--bg-shell", black)).toBe("#000000");
    expect(resolveOpaqueHex("--bg-canvas", black)).toBe("#000000");
    expect(findLadderFailures(black, BLACK_SURFACE_LADDER, "black surfaces")).toEqual([]);
    expect(findLadderFailures(black, INK_LADDER, "black inks")).toEqual([]);

    for (const mode of ALL_MODES.filter((entry) => entry.reducedTransparency)) {
      const reducedTokens = resolveTokenMap(TOKEN_RULES, mode);
      expect(
        findLadderFailures(
          reducedTokens,
          REDUCED_ON_GLASS_INK_LADDER,
          `${mode.name} on-glass inks`,
        ),
      ).toEqual([]);
    }

    for (const [name, tokens] of [
      ["slate", slate],
      ["black", black],
    ] as const) {
      const groupCardHex = resolveOpaqueHex("--bg-group-card", tokens);
      const dialogCanvasHex = resolveOpaqueHex("--bg-dialog-canvas", tokens);
      expect(
        hexToOklch(groupCardHex).l,
        `${name}: --bg-group-card (${groupCardHex}) must stay strictly lighter than --bg-dialog-canvas (${dialogCanvasHex})`,
      ).toBeGreaterThan(hexToOklch(dialogCanvasHex).l);
    }

    const inverted = resolveTokenMap(
      parseRules(TOKENS, `:root { --bg-surface: #151a20; --bg-canvas: #11151b; }`),
      SLATE_MODE,
    );
    expect(findLadderFailures(inverted, ["--bg-surface", "--bg-canvas"], "inverted")).toHaveLength(
      1,
    );
  });

  it("keeps Black composited floating-glass hierarchy bounded and pill hover/active states aligned", () => {
    const slate = resolveTokenMap(TOKEN_RULES, SLATE_MODE);
    const black = resolveTokenMap(TOKEN_RULES, BLACK_MODE);
    const slateCanvasL = hexToOklch(resolveOpaqueHex("--bg-canvas", slate)).l;

    expect(findBlackGlassHierarchyOffenders(black, slateCanvasL)).toEqual([]);

    const blackMutedL = hexToOklch(resolveOpaqueHex("--text-muted", black)).l;
    const slateMutedL = hexToOklch(resolveOpaqueHex("--text-muted", slate)).l;
    expect(blackMutedL).toBeLessThan(slateMutedL);

    const overshooting = resolveTokenMap(
      parseRules(
        TOKENS,
        `
          :root {
            --glass-tint-hover: rgba(205, 228, 255, 0.08);
            --glass-tint-active: rgba(205, 228, 255, 0.13);
          }
          :root[data-surface="amoled"] {
            --bg-canvas: #000;
            --glass-bar-bg: rgba(18, 22, 28, 0.88);
            --glass-pill-bg: rgba(24, 29, 36, 0.84);
            --glass-smoked-bg: rgba(24, 29, 36, 0.92);
            --glass-hover: rgba(41, 48, 57, 0.85);
            --glass-active: rgba(51, 59, 69, 0.86);
          }
        `,
      ),
      BLACK_MODE,
    );
    expect(findBlackGlassHierarchyOffenders(overshooting, slateCanvasL).length).toBeGreaterThan(0);
  });

  it("resolves every Black VISUAL_THEME_TOKEN_MAP entry to a valid hex color in tokens.css", () => {
    const pairs = readVisualThemeTokenMap();
    expect(pairs.map(([visualVar]) => visualVar)).toEqual(VISUAL_THEME_VAR_NAMES);

    const black = resolveTokenMap(TOKEN_RULES, BLACK_MODE);
    const offenders: string[] = [];
    for (const [visualVar, appToken] of pairs) {
      const resolved = resolveVarChain(appToken, black);
      if (!HEX_COLOR_RE.test(resolved)) {
        offenders.push(`${visualVar} -> ${appToken} resolved to non-hex "${resolved}"`);
      }
    }
    expect(offenders).toEqual([]);

    const badBlack = resolveTokenMap(
      parseRules(
        TOKENS,
        `:root { --bg-group-card: color-mix(in srgb, #232a32 44%, #1a1f26); } :root[data-surface="amoled"] { --bg-raised: #0f1217; --visual-fill-muted: #4a546; --visual-accent-soft: #1c26344; }`,
      ),
      BLACK_MODE,
    );
    expect(HEX_COLOR_RE.test(resolveVarChain("--bg-group-card", badBlack))).toBe(false);
    expect(HEX_COLOR_RE.test(resolveVarChain("--visual-fill-muted", badBlack))).toBe(false);
    expect(HEX_COLOR_RE.test(resolveVarChain("--visual-accent-soft", badBlack))).toBe(false);
  });
});
