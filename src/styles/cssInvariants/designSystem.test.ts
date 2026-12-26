import { describe, expect, it } from "vitest";
import {
  BACKDROP_FILTER_OWNER_ALLOWLIST,
  GLASS_WITHOUT_ON_GLASS_ALLOWLIST,
  INLINE_PROSE_RING_ALLOWLIST,
  NON_TOKEN_FONT_SIZE_ALLOWLIST,
  RADIUS_FULL_BADGE_ALLOWLIST,
  RAW_CUBIC_BEZIER_ALLOWLIST,
  SHEEN_GRADIENT_ALLOWLIST,
  STATIC_DOT_ALLOWLIST,
  UNLAYERED_UI_FILES_ALLOWLIST,
} from "./allowlists";
import {
  CSS_SOURCES,
  HIGH_CONTRAST,
  MATERIAL,
  NON_TEST_SOURCES,
  REDUCED_TRANSPARENCY,
  RULES,
  TOKENS,
  collectMaterialDecls,
  decl,
  findUngatedHoverOffenders,
  hasPseudoElement,
  label,
  parseRules,
  parseSelectors,
  ruleKey,
  selectorCompounds,
  splitSelectorList,
  splitTopLevel,
  splitTopLevelTokens,
  stripCssComments,
  subjectClasses,
  subjectCompound,
  walkSelector,
  type Rule,
  type SelectorNode,
  type SelectorPartNode,
} from "./parse";

interface SelectedRailTarget {
  readonly file: string;
  readonly base: string;
  readonly active: string;
  readonly dockedRadius?: {
    readonly selector: string;
    readonly variable: string;
  };
}

const SELECTED_RAIL_TARGETS: readonly SelectedRailTarget[] = [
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
  {
    file: "src/components/rightSidebar/RightSidebar.module.css",
    base: ".navRow",
    active: ".navRowActive",
    dockedRadius: {
      selector: ".docked",
      variable: "--right-sidebar-row-radius",
    },
  },
];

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
  "--surface-muted-ink",
  "--text-placeholder",
  "--row-edge",
] as const;

const HUE_SYMMETRY_HUES = ["accent", "success", "warn", "danger"] as const;
const HUE_SYMMETRY_SLOTS = [
  "",
  "-soft",
  "-soft-hover",
  "-soft-active",
  "-border",
  "-tint",
] as const;
const HUE_SYMMETRY_TOKENS = new Set(
  HUE_SYMMETRY_HUES.flatMap((hue) => HUE_SYMMETRY_SLOTS.map((slot) => `--${hue}${slot}`)),
);

const ON_GLASS_ONLY_TOKENS = new Set([
  "--button-radius",
  "--button-corner",
  "--swap-blur",
  "--swap-blur-rest",
]);

const STATIC_DOT_EXEMPT_FILES = new Set([
  "src/components/ui/StatusDot.module.css",
  "src/components/ui/LiveDot.module.css",
]);

const LITERAL_COLOR_EXEMPT_FILES = new Set([TOKENS, MATERIAL, "src/styles/base.css"]);

const SYNTAX_PALETTE_FILE = "src/components/timeline/CodeBlock.module.css";
const SYNTAX_PALETTE_SELECTORS = new Set([
  ".keyword",
  ".string",
  ".constant",
  ".type",
  ".function",
]);

const MASK_PROPERTIES = new Set(["mask", "-webkit-mask", "mask-image", "-webkit-mask-image"]);
const LITERAL_COLOR_RE =
  /(?:^|[^&\w-])#[0-9a-f]{3,8}\b|(?<![\w-])(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/i;

const BORDER_RADIUS_PROP_RE =
  /^border-(?:(?:top|bottom)-(?:left|right)-|(?:start|end)-(?:start|end)-)?radius$/;
const LITERAL_LENGTH_RE =
  /(?:^|[^\w-])(?:\d+(?:\.\d+)?|\.\d+)(?:px|r?em|ch|ex|lh|r?ic|cap|v[wh]|vmin|vmax|sv[wh]|dv[wh]|lv[wh]|c[qw][whib]|pt|pc|cm|mm|in|q)\b/i;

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
  "src/components/timeline/TimelineSearchBar.module.css": new Set([".bar"]),
  "src/components/ui/TooltipHost.module.css": new Set([".positioner", ".tooltip"]),
  "src/components/ui/LinkPreview.module.css": new Set([".preview"]),
  "src/components/thread/WorktreeSetupBanner.module.css": new Set([".banner"]),
};

function findSelectedRailRowOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const filesPresent = new Set(rules.map((r) => r.file));
  for (const { file, base, active, dockedRadius } of SELECTED_RAIL_TARGETS) {
    if (!filesPresent.has(file)) continue;
    const fileRules = rules.filter((r) => r.file === file);
    const hasMedia = (r: Rule) => r.context.some((c) => c.startsWith("@media"));
    const baseRadius = fileRules
      .filter((r) => !hasMedia(r) && splitSelectorList(r.selector).includes(base))
      .map((r) => r.decls.get("border-radius"))
      .filter((v): v is string => v !== undefined)
      .at(-1);
    if (dockedRadius) {
      const expectedRef = `var(${dockedRadius.variable})`;
      if (baseRadius !== expectedRef) {
        offenders.push(`${file} ${base} border-radius=${baseRadius ?? "missing"}`);
      }
      const dockedVar = fileRules
        .filter(
          (r) => !hasMedia(r) && splitSelectorList(r.selector).includes(dockedRadius.selector),
        )
        .map((r) => r.decls.get(dockedRadius.variable))
        .filter((v): v is string => v !== undefined)
        .at(-1);
      if (dockedVar !== "var(--radius-md)") {
        offenders.push(
          `${file} ${dockedRadius.selector} ${dockedRadius.variable}=${dockedVar ?? "missing"}`,
        );
      }
    } else if (baseRadius !== "var(--radius-md)") {
      offenders.push(`${file} ${base} border-radius=${baseRadius ?? "missing"}`);
    }
    const activeBg = fileRules
      .filter((r) => !hasMedia(r) && splitSelectorList(r.selector).includes(active))
      .map((r) => r.decls.get("background"))
      .filter((v): v is string => v !== undefined)
      .at(-1);
    if (activeBg !== "var(--bg-active)") {
      offenders.push(`${file} ${active} background=${activeBg ?? "missing"}`);
    }
    for (const r of fileRules) {
      const targetsActive = parseSelectors(r.selector).some((sel) =>
        subjectClasses(sel).includes(active),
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
      (r) => !hasMedia(r) && splitSelectorList(r.selector).includes(dimSelector),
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
      parseSelectors(rule.selector).some((sel) => subjectClasses(sel).includes(".railRowActive")),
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

function findMaterialParityOffenders(rules: readonly Rule[]): string[] {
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

function findAmoledSpecificityParityOffenders(rules: readonly Rule[]): string[] {
  const COMBINED_CONTRAST_REDUCED =
    "@media (prefers-contrast: more) and (prefers-reduced-transparency: reduce)";
  const collectDecls = (selector: string, media?: string) =>
    new Map(
      rules
        .filter(
          (r) =>
            r.file === TOKENS &&
            r.selector === selector &&
            (media ? r.context.includes(media) : r.context.length === 0),
        )
        .flatMap((r) => r.entries),
    );

  const rootReduced = collectDecls(":root", REDUCED_TRANSPARENCY);
  const rootContrast = collectDecls(":root", HIGH_CONTRAST);
  const rootCombined = collectDecls(":root", COMBINED_CONTRAST_REDUCED);
  const amoledBase = collectDecls(':root[data-surface="amoled"]');
  const amoledReduced = collectDecls(':root[data-surface="amoled"]', REDUCED_TRANSPARENCY);
  const amoledContrast = collectDecls(':root[data-surface="amoled"]', HIGH_CONTRAST);
  const amoledCombined = collectDecls(':root[data-surface="amoled"]', COMBINED_CONTRAST_REDUCED);

  const offenders: string[] = [];
  for (const [token, baseVal] of amoledBase) {
    if (!token.startsWith("--")) continue;
    if (rootReduced.has(token) && !amoledReduced.has(token)) {
      offenders.push(`${token}: missing ${REDUCED_TRANSPARENCY} override on amoled`);
    }
    if (rootContrast.has(token)) {
      const hiVal = amoledContrast.get(token);
      const varRef = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(baseVal)?.[1];
      const delegatedToSteppedVar = varRef !== undefined && amoledContrast.has(varRef);
      if (!delegatedToSteppedVar && (!hiVal || hiVal === baseVal)) {
        offenders.push(`${token}: missing stepped-up ${HIGH_CONTRAST} override on amoled`);
      }
    }
    if (rootCombined.has(token) && !amoledCombined.has(token)) {
      offenders.push(`${token}: missing ${COMBINED_CONTRAST_REDUCED} override on amoled`);
    }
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
    const key = ruleKey(r);
    if (allowlist.has(key)) used.add(key);
    else offenders.push(label(r));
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
        splitSelectorList(r.selector).every((part) => SYNTAX_PALETTE_SELECTORS.has(part))
      ) {
        continue;
      }
      let scrubbed = value;
      if (MASK_PROPERTIES.has(property)) {
        scrubbed = scrubbed
          .replace(/#000(?:000)?\b/gi, "")
          .replace(/\brgba?\(\s*0(?:\s*,\s*0\s*,\s*0\s*,|\s+0\s+0\s*\/)\s*[\d.%]+\s*\)/gi, "");
      }
      if (SHEEN_GRADIENT_ALLOWLIST.has(ruleKey(r))) {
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

function isAriaDisabledAttr(part: SelectorPartNode): boolean {
  return (
    part.type === "attribute" &&
    part.attribute?.toLowerCase() === "aria-disabled" &&
    part.value === "true"
  );
}

function selectorHasAriaDisabled(selectorNode: SelectorNode): boolean {
  let found = false;
  walkSelector(selectorNode, (part) => {
    if (!found && isAriaDisabledAttr(part)) found = true;
  });
  return found;
}

function isSinglePseudo(selectorNode: SelectorNode, pseudoValue: string): boolean {
  const meaningful = selectorNode.nodes.filter((n) => n.type !== "comment");
  const [only] = meaningful;
  return (
    meaningful.length === 1 && only?.type === "pseudo" && only.value?.toLowerCase() === pseudoValue
  );
}

function isSingleAriaDisabled(selectorNode: SelectorNode): boolean {
  const meaningful = selectorNode.nodes.filter((n) => n.type !== "comment");
  const [only] = meaningful;
  return meaningful.length === 1 && only !== undefined && isAriaDisabledAttr(only);
}

function hasUnpairedDisabled(selectorNode: SelectorNode): boolean {
  let unpaired = false;
  const checkContainer = (
    container: SelectorNode,
    enclosingPseudos: readonly {
      pseudo: SelectorPartNode;
      compound: readonly SelectorPartNode[];
    }[],
  ) => {
    for (const compound of selectorCompounds(container)) {
      for (const part of compound) {
        if (unpaired) return;
        if (part.type !== "pseudo") continue;
        const name = part.value?.toLowerCase() ?? "";
        if (name === ":disabled") {
          const paired = enclosingPseudos.some(({ pseudo, compound: outerCompound }) => {
            const fn = pseudo.value?.toLowerCase() ?? "";
            if (fn !== ":is" && fn !== ":not" && fn !== ":where") return false;
            const innerSelectors = pseudo.nodes ?? [];
            if (innerSelectors.some(selectorHasAriaDisabled)) return true;
            const [singleInner] = innerSelectors;
            if (
              fn === ":not" &&
              innerSelectors.length === 1 &&
              singleInner &&
              isSinglePseudo(singleInner, ":disabled")
            ) {
              return outerCompound.some((sibling) => {
                const siblingInner = sibling.nodes?.[0];
                return (
                  sibling.type === "pseudo" &&
                  sibling.value?.toLowerCase() === ":not" &&
                  (sibling.nodes?.length ?? 0) === 1 &&
                  siblingInner !== undefined &&
                  isSingleAriaDisabled(siblingInner)
                );
              });
            }
            return false;
          });
          if (!paired) unpaired = true;
          continue;
        }
        const nextEnclosing = [...enclosingPseudos, { pseudo: part, compound }];
        for (const inner of part.nodes ?? []) {
          checkContainer(inner, nextEnclosing);
        }
      }
    }
  };
  checkContainer(selectorNode, []);
  return unpaired;
}

function findUnpairedDisabledOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    for (const sel of parseSelectors(r.selector)) {
      if (!hasUnpairedDisabled(sel)) continue;
      const part = sel.toString().trim().replace(/\s+/g, " ");
      offenders.push(`${r.file}:${r.line} ${part}`);
    }
  }
  return offenders;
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
      const lastEntry = r.entries.at(-1);
      const value = lastEntry ? Number(lastEntry[1]) : Number.NaN;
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
      const key = `${ruleKey(r)} ${property}`;
      if (allowlist.has(key)) used.add(key);
      else offenders.push(`${label(r)} ${property}: ${value}`);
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
      const key = ruleKey(r);
      if (allowlist.has(key)) used.add(key);
      else offenders.push(`${label(r)} font-size: ${value}`);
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
  reservedTokens: ReadonlySet<string> = new Set(),
): string[] {
  const rootTokens = new Set<string>();
  for (const r of rules) {
    if (r.file !== TOKENS || r.selector !== ":root") continue;
    for (const [property] of r.entries) {
      if (property.startsWith("--")) rootTokens.add(property);
    }
  }
  const referenced = new Set<string>(reservedTokens);
  for (const [file, raw] of Object.entries(sourcesByFile)) {
    const content = file.endsWith(".css") ? stripCssComments(file, raw) : raw;
    for (const match of content.matchAll(/var\(\s*(--[\w-]+)(?=[\s,)])|["'`](--[\w-]+)["'`]/g)) {
      const token = match[1] ?? match[2];
      if (token) referenced.add(token);
    }
  }
  return [...rootTokens]
    .filter((token) => !referenced.has(token))
    .sort((a, b) => a.localeCompare(b));
}

function findGlassSurfaceBlurOffenders(
  rules: readonly Rule[],
  backdropOwners: ReadonlySet<string> = BACKDROP_FILTER_OWNER_ALLOWLIST,
): string[] {
  const offenders: string[] = [];
  const glassFiles = new Set<string>(backdropOwners);
  for (const r of rules) {
    const composesGlass = r.entries.some(
      ([prop, val]) => prop === "composes" && /\bglass(?:Pill|Smoked|Bar|Micro)\b/.test(val),
    );
    const hasBackdrop = r.entries.some(
      ([prop, val]) =>
        (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter") &&
        val.toLowerCase() !== "none",
    );
    if (composesGlass || hasBackdrop) glassFiles.add(r.file);
  }
  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/design/")) continue;
    for (const [property, value] of r.entries) {
      if (property !== "filter") continue;
      if (/\bblur\(/i.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      } else if (glassFiles.has(r.file) && /var\(\s*--swap-blur\b/.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
}

function findBrightnessFilterOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css")) continue;
    for (const [property, value] of r.entries) {
      if (property === "filter" && /\bbrightness\(/i.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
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
      if (property !== "font-weight" || value !== "600") continue;
      if (r.decls.get("font-size") === "var(--text-sm)") {
        offenders.push(`${label(r)} font-weight: 600 with --text-sm`);
      }
      if (r.file === "src/components/ui/Button.module.css") {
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

function selectorHasPseudo(selector: string, pseudo: string): boolean {
  return parseSelectors(selector).some((sel) => {
    let matched = false;
    walkSelector(sel, (part) => {
      if (!matched && part.type === "pseudo" && part.value?.toLowerCase() === pseudo) {
        matched = true;
      }
    });
    return matched;
  });
}

function findHoverLayoutShiftOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!selectorHasPseudo(r.selector, ":hover")) continue;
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
          splitSelectorList(r.selector).includes(target.selector),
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
    const classes = new Set(parseSelectors(r.selector).flatMap((sel) => subjectClasses(sel)));
    const sameContextMatches = rules.filter(
      (other) =>
        other.file === r.file &&
        other.context.join(" | ") === contextKey &&
        other.decls.has("position") &&
        parseSelectors(other.selector).some((sel) =>
          subjectClasses(sel).some((cls) => classes.has(cls)),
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

function findCopyRailRegressionOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file === "src/components/ui/CopyButton.module.css") {
      if (r.decls.get("color") === "transparent") {
        offenders.push(`${label(r)} color: transparent`);
      }
      if (r.decls.get("position") === "absolute") {
        offenders.push(`${label(r)} position: absolute`);
      }
      continue;
    }
    if (r.file === "src/components/rightSidebar/RightSidebar.module.css") {
      const classes = parseSelectors(r.selector).flatMap((sel) => subjectClasses(sel));
      if (r.selector.includes(".metaRow")) {
        for (const prop of ["mask-image", "-webkit-mask-image"]) {
          if (r.decls.has(prop)) {
            offenders.push(`${label(r)} ${prop}: ${r.decls.get(prop)}`);
          }
        }
      }
      if (classes.includes(".behind") && r.decls.get("opacity") === "0") {
        offenders.push(`${label(r)} opacity: 0`);
      }
      if (
        classes.some((cls) => cls === ".copyBtn" || cls === ".pathActions" || cls === ".revealBtn")
      ) {
        if (r.decls.get("position") === "absolute") {
          offenders.push(`${label(r)} position: absolute`);
        }
        if (r.decls.get("color") === "transparent") {
          offenders.push(`${label(r)} color: transparent`);
        }
      }
    }
  }
  return offenders;
}

const isFillProperty = (property: string) =>
  property === "background" || property === "background-color" || property.endsWith("-bg");

function findPillDriftOffenders(
  rules: readonly Rule[],
  badgeAllowlist: ReadonlySet<string>,
): {
  accentMixOffenders: string[];
  badgeOffenders: string[];
  staleBadges: string[];
} {
  const accentMixOffenders: string[] = [];
  const badgeOffenders: string[] = [];
  const usedBadges = new Set<string>();
  const ACCENT_MIX_RE = /color-mix\(\s*in\s+srgb\s*,\s*var\(--accent\)/i;

  for (const r of rules) {
    if (r.file !== TOKENS) {
      for (const [property, value] of r.entries) {
        if (isFillProperty(property) && ACCENT_MIX_RE.test(value)) {
          accentMixOffenders.push(`${label(r)} ${property}: ${value}`);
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

    const key = ruleKey(r);
    if (badgeAllowlist.has(key)) usedBadges.add(key);
    else badgeOffenders.push(label(r));
  }

  return {
    accentMixOffenders,
    badgeOffenders,
    staleBadges: [...badgeAllowlist].filter((entry) => !usedBadges.has(entry)),
  };
}

function isInteractiveButtonSelector(selector: string): boolean {
  return parseSelectors(selector).some((sel) => {
    let matched = false;
    walkSelector(sel, (part) => {
      if (matched) return;
      if (part.type === "tag" && part.value?.toLowerCase() === "button") {
        matched = true;
      } else if (
        part.type === "pseudo" &&
        (part.value?.toLowerCase() === ":hover" || part.value?.toLowerCase() === ":active")
      ) {
        matched = true;
      } else if (
        part.type === "attribute" &&
        (part.attribute?.toLowerCase() === "aria-expanded" ||
          part.attribute?.toLowerCase() === "aria-pressed") &&
        part.value === "true"
      ) {
        matched = true;
      }
    });
    return matched;
  });
}

function findTintedButtonColorMixOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const MIX_RE = /color-mix\(\s*in\s+srgb\s*,\s*var\(--(?:accent|warn)\)/i;
  const BUTTON_TONE_PROP_RE = /^(?:background(?:-color)?|border(?:-color)?)$/;

  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/ui/")) continue;
    if (!isInteractiveButtonSelector(r.selector)) continue;
    for (const [property, value] of r.entries) {
      if (BUTTON_TONE_PROP_RE.test(property) && MIX_RE.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
}

function findSignalMixBgOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const SIGNAL_MIX_RE = /color-mix\(\s*in\s+srgb\s*,\s*var\(--(?:warn|danger)\)/i;

  for (const r of rules) {
    if (r.file === TOKENS) continue;
    for (const [property, value] of r.entries) {
      if (isFillProperty(property) && SIGNAL_MIX_RE.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }

  return offenders;
}

function findNonTokenColorMixOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file === TOKENS) continue;
    for (const [property, value] of r.entries) {
      if (/\bcolor-mix\(/i.test(value)) {
        offenders.push(`${label(r)} ${property}: ${value}`);
      }
    }
  }
  return offenders;
}

const GAP_PROP_RE = /^(?:row-|column-)?gap$/;
const DISALLOWED_GAP_LITERAL_RE = /^(?:2|3|5|6|7|9|10)px$/;

function findRawGapLiteralOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file === TOKENS || r.file.startsWith("src/components/design/")) continue;
    for (const [property, value] of r.entries) {
      if (!GAP_PROP_RE.test(property)) continue;
      for (const token of splitTopLevelTokens(value)) {
        if (DISALLOWED_GAP_LITERAL_RE.test(token)) {
          offenders.push(`${label(r)} ${property}: ${value}`);
          break;
        }
      }
    }
  }
  return offenders;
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
    const key = ruleKey(r);
    if (allowlist.has(key)) used.add(key);
    else offenders.push(label(r));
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
    const targetsAncestor = parseSelectors(r.selector).some((sel) => {
      const subject = subjectCompound(sel);
      if (hasPseudoElement(subject)) return false;
      return subjectClasses(sel).some((cls) => ancestors.has(cls));
    });
    if (targetsAncestor) offenders.push(`${label(r)} will-change: ${wc}`);
  }
  return offenders;
}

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
    const key = ruleKey(r);
    if (allowlist.has(key)) used.add(key);
    else offenders.push(label(r));
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findRawBorderColorMixOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const BORDER_PROP_RE =
    /^(?:border(?:-(?:(?:top|right|bottom|left)|(?:inline|block)(?:-(?:start|end))?)(?:-color)?|-color)?|outline(?:-color)?)$/;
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
        "src/components/rightSidebar/RightSidebar.module.css",
        `
          .docked { --right-sidebar-row-radius: var(--radius-lg); }
          .navRow { border-radius: var(--radius-sm); }
          .navRowActive { background: var(--bg-control); box-shadow: var(--specular); }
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
      "src/components/sidebar/ThreadList.module.css:3 .rowWrapActive background: var(--bg-control)",
      "src/components/sidebar/ThreadList.module.css:3 .rowWrapActive box-shadow: var(--specular)",
      'src/components/sidebar/ThreadList.module.css :root[data-window-active="false"] .rowWrapActive missing inactive-window dimming',
      "src/components/rightSidebar/RightSidebar.module.css .navRow border-radius=var(--radius-sm)",
      "src/components/rightSidebar/RightSidebar.module.css .docked --right-sidebar-row-radius=var(--radius-lg)",
      "src/components/rightSidebar/RightSidebar.module.css .navRowActive background=var(--bg-control)",
      "src/components/rightSidebar/RightSidebar.module.css:4 .navRowActive background: var(--bg-control)",
      "src/components/rightSidebar/RightSidebar.module.css:4 .navRowActive box-shadow: var(--specular)",
      'src/components/rightSidebar/RightSidebar.module.css :root[data-window-active="false"] .navRowActive missing inactive-window dimming',
      "src/components/terminals/TerminalDialog.module.css:1 .railRowActive background: var(--bg-control)",
      "src/components/terminals/TerminalDialog.module.css:1 .railRowActive box-shadow: var(--specular)",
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
          MATERIAL,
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
                --surface-muted-ink: var(--on-glass-text-muted);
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
                --surface-muted-ink: var(--on-glass-text-muted);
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
          MATERIAL,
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
                --surface-muted-ink: var(--on-glass-text-muted);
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
      "Remove stale entries from GLASS_WITHOUT_ON_GLASS_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
    ).toEqual(["synthetic/panel.module.css:2 .bad"]);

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
      "synthetic/colors.module.css:2 .a color: #eef0f5",
      "synthetic/colors.module.css:3 .b background: rgba(255, 255, 255, 0.08)",
      "synthetic/colors.module.css:4 .c border-color: hsl(210 10% 30%)",
      "synthetic/colors.module.css:6 .e mask-image: linear-gradient(to left, transparent, #fff)",
      "synthetic/colors.module.css:7 .f color: oklch(0.7 0.1 240)",
      "synthetic/colors.module.css:8 .g color: oklab(0.7 -0.05 -0.1)",
      "synthetic/colors.module.css:9 .h color: lab(70% 10 -20)",
      "synthetic/colors.module.css:10 .i color: lch(70% 25 240)",
      "synthetic/colors.module.css:11 .j color: hwb(210 10% 20%)",
      "synthetic/colors.module.css:12 .k color: color(display-p3 0.2 0.4 0.8)",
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
      "synthetic/radius.module.css:2 .badPx border-radius: 8px",
      "synthetic/radius.module.css:3 .badMulti border-radius: 0 6px 6px 0",
      "synthetic/radius.module.css:4 .badRem border-radius: 0.5rem",
      "synthetic/radius.module.css:5 .badPct border-radius: 50%",
      "synthetic/radius.module.css:6 .badLonghand border-top-left-radius: 4px",
      "synthetic/radius.module.css:7 .badCalc border-radius: calc(4px + 4px)",
      "synthetic/radius.module.css:8 .badFallback border-radius: var(--radius-md, 8px)",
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
      "Remove stale files from UNLAYERED_UI_FILES_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
    ).toEqual(["src/components/ui/NewPrimitive.module.css:3 .leaked"]);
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
      "synthetic/hover.module.css:2 .bare:hover",
      "synthetic/hover.module.css:3 .strict:hover",
      "synthetic/hover.module.css:4 .orBranch:hover",
    ]);
  });

  it('pairs :disabled with [aria-disabled="true"] across all non-design CSS modules', () => {
    expect(
      findUnpairedDisabledOffenders(RULES),
      'Pair :disabled with [aria-disabled="true"] (e.g. :is(:disabled, [aria-disabled="true"]) or :not(:disabled, [aria-disabled="true"])) so BaseButton/Button disabled tooltips style identically',
    ).toEqual([]);
    expect(
      findUnpairedDisabledOffenders([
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
        ...parseRules("src/components/design/Demo.module.css", `.demo:disabled { opacity: 0.5; }`),
      ]),
    ).toEqual([
      "src/components/ui/Button.module.css:3 .bad:disabled",
      "src/components/ui/Button.module.css:4 .badActive:active:not(:disabled)",
      "src/components/ui/Button.module.css:5 .sneaky:disabled",
      "src/components/feature/Panel.module.css:2 .featureBtn:disabled",
      'src/components/feature/Panel.module.css:3 .splitCompound:not(:disabled) .child:not([aria-disabled="true"])',
    ]);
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
    ).toEqual(["synthetic/type.module.css:2 .bad"]);

    expect(
      findFontWeightOffenders(RULES),
      "Never use font-weight: 600 with --text-sm or in src/components/ui/Button.module.css (use 500); allowed font-weight values are enforced by .stylelintrc.json",
    ).toEqual([]);
    expect(
      findFontWeightOffenders([
        ...parseRules(
          "synthetic/weights.module.css",
          `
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
      "synthetic/weights.module.css:2 .smallBold font-weight: 600 with --text-sm",
      "src/components/ui/Button.module.css:1 .button font-weight: 600 in Button.module.css",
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
      "synthetic/pill.module.css:2 .badFull border-radius: var(--radius-full); corner-shape: var(--corner-shape, round)",
      "synthetic/pill.module.css:3 .badXl border-radius: var(--radius-xl); corner-shape: superellipse(1.55)",
      "synthetic/pill.module.css:4 .badXlMin border-radius: var(--radius-xl); corner-shape: var(--corner-shape, round)",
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
      "synthetic/hoverShift.module.css:3 .row:hover .tag margin-right: 22px",
      "synthetic/hoverShift.module.css:4 .row:hover .label padding-right: 52px",
      "synthetic/hoverShift.module.css:5 .row:hover .main width: 120px",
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
      ]),
    ).toEqual([
      "src/components/sidebar/ThreadList.module.css .folderWrap .rowAction position=relative",
      "synthetic/hoverHidden.module.css:3 .inFlowBtn missing pointer-events: none",
      "synthetic/hoverHidden.module.css:3 .inFlowBtn missing position: absolute overlay",
      "synthetic/hoverHidden.module.css:6 .noAbsBtn missing position: absolute overlay",
      "src/components/sidebar/ThreadList.module.css:5 .folderWrap .rowAction non-absolute hover-hidden action (relative)",
    ]);

    expect(
      findCopyRailRegressionOffenders(RULES),
      "Keep CopyButton and RightSidebar metadata rail actions permanently in-flow without transparent hover-reveal overlays, .metaRow mask-image clipping, or opacity: 0 hiding of .behind",
    ).toEqual([]);
    expect(
      findCopyRailRegressionOffenders([
        ...parseRules(
          "src/components/ui/CopyButton.module.css",
          `
            @media (any-hover: hover) {
              button.overlayBtn { position: absolute; color: transparent; }
            }
          `,
        ),
        ...parseRules(
          "src/components/rightSidebar/RightSidebar.module.css",
          `
            @media (any-hover: hover) {
              .metaRow:hover .behind { opacity: 0; }
              .metaRow:hover .metaValWrap { -webkit-mask-image: linear-gradient(to left, transparent 22px, #000 50px); mask-image: linear-gradient(to left, transparent 22px, #000 50px); }
              .metaRow > .copyBtn { position: absolute; }
              .pathActions { position: absolute; color: transparent; }
            }
          `,
        ),
      ]),
    ).toEqual([
      "src/components/ui/CopyButton.module.css:3 button.overlayBtn color: transparent",
      "src/components/ui/CopyButton.module.css:3 button.overlayBtn position: absolute",
      "src/components/rightSidebar/RightSidebar.module.css:3 .metaRow:hover .behind opacity: 0",
      "src/components/rightSidebar/RightSidebar.module.css:4 .metaRow:hover .metaValWrap mask-image: linear-gradient(to left, transparent 22px, #000 50px)",
      "src/components/rightSidebar/RightSidebar.module.css:4 .metaRow:hover .metaValWrap -webkit-mask-image: linear-gradient(to left, transparent 22px, #000 50px)",
      "src/components/rightSidebar/RightSidebar.module.css:5 .metaRow > .copyBtn position: absolute",
      "src/components/rightSidebar/RightSidebar.module.css:6 .pathActions position: absolute",
      "src/components/rightSidebar/RightSidebar.module.css:6 .pathActions color: transparent",
    ]);
  });

  it("routes inline pills through Pill.module.css and bans ad-hoc soft accent color-mix pill fills", () => {
    const pillDrift = findPillDriftOffenders(RULES, RADIUS_FULL_BADGE_ALLOWLIST);
    expect(
      pillDrift.accentMixOffenders,
      "Use --accent-soft / --accent-soft-hover / --accent-soft-active from src/styles/tokens.css (or Pill in src/components/ui/Pill.tsx) instead of ad-hoc color-mix(in srgb, var(--accent) ...)",
    ).toEqual([]);
    expect(
      pillDrift.badgeOffenders,
      "Use Pill (src/components/ui/Pill.tsx / src/components/ui/Pill.module.css) instead of ad-hoc --radius-full inline pills/badges",
    ).toEqual([]);
    expect(
      pillDrift.staleBadges,
      "Remove stale entries from RADIUS_FULL_BADGE_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
    expect(findPillDriftOffenders(synthetic, new Set())).toEqual({
      accentMixOffenders: [
        "synthetic/badges.module.css:2 .adHocBadge background: color-mix(in srgb, var(--accent) 12%, transparent)",
        "synthetic/badges.module.css:4 .adHocCallout --callout-bg: color-mix(in srgb, var(--accent) 12%, transparent)",
      ],
      badgeOffenders: [
        "synthetic/badges.module.css:2 .adHocBadge",
        "synthetic/badges.module.css:3 .adHocCount",
      ],
      staleBadges: [],
    });
  });

  it("bans ad-hoc color-mix() outside tokens.css and raw 2/6/10px or odd gap literals", () => {
    expect(
      findNonTokenColorMixOffenders(RULES),
      "Define named color-mix() tokens in src/styles/tokens.css instead of writing ad-hoc color-mix() in component stylesheets",
    ).toEqual([]);
    expect(
      findNonTokenColorMixOffenders([
        ...parseRules(
          "synthetic/mix.module.css",
          `
            .card { background: color-mix(in srgb, var(--bg-control) 40%, transparent); }
            .ink { color: color-mix(in srgb, var(--text-muted) 80%, transparent); }
            .ok { background: var(--bg-card-soft); }
          `,
        ),
        ...parseRules(
          TOKENS,
          `:root { --ok-token: color-mix(in srgb, var(--accent) 14%, transparent); }`,
        ),
      ]),
    ).toEqual([
      "synthetic/mix.module.css:2 .card background: color-mix(in srgb, var(--bg-control) 40%, transparent)",
      "synthetic/mix.module.css:3 .ink color: color-mix(in srgb, var(--text-muted) 80%, transparent)",
    ]);

    expect(
      findRawGapLiteralOffenders(RULES),
      "Route 2px, 6px, and 10px layout gaps through --gap-list, --gap-inline, and --gap-row and avoid odd 3/5/7/9px gap literals",
    ).toEqual([]);
    expect(
      findRawGapLiteralOffenders([
        ...parseRules(
          "synthetic/gaps.module.css",
          `
            .a { gap: 2px; }
            .b { row-gap: 6px; }
            .c { column-gap: 10px; }
            .d { gap: 3px var(--space-2); }
            .ok { gap: var(--gap-list) var(--gap-inline); }
            .okGrid { gap: var(--space-2); }
          `,
        ),
        ...parseRules("src/components/design/Demo.module.css", `.demo { gap: 6px; }`),
      ]),
    ).toEqual([
      "synthetic/gaps.module.css:2 .a gap: 2px",
      "synthetic/gaps.module.css:3 .b row-gap: 6px",
      "synthetic/gaps.module.css:4 .c column-gap: 10px",
      "synthetic/gaps.module.css:5 .d gap: 3px var(--space-2)",
    ]);
  });

  it("routes static status dots through StatusDot and bans ad-hoc warn/danger callout or diagnostic color-mix fills", () => {
    const staticDots = findStaticStatusDotOffenders(RULES, STATIC_DOT_ALLOWLIST);
    expect(
      staticDots.offenders,
      "Use StatusDot from src/components/ui/StatusDot.tsx (or LiveDot from src/components/ui/LiveDot.tsx for animated dots) instead of custom small circular status dots",
    ).toEqual([]);
    expect(
      staticDots.stale,
      "Remove stale entries from STATIC_DOT_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
      offenders: ["synthetic/dots.module.css:2 .dot", "synthetic/dots.module.css:3 .notice"],
      stale: [],
    });

    expect(
      findSignalMixBgOffenders(RULES),
      "Use Callout or DiagnosticBlock (src/components/ui/Callout.tsx) or --warn-soft / --danger-soft tokens from src/styles/tokens.css instead of ad-hoc warn/danger color-mix backgrounds",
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
      "src/components/composer/CustomPicker.module.css:2 button.active border-color: color-mix(in srgb, var(--accent) 34%, transparent)",
      "src/components/composer/CustomPicker.module.css:4 .trigger:hover background: color-mix(in srgb, var(--warn) 22%, transparent)",
      "src/components/composer/CustomPicker.module.css:6 .trigger:active border-color: color-mix(in srgb, var(--warn) 45%, transparent)",
      'src/components/composer/CustomPicker.module.css:7 .trigger[aria-expanded="true"] background: color-mix(in srgb, var(--accent) 20%, transparent)',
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
      ),
    ).toEqual([
      "synthetic/callout.module.css:2 .diagnostic background: color-mix(in srgb, var(--danger) 7%, var(--bg-surface))",
      "synthetic/callout.module.css:3 .banner background-color: color-mix(in srgb, var(--warn) 10%, transparent)",
      "synthetic/callout.module.css:4 .warnToken --callout-bg: color-mix(in srgb, var(--warn) 12%, transparent)",
      "synthetic/callout.module.css:5 .dangerToken --callout-bg: color-mix(in srgb, var(--danger) 12%, transparent)",
    ]);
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
      "src/components/ui/Overlay.module.css:3 .panel will-change: opacity",
      "src/components/ui/Overlay.module.css:4 .modal:not(.panelLayered) will-change: opacity",
      "src/components/ui/Overlay.module.css:5 .modal will-change: transform, opacity",
      "src/components/ui/Overlay.module.css:6 .popover will-change: opacity",
      "src/components/ui/ImageLightbox.module.css:2 .overlay will-change: opacity",
      "src/components/ui/ImageLightbox.module.css:3 .actions will-change: opacity",
      "src/components/ui/SplitDialog.module.css:3 .window will-change: opacity",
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
      "synthetic/border.module.css:2 .card border: 1px solid color-mix(in srgb, var(--border-default) 32%, transparent)",
      "synthetic/border.module.css:3 .pending outline: 1px solid color-mix(in srgb, var(--accent) 30%, transparent)",
    ]);

    const thinRings = findThinFocusRingOffenders(RULES, INLINE_PROSE_RING_ALLOWLIST);
    expect(
      thinRings.offenders,
      "Use outline: 2px solid var(--ring) for control focus rings; 1.5px solid var(--ring) is reserved for inline prose links",
    ).toEqual([]);
    expect(
      thinRings.stale,
      "Remove stale entries from INLINE_PROSE_RING_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
      offenders: ["synthetic/focus.module.css:2 .card:focus-visible"],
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
      "Remove stale files from BACKDROP_FILTER_OWNER_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
      offenders: ["src/components/feature/AdHocGlass.module.css:2 .shell"],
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
      "synthetic/motion.module.css:2 .bad transition: color var(--dur-press) ease",
      "synthetic/motion.module.css:3 .badOrder transition: background ease var(--dur-press)",
    ]);

    const rawBeziers = findRawCubicBezierOffenders(RULES, RAW_CUBIC_BEZIER_ALLOWLIST);
    expect(
      rawBeziers.offenders,
      "Use easing tokens from src/styles/tokens.css (--ease-out, --ease-exit, --ease-drawer, --ease-loader, --ease-activity, --ease-reveal) instead of raw cubic-bezier(...)",
    ).toEqual([]);
    expect(
      rawBeziers.stale,
      "Remove stale entries from RAW_CUBIC_BEZIER_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
        "synthetic/curve.module.css:2 .bad transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)",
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
      "Remove stale entries from NON_TOKEN_FONT_SIZE_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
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
        "synthetic/typeScale.module.css:2 .badPx font-size: 14px",
        "synthetic/typeScale.module.css:3 .badRem font-size: 0.875rem",
        "synthetic/typeScale.module.css:4 .badVar font-size: var(--custom-size)",
      ],
      stale: ["src/components/ui/Stale.module.css .x"],
    });
  });

  it("flags unused :root custom properties in src/styles/tokens.css", () => {
    expect(
      findUnusedRootTokenOffenders(
        RULES,
        { ...CSS_SOURCES, ...NON_TEST_SOURCES },
        HUE_SYMMETRY_TOKENS,
      ),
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

  it("bans filter: brightness() on controls, enforces hue-slot symmetry and high-contrast glass rims, and locks Markdown table/list rules", () => {
    expect(
      findBrightnessFilterOffenders(RULES),
      "Use explicit --accent-hover / --accent-active tokens from src/styles/tokens.css instead of filter: brightness(...) on button/control states",
    ).toEqual([]);
    expect(
      findBrightnessFilterOffenders(
        parseRules(
          "synthetic/button.module.css",
          `
            .primary:hover { filter: brightness(1.08); }
            .primary:active { filter: brightness(0.92); }
            .ok:hover { background: var(--accent-hover); }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/button.module.css:2 .primary:hover filter: brightness(1.08)",
      "synthetic/button.module.css:3 .primary:active filter: brightness(0.92)",
    ]);

    const baseRoot = new Map(
      RULES.filter(
        (r) => r.file === TOKENS && r.selector === ":root" && r.context.length === 0,
      ).flatMap((r) => r.entries),
    );
    for (const token of [
      ...HUE_SYMMETRY_TOKENS,
      "--accent-hover",
      "--accent-active",
      "--accent-text",
      "--danger-hover",
      "--danger-active",
      "--text-sm-prose-leading",
      "--swap-blur",
      "--swap-blur-rest",
      "--swap-scale",
      "--surface-muted-ink",
    ]) {
      expect(baseRoot.get(token), `Define ${token} on :root in ${TOKENS}`).toBeTruthy();
    }

    const contrast = new Map(
      RULES.filter(
        (r) => r.file === TOKENS && r.selector === ":root" && r.context.includes(HIGH_CONTRAST),
      ).flatMap((r) => r.entries),
    );
    for (const token of [
      "--glass-rim-micro",
      "--glass-rim-pill",
      "--glass-rim-smoked",
      "--on-glass-border-subtle",
      "--on-glass-border-default",
      "--on-glass-border-strong",
      "--on-glass-border-control",
    ]) {
      expect(
        contrast.get(token),
        `Step ${token} up under ${HIGH_CONTRAST} in ${TOKENS}`,
      ).toBeTruthy();
      expect(
        contrast.get(token),
        `Keep ${token} under ${HIGH_CONTRAST} distinct from default :root in ${TOKENS}`,
      ).not.toBe(baseRoot.get(token));
    }

    const contrastReduced = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS &&
          r.selector === ":root" &&
          r.context.includes(
            "@media (prefers-contrast: more) and (prefers-reduced-transparency: reduce)",
          ),
      ).flatMap((r) => r.entries),
    );
    for (const token of ["--glass-rim-micro", "--glass-rim-pill", "--glass-rim-smoked"]) {
      expect(contrastReduced.get(token)).toBe("none");
    }
    expect(contrastReduced.get("--on-glass-border-subtle")).toBe("var(--border-subtle)");
    expect(contrastReduced.get("--on-glass-border-default")).toBe("var(--border-default)");
    expect(contrastReduced.get("--on-glass-border-strong")).toBe("var(--border-strong)");
    expect(contrastReduced.get("--on-glass-border-control")).toBe("var(--border-control)");

    const amoledBase = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS &&
          r.selector === ':root[data-surface="amoled"]' &&
          r.context.length === 0,
      ).flatMap((r) => r.entries),
    );
    const amoledContrast = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS &&
          r.selector === ':root[data-surface="amoled"]' &&
          r.context.includes(HIGH_CONTRAST),
      ).flatMap((r) => r.entries),
    );
    const amoledReduced = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS &&
          r.selector === ':root[data-surface="amoled"]' &&
          r.context.includes(REDUCED_TRANSPARENCY),
      ).flatMap((r) => r.entries),
    );
    const amoledContrastReduced = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS &&
          r.selector === ':root[data-surface="amoled"]' &&
          r.context.includes(
            "@media (prefers-contrast: more) and (prefers-reduced-transparency: reduce)",
          ),
      ).flatMap((r) => r.entries),
    );
    const amoledRimOffenders: string[] = [];
    for (const token of ["--glass-rim-micro", "--glass-rim-pill", "--glass-rim-smoked"]) {
      const baseVal = amoledBase.get(token);
      if (!baseVal) continue;
      const hiVal = amoledContrast.get(token);
      if (!hiVal || hiVal === baseVal) {
        amoledRimOffenders.push(`${token}: missing stepped-up ${HIGH_CONTRAST} override`);
      }
      if (amoledReduced.get(token) !== "none") {
        amoledRimOffenders.push(`${token}: missing ${REDUCED_TRANSPARENCY} reset to none`);
      }
      if (amoledContrastReduced.get(token) !== "none") {
        amoledRimOffenders.push(
          `${token}: missing combined high-contrast + reduced-transparency reset to none`,
        );
      }
    }
    expect(
      amoledRimOffenders,
      `Keep --glass-rim-* under :root[data-surface="amoled"] compatible with ${HIGH_CONTRAST} and ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toEqual([]);

    expect(
      findAmoledSpecificityParityOffenders(RULES),
      `Mirror every base :root[data-surface="amoled"] token overridden in :root media blocks across ${REDUCED_TRANSPARENCY}, ${HIGH_CONTRAST}, and combined blocks in ${TOKENS}`,
    ).toEqual([]);

    const badAmoledParity = parseRules(
      TOKENS,
      `
        :root {
          --on-glass-hover: rgba(205, 228, 255, 0.065);
          --on-glass-border-subtle: rgba(215, 232, 255, 0.08);
        }
        :root[data-surface="amoled"] {
          --on-glass-hover: rgba(205, 228, 255, 0.045);
          --on-glass-border-subtle: rgba(215, 232, 255, 0.055);
        }
        @media (prefers-reduced-transparency: reduce) {
          :root {
            --on-glass-hover: var(--bg-control);
            --on-glass-border-subtle: var(--border-subtle);
          }
          :root[data-surface="amoled"] {
            --on-glass-border-subtle: var(--border-subtle);
          }
        }
        @media (prefers-contrast: more) {
          :root {
            --on-glass-border-subtle: rgba(215, 232, 255, 0.18);
          }
        }
        @media (prefers-contrast: more) and (prefers-reduced-transparency: reduce) {
          :root {
            --on-glass-border-subtle: var(--border-subtle);
          }
        }
      `,
    );
    expect(findAmoledSpecificityParityOffenders(badAmoledParity)).toEqual([
      "--on-glass-hover: missing @media (prefers-reduced-transparency: reduce) override on amoled",
      "--on-glass-border-subtle: missing stepped-up @media (prefers-contrast: more) override on amoled",
      "--on-glass-border-subtle: missing @media (prefers-contrast: more) and (prefers-reduced-transparency: reduce) override on amoled",
    ]);

    const vibrancyOffenders = RULES.flatMap((r) =>
      splitSelectorList(r.selector)
        .filter(
          (part) =>
            (part.includes('[data-vibrancy="true"]') &&
              !part.includes(':not([data-vibrancy="true"])')) ||
            (part.includes('[data-vibrancy-active="true"]') &&
              part.includes(':not([data-surface="amoled"])')),
        )
        .map((part) => `${r.file}:${r.line} ${part}`),
    );
    expect(
      vibrancyOffenders,
      'Key positive vibrancy rules on [data-vibrancy-active="true"] (computed in surface.ts) instead of raw [data-vibrancy="true"] or repeated :not([data-surface="amoled"]) exclusions',
    ).toEqual([]);

    expect(
      baseRoot.get("--border-control"),
      `Define --border-control on :root in ${TOKENS} for AA unchecked control contrast`,
    ).toBeTruthy();
    expect(
      contrast.get("--border-control"),
      `Step --border-control up under ${HIGH_CONTRAST} in ${TOKENS}`,
    ).toBe("var(--text-muted)");
    expect(
      contrast.get("--code-card-border"),
      `Step --code-card-border up under ${HIGH_CONTRAST} in ${TOKENS}`,
    ).toBe("var(--border-default)");
    const slateReduced = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS && r.selector === ":root" && r.context.includes(REDUCED_TRANSPARENCY),
      ).flatMap((r) => r.entries),
    );
    expect(
      slateReduced.get("--on-glass-text-muted"),
      `Step --on-glass-text-muted up to var(--text-muted-raised) under ${REDUCED_TRANSPARENCY} in ${TOKENS} so muted ink clears 4.5:1 over --bg-group-card`,
    ).toBe("var(--text-muted-raised)");
    expect(
      amoledReduced.get("--on-glass-text-muted"),
      `Preserve Black --on-glass-text-muted mapping under ${REDUCED_TRANSPARENCY} in ${TOKENS}`,
    ).toBe("var(--text-muted)");
    expect(decl("src/components/ui/ChoiceRow.module.css", ".indicator", "border")).toBe(
      "1.5px solid var(--border-control)",
    );

    const MD = "src/components/ui/Markdown.module.css";
    expect(decl(MD, ".prose table", "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(MD, ".prose th", "font-weight")).toBe("500");
    expect(decl(MD, ".prose th", "vertical-align")).toBe("bottom");
    expect(decl(MD, ".prose td", "vertical-align")).toBe("baseline");
    expect(decl(MD, '.prose :is(th, td)[align="right"]', "text-align")).toBe("right");
    expect(decl(MD, '.prose :is(th, td)[align="center"]', "text-align")).toBe("center");
    expect(decl(MD, ".prose", "--md-item")).toBe("var(--space-3)");
  });

  it("keeps filter: blur() off glass surfaces, quiets SettingsList icons, weights FactList values, and restores EditorialCard tonal seams under prefers-contrast: more", () => {
    expect(
      findGlassSurfaceBlurOffenders(RULES),
      "Never apply filter: blur(...) inside backdrop-filter or glass surface modules; route off-glass state swaps through --swap-blur so .onGlass disables it",
    ).toEqual([]);
    expect(
      findGlassSurfaceBlurOffenders(
        [
          ...parseRules(
            "src/components/ui/FloatingGlass.module.css",
            `@layer primitives { .content { filter: blur(2px); } .swap { filter: var(--swap-blur); } }`,
          ),
          ...parseRules(
            "synthetic/glassCard.module.css",
            `
              .card { composes: glassSmoked from "../../styles/material.module.css"; }
              .swap { filter: blur(2px); }
            `,
          ),
          ...parseRules(
            "src/components/ui/CopyIcon.module.css",
            `
              @layer primitives {
                .check { filter: blur(2px); }
                .ok { filter: var(--swap-blur); }
              }
            `,
          ),
        ],
        BACKDROP_FILTER_OWNER_ALLOWLIST,
      ),
    ).toEqual([
      "src/components/ui/FloatingGlass.module.css:1 .content filter: blur(2px)",
      "src/components/ui/FloatingGlass.module.css:1 .swap filter: var(--swap-blur)",
      "synthetic/glassCard.module.css:3 .swap filter: blur(2px)",
      "src/components/ui/CopyIcon.module.css:3 .check filter: blur(2px)",
    ]);

    const onGlass = collectMaterialDecls(RULES, (part) => part === ".onGlass");
    expect(onGlass?.get("--swap-blur")).toBe("none");
    expect(onGlass?.get("--swap-blur-rest")).toBe("none");

    const reducedMotion = new Map(
      RULES.filter(
        (r) =>
          r.file === TOKENS &&
          r.selector === ":root" &&
          r.context.includes("@media (prefers-reduced-motion: reduce)"),
      ).flatMap((r) => r.entries),
    );
    expect(reducedMotion.get("--swap-blur")).toBe("none");
    expect(reducedMotion.get("--swap-blur-rest")).toBe("none");
    expect(reducedMotion.get("--swap-scale")).toBe("none");

    const SETTINGS_LIST = "src/components/ui/SettingsList.module.css";
    expect(decl(SETTINGS_LIST, ".icon", "color")).toBe("var(--text-secondary)");
    expect(decl(SETTINGS_LIST, ".icon", "color")).not.toBe("var(--text-primary)");

    const SETTINGS_PARTS = "src/components/settings/SettingsParts.module.css";
    expect(decl(SETTINGS_PARTS, ".factValue", "font-weight")).toBe("500");

    const EDITORIAL = "src/components/ui/EditorialCard.module.css";
    const editorialRules = RULES.filter((r) => r.file === EDITORIAL);
    const hasContrastMedia = (r: Rule) => r.context.includes(HIGH_CONTRAST);
    const baseEditorialDecl = (selector: string, prop: string) =>
      editorialRules
        .filter((r) => !hasContrastMedia(r) && splitSelectorList(r.selector).includes(selector))
        .map((r) => r.decls.get(prop))
        .filter((v): v is string => v !== undefined)
        .at(-1);
    const contrastEditorialDecl = (selector: string, prop: string) =>
      editorialRules
        .filter((r) => hasContrastMedia(r) && splitSelectorList(r.selector).includes(selector))
        .map((r) => r.decls.get(prop))
        .filter((v): v is string => v !== undefined)
        .at(-1);

    expect(baseEditorialDecl(".aside", "border")).toBe("1px solid transparent");
    expect(baseEditorialDecl(".footer", "border-top")).toBeUndefined();
    expect(contrastEditorialDecl(".aside", "border-color")).toBe("var(--border-subtle)");
    expect(contrastEditorialDecl(".footer", "border-top")).toBe("1px solid var(--border-subtle)");
    expect(contrastEditorialDecl(".compact > .body > .list", "border-top")).toBe(
      "1px solid var(--border-subtle)",
    );
  });

  it("scans a non-empty set of CSS sources and parsed rules", () => {
    expect(Object.keys(CSS_SOURCES).length).toBeGreaterThan(0);
    expect(RULES.length).toBeGreaterThan(0);
  });
});

describe("designSystem CSS detector non-vacuity", () => {
  it("catches glass compositions without onGlass and detects stale allowlist entries on clean rules", () => {
    const rules = parseRules(
      "synthetic/glass.module.css",
      `
        .bad { composes: glassBar from "../../styles/material.module.css"; }
        .clean { composes: onGlass glassPill from "../../styles/material.module.css"; }
      `,
    );
    expect(
      findGlassWithoutOnGlassOffenders(rules, new Set(["synthetic/glass.module.css .clean"])),
    ).toEqual({
      offenders: ["synthetic/glass.module.css:2 .bad"],
      stale: ["synthetic/glass.module.css .clean"],
    });
    expect(
      findGlassWithoutOnGlassOffenders(
        parseRules(
          "synthetic/glassClean.module.css",
          `.ok { composes: onGlass from "../../styles/material.module.css"; composes: glassMicro from "../../styles/material.module.css"; }`,
        ),
        new Set(),
      ),
    ).toEqual({ offenders: [], stale: [] });
  });

  it("catches literal colors and literal border-radius while passing token counterparts and exempt files", () => {
    expect(
      findLiteralColorOffenders(
        parseRules(
          "synthetic/litColorBad.module.css",
          `.a { color: #ff0000; } .b { background: rgb(10, 20, 30); }`,
        ),
      ),
    ).toEqual([
      "synthetic/litColorBad.module.css:1 .a color: #ff0000",
      "synthetic/litColorBad.module.css:1 .b background: rgb(10, 20, 30)",
    ]);
    expect(
      findLiteralColorOffenders([
        ...parseRules(
          "synthetic/litColorClean.module.css",
          `.ok { color: var(--text-primary); mask-image: linear-gradient(to left, transparent, #000); }`,
        ),
        ...parseRules(TOKENS, `:root { --accent: #3b82f6; }`),
        ...parseRules(MATERIAL, `@layer primitives { .rim { color: rgba(255, 255, 255, 0.1); } }`),
      ]),
    ).toEqual([]);

    expect(
      findLiteralBorderRadiusOffenders(
        parseRules(
          "synthetic/radiusBad.module.css",
          `.a { border-radius: 6px; } .b { border-start-end-radius: 4px; }`,
        ),
      ),
    ).toEqual([
      "synthetic/radiusBad.module.css:1 .a border-radius: 6px",
      "synthetic/radiusBad.module.css:1 .b border-start-end-radius: 4px",
    ]);
    expect(
      findLiteralBorderRadiusOffenders(
        parseRules(
          "synthetic/radiusClean.module.css",
          `.a { border-radius: var(--radius-md); } .b { border-radius: calc(var(--radius-lg) - 1px); } .c { border-radius: 0; }`,
        ),
      ),
    ).toEqual([]);
  });

  it("catches unlayered UI primitives and unauthorized backdrop-filter owners and flags clean files in allowlists as stale", () => {
    const uiRules = [
      ...parseRules(
        "src/components/ui/BadPrimitive.module.css",
        `.unlayered { color: var(--text-primary); }`,
      ),
      ...parseRules(
        "src/components/ui/CleanPrimitive.module.css",
        `
          @layer primitives { .layered { color: var(--text-primary); } }
          @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        `,
      ),
    ];
    expect(
      findUnlayeredUiPrimitiveOffenders(
        uiRules,
        new Set(["src/components/ui/CleanPrimitive.module.css"]),
      ),
    ).toEqual({
      offenders: ["src/components/ui/BadPrimitive.module.css:1 .unlayered"],
      staleFiles: ["src/components/ui/CleanPrimitive.module.css"],
    });
    expect(
      findUnlayeredUiPrimitiveOffenders(
        parseRules(
          "src/components/ui/CleanPrimitive.module.css",
          `@layer primitives { .ok { color: var(--text-primary); } }`,
        ),
        new Set(),
      ),
    ).toEqual({ offenders: [], staleFiles: [] });

    const blurRules = [
      ...parseRules(
        "src/components/feature/BadBlur.module.css",
        `.shell { -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); }`,
      ),
      ...parseRules(
        "src/components/feature/CleanBlur.module.css",
        `.clear { -webkit-backdrop-filter: none; backdrop-filter: none; }`,
      ),
    ];
    expect(
      findBackdropFilterOwnerOffenders(
        blurRules,
        new Set(["src/components/feature/CleanBlur.module.css"]),
      ),
    ).toEqual({
      offenders: ["src/components/feature/BadBlur.module.css:1 .shell"],
      stale: ["src/components/feature/CleanBlur.module.css"],
    });
    expect(
      findBackdropFilterOwnerOffenders(
        parseRules(
          "src/components/feature/CleanBlur.module.css",
          `.clear { -webkit-backdrop-filter: none; backdrop-filter: none; }`,
        ),
        new Set(),
      ),
    ).toEqual({ offenders: [], stale: [] });
  });

  it("catches raw cubic-bezier, non-token font-size, and backdrop-ancestor will-change: opacity with clean and stale-allowlist checks", () => {
    const bezierRules = parseRules(
      "synthetic/ease.module.css",
      `
        .bad { transition-timing-function: cubic-bezier(0.2, 0.8, 0.2, 1); }
        .clean { transition: opacity var(--dur-press) var(--ease-out); }
      `,
    );
    expect(
      findRawCubicBezierOffenders(
        bezierRules,
        new Set(["synthetic/ease.module.css .clean transition"]),
      ),
    ).toEqual({
      offenders: [
        "synthetic/ease.module.css:2 .bad transition-timing-function: cubic-bezier(0.2, 0.8, 0.2, 1)",
      ],
      stale: ["synthetic/ease.module.css .clean transition"],
    });
    expect(
      findRawCubicBezierOffenders(
        parseRules(
          "synthetic/easeClean.module.css",
          `.ok { transition: transform var(--dur-popover) var(--ease-out); }`,
        ),
        new Set(),
      ),
    ).toEqual({ offenders: [], stale: [] });

    const fontRules = parseRules(
      "synthetic/font.module.css",
      `
        .bad { font-size: 13px; }
        .clean { font-size: var(--text-base); }
      `,
    );
    expect(
      findNonTokenFontSizeOffenders(fontRules, new Set(["synthetic/font.module.css .clean"])),
    ).toEqual({
      offenders: ["synthetic/font.module.css:2 .bad font-size: 13px"],
      stale: ["synthetic/font.module.css .clean"],
    });
    expect(
      findNonTokenFontSizeOffenders(
        parseRules(
          "synthetic/fontClean.module.css",
          `.a { font-size: var(--text-sm); } .b { font-size: inherit; }`,
        ),
        new Set(),
      ),
    ).toEqual({ offenders: [], stale: [] });

    expect(
      findBackdropAncestorWillChangeOpacityOffenders(
        parseRules(
          "src/components/ui/Overlay.module.css",
          `@layer primitives { .modal { will-change: transform, opacity; } }`,
        ),
      ),
    ).toEqual(["src/components/ui/Overlay.module.css:1 .modal will-change: transform, opacity"]);
    expect(
      findBackdropAncestorWillChangeOpacityOffenders(
        parseRules(
          "src/components/ui/Overlay.module.css",
          `
            @layer primitives {
              .modal { will-change: transform; }
              .modal::before { will-change: opacity; }
              .dialogGlass { will-change: opacity; }
            }
          `,
        ),
      ),
    ).toEqual([]);
  });

  it("catches thin focus rings, static status dots, and pill drift while flagging clean rules in allowlists as stale", () => {
    const ringRules = parseRules(
      "synthetic/ring.module.css",
      `
        .bad:focus-visible { outline: 1.5px solid var(--ring); }
        .clean:focus-visible { outline: 2px solid var(--ring); }
      `,
    );
    expect(
      findThinFocusRingOffenders(
        ringRules,
        new Set(["synthetic/ring.module.css .clean:focus-visible"]),
      ),
    ).toEqual({
      offenders: ["synthetic/ring.module.css:2 .bad:focus-visible"],
      stale: ["synthetic/ring.module.css .clean:focus-visible"],
    });
    expect(
      findThinFocusRingOffenders(
        parseRules(
          "synthetic/ringClean.module.css",
          `.ok:focus-visible { outline: 2px solid var(--ring); }`,
        ),
        new Set(),
      ),
    ).toEqual({ offenders: [], stale: [] });

    const dotRules = parseRules(
      "synthetic/dot.module.css",
      `
        .badDot { width: 6px; height: 6px; border-radius: var(--radius-full); }
        .cleanBtn { width: 28px; height: 28px; border-radius: var(--radius-full); }
      `,
    );
    expect(
      findStaticStatusDotOffenders(dotRules, new Set(["synthetic/dot.module.css .cleanBtn"])),
    ).toEqual({
      offenders: ["synthetic/dot.module.css:2 .badDot"],
      stale: ["synthetic/dot.module.css .cleanBtn"],
    });
    expect(
      findStaticStatusDotOffenders(
        parseRules(
          "synthetic/dotClean.module.css",
          `.iconBtn { width: 24px; height: 24px; border-radius: var(--radius-full); }`,
        ),
        new Set(),
      ),
    ).toEqual({ offenders: [], stale: [] });

    const pillRules = parseRules(
      "synthetic/pill.module.css",
      `
        .badPill { padding: 0 8px; border-radius: var(--radius-full); background: color-mix(in srgb, var(--accent) 14%, transparent); }
        .cleanBtn { width: 28px; height: 28px; padding: 0; border-radius: var(--radius-full); background: var(--accent-soft); }
      `,
    );
    expect(
      findPillDriftOffenders(pillRules, new Set(["synthetic/pill.module.css .cleanBtn"])),
    ).toEqual({
      accentMixOffenders: [
        "synthetic/pill.module.css:2 .badPill background: color-mix(in srgb, var(--accent) 14%, transparent)",
      ],
      badgeOffenders: ["synthetic/pill.module.css:2 .badPill"],
      staleBadges: ["synthetic/pill.module.css .cleanBtn"],
    });
    expect(
      findPillDriftOffenders(
        [
          ...parseRules(
            "src/components/ui/Pill.module.css",
            `@layer primitives { .pill { padding: 0 8px; border-radius: var(--radius-full); background: var(--accent-soft); } }`,
          ),
          ...parseRules(
            "synthetic/pillClean.module.css",
            `.iconBtn { width: 28px; height: 28px; padding: 0; border-radius: var(--radius-full); }`,
          ),
        ],
        new Set(),
      ),
    ).toEqual({ accentMixOffenders: [], badgeOffenders: [], staleBadges: [] });
  });

  it("catches non-token color-mix, raw gap literals, and raw border/outline color-mix while passing clean tokens", () => {
    expect(
      findNonTokenColorMixOffenders(
        parseRules(
          "synthetic/mixBad.module.css",
          `.box { background: color-mix(in srgb, var(--bg-surface) 80%, transparent); }`,
        ),
      ),
    ).toEqual([
      "synthetic/mixBad.module.css:1 .box background: color-mix(in srgb, var(--bg-surface) 80%, transparent)",
    ]);
    expect(
      findNonTokenColorMixOffenders([
        ...parseRules("synthetic/mixClean.module.css", `.box { background: var(--bg-card-soft); }`),
        ...parseRules(
          TOKENS,
          `:root { --bg-card-soft: color-mix(in srgb, var(--bg-surface) 80%, transparent); }`,
        ),
      ]),
    ).toEqual([]);

    expect(
      findRawGapLiteralOffenders(
        parseRules(
          "synthetic/gapBad.module.css",
          `.a { gap: 6px; } .b { row-gap: 9px; } .c { column-gap: 10px; }`,
        ),
      ),
    ).toEqual([
      "synthetic/gapBad.module.css:1 .a gap: 6px",
      "synthetic/gapBad.module.css:1 .b row-gap: 9px",
      "synthetic/gapBad.module.css:1 .c column-gap: 10px",
    ]);
    expect(
      findRawGapLiteralOffenders(
        parseRules(
          "synthetic/gapClean.module.css",
          `.a { gap: var(--gap-inline); } .b { gap: var(--space-2); } .c { gap: 4px 8px; }`,
        ),
      ),
    ).toEqual([]);

    expect(
      findRawBorderColorMixOffenders(
        parseRules(
          "synthetic/borderMixBad.module.css",
          `
            .a { border: 1px solid color-mix(in srgb, var(--border-default) 40%, transparent); }
            .b { border-top-color: color-mix(in srgb, var(--accent) 30%, transparent); }
            .c { border-inline-start: 1px solid color-mix(in srgb, var(--accent) 30%, transparent); }
            .d { outline-color: color-mix(in srgb, var(--ring) 60%, transparent); }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/borderMixBad.module.css:2 .a border: 1px solid color-mix(in srgb, var(--border-default) 40%, transparent)",
      "synthetic/borderMixBad.module.css:3 .b border-top-color: color-mix(in srgb, var(--accent) 30%, transparent)",
      "synthetic/borderMixBad.module.css:4 .c border-inline-start: 1px solid color-mix(in srgb, var(--accent) 30%, transparent)",
      "synthetic/borderMixBad.module.css:5 .d outline-color: color-mix(in srgb, var(--ring) 60%, transparent)",
    ]);
    expect(
      findRawBorderColorMixOffenders([
        ...parseRules(
          "synthetic/borderMixClean.module.css",
          `.ok { border: 1px solid var(--border-card); outline: 2px solid var(--ring); }`,
        ),
        ...parseRules(
          TOKENS,
          `:root { --border-card: color-mix(in srgb, var(--border-default) 40%, transparent); }`,
        ),
      ]),
    ).toEqual([]);
  });
});
