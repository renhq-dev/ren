import { describe, expect, it } from "vitest";
import { isNode } from "../test/ast";
import { OUTLINE_NONE_SHELL_ALLOWLIST } from "./cssInvariants/allowlists";
import {
  CSS_FILES,
  CSS_SOURCES,
  MATERIAL,
  NON_TEST_SOURCES,
  REDUCED_TRANSPARENCY,
  RULES,
  TOKENS,
  collectJsxOpeningElements,
  collectJsxTagNames,
  collectMaterialDecls,
  decl,
  hasSelectorAttribute,
  label,
  parseRules,
  parseSelectorTarget,
  parseSelectors,
  parseTsModule,
  readExportedNumberConstant,
  resolveCssModuleClassRefs,
  resolveStaticStringValues,
  ruleKey,
  selectorCompounds,
  splitSelectorList,
  splitTopLevel,
  splitTopLevelTokens,
  subjectClasses,
  subjectCompound,
  walkSelector,
  walkSelectorPart,
  type Rule,
  type SelectorNode,
  type SelectorPartNode,
} from "./cssInvariants/parse";

const DRAWER_OVERSHOOT_LIMIT_PX = readExportedNumberConstant(
  "src/lib/motion/gestures.ts",
  "DRAWER_OVERSHOOT_LIMIT_PX",
);
const SHEET_OVERSHOOT_LIMIT_PX = readExportedNumberConstant(
  "src/lib/motion/gestures.ts",
  "SHEET_OVERSHOOT_LIMIT_PX",
);
const MOBILE_BREAKPOINT = readExportedNumberConstant(
  "src/lib/platform/media.ts",
  "MOBILE_BREAKPOINT",
);
const SHIMMER_PERIOD_MS = readExportedNumberConstant(
  "src/lib/timeline/statusRow.ts",
  "SHIMMER_PERIOD_MS",
);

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
  "src/components/timeline/TimelineSearchBar.module.css": [".bar", ".barGlass", ".barContent"],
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

function selectorHasPseudoName(selector: string, target: string): boolean {
  return parseSelectors(selector).some((sel) => {
    let matched = false;
    walkSelector(sel, (part) => {
      if (!matched && part.type === "pseudo" && part.value?.toLowerCase() === target) {
        matched = true;
      }
    });
    return matched;
  });
}

const ZERO_LENGTH_TOKEN_RE = /^0(?:\.0+)?(?:[a-z%]+)?$/i;
const LENGTH_TOKEN_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[a-z%]+)?$/i;
const FOCUS_REGION_OUTLINE_VAR_RE =
  /^var\(\s*--focus-region-outline(?:\s*,\s*(?:none|hidden|0(?:\.0+)?(?:[a-z%]+)?))?\s*\)$/i;

function stripImportant(val: string): string {
  return val.replace(/\s*!important\s*$/i, "").trim();
}

function isNonPaintingStrokeOrFill(val: string): boolean {
  const cleaned = stripImportant(val);
  if (FOCUS_REGION_OUTLINE_VAR_RE.test(cleaned)) return true;
  const tokens = splitTopLevelTokens(cleaned).map((t) => t.toLowerCase());
  if (tokens.length === 0) return true;
  return tokens.some(
    (t) => t === "none" || t === "hidden" || t === "transparent" || ZERO_LENGTH_TOKEN_RE.test(t),
  );
}

function boxShadowLayerPaints(layer: string): boolean {
  const tokens = splitTopLevelTokens(stripImportant(layer)).map((t) => t.toLowerCase());
  if (tokens.length === 0) return false;
  if (tokens.some((t) => t === "none" || t === "transparent")) return false;
  const lengthTokens = tokens.filter((t) => LENGTH_TOKEN_RE.test(t));
  if (lengthTokens.length > 0 && lengthTokens.every((t) => ZERO_LENGTH_TOKEN_RE.test(t))) {
    return false;
  }
  return true;
}

function paintsFocusRing(r: Rule): boolean {
  for (const [prop, val] of r.entries) {
    if (/^outline(?:-(?:color|style|width))?$/.test(prop) && !isNonPaintingStrokeOrFill(val)) {
      return true;
    }
    if (prop === "box-shadow" && splitTopLevel(stripImportant(val)).some(boxShadowLayerPaints)) {
      return true;
    }
    if (
      /^border(?:-(?:top|right|bottom|left|color))?$/.test(prop) &&
      !isNonPaintingStrokeOrFill(val)
    ) {
      return true;
    }
  }
  return false;
}

function paintsFocusIndicator(r: Rule): boolean {
  if (paintsFocusRing(r)) return true;
  for (const [prop, val] of r.entries) {
    if (/^background(?:-color)?$/.test(prop) && !isNonPaintingStrokeOrFill(val)) {
      return true;
    }
    if (prop === "opacity") {
      const parsed = Number.parseFloat(stripImportant(val));
      if (Number.isNaN(parsed) || parsed > 0) return true;
    }
  }
  return false;
}

function isForcedColorsRule(r: Rule): boolean {
  return r.context.some((c) => /forced-colors:\s*active/i.test(c));
}

function findClearedOutlineDecl(r: Rule): string | null {
  const outline = r.decls.get("outline");
  if (outline !== undefined) {
    const cleaned = stripImportant(outline);
    const tokens = splitTopLevelTokens(cleaned).map((t) => t.toLowerCase());
    if (
      FOCUS_REGION_OUTLINE_VAR_RE.test(cleaned) ||
      tokens.some((t) => t === "none" || t === "hidden" || ZERO_LENGTH_TOKEN_RE.test(t))
    ) {
      return `outline: ${outline}`;
    }
  }
  const outlineStyle = r.decls.get("outline-style");
  if (outlineStyle !== undefined) {
    const cleaned = stripImportant(outlineStyle).toLowerCase();
    if (cleaned === "none" || cleaned === "hidden") return `outline-style: ${outlineStyle}`;
  }
  const outlineWidth = r.decls.get("outline-width");
  if (outlineWidth !== undefined && ZERO_LENGTH_TOKEN_RE.test(stripImportant(outlineWidth))) {
    return `outline-width: ${outlineWidth}`;
  }
  return null;
}

function extractCompoundTokens(parts: readonly SelectorPartNode[]): string[] {
  const classes: string[] = [];
  const fallback: string[] = [];
  const collect = (list: readonly SelectorPartNode[]) => {
    for (const part of list) {
      if (part.type === "class" && typeof part.value === "string") {
        classes.push(`.${part.value}`);
      } else if (part.type === "id" && typeof part.value === "string") {
        fallback.push(`#${part.value}`);
      } else if (part.type === "tag" && typeof part.value === "string") {
        fallback.push(part.value.toLowerCase());
      } else if (part.type === "attribute" && typeof part.attribute === "string") {
        fallback.push(`[${part.attribute.toLowerCase()}]`);
      } else if (part.type === "pseudo" && part.value?.toLowerCase() === ":global") {
        for (const inner of part.nodes ?? []) {
          collect(inner.nodes);
        }
      }
    }
  };
  collect(parts);
  return [...new Set(classes.length > 0 ? classes : fallback)];
}

function compoundHasFocusVisible(parts: readonly SelectorPartNode[]): boolean {
  for (const part of parts) {
    if (part.type !== "pseudo" || typeof part.value !== "string") continue;
    const name = part.value.toLowerCase();
    if (name === ":focus-visible") return true;
    if (name === ":is" || name === ":where") {
      if ((part.nodes ?? []).some((inner) => compoundHasFocusVisible(inner.nodes))) return true;
    }
  }
  return false;
}

function compoundHasUnnegatedHasFocusVisible(parts: readonly SelectorPartNode[]): boolean {
  for (const part of parts) {
    if (part.type !== "pseudo" || part.value?.toLowerCase() !== ":has") continue;
    for (const innerSel of part.nodes ?? []) {
      if (selectorCompounds(innerSel).some(compoundHasFocusVisible)) return true;
    }
  }
  return false;
}

function selectorIsSelfFocusVisible(sel: SelectorNode): boolean {
  return selectorCompounds(sel).some(
    (compound) =>
      compoundHasFocusVisible(compound) || compoundHasUnnegatedHasFocusVisible(compound),
  );
}

interface FocusIndicatorTargets {
  scopedTokenSets: string[][];
  wrapperTokenSets: string[][];
}

function collectRuleFocusIndicatorTargets(r: Rule): FocusIndicatorTargets | null {
  if (isForcedColorsRule(r) || !paintsFocusIndicator(r)) return null;
  const scopedTokenSets: string[][] = [];
  const wrapperTokenSets: string[][] = [];
  const paintsRing = paintsFocusRing(r);

  for (const sel of parseSelectors(r.selector)) {
    const compounds = selectorCompounds(sel);
    for (const compound of compounds) {
      const tokens = extractCompoundTokens(compound);
      if (compoundHasFocusVisible(compound) && tokens.length > 0) {
        scopedTokenSets.push(tokens);
      }
      for (const part of compound) {
        if (part.type !== "pseudo" || part.value?.toLowerCase() !== ":has") continue;
        for (const innerSel of part.nodes ?? []) {
          for (const innerCompound of selectorCompounds(innerSel)) {
            if (!compoundHasFocusVisible(innerCompound)) continue;
            const innerTokens = extractCompoundTokens(innerCompound);
            if (innerTokens.length > 0) {
              scopedTokenSets.push(innerTokens);
              if (tokens.length > 0) scopedTokenSets.push(tokens);
            } else if (paintsRing && tokens.length > 0) {
              wrapperTokenSets.push(tokens);
            }
          }
        }
      }
    }
  }

  if (scopedTokenSets.length === 0 && wrapperTokenSets.length === 0) return null;
  return { scopedTokenSets, wrapperTokenSets };
}

type FocusOwnerMap = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

const CO_APPLIED_FOCUS_ALIASES: FocusOwnerMap = {
  "src/components/composer/Composer.module.css": {
    ".input": [".inputField"],
  },
};

const WRAPPER_FOCUS_OWNERS: FocusOwnerMap = {
  "src/components/ui/ChoiceRow.module.css": {
    ".indicator": [".row"],
  },
};

function selectorHasPairedFocusIndicator(
  sel: SelectorNode,
  indicators: readonly FocusIndicatorTargets[],
  coAppliedAliases?: Readonly<Record<string, readonly string[]>>,
  wrapperOwners?: Readonly<Record<string, readonly string[]>>,
): boolean {
  const baseTokens = extractCompoundTokens(subjectCompound(sel));
  if (baseTokens.length === 0) return false;
  const targetTokens = new Set([
    ...baseTokens,
    ...baseTokens.flatMap((token) => coAppliedAliases?.[token] ?? []),
  ]);
  const ownerTokens = new Set(baseTokens.flatMap((token) => wrapperOwners?.[token] ?? []));
  for (const indicator of indicators) {
    if (
      indicator.scopedTokenSets.some(
        (candTokens) =>
          candTokens.length > 0 && candTokens.every((token) => targetTokens.has(token)),
      )
    ) {
      return true;
    }
    if (
      ownerTokens.size > 0 &&
      indicator.wrapperTokenSets.some(
        (candTokens) =>
          candTokens.length > 0 && candTokens.every((token) => ownerTokens.has(token)),
      )
    ) {
      return true;
    }
  }
  return false;
}

function findOutlineNoneWithoutFocusIndicatorOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
  coAppliedAliases: FocusOwnerMap = CO_APPLIED_FOCUS_ALIASES,
  wrapperOwners: FocusOwnerMap = WRAPPER_FOCUS_OWNERS,
): { offenders: string[]; stale: string[] } {
  const byFile = new Map<string, Rule[]>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  }
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const [file, fileRules] of byFile) {
    const fileCoApplied = coAppliedAliases[file];
    const fileWrappers = wrapperOwners[file];
    const indicators = fileRules
      .map(collectRuleFocusIndicatorTargets)
      .filter((entry): entry is FocusIndicatorTargets => entry !== null);
    for (const r of fileRules) {
      if (isForcedColorsRule(r)) continue;
      const cleared = findClearedOutlineDecl(r);
      if (!cleared) continue;
      const selfPaints = paintsFocusIndicator(r);
      const selectors = parseSelectors(r.selector);
      const covered =
        selectors.length > 0 &&
        selectors.every(
          (sel) =>
            (selfPaints && selectorIsSelfFocusVisible(sel)) ||
            selectorHasPairedFocusIndicator(sel, indicators, fileCoApplied, fileWrappers),
        );
      if (covered) continue;
      const key = ruleKey(r);
      if (allowlist.has(key)) used.add(key);
      else offenders.push(`${label(r)} ${cleared}`);
    }
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function selectorHasTransientStateAttr(selector: string): boolean {
  return parseSelectors(selector).some((sel) => {
    let matched = false;
    walkSelector(sel, (part) => {
      if (matched || part.type !== "attribute" || typeof part.attribute !== "string") return;
      if (
        part.attribute === "data-drag-source" ||
        part.attribute === "data-exit" ||
        part.attribute === "data-state" ||
        part.attribute === "aria-hidden"
      ) {
        matched = true;
      }
    });
    return matched;
  });
}

function findHoverOnlyRevealWithoutFocusOffenders(rules: readonly Rule[]): string[] {
  const byFile = new Map<string, Rule[]>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    if (r.context.some((c) => c.startsWith("@keyframes"))) continue;
    byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  }
  const offenders: string[] = [];
  for (const fileRules of byFile.values()) {
    const hoverOpacityClasses = new Set<string>();
    const focusOpacityClasses = new Set<string>();
    const hoverColorClasses = new Set<string>();
    const focusColorClasses = new Set<string>();
    for (const r of fileRules) {
      const revealsOpacity = r.decls.has("opacity") && r.decls.get("opacity") !== "0";
      const revealsColor = r.decls.has("color") && r.decls.get("color") !== "transparent";
      if (!revealsOpacity && !revealsColor) continue;
      for (const sel of parseSelectors(r.selector)) {
        const classes = subjectClasses(sel);
        if (classes.length === 0) continue;
        const selStr = sel.toString();
        const isHover = selectorHasPseudoName(selStr, ":hover");
        const isFocus =
          selectorHasPseudoName(selStr, ":focus-within") ||
          selectorHasPseudoName(selStr, ":focus-visible");
        for (const cls of classes) {
          if (isHover && revealsOpacity) hoverOpacityClasses.add(cls);
          if (isFocus && revealsOpacity) focusOpacityClasses.add(cls);
          if (isHover && revealsColor) hoverColorClasses.add(cls);
          if (isFocus && revealsColor) focusColorClasses.add(cls);
        }
      }
    }
    for (const r of fileRules) {
      const hidesOpacity = r.decls.get("opacity") === "0";
      const hidesColor =
        r.decls.get("color") === "transparent" &&
        r.decls.get("-webkit-text-fill-color") !== "transparent" &&
        !r.selector.includes(".inputLayered");
      if (!hidesOpacity && !hidesColor) continue;
      if (
        selectorHasPseudoName(r.selector, ":hover") ||
        selectorHasTransientStateAttr(r.selector)
      ) {
        continue;
      }
      const hiddenClasses = parseSelectors(r.selector).flatMap((sel) => subjectClasses(sel));
      const missingOpacityFocus =
        hidesOpacity &&
        hiddenClasses.some((cls) => hoverOpacityClasses.has(cls) && !focusOpacityClasses.has(cls));
      const missingColorFocus =
        hidesColor &&
        hiddenClasses.some((cls) => hoverColorClasses.has(cls) && !focusColorClasses.has(cls));
      if (missingOpacityFocus || missingColorFocus) {
        offenders.push(
          `${label(r)} hides hover-revealed action without :focus-within/:focus-visible`,
        );
      }
    }
  }
  return offenders;
}

function hasTwinBefore(r: Rule, webkitProp: string, standardProp: string): boolean {
  const at = (prop: string) => r.entries.flatMap(([name], i) => (name === prop ? [i] : []));
  const w = at(webkitProp);
  const s = at(standardProp);
  const wi = w[0];
  const si = s[0];
  return (
    w.length === 1 &&
    s.length === 1 &&
    wi !== undefined &&
    si !== undefined &&
    wi === si - 1 &&
    r.entries[wi]?.[1] === r.entries[si]?.[1]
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
  const duration =
    tokens.find((t) => /^(?:-?(?:\d+\.?\d*|\.\d+)m?s|var\(--dur-[\w-]+\))$/i.test(t)) ?? null;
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

const durationAt = (durations: readonly string[], index: number) =>
  durations.length > 0 ? (durations[index % durations.length] ?? "") : "";

const BANNED_FOCUS_OUTLINE_TRANSITION_PROPS = new Set([
  "outline",
  "outline-width",
  "outline-offset",
]);

function findFocusOutlineTransitionOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css")) continue;
    for (const [property, value] of r.entries) {
      if (property === "transition") {
        for (const layer of splitTopLevel(value)) {
          const parsed = parseTransitionLayer(layer);
          const prop = parsed.property?.toLowerCase();
          if (!prop || !BANNED_FOCUS_OUTLINE_TRANSITION_PROPS.has(prop)) continue;
          if (!parsed.duration || !isZeroDuration(parsed.duration)) {
            offenders.push(`${label(r)} ${layer}`);
          }
        }
      } else if (property === "transition-property") {
        const durations = splitTopLevel(r.decls.get("transition-duration") ?? "");
        const props = splitTopLevel(value);
        for (let i = 0; i < props.length; i++) {
          const prop = (props[i] ?? "").toLowerCase();
          if (!BANNED_FOCUS_OUTLINE_TRANSITION_PROPS.has(prop)) continue;
          if (!isZeroDuration(durationAt(durations, i))) {
            offenders.push(`${label(r)} transition-property: ${value}`);
          }
        }
      }
    }
  }
  return offenders;
}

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
        for (let i = 0; i < props.length; i++) {
          if ((props[i] ?? "").toLowerCase() !== "box-shadow") continue;
          if (!isZeroDuration(durationAt(durations, i))) {
            offenders.push(`${label(r)} transition-property: ${value}`);
          }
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
      for (const sel of parseSelectors(r.selector)) {
        if (
          hasSelectorAttribute(sel, "data-motion", "none") ||
          hasSelectorAttribute(sel, "data-exit")
        )
          continue;
        const { target, host } = parseSelectorTarget(sel);
        if (!target) continue;
        const state = targets.get(target) ?? emptyState(host);
        const isOpenState = hasSelectorAttribute(sel, "data-state", "open");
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
  return violations.sort((a, b) => a.localeCompare(b));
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
      for (const sel of parseSelectors(r.selector)) {
        const { target, host } = parseSelectorTarget(sel);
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
  return violations.sort((a, b) => a.localeCompare(b));
}

function hasEaseInCurve(value: string): boolean {
  if (/(?:^|[\s,])ease-in(?:$|[\s,])/.test(value)) return true;
  for (const match of value.matchAll(
    /cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/gi,
  )) {
    const [, x1, y1, x2, y2] = match.map(Number);
    if (
      x1 !== undefined &&
      y1 !== undefined &&
      x2 !== undefined &&
      y2 !== undefined &&
      x1 >= 0.3 &&
      y1 === 0 &&
      x2 >= 0.9 &&
      y2 >= 0.9
    )
      return true;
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
      x1 !== undefined &&
      y1 !== undefined &&
      x2 !== undefined &&
      y2 !== undefined &&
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

const DIALOG_SHELL_PROPERTY =
  /^(?:background|border|box-shadow|width|(?:min|max)-width|--edge-fade-surface$)/;
const DIALOG_TAG_SET = new Set(["Dialog"]);
const DL_TAG_SET = new Set(["dl", "dt", "dd"]);

function findDialogShellOffenders(
  sources: Readonly<Record<string, string>>,
  rules: readonly Rule[],
  unresolvedAllowlist: ReadonlySet<string> = new Set(),
): string[] {
  const offenders = new Set<string>();
  const cache = new Map();
  for (const [file, source] of Object.entries(sources)) {
    if (!source.includes("<Dialog")) continue;
    const { program } = parseTsModule(file, source);
    for (const { attrs } of collectJsxOpeningElements(program, DIALOG_TAG_SET)) {
      const classAttr = attrs.get("class");
      if (!classAttr || !isNode(classAttr.value)) continue;
      const valueNode =
        classAttr.value.type === "JSXExpressionContainer" && isNode(classAttr.value.expression)
          ? classAttr.value.expression
          : classAttr.value;
      const { refs, unresolved } = resolveCssModuleClassRefs(file, valueNode, sources, cache);
      for (const raw of unresolved) {
        if (!unresolvedAllowlist.has(`${file} ${raw}`)) {
          offenders.add(`${file} passes <Dialog> a class this check can't resolve: ${raw}`);
        }
      }
      for (const [moduleFile, cls] of refs) {
        for (const r of rules.filter((rule) => rule.file === moduleFile)) {
          const paintsPanel = parseSelectors(r.selector).some((sel) =>
            subjectClasses(sel).includes(`.${cls}`),
          );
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
    for (const sel of parseSelectors(r.selector)) {
      const subject = subjectCompound(sel);
      const last = subject.at(-1);
      if (last?.type === "pseudo" && (last.value === "::before" || last.value === "::after")) {
        continue;
      }
      const firstClass = subjectClasses(sel)[0] ?? "";
      if (!SHEEN_PROP_LEAF_CLASSES.has(firstClass)) {
        offenders.push(`${label(r)} (${sel.toString().trim()})`);
      }
    }
  }
  return offenders;
}

function selectorHasHiddenUniversalDescendant(selector: SelectorNode): boolean {
  let seenHiddenAttr = false;
  let seenCombinatorAfterAttr = false;
  for (const part of selector.nodes) {
    if (part.type === "combinator") {
      if (seenHiddenAttr) seenCombinatorAfterAttr = true;
      continue;
    }
    if (seenCombinatorAfterAttr && part.type === "universal") return true;
    for (const inner of part.nodes ?? []) {
      if (selectorHasHiddenUniversalDescendant(inner)) return true;
    }
    walkSelectorPart(part, (inner) => {
      if (inner.type !== "attribute" || typeof inner.attribute !== "string") return;
      const attr = inner.attribute.toLowerCase();
      if (attr === "aria-hidden" || attr === "inert") seenHiddenAttr = true;
    });
  }
  return false;
}

function findUniversalHiddenDescendantOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    for (const sel of parseSelectors(r.selector)) {
      if (selectorHasHiddenUniversalDescendant(sel)) {
        offenders.push(`${label(r)} (${sel.toString().trim()})`);
      }
    }
  }
  return offenders;
}

function selectorHasUniversalSibling(selector: SelectorNode): boolean {
  const nodes = selector.nodes.filter((n) => n.type !== "comment");
  for (let i = 0; i + 2 < nodes.length; i++) {
    const first = nodes[i];
    const second = nodes[i + 1];
    const third = nodes[i + 2];
    if (
      first?.type === "universal" &&
      second?.type === "combinator" &&
      (second.value?.trim() === "+" || second.value?.trim() === "~") &&
      third?.type === "universal"
    ) {
      return true;
    }
  }
  for (const node of nodes) {
    for (const inner of node.nodes ?? []) {
      if (selectorHasUniversalSibling(inner)) return true;
    }
  }
  return false;
}

function hasUniversalSiblingSelector(selector: string): boolean {
  return parseSelectors(selector).some((sel) => selectorHasUniversalSibling(sel));
}

function targetsBareImg(selector: string): boolean {
  return parseSelectors(selector).some((sel) => {
    const subject = subjectCompound(sel);
    if (subject.length === 0) return false;
    const first = subject[0];
    if (first?.type !== "tag" || first.value?.toLowerCase() !== "img") return false;
    return subject
      .slice(1)
      .every(
        (part) =>
          part.type === "attribute" ||
          (part.type === "pseudo" &&
            typeof part.value === "string" &&
            !part.value.startsWith("::")),
      );
  });
}

function isSimpleClassAfterSelector(selector: string): boolean {
  return parseSelectors(selector).some((sel) => {
    const nodes = sel.nodes.filter((n) => n.type !== "comment");
    const [first, second] = nodes;
    return (
      nodes.length === 2 &&
      first?.type === "class" &&
      second?.type === "pseudo" &&
      second.value === "::after"
    );
  });
}

function hasDefinitionListTag(selector: string): boolean {
  return parseSelectors(selector).some((sel) => {
    let found = false;
    walkSelector(sel, (part) => {
      if (
        !found &&
        part.type === "tag" &&
        typeof part.value === "string" &&
        DL_TAG_SET.has(part.value.toLowerCase())
      ) {
        found = true;
      }
    });
    return found;
  });
}

function hasHoverGlideRowHasSelector(selector: string): boolean {
  return parseSelectors(selector).some((sel) => {
    let found = false;
    walkSelector(sel, (part) => {
      if (found || part.type !== "pseudo" || part.value?.toLowerCase() !== ":has") return;
      for (const inner of part.nodes ?? []) {
        if (hasSelectorAttribute(inner, "data-hover-glide-row")) found = true;
      }
    });
    return found;
  });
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
      `Use @media (max-width: ${MOBILE_BREAKPOINT - 1}px) for phone and 44px touch-target queries and @media (min-width: ${MOBILE_BREAKPOINT}px) for desktop queries (from MOBILE_BREAKPOINT in src/lib/platform/media.ts)`,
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
      RULES.filter(
        (r) => r.file.endsWith(".module.css") && hasUniversalSiblingSelector(r.selector),
      ).map(label),
      "Replace * + * / * ~ * universal sibling selectors in CSS modules with flex/grid gap or explicit sibling classes",
    ).toEqual([]);
    expect(
      parseRules(
        "synthetic/universal.module.css",
        `
          .a > * + * { margin-top: 4px; }
          .prose :where(* + *) { margin-top: 4px; }
          .prose :where(* ~ *) { margin-top: 4px; }
          .prose :where(li + li) { margin-top: 4px; }
        `,
      )
        .filter((r) => hasUniversalSiblingSelector(r.selector))
        .map(label),
    ).toEqual([
      "synthetic/universal.module.css:2 .a > * + *",
      "synthetic/universal.module.css:3 .prose :where(* + *)",
      "synthetic/universal.module.css:4 .prose :where(* ~ *)",
    ]);
    expect(
      RULES.filter(
        (r) =>
          r.file !== TOKENS &&
          targetsBareImg(r.selector) &&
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
      CSS_FILES.filter((file) => (CSS_SOURCES[file] ?? "").includes("plus-lighter")),
      "Do not use plus-lighter in CSS; use standard color tokens from src/styles/tokens.css",
    ).toEqual([]);

    const layeredFadingRims = RULES.filter(
      (r) =>
        r.file !== MATERIAL &&
        r.context.includes("@layer primitives") &&
        r.decls.has("transition") &&
        r.decls.get("transition")!.includes("opacity") &&
        isSimpleClassAfterSelector(r.selector),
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
      CSS_SOURCES["src/components/composer/QueueBar.module.css"],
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
            const WIDTH_CLASS = { narrow: styles.narrow, wide: styles.wide };
            const PANEL_ALIAS = styles.panel;
            const a = <Dialog when sheet={props.isMobile} onClose={() => close()} class={\`\${PANEL_ALIAS} \${WIDTH_CLASS[props.kind]} \${props.isMobile ? styles.phone : ""}\`}>{() => null}</Dialog>;
            const b = <DialogHeader class={styles.header} />;`,
          "synthetic/B.tsx": `import styles from "./A.module.css";
            const c = <Dialog when class={\`\${styles.ok} \${panelClass()}\`}>{() => null}</Dialog>;`,
          "synthetic/sharedMap.ts": `import styles from "./A.module.css";
            export const CROSS_FILE_CLASS = { file: styles.crossBad };`,
          "synthetic/C.tsx": `import { CROSS_FILE_CLASS } from "./sharedMap";
            const d = <Dialog when class={CROSS_FILE_CLASS[props.kind]}>{() => null}</Dialog>;`,
        },
        parseRules(
          "synthetic/A.module.css",
          `
            .panel { --dialog-w: 400px; height: 10px; background: red; }
            .phone[data-short]:not(.x) { max-width: 640px; }
            .panel::after { box-shadow: none; }
            .panel .row, .panelRow, .header { border: 0; }
            .narrow { --dialog-w: 520px; }
            .wide { width: 880px; }
            .crossBad { border: 1px solid var(--border-default); }
            .ok { --dialog-w: 600px; }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/A.module.css:2 .panel background",
      "synthetic/A.module.css:4 .panel::after box-shadow",
      "synthetic/A.module.css:7 .wide width",
      "synthetic/A.module.css:3 .phone[data-short]:not(.x) max-width",
      "synthetic/B.tsx passes <Dialog> a class this check can't resolve: panelClass()",
      "synthetic/A.module.css:8 .crossBad border",
    ]);
  });

  it("draws every Settings fact list through FactList, so no page sets its own padding, columns, or inks", () => {
    const inSettings = (file: string) => file.startsWith("src/components/settings/");
    const markup = Object.entries(NON_TEST_SOURCES)
      .filter(([file, source]) => {
        if (!inSettings(file) || !file.endsWith(".tsx")) return false;
        const tags = collectJsxTagNames(file, source);
        return tags.has("dl") || tags.has("dt") || tags.has("dd");
      })
      .map(([file]) => file);
    expect(
      markup,
      "Use FactList and FactRow from src/components/settings/SettingsParts.tsx instead of raw <dl>/<dt>/<dd> markup in settings pages",
    ).toEqual(["src/components/settings/SettingsParts.tsx"]);
    const styled = RULES.filter((r) => inSettings(r.file) && hasDefinitionListTag(r.selector));
    expect(
      styled.map(label),
      "Use FactList and FactRow from src/components/settings/SettingsParts.tsx instead of styling dl/dt/dd directly in settings CSS",
    ).toEqual([]);
  });

  it("opens everything read from a thread in the shared ReadingDialog shell", () => {
    const readers = [
      "src/components/thread/ThreadPeekDialog.tsx",
      "src/components/timeline/FilePreviewDialog.tsx",
      "src/components/timeline/VisualDialog.tsx",
    ];
    const tagsByReader = new Map(
      readers.map((file) => [file, collectJsxTagNames(file, NON_TEST_SOURCES[file] ?? "")]),
    );
    const uses = (tag: string) => (file: string) => tagsByReader.get(file)?.has(tag) ?? false;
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
    const cache = new Map();
    const glass = Object.entries(NON_TEST_SOURCES).filter(([file, source]) => {
      if (!file.endsWith(".tsx") || !source.includes("<Dialog")) return false;
      const { program } = parseTsModule(file, source);
      return collectJsxOpeningElements(program, DIALOG_TAG_SET).some(({ attrs }) => {
        const surface = attrs.get("surface");
        if (!surface || !isNode(surface.value)) return false;
        const valueNode =
          surface.value.type === "JSXExpressionContainer" && isNode(surface.value.expression)
            ? surface.value.expression
            : surface.value;
        const resolved = resolveStaticStringValues(file, valueNode, NON_TEST_SOURCES, cache);
        return resolved.values.includes("glass") || resolved.unresolved.length > 0;
      });
    });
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
        ).flatMap((r) => splitSelectorList(r.selector)),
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
          splitSelectorList(r.selector).includes(selector) &&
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
      composesFrom(
        "src/components/timeline/TimelineSearchBar.module.css",
        ".bar",
        "FloatingGlass.module.css",
      ),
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
        if (!layers || !splitSelectorList(r.selector).some((part) => targetsLayer(part, layers)))
          return [];
        return r.entries
          .filter(([property]) => property === "transition" || property === "transition-property")
          .flatMap(([, value]) => splitTopLevel(value).map((layer) => layer.split(/\s+/)[0] ?? ""))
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
      "synthetic/overlay.css:2 .popover[inert] box-shadow",
      'synthetic/overlay.css:3 .popover[data-state="open"]::before border-color',
      "synthetic/overlay.css:4 .popoverGlass background",
    ]);
  });

  it("enforces transition: all ban, transform/opacity keyframes, view-transition ban, and #root height ban", () => {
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
      "synthetic/shadow.module.css:2 .a 150ms ease box-shadow",
      "synthetic/shadow.module.css:3 .b ease 200ms box-shadow",
      "synthetic/shadow.module.css:4 .c transition-property: opacity, box-shadow",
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
      "synthetic/sheen.module.css:1 .card (.card)",
      "synthetic/sheen.module.css:1 .panelGlass (.panelGlass)",
    ]);
  });

  it("bans container-wide :has([data-hover-glide-row]) selectors in CSS", () => {
    expect(
      RULES.filter((r) => hasHoverGlideRowHasSelector(r.selector)).map(label),
      "Do not use container-wide :has([data-hover-glide-row]) selectors; let HoverGlide (src/lib/motion/HoverGlide.module.css) own row hover styling",
    ).toEqual([]);
  });

  it("bans margin and width layout animations in src/lib/shell/paneGlide.ts regardless of key order", () => {
    const paneGlide = NON_TEST_SOURCES["src/lib/shell/paneGlide.ts"];
    expect(
      paneGlide,
      "Expected src/lib/shell/paneGlide.ts to exist for pane layout-animation guardrails",
    ).toBeTruthy();
    expect(
      findPaneGlideLayoutOffenders(paneGlide ?? ""),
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
        .row :is([inert] > * > button, .item) { pointer-events: none; }
        .ok[data-popover-exiting="true"] * { pointer-events: none; }
        .ok[aria-hidden="true"] [data-x="*"] { color: inherit; }
      `,
    );
    expect(findUniversalHiddenDescendantOffenders(synthetic)).toEqual([
      'synthetic/hidden.module.css:2 .popover[aria-hidden="true"] * (.popover[aria-hidden="true"] *)',
      "synthetic/hidden.module.css:3 .host[inert] > * (.host[inert] > *)",
      "synthetic/hidden.module.css:4 :global([inert]) .row * (:global([inert]) .row *)",
      "synthetic/hidden.module.css:5 .row :is([inert] > * > button, .item) (.row :is([inert] > * > button, .item))",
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
      "synthetic/overlay.module.css:2 .popover transition: opacity 150ms ease-in",
      "synthetic/overlay.module.css:3 .modal transform uses exit curve: transform 180ms cubic-bezier(0.4, 0, 0.2, 1)",
      "synthetic/overlay.module.css:4 .sheet transform uses exit curve: transform 180ms var(--ease-exit)",
      "synthetic/overlay.module.css:5 .scrim transition: opacity 150ms cubic-bezier(0.4, 0, 1, 1)",
    ]);
  });

  it("requires a scoped :focus-visible indicator for outline removal and pairs hover-only action reveals with :focus-within/:focus-visible", () => {
    const outlines = findOutlineNoneWithoutFocusIndicatorOffenders(
      RULES,
      OUTLINE_NONE_SHELL_ALLOWLIST,
    );
    expect(
      outlines.offenders,
      "Pair outline removal (outline: none/0/0px, outline-style: none, outline-width: 0) in component CSS modules with a scoped default-theme :focus-visible indicator (not bare var(--focus-region-outline))",
    ).toEqual([]);
    expect(
      outlines.stale,
      "Remove stale entries from OUTLINE_NONE_SHELL_ALLOWLIST in src/styles/cssInvariants.test.ts",
    ).toEqual([]);

    const syntheticOutlines = [
      ...parseRules(
        "synthetic/badOutline.module.css",
        `.btn { outline: none; } .other { outline: 0; }`,
      ),
      ...parseRules(
        "synthetic/badVariants.module.css",
        `
          .a { outline: 0px; }
          .b { outline: none !important; }
          .c { outline-style: none; }
          .d { outline-width: 0; }
          .e { outline-width: 0px !important; }
        `,
      ),
      ...parseRules(
        "synthetic/badUnrelatedFocus.module.css",
        `
          .unrelated:focus-visible { outline: 2px solid var(--ring); }
          .btn { outline: none; }
        `,
      ),
      ...parseRules(
        "synthetic/badBareRegionVar.module.css",
        `
          .region { outline: none; }
          .region:focus-visible { outline: var(--focus-region-outline); }
        `,
      ),
      ...parseRules(
        "synthetic/badForcedColorsOnly.module.css",
        `
          .region { outline: none; }
          @media (forced-colors: active) {
            .region:focus-visible { outline: 2px solid Highlight; }
          }
        `,
      ),
      ...parseRules(
        "synthetic/badUnrelatedWrapperHas.module.css",
        `
          .remove { outline: none; }
          .row:has(:focus-visible) { box-shadow: inset 0 0 0 2px var(--ring); }
        `,
      ),
      ...parseRules(
        "synthetic/badDirectWrapperFocus.module.css",
        `
          .indicator { outline: none; }
          .row:focus-visible { box-shadow: inset 0 0 0 2px var(--ring); }
        `,
      ),
      ...parseRules(
        "synthetic/badCommaPartialFocus.module.css",
        `
          .remove, .save:focus-visible { outline: none; background: var(--accent); }
        `,
      ),
      ...parseRules(
        "synthetic/badOverlayChildHas.module.css",
        `
          .overlay { outline: none; }
          .overlay .bar:has(:focus-visible) > * { opacity: 1; }
        `,
      ),
      ...parseRules(
        "synthetic/badSelfReset.module.css",
        `.scroller:focus-visible { outline: none; }`,
      ),
      ...parseRules(
        "synthetic/badBorderZero.module.css",
        `.button:focus-visible { outline: none; border: 0; }`,
      ),
      ...parseRules(
        "synthetic/badBorderSolidZero.module.css",
        `.button:focus-visible { outline: none; border: solid 0px; }`,
      ),
      ...parseRules(
        "synthetic/badTransparentOutline.module.css",
        `.button:focus-visible { outline: none; outline-color: transparent; }`,
      ),
      ...parseRules(
        "synthetic/badZeroShadow.module.css",
        `.button:focus-visible { outline: none; box-shadow: 0 0 0 0 var(--ring); opacity: 0%; }`,
      ),
      ...parseRules(
        "synthetic/okOutline.module.css",
        `.btn { outline: none; } .btn:focus-visible { box-shadow: 0 0 0 0 transparent, inset 0 0 0 2px var(--ring); }`,
      ),
      ...parseRules(
        "synthetic/okWrapperHas.module.css",
        `
          .input { outline: none; }
          .wrap:has(> .input:focus-visible) { border-color: var(--ring); }
          .indicator { outline: none; }
          .row:has(:focus-visible) { box-shadow: inset 0 0 0 2px var(--ring); }
        `,
      ),
      ...parseRules(
        "synthetic/okRegion.module.css",
        `
          .region { outline: none; }
          .region:focus-visible { outline: var(--focus-region-outline); box-shadow: inset 0 0 0 2px var(--ring); }
        `,
      ),
      ...parseRules("synthetic/shell.module.css", `.panel { outline: none; }`),
    ];
    expect(
      findOutlineNoneWithoutFocusIndicatorOffenders(
        syntheticOutlines,
        new Set(["synthetic/shell.module.css .panel", "synthetic/stale.module.css .gone"]),
        {},
        {
          "synthetic/okWrapperHas.module.css": { ".indicator": [".row"] },
          "synthetic/badDirectWrapperFocus.module.css": { ".indicator": [".row"] },
        },
      ),
    ).toEqual({
      offenders: [
        "synthetic/badOutline.module.css:1 .btn outline: none",
        "synthetic/badOutline.module.css:1 .other outline: 0",
        "synthetic/badVariants.module.css:2 .a outline: 0px",
        "synthetic/badVariants.module.css:3 .b outline: none",
        "synthetic/badVariants.module.css:4 .c outline-style: none",
        "synthetic/badVariants.module.css:5 .d outline-width: 0",
        "synthetic/badVariants.module.css:6 .e outline-width: 0px",
        "synthetic/badUnrelatedFocus.module.css:3 .btn outline: none",
        "synthetic/badBareRegionVar.module.css:2 .region outline: none",
        "synthetic/badBareRegionVar.module.css:3 .region:focus-visible outline: var(--focus-region-outline)",
        "synthetic/badForcedColorsOnly.module.css:2 .region outline: none",
        "synthetic/badUnrelatedWrapperHas.module.css:2 .remove outline: none",
        "synthetic/badDirectWrapperFocus.module.css:2 .indicator outline: none",
        "synthetic/badCommaPartialFocus.module.css:2 .remove, .save:focus-visible outline: none",
        "synthetic/badOverlayChildHas.module.css:2 .overlay outline: none",
        "synthetic/badSelfReset.module.css:1 .scroller:focus-visible outline: none",
        "synthetic/badBorderZero.module.css:1 .button:focus-visible outline: none",
        "synthetic/badBorderSolidZero.module.css:1 .button:focus-visible outline: none",
        "synthetic/badTransparentOutline.module.css:1 .button:focus-visible outline: none",
        "synthetic/badZeroShadow.module.css:1 .button:focus-visible outline: none",
      ],
      stale: ["synthetic/stale.module.css .gone"],
    });

    expect(
      findFocusOutlineTransitionOffenders(RULES),
      "Do not animate outline, outline-width, or outline-offset so keyboard focus rings stay instantaneous",
    ).toEqual([]);
    const syntheticOutlineTransition = parseRules(
      "synthetic/outlineTransition.module.css",
      `
        .bad { transition: outline 150ms ease-out; }
        .badOffset { transition: outline-offset var(--dur-press) var(--ease-out); }
        .badDelay { transition: outline-offset var(--dur-press) ease 0ms; }
        .badCycle { transition-property: color, background-color, opacity, outline-offset; transition-duration: 0ms, 150ms; }
        .okMedia { transition: outline-color var(--dur-press) var(--ease-out); }
        .okZero { transition: outline 0ms; }
      `,
    );
    expect(findFocusOutlineTransitionOffenders(syntheticOutlineTransition)).toEqual([
      "synthetic/outlineTransition.module.css:2 .bad outline 150ms ease-out",
      "synthetic/outlineTransition.module.css:3 .badOffset outline-offset var(--dur-press) var(--ease-out)",
      "synthetic/outlineTransition.module.css:4 .badDelay outline-offset var(--dur-press) ease 0ms",
      "synthetic/outlineTransition.module.css:5 .badCycle transition-property: color, background-color, opacity, outline-offset",
    ]);

    expect(
      findHoverOnlyRevealWithoutFocusOffenders(RULES),
      "Pair every hover-only opacity: 0 or color: transparent action reveal with a :focus-within or :focus-visible reveal for keyboard parity",
    ).toEqual([]);

    const syntheticHover = [
      ...parseRules(
        "synthetic/badHoverOpacity.module.css",
        `
          @media (any-hover: hover) {
            .row .action { opacity: 0; pointer-events: none; }
            .row:hover .action { opacity: 1; pointer-events: auto; }
          }
        `,
      ),
      ...parseRules(
        "synthetic/badHoverColor.module.css",
        `
          @media (any-hover: hover) {
            .row .copyBtn { color: transparent; pointer-events: none; }
            .row:hover .copyBtn { color: var(--text-primary); pointer-events: auto; }
          }
        `,
      ),
      ...parseRules(
        "synthetic/badPointerOnlyFocus.module.css",
        `
          @media (any-hover: hover) {
            .row .action { color: transparent; pointer-events: none; }
            .row:hover .action,
            .row:focus-within .action { pointer-events: auto; }
            .row:hover .action { color: var(--text-primary); }
          }
        `,
      ),
      ...parseRules(
        "synthetic/okHoverFocus.module.css",
        `
          @media (any-hover: hover) {
            .row .action { opacity: 0; pointer-events: none; }
            .row:hover .action,
            .row:focus-within .action { opacity: 1; pointer-events: auto; }
          }
        `,
      ),
      ...parseRules(
        "synthetic/okDecorative.module.css",
        `
          @media (any-hover: hover) {
            .glint { opacity: 0; pointer-events: none; }
          }
        `,
      ),
    ];
    expect(findHoverOnlyRevealWithoutFocusOffenders(syntheticHover)).toEqual([
      "synthetic/badHoverOpacity.module.css:3 .row .action hides hover-revealed action without :focus-within/:focus-visible",
      "synthetic/badHoverColor.module.css:3 .row .copyBtn hides hover-revealed action without :focus-within/:focus-visible",
      "synthetic/badPointerOnlyFocus.module.css:3 .row .action hides hover-revealed action without :focus-within/:focus-visible",
    ]);
  });

  it("scans a non-empty set of CSS files and parsed rules", () => {
    expect(CSS_FILES.length).toBeGreaterThan(0);
    expect(RULES.length).toBeGreaterThan(0);
  });
});

describe("cssInvariants detector non-vacuity", () => {
  it("catches outline removal without a painting focus indicator and passes real indicators", () => {
    const badRules = parseRules(
      "synthetic/focusBad.module.css",
      `
        .bare { outline: none; }
        .zeroShadow { outline: none; }
        .zeroShadow:focus-visible { box-shadow: 0 0 0 0; }
        .zeroBorder { outline: none; }
        .zeroBorder:focus-visible { border: 0px solid; }
      `,
    );
    const cleanRules = parseRules(
      "synthetic/focusClean.module.css",
      `
        .btn { outline: none; }
        .btn:focus-visible { box-shadow: inset 0 0 0 2px var(--ring); }
        .field { outline: none; }
        .field:focus-visible { border: 2px solid var(--ring); }
      `,
    );
    expect(
      findOutlineNoneWithoutFocusIndicatorOffenders(
        [...badRules, ...cleanRules],
        new Set(["synthetic/focusClean.module.css .btn"]),
        {},
        {},
      ),
    ).toEqual({
      offenders: [
        "synthetic/focusBad.module.css:2 .bare outline: none",
        "synthetic/focusBad.module.css:3 .zeroShadow outline: none",
        "synthetic/focusBad.module.css:5 .zeroBorder outline: none",
      ],
      stale: ["synthetic/focusClean.module.css .btn"],
    });

    expect(findOutlineNoneWithoutFocusIndicatorOffenders(cleanRules, new Set(), {}, {})).toEqual({
      offenders: [],
      stale: [],
    });
  });

  it("catches hover-only reveals lacking :focus-visible and passes reveals paired with :focus-visible", () => {
    const badHover = parseRules(
      "synthetic/hoverOnly.module.css",
      `
        @media (any-hover: hover) {
          .card .btn { opacity: 0; }
          .card:hover .btn { opacity: 1; }
        }
      `,
    );
    expect(findHoverOnlyRevealWithoutFocusOffenders(badHover)).toEqual([
      "synthetic/hoverOnly.module.css:3 .card .btn hides hover-revealed action without :focus-within/:focus-visible",
    ]);

    const cleanHover = parseRules(
      "synthetic/hoverFocusVisible.module.css",
      `
        @media (any-hover: hover) {
          .card .btn { opacity: 0; }
          .card:hover .btn,
          .card .btn:focus-visible { opacity: 1; }
        }
      `,
    );
    expect(findHoverOnlyRevealWithoutFocusOffenders(cleanHover)).toEqual([]);
  });

  it("catches non-0s box-shadow transitions and allows 0s switches", () => {
    const badShadow = parseRules(
      "synthetic/boxShadowBad.module.css",
      `
        .a { transition: box-shadow 150ms; }
        .b { transition-property: box-shadow; transition-duration: 120ms; }
      `,
    );
    expect(findBoxShadowTransitionOffenders(badShadow)).toEqual([
      "synthetic/boxShadowBad.module.css:2 .a box-shadow 150ms",
      "synthetic/boxShadowBad.module.css:3 .b transition-property: box-shadow",
    ]);

    const cleanShadow = parseRules(
      "synthetic/boxShadowClean.module.css",
      `
        .a { transition: box-shadow 0s; }
        .b { transition-property: box-shadow; transition-duration: 0s; }
        .c { transition: opacity 150ms var(--ease-out); }
      `,
    );
    expect(findBoxShadowTransitionOffenders(cleanShadow)).toEqual([]);
  });

  it("catches WebKit corner-shape clip+shadow and blur+shadow hazards while passing separated or round-pill surfaces", () => {
    expect(
      findCornerShapeClipShadowViolations(
        parseRules(
          "synthetic/clipBad.module.css",
          `
            .surface {
              corner-shape: superellipse(1.55);
              overflow: hidden;
              box-shadow: var(--shadow-window);
              will-change: transform;
            }
          `,
        ),
      ),
    ).toEqual(["synthetic/clipBad.module.css .surface"]);

    expect(
      findCornerShapeClipShadowViolations(
        parseRules(
          "synthetic/clipClean.module.css",
          `
            .outer {
              corner-shape: superellipse(1.55);
              overflow: visible;
              box-shadow: var(--shadow-window);
              will-change: transform;
            }
            .inner { corner-shape: inherit; overflow: hidden; }
            .insetOnly {
              corner-shape: superellipse(1.55);
              overflow: hidden;
              box-shadow: var(--glass-bevel);
              will-change: transform;
            }
          `,
        ),
      ),
    ).toEqual([]);

    expect(
      findCornerShapeBlurShadowViolations(
        parseRules(
          "synthetic/blurBad.module.css",
          `
            .card {
              corner-shape: superellipse(1.55);
              backdrop-filter: var(--glass-smoked-blur);
              box-shadow: var(--shadow-popover-drop);
            }
          `,
        ),
      ),
    ).toEqual(["synthetic/blurBad.module.css .card"]);

    expect(
      findCornerShapeBlurShadowViolations(
        parseRules(
          "synthetic/blurClean.module.css",
          `
            .pill {
              border-radius: var(--radius-full);
              backdrop-filter: var(--glass-pill-blur);
              box-shadow: var(--shadow-popover-drop);
            }
            .backdrop { backdrop-filter: var(--glass-smoked-blur); }
            .shell { box-shadow: var(--shadow-popover-drop); }
          `,
        ),
      ),
    ).toEqual([]);
  });

  it("catches overlay exit curves, dialog shell overrides, and off-spec phone breakpoints while passing clean counterparts", () => {
    const layers = { "synthetic/overlay.module.css": [".popover"] };
    expect(
      findOverlayExitCurveOffenders(
        parseRules(
          "synthetic/overlay.module.css",
          `
            .a { transition: opacity 150ms ease-in; }
            .b { transition-property: transform; transition-timing-function: var(--ease-exit); }
            .c { animation: fade 150ms ease-in; }
          `,
        ),
        layers,
      ),
    ).toEqual([
      "synthetic/overlay.module.css:2 .a transition: opacity 150ms ease-in",
      "synthetic/overlay.module.css:3 .b transform uses exit curve: var(--ease-exit)",
      "synthetic/overlay.module.css:4 .c animation: fade 150ms ease-in",
    ]);
    expect(
      findOverlayExitCurveOffenders(
        parseRules(
          "synthetic/overlay.module.css",
          `
            .ok { transition: opacity 150ms var(--ease-exit), transform 180ms var(--ease-out); }
          `,
        ),
        layers,
      ),
    ).toEqual([]);

    const dialogTsx = {
      "synthetic/Dlg.tsx": `
        import styles from "./Dlg.module.css";
        export const Bad = () => <Dialog when class={styles.bad}>{() => null}</Dialog>;
      `,
    };
    expect(
      findDialogShellOffenders(
        dialogTsx,
        parseRules(
          "synthetic/Dlg.module.css",
          `.bad { min-width: 320px; --edge-fade-surface: var(--bg-canvas); }`,
        ),
      ),
    ).toEqual([
      "synthetic/Dlg.module.css:1 .bad min-width",
      "synthetic/Dlg.module.css:1 .bad --edge-fade-surface",
    ]);
    expect(
      findDialogShellOffenders(
        {
          "synthetic/CleanDlg.tsx": `
            import styles from "./CleanDlg.module.css";
            export const Ok = () => <Dialog when class={styles.ok}>{() => null}</Dialog>;
          `,
        },
        parseRules(
          "synthetic/CleanDlg.module.css",
          `.ok { --dialog-w: 560px; } .ok .body { border: 1px solid var(--border-subtle); }`,
        ),
      ),
    ).toEqual([]);

    expect(
      findPhoneBreakpointOffenders(
        parseRules(
          "synthetic/bpBad.module.css",
          `
            @media (max-width: 768px) { .a { gap: 0; } }
            @media (min-width: 767px) { .b { gap: 0; } }
            @media (max-width: 600px) { .c { width: 44px; } }
          `,
        ),
      ),
    ).toEqual([
      "synthetic/bpBad.module.css:2 .a: write the phone breakpoint as (max-width: 767px), not 768px",
      "synthetic/bpBad.module.css:3 .b: write the phone breakpoint as (min-width: 768px), not 767px",
      "synthetic/bpBad.module.css:4 .c: move the 44px touch size (width) to @media (max-width: 767px), not @media (max-width: 600px)",
    ]);
    expect(
      findPhoneBreakpointOffenders(
        parseRules(
          "synthetic/bpClean.module.css",
          `
            @media (max-width: 767px) { .a { min-height: 44px; min-width: 44px; } }
            @media (min-width: 768px) { .b { gap: var(--space-3); } }
            @media (max-width: 480px) { .c { gap: var(--space-1); } }
          `,
        ),
      ),
    ).toEqual([]);
  });
});
