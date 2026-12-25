import { describe, expect, it } from "vitest";
import { DRAWER_OVERSHOOT_LIMIT_PX, SHEET_OVERSHOOT_LIMIT_PX } from "../lib/motion/gestures";
import { MOBILE_BREAKPOINT } from "../lib/shell/layout";
import { SHIMMER_PERIOD_MS } from "../lib/timeline/statusRow";

const fsMod = "node:fs";
const pathMod = "node:path";
const { readdirSync, readFileSync } = (await import(/* @vite-ignore */ fsMod)) as {
  readdirSync: (dir: string, opts: { recursive: true; encoding: "utf8" }) => string[];
  readFileSync: (file: string, encoding: "utf8") => string;
};
const path = (await import(/* @vite-ignore */ pathMod)) as {
  join: (...parts: string[]) => string;
};

type Rule = {
  file: string;
  selector: string;
  context: readonly string[];
  entries: readonly (readonly [property: string, value: string])[];
  decls: Map<string, string>;
};

const ROOT = decodeURIComponent(new URL("../..", import.meta.url).pathname);
const SRC = path.join(ROOT, "src");
const TOKENS = "src/styles/tokens.css";
const REDUCED_TRANSPARENCY = "@media (prefers-reduced-transparency: reduce)";
const HIGH_CONTRAST = "@media (prefers-contrast: more)";

const OVERLAY_LAYERS: Readonly<Record<string, readonly string[]>> = {
  "src/components/ui/Overlay.module.css": [
    ".popover",
    ".popoverGlass",
    ".popoverBody",
    ".popoverRim",
    ".panelLayered",
    ".panelGlass",
    ".dialogGlass",
    ".dialogRim",
    ".contentLayered",
    ".modal",
    ".modalGlint",
    ".sheet",
    ".scrim",
  ],
  "src/components/ui/SplitDialog.module.css": [".window", ".railGlass", ".windowRim"],
  "src/components/ui/FloatingGlass.module.css": [".frame", ".backdrop", ".content"],
  "src/components/ui/MicroGlass.module.css": [".shell", ".backdrop"],
  "src/components/ui/States.module.css": [
    ".floating",
    ".floatingSmoked",
    ".floatingInline",
    ".floatingGlass",
    ".floatingContent",
    ".floatingDanger",
  ],
  "src/components/thread/WorktreeSetupBanner.module.css": [".banner", ".glass"],
  "src/components/ui/SearchField.module.css": [".bar", ".barGlass", ".barContent"],
  "src/components/ui/TooltipHost.module.css": [".positioner", ".tooltip", ".glass", ".content"],
  "src/components/ui/LinkPreview.module.css": [".preview", ".glass"],
};

const SHEEN_PROP_LEAF_CLASSES = new Set([
  ".sheenRim",
  ".modalGlint",
  ".windowRim",
  ".dialogRim",
  ".popoverRim",
  ".cardRim",
  ".rimGlint",
]);

function toEntries(statements: readonly string[]): [string, string][] {
  const entries: [string, string][] = [];
  for (const statement of statements) {
    const colon = statement.indexOf(":");
    if (colon < 0) continue;
    const property = statement.slice(0, colon).trim().toLowerCase();
    const value = statement
      .slice(colon + 1)
      .replace(/!\s*important/i, "")
      .trim()
      .replace(/\s+/g, " ");
    if (property) entries.push([property, value]);
  }
  return entries;
}

function parseRules(file: string, css: string): Rule[] {
  const rules: Rule[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const stack: { selector: string; statements: string[] }[] = [];
  let buffer = "";
  let quote = "";
  let parens = 0;
  const flush = () => {
    if (stack.length > 0 && buffer.trim()) stack[stack.length - 1].statements.push(buffer);
    buffer = "";
  };
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = "";
      buffer += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
    } else if (ch === "(") {
      parens++;
      buffer += ch;
    } else if (ch === ")") {
      parens = Math.max(0, parens - 1);
      buffer += ch;
    } else if (parens > 0) {
      buffer += ch;
    } else if (ch === "{") {
      stack.push({ selector: buffer.trim().replace(/\s+/g, " "), statements: [] });
      buffer = "";
    } else if (ch === "}") {
      flush();
      const frame = stack.pop();
      if (!frame) continue;
      const entries = toEntries(frame.statements);
      const context = stack.map((outer) => outer.selector);
      if (entries.length > 0)
        rules.push({ file, selector: frame.selector, context, entries, decls: new Map(entries) });
    } else if (ch === ";") {
      if (stack.length > 0) flush();
      else buffer = "";
    } else {
      buffer += ch;
    }
  }
  return rules;
}

function splitTopLevel(value: string, splitBrackets = false): string[] {
  const parts: string[] = [];
  let depth = 0;
  let brackets = 0;
  let current = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (splitBrackets && ch === "[") brackets++;
    else if (splitBrackets && ch === "]") brackets = Math.max(0, brackets - 1);
    if (ch === "," && depth === 0 && brackets === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function listSrcFiles(ext: RegExp): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => ext.test(f))
    .map((f) => `src/${f}`)
    .slice()
    .sort();
}

const CSS_FILES = listSrcFiles(/\.css$/);
const CSS_SOURCES: Record<string, string> = Object.fromEntries(
  CSS_FILES.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
);
const RULES = CSS_FILES.flatMap((file) => parseRules(file, CSS_SOURCES[file]));
const NON_TEST_SOURCES: Record<string, string> = Object.fromEntries(
  listSrcFiles(/\.(?:ts|tsx)$/)
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
);
const label = (r: Rule) => `${r.file} ${r.selector}`;
const decl = (file: string, selector: string, property: string) =>
  RULES.filter((r) => r.file === file && r.selector === selector)
    .map((r) => r.decls.get(property))
    .filter((value) => value !== undefined)
    .at(-1);

function hasTwinBefore(r: Rule, webkitProp: string, standardProp: string): boolean {
  const at = (prop: string) => r.entries.flatMap(([name], i) => (name === prop ? [i] : []));
  const w = at(webkitProp);
  const s = at(standardProp);
  return (
    w.length === 1 &&
    s.length === 1 &&
    w[0] === s[0] - 1 &&
    r.entries[w[0]][1] === r.entries[s[0]][1]
  );
}

function parseTransitionLayer(layer: string): { property: string | null; duration: string | null } {
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of layer.trim()) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  const duration = tokens.find((t) => /^-?(?:\d+\.?\d*|\.\d+)m?s$/i.test(t)) ?? null;
  const property =
    tokens.find(
      (t) =>
        !/^-?(?:\d+\.?\d*|\.\d+)m?s$/i.test(t) &&
        !/^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|allow-discrete|normal)$/i.test(
          t,
        ) &&
        !/^(?:cubic-bezier|steps|linear)\(/i.test(t) &&
        !/^var\(--(?:dur|ease)-/i.test(t),
    ) ?? null;
  return { property, duration };
}

const isZeroDuration = (token: string) => /^0(?:\.0+)?(?:m?s)$/i.test(token.trim());

function findBoxShadowTransitionOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css")) continue;
    for (const [property, value] of r.entries) {
      if (property === "transition") {
        for (const layer of splitTopLevel(value)) {
          const parsed = parseTransitionLayer(layer);
          if (parsed.property?.toLowerCase() !== "box-shadow") continue;
          if (!parsed.duration || !isZeroDuration(parsed.duration))
            offenders.push(`${label(r)} ${layer}`);
        }
      } else if (property === "transition-property" && /\bbox-shadow\b/i.test(value)) {
        const durations = splitTopLevel(r.decls.get("transition-duration") ?? "");
        const props = splitTopLevel(value);
        const idx = props.findIndex((p) => p.toLowerCase() === "box-shadow");
        if (!isZeroDuration(durations[idx] ?? durations[0] ?? "")) {
          offenders.push(`${label(r)} transition-property: ${value}`);
        }
      }
    }
  }
  return offenders;
}

const INSET_ONLY_SHADOW_TOKENS = new Set([
  "var(--glass-bevel)",
  "var(--specular)",
  "var(--shadow-row-edge)",
]);

const CO_APPLIED_CLIP_SHADOW_CLASSES: Readonly<Record<string, readonly (readonly string[])[]>> = {
  "src/components/ui/Overlay.module.css": [
    [".panel", ".modal"],
    [".panel", ".sheet"],
  ],
};

function parseSelectorTarget(part: string): { target: string; host: string | null } {
  const stripModifiers = (compound: string): string => {
    let out = "";
    let depth = 0;
    let inBracket = 0;
    for (let i = 0; i < compound.length; i++) {
      const ch = compound[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "[") inBracket++;
      else if (ch === "]") inBracket = Math.max(0, inBracket - 1);
      else if (depth === 0 && inBracket === 0) {
        if (ch === ":") {
          while (i + 1 < compound.length && /[\w-]/.test(compound[i + 1])) i++;
          continue;
        }
        out += ch;
      }
    }
    return out.trim();
  };
  const pseudo = part.match(/(::[\w-]+)$/)?.[1] ?? "";
  const withoutPseudo = pseudo ? part.slice(0, -pseudo.length).trim() : part.trim();
  const segments: string[] = [];
  let depth = 0;
  let inBracket = 0;
  let current = "";
  for (const ch of withoutPseudo) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "[") inBracket++;
    else if (ch === "]") inBracket = Math.max(0, inBracket - 1);
    if (depth === 0 && inBracket === 0 && /[\s>+~]/.test(ch)) {
      if (current.trim()) segments.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) segments.push(current.trim());
  const subject = stripModifiers(segments.at(-1) ?? "");
  const primary = subject.match(/^(\.[\w-]+|[a-z][\w-]*)/i)?.[1] ?? subject;
  return { target: `${primary}${pseudo}`, host: pseudo ? primary : null };
}

function hasOuterBoxShadow(value: string): boolean {
  if (!value || value === "none") return false;
  return splitTopLevel(value).some((layer) => {
    const trimmed = layer.trim();
    if (!trimmed || trimmed === "none") return false;
    if (/^inset\b/i.test(trimmed) || /\binset$/i.test(trimmed)) return false;
    return !INSET_ONLY_SHADOW_TOKENS.has(trimmed);
  });
}

function findCornerShapeClipShadowViolations(
  rules: readonly Rule[],
  coApplied: Readonly<
    Record<string, readonly (readonly string[])[]>
  > = CO_APPLIED_CLIP_SHADOW_CLASSES,
): string[] {
  type State = {
    hasNonRoundCorner: boolean;
    inheritsCorner: boolean;
    isRoundPill: boolean;
    hasOuterShadow: boolean;
    overflow: string | undefined;
    overflowX: string | undefined;
    overflowY: string | undefined;
    willChangeTransform: boolean;
    baseTransform: string | undefined;
    openTransform: string | undefined;
    host: string | null;
  };
  const emptyState = (host: string | null): State => ({
    hasNonRoundCorner: false,
    inheritsCorner: false,
    isRoundPill: false,
    hasOuterShadow: false,
    overflow: undefined,
    overflowX: undefined,
    overflowY: undefined,
    willChangeTransform: false,
    baseTransform: undefined,
    openTransform: undefined,
    host,
  });
  const isClipOverflow = (s: State) =>
    [s.overflow, s.overflowX, s.overflowY].some(
      (v) => v !== undefined && /\b(?:hidden|clip)\b/.test(v),
    );
  const isCompositedAtRest = (s: State) =>
    s.willChangeTransform ||
    (s.openTransform !== undefined
      ? s.openTransform !== "none"
      : s.baseTransform !== undefined && s.baseTransform !== "none");
  const byFile = new Map<string, Rule[]>();
  for (const r of rules) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  const violations: string[] = [];
  for (const [file, fileRules] of byFile) {
    const targets = new Map<string, State>();
    for (const r of fileRules) {
      if (
        r.context.some(
          (c) => c.startsWith("@keyframes") || c.includes("prefers-reduced-motion: reduce"),
        )
      )
        continue;
      const corner = r.decls.get("corner-shape");
      const radius = r.decls.get("border-radius");
      const shadow = r.decls.get("box-shadow");
      const overflow = r.decls.get("overflow");
      const overflowX = r.decls.get("overflow-x");
      const overflowY = r.decls.get("overflow-y");
      const willChange = r.decls.get("will-change");
      const transform = r.decls.get("transform");
      for (const part of splitTopLevel(r.selector, true)) {
        if (/\[data-motion="none"\]|\[data-exit=/.test(part)) continue;
        const { target, host } = parseSelectorTarget(part);
        if (!target) continue;
        const state = targets.get(target) ?? emptyState(host);
        const isOpenState = /\[data-state="open"\]/.test(part);
        if (corner && corner !== "round" && corner !== "inherit") state.hasNonRoundCorner = true;
        if (corner === "inherit") state.inheritsCorner = true;
        if (radius === "var(--radius-full)") state.isRoundPill = true;
        if (shadow !== undefined) state.hasOuterShadow = hasOuterBoxShadow(shadow);
        if (overflow !== undefined) state.overflow = overflow;
        if (overflowX !== undefined) state.overflowX = overflowX;
        if (overflowY !== undefined) state.overflowY = overflowY;
        if (willChange !== undefined) state.willChangeTransform = /\btransform\b/.test(willChange);
        if (transform !== undefined) {
          if (isOpenState) state.openTransform = transform;
          else state.baseTransform = transform;
        }
        targets.set(target, state);
      }
    }
    const isViolating = (state: State) => {
      const hostState = state.host ? targets.get(state.host) : undefined;
      const nonRound =
        state.hasNonRoundCorner || (state.inheritsCorner && Boolean(hostState?.hasNonRoundCorner));
      const isPill =
        !state.hasNonRoundCorner &&
        (state.isRoundPill || (state.host ? Boolean(hostState?.isRoundPill) : false));
      return (
        nonRound &&
        !isPill &&
        state.hasOuterShadow &&
        isClipOverflow(state) &&
        isCompositedAtRest(state)
      );
    };
    for (const [target, state] of targets) {
      if (isViolating(state)) violations.push(`${file} ${target}`);
    }
    for (const group of coApplied[file] ?? []) {
      const merged = emptyState(null);
      for (const member of group) {
        const st = targets.get(member);
        if (!st) continue;
        if (st.hasNonRoundCorner) merged.hasNonRoundCorner = true;
        if (st.isRoundPill) merged.isRoundPill = true;
        if (st.hasOuterShadow) merged.hasOuterShadow = true;
        if (st.overflow !== undefined) merged.overflow = st.overflow;
        if (st.overflowX !== undefined) merged.overflowX = st.overflowX;
        if (st.overflowY !== undefined) merged.overflowY = st.overflowY;
        if (st.willChangeTransform) merged.willChangeTransform = true;
        if (st.baseTransform !== undefined) merged.baseTransform = st.baseTransform;
        if (st.openTransform !== undefined) merged.openTransform = st.openTransform;
      }
      if (isViolating(merged)) violations.push(`${file} ${group.join("+")}`);
    }
  }
  return violations.slice().sort();
}

function findCornerShapeBlurShadowViolations(rules: readonly Rule[]): string[] {
  const byFile = new Map<string, Rule[]>();
  for (const r of rules) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  const violations: string[] = [];
  for (const [file, fileRules] of byFile) {
    type State = {
      hasBlur: boolean;
      hasShadow: boolean;
      isRoundPill: boolean;
      directNonRound: boolean;
      host: string | null;
    };
    const targets = new Map<string, State>();
    for (const r of fileRules) {
      const blur = r.decls.get("backdrop-filter") ?? r.decls.get("-webkit-backdrop-filter");
      const shadow = r.decls.get("box-shadow");
      const corner = r.decls.get("corner-shape");
      const radius = r.decls.get("border-radius");
      for (const part of splitTopLevel(r.selector, true)) {
        const { target, host } = parseSelectorTarget(part);
        if (!target) continue;
        const state = targets.get(target) ?? {
          hasBlur: false,
          hasShadow: false,
          isRoundPill: false,
          directNonRound: false,
          host,
        };
        if (blur && blur !== "none") state.hasBlur = true;
        if (shadow && shadow !== "none") state.hasShadow = true;
        if (radius === "var(--radius-full)") state.isRoundPill = true;
        if (corner && corner !== "round" && corner !== "inherit") state.directNonRound = true;
        targets.set(target, state);
      }
    }
    for (const [target, state] of targets) {
      const hostState = state.host ? targets.get(state.host) : undefined;
      const isPill =
        !state.directNonRound &&
        (state.isRoundPill ||
          (state.host
            ? Boolean(hostState && !hostState.directNonRound && hostState.isRoundPill)
            : target === "button"));
      if (state.hasBlur && state.hasShadow && !isPill) violations.push(`${file} ${target}`);
    }
  }
  return violations.slice().sort();
}

function hasEaseInCurve(value: string): boolean {
  if (/(?:^|[\s,])ease-in(?:$|[\s,])/.test(value)) return true;
  for (const match of value.matchAll(
    /cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/gi,
  )) {
    const [, x1, y1, x2, y2] = match.map(Number);
    if (x1 >= 0.3 && y1 === 0 && x2 >= 0.9 && y2 >= 0.9) return true;
  }
  return false;
}

function isSpatialExitEase(value: string): boolean {
  if (value.includes("--ease-exit")) return true;
  for (const match of value.matchAll(
    /cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/gi,
  )) {
    const [, x1, y1, x2, y2] = match.map(Number);
    if (
      Math.abs(x1 - 0.4) < 0.01 &&
      Math.abs(y1) < 0.01 &&
      Math.abs(x2 - 0.2) < 0.01 &&
      Math.abs(y2 - 1) < 0.01
    )
      return true;
  }
  return false;
}

function findOverlayExitCurveOffenders(
  rules: readonly Rule[],
  layersByFile: Readonly<Record<string, readonly string[]>>,
): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!(r.file in layersByFile)) continue;
    for (const [property, value] of r.entries) {
      if (
        (property === "transition" ||
          property === "transition-timing-function" ||
          property === "animation") &&
        hasEaseInCurve(value)
      ) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
      if (property === "transition") {
        for (const layer of splitTopLevel(value)) {
          if (
            parseTransitionLayer(layer).property?.toLowerCase() === "transform" &&
            isSpatialExitEase(layer)
          ) {
            offenders.push(`${label(r)} transform uses exit curve: ${layer}`);
          }
        }
      } else if (
        property === "transition-property" &&
        splitTopLevel(value).some((p) => p.toLowerCase() === "transform") &&
        isSpatialExitEase(r.decls.get("transition-timing-function") ?? "")
      ) {
        offenders.push(
          `${label(r)} transform uses exit curve: ${r.decls.get("transition-timing-function")}`,
        );
      }
    }
  }
  return offenders;
}

function findPaneGlideLayoutOffenders(source: string): string[] {
  const offenders: string[] = [];
  for (const m of source.matchAll(
    /\bstyle\??\.\s*(?:margin(?:Left|Right|Top|Bottom)?|width)\s*=/g,
  )) {
    offenders.push(m[0].replace(/\s*=$/, ""));
  }
  for (const m of source.matchAll(
    /\bstyle\??\.setProperty\(\s*["'](?:margin(?:-(?:left|right|top|bottom))?|width)["']/g,
  )) {
    offenders.push(m[0]);
  }
  const propKey = /[{,]\s*["']?(margin(?:Left|Right|Top|Bottom)?|width)["']?\s*:/g;
  const poseBlocks = source.matchAll(
    /(?:pose\s*:\s*\([^)]*\)\s*=>\s*(?:\(\{[\s\S]*?\}\)|\{[\s\S]*?return\s*\{[\s\S]*?\};)|function\s+(?:mainLeftEdgePose|mainRightEdgePose|mainInnerPose|dividerPose)[\s\S]*?\n\})/g,
  );
  for (const block of poseBlocks) {
    for (const m of block[0].matchAll(propKey)) offenders.push(`pose ${m[1]}`);
  }
  return offenders;
}

function readJsxOpeningTag(source: string, startIndex: number): string {
  let braceDepth = 0;
  let quote = "";
  let i = startIndex;
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\" && quote !== "`") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      braceDepth++;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === ">" && braceDepth === 0) {
      return source.slice(startIndex, i + 1);
    }
    i++;
  }
  return source.slice(startIndex);
}

const DIALOG_SHELL_PROPERTY =
  /^(?:background|border|box-shadow|width|(?:min|max)-width|--edge-fade-surface$)/;

function dialogTags(source: string): string[] {
  return [...source.matchAll(/<Dialog(?=[\s>])/g)].map((m) => readJsxOpeningTag(source, m.index));
}

function readJsxClass(tag: string): string {
  const start = tag.search(/\sclass=\{/);
  if (start < 0) return "";
  const open = tag.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < tag.length; i++) {
    if (tag[i] === "{") depth++;
    else if (tag[i] === "}" && --depth === 0) return tag.slice(open + 1, i);
  }
  return "";
}

function findDialogShellOffenders(
  sources: Readonly<Record<string, string>>,
  rules: readonly Rule[],
): string[] {
  const offenders = new Set<string>();
  for (const [file, source] of Object.entries(sources)) {
    const modules = new Map(
      [...source.matchAll(/import (\w+) from "(\.[^"]+\.module\.css)"/g)].map(([, name, from]) => [
        name,
        path.join(file, "..", from),
      ]),
    );
    for (const tag of dialogTags(source)) {
      const value = readJsxClass(tag);
      const classes = [...value.matchAll(/\b(\w+)\.(\w+)\b/g)].filter(([, name]) =>
        modules.has(name),
      );
      if (value && classes.length === 0)
        offenders.add(`${file} passes <Dialog> a class this check can't resolve: ${value}`);
      for (const [, name, cls] of classes) {
        for (const r of rules.filter((rule) => rule.file === modules.get(name))) {
          const paintsPanel = splitTopLevel(r.selector, true).some((part) => {
            const subject =
              part
                .replace(/\([^)]*\)/g, "")
                .split(/[\s>+~]+/)
                .at(-1) ?? "";
            return new RegExp(`\\.${cls}(?![\\w-])`).test(subject);
          });
          if (!paintsPanel) continue;
          for (const [property] of r.entries) {
            if (DIALOG_SHELL_PROPERTY.test(property)) offenders.add(`${label(r)} ${property}`);
          }
        }
      }
    }
  }
  return [...offenders];
}

function findInheritedSheenTransitionOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    const transitionsSheen = r.entries.some(
      ([property, value]) =>
        (property === "transition" || property === "transition-property") &&
        /--g[oxy]\b/.test(value),
    );
    if (!transitionsSheen) continue;
    for (const part of splitTopLevel(r.selector)) {
      if (/::(?:before|after)$/.test(part)) continue;
      const subject = part.split(/[\s>+~]+/).at(-1) ?? "";
      const lastClass = subject.replace(/:not\([^)]*\)/g, "").match(/\.[\w-]+/)?.[0] ?? "";
      if (!SHEEN_PROP_LEAF_CLASSES.has(lastClass)) offenders.push(`${label(r)} (${part})`);
    }
  }
  return offenders;
}

function findUniversalHiddenDescendantOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const pattern = /\[(?:aria-hidden|inert)[^\]]*\][^,{]*[\s>+~]\*(?=[\s>+~.:#[\]]|$)/i;
  for (const r of rules) {
    for (const part of splitTopLevel(r.selector, true)) {
      if (pattern.test(part)) offenders.push(`${label(r)} (${part})`);
    }
  }
  return offenders;
}

const PHONE_MEDIA = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;
const TOUCH_SIZE = "44px";
const NEAR_BREAKPOINT_PX = 4;

function findPhoneBreakpointOffenders(rules: readonly Rule[]): string[] {
  const offenders = new Set<string>();
  for (const r of rules) {
    const media = r.context.filter((outer) => outer.startsWith("@media"));
    for (const [, side, px] of media.join(" ").matchAll(/\((max|min)-width: ([\d.]+)px\)/g)) {
      const expected = side === "max" ? MOBILE_BREAKPOINT - 1 : MOBILE_BREAKPOINT;
      const distance = Math.abs(Number(px) - expected);
      if (distance > 0 && distance <= NEAR_BREAKPOINT_PX) {
        offenders.add(
          `${label(r)}: write the phone breakpoint as (${side}-width: ${expected}px), not ${px}px`,
        );
      }
    }
    const width = media.filter((outer) => /\(max-width:/.test(outer));
    if (width.length === 0 || width.some((outer) => outer.includes(PHONE_MEDIA))) continue;
    for (const [property, value] of r.entries) {
      if (/^(?:min-)?(?:height|width)$/.test(property) && value === TOUCH_SIZE) {
        offenders.add(
          `${label(r)}: move the ${TOUCH_SIZE} touch size (${property}) to @media ${PHONE_MEDIA}, not ${width.join(" ")}`,
        );
      }
    }
  }
  return [...offenders];
}

describe("CSS browser, minifier, and perf invariants", () => {
  it("writes the phone breakpoint and touch sizes only as the shared media query", () => {
    expect(
      findPhoneBreakpointOffenders(RULES),
      `Use @media (max-width: ${MOBILE_BREAKPOINT - 1}px) for phone and 44px touch-target queries and @media (min-width: ${MOBILE_BREAKPOINT}px) for desktop queries (from MOBILE_BREAKPOINT in src/lib/shell/layout.ts)`,
    ).toEqual([]);
    const planted = (css: string) =>
      findPhoneBreakpointOffenders(parseRules("planted.css", css)).length;
    expect(planted("@media (max-width: 767px) { .a { min-height: 44px; } }")).toBe(0);
    expect(planted("@media (max-width: 480px) { .a { gap: 0; } }")).toBe(0);
    expect(planted("@media (max-width: 480px) { .a { min-height: 44px; } }")).toBe(1);
    expect(planted("@media (max-width: 768px) { .a { gap: 0; } }")).toBe(1);
    expect(planted("@media (min-width: 767px) { .a { gap: 0; } }")).toBe(1);
  });

  it("turns disclosure and picker chevrons only through DisclosureChevron", () => {
    const turned = RULES.filter(
      (r) =>
        /\brotate\((?:90|180)deg\)/.test(r.decls.get("transform") ?? "") ||
        r.decls.get("rotate") === "90deg" ||
        r.decls.get("rotate") === "180deg",
    );
    expect(
      [...new Set(turned.map((r) => r.file))],
      "Use DisclosureChevron from src/components/ui/DisclosureChevron.tsx instead of custom 90deg/180deg chevron rotation rules",
    ).toEqual(["src/components/ui/DisclosureChevron.module.css"]);
  });

  it("keeps shimmer keyframe travel and JS period aligned with tokens.css", () => {
    const repeatPx = Number.parseFloat(decl(TOKENS, ":root", "--shimmer-repeat") ?? "");
    const loaderMs = Number.parseFloat(decl(TOKENS, ":root", "--dur-loader") ?? "");
    expect(
      repeatPx,
      "Define a positive --shimmer-repeat length on :root in src/styles/tokens.css",
    ).toBeGreaterThan(0);
    expect(
      SHIMMER_PERIOD_MS,
      "Keep SHIMMER_PERIOD_MS in src/lib/timeline/statusRow.ts equal to --dur-loader in src/styles/tokens.css",
    ).toBe(loaderMs);
    const shimmerTo = (name: string) =>
      RULES.find(
        (r) =>
          r.file === "src/components/ui/Shimmer.module.css" &&
          r.context.includes(`@keyframes ${name}`) &&
          r.selector === "to",
      )?.decls.get("transform");
    expect(
      shimmerTo("shimmerWindow"),
      "Keep @keyframes shimmerWindow in src/components/ui/Shimmer.module.css aligned with --shimmer-repeat in src/styles/tokens.css",
    ).toBe(`translate3d(${repeatPx}px, 0, 0)`);
    expect(
      shimmerTo("shimmerCopy"),
      "Keep @keyframes shimmerCopy in src/components/ui/Shimmer.module.css aligned with --shimmer-repeat in src/styles/tokens.css",
    ).toBe(`translate3d(-${repeatPx}px, 0, 0)`);
  });

  it("wraps global ren-fade keyframes in global(...) inside CSS modules so they are not hashed", () => {
    const bare = RULES.filter(
      (r) =>
        r.file.endsWith(".module.css") &&
        r.entries.some(
          ([prop, val]) =>
            (prop === "animation" || prop === "animation-name") &&
            /(?<!global\()ren-fade-(?:in|out)\b/.test(val),
        ),
    ).map(label);
    expect(
      bare,
      "Wrap ren-fade-in / ren-fade-out (defined in src/styles/base.css) as global(ren-fade-in) or global(ren-fade-out) inside CSS modules so Lightning CSS does not hash them",
    ).toEqual([]);
  });

  it("hides screen-reader-only text only through layout.module.css srOnly", () => {
    const hidden = RULES.filter(
      (r) =>
        r.decls.get("clip-path") === "inset(50%)" ||
        (r.decls.get("clip") ?? "").startsWith("rect("),
    );
    expect(
      [...new Set(hidden.map((r) => r.file))],
      "Use srOnly from src/styles/layout.module.css instead of duplicating clip-path: inset(50%) or clip: rect(...) rules",
    ).toEqual(["src/styles/layout.module.css"]);
  });

  it("pairs -webkit-backdrop-filter and -webkit-mask-image directly before their standard twins", () => {
    const backdrop = RULES.filter(
      (r) =>
        r.file !== TOKENS &&
        r.entries.some(([p]) => p === "backdrop-filter" || p === "-webkit-backdrop-filter"),
    );
    expect(
      backdrop.length,
      `Expected at least one backdrop-filter rule outside ${TOKENS} to verify -webkit-backdrop-filter pairing`,
    ).toBeGreaterThan(0);
    expect(
      backdrop
        .filter((r) => !hasTwinBefore(r, "-webkit-backdrop-filter", "backdrop-filter"))
        .map(label),
      "Declare -webkit-backdrop-filter immediately before backdrop-filter with the exact same value",
    ).toEqual([]);

    const masks = RULES.filter(
      (r) =>
        r.file !== TOKENS &&
        r.entries.some(([p]) => p === "mask-image" || p === "-webkit-mask-image"),
    );
    expect(
      masks.length,
      `Expected at least one mask-image rule outside ${TOKENS} to verify -webkit-mask-image pairing`,
    ).toBeGreaterThan(0);
    expect(
      masks.filter((r) => !hasTwinBefore(r, "-webkit-mask-image", "mask-image")).map(label),
      "Declare -webkit-mask-image immediately before mask-image with the exact same value",
    ).toEqual([]);
  });

  it("never declares translate before transform in the same rule (production minifier trap)", () => {
    const offenders = RULES.filter((r) => {
      const translateAt = r.entries.findIndex(([p]) => p === "translate");
      const transformAt = r.entries.findIndex(([p]) => p === "transform");
      return translateAt >= 0 && transformAt > translateAt;
    }).map(label);
    expect(
      offenders,
      "Declare transform before translate (or use transform only) to avoid the production CSS minifier reordering trap",
    ).toEqual([]);
  });

  it("never combines box-shadow and backdrop-filter on non-round corner-shape surfaces", () => {
    expect(
      findCornerShapeBlurShadowViolations(RULES),
      "Separate backdrop-filter and box-shadow onto distinct layers (e.g. FloatingGlass/Overlay backdrop vs shell layers) on non-round corner-shape surfaces",
    ).toEqual([]);
    expect(
      findCornerShapeBlurShadowViolations(
        parseRules(
          "synthetic/card.css",
          ".card { corner-shape: var(--corner-shape, round); box-shadow: var(--shadow-popover-drop); backdrop-filter: var(--glass-smoked-blur); }",
        ),
      ),
    ).toEqual(["synthetic/card.css .card"]);
  });

  it("never combines non-round corner-shape, outer box-shadow, overflow clipping, and compositing on the same surface", () => {
    expect(findCornerShapeClipShadowViolations(RULES)).toEqual([]);
    expect(
      findCornerShapeClipShadowViolations(
        parseRules(
          "synthetic/dialog.css",
          `
            .hiddenHost { corner-shape: var(--corner-shape, round); box-shadow: var(--shadow-window); overflow: hidden; will-change: transform; }
            .clipHost { corner-shape: superellipse(1.55); box-shadow: var(--shadow-modal-drop); overflow: clip; transform: translate3d(0, 0, 0); }
            .panel { overflow: hidden; }
            .modal { corner-shape: var(--corner-shape, round); box-shadow: var(--shadow-window); will-change: transform; }
            .resting { corner-shape: var(--corner-shape, round); box-shadow: var(--shadow-seated); overflow: hidden; transform: translateY(6px); }
            .resting[data-state="open"] { transform: none; }
            .separated { corner-shape: var(--corner-shape, round); box-shadow: var(--shadow-window); overflow: visible; will-change: transform; }
            .separatedClip { overflow: hidden; corner-shape: inherit; }
          `,
        ),
        { "synthetic/dialog.css": [[".panel", ".modal"]] },
      ),
    ).toEqual([
      "synthetic/dialog.css .clipHost",
      "synthetic/dialog.css .hiddenHost",
      "synthetic/dialog.css .panel+.modal",
    ]);
  });

  it("bans universal sibling combinators, bare img inset shadows, plus-lighter, layered fading rims, and resets blur/rim/bevel under reduced transparency", () => {
    expect(
      RULES.filter((r) => r.file.endsWith(".module.css") && /\*\s*[+~]\s*\*/.test(r.selector)).map(
        label,
      ),
      "Replace * + * / * ~ * universal sibling selectors in CSS modules with flex/grid gap or explicit sibling classes",
    ).toEqual([]);
    expect(
      RULES.filter(
        (r) =>
          r.file !== TOKENS &&
          r.selector
            .split(",")
            .some((part) => /(^|[\s>+~])img(\[[^\]]*\]|:[\w-]+(\([^)]*\))?)*$/.test(part.trim())) &&
          /inset/.test(r.decls.get("box-shadow") ?? ""),
      ).map(label),
      "Apply inset box-shadow to a wrapper or pseudo-element rather than directly on an <img> element",
    ).toEqual([]);
    expect(
      Object.entries(NON_TEST_SOURCES)
        .filter(([, s]) => s.includes("plus-lighter"))
        .map(([f]) => f),
      "Do not use plus-lighter in TS/TSX; use standard color tokens from src/styles/tokens.css",
    ).toEqual([]);
    expect(
      CSS_FILES.filter((file) =>
        readFileSync(path.join(ROOT, file), "utf8").includes("plus-lighter"),
      ),
      "Do not use plus-lighter in CSS; use standard color tokens from src/styles/tokens.css",
    ).toEqual([]);

    const MATERIAL = "src/styles/material.module.css";
    const layeredFadingRims = RULES.filter(
      (r) =>
        r.file !== MATERIAL &&
        r.context.includes("@layer primitives") &&
        r.decls.has("transition") &&
        r.decls.get("transition")!.includes("opacity") &&
        r.selector.split(",").some((part) => /^\.[\w-]+::after$/.test(part.trim())),
    );
    expect(
      layeredFadingRims.map(label),
      "Keep fading ::after rim transitions in src/styles/material.module.css instead of transitioning opacity on @layer primitives ::after selectors",
    ).toEqual([]);

    const reduced = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS && r.selector === ":root" && r.context.includes(REDUCED_TRANSPARENCY),
      ).flatMap((r) => r.entries),
    );
    for (const token of [
      "--glass-micro-blur",
      "--glass-pill-blur",
      "--glass-bar-blur",
      "--glass-smoked-blur",
      "--edge-fade-blur-outer",
      "--edge-fade-top-blur-inner",
    ]) {
      expect(
        reduced.get(token),
        `Reset ${token} to none under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
      ).toBe("none");
    }
    for (const token of ["--glass-edge", "--window-edge"]) {
      expect(
        reduced.get(token),
        `Reset ${token} to var(--border-default) under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
      ).toBe("var(--border-default)");
    }
    for (const token of ["--glass-rim-micro", "--glass-rim-pill", "--glass-rim-smoked"]) {
      expect(
        reduced.get(token),
        `Reset ${token} to none under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
      ).toBe("none");
    }
    expect(
      reduced.get("--glass-bevel"),
      `Reset --glass-bevel to var(--specular) under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("var(--specular)");
    expect(
      reduced.get("--glass-tint-hover"),
      `Reset --glass-tint-hover to var(--bg-hover) under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("var(--bg-hover)");
    expect(
      reduced.get("--glass-tint-active"),
      `Reset --glass-tint-active to var(--bg-active) under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("var(--bg-active)");
    expect(
      reduced.get("--glass-peek-bg"),
      `Reset --glass-peek-bg to var(--bg-raised) under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("var(--bg-raised)");
    expect(
      reduced.get("--shadow-row-edge"),
      `Reset --shadow-row-edge to none under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("none");
    expect(
      reduced.get("--on-glass-surface-4"),
      `Reset --on-glass-surface-4 to var(--bg-surface-4) under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("var(--bg-surface-4)");
    expect(
      reduced.get("--on-glass-text-muted-raised"),
      `Reset --on-glass-text-muted-raised to var(--text-muted-raised) under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("var(--text-muted-raised)");
    expect(
      RULES.filter((r) => r.file === MATERIAL && r.context.some((c) => c.startsWith("@media"))).map(
        label,
      ),
      `Keep @media overrides in ${TOKENS} instead of adding @media blocks inside ${MATERIAL}`,
    ).toEqual([]);

    const onGlass = collectMaterialDecls(RULES, (part) => part === ".onGlass");
    const onVibrancy = collectMaterialDecls(RULES, (part) => part.endsWith(".onVibrancy"));
    for (const token of [
      "--icon-well-bg",
      "--bg-card-soft",
      "--bg-surface-4",
      "--text-muted-raised",
      "--row-edge",
    ]) {
      expect(onGlass?.get(token), `Define ${token} on .onGlass in ${MATERIAL}`).toBeTruthy();
      expect(
        onVibrancy?.get(token),
        `Keep .onVibrancy ${token} aligned with .onGlass in ${MATERIAL}`,
      ).toBe(onGlass?.get(token));
    }

    const modalWillChange = decl(
      "src/components/ui/Overlay.module.css",
      ".modal:not(.panelLayered)",
      "will-change",
    );
    expect(
      modalWillChange ?? "",
      "Remove opacity from will-change on .modal:not(.panelLayered) in src/components/ui/Overlay.module.css so backdrop-filter stays intact",
    ).not.toMatch(/\bopacity\b/);
    expect(
      readFileSync(path.join(ROOT, "src/components/composer/QueueBar.module.css"), "utf8"),
      "Use color tokens from src/styles/tokens.css instead of rgb()/rgba() literals in src/components/composer/QueueBar.module.css",
    ).not.toMatch(/\brgba?\(/);
  });

  it("leaves the dialog shell to Dialog: callers pick a tone and a size, and never paint or size the panel", () => {
    expect(
      findDialogShellOffenders(NON_TEST_SOURCES, RULES),
      'Configure <Dialog> via tone="raised"|"canvas"|"surface" (src/components/ui/Dialog.tsx) and --dialog-w/--dialog-h tokens instead of painting background/border/box-shadow/width on the panel class',
    ).toEqual([]);
    expect(
      findDialogShellOffenders(
        {
          "synthetic/A.tsx": `import styles from "./A.module.css";
            const a = <Dialog when sheet={props.isMobile} onClose={() => close()} class={\`\${styles.panel} \${props.isMobile ? styles.phone : ""}\`}>{() => null}</Dialog>;
            const b = <DialogHeader class={styles.header} />;`,
          "synthetic/B.tsx": `const c = <Dialog when class={panelClass()}>{() => null}</Dialog>;`,
        },
        parseRules(
          "synthetic/A.module.css",
          `
            .panel { --dialog-w: 400px; height: 10px; background: red; }
            .phone[data-short]:not(.x) { max-width: 640px; }
            .panel::after { box-shadow: none; }
            .panel .row, .panelRow, .header { border: 0; }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/A.module.css .panel background",
      "synthetic/A.module.css .panel::after box-shadow",
      "synthetic/A.module.css .phone[data-short]:not(.x) max-width",
      "synthetic/B.tsx passes <Dialog> a class this check can't resolve: panelClass()",
    ]);
  });

  it("draws every Settings fact list through FactList, so no page sets its own padding, columns, or inks", () => {
    const inSettings = (file: string) => file.startsWith("src/components/settings/");
    const markup = Object.entries(NON_TEST_SOURCES)
      .filter(([file, source]) => inSettings(file) && /<(?:dl|dt|dd)\b/.test(source))
      .map(([file]) => file);
    expect(
      markup,
      "Use FactList and FactRow from src/components/settings/SettingsParts.tsx instead of raw <dl>/<dt>/<dd> markup in settings pages",
    ).toEqual(["src/components/settings/SettingsParts.tsx"]);
    const styled = RULES.filter(
      (r) => inSettings(r.file) && /(?:^|[\s,>+~(])(?:dl|dt|dd)(?![\w-])/.test(r.selector),
    );
    expect(
      styled.map(label),
      "Use FactList and FactRow from src/components/settings/SettingsParts.tsx instead of styling dl/dt/dd directly in settings CSS",
    ).toEqual([]);
  });

  it("opens everything read from a thread in the shared ReadingDialog shell", () => {
    const readers = [
      "src/components/thread/SubagentDialog.tsx",
      "src/components/thread/ThreadPeekDialog.tsx",
      "src/components/timeline/FilePreviewDialog.tsx",
      "src/components/timeline/VisualDialog.tsx",
    ];
    const uses = (tag: string) => (file: string) =>
      new RegExp(`<${tag}(?=[\\s>])`).test(NON_TEST_SOURCES[file]);
    expect(
      readers.filter(uses("ReadingDialog")),
      "Use ReadingDialog from src/components/ui/ReadingDialog.tsx for thread-reading dialogs",
    ).toEqual(readers);
    expect(
      readers.filter(uses("ReadingHeader")),
      "Use ReadingHeader from src/components/ui/ReadingDialog.tsx for thread-reading dialog headers",
    ).toEqual(readers);
    expect(
      readers.filter((file) => uses("Dialog")(file) || uses("DialogHeader")(file)),
      "Use ReadingDialog and ReadingHeader (src/components/ui/ReadingDialog.tsx) instead of raw Dialog/DialogHeader in thread-reading dialogs",
    ).toEqual([]);
  });

  it("keeps glass dialogs to the quick switcher", () => {
    const glass = Object.entries(NON_TEST_SOURCES).filter(([, source]) =>
      dialogTags(source).some((tag) => /\ssurface=(?:"glass"|\{[^}]*"glass"[^}]*\})/.test(tag)),
    );
    expect(
      glass.map(([file]) => file),
      'Use the default opaque surface on <Dialog> (src/components/ui/Dialog.tsx); surface="glass" is reserved for QuickSwitcher',
    ).toEqual(["src/components/sidebar/QuickSwitcher.tsx"]);
  });

  it("neutralizes transform under prefers-reduced-motion on every floater and overlay and keeps animated overlay layers composited", () => {
    const REDUCED = "@media (prefers-reduced-motion: reduce)";
    const REDUCED_MOTION_HINT =
      "Add transform: none under @media (prefers-reduced-motion: reduce) for every floater/overlay selector";
    const SHARED_FLOAT_HINT =
      "Compose shared floater motion from FloatingGlass.module.css or MicroGlass.module.css so reduced-motion rules stay centralized";
    const missing = (file: string, required: readonly string[]) => {
      const selectors = new Set(
        RULES.filter(
          (r) =>
            r.file === file && r.context.includes(REDUCED) && r.decls.get("transform") === "none",
        ).flatMap((r) => r.selector.split(",").map((part) => part.trim())),
      );
      return required.filter((sel) => !selectors.has(sel));
    };
    expect(
      missing("src/components/ui/Overlay.module.css", [
        ".popover",
        '.popover[data-state="open"]',
        ".modal",
        '.modal[data-state="open"]',
        ".sheet",
        '.sheet[data-state="open"]',
      ]),
      REDUCED_MOTION_HINT,
    ).toEqual([]);
    expect(
      missing("src/components/composer/PromptCard.module.css", [
        ".card",
        '.card[data-state="open"]',
      ]),
      REDUCED_MOTION_HINT,
    ).toEqual([]);
    const composesFrom = (file: string, selector: string, moduleName: string) =>
      RULES.some(
        (r) =>
          r.file === file &&
          splitTopLevel(r.selector, true).includes(selector) &&
          r.entries.some(([prop, val]) => prop === "composes" && val.includes(moduleName)),
      );
    expect(
      missing("src/components/ui/FloatingGlass.module.css", [
        ".frame",
        '.frame[data-state="open"]',
      ]),
      REDUCED_MOTION_HINT,
    ).toEqual([]);
    expect(
      missing("src/components/ui/MicroGlass.module.css", [".shell", '.shell[data-state="open"]']),
      REDUCED_MOTION_HINT,
    ).toEqual([]);
    expect(
      composesFrom(
        "src/components/ui/States.module.css",
        ".floatingSmoked",
        "FloatingGlass.module.css",
      ),
      SHARED_FLOAT_HINT,
    ).toBe(true);
    expect(
      composesFrom(
        "src/components/ui/States.module.css",
        ".floatingInline",
        "FloatingGlass.module.css",
      ),
      SHARED_FLOAT_HINT,
    ).toBe(true);
    expect(
      composesFrom("src/components/ui/SearchField.module.css", ".bar", "FloatingGlass.module.css"),
      SHARED_FLOAT_HINT,
    ).toBe(true);
    expect(
      composesFrom(
        "src/components/thread/WorktreeSetupBanner.module.css",
        ".banner",
        "FloatingGlass.module.css",
      ),
      SHARED_FLOAT_HINT,
    ).toBe(true);
    expect(
      missing("src/components/thread/WorktreeSetupBanner.module.css", [
        ".cardFrame",
        '.cardFrame[data-state="open"]',
      ]),
      REDUCED_MOTION_HINT,
    ).toEqual([]);
    expect(
      missing("src/components/timeline/Timeline.module.css", [
        ".jumpBtn",
        '.jumpBtn[data-state="open"]',
      ]),
      REDUCED_MOTION_HINT,
    ).toEqual([]);
    expect(
      composesFrom("src/components/ui/TooltipHost.module.css", ".tooltip", "MicroGlass.module.css"),
      SHARED_FLOAT_HINT,
    ).toBe(true);
    expect(
      composesFrom("src/components/ui/LinkPreview.module.css", ".preview", "MicroGlass.module.css"),
      SHARED_FLOAT_HINT,
    ).toBe(true);

    const composited = new Set(["transform", "opacity", "--go", "visibility", "none"]);
    const targetsLayer = (part: string, layers: readonly string[]) =>
      layers.some((layer) => part.startsWith(layer) && !/^[\w-]/.test(part.slice(layer.length)));
    const overlayPaintTransitions = (
      rules: readonly Rule[],
      layersByFile: Readonly<Record<string, readonly string[]>>,
    ) =>
      rules.flatMap((r) => {
        const layers = layersByFile[r.file];
        if (!layers || !splitTopLevel(r.selector).some((part) => targetsLayer(part, layers)))
          return [];
        return r.entries
          .filter(([property]) => property === "transition" || property === "transition-property")
          .flatMap(([, value]) => splitTopLevel(value).map((layer) => layer.split(/\s+/)[0]))
          .filter((property) => !composited.has(property))
          .map((property) => `${label(r)} ${property}`);
      });

    for (const file of Object.keys(OVERLAY_LAYERS)) {
      const hasOwnTransition = RULES.some((r) => r.file === file && r.decls.has("transition"));
      const composesSharedOverlay = RULES.some(
        (r) =>
          r.file === file &&
          r.entries.some(
            ([prop, val]) =>
              prop === "composes" &&
              (val.includes("FloatingGlass.module.css") || val.includes("MicroGlass.module.css")),
          ),
      );
      expect(
        hasOwnTransition || composesSharedOverlay,
        `${file}: define an overlay transition or compose FloatingGlass.module.css / MicroGlass.module.css`,
      ).toBe(true);
    }
    expect(
      overlayPaintTransitions(RULES, OVERLAY_LAYERS),
      "Transition only composited properties (transform, opacity, --go, visibility) on overlay layers in OVERLAY_LAYERS",
    ).toEqual([]);
    expect(
      overlayPaintTransitions(
        parseRules(
          "synthetic/overlay.css",
          `
            .popover[inert] { transition: transform var(--dur-press) var(--ease-out), box-shadow var(--dur-press) var(--ease-exit); }
            .popover[data-state="open"]::before { transition: opacity var(--dur-popover) cubic-bezier(0.2, 0, 0, 1), border-color 1s; }
            .popoverGlass { transition-property: background; }
            .popoverBodyRow { transition: background var(--dur-press) ease; }
          `,
        ),
        { "synthetic/overlay.css": [".popover", ".popoverGlass"] },
      ),
    ).toEqual([
      "synthetic/overlay.css .popover[inert] box-shadow",
      'synthetic/overlay.css .popover[data-state="open"]::before border-color',
      "synthetic/overlay.css .popoverGlass background",
    ]);
  });

  it("enforces transition: all ban, hover media gating, transform/opacity keyframes, view-transition ban, and #root height ban", () => {
    expect(
      findUngatedHoverOffenders(RULES),
      "Wrap every :hover rule in @media (any-hover: hover) so touch devices do not stick in hover state",
    ).toEqual([]);
    for (const r of RULES) {
      expect(
        r.decls.has("view-transition-name"),
        `${label(r)}: do not use view-transition-name; use ren CSS/WAAPI motion primitives instead`,
      ).toBe(false);
      expect(
        r.selector,
        `${label(r)}: do not use ::view-transition selectors; use ren CSS/WAAPI motion primitives instead`,
      ).not.toContain("::view-transition");
      const badTransitions: string[] = [];
      for (const [key, value] of r.entries) {
        if (
          (key === "transition" || key === "transition-property") &&
          /(?:^|,\s*)all(?:\s|,|$)/.test(value)
        ) {
          badTransitions.push(`${label(r)}: ${key}: ${value}`);
        }
        if (r.selector.includes("#root") && key.startsWith("transition") && /height/.test(value)) {
          badTransitions.push(`${label(r)}: ${key}: ${value}`);
        }
      }
      expect(
        badTransitions,
        "Replace transition: all with explicit property names and never transition height on #root",
      ).toEqual([]);
    }
    for (const r of RULES.filter((r) => r.context.some((c) => c.startsWith("@keyframes ")))) {
      for (const [property] of r.entries)
        expect(
          ["opacity", "transform"],
          `${label(r)}: animate only opacity and transform inside @keyframes so animations stay composited`,
        ).toContain(property);
    }
    for (const [file, source] of Object.entries(NON_TEST_SOURCES)) {
      expect(
        source,
        `${file}: do not call startViewTransition; use ren motion primitives instead`,
      ).not.toContain("startViewTransition");
    }
  });

  it("keeps coarse-pointer inputs at 16px to prevent iOS zoom and hides more overshoot skirt than rubber bands pull", () => {
    const coarse = RULES.filter(
      (r) =>
        r.file === TOKENS &&
        r.selector === ":root" &&
        r.context.some((c) => /pointer:\s*coarse/.test(c)),
    );
    expect(
      coarse.map((r) => r.decls.get("--text-input")).filter(Boolean),
      "Keep --text-input: 16px under @media (pointer: coarse) in src/styles/tokens.css to prevent iOS Safari zoom",
    ).toEqual(["16px"]);
    expect(
      Number.parseFloat(decl(TOKENS, ":root", "--drawer-overshoot") ?? ""),
      `Keep --drawer-overshoot in ${TOKENS} greater than DRAWER_OVERSHOOT_LIMIT_PX (${DRAWER_OVERSHOOT_LIMIT_PX}) in src/lib/motion/gestures.ts`,
    ).toBeGreaterThan(DRAWER_OVERSHOOT_LIMIT_PX);
    expect(
      Number.parseFloat(decl(TOKENS, ":root", "--sheet-overshoot") ?? ""),
      `Keep --sheet-overshoot in ${TOKENS} greater than SHEET_OVERSHOOT_LIMIT_PX (${SHEET_OVERSHOOT_LIMIT_PX}) in src/lib/motion/gestures.ts`,
    ).toBeGreaterThan(SHEET_OVERSHOOT_LIMIT_PX);
  });

  it("firewalls runtime timeline custom properties on .column so content modules never inherit them", () => {
    const TIMELINE_CSS = "src/components/timeline/Timeline.module.css";
    const FIREWALL_VARS = [
      "--timeline-pad-top",
      "--timeline-clearance",
      "--notice-top",
      "--notice-shift",
      "--setup-shift",
    ] as const;
    const READ_RE = new RegExp(`var\\(\\s*(${FIREWALL_VARS.join("|")})(?:\\s*,|\\s*\\))`);
    for (const name of FIREWALL_VARS)
      expect(
        decl(TIMELINE_CSS, ".column", name),
        `Reset ${name}: 0px on .column in ${TIMELINE_CSS} so content modules cannot inherit runtime timeline offsets`,
      ).toBe("0px");
    const allowedFiles = new Set([
      "src/App.module.css",
      "src/components/thread/WorktreeSetupBanner.module.css",
      "src/components/timeline/TimelineSearchBar.module.css",
    ]);
    const allowedTimeline = new Set([
      ".scroll",
      ".scroll[data-search-pad]",
      ".noticeWrap",
      ".clearance",
    ]);
    const violations = RULES.filter(
      (r) =>
        !allowedFiles.has(r.file) &&
        !(r.file === TIMELINE_CSS && allowedTimeline.has(r.selector)) &&
        r.entries.some(([, value]) => READ_RE.test(value)),
    ).map(label);
    expect(
      violations,
      "Do not read runtime timeline offset vars (--timeline-pad-top, --timeline-clearance, --notice-top, --notice-shift, --setup-shift) outside App/Timeline/WorktreeSetupBanner/TimelineSearchBar",
    ).toEqual([]);
  });
});

describe("spring parity and compositor guardrails", () => {
  it("bans non-0s box-shadow transitions across all CSS modules regardless of token order", () => {
    expect(
      findBoxShadowTransitionOffenders(RULES),
      "Never animate box-shadow with a non-0s duration in CSS modules; use opacity/transform or a 0s delayed switch",
    ).toEqual([]);
    const synthetic = parseRules(
      "synthetic/shadow.module.css",
      `
        .a { transition: 150ms ease box-shadow; }
        .b { transition: ease 200ms box-shadow; }
        .c { transition-property: opacity, box-shadow; transition-duration: 0s, 180ms; }
        .ok { transition: transform var(--dur-drawer) var(--ease-drawer), box-shadow 0s linear var(--dur-drawer); }
      `,
    );
    expect(findBoxShadowTransitionOffenders(synthetic)).toEqual([
      "synthetic/shadow.module.css .a 150ms ease box-shadow",
      "synthetic/shadow.module.css .b ease 200ms box-shadow",
      "synthetic/shadow.module.css .c transition-property: opacity, box-shadow",
    ]);
  });

  it("bans new inherited @property rules and container sheen transitions", () => {
    expect(
      RULES.filter(
        (r) =>
          r.selector.startsWith("@property ") &&
          r.selector !== "@property --go" &&
          r.decls.get("inherits") === "true",
      ).map(label),
      "Set inherits: false on new @property rules (only --go may inherit) to prevent subtree style recalculation",
    ).toEqual([]);

    expect(
      findInheritedSheenTransitionOffenders(RULES),
      "Transition --go/--gx/--gy only on leaf sheen/rim elements (::before/::after, .sheenRim in src/styles/material.module.css, or SHEEN_PROP_LEAF_CLASSES in src/styles/cssInvariants.test.ts), never on containers",
    ).toEqual([]);
    expect(
      findInheritedSheenTransitionOffenders(
        parseRules(
          "synthetic/sheen.module.css",
          ".card { transition: --go 220ms ease; } .panelGlass { transition-property: --gx; }",
        ),
      ),
    ).toEqual([
      "synthetic/sheen.module.css .card (.card)",
      "synthetic/sheen.module.css .panelGlass (.panelGlass)",
    ]);
  });

  it("bans container-wide :has([data-hover-glide-row]) selectors in CSS", () => {
    expect(
      RULES.filter((r) => /:has\([^)]*\[data-hover-glide-row\]/.test(r.selector)).map(label),
      "Do not use container-wide :has([data-hover-glide-row]) selectors; let HoverGlide (src/components/ui/HoverGlide.module.css) own row hover styling",
    ).toEqual([]);
  });

  it("bans margin and width layout animations in src/lib/shell/paneGlide.ts regardless of key order", () => {
    const paneGlide = NON_TEST_SOURCES["src/lib/shell/paneGlide.ts"];
    expect(
      paneGlide,
      "Expected src/lib/shell/paneGlide.ts to exist for pane layout-animation guardrails",
    ).toBeTruthy();
    expect(
      findPaneGlideLayoutOffenders(paneGlide),
      "Animate panes in src/lib/shell/paneGlide.ts with transform/clip-path instead of margin or width layout properties",
    ).toEqual([]);
    expect(
      findPaneGlideLayoutOffenders(`
        const a = { pose: (v) => ({ transform: "none", width: "100px" }) };
        const b = { pose: (v) => { return { transform: "none", marginLeft: "8px" }; } };
        el.style.marginRight = "4px";
        el.style.width = "10px";
      `),
    ).toEqual(["style.marginRight", "style.width", "pose width", "pose marginLeft"]);
  });

  it("bans [aria-hidden] or [inert] combined with a universal descendant selector", () => {
    expect(
      findUniversalHiddenDescendantOffenders(RULES),
      "Avoid [aria-hidden] * or [inert] * universal descendant selectors; target a dedicated state attribute or specific class instead",
    ).toEqual([]);
    const synthetic = parseRules(
      "synthetic/hidden.module.css",
      `
        .popover[aria-hidden="true"] * { pointer-events: none; }
        .host[inert] > * { pointer-events: none; }
        :global([inert]) .row * { opacity: 0; }
        .ok[data-popover-exiting="true"] * { pointer-events: none; }
        .ok[aria-hidden="true"] [data-x="*"] { color: inherit; }
      `,
    );
    expect(findUniversalHiddenDescendantOffenders(synthetic)).toEqual([
      'synthetic/hidden.module.css .popover[aria-hidden="true"] * (.popover[aria-hidden="true"] *)',
      "synthetic/hidden.module.css .host[inert] > * (.host[inert] > *)",
      "synthetic/hidden.module.css :global([inert]) .row * (:global([inert]) .row *)",
    ]);
  });

  it("keeps QueueBar outer .zone below Composer .card so inline Composer popovers stack above the expanded queue", () => {
    const queueZoneZ = RULES.filter(
      (r) =>
        r.file === "src/components/composer/QueueBar.module.css" &&
        /^\.zone(?:\[[^\]]+\])*$/.test(r.selector) &&
        r.decls.has("z-index"),
    ).map((r) => `${r.selector}:${r.decls.get("z-index")}`);
    expect(
      queueZoneZ,
      "Keep .zone at z-index: 0 in src/components/composer/QueueBar.module.css so Composer popovers stack above the expanded queue",
    ).toEqual([".zone:0"]);
    expect(
      decl("src/components/composer/Composer.module.css", ".card", "z-index"),
      "Keep .card at z-index: var(--z-raised) in src/components/composer/Composer.module.css so Composer popovers stack above QueueBar",
    ).toBe("var(--z-raised)");
  });

  it("bans ease-in curves on dialog and overlay exits and exit curves on spatial transform exits", () => {
    expect(
      findOverlayExitCurveOffenders(RULES, OVERLAY_LAYERS),
      "Use var(--ease-out) or spring motion for overlay transforms and never use ease-in on overlay exits (reserve var(--ease-exit) for non-spatial opacity fades)",
    ).toEqual([]);
    const badOverlays = parseRules(
      "synthetic/overlay.module.css",
      `
        .popover { transition: opacity 150ms ease-in; }
        .modal { transition: transform 180ms cubic-bezier(0.4, 0, 0.2, 1); }
        .sheet { transition: transform 180ms var(--ease-exit); }
        .scrim { transition: opacity 150ms cubic-bezier(0.4, 0, 1, 1); }
      `,
    );
    expect(
      findOverlayExitCurveOffenders(badOverlays, { "synthetic/overlay.module.css": [".popover"] }),
    ).toEqual([
      "synthetic/overlay.module.css .popover transition: opacity 150ms ease-in",
      "synthetic/overlay.module.css .modal transform uses exit curve: transform 180ms cubic-bezier(0.4, 0, 0.2, 1)",
      "synthetic/overlay.module.css .sheet transform uses exit curve: transform 180ms var(--ease-exit)",
      "synthetic/overlay.module.css .scrim transition: opacity 150ms cubic-bezier(0.4, 0, 1, 1)",
    ]);
  });
});

const SELECTED_RAIL_TARGETS = [
  {
    file: "src/components/sidebar/ThreadList.module.css",
    base: ".rowWrap",
    active: ".rowWrapActive",
  },
  {
    file: "src/components/ui/SplitDialog.module.css",
    base: ".railRow",
    active: ".railRowActive",
  },
] as const;

const SHARED_MATERIAL_TOKENS = [
  "--bg-surface",
  "--bg-card-soft",
  "--bg-control",
  "--bg-surface-3",
  "--bg-surface-4",
  "--bg-hover",
  "--bg-active",
  "--icon-well-bg",
  "--border-subtle",
  "--border-default",
  "--border-strong",
  "--text-secondary",
  "--text-muted",
  "--text-muted-raised",
  "--text-placeholder",
  "--row-edge",
] as const;

const ON_GLASS_ONLY_TOKENS = new Set(["--button-radius", "--button-corner"]);

const GLASS_WITHOUT_ON_GLASS_ALLOWLIST = new Set([
  "src/components/design/ChromeSection.module.css .barPill",
  "src/components/design/FoundationsSection.module.css .materialMicro",
  "src/components/design/FoundationsSection.module.css .materialPill",
  "src/components/design/FoundationsSection.module.css .materialBar",
  "src/components/design/FoundationsSection.module.css .materialSmoked",
  "src/components/topBar/TopChrome.module.css .glass",
]);

const ACCENT_MIX_BG_ALLOWLIST = new Set([
  "src/components/composer/Composer.module.css .inputLayered::selection",
  "src/components/design/FoundationsSection.module.css .nestInner",
  'src/components/sidebar/ThreadList.module.css .floatingPinSlot[data-drop-active="true"]',
  "src/components/ui/SlashToken.module.css .slash",
  "src/styles/base.css ::highlight(ren-search)",
]);

const SIGNAL_MIX_BG_ALLOWLIST = new Set([
  'src/components/ui/FormControls.module.css .input[aria-invalid="true"]:focus-visible, .textareaFrame:has([aria-invalid="true"]):focus-within',
]);

const STATIC_DOT_EXEMPT_FILES = new Set([
  "src/components/ui/StatusDot.module.css",
  "src/components/ui/LiveDot.module.css",
  "src/components/ui/HostGlyph.module.css",
]);

const STATIC_DOT_ALLOWLIST = new Set([
  "src/components/design/FoundationsSection.module.css .dot",
  "src/components/design/MotionSection.module.css .state::before",
  "src/components/design/TimelineSection.module.css .stillDot",
  "src/components/ui/DragIndicator.module.css .dropLine::before",
  'src/components/ui/ChoiceRow.module.css .indicator[type="radio"]:checked::before',
]);

const RADIUS_FULL_BADGE_ALLOWLIST = new Set([
  "src/components/design/DesignSystemPage.module.css .back",
  "src/components/design/DesignSystemPage.module.css .navItem",
  "src/components/design/FoundationsSection.module.css .materialChip",
  "src/components/git/BranchPill.module.css .branch",
  "src/components/ui/ArmedButton.module.css .compact",
  "src/components/ui/ImageLightbox.module.css .counter",
  "src/components/ui/ImageLightbox.module.css .fileInfo",
  "src/components/ui/ImageLightbox.module.css .saveError",
  "src/components/ui/SearchField.module.css .clear",
  "src/components/ui/Switch.module.css .switch",
]);

const LITERAL_COLOR_EXEMPT_FILES = new Set([
  TOKENS,
  "src/styles/material.module.css",
  "src/styles/base.css",
]);

const SYNTAX_PALETTE_FILE = "src/components/timeline/CodeBlock.module.css";
const SYNTAX_PALETTE_SELECTORS = new Set([
  ".keyword",
  ".string",
  ".constant",
  ".type",
  ".function",
]);

const SHEEN_GRADIENT_ALLOWLIST = new Set([
  "src/App.module.css .railGlintBeam",
  "src/components/design/FoundationsSection.module.css .rimGlint",
]);

const MASK_PROPERTIES = new Set(["mask", "-webkit-mask", "mask-image", "-webkit-mask-image"]);
const LITERAL_COLOR_RE =
  /(?:^|[^&\w-])#[0-9a-f]{3,8}\b|(?<![\w-])(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/i;

const BORDER_RADIUS_PROP_RE =
  /^border-(?:(?:top|bottom)-(?:left|right)-|(?:start|end)-(?:start|end)-)?radius$/;
const LITERAL_LENGTH_RE =
  /(?:^|[^\w-])(?:\d+(?:\.\d+)?|\.\d+)(?:px|r?em|ch|ex|lh|r?ic|cap|v[wh]|vmin|vmax|sv[wh]|dv[wh]|lv[wh]|c[qw][whib]|pt|pc|cm|mm|in|q)\b/i;

const UNLAYERED_UI_FILES_ALLOWLIST = new Set([
  "src/components/ui/ContextMenu.module.css",
  "src/components/ui/FileActions.module.css",
  "src/components/ui/ImageLightbox.module.css",
  "src/components/ui/Markdown.module.css",
  "src/components/ui/ReadingDialog.module.css",
  "src/components/ui/SplashScreen.module.css",
]);

const BACKDROP_FILTER_OWNER_ALLOWLIST = new Set([
  "src/App.module.css",
  "src/components/composer/Composer.module.css",
  "src/components/composer/QueueBar.module.css",
  "src/components/topBar/TopChrome.module.css",
  "src/components/ui/FloatingGlass.module.css",
  "src/components/ui/GlassPillButton.module.css",
  "src/components/ui/ImageLightbox.module.css",
  "src/components/ui/MicroGlass.module.css",
  "src/components/ui/Overlay.module.css",
  "src/components/ui/SplitDialog.module.css",
]);

const RAW_CUBIC_BEZIER_ALLOWLIST = new Set([
  "src/components/ui/Overlay.module.css .panel --promote-ease",
]);

const NON_TOKEN_FONT_SIZE_ALLOWLIST = new Set([
  "src/App.module.css .brand",
  "src/components/ui/BrandFrame.module.css .lettermark::after",
  "src/components/ui/Markdown.module.css .prose :not(pre) > code, .prose :global(.ren-file-link)",
  "src/components/ui/Pill.module.css .xs",
  "src/components/whatsNew/WhatsNewDialog.module.css .code",
]);

const UNPAIRED_DISABLED_ALLOWLIST = new Set([
  "src/components/composer/Composer.module.css .input:disabled",
  "src/components/settings/SettingsNav.module.css .footerButton:hover:not(:disabled)",
  "src/components/settings/SettingsNav.module.css .footerButton:active:not(:disabled)",
  "src/components/thread/ThreadActions.module.css .powerRow:disabled",
  "src/components/timeline/StatusRow.module.css .pillButton:active:not(:disabled)",
  "src/components/timeline/StatusRow.module.css .pillButton:active:not(:disabled) .body",
  "src/components/timeline/StepsGroup.module.css .groupHeader:active:not(:disabled)",
  "src/components/timeline/StepsGroup.module.css .groupHeader:active:not(:disabled) .groupRunningShimmer",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled)",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled) .verb",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled) .statusSlot:not(.statusSlotFailed, .statusSlotCanceled)",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled) .statusSlotCanceled",
  "src/components/timeline/StepsGroup.module.css .stepBtnRunning:active:not(:disabled) .stepContent",
  "src/components/timeline/TimelineRow.module.css button.rule:active:not(:disabled) .ruleLabel",
  "src/components/timeline/TimelineRow.module.css .threadMessageCard:has(.threadMessageToggle:active:not(:disabled))",
  "src/components/timeline/VisualFrame.module.css .envelope:active:not(:disabled)",
  "src/components/ui/ChoiceRow.module.css .row:hover:not(:has(:disabled)):where(:not([data-hover-glide] *))",
  "src/components/ui/ChoiceRow.module.css .row:hover:not(:has(:disabled)) .description",
  "src/components/ui/ChoiceRow.module.css .row:active:not(:has(:disabled))",
  "src/components/ui/ChoiceRow.module.css .row:active:not(:has(:disabled)) .description",
  "src/components/ui/ChoiceRow.module.css .row:has(:disabled)",
  "src/components/ui/InlineLink.module.css .action:disabled",
]);

const ALLOWED_FONT_WEIGHTS = new Set(["400", "500", "600", "inherit", "normal"]);

const BACKDROP_ANCESTOR_CLASSES: Readonly<Record<string, ReadonlySet<string>>> = {
  "src/components/ui/Overlay.module.css": new Set([
    ".panel",
    ".modal",
    ".panelLayered",
    ".panelGlass",
    ".popover",
    ".sheet",
    ".host",
  ]),
  "src/components/ui/ImageLightbox.module.css": new Set([".overlay", ".actions", ".fileBar"]),
  "src/components/ui/SplitDialog.module.css": new Set([".window", ".railGlassClip"]),
  "src/components/ui/FloatingGlass.module.css": new Set([".frame"]),
  "src/components/ui/MicroGlass.module.css": new Set([".shell"]),
  "src/components/ui/States.module.css": new Set([".floating"]),
  "src/components/ui/SearchField.module.css": new Set([".bar"]),
  "src/components/ui/TooltipHost.module.css": new Set([".positioner", ".tooltip"]),
  "src/components/ui/LinkPreview.module.css": new Set([".preview"]),
  "src/components/thread/WorktreeSetupBanner.module.css": new Set([".banner"]),
};

function selectorSubject(part: string): string {
  let depth = 0;
  let brackets = 0;
  let current = "";
  const segments: string[] = [];
  for (const ch of part.trim()) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "[") brackets++;
    else if (ch === "]") brackets = Math.max(0, brackets - 1);
    if (depth === 0 && brackets === 0 && /[\s>+~]/.test(ch)) {
      if (current.trim()) segments.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) segments.push(current.trim());
  return segments.at(-1) ?? "";
}

function subjectClasses(subject: string): string[] {
  let out = "";
  let depth = 0;
  let brackets = 0;
  for (const ch of subject) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "[") brackets++;
    else if (ch === "]") brackets = Math.max(0, brackets - 1);
    else if (depth === 0 && brackets === 0) out += ch;
  }
  return out.match(/\.[\w-]+/g) ?? [];
}

function findSelectedRailRowOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const filesPresent = new Set(rules.map((r) => r.file));
  for (const { file, base, active } of SELECTED_RAIL_TARGETS) {
    if (!filesPresent.has(file)) continue;
    const fileRules = rules.filter((r) => r.file === file);
    const hasMedia = (r: Rule) => r.context.some((c) => c.startsWith("@media"));
    const baseRadius = fileRules
      .filter((r) => !hasMedia(r) && splitTopLevel(r.selector, true).includes(base))
      .map((r) => r.decls.get("border-radius"))
      .filter((v): v is string => v !== undefined)
      .at(-1);
    if (baseRadius !== "var(--radius-md)") {
      offenders.push(`${file} ${base} border-radius=${baseRadius ?? "missing"}`);
    }
    const activeBg = fileRules
      .filter((r) => !hasMedia(r) && splitTopLevel(r.selector, true).includes(active))
      .map((r) => r.decls.get("background"))
      .filter((v): v is string => v !== undefined)
      .at(-1);
    if (activeBg !== "var(--bg-active)") {
      offenders.push(`${file} ${active} background=${activeBg ?? "missing"}`);
    }
    for (const r of fileRules) {
      const targetsActive = splitTopLevel(r.selector, true).some((part) =>
        subjectClasses(selectorSubject(part)).includes(active),
      );
      if (!targetsActive) continue;
      if (r.decls.get("background") === "var(--bg-control)") {
        offenders.push(`${label(r)} background: var(--bg-control)`);
      }
      if (r.decls.get("box-shadow") === "var(--specular)") {
        offenders.push(`${label(r)} box-shadow: var(--specular)`);
      }
    }
    const dimSelector = `:root[data-window-active="false"] ${active}`;
    const dimRules = fileRules.filter(
      (r) => !hasMedia(r) && splitTopLevel(r.selector, true).includes(dimSelector),
    );
    const dimBg = dimRules
      .map((r) => r.decls.get("background"))
      .filter((v): v is string => v !== undefined)
      .at(-1);
    const dimShadow = dimRules
      .map((r) => r.decls.get("box-shadow"))
      .filter((v): v is string => v !== undefined)
      .at(-1);
    if (dimBg !== "var(--bg-hover)" || dimShadow !== "none") {
      offenders.push(`${file} ${dimSelector} missing inactive-window dimming`);
    }
  }
  for (const r of rules.filter(
    (rule) =>
      rule.file === "src/components/terminals/TerminalDialog.module.css" &&
      splitTopLevel(rule.selector, true).some((part) =>
        subjectClasses(selectorSubject(part)).includes(".railRowActive"),
      ),
  )) {
    if (r.decls.get("background") === "var(--bg-control)") {
      offenders.push(`${label(r)} background: var(--bg-control)`);
    }
    if (r.decls.get("box-shadow") === "var(--specular)") {
      offenders.push(`${label(r)} box-shadow: var(--specular)`);
    }
  }
  return offenders;
}

function collectMaterialDecls(
  rules: readonly Rule[],
  matcher: (selectorPart: string) => boolean,
): Map<string, string> | null {
  const MATERIAL = "src/styles/material.module.css";
  const matched = rules.filter(
    (r) => r.file === MATERIAL && splitTopLevel(r.selector, true).some(matcher),
  );
  if (matched.length === 0) return null;
  const decls = new Map<string, string>();
  for (const r of matched) {
    for (const [prop, val] of r.entries) decls.set(prop, val);
  }
  return decls;
}

function findMaterialParityOffenders(rules: readonly Rule[]): string[] {
  const MATERIAL = "src/styles/material.module.css";
  const onGlass = collectMaterialDecls(rules, (part) => part === ".onGlass");
  const onVibrancy = collectMaterialDecls(rules, (part) => part.endsWith(".onVibrancy"));
  if (!onGlass || !onVibrancy) return [`${MATERIAL} missing .onGlass or .onVibrancy`];
  const offenders: string[] = [];
  for (const token of SHARED_MATERIAL_TOKENS) {
    const g = onGlass.get(token);
    const v = onVibrancy.get(token);
    if (!g) offenders.push(`.onGlass missing ${token}`);
    if (!v) offenders.push(`.onVibrancy missing ${token}`);
    if (g && v && g !== v) offenders.push(`${token}: .onGlass=${g} vs .onVibrancy=${v}`);
  }
  const sharedGlassKeys = [...onGlass.keys()].filter(
    (k) => k.startsWith("--") && !ON_GLASS_ONLY_TOKENS.has(k),
  );
  const vibrancyKeys = [...onVibrancy.keys()].filter((k) => k.startsWith("--"));
  for (const key of new Set([...sharedGlassKeys, ...vibrancyKeys])) {
    if ((SHARED_MATERIAL_TOKENS as readonly string[]).includes(key)) continue;
    const g = onGlass.get(key);
    const v = onVibrancy.get(key);
    if (g !== v)
      offenders.push(`${key}: .onGlass=${g ?? "missing"} vs .onVibrancy=${v ?? "missing"}`);
  }
  return offenders;
}

function findMissingReducedOnGlassOffenders(rules: readonly Rule[]): string[] {
  const rootTokens = [
    ...new Set(
      rules
        .filter((r) => r.file === TOKENS && r.selector === ":root" && r.context.length === 0)
        .flatMap((r) => r.entries)
        .map(([prop]) => prop)
        .filter((prop) => prop.startsWith("--on-glass-")),
    ),
  ];
  const reducedTokens = new Set(
    rules
      .filter(
        (r) =>
          r.file === TOKENS && r.selector === ":root" && r.context.includes(REDUCED_TRANSPARENCY),
      )
      .flatMap((r) => r.entries)
      .map(([prop]) => prop)
      .filter((prop) => prop.startsWith("--on-glass-")),
  );
  return rootTokens.filter((token) => !reducedTokens.has(token));
}

function findGlassWithoutOnGlassOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const r of rules) {
    const composes = r.entries.filter(([p]) => p === "composes").map(([, v]) => v);
    if (!composes.some((v) => /\bglass(?:Pill|Smoked|Bar|Micro)\b/.test(v))) continue;
    if (composes.some((v) => /\bonGlass\b/.test(v))) continue;
    const key = label(r);
    if (allowlist.has(key)) used.add(key);
    else offenders.push(key);
  }
  const stale = [...allowlist].filter((entry) => !used.has(entry));
  return { offenders, stale };
}

function findLiteralColorOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (LITERAL_COLOR_EXEMPT_FILES.has(r.file)) continue;
    for (const [property, value] of r.entries) {
      if (!LITERAL_COLOR_RE.test(value)) continue;
      if (
        r.file === SYNTAX_PALETTE_FILE &&
        property === "color" &&
        splitTopLevel(r.selector, true).every((part) => SYNTAX_PALETTE_SELECTORS.has(part))
      ) {
        continue;
      }
      let scrubbed = value;
      if (MASK_PROPERTIES.has(property)) {
        scrubbed = scrubbed
          .replace(/#000(?:000)?\b/gi, "")
          .replace(/\brgba?\(\s*0(?:\s*,\s*0\s*,\s*0\s*,|\s+0\s+0\s*\/)\s*[\d.%]+\s*\)/gi, "");
      }
      if (SHEEN_GRADIENT_ALLOWLIST.has(label(r))) {
        scrubbed = scrubbed.replace(
          /\brgba\(\s*var\(--glass-sheen-(?:peak|tail)\)\s*,/gi,
          "sheen(",
        );
      }
      if (LITERAL_COLOR_RE.test(scrubbed)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
}

function splitTopLevelTokens(value: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s/]/.test(ch)) {
      if (current) tokens.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function isTokenDerivedCalc(token: string): boolean {
  return /^calc\(/i.test(token) && /var\(\s*--[\w-]+/.test(token);
}

function findLiteralBorderRadiusOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/design/")) continue;
    for (const [property, value] of r.entries) {
      if (!BORDER_RADIUS_PROP_RE.test(property)) continue;
      const bad = splitTopLevelTokens(value).some((token) => {
        if (isTokenDerivedCalc(token)) return false;
        if (LITERAL_LENGTH_RE.test(token)) return true;
        if (property === "border-radius" && token.endsWith("%")) return true;
        return false;
      });
      if (bad) offenders.push(`${label(r)} ${property}: ${value}`);
    }
  }
  return offenders;
}

function findUnlayeredUiPrimitiveOffenders(
  rules: readonly Rule[],
  fileAllowlist: ReadonlySet<string>,
): { offenders: string[]; staleFiles: string[] } {
  const offenders: string[] = [];
  const usedFiles = new Set<string>();
  for (const r of rules) {
    if (!/^src\/components\/ui\/[^/]+\.module\.css$/.test(r.file)) continue;
    if (r.context.some((c) => c.startsWith("@keyframes "))) continue;
    if (r.context.includes("@layer primitives")) continue;
    if (fileAllowlist.has(r.file)) usedFiles.add(r.file);
    else offenders.push(label(r));
  }
  return {
    offenders,
    staleFiles: [...fileAllowlist].filter((f) => !usedFiles.has(f)),
  };
}

function isAnyHoverMedia(context: string): boolean {
  if (!context.startsWith("@media ")) return false;
  const branches = splitTopLevel(context.slice("@media ".length));
  return branches.length > 0 && branches.every((branch) => /\(any-hover:\s*hover\)/.test(branch));
}

function findUngatedHoverOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.selector.includes(":hover")) continue;
    if (!r.context.some(isAnyHoverMedia)) {
      offenders.push(label(r));
    }
  }
  return offenders;
}

function compoundSliceAround(part: string, start: number, end: number): string {
  let left = start;
  let pDepth = 0;
  let bDepth = 0;
  for (let i = start - 1; i >= 0; i--) {
    const ch = part[i];
    if (ch === ")") pDepth++;
    else if (ch === "(") {
      if (pDepth === 0) break;
      pDepth--;
    } else if (ch === "]") bDepth++;
    else if (ch === "[") {
      if (bDepth === 0) break;
      bDepth--;
    } else if (pDepth === 0 && bDepth === 0 && /[\s>+~,]/.test(ch)) {
      break;
    }
    left = i;
  }
  let right = end;
  pDepth = 0;
  bDepth = 0;
  for (let i = end; i < part.length; i++) {
    const ch = part[i];
    if (ch === "(") pDepth++;
    else if (ch === ")") {
      if (pDepth === 0) break;
      pDepth--;
    } else if (ch === "[") bDepth++;
    else if (ch === "]") {
      if (bDepth === 0) break;
      bDepth--;
    } else if (pDepth === 0 && bDepth === 0 && /[\s>+~,]/.test(ch)) {
      break;
    }
    right = i + 1;
  }
  return part.slice(left, right);
}

function hasUnpairedDisabled(part: string): boolean {
  const disabledPattern = /:disabled(?![\w-])/g;
  for (const match of part.matchAll(disabledPattern)) {
    const idx = match.index;
    const stack: { fn: string; fnStart: number; open: number }[] = [];
    let paired = false;
    for (let i = 0; i < part.length; i++) {
      if (part[i] === "(") {
        const fnMatch = part.slice(0, i).match(/:([a-z-]+)$/i);
        const fn = fnMatch?.[1]?.toLowerCase() ?? "";
        const fnStart = fnMatch ? i - fnMatch[0].length : i;
        stack.push({ fn, fnStart, open: i });
      } else if (part[i] === ")") {
        const frame = stack.pop();
        if (
          frame &&
          frame.open < idx &&
          idx < i &&
          (frame.fn === "is" || frame.fn === "not" || frame.fn === "where")
        ) {
          const inner = part.slice(frame.open + 1, i);
          if (inner.includes('[aria-disabled="true"]')) {
            paired = true;
            break;
          }
          if (frame.fn === "not" && inner.trim() === ":disabled") {
            const compound = compoundSliceAround(part, frame.fnStart, i + 1);
            if (/:not\(\s*\[aria-disabled="true"\]\s*\)/.test(compound)) {
              paired = true;
              break;
            }
          }
        }
      }
    }
    if (!paired) return true;
  }
  return false;
}

function findUnpairedDisabledOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    for (const part of splitTopLevel(r.selector, true)) {
      if (!/:disabled(?![\w-])/.test(part)) continue;
      if (!hasUnpairedDisabled(part)) continue;
      const key = `${r.file} ${part}`;
      if (allowlist.has(key)) used.add(key);
      else offenders.push(key);
    }
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findBackdropFilterOwnerOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/design/")) continue;
    const hasNonNoneBlur = r.entries.some(
      ([property, value]) =>
        (property === "backdrop-filter" || property === "-webkit-backdrop-filter") &&
        value.toLowerCase() !== "none",
    );
    if (!hasNonNoneBlur) continue;
    if (allowlist.has(r.file)) used.add(r.file);
    else offenders.push(label(r));
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findDuplicateOpacityKeyframesOffenders(rules: readonly Rule[]): string[] {
  const groups = new Map<string, { file: string; kf: string; rules: Rule[] }>();
  for (const r of rules) {
    if (r.file === "src/styles/base.css" || r.file.startsWith("src/components/design/")) continue;
    const kf = r.context.find((c) => /^@keyframes\s+/i.test(c));
    if (!kf) continue;
    const key = `${r.file}::${r.context.join(" | ")}`;
    const group = groups.get(key) ?? { file: r.file, kf, rules: [] };
    group.rules.push(r);
    groups.set(key, group);
  }
  const offenders: string[] = [];
  for (const { file, kf, rules: kfRules } of groups.values()) {
    let opacityOnly = true;
    const stops = new Map<string, number>();
    for (const r of kfRules) {
      if (r.entries.length === 0 || r.entries.some(([prop]) => prop !== "opacity")) {
        opacityOnly = false;
        break;
      }
      const value = Number(r.entries[r.entries.length - 1][1]);
      if (!Number.isFinite(value)) {
        opacityOnly = false;
        break;
      }
      for (const rawStop of splitTopLevel(r.selector)) {
        const stop = rawStop.toLowerCase();
        const normalized = stop === "0%" ? "from" : stop === "100%" ? "to" : stop;
        if (normalized !== "from" && normalized !== "to") {
          opacityOnly = false;
          break;
        }
        stops.set(normalized, value);
      }
      if (!opacityOnly) break;
    }
    if (!opacityOnly) continue;
    const isFadeIn =
      (stops.size === 1 && stops.get("from") === 0) ||
      (stops.size === 2 && stops.get("from") === 0 && stops.get("to") === 1);
    const isFadeOut = stops.size === 2 && stops.get("from") === 1 && stops.get("to") === 0;
    if (isFadeIn || isFadeOut) offenders.push(`${file} ${kf}`);
  }
  return offenders;
}

function findDurPressEaseOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file.startsWith("src/components/design/")) continue;
    for (const [property, value] of r.entries) {
      if (!/var\(\s*--dur-press\s*\)/.test(value)) continue;
      for (const layer of splitTopLevel(value)) {
        if (/var\(\s*--dur-press\s*\)/.test(layer) && /(?<![\w-])ease(?![\w-])/.test(layer)) {
          offenders.push(`${label(r)} ${property}: ${layer}`);
        }
      }
    }
  }
  return offenders;
}

function findRawCubicBezierOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/design/")) continue;
    for (const [property, value] of r.entries) {
      if (!/cubic-bezier\(/i.test(value)) continue;
      const key = `${label(r)} ${property}`;
      if (allowlist.has(key)) used.add(key);
      else offenders.push(`${key}: ${value}`);
    }
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findNonTokenFontSizeOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/design/")) continue;
    for (const [property, value] of r.entries) {
      if (property !== "font-size") continue;
      if (value === "inherit" || /^var\(\s*--text-[\w-]+\s*\)$/.test(value)) continue;
      const key = label(r);
      if (allowlist.has(key)) used.add(key);
      else offenders.push(`${key} font-size: ${value}`);
    }
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findUnusedRootTokenOffenders(
  rules: readonly Rule[],
  sourcesByFile: Readonly<Record<string, string>>,
): string[] {
  const rootTokens = new Set<string>();
  for (const r of rules) {
    if (r.file !== TOKENS || r.selector !== ":root") continue;
    for (const [property] of r.entries) {
      if (property.startsWith("--")) rootTokens.add(property);
    }
  }
  const referenced = new Set<string>();
  for (const [file, raw] of Object.entries(sourcesByFile)) {
    const content = file.endsWith(".css") ? raw.replace(/\/\*[\s\S]*?\*\//g, "") : raw;
    for (const match of content.matchAll(/var\(\s*(--[\w-]+)(?=[\s,)])|["'`](--[\w-]+)["'`]/g)) {
      referenced.add(match[1] ?? match[2]);
    }
  }
  return [...rootTokens].filter((token) => !referenced.has(token)).sort();
}

function findMissingSmTrackingOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.decls.get("font-size") !== "var(--text-sm)") continue;
    if (r.decls.get("font-family") === "var(--font-mono)") continue;
    if (r.decls.get("letter-spacing") !== "var(--text-sm-tracking)") {
      offenders.push(label(r));
    }
  }
  return offenders;
}

function findFontWeightOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    for (const [property, value] of r.entries) {
      if (property !== "font-weight") continue;
      if (!ALLOWED_FONT_WEIGHTS.has(value)) {
        offenders.push(`${label(r)} font-weight: ${value}`);
        continue;
      }
      if (value === "600" && r.decls.get("font-size") === "var(--text-sm)") {
        offenders.push(`${label(r)} font-weight: 600 with --text-sm`);
      }
      if (value === "600" && r.file === "src/components/ui/Button.module.css") {
        offenders.push(`${label(r)} font-weight: 600 in Button.module.css`);
      }
    }
  }
  return offenders;
}

function findPillCornerShapeOffenders(rules: readonly Rule[]): string[] {
  const parsePx = (v: string | undefined): number | null => {
    const m = v?.match(/^(\d+(?:\.\d+)?)px$/);
    return m ? Number(m[1]) : null;
  };
  const offenders: string[] = [];
  for (const r of rules) {
    const corner = r.decls.get("corner-shape");
    if (!corner || corner === "round" || corner === "inherit") continue;
    const radius = r.decls.get("border-radius");
    if (radius === "var(--radius-full)") {
      offenders.push(`${label(r)} border-radius: ${radius}; corner-shape: ${corner}`);
      continue;
    }
    if (radius === "var(--radius-xl)") {
      const h = parsePx(r.decls.get("height"));
      const mh = parsePx(r.decls.get("min-height"));
      if ((h !== null && h <= 40) || (mh !== null && mh <= 40)) {
        offenders.push(`${label(r)} border-radius: ${radius}; corner-shape: ${corner}`);
      }
    }
  }
  return offenders;
}

const HOVER_LAYOUT_SHIFT_RE =
  /^(?:margin(?:-(?:left|right|inline(?:-start|-end)?))?|padding(?:-(?:left|right|inline(?:-start|-end)?))?|(?:min-|max-)?width)$/;

const RIGHT_RAIL_OVERLAY_TARGETS = [
  {
    file: "src/components/rightSidebar/RightSidebar.module.css",
    selector: ".metaRow > .copyBtn",
    context: "@media (any-hover: hover) and (min-width: 768px)",
  },
  {
    file: "src/components/rightSidebar/RightSidebar.module.css",
    selector: ".pathActions",
    context: "@media (any-hover: hover) and (min-width: 768px)",
  },
  {
    file: "src/components/composer/NewThreadLocationBar.module.css",
    selector: ".rowWrap .rowActionQuiet",
    context: "@media (any-hover: hover) and (min-width: 768px)",
  },
  {
    file: "src/components/sidebar/ThreadList.module.css",
    selector: ".rowWrap .rowAction",
    context: "@media (any-hover: hover)",
  },
  {
    file: "src/components/sidebar/ThreadList.module.css",
    selector: ".folderWrap .rowAction",
    context: "@media (any-hover: hover)",
  },
  {
    file: "src/components/terminals/TerminalDialog.module.css",
    selector: ".railRowWrap .railClose:not(.railCloseArmed)",
    context: "@media (any-hover: hover)",
  },
] as const;

function findHoverLayoutShiftOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.selector.includes(":hover")) continue;
    for (const [property, value] of r.entries) {
      if (HOVER_LAYOUT_SHIFT_RE.test(property)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
}

function findInFlowHoverHiddenOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const filesPresent = new Set(rules.map((r) => r.file));
  for (const target of RIGHT_RAIL_OVERLAY_TARGETS) {
    if (!filesPresent.has(target.file)) continue;
    const position = rules
      .filter(
        (r) =>
          r.file === target.file &&
          r.context.join(" | ") === target.context &&
          splitTopLevel(r.selector, true).includes(target.selector),
      )
      .map((r) => r.decls.get("position"))
      .filter((value): value is string => value !== undefined)
      .at(-1);
    if (position !== "absolute") {
      offenders.push(`${target.file} ${target.selector} position=${position ?? "missing"}`);
    }
  }
  for (const r of rules) {
    if (r.decls.get("color") !== "transparent") continue;
    if (r.decls.get("-webkit-text-fill-color") === "transparent") continue;
    if (r.selector.includes(".inputLayered")) continue;
    const contextKey = r.context.join(" | ");
    const classes = new Set(
      splitTopLevel(r.selector, true).flatMap((part) => subjectClasses(selectorSubject(part))),
    );
    const sameContextMatches = rules.filter(
      (other) =>
        other.file === r.file &&
        other.context.join(" | ") === contextKey &&
        other.decls.has("position") &&
        splitTopLevel(other.selector, true).some((part) =>
          subjectClasses(selectorSubject(part)).some((cls) => classes.has(cls)),
        ),
    );
    const hasAbsolute = sameContextMatches.some(
      (other) => other.decls.get("position") === "absolute",
    );
    const nonAbsolute = sameContextMatches.filter(
      (other) =>
        other.decls.get("position") !== "absolute" && !other.selector.includes(".rowActionArmed"),
    );
    if (r.decls.get("pointer-events") !== "none") {
      offenders.push(`${label(r)} missing pointer-events: none`);
    }
    if (!hasAbsolute) {
      offenders.push(`${label(r)} missing position: absolute overlay`);
    }
    for (const bad of nonAbsolute) {
      offenders.push(
        `${label(bad)} non-absolute hover-hidden action (${bad.decls.get("position")})`,
      );
    }
  }
  return offenders;
}

const isFillProperty = (property: string) =>
  property === "background" || property === "background-color" || property.endsWith("-bg");

function findPillDriftOffenders(
  rules: readonly Rule[],
  accentMixAllowlist: ReadonlySet<string>,
  badgeAllowlist: ReadonlySet<string>,
): {
  accentMixOffenders: string[];
  staleAccentMix: string[];
  badgeOffenders: string[];
  staleBadges: string[];
} {
  const accentMixOffenders: string[] = [];
  const usedAccentMix = new Set<string>();
  const badgeOffenders: string[] = [];
  const usedBadges = new Set<string>();
  const ACCENT_MIX_RE = /color-mix\(\s*in\s+srgb\s*,\s*var\(--accent\)/i;

  for (const r of rules) {
    if (r.file !== TOKENS) {
      for (const [property, value] of r.entries) {
        if (isFillProperty(property) && ACCENT_MIX_RE.test(value)) {
          const key = label(r);
          if (accentMixAllowlist.has(key)) usedAccentMix.add(key);
          else accentMixOffenders.push(`${key} ${property}: ${value}`);
        }
      }
    }

    if (r.file === "src/components/ui/Pill.module.css") continue;
    if (r.decls.get("border-radius") !== "var(--radius-full)") continue;
    const padding = r.decls.get("padding");
    const hasHorizontalPadding =
      (padding !== undefined && padding !== "0") ||
      r.decls.has("padding-inline") ||
      r.decls.has("padding-left") ||
      r.decls.has("padding-right");
    const hasFontSize = r.decls.has("font-size");
    const isCircleIcon =
      padding === "0" &&
      r.decls.get("width") !== undefined &&
      r.decls.get("width") === r.decls.get("height");
    if (isCircleIcon || (!hasHorizontalPadding && !hasFontSize)) continue;

    const key = label(r);
    if (badgeAllowlist.has(key)) usedBadges.add(key);
    else badgeOffenders.push(key);
  }

  return {
    accentMixOffenders,
    staleAccentMix: [...accentMixAllowlist].filter((entry) => !usedAccentMix.has(entry)),
    badgeOffenders,
    staleBadges: [...badgeAllowlist].filter((entry) => !usedBadges.has(entry)),
  };
}

function findTintedButtonColorMixOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const MIX_RE = /color-mix\(\s*in\s+srgb\s*,\s*var\(--(?:accent|warn)\)/i;
  const BUTTON_TONE_PROP_RE = /^(?:background(?:-color)?|border(?:-color)?)$/;
  const BUTTON_INTERACTIVE_RE =
    /(?:^|[\s>+~,(])button(?![\w-])|:(?:hover|active)(?![\w-])|\[aria-(?:expanded|pressed)="true"\]/i;

  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/ui/")) continue;
    if (!BUTTON_INTERACTIVE_RE.test(r.selector)) continue;
    for (const [property, value] of r.entries) {
      if (BUTTON_TONE_PROP_RE.test(property) && MIX_RE.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
}

function findSignalMixBgOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  const SIGNAL_MIX_RE = /color-mix\(\s*in\s+srgb\s*,\s*var\(--(?:warn|danger)\)/i;

  for (const r of rules) {
    if (r.file === TOKENS) continue;
    for (const [property, value] of r.entries) {
      if (isFillProperty(property) && SIGNAL_MIX_RE.test(value)) {
        const key = label(r);
        if (allowlist.has(key)) used.add(key);
        else offenders.push(`${key} ${property}: ${value}`);
      }
    }
  }

  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findStaticStatusDotOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  const parsePx = (value: string | undefined): number | null => {
    const match = value?.match(/^(\d+(?:\.\d+)?)px$/);
    return match ? Number(match[1]) : null;
  };

  for (const r of rules) {
    if (STATIC_DOT_EXEMPT_FILES.has(r.file)) continue;
    const radius = r.decls.get("border-radius");
    if (radius !== "var(--radius-full)" && radius !== "50%" && radius !== "9999px") continue;
    const w = parsePx(r.decls.get("width"));
    const h = parsePx(r.decls.get("height"));
    if (w === null || h === null || w !== h) continue;
    if (w > 10 || (w > 8 && !/(?:dot|notice)/i.test(r.selector))) continue;
    if (r.decls.has("padding") || r.decls.has("font-size")) continue;
    const key = label(r);
    if (allowlist.has(key)) used.add(key);
    else offenders.push(key);
  }

  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findBackdropAncestorWillChangeOpacityOffenders(
  rules: readonly Rule[],
  ancestorsByFile: Readonly<Record<string, ReadonlySet<string>>> = BACKDROP_ANCESTOR_CLASSES,
): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    const ancestors = ancestorsByFile[r.file];
    if (!ancestors) continue;
    const wc = r.decls.get("will-change");
    if (!wc || !/\bopacity\b/.test(wc)) continue;
    const targetsAncestor = splitTopLevel(r.selector, true).some((part) => {
      const subject = selectorSubject(part);
      if (/::[\w-]+$/.test(subject)) return false;
      return subjectClasses(subject).some((cls) => ancestors.has(cls));
    });
    if (targetsAncestor) offenders.push(`${label(r)} will-change: ${wc}`);
  }
  return offenders;
}

const INLINE_PROSE_RING_ALLOWLIST = new Set([
  "src/components/timeline/TimelineRow.module.css .threadMessagePrLink:focus-visible",
  "src/components/ui/InlineLink.module.css .link:focus-visible",
  "src/components/ui/Markdown.module.css .prose :global(.ren-file-link):focus-visible",
  "src/components/ui/Markdown.module.css .prose a[href]:focus-visible, .prose :global(.ren-thread-link):focus-visible",
  "src/components/whatsNew/WhatsNewDialog.module.css .link:focus-visible",
]);

function findThinFocusRingOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  const THIN_RING_RE = /^1\.5px\s+solid\s+var\(--ring\)$/i;
  for (const r of rules) {
    const outline = r.decls.get("outline");
    if (!outline || !THIN_RING_RE.test(outline)) continue;
    const key = label(r);
    if (allowlist.has(key)) used.add(key);
    else offenders.push(key);
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findRawBorderColorMixOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const BORDER_PROP_RE =
    /^(?:border(?:-(?:top|right|bottom|left|inline|block|color))?|outline(?:-color)?)$/;
  for (const r of rules) {
    if (r.file === TOKENS) continue;
    for (const [property, value] of r.entries) {
      if (BORDER_PROP_RE.test(property) && /color-mix\(/i.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
}

describe("design system CSS guardrails", () => {
  it("keeps selected rail and sidebar rows aligned on --bg-active, --radius-md, and inactive-window dimming", () => {
    expect(
      findSelectedRailRowOffenders(RULES),
      'Style selected rail/sidebar rows with border-radius: var(--radius-md), background: var(--bg-active), no --bg-control/--specular override, and :root[data-window-active="false"] dimming to var(--bg-hover) with box-shadow: none',
    ).toEqual([]);
    const bad = [
      ...parseRules(
        "src/components/sidebar/ThreadList.module.css",
        `
          .rowWrap { border-radius: var(--radius-sm); }
          .rowWrapActive { background: var(--bg-control); box-shadow: var(--specular); }
        `,
      ),
      ...parseRules(
        "src/components/terminals/TerminalDialog.module.css",
        `.railRowActive { background: var(--bg-control); box-shadow: var(--specular); }`,
      ),
    ];
    expect(findSelectedRailRowOffenders(bad)).toEqual([
      "src/components/sidebar/ThreadList.module.css .rowWrap border-radius=var(--radius-sm)",
      "src/components/sidebar/ThreadList.module.css .rowWrapActive background=var(--bg-control)",
      "src/components/sidebar/ThreadList.module.css .rowWrapActive background: var(--bg-control)",
      "src/components/sidebar/ThreadList.module.css .rowWrapActive box-shadow: var(--specular)",
      'src/components/sidebar/ThreadList.module.css :root[data-window-active="false"] .rowWrapActive missing inactive-window dimming',
      "src/components/terminals/TerminalDialog.module.css .railRowActive background: var(--bg-control)",
      "src/components/terminals/TerminalDialog.module.css .railRowActive box-shadow: var(--specular)",
    ]);
  });

  it("keeps .onGlass and .onVibrancy material overrides in parity and resets every --on-glass-* token under reduced transparency", () => {
    expect(
      findMaterialParityOffenders(RULES),
      "Keep shared material token overrides in parity between .onGlass and .onVibrancy in src/styles/material.module.css",
    ).toEqual([]);
    expect(
      findMaterialParityOffenders(
        parseRules(
          "src/styles/material.module.css",
          `
            @layer primitives {
              .onGlass {
                --bg-surface: var(--on-glass-surface);
                --bg-card-soft: var(--on-glass-card-soft);
                --bg-control: var(--on-glass-control);
                --bg-surface-3: var(--on-glass-surface-3);
                --bg-surface-4: var(--on-glass-surface-4);
                --bg-hover: var(--on-glass-hover);
                --bg-active: var(--on-glass-active);
                --icon-well-bg: var(--on-glass-control);
                --border-subtle: var(--on-glass-border-subtle);
                --border-default: var(--on-glass-border-default);
                --border-strong: var(--on-glass-border-strong);
                --text-secondary: var(--on-glass-text-secondary);
                --text-muted: var(--on-glass-text-muted);
                --text-muted-raised: var(--on-glass-text-muted-raised);
                --text-placeholder: var(--on-glass-text-placeholder);
                --row-edge: var(--shadow-row-edge);
              }
              .onVibrancy {
                --bg-surface: var(--on-glass-surface);
                --bg-card-soft: var(--on-glass-card-soft);
                --bg-control: var(--on-glass-control);
                --bg-surface-3: var(--on-glass-surface-3);
                --bg-surface-4: var(--on-glass-surface-4);
                --bg-hover: var(--on-glass-hover);
                --bg-active: var(--on-glass-active);
                --icon-well-bg: var(--on-glass-control);
                --border-subtle: var(--on-glass-border-subtle);
                --border-default: var(--on-glass-border-default);
                --border-strong: var(--on-glass-border-strong);
                --text-secondary: var(--on-glass-text-secondary);
                --text-muted: var(--on-glass-text-muted);
                --text-muted-raised: var(--on-glass-text-muted-raised);
                --row-edge: var(--shadow-row-edge);
              }
            }
          `,
        ),
      ),
    ).toEqual([".onVibrancy missing --text-placeholder"]);
    expect(
      findMaterialParityOffenders(
        parseRules(
          "src/styles/material.module.css",
          `
            @layer primitives {
              .onGlass,
              :where(:root[data-vibrancy="true"]:not([data-fullscreen="true"])) .onVibrancy {
                --bg-surface: var(--on-glass-surface);
                --bg-card-soft: var(--on-glass-card-soft);
                --bg-control: var(--on-glass-control);
                --bg-surface-3: var(--on-glass-surface-3);
                --bg-surface-4: var(--on-glass-surface-4);
                --bg-hover: var(--on-glass-hover);
                --bg-active: var(--on-glass-active);
                --icon-well-bg: var(--on-glass-control);
                --border-subtle: var(--on-glass-border-subtle);
                --border-default: var(--on-glass-border-default);
                --border-strong: var(--on-glass-border-strong);
                --text-secondary: var(--on-glass-text-secondary);
                --text-muted: var(--on-glass-text-muted);
                --text-muted-raised: var(--on-glass-text-muted-raised);
                --text-placeholder: var(--on-glass-text-placeholder);
                --row-edge: var(--shadow-row-edge);
              }
              .onGlass {
                --button-radius: var(--radius-full);
                --button-corner: round;
                --bg-hover: var(--bg-active);
              }
            }
          `,
        ),
      ),
    ).toEqual(["--bg-hover: .onGlass=var(--bg-active) vs .onVibrancy=var(--on-glass-hover)"]);

    expect(
      findMissingReducedOnGlassOffenders(RULES),
      "Reset every --on-glass-* token inside @media (prefers-reduced-transparency: reduce) in src/styles/tokens.css",
    ).toEqual([]);
    expect(
      findMissingReducedOnGlassOffenders(
        parseRules(
          TOKENS,
          `
            :root { --on-glass-surface: rgba(1, 2, 3, 0.1); --on-glass-extra: rgba(1, 2, 3, 0.2); }
            @media (prefers-reduced-transparency: reduce) {
              :root { --on-glass-surface: var(--bg-surface); }
            }
          `,
        ),
      ),
    ).toEqual(["--on-glass-extra"]);
  });

  it("pairs glass* compositions with onGlass and bans literal colors outside tokens, material, syntax palette, masks, and sheen rims", () => {
    const glassResult = findGlassWithoutOnGlassOffenders(RULES, GLASS_WITHOUT_ON_GLASS_ALLOWLIST);
    expect(
      glassResult.offenders,
      "Pair composes: glassPill/glassSmoked/glassBar/glassMicro with composes: onGlass from src/styles/material.module.css",
    ).toEqual([]);
    expect(
      glassResult.stale,
      "Remove stale entries from GLASS_WITHOUT_ON_GLASS_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findGlassWithoutOnGlassOffenders(
        parseRules(
          "synthetic/panel.module.css",
          `
            .bad { composes: glassSmoked from "../../styles/material.module.css"; }
            .ok { composes: onGlass from "../../styles/material.module.css"; composes: glassPill from "../../styles/material.module.css"; }
          `,
        ),
        new Set(),
      ).offenders,
    ).toEqual(["synthetic/panel.module.css .bad"]);

    expect(
      findLiteralColorOffenders(RULES),
      "Use semantic color tokens from src/styles/tokens.css instead of literal hex/rgb/hsl/oklch colors in CSS modules",
    ).toEqual([]);
    expect(
      findLiteralColorOffenders(
        parseRules(
          "synthetic/colors.module.css",
          `
            .a { color: #eef0f5; }
            .b { background: rgba(255, 255, 255, 0.08); }
            .c { border-color: hsl(210 10% 30%); }
            .d { mask-image: linear-gradient(to left, transparent, #000); }
            .e { mask-image: linear-gradient(to left, transparent, #fff); }
            .f { color: oklch(0.7 0.1 240); }
            .g { color: oklab(0.7 -0.05 -0.1); }
            .h { color: lab(70% 10 -20); }
            .i { color: lch(70% 25 240); }
            .j { color: hwb(210 10% 20%); }
            .k { color: color(display-p3 0.2 0.4 0.8); }
            .ok { background: color-mix(in srgb, var(--accent) 12%, transparent); }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/colors.module.css .a color: #eef0f5",
      "synthetic/colors.module.css .b background: rgba(255, 255, 255, 0.08)",
      "synthetic/colors.module.css .c border-color: hsl(210 10% 30%)",
      "synthetic/colors.module.css .e mask-image: linear-gradient(to left, transparent, #fff)",
      "synthetic/colors.module.css .f color: oklch(0.7 0.1 240)",
      "synthetic/colors.module.css .g color: oklab(0.7 -0.05 -0.1)",
      "synthetic/colors.module.css .h color: lab(70% 10 -20)",
      "synthetic/colors.module.css .i color: lch(70% 25 240)",
      "synthetic/colors.module.css .j color: hwb(210 10% 20%)",
      "synthetic/colors.module.css .k color: color(display-p3 0.2 0.4 0.8)",
    ]);
  });

  it("bans literal border-radius values outside tokens.css and design specimens", () => {
    expect(
      findLiteralBorderRadiusOffenders(RULES),
      "Use --radius-* tokens from src/styles/tokens.css (e.g. --radius-sm, --radius-md, --radius-lg, --radius-full) or 0/inherit instead of literal border-radius lengths or percentages",
    ).toEqual([]);
    expect(
      findLiteralBorderRadiusOffenders([
        ...parseRules(
          "synthetic/radius.module.css",
          `
            .badPx { border-radius: 8px; }
            .badMulti { border-radius: 0 6px 6px 0; }
            .badRem { border-radius: 0.5rem; }
            .badPct { border-radius: 50%; }
            .badLonghand { border-top-left-radius: 4px; }
            .badCalc { border-radius: calc(4px + 4px); }
            .badFallback { border-radius: var(--radius-md, 8px); }
            .okToken { border-radius: var(--radius-md); }
            .okZero { border-radius: 0; }
            .okInherit { border-radius: inherit; }
            .okCalc { border-radius: calc(var(--radius-lg) - 1px); }
            .okMulti { border-radius: 0 var(--radius-sm) var(--radius-sm) 0; }
            .okCornerPct { border-bottom-left-radius: 100%; }
          `,
        ),
        ...parseRules(TOKENS, `:root { --radius-sm: 6px; }`),
        ...parseRules(
          "src/components/design/FoundationsSection.module.css",
          `.spaceBar { border-radius: 2px; }`,
        ),
      ]),
    ).toEqual([
      "synthetic/radius.module.css .badPx border-radius: 8px",
      "synthetic/radius.module.css .badMulti border-radius: 0 6px 6px 0",
      "synthetic/radius.module.css .badRem border-radius: 0.5rem",
      "synthetic/radius.module.css .badPct border-radius: 50%",
      "synthetic/radius.module.css .badLonghand border-top-left-radius: 4px",
      "synthetic/radius.module.css .badCalc border-radius: calc(4px + 4px)",
      "synthetic/radius.module.css .badFallback border-radius: var(--radius-md, 8px)",
    ]);
  });

  it("keeps UI primitives inside @layer primitives and prevents new unlayered src/components/ui CSS", () => {
    const layered = findUnlayeredUiPrimitiveOffenders(RULES, UNLAYERED_UI_FILES_ALLOWLIST);
    expect(
      layered.offenders,
      "Wrap rules in src/components/ui/*.module.css inside @layer primitives { ... } so consumer CSS Modules win cleanly",
    ).toEqual([]);
    expect(
      layered.staleFiles,
      "Remove stale files from UNLAYERED_UI_FILES_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findUnlayeredUiPrimitiveOffenders(
        parseRules(
          "src/components/ui/NewPrimitive.module.css",
          `
            @layer primitives { .ok { color: var(--text-primary); } }
            .leaked { color: var(--text-secondary); }
          `,
        ),
        new Set(),
      ).offenders,
    ).toEqual(["src/components/ui/NewPrimitive.module.css .leaked"]);
  });

  it("gates every :hover rule with @media (any-hover: hover) and rejects @media (hover: hover)", () => {
    expect(
      findUngatedHoverOffenders(RULES),
      "Wrap every :hover rule in @media (any-hover: hover) (not @media (hover: hover) or an OR branch without any-hover: hover)",
    ).toEqual([]);
    expect(
      findUngatedHoverOffenders(
        parseRules(
          "synthetic/hover.module.css",
          `
            .bare:hover { background: var(--bg-hover); }
            @media (hover: hover) { .strict:hover { background: var(--bg-hover); } }
            @media (any-hover: hover), (min-width: 768px) { .orBranch:hover { background: var(--bg-hover); } }
            @media (any-hover: hover) { .ok:hover { background: var(--bg-hover); } }
            @media (min-width: 768px) and (any-hover: hover) { .okWide:hover { background: var(--bg-hover); } }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/hover.module.css .bare:hover",
      "synthetic/hover.module.css .strict:hover",
      "synthetic/hover.module.css .orBranch:hover",
    ]);
  });

  it('pairs :disabled with [aria-disabled="true"] across all non-design CSS modules', () => {
    const disabled = findUnpairedDisabledOffenders(RULES, UNPAIRED_DISABLED_ALLOWLIST);
    expect(
      disabled.offenders,
      'Pair :disabled with [aria-disabled="true"] (e.g. :is(:disabled, [aria-disabled="true"]) or :not(:disabled, [aria-disabled="true"])) so BaseButton/Button disabled tooltips style identically',
    ).toEqual([]);
    expect(
      disabled.stale,
      "Remove stale entries from UNPAIRED_DISABLED_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findUnpairedDisabledOffenders(
        [
          ...parseRules(
            "src/components/ui/Button.module.css",
            `
              @layer primitives {
                .bad:disabled { opacity: 0.45; }
                .badActive:active:not(:disabled) { background: var(--bg-active); }
                .mixed:is(:disabled, [aria-disabled="true"]), .sneaky:disabled { opacity: 0.45; }
                .ok:is(:disabled, [aria-disabled="true"]) { opacity: 0.45; }
                .okActive:active:not(:disabled, [aria-disabled="true"]) { background: var(--bg-active); }
              }
            `,
          ),
          ...parseRules(
            "src/components/feature/Panel.module.css",
            `
              .featureBtn:disabled { opacity: 0.45; }
              .splitCompound:not(:disabled) .child:not([aria-disabled="true"]) { opacity: 1; }
              .pairedNot:active:not(:disabled):not([aria-disabled="true"]) { background: var(--bg-active); }
            `,
          ),
          ...parseRules(
            "src/components/design/Demo.module.css",
            `.demo:disabled { opacity: 0.5; }`,
          ),
        ],
        new Set(["src/components/feature/Stale.module.css .gone:disabled"]),
      ),
    ).toEqual({
      offenders: [
        "src/components/ui/Button.module.css .bad:disabled",
        "src/components/ui/Button.module.css .badActive:active:not(:disabled)",
        "src/components/ui/Button.module.css .sneaky:disabled",
        "src/components/feature/Panel.module.css .featureBtn:disabled",
        'src/components/feature/Panel.module.css .splitCompound:not(:disabled) .child:not([aria-disabled="true"])',
      ],
      stale: ["src/components/feature/Stale.module.css .gone:disabled"],
    });
  });

  it("enforces --text-sm-tracking on non-mono --text-sm rules and bans off-spec or 600-on-small/button font weights", () => {
    expect(
      findMissingSmTrackingOffenders(RULES),
      "Add letter-spacing: var(--text-sm-tracking) alongside font-size: var(--text-sm) on non-monospace rules (src/styles/tokens.css)",
    ).toEqual([]);
    expect(
      findMissingSmTrackingOffenders(
        parseRules(
          "synthetic/type.module.css",
          `
            .bad { font-size: var(--text-sm); color: var(--text-muted); }
            .ok { font-size: var(--text-sm); letter-spacing: var(--text-sm-tracking); }
            .mono { font-size: var(--text-sm); font-family: var(--font-mono); }
          `,
        ),
      ),
    ).toEqual(["synthetic/type.module.css .bad"]);

    expect(
      findFontWeightOffenders(RULES),
      "Use only font-weight 400, 500, 600, inherit, or normal; never use 600 with --text-sm or in src/components/ui/Button.module.css (use 500)",
    ).toEqual([]);
    expect(
      findFontWeightOffenders([
        ...parseRules(
          "synthetic/weights.module.css",
          `
            .bold { font-weight: 700; }
            .light { font-weight: 300; }
            .kw { font-weight: bold; }
            .smallBold { font-size: var(--text-sm); letter-spacing: var(--text-sm-tracking); font-weight: 600; }
            .ok { font-weight: 500; }
          `,
        ),
        ...parseRules(
          "src/components/ui/Button.module.css",
          "@layer primitives { .button { font-weight: 600; } }",
        ),
      ]),
    ).toEqual([
      "synthetic/weights.module.css .bold font-weight: 700",
      "synthetic/weights.module.css .light font-weight: 300",
      "synthetic/weights.module.css .kw font-weight: bold",
      "synthetic/weights.module.css .smallBold font-weight: 600 with --text-sm",
      "src/components/ui/Button.module.css .button font-weight: 600 in Button.module.css",
    ]);
  });

  it("bans non-round corner-shape on pills", () => {
    expect(
      findPillCornerShapeOffenders(RULES),
      "Use corner-shape: round (or omit corner-shape) on --radius-full pills and <=40px --radius-xl pills",
    ).toEqual([]);
    expect(
      findPillCornerShapeOffenders(
        parseRules(
          "synthetic/pill.module.css",
          `
            .badFull { border-radius: var(--radius-full); corner-shape: var(--corner-shape, round); }
            .badXl { border-radius: var(--radius-xl); height: 36px; corner-shape: superellipse(1.55); }
            .badXlMin { border-radius: var(--radius-xl); min-height: 40px; corner-shape: var(--corner-shape, round); }
            .okFull { border-radius: var(--radius-full); corner-shape: round; }
            .okCard { border-radius: var(--radius-xl); min-height: 112px; corner-shape: var(--corner-shape, round); }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/pill.module.css .badFull border-radius: var(--radius-full); corner-shape: var(--corner-shape, round)",
      "synthetic/pill.module.css .badXl border-radius: var(--radius-xl); corner-shape: superellipse(1.55)",
      "synthetic/pill.module.css .badXlMin border-radius: var(--radius-xl); corner-shape: var(--corner-shape, round)",
    ]);
  });

  it("keeps hover-only transparent actions out of flow and bans horizontal layout shifts on :hover", () => {
    expect(
      findHoverLayoutShiftOffenders(RULES),
      "Do not change margin, padding, or width on :hover; overlay hover-only actions with position: absolute and toggle color (transparent -> visible) and pointer-events instead (avoid opacity: 0 on iOS)",
    ).toEqual([]);
    expect(
      findHoverLayoutShiftOffenders(
        parseRules(
          "synthetic/hoverShift.module.css",
          `
            @media (any-hover: hover) {
              .row:hover .tag { margin-right: 22px; }
              .row:hover .label { padding-right: 52px; }
              .row:hover .main { width: 120px; }
              .row:hover .tagOk { opacity: 0; pointer-events: none; }
            }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/hoverShift.module.css .row:hover .tag margin-right: 22px",
      "synthetic/hoverShift.module.css .row:hover .label padding-right: 52px",
      "synthetic/hoverShift.module.css .row:hover .main width: 120px",
    ]);

    expect(
      findInFlowHoverHiddenOffenders(RULES),
      "Keep hover-hidden transparent actions out of flow with position: absolute and pointer-events: none so rows never reflow",
    ).toEqual([]);
    expect(
      findInFlowHoverHiddenOffenders([
        ...parseRules(
          "synthetic/hoverHidden.module.css",
          `
            @media (any-hover: hover) {
              .inFlowBtn { color: transparent; }
            }
            @media (any-hover: hover) and (min-width: 768px) {
              .noAbsBtn { color: transparent; pointer-events: none; }
            }
            @media (any-hover: hover) {
              .okBtn { position: absolute; right: 3px; color: transparent; pointer-events: none; }
            }
            .gradientText { color: transparent; -webkit-text-fill-color: transparent; }
          `,
        ),
        ...parseRules(
          "src/components/sidebar/ThreadList.module.css",
          `
            @media (any-hover: hover) {
              .rowAction { color: transparent; pointer-events: none; }
              .rowWrap .rowAction { position: absolute; right: 0; }
              .folderWrap .rowAction { position: relative; }
            }
          `,
        ),
        ...parseRules(
          "src/components/rightSidebar/RightSidebar.module.css",
          `
            @media (any-hover: hover) and (min-width: 768px) {
              .metaRow > .copyBtn { position: absolute; right: 3px; }
              .copyBtn { color: transparent; pointer-events: none; }
            }
          `,
        ),
      ]),
    ).toEqual([
      "src/components/rightSidebar/RightSidebar.module.css .pathActions position=missing",
      "src/components/sidebar/ThreadList.module.css .folderWrap .rowAction position=relative",
      "synthetic/hoverHidden.module.css .inFlowBtn missing pointer-events: none",
      "synthetic/hoverHidden.module.css .inFlowBtn missing position: absolute overlay",
      "synthetic/hoverHidden.module.css .noAbsBtn missing position: absolute overlay",
      "src/components/sidebar/ThreadList.module.css .folderWrap .rowAction non-absolute hover-hidden action (relative)",
    ]);
  });

  it("routes inline pills through Pill.module.css and bans ad-hoc soft accent color-mix pill fills", () => {
    const pillDrift = findPillDriftOffenders(
      RULES,
      ACCENT_MIX_BG_ALLOWLIST,
      RADIUS_FULL_BADGE_ALLOWLIST,
    );
    expect(
      pillDrift.accentMixOffenders,
      "Use --accent-soft / --accent-soft-hover / --accent-soft-active from src/styles/tokens.css (or Pill in src/components/ui/Pill.tsx) instead of ad-hoc color-mix(in srgb, var(--accent) ...)",
    ).toEqual([]);
    expect(
      pillDrift.staleAccentMix,
      "Remove stale entries from ACCENT_MIX_BG_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      pillDrift.badgeOffenders,
      "Use Pill (src/components/ui/Pill.tsx / src/components/ui/Pill.module.css) instead of ad-hoc --radius-full inline pills/badges",
    ).toEqual([]);
    expect(
      pillDrift.staleBadges,
      "Remove stale entries from RADIUS_FULL_BADGE_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);

    const synthetic = parseRules(
      "synthetic/badges.module.css",
      `
        .adHocBadge { padding: 0 7px; border-radius: var(--radius-full); font-size: var(--text-sm); background: color-mix(in srgb, var(--accent) 12%, transparent); }
        .adHocCount { border-radius: var(--radius-full); padding: 2px 6px; background: var(--bg-control); }
        .adHocCallout { --callout-bg: color-mix(in srgb, var(--accent) 12%, transparent); }
        .dot { width: 6px; height: 6px; border-radius: var(--radius-full); background: var(--accent); }
        .circleBtn { width: 32px; height: 32px; padding: 0; border-radius: var(--radius-full); }
      `,
    );
    expect(findPillDriftOffenders(synthetic, new Set(), new Set())).toEqual({
      accentMixOffenders: [
        "synthetic/badges.module.css .adHocBadge background: color-mix(in srgb, var(--accent) 12%, transparent)",
        "synthetic/badges.module.css .adHocCallout --callout-bg: color-mix(in srgb, var(--accent) 12%, transparent)",
      ],
      staleAccentMix: [],
      badgeOffenders: [
        "synthetic/badges.module.css .adHocBadge",
        "synthetic/badges.module.css .adHocCount",
      ],
      staleBadges: [],
    });
  });

  it("routes static status dots through StatusDot and bans ad-hoc warn/danger callout or diagnostic color-mix fills", () => {
    const staticDots = findStaticStatusDotOffenders(RULES, STATIC_DOT_ALLOWLIST);
    expect(
      staticDots.offenders,
      "Use StatusDot from src/components/ui/StatusDot.tsx (or LiveDot from src/components/ui/LiveDot.tsx for animated dots) instead of custom small circular status dots",
    ).toEqual([]);
    expect(
      staticDots.stale,
      "Remove stale entries from STATIC_DOT_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findStaticStatusDotOffenders(
        [
          ...parseRules(
            "synthetic/dots.module.css",
            `
              .dot { width: 6px; height: 6px; border-radius: var(--radius-full); background: var(--accent); }
              .notice { width: 7px; height: 7px; border-radius: 50%; background: var(--warn); }
              .iconBtn { width: 26px; height: 26px; border-radius: var(--radius-full); }
            `,
          ),
          ...parseRules(
            "src/components/ui/StatusDot.module.css",
            `@layer primitives { .md { width: 6px; height: 6px; border-radius: var(--radius-full); } }`,
          ),
        ],
        new Set(),
      ),
    ).toEqual({
      offenders: ["synthetic/dots.module.css .dot", "synthetic/dots.module.css .notice"],
      stale: [],
    });

    const signalMix = findSignalMixBgOffenders(RULES, SIGNAL_MIX_BG_ALLOWLIST);
    expect(
      signalMix.offenders,
      "Use Callout or DiagnosticBlock (src/components/ui/Callout.tsx) or --warn-soft / --danger-soft tokens from src/styles/tokens.css instead of ad-hoc warn/danger color-mix backgrounds",
    ).toEqual([]);
    expect(
      signalMix.stale,
      "Remove stale entries from SIGNAL_MIX_BG_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findTintedButtonColorMixOffenders(RULES),
      'Use Button tone="accent" | "warn" (src/components/ui/Button.tsx) or --accent-soft* / --warn-soft* tokens from src/styles/tokens.css instead of color-mix on button/interactive tones',
    ).toEqual([]);
    expect(
      findTintedButtonColorMixOffenders(
        parseRules(
          "src/components/composer/CustomPicker.module.css",
          `
            button.active { border-color: color-mix(in srgb, var(--accent) 34%, transparent); }
            @media (any-hover: hover) {
              .trigger:hover { background: color-mix(in srgb, var(--warn) 22%, transparent); }
            }
            .trigger:active { border-color: color-mix(in srgb, var(--warn) 45%, transparent); }
            .trigger[aria-expanded="true"] { background: color-mix(in srgb, var(--accent) 20%, transparent); }
            .card { border-color: color-mix(in srgb, var(--warn) 28%, var(--border-subtle)); }
          `,
        ),
      ),
    ).toEqual([
      "src/components/composer/CustomPicker.module.css button.active border-color: color-mix(in srgb, var(--accent) 34%, transparent)",
      "src/components/composer/CustomPicker.module.css .trigger:hover background: color-mix(in srgb, var(--warn) 22%, transparent)",
      "src/components/composer/CustomPicker.module.css .trigger:active border-color: color-mix(in srgb, var(--warn) 45%, transparent)",
      'src/components/composer/CustomPicker.module.css .trigger[aria-expanded="true"] background: color-mix(in srgb, var(--accent) 20%, transparent)',
    ]);
    expect(
      findSignalMixBgOffenders(
        parseRules(
          "synthetic/callout.module.css",
          `
            .diagnostic { background: color-mix(in srgb, var(--danger) 7%, var(--bg-surface)); }
            .banner { background-color: color-mix(in srgb, var(--warn) 10%, transparent); }
            .warnToken { --callout-bg: color-mix(in srgb, var(--warn) 12%, transparent); }
            .dangerToken { --callout-bg: color-mix(in srgb, var(--danger) 12%, transparent); }
            .ok { background: var(--danger-soft); }
          `,
        ),
        new Set(),
      ),
    ).toEqual({
      offenders: [
        "synthetic/callout.module.css .diagnostic background: color-mix(in srgb, var(--danger) 7%, var(--bg-surface))",
        "synthetic/callout.module.css .banner background-color: color-mix(in srgb, var(--warn) 10%, transparent)",
        "synthetic/callout.module.css .warnToken --callout-bg: color-mix(in srgb, var(--warn) 12%, transparent)",
        "synthetic/callout.module.css .dangerToken --callout-bg: color-mix(in srgb, var(--danger) 12%, transparent)",
      ],
      stale: [],
    });
  });

  it("bans will-change: opacity on modal, dialog, and overlay ancestors of backdrop-filter", () => {
    expect(
      findBackdropAncestorWillChangeOpacityOffenders(RULES),
      "Remove will-change: opacity from modal, dialog, and overlay ancestors of backdrop-filter so glass compositing stays intact",
    ).toEqual([]);
    expect(
      findBackdropAncestorWillChangeOpacityOffenders([
        ...parseRules(
          "src/components/ui/Overlay.module.css",
          `
            @layer primitives {
              .panel { will-change: opacity; }
              .modal:not(.panelLayered) { will-change: opacity; }
              .modal { will-change: transform, opacity; }
              .popover { will-change: opacity; }
              .dialogGlass { will-change: opacity; }
            }
          `,
        ),
        ...parseRules(
          "src/components/ui/ImageLightbox.module.css",
          `
            .overlay { will-change: opacity; }
            .actions { will-change: opacity; }
            .backdrop { will-change: opacity; }
          `,
        ),
        ...parseRules(
          "src/components/ui/SplitDialog.module.css",
          `
            @layer primitives {
              .window { will-change: opacity; }
              .railGlass { will-change: opacity; }
            }
          `,
        ),
      ]),
    ).toEqual([
      "src/components/ui/Overlay.module.css .panel will-change: opacity",
      "src/components/ui/Overlay.module.css .modal:not(.panelLayered) will-change: opacity",
      "src/components/ui/Overlay.module.css .modal will-change: transform, opacity",
      "src/components/ui/Overlay.module.css .popover will-change: opacity",
      "src/components/ui/ImageLightbox.module.css .overlay will-change: opacity",
      "src/components/ui/ImageLightbox.module.css .actions will-change: opacity",
      "src/components/ui/SplitDialog.module.css .window will-change: opacity",
    ]);
  });

  it("steps up neutral border tokens under prefers-contrast: more, bans raw color-mix borders, and reserves 1.5px focus rings for inline prose links", () => {
    const baseRoot = new Map(
      RULES.filter(
        (r) => r.file === TOKENS && r.selector === ":root" && r.context.length === 0,
      ).flatMap((r) => r.entries),
    );
    const contrast = new Map(
      RULES.filter(
        (r) => r.file === TOKENS && r.selector === ":root" && r.context.includes(HIGH_CONTRAST),
      ).flatMap((r) => r.entries),
    );
    expect(
      contrast.get("--border-subtle"),
      `Step --border-subtle up to base --border-default under ${HIGH_CONTRAST} in ${TOKENS}`,
    ).toBe(baseRoot.get("--border-default"));
    expect(
      contrast.get("--border-default"),
      `Step --border-default up to base --border-strong under ${HIGH_CONTRAST} in ${TOKENS}`,
    ).toBe(baseRoot.get("--border-strong"));
    expect(
      contrast.get("--border-card"),
      `Step --border-card up to var(--border-strong) under ${HIGH_CONTRAST} in ${TOKENS}`,
    ).toBe("var(--border-strong)");
    expect(
      contrast.get("--border-divider"),
      `Step --border-divider up to var(--border-subtle) under ${HIGH_CONTRAST} in ${TOKENS}`,
    ).toBe("var(--border-subtle)");

    expect(
      findRawBorderColorMixOffenders(RULES),
      "Use border tokens from src/styles/tokens.css (--border-subtle, --border-default, --border-strong, --border-card, --border-divider) instead of raw color-mix(...) borders or outlines",
    ).toEqual([]);
    expect(
      findRawBorderColorMixOffenders(
        parseRules(
          "synthetic/border.module.css",
          `
            .card { border: 1px solid color-mix(in srgb, var(--border-default) 32%, transparent); }
            .pending { outline: 1px solid color-mix(in srgb, var(--accent) 30%, transparent); }
            .ok { border: 1px solid var(--border-card); }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/border.module.css .card border: 1px solid color-mix(in srgb, var(--border-default) 32%, transparent)",
      "synthetic/border.module.css .pending outline: 1px solid color-mix(in srgb, var(--accent) 30%, transparent)",
    ]);

    const thinRings = findThinFocusRingOffenders(RULES, INLINE_PROSE_RING_ALLOWLIST);
    expect(
      thinRings.offenders,
      "Use outline: 2px solid var(--ring) for control focus rings; 1.5px solid var(--ring) is reserved for inline prose links",
    ).toEqual([]);
    expect(
      thinRings.stale,
      "Remove stale entries from INLINE_PROSE_RING_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findThinFocusRingOffenders(
        parseRules(
          "synthetic/focus.module.css",
          `
            .card:focus-visible { outline: 1.5px solid var(--ring); outline-offset: -1px; }
            .btn:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
          `,
        ),
        new Set(),
      ),
    ).toEqual({
      offenders: ["synthetic/focus.module.css .card:focus-visible"],
      stale: [],
    });
  });

  it("restricts non-none backdrop-filter rules to owned glass and edge-fade modules", () => {
    const backdropOwners = findBackdropFilterOwnerOffenders(RULES, BACKDROP_FILTER_OWNER_ALLOWLIST);
    expect(
      backdropOwners.offenders,
      "Use owned glass primitives (FloatingGlass.module.css, MicroGlass.module.css, GlassPillButton.module.css, Overlay.module.css) instead of adding backdrop-filter to feature CSS modules",
    ).toEqual([]);
    expect(
      backdropOwners.stale,
      "Remove stale files from BACKDROP_FILTER_OWNER_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findBackdropFilterOwnerOffenders(
        [
          ...parseRules(
            "src/components/feature/AdHocGlass.module.css",
            `
              .shell { -webkit-backdrop-filter: var(--glass-smoked-blur); backdrop-filter: var(--glass-smoked-blur); }
              .clear { -webkit-backdrop-filter: none; backdrop-filter: none; }
            `,
          ),
          ...parseRules(
            "src/components/design/Specimen.module.css",
            `.preview { -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }`,
          ),
          ...parseRules(
            "src/components/ui/FloatingGlass.module.css",
            `@layer primitives { .backdrop { backdrop-filter: var(--glass-smoked-blur); } }`,
          ),
        ],
        new Set([
          "src/components/ui/FloatingGlass.module.css",
          "src/components/ui/StaleGlass.module.css",
        ]),
      ),
    ).toEqual({
      offenders: ["src/components/feature/AdHocGlass.module.css .shell"],
      stale: ["src/components/ui/StaleGlass.module.css"],
    });
  });

  it("bans duplicate opacity-only fade @keyframes outside src/styles/base.css", () => {
    expect(
      findDuplicateOpacityKeyframesOffenders(RULES),
      "Use global(ren-fade-in) or global(ren-fade-out) from src/styles/base.css instead of defining duplicate opacity-only @keyframes",
    ).toEqual([]);
    expect(
      findDuplicateOpacityKeyframesOffenders([
        ...parseRules(
          "synthetic/fade.module.css",
          `
            @keyframes localFadeIn { from { opacity: 0; } }
            @keyframes localFadeInFull { from { opacity: 0; } to { opacity: 1; } }
            @keyframes localFadeOut { 0% { opacity: 1; } 100% { opacity: 0; } }
            @keyframes ghostFade { to { opacity: 0; } }
            @keyframes slideIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
            @keyframes pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }
          `,
        ),
        ...parseRules("src/styles/base.css", `@keyframes ren-fade-in { from { opacity: 0; } }`),
        ...parseRules(
          "src/components/design/MotionSection.module.css",
          `@keyframes demoFade { from { opacity: 0; } to { opacity: 1; } }`,
        ),
      ]),
    ).toEqual([
      "synthetic/fade.module.css @keyframes localFadeIn",
      "synthetic/fade.module.css @keyframes localFadeInFull",
      "synthetic/fade.module.css @keyframes localFadeOut",
    ]);
  });

  it("bans --dur-press ease and raw cubic-bezier(...) outside tokens.css", () => {
    expect(
      findDurPressEaseOffenders(RULES),
      "Pair var(--dur-press) with var(--ease-out) from src/styles/tokens.css instead of CSS ease",
    ).toEqual([]);
    expect(
      findDurPressEaseOffenders([
        ...parseRules(
          "synthetic/motion.module.css",
          `
            .bad { transition: color var(--dur-press) ease; }
            .badOrder { transition: background ease var(--dur-press), opacity var(--dur-press) var(--ease-out); }
            .ok { transition: color var(--dur-press) var(--ease-out), opacity var(--dur-tooltip-out) var(--ease-exit); }
            .okSplit { transition: color var(--dur-press) var(--ease-out), opacity 100ms ease; }
          `,
        ),
        ...parseRules(
          "src/components/design/MotionSection.module.css",
          `.demo { transition: color var(--dur-press) ease; }`,
        ),
      ]),
    ).toEqual([
      "synthetic/motion.module.css .bad transition: color var(--dur-press) ease",
      "synthetic/motion.module.css .badOrder transition: background ease var(--dur-press)",
    ]);

    const rawBeziers = findRawCubicBezierOffenders(RULES, RAW_CUBIC_BEZIER_ALLOWLIST);
    expect(
      rawBeziers.offenders,
      "Use easing tokens from src/styles/tokens.css (--ease-out, --ease-exit, --ease-drawer, --ease-loader, --ease-activity, --ease-reveal) instead of raw cubic-bezier(...)",
    ).toEqual([]);
    expect(
      rawBeziers.stale,
      "Remove stale entries from RAW_CUBIC_BEZIER_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findRawCubicBezierOffenders(
        [
          ...parseRules(
            "synthetic/curve.module.css",
            `
              .bad { transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1); }
              .ok { transition: transform var(--dur-popover) var(--ease-out); }
            `,
          ),
          ...parseRules(TOKENS, `:root { --ease-custom: cubic-bezier(0.2, 0.8, 0.2, 1); }`),
          ...parseRules(
            "src/components/design/MotionSection.module.css",
            `.demo { transition-timing-function: cubic-bezier(0.2, 0.8, 0.2, 1); }`,
          ),
          ...parseRules(
            "src/components/ui/Overlay.module.css",
            `.panel { --promote-ease: cubic-bezier(0.22, 1, 0.36, 1); }`,
          ),
        ],
        new Set([
          "src/components/ui/Overlay.module.css .panel --promote-ease",
          "src/components/ui/Stale.module.css .gone transition",
        ]),
      ),
    ).toEqual({
      offenders: [
        "synthetic/curve.module.css .bad transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)",
      ],
      stale: ["src/components/ui/Stale.module.css .gone transition"],
    });
  });

  it("enforces token-only font-size scale outside tokens.css and design specimens", () => {
    const fontSizes = findNonTokenFontSizeOffenders(RULES, NON_TOKEN_FONT_SIZE_ALLOWLIST);
    expect(
      fontSizes.offenders,
      "Use --text-* tokens from src/styles/tokens.css (--text-sm, --text-base, --text-title, --text-input, --text-prose-h1..h3) or inherit instead of literal font-size values",
    ).toEqual([]);
    expect(
      fontSizes.stale,
      "Remove stale entries from NON_TOKEN_FONT_SIZE_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);
    expect(
      findNonTokenFontSizeOffenders(
        [
          ...parseRules(
            "synthetic/typeScale.module.css",
            `
              .badPx { font-size: 14px; }
              .badRem { font-size: 0.875rem; }
              .badVar { font-size: var(--custom-size); }
              .okSm { font-size: var(--text-sm); }
              .okInherit { font-size: inherit; }
            `,
          ),
          ...parseRules("src/components/ui/Pill.module.css", `.xs { font-size: 11px; }`),
          ...parseRules(
            "src/components/design/FoundationsSection.module.css",
            `.sample { font-size: 12px; }`,
          ),
        ],
        new Set(["src/components/ui/Pill.module.css .xs", "src/components/ui/Stale.module.css .x"]),
      ),
    ).toEqual({
      offenders: [
        "synthetic/typeScale.module.css .badPx font-size: 14px",
        "synthetic/typeScale.module.css .badRem font-size: 0.875rem",
        "synthetic/typeScale.module.css .badVar font-size: var(--custom-size)",
      ],
      stale: ["src/components/ui/Stale.module.css .x"],
    });
  });

  it("flags unused :root custom properties in src/styles/tokens.css", () => {
    expect(
      findUnusedRootTokenOffenders(RULES, { ...CSS_SOURCES, ...NON_TEST_SOURCES }),
      "Remove unused :root custom properties from src/styles/tokens.css or reference them in src/",
    ).toEqual([]);
    const syntheticTokens = `
      :root {
        --used-css: 4px;
        --used-internal: 8px;
        --used-by-internal: var(--used-internal);
        --used-js: 12px;
        --dead-token: 16px;
        --dead-override: 20px;
      }
      @media (prefers-contrast: more) {
        :root {
          --dead-override: 24px;
        }
      }
    `;
    expect(
      findUnusedRootTokenOffenders(parseRules(TOKENS, syntheticTokens), {
        [TOKENS]: syntheticTokens,
        "synthetic/use.module.css": `.a { padding: var(--used-css); gap: var(--used-by-internal); /* var(--dead-token) */ }`,
        "synthetic/use.ts": `export const v = style.getPropertyValue("--used-js");`,
      }),
    ).toEqual(["--dead-override", "--dead-token"]);
  });
});
