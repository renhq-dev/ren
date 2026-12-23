import { describe, expect, it } from "vitest";
import { DRAWER_OVERSHOOT_LIMIT_PX, SHEET_OVERSHOOT_LIMIT_PX } from "../lib/motion/gestures";
import { MOBILE_BREAKPOINT } from "../lib/shell/layout";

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
  "src/components/ui/States.module.css": [
    ".floating",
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
const RULES = CSS_FILES.flatMap((file) =>
  parseRules(file, readFileSync(path.join(ROOT, file), "utf8")),
);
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

function findCornerShapeBlurShadowViolations(rules: readonly Rule[]): string[] {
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
  const parseTarget = (part: string): { target: string; host: string | null } => {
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
  };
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
        const { target, host } = parseTarget(part);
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
    expect(findPhoneBreakpointOffenders(RULES)).toEqual([]);
    const planted = (css: string) =>
      findPhoneBreakpointOffenders(parseRules("planted.css", css)).length;
    expect(planted("@media (max-width: 767px) { .a { min-height: 44px; } }")).toBe(0);
    expect(planted("@media (max-width: 480px) { .a { gap: 0; } }")).toBe(0);
    expect(planted("@media (max-width: 480px) { .a { min-height: 44px; } }")).toBe(1);
    expect(planted("@media (max-width: 768px) { .a { gap: 0; } }")).toBe(1);
    expect(planted("@media (min-width: 767px) { .a { gap: 0; } }")).toBe(1);
  });

  it("turns disclosure chevrons only through DisclosureChevron", () => {
    const turned = RULES.filter(
      (r) =>
        /\brotate\(90deg\)/.test(r.decls.get("transform") ?? "") ||
        r.decls.get("rotate") === "90deg",
    );
    expect([...new Set(turned.map((r) => r.file))]).toEqual([
      "src/components/ui/DisclosureChevron.module.css",
    ]);
  });

  it("hides screen-reader-only text only through layout.module.css srOnly", () => {
    const hidden = RULES.filter(
      (r) =>
        r.decls.get("clip-path") === "inset(50%)" ||
        (r.decls.get("clip") ?? "").startsWith("rect("),
    );
    expect([...new Set(hidden.map((r) => r.file))]).toEqual(["src/styles/layout.module.css"]);
  });

  it("pairs -webkit-backdrop-filter and -webkit-mask-image directly before their standard twins", () => {
    const backdrop = RULES.filter(
      (r) =>
        r.file !== TOKENS &&
        r.entries.some(([p]) => p === "backdrop-filter" || p === "-webkit-backdrop-filter"),
    );
    expect(backdrop.length).toBeGreaterThan(0);
    expect(
      backdrop
        .filter((r) => !hasTwinBefore(r, "-webkit-backdrop-filter", "backdrop-filter"))
        .map(label),
    ).toEqual([]);

    const masks = RULES.filter(
      (r) =>
        r.file !== TOKENS &&
        r.entries.some(([p]) => p === "mask-image" || p === "-webkit-mask-image"),
    );
    expect(masks.length).toBeGreaterThan(0);
    expect(
      masks.filter((r) => !hasTwinBefore(r, "-webkit-mask-image", "mask-image")).map(label),
    ).toEqual([]);
  });

  it("never declares translate before transform in the same rule (production minifier trap)", () => {
    const offenders = RULES.filter((r) => {
      const translateAt = r.entries.findIndex(([p]) => p === "translate");
      const transformAt = r.entries.findIndex(([p]) => p === "transform");
      return translateAt >= 0 && transformAt > translateAt;
    }).map(label);
    expect(offenders).toEqual([]);
  });

  it("never combines box-shadow and backdrop-filter on non-round corner-shape surfaces", () => {
    expect(findCornerShapeBlurShadowViolations(RULES)).toEqual([]);
    expect(
      findCornerShapeBlurShadowViolations(
        parseRules(
          "synthetic/card.css",
          ".card { corner-shape: var(--corner-shape, round); box-shadow: var(--shadow-popover-drop); backdrop-filter: var(--glass-smoked-blur); }",
        ),
      ),
    ).toEqual(["synthetic/card.css .card"]);
  });

  it("bans universal sibling combinators, bare img inset shadows, plus-lighter, layered fading rims, and resets blur/rim/bevel under reduced transparency", () => {
    expect(
      RULES.filter((r) => r.file.endsWith(".module.css") && /\*\s*[+~]\s*\*/.test(r.selector)).map(
        label,
      ),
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
    ).toEqual([]);
    expect(
      Object.entries(NON_TEST_SOURCES)
        .filter(([, s]) => s.includes("plus-lighter"))
        .map(([f]) => f),
    ).toEqual([]);
    expect(
      CSS_FILES.filter((file) =>
        readFileSync(path.join(ROOT, file), "utf8").includes("plus-lighter"),
      ),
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
    expect(layeredFadingRims.map(label)).toEqual([]);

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
      "--glass-rail-blur",
      "--edge-fade-blur-outer",
      "--edge-fade-top-blur-inner",
    ]) {
      expect(reduced.get(token), token).toBe("none");
    }
    for (const token of ["--glass-edge", "--window-edge"]) {
      expect(reduced.get(token), token).toBe("var(--border-default)");
    }
    for (const token of [
      "--glass-rim-micro",
      "--glass-rim-pill",
      "--glass-rim-bar",
      "--glass-rim-smoked",
    ]) {
      expect(reduced.get(token), token).toBe("none");
    }
    for (const token of [
      "--glass-bevel-micro",
      "--glass-bevel-pill",
      "--glass-bevel-bar",
      "--glass-bevel-smoked",
    ]) {
      expect(reduced.get(token), token).toBe("var(--specular)");
    }
    expect(reduced.get("--glass-peek-bg"), "--glass-peek-bg").toBe("var(--bg-raised)");
    expect(reduced.get("--shadow-row-edge"), "--shadow-row-edge").toBe("none");
    expect(reduced.get("--on-glass-surface-4"), "--on-glass-surface-4").toBe("var(--bg-surface-4)");
    expect(reduced.get("--on-glass-text-muted-raised"), "--on-glass-text-muted-raised").toBe(
      "var(--text-muted-raised)",
    );
    expect(
      RULES.filter((r) => r.file === MATERIAL && r.context.some((c) => c.startsWith("@media"))).map(
        label,
      ),
    ).toEqual([]);

    const onGlass = RULES.find((r) => r.file === MATERIAL && r.selector === ".onGlass")?.decls;
    const onVibrancy = RULES.find(
      (r) => r.file === MATERIAL && r.selector.endsWith(".onVibrancy"),
    )?.decls;
    for (const token of [
      "--icon-well-bg",
      "--bg-card-soft",
      "--bg-surface-4",
      "--text-muted-raised",
      "--row-edge",
    ]) {
      expect(onGlass?.get(token), `.onGlass ${token}`).toBeTruthy();
      expect(onVibrancy?.get(token), `.onVibrancy ${token}`).toBe(onGlass?.get(token));
    }

    const modalWillChange = decl(
      "src/components/ui/Overlay.module.css",
      ".modal:not(.panelLayered)",
      "will-change",
    );
    expect(modalWillChange ?? "").not.toMatch(/\bopacity\b/);
    expect(
      readFileSync(path.join(ROOT, "src/components/composer/QueueBar.module.css"), "utf8"),
    ).not.toMatch(/\brgba?\(/);
  });

  it("leaves the dialog shell to Dialog: callers pick a tone and a size, and never paint or size the panel", () => {
    expect(findDialogShellOffenders(NON_TEST_SOURCES, RULES)).toEqual([]);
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
    expect(markup).toEqual(["src/components/settings/SettingsParts.tsx"]);
    const styled = RULES.filter(
      (r) => inSettings(r.file) && /(?:^|[\s,>+~(])(?:dl|dt|dd)(?![\w-])/.test(r.selector),
    );
    expect(styled.map(label)).toEqual([]);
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
    expect(readers.filter(uses("ReadingDialog"))).toEqual(readers);
    expect(readers.filter(uses("ReadingHeader"))).toEqual(readers);
    expect(readers.filter((file) => uses("Dialog")(file) || uses("DialogHeader")(file))).toEqual(
      [],
    );
  });

  it("keeps glass dialogs to the quick switcher", () => {
    const glass = Object.entries(NON_TEST_SOURCES).filter(([, source]) =>
      dialogTags(source).some((tag) => /\ssurface=(?:"glass"|\{[^}]*"glass"[^}]*\})/.test(tag)),
    );
    expect(glass.map(([file]) => file)).toEqual(["src/components/sidebar/QuickSwitcher.tsx"]);
  });

  it("neutralizes transform under prefers-reduced-motion on every floater and overlay and keeps animated overlay layers composited", () => {
    const REDUCED = "@media (prefers-reduced-motion: reduce)";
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
    ).toEqual([]);
    expect(
      missing("src/components/composer/PromptCard.module.css", [
        ".card",
        '.card[data-state="open"]',
      ]),
    ).toEqual([]);
    expect(
      missing("src/components/ui/States.module.css", [".floating", '.floating[data-state="open"]']),
    ).toEqual([]);
    expect(
      missing("src/components/ui/SearchField.module.css", [".bar", '.bar[data-state="open"]']),
    ).toEqual([]);
    expect(
      missing("src/components/thread/WorktreeSetupBanner.module.css", [
        ".banner",
        '.banner[data-state="open"]',
      ]),
    ).toEqual([]);
    expect(
      missing("src/components/timeline/Timeline.module.css", [
        ".jumpBtn",
        '.jumpBtn[data-state="open"]',
      ]),
    ).toEqual([]);
    expect(missing("src/components/ui/TooltipHost.module.css", [".tooltip"])).toEqual([]);
    expect(missing("src/components/ui/LinkPreview.module.css", [".preview"])).toEqual([]);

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
      expect(
        RULES.some((r) => r.file === file && r.decls.has("transition")),
        file,
      ).toBe(true);
    }
    expect(overlayPaintTransitions(RULES, OVERLAY_LAYERS)).toEqual([]);
    expect(
      overlayPaintTransitions(
        parseRules(
          "synthetic/overlay.css",
          `
            .popover[inert] { transition: transform var(--dur-exit) var(--ease-out), box-shadow var(--dur-exit) var(--ease-exit); }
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
    for (const r of RULES) {
      if (r.selector.includes(":hover")) {
        expect(
          r.context.some((c) => c === "@media (any-hover: hover)" || c === "@media (hover: hover)"),
          label(r),
        ).toBe(true);
      }
      expect(r.decls.has("view-transition-name"), label(r)).toBe(false);
      expect(r.selector, label(r)).not.toContain("::view-transition");
      for (const [key, value] of r.entries) {
        if (key === "transition" || key === "transition-property") {
          expect(value, label(r)).not.toMatch(/(?:^|,\s*)all(?:\s|,|$)/);
        }
        if (r.selector.includes("#root") && key.startsWith("transition")) {
          expect(value, label(r)).not.toMatch(/height/);
        }
      }
    }
    for (const r of RULES.filter((r) => r.context.some((c) => c.startsWith("@keyframes ")))) {
      for (const [property] of r.entries)
        expect(["opacity", "transform"], label(r)).toContain(property);
    }
    for (const [file, source] of Object.entries(NON_TEST_SOURCES)) {
      expect(source, file).not.toContain("startViewTransition");
    }
  });

  it("keeps coarse-pointer inputs at 16px to prevent iOS zoom and hides more overshoot skirt than rubber bands pull", () => {
    const coarse = RULES.filter(
      (r) =>
        r.file === TOKENS &&
        r.selector === ":root" &&
        r.context.some((c) => /pointer:\s*coarse/.test(c)),
    );
    expect(coarse.map((r) => r.decls.get("--text-input")).filter(Boolean)).toEqual(["16px"]);
    expect(Number.parseFloat(decl(TOKENS, ":root", "--drawer-overshoot") ?? "")).toBeGreaterThan(
      DRAWER_OVERSHOOT_LIMIT_PX,
    );
    expect(Number.parseFloat(decl(TOKENS, ":root", "--sheet-overshoot") ?? "")).toBeGreaterThan(
      SHEET_OVERSHOOT_LIMIT_PX,
    );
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
    for (const name of FIREWALL_VARS) expect(decl(TIMELINE_CSS, ".column", name), name).toBe("0px");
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
    expect(violations).toEqual([]);
  });
});

describe("spring parity and compositor guardrails", () => {
  it("bans non-0s box-shadow transitions across all CSS modules regardless of token order", () => {
    expect(findBoxShadowTransitionOffenders(RULES)).toEqual([]);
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
    ).toEqual([]);

    expect(findInheritedSheenTransitionOffenders(RULES)).toEqual([]);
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
    ).toEqual([]);
  });

  it("bans margin and width layout animations in src/lib/shell/paneGlide.ts regardless of key order", () => {
    const paneGlide = NON_TEST_SOURCES["src/lib/shell/paneGlide.ts"];
    expect(paneGlide).toBeTruthy();
    expect(findPaneGlideLayoutOffenders(paneGlide)).toEqual([]);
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
    expect(findUniversalHiddenDescendantOffenders(RULES)).toEqual([]);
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
    expect(queueZoneZ).toEqual([".zone:0"]);
    expect(decl("src/components/composer/Composer.module.css", ".card", "z-index")).toBe(
      "var(--z-raised)",
    );
  });

  it("bans ease-in curves on dialog and overlay exits and exit curves on spatial transform exits", () => {
    expect(findOverlayExitCurveOffenders(RULES, OVERLAY_LAYERS)).toEqual([]);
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
