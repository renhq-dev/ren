import { describe, expect, it } from "vitest";
import {
  isNode,
  jsxAttributes,
  lineAt,
  memberPropertyName,
  parseTsModule,
  staticStringValue,
  unwrapExpr,
  walkWithAncestors,
  type AstNode,
} from "../test/ast";
import {
  OUTLINE_NONE_SHELL_ALLOWLIST,
  STATEFUL_SUBTREE_SUBJECT_ALLOWLIST,
} from "./cssInvariants/allowlists";
import {
  CSS_FILES,
  MATERIAL,
  NON_TEST_SOURCES,
  REDUCED_TRANSPARENCY,
  RULES,
  TOKENS,
  collectCssModuleDefaultImports,
  collectJsxOpeningElements,
  collectJsxTagNames,
  decl,
  hasPseudoElement,
  hasSelectorAttribute,
  hasStatefulFeature,
  isFeaturelessCompound,
  label,
  parseRules,
  parseSelectorTarget,
  parseSelectors,
  readExportedNumberConstant,
  resolveRuleSelectors,
  ruleKey,
  selectorCompounds,
  splitSelectorList,
  splitTopLevel,
  splitTopLevelTokens,
  subjectClasses,
  subjectCompound,
  walkSelector,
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
const OVERLAY_LAYERS: Readonly<Record<string, readonly string[]>> = {
  "src/components/ui/Overlay.module.css": [
    ".backdrop",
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
  ],
  "src/components/ui/DialogBackdrop.module.css": [".scrim"],
  "src/components/ui/SplitDialog.module.css": [".window", ".railGlass", ".windowRim"],
  "src/components/ui/FloatingGlass.module.css": [".frame", ".backdrop", ".content"],
  "src/components/ui/MicroGlass.module.css": [".shell", ".backdrop", ".content"],
  "src/components/ui/Notice.module.css": [
    ".floating",
    ".floatingSmoked",
    ".floatingInline",
    ".floatingGlass",
    ".floatingContent",
    ".floatingDanger",
  ],
  "src/components/timeline/TimelineSearchBar.module.css": [".bar", ".barGlass", ".barContent"],
  "src/components/shell/TooltipHost.module.css": [".positioner", ".tooltip", ".glass", ".content"],
  "src/components/shell/LinkPreview.module.css": [".preview", ".glass"],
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

function paintsFocusStroke([prop, val]: readonly [string, string]): boolean {
  if (prop === "box-shadow") return splitTopLevel(stripImportant(val)).some(boxShadowLayerPaints);
  const outline = /^outline(?:-(?:color|style|width))?$/;
  const border =
    /^border(?:-(?:top|right|bottom|left|block|inline)(?:-start|-end)?)?(?:-color|-width|-style)?$/;
  return (outline.test(prop) || border.test(prop)) && !isNonPaintingStrokeOrFill(val);
}

function paintsFocusRing(r: Rule): boolean {
  return r.entries.some(paintsFocusStroke);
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

type ClassRef = { file: string; token: string };

function fieldAttribute(node: AstNode, name: string) {
  const value = jsxAttributes(node).get(name)?.value;
  if (!isNode(value)) return undefined;
  return value.type === "JSXExpressionContainer" && isNode(value.expression)
    ? value.expression
    : value;
}

function fieldClasses(node: AstNode, modules: Map<string, string>): ClassRef[] {
  const collect = (raw: unknown): ClassRef[] => {
    if (!isNode(raw)) return [];
    const expr = unwrapExpr(raw);
    const parts =
      expr.type === "ArrayExpression"
        ? expr.elements
        : expr.type === "TemplateLiteral"
          ? expr.expressions
          : null;
    if (Array.isArray(parts)) return parts.flatMap(collect);
    if (expr.type !== "MemberExpression" || !isNode(expr.object)) return [];
    const file = typeof expr.object.name === "string" && modules.get(expr.object.name);
    const name = memberPropertyName(expr);
    return file && name ? [{ file, token: `.${name}` }] : [];
  };
  return collect(fieldAttribute(node, "class"));
}

const FORM = "src/components/ui/FormControls.module.css";
const SEARCH = "src/components/ui/SearchField.module.css";

function collectFields(sources: Readonly<Record<string, string>>) {
  const offenders: string[] = [];
  const shells = new Map<string, { tag: string; refs: ClassRef[] }[]>();
  for (const [file, source] of Object.entries(sources)) {
    if (!file.endsWith(".tsx") || !/<(?:input|textarea|select|SearchField)\b/.test(source))
      continue;
    const { program, modules } = collectCssModuleDefaultImports(file, source);
    walkWithAncestors(program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
      const tag = node.name.name;
      if (tag !== "input" && tag !== "textarea" && tag !== "select" && tag !== "SearchField")
        return;
      const type = fieldAttribute(node, "type");
      if (tag === "input" && type && /^(file|checkbox|radio)$/i.test(staticStringValue(type) ?? ""))
        return;
      const refs =
        tag === "SearchField" ? [{ file: SEARCH, token: ".input" }] : fieldClasses(node, modules);
      if (
        (tag === "input" || tag === "textarea") &&
        !file.startsWith("src/components/ui/") &&
        file !== "src/components/composer/ComposerInput.tsx" &&
        !refs.some(
          (ref) =>
            (ref.file === FORM && [".input", ".framedInput", ".textarea"].includes(ref.token)) ||
            (ref.file === SEARCH && ref.token === ".input") ||
            (tag === "textarea" &&
              file.startsWith("src/components/design/") &&
              ref.file === "src/components/composer/Composer.module.css" &&
              ref.token === ".input"),
        )
      ) {
        offenders.push(`${file}:${lineAt(source, node.start)} <${tag}>`);
      }
      for (const parent of ancestors) {
        if (
          parent.type !== "JSXElement" ||
          !isNode(parent.openingElement) ||
          parent.openingElement === node
        )
          continue;
        for (const shell of fieldClasses(parent.openingElement, modules)) {
          const key = `${shell.file} ${shell.token}`;
          const fields = shells.get(key) ?? [];
          fields.push({ tag: tag === "SearchField" ? "input" : tag, refs });
          shells.set(key, fields);
        }
      }
    });
  }
  return { offenders, shells };
}

const fields = collectFields(NON_TEST_SOURCES);

function fieldTokens(parts: readonly SelectorPartNode[]): string[] {
  return parts.flatMap((part) => {
    if (part.type === "pseudo" && (part.value === ":is" || part.value === ":where")) {
      return (part.nodes ?? []).flatMap((sel) => fieldTokens(subjectCompound(sel)));
    }
    return part.type === "class" || part.type === "tag" ? extractCompoundTokens([part]) : [];
  });
}

function clearsFieldOutline(rule: Rule, subject: readonly SelectorPartNode[]) {
  return (
    !isForcedColorsRule(rule) &&
    findClearedOutlineDecl(rule) &&
    subject.every(
      (p) =>
        p.type === "class" ||
        p.type === "tag" ||
        [":is", ":where", ":focus-visible", ":focus"].includes(p.value ?? ""),
    )
  );
}

function findCompositeRingOffenders(
  rules: readonly Rule[],
  shells: typeof fields.shells = new Map(),
) {
  const offenders = new Set<string>();
  const modules = Map.groupBy(
    rules
      .filter((r) => r.file.endsWith(".module.css"))
      .flatMap((rule) =>
        parseSelectors(rule.selector).map((sel) => {
          const subject = subjectCompound(sel);
          const parents = selectorCompounds(sel).slice(0, -1).flatMap(extractCompoundTokens);
          return {
            rule,
            sel,
            subject,
            parents,
            tokens: fieldTokens(subject),
            clears: clearsFieldOutline(rule, subject),
          };
        }),
      ),
    (s) => s.rule.file,
  );
  const isField = (token: string) =>
    /^(input|textarea|select)$|^\..*(input|textarea|select)(field)?$/i.test(token);
  for (const [file, selectors] of modules) {
    for (const { rule, sel, subject, tokens } of selectors) {
      if (!paintsFocusRing(rule)) continue;
      const within = subject.find((p) => p.type === "pseudo" && p.value === ":focus-within");
      const focused = subject
        .filter((p) => p.type === "pseudo" && p.value === ":has")
        .flatMap((p) => (p.nodes ?? []).flatMap(selectorCompounds).filter(compoundHasFocusVisible));
      if (!within && !focused.length) continue;
      const children = tokens.flatMap((t) => shells.get(`${file} ${t}`) ?? []);
      const scoped = selectors.filter((s) => s.parents.some((t) => tokens.includes(t)));
      const targets = new Set<string>(focused.flatMap(fieldTokens));
      if (!targets.size) {
        for (const child of children) targets.add(child.tag);
        for (const s of scoped) for (const t of s.tokens.filter(isField)) targets.add(t);
      }
      if (within && !focused.length) {
        const resting = sel.nodes
          .filter((p) => p !== within)
          .join("")
          .trim();
        if (splitSelectorList(rule.selector).includes(resting)) continue;
        if (
          rule.entries.some(
            (entry) =>
              paintsFocusStroke(entry) && /var\(\s*--(?:ring|accent)\s*[,)]/.test(entry[1]),
          )
        ) {
          offenders.add(`${label(rule)} colors the shell for every focused child`);
        }
      }
      for (const target of targets) {
        const bound = children.filter(
          (c) =>
            c.tag === target || c.refs.some((ref) => ref.file === file && ref.token === target),
        );
        if (!bound.length && !isField(target)) continue;
        const controls = bound.length ? bound : [{ tag: target, refs: [] }];
        for (const child of controls) {
          const local = new Set([target, child.tag]);
          for (const ref of child.refs) if (ref.file === file) local.add(ref.token);
          for (const [base, aliases] of Object.entries(CO_APPLIED_FOCUS_ALIASES[file] ?? {})) {
            if (aliases.includes(target)) local.add(base);
          }
          const matches = selectors.filter(
            (s) =>
              !hasPseudoElement(s.subject) &&
              (!s.parents.length || scoped.includes(s)) &&
              s.tokens.some((t) => local.has(t)),
          );
          for (const ref of child.refs) {
            if (ref.file === file) continue;
            for (const s of modules.get(ref.file) ?? []) {
              if (
                !s.parents.length &&
                !hasPseudoElement(s.subject) &&
                s.tokens.includes(ref.token)
              ) {
                matches.push(s);
              }
            }
          }
          for (const s of matches) {
            if (compoundHasFocusVisible(s.subject) && paintsFocusRing(s.rule)) {
              offenders.add(`${label(s.rule)} paints inside ${sel.toString().trim()}`);
            }
          }
          if (!matches.some((s) => s.clears))
            offenders.add(`${label(rule)} leaves the reset outline on ${target}`);
        }
      }
    }
  }
  return [...offenders];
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

function findWebkitTwinOrderOffenders(
  rules: readonly Rule[],
  webkitProp: string,
  standardProp: string,
): { offenders: string[]; checked: number } {
  const matched = rules.filter(
    (r) => r.file !== TOKENS && r.entries.some(([p]) => p === standardProp || p === webkitProp),
  );
  return {
    checked: matched.length,
    offenders: matched.filter((r) => !hasTwinBefore(r, webkitProp, standardProp)).map(label),
  };
}

function findTranslateBeforeTransformOffenders(rules: readonly Rule[]): string[] {
  return rules
    .filter((r) => {
      const translateAt = r.entries.findIndex(([p]) => p === "translate");
      const transformAt = r.entries.findIndex(([p]) => p === "transform");
      return translateAt >= 0 && transformAt > translateAt;
    })
    .map(label);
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
const DIALOG_TAG_SET = new Set(["Dialog", "SplitDialog"]);
const DL_TAG_SET = new Set(["dl", "dt", "dd"]);

function collectLocalDialogClassRefs(
  source: string,
  program: AstNode,
  modules: ReadonlyMap<string, string>,
  rootExpr: AstNode,
): { refs: Array<[string, string]>; unresolved: string[] } {
  const localConstMaps = new Map<string, AstNode[]>();
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const declStmt =
      isNode(stmt) && stmt.type === "ExportNamedDeclaration" && isNode(stmt.declaration)
        ? stmt.declaration
        : stmt;
    if (!isNode(declStmt) || declStmt.type !== "VariableDeclaration" || declStmt.kind !== "const") {
      continue;
    }
    for (const item of Array.isArray(declStmt.declarations) ? declStmt.declarations : []) {
      if (
        !isNode(item) ||
        !isNode(item.id) ||
        item.id.type !== "Identifier" ||
        !isNode(item.init)
      ) {
        continue;
      }
      const init = unwrapExpr(item.init);
      if (init.type !== "ObjectExpression" || !Array.isArray(init.properties)) continue;
      const values: AstNode[] = [];
      let allStatic = init.properties.length > 0;
      for (const prop of init.properties) {
        if (
          isNode(prop) &&
          (prop.type === "Property" || prop.type === "ObjectProperty") &&
          isNode(prop.value)
        ) {
          values.push(prop.value);
        } else {
          allStatic = false;
        }
      }
      if (allStatic && typeof item.id.name === "string") localConstMaps.set(item.id.name, values);
    }
  }

  const refs: Array<[string, string]> = [];
  const unresolved: string[] = [];
  const snippet = (node: AstNode) => source.slice(node.start, node.end).trim().replace(/\s+/g, " ");

  const visit = (raw: AstNode): void => {
    const node = unwrapExpr(raw);
    if (node.type === "Literal") {
      if (node.value === "" || node.value === null || node.value === false) return;
      if (typeof node.value === "string" && node.value.trim() === "") return;
      unresolved.push(snippet(node));
      return;
    }
    if (node.type === "Identifier" && node.name === "undefined") return;
    if (node.type === "TemplateLiteral") {
      const quasis = Array.isArray(node.quasis) ? node.quasis : [];
      for (const q of quasis) {
        const cooked = isNode(q) ? (q.value as { cooked?: unknown } | undefined)?.cooked : "";
        if (typeof cooked === "string" && cooked.trim() !== "") {
          unresolved.push(snippet(node));
          return;
        }
      }
      for (const expr of Array.isArray(node.expressions) ? node.expressions : []) {
        if (isNode(expr)) visit(expr);
      }
      return;
    }
    if (node.type === "ConditionalExpression") {
      if (isNode(node.consequent)) visit(node.consequent);
      if (isNode(node.alternate)) visit(node.alternate);
      return;
    }
    if (node.type === "LogicalExpression") {
      if (node.operator === "&&") {
        if (isNode(node.right)) visit(node.right);
        return;
      }
      if (node.operator === "||" || node.operator === "??") {
        if (isNode(node.left)) visit(node.left);
        if (isNode(node.right)) visit(node.right);
        return;
      }
    }
    if (node.type === "MemberExpression" && isNode(node.object)) {
      const obj = unwrapExpr(node.object);
      if (obj.type === "Identifier" && typeof obj.name === "string") {
        const moduleFile = modules.get(obj.name);
        if (moduleFile) {
          const prop = memberPropertyName(node);
          if (prop) refs.push([moduleFile, prop]);
          else unresolved.push(snippet(node));
          return;
        }
        const mapValues = localConstMaps.get(obj.name);
        if (mapValues) {
          for (const val of mapValues) visit(val);
          return;
        }
      }
    }
    unresolved.push(snippet(node));
  };

  visit(rootExpr);
  return { refs, unresolved };
}

function collectDirectStringValues(raw: AstNode): { values: string[]; hasUnresolved: boolean } {
  const values: string[] = [];
  let hasUnresolved = false;
  const visit = (node: AstNode): void => {
    const expr = unwrapExpr(node);
    const str = staticStringValue(expr);
    if (str !== null) {
      values.push(str);
      return;
    }
    if (
      (expr.type === "Literal" && (expr.value === null || expr.value === false)) ||
      (expr.type === "Identifier" && expr.name === "undefined")
    ) {
      return;
    }
    if (expr.type === "ConditionalExpression") {
      if (isNode(expr.consequent)) visit(expr.consequent);
      if (isNode(expr.alternate)) visit(expr.alternate);
      return;
    }
    if (expr.type === "LogicalExpression") {
      if (expr.operator === "&&") {
        if (isNode(expr.right)) visit(expr.right);
        return;
      }
      if (expr.operator === "||" || expr.operator === "??") {
        if (isNode(expr.left)) visit(expr.left);
        if (isNode(expr.right)) visit(expr.right);
        return;
      }
    }
    hasUnresolved = true;
  };
  visit(raw);
  return { values, hasUnresolved };
}

function findDialogShellOffenders(
  sources: Readonly<Record<string, string>>,
  rules: readonly Rule[],
  unresolvedAllowlist: ReadonlySet<string> = new Set(),
): string[] {
  const offenders = new Set<string>();
  for (const [file, source] of Object.entries(sources)) {
    if (!source.includes("<Dialog")) continue;
    const { program, modules } = collectCssModuleDefaultImports(file, source);
    for (const { attrs } of collectJsxOpeningElements(program, DIALOG_TAG_SET)) {
      const classAttr = attrs.get("class");
      if (!classAttr || !isNode(classAttr.value)) continue;
      const valueNode =
        classAttr.value.type === "JSXExpressionContainer" && isNode(classAttr.value.expression)
          ? classAttr.value.expression
          : classAttr.value;
      const { refs, unresolved } = collectLocalDialogClassRefs(source, program, modules, valueNode);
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

function findBareImgInsetShadowOffenders(rules: readonly Rule[]): string[] {
  return rules
    .filter(
      (r) =>
        r.file !== TOKENS &&
        targetsBareImg(r.selector) &&
        /inset/.test(r.decls.get("box-shadow") ?? ""),
    )
    .map(label);
}

function findLayeredFadingRimOffenders(rules: readonly Rule[]): string[] {
  return rules
    .filter(
      (r) =>
        r.file !== MATERIAL &&
        r.context.includes("@layer primitives") &&
        r.decls.has("transition") &&
        r.decls.get("transition")!.includes("opacity") &&
        isSimpleClassAfterSelector(r.selector),
    )
    .map(label);
}

function findSettingsDefinitionListStyleOffenders(rules: readonly Rule[]): string[] {
  return rules
    .filter(
      (r) => r.file.startsWith("src/components/settings/") && hasDefinitionListTag(r.selector),
    )
    .map(label);
}

const COMPOSITED_OVERLAY_PROPS = new Set(["transform", "opacity", "--go", "visibility", "none"]);

function findOverlayPaintTransitionOffenders(
  rules: readonly Rule[],
  layersByFile: Readonly<Record<string, readonly string[]>>,
): string[] {
  const targetsLayer = (part: string, layers: readonly string[]) =>
    layers.some((layer) => part.startsWith(layer) && !/^[\w-]/.test(part.slice(layer.length)));
  return rules.flatMap((r) => {
    const layers = layersByFile[r.file];
    if (!layers || !splitSelectorList(r.selector).some((part) => targetsLayer(part, layers))) {
      return [];
    }
    return r.entries
      .filter(([property]) => property === "transition" || property === "transition-property")
      .flatMap(([, value]) => splitTopLevel(value).map((layer) => layer.split(/\s+/)[0] ?? ""))
      .filter((property) => !COMPOSITED_OVERLAY_PROPS.has(property))
      .map((property) => `${label(r)} ${property}`);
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

const HOT_STATE_SUBTREE_ATTRS = new Set([
  "data-main-glide",
  "data-instant",
  "data-popover-exiting",
  "data-exiting",
  "data-catchable",
  "data-glide",
  "data-panel-glide",
  "data-swiping",
  "data-gliding",
  "data-hover-glide",
  "data-rail-gliding",
  "data-keyboard-flying",
]);
const BOOT_GLASS_STATE_FILES = new Set([
  "src/components/ui/MicroGlass.module.css",
  "src/components/ui/FloatingGlass.module.css",
  "src/components/ui/Overlay.module.css",
  "src/components/ui/DialogBackdrop.module.css",
]);
const BOOT_GLASS_STATE_ATTRS = new Set(["data-state", "data-motion"]);
const ROOT_RUNTIME_STATE_ATTRS = new Set(["data-window-active", "data-keyboard-open"]);
const BARE_HOT_TAGS = new Set(["button", "div", "span", "svg", "a", "li", "p", "label", "input"]);

function isConcreteCompound(compound: readonly SelectorPartNode[]): boolean {
  return compound.some((part) => {
    if (part.type === "class" || part.type === "id" || part.type === "attribute") return true;
    const pseudo = part.type === "pseudo" ? part.value?.toLowerCase() : undefined;
    if (pseudo === ":is" || pseudo === ":where" || pseudo === ":global") {
      const branches = part.nodes ?? [];
      return (
        branches.length > 0 &&
        branches.every((branch) => isConcreteCompound(subjectCompound(branch)))
      );
    }
    return false;
  });
}

function bareCompoundTags(compound: readonly SelectorPartNode[]): string[] {
  if (isConcreteCompound(compound)) return [];
  const tags: string[] = [];
  for (const part of compound) {
    if (part.type === "tag" && part.value) tags.push(part.value.toLowerCase());
    const pseudo = part.type === "pseudo" ? part.value?.toLowerCase() : undefined;
    if (pseudo === ":is" || pseudo === ":where" || pseudo === ":global") {
      for (const branch of part.nodes ?? []) {
        tags.push(...bareCompoundTags(subjectCompound(branch)));
      }
    }
  }
  return tags;
}

function compoundHasHover(compound: readonly SelectorPartNode[]): boolean {
  return compound.some((part) => {
    if (part.type !== "pseudo") return false;
    const pseudo = part.value?.toLowerCase();
    if (pseudo === ":hover") return true;
    if (pseudo === ":is" || pseudo === ":where" || pseudo === ":global") {
      return (part.nodes ?? []).some((branch) =>
        selectorCompounds(branch).some((inner) => compoundHasHover(inner)),
      );
    }
    return false;
  });
}

function compoundHasAttrIn(
  compound: readonly SelectorPartNode[],
  attrs: ReadonlySet<string>,
): string | null {
  for (const part of compound) {
    if (part.type === "attribute" && part.attribute && attrs.has(part.attribute)) {
      return part.attribute;
    }
    const pseudo = part.type === "pseudo" ? part.value?.toLowerCase() : undefined;
    if (pseudo === ":is" || pseudo === ":where" || pseudo === ":global") {
      for (const branch of part.nodes ?? []) {
        for (const inner of selectorCompounds(branch)) {
          const hit = compoundHasAttrIn(inner, attrs);
          if (hit) return hit;
        }
      }
    }
  }
  return null;
}

function findHotPathInvalidatorOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file.startsWith("src/components/design/")) continue;
    for (const sel of resolveRuleSelectors(r)) {
      const compounds = selectorCompounds(sel);
      if (compounds.length < 2) continue;
      const subject = compounds.at(-1);
      if (!subject || isConcreteCompound(subject)) continue;
      const ancestors = compounds.slice(0, -1);
      const tags = bareCompoundTags(subject);
      const isFeatureless = tags.length === 0;
      const bareHotTag = tags.find((tag) => BARE_HOT_TAGS.has(tag));

      if (ancestors.some((c) => compoundHasHover(c))) {
        if (isFeatureless || bareHotTag) {
          offenders.push(
            `${r.file}:${r.line} :hover -> ${isFeatureless ? "featureless subject" : `bare <${bareHotTag}>`}`,
          );
        }
      }

      for (const ancestor of ancestors) {
        const hotAttr = compoundHasAttrIn(ancestor, HOT_STATE_SUBTREE_ATTRS);
        if (hotAttr && (isFeatureless || bareHotTag)) {
          offenders.push(
            `${r.file}:${r.line} [${hotAttr}] -> ${isFeatureless ? "featureless subject" : `bare <${bareHotTag}>`}`,
          );
          break;
        }
        const bootAttr = BOOT_GLASS_STATE_FILES.has(r.file)
          ? compoundHasAttrIn(ancestor, BOOT_GLASS_STATE_ATTRS)
          : null;
        if (bootAttr && isFeatureless) {
          offenders.push(`${r.file}:${r.line} [${bootAttr}] -> featureless subject`);
          break;
        }
      }

      for (const ancestor of ancestors) {
        const rootAttr = compoundHasAttrIn(ancestor, ROOT_RUNTIME_STATE_ATTRS);
        if (rootAttr && (isFeatureless || bareHotTag)) {
          offenders.push(
            `${r.file}:${r.line} [${rootAttr}] -> ${isFeatureless ? "featureless subject" : `bare <${bareHotTag}>`}`,
          );
          break;
        }
      }
    }
  }
  return offenders;
}

function compoundHasHasPseudo(parts: readonly SelectorPartNode[]): boolean {
  for (const part of parts) {
    if (part.type !== "pseudo") continue;
    const pseudo = part.value?.toLowerCase();
    if (pseudo === ":has") return true;
    if (pseudo === ":is" || pseudo === ":where" || pseudo === ":not" || pseudo === ":global") {
      if ((part.nodes ?? []).some((inner) => selectorCompounds(inner).some(compoundHasHasPseudo))) {
        return true;
      }
    }
  }
  return false;
}

function selectorHasUniversalInsideHas(sel: SelectorNode): boolean {
  let found = false;
  const walk = (node: SelectorNode, inHas: boolean): void => {
    for (const part of node.nodes) {
      if (found) return;
      if (inHas && part.type === "universal") {
        found = true;
        return;
      }
      const isHas = part.type === "pseudo" && part.value?.toLowerCase() === ":has";
      for (const inner of part.nodes ?? []) {
        walk(inner, inHas || isHas);
      }
    }
  };
  walk(sel, false);
  return found;
}

function findHasUniversalOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file.startsWith("src/components/design/")) continue;
    for (const sel of resolveRuleSelectors(r)) {
      const selStr = sel.toString().trim();
      const compounds = selectorCompounds(sel);
      const subject = compounds.at(-1) ?? [];
      const ancestors = compounds.slice(0, -1);
      if (isFeaturelessCompound(subject)) {
        if (ancestors.some(compoundHasHasPseudo)) {
          offenders.push(`${r.file}:${r.line} :has(...) -> featureless subject: ${selStr}`);
          continue;
        }
        if (compoundHasHasPseudo(subject)) {
          offenders.push(`${r.file}:${r.line} bare :has(...) featureless subject: ${selStr}`);
          continue;
        }
      }
      if (selectorHasUniversalInsideHas(sel)) {
        offenders.push(`${r.file}:${r.line} :has(...) universal wildcard: ${selStr}`);
      }
    }
  }
  return offenders;
}

function findNthOfSelectorOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file.startsWith("src/components/design/")) continue;
    for (const sel of resolveRuleSelectors(r)) {
      const selStr = sel.toString().trim();
      let matched = false;
      walkSelector(sel, (part) => {
        if (matched || part.type !== "pseudo") return;
        const pseudo = part.value?.toLowerCase();
        if (
          (pseudo === ":nth-child" || pseudo === ":nth-last-child") &&
          /\bof\b/i.test(part.toString())
        ) {
          matched = true;
        }
      });
      if (matched) offenders.push(`${r.file}:${r.line} :nth-child(... of S): ${selStr}`);
    }
  }
  return offenders;
}

const NTH_FORMULA_PSEUDOS = new Set([
  ":nth-child",
  ":nth-last-child",
  ":nth-of-type",
  ":nth-last-of-type",
]);

function walkSiblingCombinators(
  sel: SelectorNode,
  visit: (combinator: string, nextParts: SelectorPartNode[]) => void,
): void {
  const visitSelector = (node: SelectorNode) => {
    for (let i = 0; i < node.nodes.length; i++) {
      const part = node.nodes[i];
      if (!part) continue;
      if (part.type === "combinator" && (part.value === "+" || part.value === "~")) {
        const nextParts: SelectorPartNode[] = [];
        for (let j = i + 1; j < node.nodes.length; j++) {
          const next = node.nodes[j];
          if (!next || next.type === "combinator") break;
          nextParts.push(next);
        }
        visit(part.value, nextParts);
      }
      if (part.type === "pseudo" && NTH_FORMULA_PSEUDOS.has(part.value?.toLowerCase() ?? "")) {
        continue;
      }
      for (const inner of part.nodes ?? []) visitSelector(inner);
    }
  };
  visitSelector(sel);
}

function findSiblingUniversalOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file.startsWith("src/components/design/")) continue;
    for (const sel of resolveRuleSelectors(r)) {
      const selStr = sel.toString().trim();
      const matched: string[] = [];
      walkSiblingCombinators(sel, (combinator, nextParts) => {
        if (matched.length === 0 && nextParts.length > 0 && isFeaturelessCompound(nextParts)) {
          matched.push(combinator);
        }
      });
      if (matched[0]) {
        offenders.push(`${r.file}:${r.line} ${matched[0]} featureless sibling: ${selStr}`);
      }
    }
  }
  return offenders;
}

function selectorHasStatefulFeaturelessChain(sel: SelectorNode): boolean {
  const compounds = selectorCompounds(sel);
  if (compounds.length >= 2) {
    const subject = compounds.at(-1) ?? [];
    const ancestors = compounds.slice(0, -1);
    if (isFeaturelessCompound(subject) && ancestors.some(hasStatefulFeature)) {
      return true;
    }
  }
  for (const compound of compounds) {
    for (const part of compound) {
      if (part.type !== "pseudo") continue;
      const pseudo = part.value?.toLowerCase();
      if (pseudo === ":not" || pseudo === ":where" || pseudo === ":is") {
        if ((part.nodes ?? []).some(selectorHasStatefulFeaturelessChain)) return true;
      }
    }
  }
  return false;
}

function findStatefulWholeSubtreeSubjectOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const r of rules) {
    if (r.file.startsWith("src/components/design/")) continue;
    const matchedSelectors: string[] = [];
    for (const sel of resolveRuleSelectors(r)) {
      if (selectorHasStatefulFeaturelessChain(sel)) {
        matchedSelectors.push(sel.toString().trim());
      }
    }
    if (matchedSelectors.length === 0) continue;
    const key = ruleKey(r);
    if (allowlist.has(key)) {
      used.add(key);
    } else {
      for (const selStr of matchedSelectors) {
        offenders.push(`${r.file}:${r.line} stateful ancestor -> featureless subject: ${selStr}`);
      }
    }
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

const TOP_LEVEL_POINTER_EVENTS_FILES = new Set([
  "src/App.module.css",
  "src/components/topBar/TopChrome.module.css",
  "src/components/topBar/ThreadTitleMenu.module.css",
  "src/components/sidebar/ThreadList.module.css",
  "src/components/media/MediaViewer.module.css",
  "src/components/ui/Overlay.module.css",
  "src/components/ui/DialogBackdrop.module.css",
]);

function findRawOverlayPointerEventsAutoOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (r.file.startsWith("src/components/design/")) continue;
    const pe = r.decls.get("pointer-events");
    if (pe !== "auto") continue;
    if (TOP_LEVEL_POINTER_EVENTS_FILES.has(r.file)) {
      if (r.file === "src/components/ui/Overlay.module.css" && r.selector.includes(".popover")) {
        offenders.push(`${label(r)} pointer-events: auto (use var(--overlay-pe, auto))`);
      }
      continue;
    }
    offenders.push(`${label(r)} pointer-events: auto (use var(--overlay-pe, auto))`);
  }
  return offenders;
}

describe("CSS browser, minifier, and perf invariants", () => {
  it("writes the phone breakpoint and touch sizes only as the shared media query", () => {
    expect(
      findPhoneBreakpointOffenders(RULES),
      `Use @media (max-width: ${MOBILE_BREAKPOINT - 1}px) for phone and 44px touch-target queries and @media (min-width: ${MOBILE_BREAKPOINT}px) for desktop queries (from MOBILE_BREAKPOINT in src/lib/platform/media.ts)`,
    ).toEqual([]);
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

  it("keeps shimmer keyframe travel aligned with tokens.css", () => {
    const repeatPx = Number.parseFloat(decl(TOKENS, ":root", "--shimmer-repeat") ?? "");
    expect(
      repeatPx,
      "Define a positive --shimmer-repeat length on :root in src/styles/tokens.css",
    ).toBeGreaterThan(0);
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

  it("pairs -webkit-backdrop-filter, -webkit-mask-image, and -webkit-user-select before their standard twins, pairs touch-callout with selectable text, and protects buttons and safe-area tokens", () => {
    const backdrop = findWebkitTwinOrderOffenders(
      RULES,
      "-webkit-backdrop-filter",
      "backdrop-filter",
    );
    expect(
      backdrop.checked,
      `Expected at least one backdrop-filter rule outside ${TOKENS} to verify -webkit-backdrop-filter pairing`,
    ).toBeGreaterThan(0);
    expect(
      backdrop.offenders,
      "Declare -webkit-backdrop-filter immediately before backdrop-filter with the exact same value",
    ).toEqual([]);

    const masks = findWebkitTwinOrderOffenders(RULES, "-webkit-mask-image", "mask-image");
    expect(
      masks.checked,
      `Expected at least one mask-image rule outside ${TOKENS} to verify -webkit-mask-image pairing`,
    ).toBeGreaterThan(0);
    expect(
      masks.offenders,
      "Declare -webkit-mask-image immediately before mask-image with the exact same value",
    ).toEqual([]);

    const userSelect = findWebkitTwinOrderOffenders(RULES, "-webkit-user-select", "user-select");
    expect(userSelect.checked).toBeGreaterThan(0);
    expect(
      userSelect.offenders,
      "Declare -webkit-user-select immediately before user-select with the exact same value",
    ).toEqual([]);

    const missingTouchCallout = RULES.filter(
      (r) =>
        r.file.endsWith(".module.css") &&
        r.decls.get("user-select") === "text" &&
        r.decls.get("-webkit-touch-callout") !== "default",
    ).map(label);
    expect(
      missingTouchCallout,
      "Pair user-select: text in CSS modules with -webkit-touch-callout: default so iOS Safari long-press copy stays enabled",
    ).toEqual([]);

    const buttonReset = RULES.find(
      (r) => r.file === "src/styles/reset.css" && r.selector === "button",
    );
    expect(buttonReset?.decls.get("-webkit-user-select")).toBe("none");
    expect(buttonReset?.decls.get("user-select")).toBe("none");
    expect(buttonReset?.decls.get("-webkit-touch-callout")).toBe("none");

    const rawSafeTop = RULES.filter(
      (r) =>
        r.file !== "src/styles/base.css" &&
        r.entries.some(([, val]) => /env\(\s*safe-area-inset-top\b/.test(val)),
    ).map(label);
    expect(
      rawSafeTop,
      "Use var(--safe-top) instead of raw env(safe-area-inset-top) outside src/styles/base.css",
    ).toEqual([]);

    const menuHeightWithoutBottomSafe = RULES.filter(
      (r) =>
        (r.file === "src/components/shell/ContextMenu.module.css" ||
          r.file === "src/components/sidebar/ThreadList.module.css") &&
        Boolean(r.decls.get("max-height")?.includes("var(--safe-top)")) &&
        !r.decls.get("max-height")?.includes("var(--safe-bottom)"),
    ).map(label);
    expect(
      menuHeightWithoutBottomSafe,
      "Subtract var(--safe-bottom) alongside var(--safe-top) in fixed menu max-height calculations",
    ).toEqual([]);
  });

  it("never declares translate before transform in the same rule (production minifier trap)", () => {
    expect(
      findTranslateBeforeTransformOffenders(RULES),
      "Declare transform before translate (or use transform only) to avoid the production CSS minifier reordering trap",
    ).toEqual([]);
  });

  it("never combines box-shadow and backdrop-filter on non-round corner-shape surfaces", () => {
    expect(
      findCornerShapeBlurShadowViolations(RULES),
      "Separate backdrop-filter and box-shadow onto distinct layers (e.g. FloatingGlass/Overlay backdrop vs shell layers) on non-round corner-shape surfaces",
    ).toEqual([]);
  });

  it("never combines non-round corner-shape, outer box-shadow, overflow clipping, and compositing on the same surface", () => {
    expect(findCornerShapeClipShadowViolations(RULES)).toEqual([]);
  });

  it("bans bare img inset shadows, plus-lighter in TS, layered fading rims, and resets blur/rim/bevel under reduced transparency", () => {
    expect(
      findBareImgInsetShadowOffenders(RULES),
      "Apply inset box-shadow to a wrapper or pseudo-element rather than directly on an <img> element",
    ).toEqual([]);
    expect(
      Object.entries(NON_TEST_SOURCES)
        .filter(([, s]) => s.includes("plus-lighter"))
        .map(([f]) => f),
      "Do not use plus-lighter in TS/TSX; use standard color tokens from src/styles/tokens.css",
    ).toEqual([]);

    expect(
      findLayeredFadingRimOffenders(RULES),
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
      "--glass-header-blur",
      "--glass-smoked-blur",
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
  });

  it("leaves the dialog shell to Dialog: callers pick a tone and a size, and never paint or size the panel", () => {
    expect(
      findDialogShellOffenders(NON_TEST_SOURCES, RULES),
      'Configure <Dialog> via tone="raised"|"canvas"|"surface" (src/components/ui/Dialog.tsx) and --dialog-w/--dialog-h tokens instead of painting background/border/box-shadow/width on the panel class',
    ).toEqual([]);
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
    expect(
      findSettingsDefinitionListStyleOffenders(RULES),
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
        const resolved = collectDirectStringValues(valueNode);
        return resolved.values.includes("glass") || resolved.hasUnresolved;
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
        "src/components/ui/Notice.module.css",
        ".floatingSmoked",
        "FloatingGlass.module.css",
      ),
      SHARED_FLOAT_HINT,
    ).toBe(true);
    expect(
      composesFrom(
        "src/components/ui/Notice.module.css",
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
      missing("src/components/timeline/Timeline.module.css", [
        ".jumpBtn",
        '.jumpBtn[data-state="open"]',
      ]),
      REDUCED_MOTION_HINT,
    ).toEqual([]);
    expect(
      composesFrom(
        "src/components/shell/TooltipHost.module.css",
        ".tooltip",
        "MicroGlass.module.css",
      ),
      SHARED_FLOAT_HINT,
    ).toBe(true);
    expect(
      composesFrom(
        "src/components/shell/LinkPreview.module.css",
        ".preview",
        "MicroGlass.module.css",
      ),
      SHARED_FLOAT_HINT,
    ).toBe(true);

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
      findOverlayPaintTransitionOffenders(RULES, OVERLAY_LAYERS),
      "Transition only composited properties (transform, opacity, --go, visibility) on overlay layers in OVERLAY_LAYERS",
    ).toEqual([]);
  });

  it("blocks hot-path Blink whole-subtree and document-wide bare-tag CSS invalidators", () => {
    expect(
      findHotPathInvalidatorOffenders(RULES),
      "Use a concrete class or data attribute instead of featureless (*, :last-child) or bare-tag (button/div/span/svg) subjects under :hover, hot state attributes, [data-window-active], or [data-keyboard-open]",
    ).toEqual([]);
  });

  it("blocks Blink whole-subtree invalidators across src CSS (:has universal, :nth-child of S, sibling universal, and stateful featureless subjects)", () => {
    expect(
      findHasUniversalOffenders(RULES),
      "Target a concrete class/tag/attribute instead of :has(...) > * or bare :has(...) universal subjects",
    ).toEqual([]);
    expect(
      findNthOfSelectorOffenders(RULES),
      "Avoid :nth-child(... of S) and :nth-last-child(... of S) selectors that force whole-sibling-list invalidation",
    ).toEqual([]);
    expect(
      findSiblingUniversalOffenders(RULES),
      "Target concrete sibling classes/attributes instead of + * or ~ * universal sibling selectors",
    ).toEqual([]);
    const stateful = findStatefulWholeSubtreeSubjectOffenders(
      RULES,
      STATEFUL_SUBTREE_SUBJECT_ALLOWLIST,
    );
    expect(
      stateful.offenders,
      "Target concrete classes/attributes/tags instead of featureless subjects (*, :first-child, :last-child, :not(...)) under stateful ancestors",
    ).toEqual([]);
    expect(
      stateful.stale,
      "Remove stale entries from STATEFUL_SUBTREE_SUBJECT_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
    ).toEqual([]);
  });

  it("routes reusable component pointer-events: auto rules through --overlay-pe so exiting overlays stay non-interactive without universal selectors", () => {
    expect(
      findRawOverlayPointerEventsAutoOffenders(RULES),
      "Use pointer-events: var(--overlay-pe, auto) on reusable components so exiting popovers/dialogs/sheets block clicks without universal * selectors",
    ).toEqual([]);
  });

  it("enforces transform/opacity keyframes and #root height transition ban", () => {
    for (const r of RULES) {
      if (!r.selector.includes("#root")) continue;
      const badTransitions = r.entries
        .filter(([key, value]) => key.startsWith("transition") && /height/.test(value))
        .map(([key, value]) => `${label(r)}: ${key}: ${value}`);
      expect(badTransitions, "Never transition height on #root").toEqual([]);
    }
    for (const r of RULES.filter((r) => r.context.some((c) => c.startsWith("@keyframes ")))) {
      for (const [property] of r.entries)
        expect(
          ["opacity", "transform"],
          `${label(r)}: animate only opacity and transform inside @keyframes so animations stay composited`,
        ).toContain(property);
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

  it("firewalls runtime timeline and keyboard custom properties on .column and .list and keeps drawer/sidebar offscreen without inherited style invalidators", () => {
    const TIMELINE_CSS = "src/components/timeline/Timeline.module.css";
    const THREAD_LIST_CSS = "src/components/sidebar/ThreadList.module.css";
    const APP_CSS = "src/App.module.css";
    const BASE_CSS = "src/styles/base.css";
    const TIMELINE_FIREWALL_VARS = [
      "--timeline-pad-top",
      "--timeline-clearance",
      "--timeline-notice-height",
      "--timeline-notice-inset",
      "--timeline-height",
      "--timeline-notice-limit",
      "--notice-top",
      "--notice-shift",
      "--composer-drop",
      "--composer-lift",
      "--vv-height",
      "--vv-top",
      "--root-height",
      "--safe-bottom",
    ] as const;
    for (const name of TIMELINE_FIREWALL_VARS) {
      expect(
        decl(TIMELINE_CSS, ".column", name),
        `Reset ${name}: 0px on .column in ${TIMELINE_CSS} so content modules cannot inherit runtime timeline or viewport offsets`,
      ).toBe("0px");
    }
    expect(
      decl(TIMELINE_CSS, ".column", "--edge-fade-bottom-bg"),
      `Reset --edge-fade-bottom-bg: none on .column in ${TIMELINE_CSS}`,
    ).toBe("none");

    for (const name of ["--vv-height", "--vv-top", "--root-height", "--safe-bottom"] as const) {
      expect(
        decl(THREAD_LIST_CSS, ".list", name),
        `Reset ${name}: 0px on .list in ${THREAD_LIST_CSS} so sidebar rows never recalc on virtual keyboard updates`,
      ).toBe("0px");
    }
    expect(
      decl(THREAD_LIST_CSS, ".list", "--edge-fade-bottom-bg"),
      `Reset --edge-fade-bottom-bg: none on .list in ${THREAD_LIST_CSS}`,
    ).toBe("none");

    const RIGHT_SIDEBAR_CSS = "src/components/rightSidebar/RightSidebar.module.css";
    const SETTINGS_LIST_CSS = "src/components/ui/SettingsList.module.css";
    for (const [file, sel] of [
      [RIGHT_SIDEBAR_CSS, ".root"],
      [SETTINGS_LIST_CSS, ".list"],
    ] as const) {
      for (const name of ["--vv-height", "--vv-top", "--root-height", "--safe-bottom"] as const) {
        expect(
          decl(file, sel, name),
          `Reset ${name}: 0px on ${sel} in ${file} so subtree rows never recalc on virtual keyboard updates`,
        ).toBe("0px");
      }
      expect(
        decl(file, sel, "--edge-fade-bottom-bg"),
        `Reset --edge-fade-bottom-bg: none on ${sel} in ${file}`,
      ).toBe("none");
    }

    for (const prop of [
      "--timeline-notice-height",
      "--timeline-notice-inset",
      "--timeline-height",
      "--timeline-pad-top",
      "--timeline-notice-limit",
      "--global-notice-clear",
    ]) {
      const rule = RULES.find((r) => r.file === TOKENS && r.selector === `@property ${prop}`);
      expect(
        rule?.decls.get("inherits"),
        `Register @property ${prop} with inherits: false in ${TOKENS} so timeline notice/search updates never walk .column`,
      ).toBe("false");
    }

    for (const sel of [".scroll", ".column"] as const) {
      for (const prop of ["padding", "padding-top", "margin", "margin-top"] as const) {
        expect(
          decl(TIMELINE_CSS, sel, prop) ?? "",
          `Keep ${sel} ${prop} in ${TIMELINE_CSS} independent of --timeline-notice-* so floating notices never shift the timeline`,
        ).not.toMatch(/--timeline-notice-/);
      }
    }

    const OFFSET_VARS = [
      "--timeline-pad-top",
      "--timeline-clearance",
      "--timeline-notice-gap",
      "--timeline-notice-inset",
      "--timeline-height",
      "--notice-top",
      "--notice-shift",
    ] as const;
    const READ_RE = new RegExp(`var\\(\\s*(${OFFSET_VARS.join("|")})(?:\\s*,|\\s*\\))`);
    const allowedFiles = new Set([APP_CSS, "src/components/timeline/TimelineSearchBar.module.css"]);
    const allowedTimeline = new Set([
      ".wrap",
      ".scroll",
      ".scroll[data-search-open]",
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
      "Do not read runtime timeline offset vars outside App/Timeline/TimelineSearchBar",
    ).toEqual([]);

    const timelineVvReaders = RULES.filter(
      (r) =>
        r.file.startsWith("src/components/timeline/") &&
        r.file !== TIMELINE_CSS &&
        r.entries.some(([, value]) => /var\(\s*--vv-height(?:\s*,|\s*\))/.test(value)),
    ).map(label);
    expect(
      timelineVvReaders,
      "Do not read --vv-height inside timeline content modules shielded by .column",
    ).toEqual([]);

    const rootComposerVars = RULES.filter(
      (r) =>
        (r.decls.has("--composer-drop") || r.decls.has("--composer-lift")) &&
        splitSelectorList(r.selector).some((sel) =>
          /^(?::root|#root)(?:\[[^\]]*\])*$/.test(sel.replace(/:global\(([^)]+)\)/g, "$1").trim()),
        ),
    ).map(label);
    expect(
      rootComposerVars,
      "Scope --composer-drop and --composer-lift to consumers instead of :root or #root",
    ).toEqual([]);

    const rootSafeBottomOnKeyboard = RULES.filter(
      (r) =>
        r.file === BASE_CSS &&
        r.selector === ':root[data-keyboard-open="true"]' &&
        r.decls.has("--safe-bottom"),
    ).map(label);
    expect(
      rootSafeBottomOnKeyboard,
      "Scope keyboard --safe-bottom overrides to body/#root rather than :root",
    ).toEqual([]);

    expect(
      decl(APP_CSS, ".shell", "--stage-bottom"),
      `Keep --stage-bottom off .shell in ${APP_CSS} so --safe-bottom changes do not cascade through .shell`,
    ).toBeUndefined();

    const normalAppRules = RULES.filter(
      (r) => r.file === APP_CSS && !r.context.some((c) => c.includes("prefers-reduced-motion")),
    );
    const drawerRule = normalAppRules.find((r) => r.selector === ".leftSidebar.isDrawer");
    const drawerOpenRule = normalAppRules.find(
      (r) => r.selector === ".leftSidebar.isDrawer.isOpen",
    );
    const collapsedDesktopRule = normalAppRules.find(
      (r) => r.selector === ".pane:not(.isDrawer):not(.isOpen):not([data-glide])",
    );
    expect(drawerRule?.decls.get("visibility")).toBeUndefined();
    expect(drawerRule?.decls.get("app-region")).toBe("no-drag");
    expect(drawerOpenRule?.decls.get("app-region")).toBeUndefined();
    expect(collapsedDesktopRule?.decls.get("visibility")).toBeUndefined();
    expect(collapsedDesktopRule?.decls.get("pointer-events")).toBeUndefined();
  });
});

describe("spring parity and compositor guardrails", () => {
  it("bans non-0s box-shadow transitions across all CSS modules regardless of token order", () => {
    expect(
      findBoxShadowTransitionOffenders(RULES),
      "Never animate box-shadow with a non-0s duration in CSS modules; use opacity/transform or a 0s delayed switch",
    ).toEqual([]);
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
  });

  it("routes text controls through shared field styles", () => {
    expect(fields.offenders, "Use FormControls, SearchField or the shared composer field").toEqual(
      [],
    );
  });

  it("gives composite fields a single focus ring", () => {
    expect(
      findCompositeRingOffenders(RULES, fields.shells),
      "Clear the inner outline and paint the shell with :has(...:focus-visible)",
    ).toEqual([]);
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
      "Remove stale entries from OUTLINE_NONE_SHELL_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
    ).toEqual([]);
    expect(
      findFocusOutlineTransitionOffenders(RULES),
      "Do not animate outline, outline-width, or outline-offset so keyboard focus rings stay instantaneous",
    ).toEqual([]);
    expect(
      findHoverOnlyRevealWithoutFocusOffenders(RULES),
      "Pair every hover-only opacity: 0 or color: transparent action reveal with a :focus-within or :focus-visible reveal for keyboard parity",
    ).toEqual([]);
  });

  it("scans a non-empty set of CSS files and parsed rules", () => {
    expect(CSS_FILES.length).toBeGreaterThan(0);
    expect(RULES.length).toBeGreaterThan(0);
  });
});

describe("cssInvariants detector non-vacuity", () => {
  it("rejects the Swarm double ring and an uncleared reset outline independently", () => {
    const file = "s/SwarmDialog.module.css";
    const check = (css: string) => findCompositeRingOffenders(parseRules(file, css));
    expect(
      check(`.field:focus-within { border-color: var(--ring); }
.field input { outline: none; }
.field input:focus-visible { outline: 2px solid var(--ring); }`),
    ).toEqual([
      `${file}:1 .field:focus-within colors the shell for every focused child`,
      `${file}:3 .field input:focus-visible paints inside .field:focus-within`,
    ]);
    expect(
      check(`.field:has(input:focus-visible) { box-shadow: inset 0 0 0 1px var(--ring); }
.field input { border: none; }
.other input, .field input:hover { outline: none; }`),
    ).toEqual([`${file}:1 .field:has(input:focus-visible) leaves the reset outline on input`]);
    expect(
      check(`.field:focus-within { border: 1px solid var(--accent); }
.field input { outline: none; }`),
    ).toEqual([`${file}:1 .field:focus-within colors the shell for every focused child`]);
  });

  it("checks each target and ignores independent states, sibling controls and hover reveals", () => {
    const file = "s/Field.module.css";
    const rules = parseRules(
      file,
      `.frame:has(> .framedInput:focus-visible)::after { box-shadow: inset 0 0 0 2px var(--ring); }
.framedInput { outline: none; }
.framedInput:focus-visible { box-shadow: inset 0 0 0 1px var(--ring); }
.frame:focus-within { border-color: var(--border-strong); }
.frame :is(textarea, select) { background: transparent; }
.frame textarea { outline: 0; }
.frame button:focus-visible { outline: 2px solid var(--ring); }
.frame[data-active]::before, .frame[data-active]:focus-within::before { border-color: var(--accent); }
.frame:focus-within .action { opacity: 1; }
.other:has(.input:focus-visible) { border-color: transparent; }`,
    );
    expect(findCompositeRingOffenders(rules)).toEqual([
      `${file}:3 .framedInput:focus-visible paints inside .frame:has(> .framedInput:focus-visible)::after`,
      `${file}:4 .frame:focus-within leaves the reset outline on select`,
    ]);
  });

  it("follows an arbitrary inner class to its JSX field and shared outline reset", () => {
    const file = "src/components/board/Note.module.css";
    const { shells } = collectFields({
      "src/components/board/Note.tsx": `import form from "../ui/FormControls.module.css";
import s from "./Note.module.css";
const view = <div class={s.frame}><input class={[s.editor, form.framedInput]} /></div>`,
    });
    const rules = parseRules(
      file,
      ".frame:has(.editor:focus-visible) { border-color: var(--ring); }",
    );
    expect(findCompositeRingOffenders(rules, shells)).toEqual([
      `${file}:1 .frame:has(.editor:focus-visible) leaves the reset outline on .editor`,
    ]);
    const shared = parseRules(
      "src/components/ui/FormControls.module.css",
      ".framedInput { outline: none; }",
    );
    expect(findCompositeRingOffenders([...rules, ...shared], shells)).toEqual([]);
  });

  it("rejects a shared input that paints its own ring inside a feature shell", () => {
    const rules = [
      ...parseRules(
        "src/components/board/Note.module.css",
        ".frame:has(input:focus-visible) { border-color: var(--ring); }",
      ),
      ...parseRules(
        FORM,
        `.input, .framedInput { outline: none; }
.input:focus-visible { box-shadow: inset 0 0 0 1px var(--ring); }
.other .framedInput:focus-visible, .framedInput:focus-visible::after { outline: 2px solid var(--ring); }`,
      ),
    ];
    const check = (name: string) => {
      const { shells } = collectFields({
        "src/components/board/Note.tsx": `import form from "../ui/FormControls.module.css";
import s from "./Note.module.css";
const view = <div class={s.frame}><input class={form.${name}} /></div>`,
      });
      return findCompositeRingOffenders(rules, shells);
    };
    expect(check("input")).toEqual([
      `${FORM}:2 .input:focus-visible paints inside .frame:has(input:focus-visible)`,
    ]);
    expect(check("framedInput")).toEqual([]);
  });

  it("resolves field classes from imports on the control, including aliases and mixed classes", () => {
    const file = "src/components/board/Note.tsx";
    const { offenders } = collectFields({
      [file]: `import fields from "../ui/FormControls.module.css";
import form from "./FormControls.module.css";
const view = <>
<input />
<input type={secret ? "password" : "text"} class={form.input} />
<textarea class={fields.hint} />
<input type="file" /><input type={"checkbox"} /><input type="radio" />
<input class={[form.input, fields.framedInput]} />
<textarea class={\`\${fields.textarea} \${form.area}\`} />
</>`,
      "src/components/ui/Control.tsx": "const view = <input />",
      "src/components/composer/ComposerInput.tsx": "const view = <textarea />",
    });
    expect(offenders).toEqual([`${file}:4 <input>`, `${file}:5 <input>`, `${file}:6 <textarea>`]);
  });

  it("catches WebKit corner-shape hazards, -webkit- twin drift, translate-before-transform, focus rings, and hover-only reveals", () => {
    const clip = parseRules(
      "s/clip.module.css",
      ".bad { corner-shape: superellipse(1.55); overflow: hidden; box-shadow: var(--shadow-window); will-change: transform; } .ok { corner-shape: superellipse(1.55); overflow: visible; box-shadow: var(--shadow-window); will-change: transform; }",
    );
    expect(findCornerShapeClipShadowViolations(clip)).toEqual(["s/clip.module.css .bad"]);

    const blur = parseRules(
      "s/blur.module.css",
      ".bad { corner-shape: superellipse(1.55); backdrop-filter: blur(8px); box-shadow: var(--shadow-window); } .pill { border-radius: var(--radius-full); backdrop-filter: blur(8px); box-shadow: var(--shadow-window); }",
    );
    expect(findCornerShapeBlurShadowViolations(blur)).toEqual(["s/blur.module.css .bad"]);

    const twins = parseRules(
      "s/twin.module.css",
      ".badB { backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); } .okB { -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); } .badM { mask-image: linear-gradient(#000, transparent); }",
    );
    expect(
      findWebkitTwinOrderOffenders(twins, "-webkit-backdrop-filter", "backdrop-filter").offenders,
    ).toEqual(["s/twin.module.css:1 .badB"]);
    expect(
      findWebkitTwinOrderOffenders(twins, "-webkit-mask-image", "mask-image").offenders,
    ).toEqual(["s/twin.module.css:1 .badM"]);

    const minifier = parseRules(
      "s/min.module.css",
      ".bad { translate: 0 4px; transform: scale(0.98); } .ok { transform: scale(0.98); translate: 0 4px; }",
    );
    expect(findTranslateBeforeTransformOffenders(minifier)).toEqual(["s/min.module.css:1 .bad"]);

    const focus = parseRules(
      "s/focus.module.css",
      ".bare { outline: none; }\n.zSh { outline: none; }\n.zSh:focus-visible { box-shadow: 0 0 0 0; }\n.zBd { outline: none; }\n.zBd:focus-visible { border: 0px solid; }\n.ok { outline: none; }\n.ok:focus-visible { box-shadow: inset 0 0 0 2px var(--ring); }",
    );
    expect(
      findOutlineNoneWithoutFocusIndicatorOffenders(
        focus,
        new Set(["s/focus.module.css .ok"]),
        {},
        {},
      ),
    ).toEqual({
      offenders: [
        "s/focus.module.css:1 .bare outline: none",
        "s/focus.module.css:2 .zSh outline: none",
        "s/focus.module.css:4 .zBd outline: none",
      ],
      stale: ["s/focus.module.css .ok"],
    });

    const outTrans = parseRules(
      "s/ot.module.css",
      ".bad { transition: outline 150ms; } .ok { transition: outline 0s; }",
    );
    expect(findFocusOutlineTransitionOffenders(outTrans)).toEqual([
      "s/ot.module.css:1 .bad outline 150ms",
    ]);

    const hover = parseRules(
      "s/hv.module.css",
      "@media (any-hover: hover) { .c .bad { opacity: 0; } .c:hover .bad { opacity: 1; } .c .ok { opacity: 0; } .c:hover .ok, .c .ok:focus-visible { opacity: 1; } }",
    );
    expect(findHoverOnlyRevealWithoutFocusOffenders(hover)).toEqual([
      "s/hv.module.css:1 .c .bad hides hover-revealed action without :focus-within/:focus-visible",
    ]);
  });

  it("catches box-shadow transitions, overlay exit curves, sheen transitions, dialog shell, breakpoints, and paneGlide layout writes", () => {
    const sh = parseRules(
      "s/sh.module.css",
      ".bad { transition: box-shadow 150ms; } .ok { transition: box-shadow 0s; }",
    );
    expect(findBoxShadowTransitionOffenders(sh)).toEqual([
      "s/sh.module.css:1 .bad box-shadow 150ms",
    ]);

    const ov = parseRules(
      "s/ov.module.css",
      ".a { transition: transform 150ms var(--ease-exit), opacity 120ms ease-in; }",
    );
    expect(findOverlayExitCurveOffenders(ov, { "s/ov.module.css": [".a"] })).toEqual([
      "s/ov.module.css:1 .a transition: transform 150ms var(--ease-exit), opacity 120ms ease-in",
      "s/ov.module.css:1 .a transform uses exit curve: transform 150ms var(--ease-exit)",
    ]);

    const sheen = parseRules(
      "s/sn.module.css",
      ".box { transition: --go 150ms; } .box::after { transition: --go 150ms; }",
    );
    expect(findInheritedSheenTransitionOffenders(sheen)).toEqual(["s/sn.module.css:1 .box (.box)"]);

    const bp = parseRules(
      "s/bp.module.css",
      "@media (max-width: 768px) { .a { min-height: 44px; } }",
    );
    expect(findPhoneBreakpointOffenders(bp)).toEqual([
      "s/bp.module.css:1 .a: write the phone breakpoint as (max-width: 767px), not 768px",
      "s/bp.module.css:1 .a: move the 44px touch size (min-height) to @media (max-width: 767px), not @media (max-width: 768px)",
    ]);

    const dlgSrc = {
      "s/Dlg.tsx":
        'import s from "./Dlg.module.css";\nexport const D = () => <Dialog class={s.bad} />;',
    };
    expect(
      findDialogShellOffenders(dlgSrc, parseRules("s/Dlg.module.css", ".bad { width: 400px; }")),
    ).toEqual(["s/Dlg.module.css:1 .bad width"]);

    expect(
      findPaneGlideLayoutOffenders(
        "el.style.width = '100px'; el.style.setProperty('margin-left', '0');",
      ),
    ).toEqual(["style.width", "style.setProperty('margin-left'"]);

    expect(
      findBareImgInsetShadowOffenders(
        parseRules(
          "s/img.module.css",
          "img { box-shadow: inset 0 0 0 1px #fff; } .wrap { box-shadow: inset 0 0 0 1px #fff; }",
        ),
      ),
    ).toEqual(["s/img.module.css:1 img"]);

    expect(
      findLayeredFadingRimOffenders(
        parseRules(
          "s/rim.module.css",
          "@layer primitives { .rim::after { transition: opacity 150ms; } .rim { transition: opacity 150ms; } }",
        ),
      ),
    ).toEqual(["s/rim.module.css:1 .rim::after"]);

    expect(
      findSettingsDefinitionListStyleOffenders(
        parseRules(
          "src/components/settings/X.module.css",
          ".wrap dt { color: red; } .ok { color: red; }",
        ),
      ),
    ).toEqual(["src/components/settings/X.module.css:1 .wrap dt"]);

    expect(
      findOverlayPaintTransitionOffenders(
        parseRules("s/ov.module.css", ".pop { transition: background 150ms, opacity 150ms; }"),
        { "s/ov.module.css": [".pop"] },
      ),
    ).toEqual(["s/ov.module.css:1 .pop background"]);

    expect(
      findHotPathInvalidatorOffenders([
        ...parseRules(
          "s/hot.module.css",
          '.btn:hover > :last-child { color: red; } .btn:hover > svg { color: red; } .btn:hover > .icon { color: red; } .btn:hover > :global(.ren-icon) { color: red; } .main[data-main-glide] > * { will-change: transform; } .main[data-main-glide] > [data-track] { will-change: transform; } [data-hover-glide] a { color: red; } [data-glide] label { color: red; } [data-swiping] input { color: red; } [data-keyboard-flying] li { color: red; } [data-panel-glide] p { color: red; } [data-rail-gliding] button { color: red; } [data-gliding] .ok { color: red; } :root[data-window-active="false"] .bar button { color: gray; } :root[data-window-active="false"] .bar [data-chrome-button] { color: gray; } :global(:root[data-keyboard-open="true"]) .bar div { opacity: 0; } :global(:root[data-keyboard-open="true"]) .bar .pane { opacity: 0; }\n.btn:hover {\n  & > span { color: red; }\n}\n:root[data-window-active="false"] button {\n  &:hover { color: gray; }\n}',
        ),
        ...parseRules(
          "src/components/ui/MicroGlass.module.css",
          '.shell[data-state="open"] > * { opacity: 1; } .shell[data-state="open"] > :is(.backdrop, .content) { opacity: 1; }',
        ),
      ]),
    ).toEqual([
      "s/hot.module.css:1 :hover -> featureless subject",
      "s/hot.module.css:1 :hover -> bare <svg>",
      "s/hot.module.css:1 [data-main-glide] -> featureless subject",
      "s/hot.module.css:1 [data-hover-glide] -> bare <a>",
      "s/hot.module.css:1 [data-glide] -> bare <label>",
      "s/hot.module.css:1 [data-swiping] -> bare <input>",
      "s/hot.module.css:1 [data-keyboard-flying] -> bare <li>",
      "s/hot.module.css:1 [data-panel-glide] -> bare <p>",
      "s/hot.module.css:1 [data-rail-gliding] -> bare <button>",
      "s/hot.module.css:1 [data-window-active] -> bare <button>",
      "s/hot.module.css:1 [data-keyboard-open] -> bare <div>",
      "s/hot.module.css:3 :hover -> bare <span>",
      "s/hot.module.css:6 [data-window-active] -> bare <button>",
      "src/components/ui/MicroGlass.module.css:1 [data-state] -> featureless subject",
    ]);

    expect(
      findHasUniversalOffenders(
        parseRules(
          "s/has.module.css",
          ".bar:has(:focus-visible) > * { opacity: 1; }\n.header :has(> button + button) { gap: 4px; }\n.bar:has(:focus-visible) > :global(.ren-thread-link) { opacity: 1; }\n.bar:has(:focus-visible) > .btn { opacity: 1; }\n.fileBar:has(:focus-visible) {\n  & > * { pointer-events: auto; }\n}\n.header {\n  :has(> button + button) {\n    @media (min-width: 768px) { gap: 4px; }\n  }\n}\n.below:has(> *) { min-height: 120px; }\n.canvas:has(> .below > *)::before { flex: 0; }\n.frame:has(> .edgeFade > * > .focusPane:focus-visible)::after { content: ''; }\n.below:has(> [data-editorial-card]) { min-height: 120px; }",
        ),
      ),
    ).toEqual([
      "s/has.module.css:1 :has(...) -> featureless subject: .bar:has(:focus-visible) > *",
      "s/has.module.css:2 bare :has(...) featureless subject: .header :has(> button + button)",
      "s/has.module.css:6 :has(...) -> featureless subject: .fileBar:has(:focus-visible) > *",
      "s/has.module.css:10 bare :has(...) featureless subject: .header :has(> button + button)",
      "s/has.module.css:13 :has(...) universal wildcard: .below:has(> *)",
      "s/has.module.css:14 :has(...) universal wildcard: .canvas:has(> .below > *)::before",
      "s/has.module.css:15 :has(...) universal wildcard: .frame:has(> .edgeFade > * > .focusPane:focus-visible)::after",
    ]);

    expect(
      findNthOfSelectorOffenders(
        parseRules(
          "s/nth.module.css",
          ".item:nth-child(2n of .visible) { color: red; }\n.item:nth-last-child(odd of [data-open]) { color: red; }\n.item:nth-child(2n+1) { color: blue; }\n.item:nth-child(2n of .nested) {\n  @media (min-width: 768px) { color: red; }\n}",
        ),
      ),
    ).toEqual([
      "s/nth.module.css:1 :nth-child(... of S): .item:nth-child(2n of .visible)",
      "s/nth.module.css:2 :nth-child(... of S): .item:nth-last-child(odd of [data-open])",
      "s/nth.module.css:5 :nth-child(... of S): .item:nth-child(2n of .nested)",
    ]);

    expect(
      findSiblingUniversalOffenders(
        parseRules(
          "s/sib.module.css",
          ".card + * { margin-top: 8px; }\n.card ~ :not(.hidden) { margin-top: 8px; }\n.card + :global(*) { margin-top: 8px; }\n.card + :global(.ren-item) { margin-top: 8px; }\n.card + .next { margin-top: 8px; }\n.item:nth-child(2n+1) { color: blue; }\n.card {\n  & + * { margin-top: 8px; }\n}",
        ),
      ),
    ).toEqual([
      "s/sib.module.css:1 + featureless sibling: .card + *",
      "s/sib.module.css:2 ~ featureless sibling: .card ~ :not(.hidden)",
      "s/sib.module.css:3 + featureless sibling: .card + :global(*)",
      "s/sib.module.css:8 + featureless sibling: .card + *",
    ]);

    const statefulRules = parseRules(
      "s/stateful.module.css",
      ".rail[data-ready] > .tab > * { opacity: 0; }\n:global([data-self-host]) .content > :not(.header) { grid-column: 2; }\n.rail[data-ready] > .tab > :global(.ren-thread-link) { opacity: 0; }\n.rail[data-ready] > .tab > :global(*) { opacity: 0; }\n.ok[data-ready] > .label { opacity: 0; }\n[data-allowed] > :focus-visible { outline: none; }\n.rail[data-ready] {\n  & > .tab.active > * { opacity: 0; }\n}\n.rail[data-ready] > .tab.active > * {\n  @media (forced-colors: none) { opacity: 0; }\n}\n.canvas:not([data-centered]) .below > :last-child { margin-bottom: 20px; }\n.canvas:not([data-centered]) .below > * {\n  &:last-child { margin-bottom: 20px; }\n}\n.row:hover:where(:not([data-hover-glide] *)) { background: red; }\n.worker:not([data-offline] *) { color: red; }\n.card:is([data-waiting-menu] *) { border: 0; }\n.row:not([data-active]) { color: gray; }",
    );
    expect(
      findStatefulWholeSubtreeSubjectOffenders(
        statefulRules,
        new Set(["s/stateful.module.css [data-allowed] > :focus-visible", "s/stale.css .old"]),
      ),
    ).toEqual({
      offenders: [
        "s/stateful.module.css:1 stateful ancestor -> featureless subject: .rail[data-ready] > .tab > *",
        "s/stateful.module.css:2 stateful ancestor -> featureless subject: :global([data-self-host]) .content > :not(.header)",
        "s/stateful.module.css:4 stateful ancestor -> featureless subject: .rail[data-ready] > .tab > :global(*)",
        "s/stateful.module.css:8 stateful ancestor -> featureless subject: .rail[data-ready] > .tab.active > *",
        "s/stateful.module.css:11 stateful ancestor -> featureless subject: .rail[data-ready] > .tab.active > *",
        "s/stateful.module.css:13 stateful ancestor -> featureless subject: .canvas:not([data-centered]) .below > :last-child",
        "s/stateful.module.css:15 stateful ancestor -> featureless subject: .canvas:not([data-centered]) .below > *:last-child",
        "s/stateful.module.css:17 stateful ancestor -> featureless subject: .row:hover:where(:not([data-hover-glide] *))",
        "s/stateful.module.css:18 stateful ancestor -> featureless subject: .worker:not([data-offline] *)",
        "s/stateful.module.css:19 stateful ancestor -> featureless subject: .card:is([data-waiting-menu] *)",
      ],
      stale: ["s/stale.css .old"],
    });

    expect(
      findRawOverlayPointerEventsAutoOffenders([
        ...parseRules(
          "src/components/composer/PromptCard.module.css",
          '.card[data-state="open"] { pointer-events: auto; } .ok { pointer-events: var(--overlay-pe, auto); }',
        ),
        ...parseRules(
          "src/components/ui/Overlay.module.css",
          '.popover[data-state="open"] { pointer-events: auto; } .sheet[data-catchable="true"] { pointer-events: auto; }',
        ),
      ]),
    ).toEqual([
      'src/components/composer/PromptCard.module.css:1 .card[data-state="open"] pointer-events: auto (use var(--overlay-pe, auto))',
      'src/components/ui/Overlay.module.css:1 .popover[data-state="open"] pointer-events: auto (use var(--overlay-pe, auto))',
    ]);
  });
});
