import { posix as path } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BACKDROP_FILTER_OWNER_ALLOWLIST,
  INLINE_PROSE_RING_ALLOWLIST,
  RADIUS_FULL_BADGE_ALLOWLIST,
  STATIC_DOT_ALLOWLIST,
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
  findUngatedHoverOffenders,
  hasPseudoElement,
  hasSelectorAttribute,
  label,
  parseRules,
  parseSelectors,
  ruleKey,
  selectorCompounds,
  splitSelectorList,
  splitTopLevel,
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

const STATIC_DOT_EXEMPT_FILES = new Set(["src/components/ui/StatusDot.module.css"]);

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
  "src/components/media/MediaViewer.module.css": new Set([".overlay", ".actions", ".fileBar"]),
  "src/components/ui/SplitDialog.module.css": new Set([".window", ".railGlassClip"]),
  "src/components/ui/FloatingGlass.module.css": new Set([".frame"]),
  "src/components/ui/MicroGlass.module.css": new Set([".shell"]),
  "src/components/ui/Notice.module.css": new Set([".floating"]),
  "src/components/timeline/TimelineSearchBar.module.css": new Set([".bar"]),
  "src/components/shell/TooltipHost.module.css": new Set([".positioner", ".tooltip"]),
  "src/components/shell/LinkPreview.module.css": new Set([".preview"]),
};

function findMissingSelectionSnapOffenders(rules: readonly Rule[]): string[] {
  const transitions = new Set<string>();
  const selected = new Set<string>();
  const snapped = new Set<string>();
  const cursor = new Set<string>();
  const touch = new Set<string>();
  const reduced = new Set<string>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    const transition = r.decls.get("transition") ?? "";
    const backgrounds = splitTopLevel(r.decls.get("transition-property") ?? transition).filter(
      (part) => /(?:^|\s)background(?:-color)?(?:$|\s)/.test(part),
    );
    const fill = r.decls.has("background") || r.decls.has("background-color");
    const instant =
      transition === "none" ||
      /^0m?s$/.test(r.decls.get("transition-duration") ?? "") ||
      (backgrounds.length > 0 &&
        backgrounds.every((part) => /^(?:background(?:-color)? )?0m?s(?: |$)/.test(part)));
    const animates = backgrounds.length > 0 && !instant;
    if (!animates && !fill && !instant) continue;
    for (const sel of parseSelectors(r.selector)) {
      const subject = subjectCompound(sel);
      if (hasPseudoElement(subject)) continue;
      const classes = subjectClasses(sel);
      const active =
        classes.some((cls) => cls.endsWith("Active")) ||
        subject.some(
          (part) =>
            (part.attribute === "aria-current" || part.attribute === "aria-selected") &&
            part.value !== "false",
        );
      for (const cls of classes) {
        const key = `${r.file} ${cls}`;
        if (animates) transitions.add(key);
        if (fill && active) selected.add(key.replace(/Active$/, ""));
        if (!instant) continue;
        const media = r.context.filter((ctx) => ctx.startsWith("@media "));
        if (
          !media.length &&
          subject.length === 2 &&
          subject.some((part) => part.attribute === "data-selection-snap")
        ) {
          snapped.add(key);
        }
        if (subject.length !== 1) continue;
        if (hasSelectorAttribute(sel, "data-hover-glide", "cursor")) {
          cursor.add(key);
        } else if (selectorCompounds(sel).length === 1) {
          if (!media.length) snapped.add(key);
          for (const query of media.flatMap((ctx) => splitTopLevel(ctx.slice(7)))) {
            if (query === "(any-hover: hover)") cursor.add(key);
            if (query === "(any-hover: none)") touch.add(key);
            if (query === "(prefers-reduced-motion: reduce)") reduced.add(key);
          }
        }
      }
    }
  }
  return [...transitions].filter(
    (key) =>
      selected.has(key) &&
      !snapped.has(key) &&
      !(cursor.has(key) && touch.has(key) && reduced.has(key)),
  );
}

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
    const fcActive = fileRules.filter(
      (r) =>
        r.context.some((c) => c.includes("forced-colors: active")) &&
        parseSelectors(r.selector).some((sel) => subjectClasses(sel).includes(active)),
    );
    const hasFcHighlight = fcActive.some(
      (r) =>
        r.decls.get("forced-color-adjust") === "none" &&
        r.decls.get("background") === "Highlight" &&
        r.decls.get("color") === "HighlightText",
    );
    if (!hasFcHighlight) {
      offenders.push(`${file} ${active} missing forced-colors Highlight/HighlightText parity`);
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

function findGlassWithoutOnGlassOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    const composes = r.entries.filter(([p]) => p === "composes").map(([, v]) => v);
    if (!composes.some((v) => /\bglass(?:Pill|Smoked|Bar|Micro)\b/.test(v))) continue;
    if (!composes.some((v) => /\bonGlass\b/.test(v))) offenders.push(label(r));
  }
  return offenders;
}

function findUnlayeredUiPrimitiveOffenders(rules: readonly Rule[]): string[] {
  const sharedComposed = new Set<string>();
  for (const r of rules) {
    const dir = path.dirname(r.file);
    for (const [prop, value] of r.entries) {
      if (prop !== "composes") continue;
      const match = /\bfrom\s+["']([^"']+)["']/.exec(value);
      if (!match?.[1]) continue;
      const target = path.normalize(path.join(dir, match[1]));
      if (path.dirname(target) !== dir) sharedComposed.add(target);
    }
  }
  const offenders: string[] = [];
  for (const r of rules) {
    const isUiPrimitive = /^src\/components\/ui\/[^/]+\.module\.css$/.test(r.file);
    const isSharedComposedSelfRule =
      sharedComposed.has(r.file) &&
      parseSelectors(r.selector).some((sel) => selectorCompounds(sel).length === 1);
    if (!isUiPrimitive && !isSharedComposedSelfRule) {
      continue;
    }
    if (r.context.some((c) => c.startsWith("@keyframes "))) continue;
    if (!r.context.includes("@layer primitives")) offenders.push(label(r));
  }
  return offenders;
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

const FADE_IN_ENTRANCE_ALLOWLIST = new Set([
  "src/components/composer/Composer.module.css .dictationCaret",
  "src/components/composer/Composer.module.css .suggestedReplyLayer",
  'src/components/timeline/FilePreviewView.module.css .content[data-reveal="fade"]',
  'src/components/timeline/FilePreviewView.module.css .video[data-reveal="fade"]',
  "src/components/ui/DialogFooter.module.css .confirm",
  "src/components/shared/Markdown.module.css .newChrome",
  "src/components/shared/Markdown.module.css .newWord",
  "src/components/ui/Spinner.module.css .fade",
  "src/components/ui/EmptyPane.module.css .fade",
  "src/components/ui/EmptyPane.module.css .slowSlot",
  "src/components/ui/TitleReveal.module.css .in",
]);

const LIVE_TEXT_CLASSES = new Set([
  "swapText",
  "groupHeaderBody",
  "status",
  "statusText",
  "dictationHint",
  "transcribing",
  "shimmer",
  "liveDot",
]);

function isLiveSelector(selector: SelectorNode): boolean {
  let live = false;
  walkSelector(selector, (part) => {
    if (part.type === "class" && part.value && LIVE_TEXT_CLASSES.has(part.value)) live = true;
    if (
      part.type === "attribute" &&
      (part.attribute === "data-swap" ||
        part.attribute === "data-shimmer" ||
        part.attribute === "data-live-dot" ||
        part.attribute === "aria-live" ||
        (part.attribute === "role" && part.value === "status"))
    )
      live = true;
  });
  return live;
}

function findFadeInOffenders(rules: readonly Rule[], allowlist: ReadonlySet<string>) {
  const offenders: string[] = [];
  const stale = new Set(allowlist);
  for (const rule of rules) {
    if (
      !rule.entries.some(
        ([property, value]) =>
          /^(?:-webkit-)?animation(?:-name)?$/.test(property) &&
          /(?<![\w-])ren-fade-in(?![\w-])/.test(value),
      )
    )
      continue;
    for (const selector of parseSelectors(rule.selector)) {
      const name = selector.toString().trim();
      const key = rule.file + " " + name;
      const entrance = subjectCompound(selector).some(
        (part) =>
          part.type === "attribute" &&
          (part.attribute === "data-arrive" || part.attribute === "data-enter"),
      );
      if (isLiveSelector(selector) || (!entrance && !allowlist.has(key))) {
        offenders.push(`${rule.file}:${rule.line} ${name}`);
      } else if (!entrance) {
        stale.delete(key);
      }
    }
  }
  return { offenders, stale: [...stale] };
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

function findGlassSurfaceSwapBlurOffenders(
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
      if (property === "filter" && glassFiles.has(r.file) && /var\(\s*--swap-blur\b/.test(value)) {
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
    const selectors = parseSelectors(r.selector);
    const selectionOnly = selectors.every((sel) => {
      const last = sel.nodes.at(-1);
      return last?.type === "pseudo" && last.value?.toLowerCase() === "::selection";
    });
    if (selectors.length > 0 && selectionOnly) continue;
    const contextKey = r.context.join(" | ");
    const classes = new Set(selectors.flatMap((sel) => subjectClasses(sel)));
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

function findPillDriftOffenders(
  rules: readonly Rule[],
  badgeAllowlist: ReadonlySet<string>,
): {
  badgeOffenders: string[];
  staleBadges: string[];
} {
  const badgeOffenders: string[] = [];
  const usedBadges = new Set<string>();

  for (const r of rules) {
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
    badgeOffenders,
    staleBadges: [...badgeAllowlist].filter((entry) => !usedBadges.has(entry)),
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

function findSpinnerSurfaceCenteringOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const baseDecls = (file: string, selector: string) =>
    new Map(
      rules
        .filter(
          (r) =>
            r.file === file &&
            !r.context.some((c) => c.startsWith("@media")) &&
            splitSelectorList(r.selector).includes(selector),
        )
        .flatMap((r) => r.entries),
    );

  const statesFile = "src/components/ui/EmptyPane.module.css";
  if (rules.some((r) => r.file === statesFile)) {
    const pane = baseDecls(statesFile, ".pane");
    if (pane.get("align-items") !== "center") {
      offenders.push(`${statesFile} .pane align-items=${pane.get("align-items") ?? "missing"}`);
    }
    if (pane.get("justify-content") !== "center") {
      offenders.push(
        `${statesFile} .pane justify-content=${pane.get("justify-content") ?? "missing"}`,
      );
    }
    if (pane.get("align-self") !== "stretch") {
      offenders.push(`${statesFile} .pane align-self=${pane.get("align-self") ?? "missing"}`);
    }
    const paneBefore = baseDecls(statesFile, ".pane::before");
    if (paneBefore.get("flex") !== "var(--optical-center-top) 1 0") {
      offenders.push(`${statesFile} .pane::before flex=${paneBefore.get("flex") ?? "missing"}`);
    }
    const paneAfter = baseDecls(statesFile, ".pane::after");
    if (paneAfter.get("flex") !== "var(--optical-center-bottom) 1 0") {
      offenders.push(`${statesFile} .pane::after flex=${paneAfter.get("flex") ?? "missing"}`);
    }
    const shortPane = new Map(
      rules
        .filter(
          (r) =>
            r.file === statesFile &&
            r.context.includes("@media (max-height: 420px)") &&
            splitSelectorList(r.selector).includes(".pane"),
        )
        .flatMap((r) => r.entries),
    );
    if (shortPane.get("min-height") !== "0") {
      offenders.push(
        `${statesFile} @media (max-height: 420px) .pane min-height=${shortPane.get("min-height") ?? "missing"}`,
      );
    }
    const kbPane = new Map(
      rules
        .filter(
          (r) =>
            r.file === statesFile &&
            !r.context.some((c) => c.startsWith("@media")) &&
            splitSelectorList(r.selector).includes(
              ':global(:root[data-keyboard-open="true"]) .pane',
            ),
        )
        .flatMap((r) => r.entries),
    );
    if (kbPane.get("min-height") !== "0") {
      offenders.push(
        `${statesFile} :global(:root[data-keyboard-open="true"]) .pane min-height=${kbPane.get("min-height") ?? "missing"}`,
      );
    }
    const inline = baseDecls(statesFile, ".inline");
    if (inline.get("align-items") !== "center") {
      offenders.push(`${statesFile} .inline align-items=${inline.get("align-items") ?? "missing"}`);
    }
    if (inline.get("justify-content") !== "center") {
      offenders.push(
        `${statesFile} .inline justify-content=${inline.get("justify-content") ?? "missing"}`,
      );
    }
    const busy = baseDecls(statesFile, ".busyLabel");
    if (busy.get("place-items") !== "center") {
      offenders.push(
        `${statesFile} .busyLabel place-items=${busy.get("place-items") ?? "missing"}`,
      );
    }
  }

  const buttonFile = "src/components/ui/Button.module.css";
  if (rules.some((r) => r.file === buttonFile)) {
    const overlay = baseDecls(buttonFile, ".overlay");
    if (overlay.get("align-items") !== "center") {
      offenders.push(
        `${buttonFile} .overlay align-items=${overlay.get("align-items") ?? "missing"}`,
      );
    }
    if (overlay.get("justify-content") !== "center") {
      offenders.push(
        `${buttonFile} .overlay justify-content=${overlay.get("justify-content") ?? "missing"}`,
      );
    }
  }

  const settingsPartsFile = "src/components/settings/SettingsParts.module.css";
  for (const r of rules) {
    if (
      r.file === settingsPartsFile &&
      r.context.includes("@media (max-height: 420px)") &&
      r.decls.get("flex") === "none" &&
      splitSelectorList(r.selector).some((sel) => />\s*\*$/.test(sel))
    ) {
      offenders.push(`${label(r)} flex: none overrides loading pane growth`);
    }
  }

  return offenders;
}

const DISALLOWED_CSS_CONTENT_PUNCTUATION = /[·•—]|\\(?:0*b7|2022|2014)\b/i;

function findDisallowedContentPunctuationOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    const content = r.decls.get("content");
    if (!content) continue;
    if (DISALLOWED_CSS_CONTENT_PUNCTUATION.test(content)) {
      offenders.push(`${label(r)} content: ${content}`);
    }
  }
  return offenders;
}

const TOOLTIP_CSS = "src/components/shell/TooltipHost.module.css";

function hasTooltipHeightCap(value: string): boolean {
  const bounds =
    value.startsWith("min(") && value.endsWith(")") ? splitTopLevel(value.slice(4, -1)) : [value];
  return bounds.some((bound) => /^\d+(?:\.\d+)?px$/.test(bound) && parseFloat(bound) <= 160);
}

function findTooltipSizeOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const required = new Set([".primary", ".detail", ".content"]);
  for (const rule of rules) {
    if (rule.file !== TOOLTIP_CSS) continue;
    for (const selector of parseSelectors(rule.selector)) {
      for (const target of subjectClasses(selector)) {
        if (target !== ".primary" && target !== ".detail" && target !== ".content") continue;
        const property = target === ".content" ? "max-height" : "-webkit-line-clamp";
        const value = rule.decls.get(property);
        if (value === undefined) continue;
        if (
          selector.toString().trim() === target &&
          rule.context.every((context) => context.startsWith("@layer"))
        )
          required.delete(target);
        if (target === ".content" ? !hasTooltipHeightCap(value) : !/^[1-3]$/.test(value)) {
          offenders.push(`${label(rule)} ${property}=${value}`);
        }
      }
    }
  }
  return [
    ...offenders,
    ...Array.from(required, (target) => `${TOOLTIP_CSS} ${target} missing cap`),
  ];
}

function findTopPinnedSettingsStateOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const rowCentered = rules.some(
    (rule) =>
      rule.file === "src/components/ui/SettingsList.module.css" &&
      parseSelectors(rule.selector).some((sel) => sel.toString().trim() === ".row") &&
      rule.decls.get("display") === "flex" &&
      rule.decls.get("align-items") === "center",
  );
  if (!rowCentered) {
    offenders.push("src/components/ui/SettingsList.module.css .row missing flex center alignment");
  }
  for (const rule of rules) {
    if (
      rule.file !== "src/components/ui/SettingsList.module.css" &&
      !rule.file.startsWith("src/components/settings/")
    )
      continue;
    const targetsState = parseSelectors(rule.selector).some((sel) =>
      subjectClasses(sel).includes(".state"),
    );
    if (!targetsState) continue;
    const alignSelf = rule.decls.get("align-self");
    if (alignSelf && /^(flex-start|start|baseline)$/.test(alignSelf)) {
      offenders.push(`${label(rule)} top-pins .state via align-self: ${alignSelf}`);
    }
    const gridArea = rule.decls.get("grid-area");
    const gridRow = rule.decls.get("grid-row");
    if ((gridArea && /^1\b/.test(gridArea)) || (gridRow && /^1\b/.test(gridRow))) {
      offenders.push(`${label(rule)} top-pins .state onto row 1`);
    }
  }
  return offenders;
}

const SEAMLESS_LIST_ROW_BRIDGES: ReadonlyArray<{ file: string; needle: string }> = [
  { file: "src/components/sidebar/ThreadList.module.css", needle: ".item::after" },
  { file: "src/components/sidebar/ThreadList.module.css", needle: ".folderBtn::after" },
  { file: "src/components/rightSidebar/RightSidebar.module.css", needle: ".navRow::after" },
  { file: "src/components/sidebar/QuickSwitcher.module.css", needle: ".row::after" },
  {
    file: "src/components/ui/SettingsList.module.css",
    needle: ".list > :is(button, a).row::after",
  },
  { file: "src/components/timeline/SwarmRow.module.css", needle: ".details > .commit::after" },
  { file: "src/components/composer/QueueBar.module.css", needle: ".deckHit::after" },
];

function hasGeneratedContent(decls: ReadonlyMap<string, string>): boolean {
  const content = decls.get("content");
  return content !== undefined && content !== "none" && content !== "normal";
}

function findSeamlessListHitGapOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const { file, needle } of SEAMLESS_LIST_ROW_BRIDGES) {
    const hasBridge = rules.some(
      (rule) =>
        rule.file === file &&
        rule.selector.includes(needle) &&
        hasGeneratedContent(rule.decls) &&
        rule.decls.get("position") === "absolute" &&
        Boolean(rule.decls.get("inset")?.includes("/ -2")),
    );
    if (!hasBridge) offenders.push(`${file} missing negative-inset ${needle}`);
  }
  return offenders;
}

function findFlowInflatingTouchLinkOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  const file = "src/components/swarm/SwarmDialog.module.css";
  let hasPhoneRelative = false;
  let hasPhoneHitExpansion = false;
  for (const rule of rules) {
    if (rule.file !== file) continue;
    if (rule.selector.includes(".peerLink") && !rule.selector.includes("::before")) {
      if (rule.decls.get("min-height") === "44px") {
        offenders.push(`${label(rule)} min-height: 44px on inline .peerLink`);
      }
      if (rule.selector.includes(".phone") && rule.decls.get("position") === "relative") {
        hasPhoneRelative = true;
      }
    }
    if (
      rule.selector.includes(".phone") &&
      rule.selector.includes(".peerLink::before") &&
      hasGeneratedContent(rule.decls) &&
      rule.decls.get("position") === "absolute" &&
      (Boolean(rule.decls.get("inset")?.includes("22px")) ||
        rule.decls.get("min-height") === "44px")
    ) {
      hasPhoneHitExpansion = true;
    }
  }
  if (!hasPhoneRelative || !hasPhoneHitExpansion) {
    offenders.push(`${file} missing .phone .peerLink::before 44px hit expansion`);
  }
  return offenders;
}

function findFirstChildLineHeightOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    if (r.decls.get("height") !== "1lh") continue;
    if (/>\s*:first-child\b/.test(r.selector)) {
      offenders.push(`${label(r)} height: 1lh on > :first-child`);
    }
  }
  return offenders;
}

const BORDER_REVEAL_PROPS = new Set([
  "border",
  "border-color",
  "border-top",
  "border-bottom",
  "border-left",
  "border-right",
  "border-top-color",
  "border-bottom-color",
  "border-left-color",
  "border-right-color",
]);

function findHighContrastBorderParityOffenders(rules: readonly Rule[]): string[] {
  const fcClassesByFile = new Map<string, Set<string>>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    if (!r.context.some((c) => c.includes("forced-colors: active"))) continue;
    const set = fcClassesByFile.get(r.file) ?? new Set<string>();
    for (const sel of parseSelectors(r.selector)) {
      for (const cls of subjectClasses(sel)) set.add(cls);
    }
    fcClassesByFile.set(r.file, set);
  }
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    if (!r.context.some((c) => c.includes("prefers-contrast: more"))) continue;
    if (!r.entries.some(([prop]) => BORDER_REVEAL_PROPS.has(prop))) continue;
    const fcClasses = fcClassesByFile.get(r.file);
    for (const sel of parseSelectors(r.selector)) {
      const classes = subjectClasses(sel);
      if (classes.length === 0) continue;
      if (!fcClasses || !classes.some((cls) => fcClasses.has(cls))) {
        offenders.push(`${label(r)} ${sel.toString().trim()} missing forced-colors: active parity`);
      }
    }
  }
  return offenders;
}

function findIconPressScaleOffenders(rules: readonly Rule[]): string[] {
  const parsePx = (v: string | undefined): number | null => {
    const m = v?.match(/^(\d+(?:\.\d+)?)px$/);
    return m ? Number(m[1]) : null;
  };
  const PRESS_TOKEN_RE = /var\(\s*--press-(?:control|badge)\s*\)/;
  const rulesByFile = new Map<string, Rule[]>();
  for (const r of rules) {
    if (
      !r.file.endsWith(".module.css") ||
      r.file.startsWith("src/components/design/") ||
      r.file === "src/components/ui/Button.module.css" ||
      r.file === "src/components/ui/Switch.module.css"
    )
      continue;
    const list = rulesByFile.get(r.file) ?? [];
    list.push(r);
    rulesByFile.set(r.file, list);
  }
  const offenders: string[] = [];
  for (const [file, fileRules] of rulesByFile) {
    const baseDecls = new Map<string, Map<string, string>>();
    for (const r of fileRules) {
      if (r.context.some((c) => c.startsWith("@media"))) continue;
      for (const sel of parseSelectors(r.selector)) {
        const text = sel.toString();
        if (
          hasPseudoElement(subjectCompound(sel)) ||
          selectorHasPseudo(text, ":active") ||
          selectorHasPseudo(text, ":hover") ||
          selectorHasPseudo(text, ":focus") ||
          selectorHasPseudo(text, ":disabled")
        )
          continue;
        for (const cls of subjectClasses(sel)) {
          const decls = baseDecls.get(cls) ?? new Map<string, string>();
          for (const [prop, val] of r.entries) decls.set(prop, val);
          baseDecls.set(cls, decls);
        }
      }
    }
    const allClasses = [...baseDecls.keys()];
    for (const cls of allClasses) {
      const own = baseDecls.get(cls)!;
      const bases = allClasses.filter(
        (other) =>
          other !== cls && cls.startsWith(other) && /[A-Z_-]/.test(cls[other.length] ?? ""),
      );
      const merged = new Map<string, string>();
      for (const base of bases) {
        for (const [prop, val] of baseDecls.get(base)!) merged.set(prop, val);
      }
      for (const [prop, val] of own) merged.set(prop, val);
      if (merged.get("border-radius") !== "var(--radius-full)") continue;
      if (merged.has("--button-radius")) continue;
      const w = parsePx(merged.get("width"));
      const h = parsePx(merged.get("height"));
      if (w === null || h === null || w < 20 || w > 36 || h < 20 || h > 36 || w !== h) continue;
      const matchClasses = new Set([cls, ...bases]);
      const activeRules = fileRules.filter((r) =>
        parseSelectors(r.selector).some(
          (sel) =>
            !hasPseudoElement(subjectCompound(sel)) &&
            subjectClasses(sel).some((c) => matchClasses.has(c)) &&
            selectorHasPseudo(sel.toString(), ":active"),
        ),
      );
      if (activeRules.length === 0) continue;
      if (!activeRules.some((r) => PRESS_TOKEN_RE.test(r.decls.get("transform") ?? ""))) {
        offenders.push(`${file} ${cls}:active missing transform: var(--press-control)`);
      }
    }
  }
  return offenders;
}

function findUnusedModuleCustomPropertyOffenders(
  rules: readonly Rule[],
  sourcesByFile: Readonly<Record<string, string>>,
): string[] {
  const declared = new Map<string, Set<string>>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    for (const [prop] of r.entries) {
      if (!prop.startsWith("--")) continue;
      const files = declared.get(prop) ?? new Set<string>();
      files.add(r.file);
      declared.set(prop, files);
    }
  }
  const referenced = new Set<string>();
  for (const [file, raw] of Object.entries(sourcesByFile)) {
    const content = file.endsWith(".css") ? stripCssComments(file, raw) : raw;
    for (const match of content.matchAll(/var\(\s*(--[\w-]+)(?=[\s,)])|["'`](--[\w-]+)["'`]/g)) {
      const token = match[1] ?? match[2];
      if (token) referenced.add(token);
    }
  }
  const offenders: string[] = [];
  for (const [prop, files] of [...declared.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!referenced.has(prop)) {
      offenders.push(`${prop} (${[...files].sort().join(", ")})`);
    }
  }
  return offenders;
}

const DIRECT_ON_GLASS_ALLOWED_FILES = new Set([
  "src/App.module.css",
  "src/styles/tokens.css",
  "src/styles/material.module.css",
  "src/components/ui/SplitDialog.module.css",
  "src/components/ui/GlassPillButton.module.css",
  "src/components/topBar/TopChrome.module.css",
  "src/components/topBar/ThreadTitleMenu.module.css",
  "src/components/topBar/ContextMeter.module.css",
]);

function findDirectOnGlassTokenOffenders(rules: readonly Rule[]): string[] {
  const offenders: string[] = [];
  for (const r of rules) {
    if (
      !r.file.endsWith(".module.css") ||
      r.file.startsWith("src/components/design/") ||
      DIRECT_ON_GLASS_ALLOWED_FILES.has(r.file)
    )
      continue;
    for (const [prop, val] of r.entries) {
      if (/var\(\s*--on-glass-/.test(val)) {
        offenders.push(`${label(r)} ${prop}: ${val}`);
      }
    }
  }
  return offenders;
}

function findCornerShapeDriftOffenders(rules: readonly Rule[]): string[] {
  const compensatedRe = /var\(--radius-(?:sm|md|lg|xl|bubble|composer)\b/;
  const uncompensatedOnlyRe =
    /^(?:var\(--radius-(?:xs|2xs)\)(?:\s+var\(--radius-(?:xs|2xs)\)|0)*)$/;
  const classesWithCornerShapeByFile = new Map<string, Set<string>>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    if (!r.decls.has("corner-shape")) continue;
    const set = classesWithCornerShapeByFile.get(r.file) ?? new Set<string>();
    for (const sel of parseSelectors(r.selector)) {
      for (const cls of subjectClasses(sel)) set.add(cls);
    }
    classesWithCornerShapeByFile.set(r.file, set);
  }
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    const radius = r.decls.get("border-radius") ?? "";
    const corner = r.decls.get("corner-shape");
    if (corner && corner !== "round" && corner !== "inherit" && uncompensatedOnlyRe.test(radius)) {
      offenders.push(`${label(r)} corner-shape on uncompensated ${radius}`);
    }
    if (!compensatedRe.test(radius) || corner !== undefined) continue;
    const fileClasses = classesWithCornerShapeByFile.get(r.file);
    const coveredBySameClass = parseSelectors(r.selector).every((sel) =>
      subjectClasses(sel).some((cls) => fileClasses?.has(cls) ?? false),
    );
    const isModifierRule =
      (fileClasses?.size ?? 0) > 0 &&
      parseSelectors(r.selector).every((sel) => {
        const cls = subjectClasses(sel);
        return cls.length === 1 && /^\.(?:sm|md|lg|compact|well)$/.test(cls[0] ?? "");
      });
    if (!coveredBySameClass && !isModifierRule) {
      offenders.push(`${label(r)} missing corner-shape for ${radius}`);
    }
  }
  return offenders;
}

function findInlineCodeFontDriftOffenders(rules: readonly Rule[]): string[] {
  const monoClassesByFile = new Map<string, Set<string>>();
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    if (r.decls.get("font-family") !== "var(--font-mono)") continue;
    const set = monoClassesByFile.get(r.file) ?? new Set<string>();
    for (const sel of parseSelectors(r.selector)) {
      for (const cls of subjectClasses(sel)) set.add(cls);
    }
    monoClassesByFile.set(r.file, set);
  }
  const offenders: string[] = [];
  for (const r of rules) {
    if (!r.file.endsWith(".module.css") || r.file.startsWith("src/components/design/")) continue;
    if (r.decls.get("font-size") !== "var(--text-code-inline)") continue;
    if (r.decls.get("font-family") === "var(--font-mono)") continue;
    const monoClasses = monoClassesByFile.get(r.file);
    const allMono = parseSelectors(r.selector).every((sel) => {
      const text = sel.toString();
      if (/\b(?:code|pre|kbd)\b/i.test(text)) return true;
      return subjectClasses(sel).some((cls) => monoClasses?.has(cls) ?? false);
    });
    if (!allMono) {
      offenders.push(`${label(r)} uses var(--text-code-inline) on non-monospace rule`);
    }
  }
  return offenders;
}

describe("design system CSS guardrails", () => {
  it("caps tooltip text at three lines per field and 160px overall", () => {
    expect(findTooltipSizeOffenders(RULES)).toEqual([]);
  });

  it("reserves ren-fade-in for one-shot entrances and keeps live status text immediate", () => {
    expect(findFadeInOffenders(RULES, FADE_IN_ENTRANCE_ALLOWLIST)).toEqual({
      offenders: [],
      stale: [],
    });
  });

  it("snaps persistent row backgrounds when selection moves", () => {
    expect(
      findMissingSelectionSnapOffenders(RULES),
      "Disable transitions on both incoming and outgoing rows with [data-selection-snap] { transition: none; }",
    ).toEqual([]);
  });

  it("keeps selected rail and sidebar rows aligned on --bg-active, --radius-md, and inactive-window dimming", () => {
    expect(
      findSelectedRailRowOffenders(RULES),
      'Style selected rail/sidebar rows with border-radius: var(--radius-md), background: var(--bg-active), no --bg-control/--specular override, and :root[data-window-active="false"] dimming to var(--bg-hover) with box-shadow: none',
    ).toEqual([]);
  });

  it("keeps .onGlass and .onVibrancy material overrides in parity and resets every --on-glass-* token under reduced transparency", () => {
    expect(
      findMaterialParityOffenders(RULES),
      "Keep shared material token overrides in parity between .onGlass and .onVibrancy in src/styles/material.module.css",
    ).toEqual([]);
    expect(
      findMissingReducedOnGlassOffenders(RULES),
      "Reset every --on-glass-* token inside @media (prefers-reduced-transparency: reduce) in src/styles/tokens.css",
    ).toEqual([]);
  });

  it("pairs glass* compositions with onGlass and keeps UI primitives inside @layer primitives", () => {
    expect(
      findGlassWithoutOnGlassOffenders(RULES),
      "Pair composes: glassPill/glassSmoked/glassBar/glassMicro with composes: onGlass from src/styles/material.module.css",
    ).toEqual([]);
    expect(
      findUnlayeredUiPrimitiveOffenders(RULES),
      "Wrap rules in src/components/ui/*.module.css and cross-directory composes targets inside @layer primitives { ... } so consumer CSS Modules win cleanly regardless of chunk load order",
    ).toEqual([]);
  });

  it("gates every :hover rule with @media (any-hover: hover)", () => {
    expect(
      findUngatedHoverOffenders(RULES),
      "Wrap every :hover rule in @media (any-hover: hover) (not @media (hover: hover) or an OR branch without any-hover: hover)",
    ).toEqual([]);
  });

  it('pairs :disabled with [aria-disabled="true"] across all non-design CSS modules', () => {
    expect(
      findUnpairedDisabledOffenders(RULES),
      'Pair :disabled with [aria-disabled="true"] (e.g. :is(:disabled, [aria-disabled="true"]) or :not(:disabled, [aria-disabled="true"])) so BaseButton/Button disabled tooltips style identically',
    ).toEqual([]);
  });

  it("enforces --text-sm-tracking on non-mono --text-sm rules and bans 600-on-small/button font weights", () => {
    expect(
      findMissingSmTrackingOffenders(RULES),
      "Add letter-spacing: var(--text-sm-tracking) alongside font-size: var(--text-sm) on non-monospace rules (src/styles/tokens.css)",
    ).toEqual([]);
    expect(
      findFontWeightOffenders(RULES),
      "Never use font-weight: 600 with --text-sm or in src/components/ui/Button.module.css (use 500); allowed font-weight values are enforced by stylelint.config.mjs",
    ).toEqual([]);
  });

  it("bans non-round corner-shape on pills", () => {
    expect(
      findPillCornerShapeOffenders(RULES),
      "Use corner-shape: round (or omit corner-shape) on --radius-full pills and <=40px --radius-xl pills",
    ).toEqual([]);
  });

  it("keeps hover-only transparent actions out of flow and bans horizontal layout shifts on :hover", () => {
    expect(
      findHoverLayoutShiftOffenders(RULES),
      "Do not change margin, padding, or width on :hover; overlay hover-only actions with position: absolute and toggle color (transparent -> visible) and pointer-events instead (avoid opacity: 0 on iOS)",
    ).toEqual([]);
    expect(
      findInFlowHoverHiddenOffenders(RULES),
      "Keep hover-hidden transparent actions out of flow with position: absolute and pointer-events: none so rows never reflow",
    ).toEqual([]);
  });

  it("routes inline pills through Pill.module.css and static status dots through StatusDot", () => {
    const pillDrift = findPillDriftOffenders(RULES, RADIUS_FULL_BADGE_ALLOWLIST);
    expect(
      pillDrift.badgeOffenders,
      "Use Pill (src/components/ui/Pill.tsx / src/components/ui/Pill.module.css) instead of ad-hoc --radius-full inline pills/badges",
    ).toEqual([]);
    expect(
      pillDrift.staleBadges,
      "Remove stale entries from RADIUS_FULL_BADGE_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
    ).toEqual([]);

    const staticDots = findStaticStatusDotOffenders(RULES, STATIC_DOT_ALLOWLIST);
    expect(
      staticDots.offenders,
      "Use StatusDot from src/components/ui/StatusDot.tsx instead of custom small circular status dots",
    ).toEqual([]);
    expect(
      staticDots.stale,
      "Remove stale entries from STATIC_DOT_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
    ).toEqual([]);
  });

  it("bans will-change: opacity on modal, dialog, and overlay ancestors of backdrop-filter", () => {
    expect(
      findBackdropAncestorWillChangeOpacityOffenders(RULES),
      "Remove will-change: opacity from modal, dialog, and overlay ancestors of backdrop-filter so glass compositing stays intact",
    ).toEqual([]);
  });

  it("steps up neutral border tokens under prefers-contrast: more and reserves 1.5px focus rings for inline prose links", () => {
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

    const thinRings = findThinFocusRingOffenders(RULES, INLINE_PROSE_RING_ALLOWLIST);
    expect(
      thinRings.offenders,
      "Use outline: 2px solid var(--ring) for control focus rings; 1.5px solid var(--ring) is reserved for inline prose links",
    ).toEqual([]);
    expect(
      thinRings.stale,
      "Remove stale entries from INLINE_PROSE_RING_ALLOWLIST in src/styles/cssInvariants/allowlists.ts",
    ).toEqual([]);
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
  });

  it("bans duplicate opacity-only fade @keyframes outside src/styles/base.css", () => {
    expect(
      findDuplicateOpacityKeyframesOffenders(RULES),
      "Use global(ren-fade-in) or global(ren-fade-out) from src/styles/base.css instead of defining duplicate opacity-only @keyframes",
    ).toEqual([]);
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
  });

  it("enforces hue-slot symmetry, high-contrast glass rims, and AMOLED specificity parity", () => {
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
  });

  it("keeps --swap-blur off glass surfaces and under prefers-reduced-motion", () => {
    expect(
      findGlassSurfaceSwapBlurOffenders(RULES),
      "Never apply --swap-blur inside backdrop-filter or glass surface modules; let .onGlass disable it",
    ).toEqual([]);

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
  });

  it("restricts CodeBlock hex syntax colors and glass-sheen rgba() exceptions to their exact selectors", () => {
    const codeBlockSyntaxSelectors = new Set([
      ".keyword",
      ".string",
      ".constant",
      ".type",
      ".function",
    ]);
    const codeBlockOffenders = RULES.filter(
      (r) => r.file === "src/components/timeline/CodeBlock.module.css",
    ).flatMap((r) =>
      r.entries
        .filter(([prop, val]) => prop === "color" && /#[0-9a-f]{3,8}\b/i.test(val))
        .filter(() => !splitSelectorList(r.selector).every((s) => codeBlockSyntaxSelectors.has(s)))
        .map(([prop, val]) => `${r.file}:${r.line} (${r.selector}) ${prop}: ${val}`),
    );
    expect(codeBlockOffenders).toEqual([]);

    const allowedSheenSelectorsByFile: Readonly<Record<string, ReadonlySet<string>>> = {
      "src/App.module.css": new Set([".railGlintBeam"]),
      "src/styles/material.module.css": new Set([
        ".glassPill::after",
        ".glassBar::after",
        ".glassSmoked::after",
        ":where(.sheenRim)",
      ]),
      "src/components/design/FoundationsSection.module.css": new Set([".rimGlint"]),
    };
    const sheenOffenders = RULES.filter((r) =>
      Object.hasOwn(allowedSheenSelectorsByFile, r.file),
    ).flatMap((r) => {
      const allowed = allowedSheenSelectorsByFile[r.file];
      return r.entries
        .filter(([, val]) => /rgba?\(\s*var\(--glass-sheen-(?:peak|tail)\)/i.test(val))
        .filter(
          ([prop]) =>
            (prop !== "background" && prop !== "background-image") ||
            !splitSelectorList(r.selector).every((s) => allowed?.has(s) ?? false),
        )
        .map(([prop, val]) => `${r.file}:${r.line} (${r.selector}) ${prop}: ${val}`);
    });
    expect(sheenOffenders).toEqual([]);
  });

  it("keeps loading pane, inline loading, and button spinner overlays centered", () => {
    expect(
      findSpinnerSurfaceCenteringOffenders(RULES),
      "Keep .pane (with align-self: stretch and short-viewport min-height: 0), .inline, .busyLabel in States.module.css, .overlay in Button.module.css, and short-viewport SettingsParts loading panes centered",
    ).toEqual([]);
  });

  it("bans mid dots, bullets, and em dashes in CSS content declarations", () => {
    expect(
      findDisallowedContentPunctuationOffenders(RULES),
      "Use en dashes (–) or layout spacing instead of mid dots (·), bullets (•), or em dashes (—) in CSS content",
    ).toEqual([]);
  });

  it("keeps Settings trailing state vertically centered instead of top-pinned via .summaryBody", () => {
    expect(
      findTopPinnedSettingsStateOffenders(RULES),
      "Render Settings trailing .state as a direct sibling of .body inside .row so it shares the chevron's vertical centerline",
    ).toEqual([]);
  });

  it("keeps seamless ::after hit-target bridges on stacked interactive list rows", () => {
    expect(
      findSeamlessListHitGapOffenders(RULES),
      "Bridge CSS list gaps with a negative-inset ::after pseudo-element so pointers never drop between rows",
    ).toEqual([]);
  });

  it("expands touch targets on inline Swarm byline links via ::before instead of flow-inflating min-height", () => {
    expect(
      findFlowInflatingTouchLinkOffenders(RULES),
      "Use ::before 44px hit expansion on .peerLink so mobile byline-to-body spacing stays compact",
    ).toEqual([]);
  });

  it("enforces forced-colors parity, media framing rings, superellipse corner-shape, hit targets, control sizing, prose measure, and tabular numerals", () => {
    expect(
      findHighContrastBorderParityOffenders(RULES),
      "Pair every @media (prefers-contrast: more) border-reveal selector with a @media (forced-colors: active) fallback in the same module",
    ).toEqual([]);

    expect(
      findFirstChildLineHeightOffenders(RULES),
      "Wrap leading icons/StatusDots in a dedicated slot composing firstLineIcon instead of > :first-child { height: 1lh }",
    ).toEqual([]);

    expect(
      findIconPressScaleOffenders(RULES),
      "Apply transform: var(--press-control) on :active for circular icon-only buttons",
    ).toEqual([]);

    expect(
      findUnusedModuleCustomPropertyOffenders(RULES, { ...CSS_SOURCES, ...NON_TEST_SOURCES }),
      "Remove unused custom properties declared in *.module.css files",
    ).toEqual([]);

    expect(
      findDirectOnGlassTokenOffenders(RULES),
      "Read semantic --border-*/--text-*/--bg-* tokens inside .onGlass/.onVibrancy instead of direct var(--on-glass-*)",
    ).toEqual([]);

    expect(
      findInlineCodeFontDriftOffenders(RULES),
      "Reserve font-size: var(--text-code-inline) for monospace code rules",
    ).toEqual([]);

    const appLetterSpacingOffenders = RULES.filter(
      (r) =>
        r.file === "src/App.module.css" &&
        r.entries.some(
          ([prop, val]) =>
            prop === "letter-spacing" &&
            val !== "0" &&
            val !== "normal" &&
            val !== "inherit" &&
            !val.startsWith("var("),
        ) &&
        !splitSelectorList(r.selector).every((sel) => sel === ".brand"),
    ).map(label);
    expect(
      appLetterSpacingOffenders,
      "Reserve raw letter-spacing in src/App.module.css exclusively for .brand",
    ).toEqual([]);

    for (const [file, requiredFills] of [
      [
        "src/components/topBar/ContextMeter.module.css",
        [
          [".fill", "Highlight"],
          ['.details[data-tone="warn"] .fill', "Highlight"],
          ['.details[data-tone="danger"] .fill', "Highlight"],
        ],
      ],
      [
        "src/components/sidebar/UsageMenu.module.css",
        [
          [".fill", "Highlight"],
          [".warning .fill", "Highlight"],
          [".danger .fill", "Highlight"],
          [".windowRow.rowHidden .fill", "GrayText"],
        ],
      ],
    ] as const) {
      const baseFill = RULES.find(
        (r) =>
          r.file === file &&
          r.context.some((c) => c.includes("forced-colors: active")) &&
          splitSelectorList(r.selector).includes(".fill"),
      );
      expect(baseFill?.decls.get("forced-color-adjust"), `${file} .fill`).toBe("none");
      for (const [fillSel, expectedBg] of requiredFills) {
        const fcFill = RULES.find(
          (r) =>
            r.file === file &&
            r.context.some((c) => c.includes("forced-colors: active")) &&
            splitSelectorList(r.selector).includes(fillSel),
        );
        expect(fcFill?.decls.get("background"), `${file} ${fillSel}`).toBe(expectedBg);
      }
    }

    const mediaRingChecks: readonly (readonly [string, string])[] = [
      ["src/components/media/MediaViewer.module.css", ".img"],
      ["src/components/swarm/SwarmDialog.module.css", ".preview"],
      ["src/components/shared/FileChip.module.css", ".thumb"],
    ];
    for (const [file, sel] of mediaRingChecks) {
      const hasRing = RULES.some(
        (r) =>
          r.file === file &&
          splitSelectorList(r.selector).includes(sel) &&
          r.entries.some(([, val]) => val.includes("var(--media-ring)")),
      );
      expect(hasRing, `Add var(--media-ring) framing to ${file} ${sel}`).toBe(true);
    }

    expect(
      findCornerShapeDriftOffenders(RULES),
      "Pair superellipse-compensated --radius-(sm|md|lg|xl|bubble|composer) with corner-shape and omit corner-shape on uncompensated --radius-xs/--radius-2xs",
    ).toEqual([]);

    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/DialogHeader.module.css" &&
          splitSelectorList(r.selector).includes(".actions > button:not([data-dialog-close])") &&
          r.decls.get("height") === "var(--dialog-close-size)",
      ),
      "Keep DialogHeader .actions buttons matched to var(--dialog-close-size)",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/DialogHeader.module.css" &&
          splitSelectorList(r.selector).includes(".actions") &&
          Boolean(r.decls.get("--tabs-h")?.includes("--dialog-close-size")),
      ),
      "Keep DialogHeader .actions rail tabs constrained to var(--dialog-close-size)",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/Notice.module.css" &&
          splitSelectorList(r.selector).includes(".floatingSmoked") &&
          Boolean(r.decls.get("--button-radius")?.includes("var(--radius-lg)")),
      ),
      "Keep FloatingNotice .floatingSmoked action button radius concentric",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/Notice.module.css" &&
          r.selector.includes(".floating:not(.floatingInline):has(.noticeAction") &&
          r.decls.get("align-items") === "center",
      ),
      "Keep FloatingNotice with controls vertically centered",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/SplitDialog.module.css" &&
          r.context.includes("@media (max-width: 767px)") &&
          splitSelectorList(r.selector).includes(".railRow") &&
          r.decls.get("min-height") === "44px",
      ),
      "Keep SplitDialog .railRow/.railRowWrap at 44px minimum height on mobile",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/InlineLink.module.css" &&
          r.context.includes("@media (max-width: 767px)") &&
          splitSelectorList(r.selector).includes(".action::before") &&
          Boolean(r.decls.get("top")?.includes("22px")) &&
          Boolean(r.decls.get("bottom")?.includes("22px")),
      ),
      "Keep InlineLink .action::before mobile touch expansion centered to 44px",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/rightSidebar/RightSidebar.module.css" &&
          splitSelectorList(r.selector).includes(".bgCard") &&
          Boolean(r.decls.get("grid-template-columns")?.includes("var(--sidebar-icon-slot)")) &&
          Boolean((r.decls.get("gap") ?? r.decls.get("column-gap"))?.includes("var(--gap-row)")) &&
          r.decls.get("--bg-card-pad-x") === "calc(var(--pad-row-x) - 1px)",
      ),
      "Align RightSidebar .bgCard on var(--sidebar-icon-slot), var(--gap-row), and border-aware inset",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/rightSidebar/Workflow.module.css" &&
          splitSelectorList(r.selector).includes(".summary") &&
          Boolean(r.decls.get("grid-template-columns")?.includes("var(--sidebar-icon-slot)")) &&
          Boolean((r.decls.get("gap") ?? r.decls.get("column-gap"))?.includes("var(--gap-row)")) &&
          Boolean(r.decls.get("padding")?.includes("var(--bg-card-pad-x")),
      ),
      "Align Workflow/Swarm .summary on var(--sidebar-icon-slot), var(--gap-row), and border-aware inset",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/rightSidebar/SwarmSection.module.css" &&
          splitSelectorList(r.selector).includes(".line") &&
          Boolean(r.decls.get("grid-template-columns")?.includes("var(--sidebar-icon-slot)")) &&
          Boolean((r.decls.get("gap") ?? r.decls.get("column-gap"))?.includes("var(--gap-row)")),
      ) &&
        RULES.some(
          (r) =>
            r.file === "src/components/rightSidebar/SwarmSection.module.css" &&
            splitSelectorList(r.selector).includes(".link") &&
            Boolean(r.decls.get("padding")?.includes("calc(var(--pad-row-x) - 1px)")),
        ),
      "Align Swarm peer .line/.link on var(--sidebar-icon-slot), var(--gap-row), and border-aware inset",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/FormControls.module.css" &&
          splitSelectorList(r.selector).includes(".inputFrame") &&
          r.decls.get("border-color") === "var(--border-control)",
      ),
      "Keep FormControls .inputFrame resting border aligned with --border-subtle instead of inverting on focus",
    ).toBe(false);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/FormControls.module.css" &&
          splitSelectorList(r.selector).includes('.inputFrame:has([aria-invalid="true"])') &&
          r.decls.get("border-color") === "var(--danger)",
      ),
      "Keep FormControls .inputFrame [aria-invalid='true'] danger border parity",
    ).toBe(true);

    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/Switch.module.css" &&
          splitSelectorList(r.selector).includes(".switch::before") &&
          r.decls.get("position") === "absolute",
      ),
      "Keep desktop Switch .switch::before vertical hit-target expansion",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/MiddleTruncate.module.css" &&
          splitSelectorList(r.selector).includes(".root") &&
          r.decls.get("unicode-bidi") === "isolate",
      ),
      "Keep unicode-bidi: isolate on MiddleTruncate .root",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/Switch.module.css" &&
          r.selector.includes(":active") &&
          r.decls.has("transform"),
      ),
      "Keep tactile :active press feedback on Switch",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/ArmedButton.module.css" &&
          r.selector.includes(".compact::before") &&
          Boolean(r.decls.get("inset")?.includes("--icon-hit-w")),
      ),
      "Honor var(--icon-hit-w) on ArmedButton .compact::before",
    ).toBe(true);
    expect(
      RULES.some(
        (r) =>
          r.file === "src/components/ui/ChoiceRow.module.css" &&
          r.selector.includes(".cardBody:has(> :only-child:empty)") &&
          r.decls.get("display") === "none",
      ),
      "Hide empty ChoiceRow .cardBody shells",
    ).toBe(true);
    for (const [file, sel] of [
      ["src/components/swarm/SwarmDialog.module.css", ".stop"],
      ["src/components/git/BranchPill.module.css", ".branch"],
    ] as const) {
      const matchesCloseSize = RULES.some(
        (r) =>
          r.file === file &&
          splitSelectorList(r.selector).includes(sel) &&
          r.decls.get("height") === "var(--dialog-close-size)",
      );
      expect(matchesCloseSize, `Match ${file} ${sel} height to var(--dialog-close-size)`).toBe(
        true,
      );
    }

    const disclosureTransition = RULES.find(
      (r) =>
        r.file === "src/components/ui/DisclosureChevron.module.css" &&
        splitSelectorList(r.selector).includes(".chevron"),
    )?.decls.get("transition");
    expect(disclosureTransition).toContain("color");

    for (const [file, sel] of [
      ["src/components/ui/Button.module.css", ".button"],
      ["src/components/ui/SectionHeader.module.css", ".meta"],
      ["src/components/ui/MenuRows.module.css", ".rowMeta"],
      ["src/components/rightSidebar/RightSidebar.module.css", ".threadMeta"],
    ] as const) {
      const hasTabular = RULES.some(
        (r) =>
          r.file === file &&
          splitSelectorList(r.selector).includes(sel) &&
          r.decls.get("font-variant-numeric") === "tabular-nums",
      );
      expect(hasTabular, `Keep font-variant-numeric: tabular-nums on ${file} ${sel}`).toBe(true);
    }
  });

  it("scans a non-empty set of CSS sources and parsed rules", () => {
    expect(Object.keys(CSS_SOURCES).length).toBeGreaterThan(0);
    expect(RULES.length).toBeGreaterThan(0);
    expect(
      findTopPinnedSettingsStateOffenders(
        parseRules(
          "src/components/ui/SettingsList.module.css",
          ".row { display: flex; align-items: center; } .row > .state { align-self: flex-start; } .summaryBody > .state { grid-area: 1 / 2; }",
        ),
      ),
    ).toEqual([
      "src/components/ui/SettingsList.module.css:1 .row > .state top-pins .state via align-self: flex-start",
      "src/components/ui/SettingsList.module.css:1 .summaryBody > .state top-pins .state onto row 1",
    ]);
    expect(
      findTopPinnedSettingsStateOffenders(
        parseRules(
          "src/components/ui/SettingsList.module.css",
          ".row { display: flex; align-items: center; } .summaryBody { display: flex; align-items: center; } .summaryBody > .state { align-self: center; }",
        ),
      ),
    ).toEqual([]);

    expect(
      findSeamlessListHitGapOffenders(
        parseRules(
          "src/components/sidebar/QuickSwitcher.module.css",
          ".row::after { position: absolute; inset: calc(var(--space-1) / -2) 0; }",
        ),
      ),
    ).toContain(
      "src/components/sidebar/QuickSwitcher.module.css missing negative-inset .row::after",
    );

    expect(
      findFlowInflatingTouchLinkOffenders(
        parseRules(
          "src/components/swarm/SwarmDialog.module.css",
          ".phone .peerLink { min-height: 44px; }",
        ),
      ),
    ).toEqual([
      "src/components/swarm/SwarmDialog.module.css:1 .phone .peerLink min-height: 44px on inline .peerLink",
      "src/components/swarm/SwarmDialog.module.css missing .phone .peerLink::before 44px hit expansion",
    ]);
    expect(
      findFlowInflatingTouchLinkOffenders(
        parseRules(
          "src/components/swarm/SwarmDialog.module.css",
          ".phone .peerLink { position: relative; }",
        ),
      ),
    ).toEqual([
      "src/components/swarm/SwarmDialog.module.css missing .phone .peerLink::before 44px hit expansion",
    ]);
    expect(
      findFlowInflatingTouchLinkOffenders(
        parseRules(
          "src/components/swarm/SwarmDialog.module.css",
          '.phone .peerLink { position: relative; } .phone .peerLink::before { content: ""; position: absolute; inset: calc(50% - 22px) -4px; min-width: 44px; }',
        ),
      ),
    ).toEqual([]);
  });
});

describe("design system CSS detector non-vacuity", () => {
  it("checks both tooltip fields and the absolute height bound, including overrides", () => {
    const check = (css: string) => findTooltipSizeOffenders(parseRules(TOOLTIP_CSS, css));
    const lines = ".primary, .detail { -webkit-line-clamp: 3; }";
    const height = ".content { max-height: min(calc(100dvh - 32px), 160px); }";
    expect(check(lines + height)).toEqual([]);
    expect(check(lines + ".content { max-height: 120px; }")).toEqual([]);
    expect(
      check(
        ".primary { -webkit-line-clamp: 12; } .detail { -webkit-line-clamp: 4; } .content { max-height: min(240px, calc(100vh - 10px)); }",
      ),
    ).toHaveLength(3);
    expect(
      check(lines + height + "@media (hover: hover) { .detail { -webkit-line-clamp: none; } }"),
    ).toHaveLength(1);
    expect(check(lines + ".content { max-height: max(100px, 50vh); }")).toHaveLength(1);
    expect(check(".primary { color: red; }")).toHaveLength(3);
  });

  const f = "src/components/a.module.css";

  it("checks each fade selector and never exempts a live swap", () => {
    const rules = parseRules(
      f,
      `
      .row[data-arrive="materialize"], .chip[data-enter], .spinner, .other {
        animation: spin 1s infinite, global(ren-fade-in) 100ms;
      }
      .swapText, .groupHeaderBody[data-arrive], [data-swap] .label, [role="status"][data-enter] {
        animation-name: ren-fade-in;
      }
      :not([data-enter]), [data-arrive] .child { animation: ren-fade-in 1s; }
      .status { animation: spin 1s; }
    `,
    );
    const allowed = new Set([`${f} .spinner`, `${f} .swapText`, `${f} .gone`]);
    const { offenders, stale } = findFadeInOffenders(rules, allowed);
    expect(offenders.map((entry) => entry.replace(/^.*?:\d+ /, ""))).toEqual([
      ".other",
      ".swapText",
      ".groupHeaderBody[data-arrive]",
      "[data-swap] .label",
      '[role="status"][data-enter]',
      ":not([data-enter])",
      "[data-arrive] .child",
    ]);
    expect(stale).toEqual([`${f} .swapText`, `${f} .gone`]);
  });

  it("requires snap on the selectable row itself or instant cursor, touch and reduced-motion coverage", () => {
    const rows = `
      .row, .nav, .option, .button { transition: color 1s, background-color 120ms; }
      .rowActive, .nav[aria-current="page"], .option[aria-selected="true"] { background: blue; }
      .button:active, .button:hover, .button:not([aria-selected="true"]) { background: red; }
      .nav[data-selection-snap], .option[data-selection-snap] { transition: none; }
      :where([data-hover-glide="cursor"]) .row { transition-duration: 0s; }
    `;
    const check = (extra: string) => findMissingSelectionSnapOffenders(parseRules(f, rows + extra));
    expect(check("")).toEqual([`${f} .row`]);
    expect(check(".row[data-selection-snap] { transition: none; }")).toEqual([]);
    const touch = "@media (any-hover: none) { .row { transition-duration: 0ms; } }";
    expect(check(touch)).toEqual([`${f} .row`]);
    expect(
      check(touch + "@media (prefers-reduced-motion: reduce) { .row { transition: none; } }"),
    ).toEqual([]);
    const aria = parseRules(
      f,
      `
      .item, .tab { transition: background 100ms ease 0s; }
      .item[aria-current], .tab[aria-selected=true] { background-color: blue; }
      .tab[data-selection-snap]:hover { transition: none; }
    `,
    );
    expect(findMissingSelectionSnapOffenders(aria)).toEqual([`${f} .item`, `${f} .tab`]);
  });

  it("catches unpaired :disabled, unlayered UI primitives, AMOLED parity drift, and .onGlass/.onVibrancy mismatches", () => {
    const dis = parseRules(
      f,
      '.bad:disabled { opacity: 0.5; } .ok:is(:disabled, [aria-disabled="true"]) { opacity: 0.5; }',
    );
    expect(findUnpairedDisabledOffenders(dis)).toEqual([`${f}:1 .bad:disabled`]);

    const ui = [
      ...parseRules(
        "src/components/ui/Btn.module.css",
        ".bad { color: red; } @layer primitives { .ok { color: blue; } }",
      ),
      ...parseRules(
        "src/components/timeline/Shared.module.css",
        ".shared { opacity: 1; } .shared > .child { margin-bottom: 4px; }",
      ),
      ...parseRules(
        "src/components/thread/Consumer.module.css",
        '.box { composes: shared from "../timeline/Shared.module.css"; }',
      ),
    ];
    expect(findUnlayeredUiPrimitiveOffenders(ui)).toEqual([
      "src/components/ui/Btn.module.css:1 .bad",
      "src/components/timeline/Shared.module.css:1 .shared",
    ]);

    const amoled = parseRules(
      TOKENS,
      ':root[data-surface="amoled"] { --a: 1; } @media (prefers-reduced-transparency: reduce) { :root { --a: 2; } } @media (prefers-contrast: more) { :root { --a: 3; } } @media (prefers-contrast: more) and (prefers-reduced-transparency: reduce) { :root { --a: 4; } }',
    );
    expect(findAmoledSpecificityParityOffenders(amoled)).toEqual([
      `--a: missing ${REDUCED_TRANSPARENCY} override on amoled`,
      `--a: missing stepped-up ${HIGH_CONTRAST} override on amoled`,
      "--a: missing @media (prefers-contrast: more) and (prefers-reduced-transparency: reduce) override on amoled",
    ]);

    const mat = parseRules(
      MATERIAL,
      ".onGlass { --bg-surface: #111; --extra: 1; } .onVibrancy { --bg-surface: #222; }",
    );
    expect(findMaterialParityOffenders(mat)).toEqual(
      expect.arrayContaining([
        "--bg-surface: .onGlass=#111 vs .onVibrancy=#222",
        "--extra: .onGlass=1 vs .onVibrancy=missing",
      ]),
    );

    const redGlass = parseRules(
      TOKENS,
      ":root { --on-glass-a: 1; --on-glass-b: 2; } @media (prefers-reduced-transparency: reduce) { :root { --on-glass-a: 3; } }",
    );
    expect(findMissingReducedOnGlassOffenders(redGlass)).toEqual(["--on-glass-b"]);

    const gComp = parseRules(
      f,
      ".bad { composes: glassPill from '../styles/material.module.css'; } .ok { composes: glassPill onGlass from '../styles/material.module.css'; }",
    );
    expect(findGlassWithoutOnGlassOffenders(gComp)).toEqual([`${f}:1 .bad`]);
  });

  it("ignores transparent ::selection rules but checks mixed selector lists", () => {
    const rules = parseRules(
      f,
      `.full::selection { color: transparent; }
       .bad, .full::selection { color: transparent; }
       .full::selection, .label::selection { color: transparent; }`,
    );
    expect(findInFlowHoverHiddenOffenders(rules)).toEqual([
      `${f}:2 .bad, .full::selection missing pointer-events: none`,
      `${f}:2 .bad, .full::selection missing position: absolute overlay`,
    ]);
  });

  it("catches ungated hover, rail row drift, typography/pill/hover-layout violations, and allowlisted CSS drift", () => {
    const hv = parseRules(
      f,
      ".bad:hover { color: red; } @media (hover: hover) { .bad2:hover { color: red; } } @media (any-hover: hover) { .ok:hover { color: red; } }",
    );
    expect(findUngatedHoverOffenders(hv)).toEqual([`${f}:1 .bad:hover`, `${f}:1 .bad2:hover`]);

    const rail = parseRules(
      "src/components/sidebar/ThreadList.module.css",
      ".rowWrap { border-radius: 4px; } .rowWrapActive { background: var(--bg-control); }",
    );
    expect(findSelectedRailRowOffenders(rail)).toEqual([
      "src/components/sidebar/ThreadList.module.css .rowWrap border-radius=4px",
      "src/components/sidebar/ThreadList.module.css .rowWrapActive background=var(--bg-control)",
      "src/components/sidebar/ThreadList.module.css:1 .rowWrapActive background: var(--bg-control)",
      'src/components/sidebar/ThreadList.module.css :root[data-window-active="false"] .rowWrapActive missing inactive-window dimming',
      "src/components/sidebar/ThreadList.module.css .rowWrapActive missing forced-colors Highlight/HighlightText parity",
    ]);

    expect(
      findDisallowedContentPunctuationOffenders(
        parseRules(
          f,
          '.mid::before { content: "·"; } .em::before { content: "—"; } .ok::before { content: "–"; }',
        ),
      ),
    ).toEqual([`${f}:1 .mid::before content: "·"`, `${f}:1 .em::before content: "—"`]);

    expect(
      findMissingSmTrackingOffenders(
        parseRules(
          f,
          ".bad { font-size: var(--text-sm); } .ok { font-size: var(--text-sm); letter-spacing: var(--text-sm-tracking); }",
        ),
      ),
    ).toEqual([`${f}:1 .bad`]);
    expect(
      findFontWeightOffenders(
        parseRules(
          "src/components/ui/Button.module.css",
          ".a { font-weight: 600; font-size: var(--text-sm); }",
        ),
      ),
    ).toEqual([
      "src/components/ui/Button.module.css:1 .a font-weight: 600 with --text-sm",
      "src/components/ui/Button.module.css:1 .a font-weight: 600 in Button.module.css",
    ]);
    expect(
      findPillCornerShapeOffenders(
        parseRules(
          f,
          ".bad { border-radius: var(--radius-full); corner-shape: superellipse(1.55); }",
        ),
      ),
    ).toEqual([`${f}:1 .bad border-radius: var(--radius-full); corner-shape: superellipse(1.55)`]);
    expect(
      findHoverLayoutShiftOffenders(parseRules(f, ".bad:hover { padding-left: 8px; }")),
    ).toEqual([`${f}:1 .bad:hover padding-left: 8px`]);
    expect(findInFlowHoverHiddenOffenders(parseRules(f, ".bad { color: transparent; }"))).toEqual([
      `${f}:1 .bad missing pointer-events: none`,
      `${f}:1 .bad missing position: absolute overlay`,
    ]);

    expect(
      findPillDriftOffenders(
        parseRules(f, ".bad { border-radius: var(--radius-full); padding: 0 8px; }"),
        new Set([`${f} .stale`]),
      ),
    ).toEqual({
      badgeOffenders: [`${f}:1 .bad`],
      staleBadges: [`${f} .stale`],
    });
    expect(
      findStaticStatusDotOffenders(
        parseRules(f, ".dot { border-radius: 50%; width: 6px; height: 6px; }"),
        new Set([`${f} .stale`]),
      ),
    ).toEqual({
      offenders: [`${f}:1 .dot`],
      stale: [`${f} .stale`],
    });
    expect(
      findBackdropAncestorWillChangeOpacityOffenders(
        parseRules("src/components/ui/Overlay.module.css", ".panel { will-change: opacity; }"),
      ),
    ).toEqual(["src/components/ui/Overlay.module.css:1 .panel will-change: opacity"]);
    expect(
      findThinFocusRingOffenders(
        parseRules(
          f,
          ".link:focus-visible, .file:focus-visible { outline: 1.5px solid var(--ring); } .link:focus-visible, .bad:focus-visible { outline: 1.5px solid var(--ring); }",
        ),
        new Set([`${f} .link:focus-visible, .file:focus-visible`, `${f} .stale`]),
      ),
    ).toEqual({
      offenders: [`${f}:1 .link:focus-visible, .bad:focus-visible`],
      stale: [`${f} .stale`],
    });
    expect(
      findBackdropFilterOwnerOffenders(
        parseRules(f, ".bad { backdrop-filter: blur(8px); }"),
        new Set(["src/components/stale.module.css"]),
      ),
    ).toEqual({
      offenders: [`${f}:1 .bad`],
      stale: ["src/components/stale.module.css"],
    });
    expect(
      findDuplicateOpacityKeyframesOffenders(
        parseRules(f, "@keyframes myFade { from { opacity: 0; } to { opacity: 1; } }"),
      ),
    ).toEqual([`${f} @keyframes myFade`]);
    expect(
      findUnusedRootTokenOffenders(parseRules(TOKENS, ":root { --used-tok: 1; --dead-tok: 2; }"), {
        "src/a.css": ".a { color: var(--used-tok); }",
      }),
    ).toEqual(["--dead-tok"]);
    expect(
      findGlassSurfaceSwapBlurOffenders(
        parseRules(f, ".g { backdrop-filter: blur(8px); } .bad { filter: var(--swap-blur); }"),
        new Set(),
      ),
    ).toEqual([`${f}:1 .bad filter: var(--swap-blur)`]);
    expect(
      findSpinnerSurfaceCenteringOffenders([
        ...parseRules(
          "src/components/ui/EmptyPane.module.css",
          "@layer primitives { .pane { display: flex; align-items: flex-start; } .inline { display: flex; } .busyLabel { display: inline-grid; } }",
        ),
        ...parseRules(
          "src/components/settings/SettingsParts.module.css",
          "@media (max-height: 420px) { .view:not(:has(.view)) > * { flex: none; } }",
        ),
      ]),
    ).toEqual([
      "src/components/ui/EmptyPane.module.css .pane align-items=flex-start",
      "src/components/ui/EmptyPane.module.css .pane justify-content=missing",
      "src/components/ui/EmptyPane.module.css .pane align-self=missing",
      "src/components/ui/EmptyPane.module.css .pane::before flex=missing",
      "src/components/ui/EmptyPane.module.css .pane::after flex=missing",
      "src/components/ui/EmptyPane.module.css @media (max-height: 420px) .pane min-height=missing",
      'src/components/ui/EmptyPane.module.css :global(:root[data-keyboard-open="true"]) .pane min-height=missing',
      "src/components/ui/EmptyPane.module.css .inline align-items=missing",
      "src/components/ui/EmptyPane.module.css .inline justify-content=missing",
      "src/components/ui/EmptyPane.module.css .busyLabel place-items=missing",
      "src/components/settings/SettingsParts.module.css:1 .view:not(:has(.view)) > * flex: none overrides loading pane growth",
    ]);
    expect(
      findTopPinnedSettingsStateOffenders(
        parseRules(
          "src/components/ui/SettingsList.module.css",
          ".row { display: flex; align-items: center; } .row > .state { align-self: flex-start; } .summaryBody > .state { grid-area: 1 / 2; }",
        ),
      ),
    ).toEqual([
      "src/components/ui/SettingsList.module.css:1 .row > .state top-pins .state via align-self: flex-start",
      "src/components/ui/SettingsList.module.css:1 .summaryBody > .state top-pins .state onto row 1",
    ]);
    expect(
      findTopPinnedSettingsStateOffenders(
        parseRules(
          "src/components/ui/SettingsList.module.css",
          ".row { display: flex; align-items: center; } .summaryBody { display: flex; align-items: center; } .summaryBody > .state { align-self: center; }",
        ),
      ),
    ).toEqual([]);

    expect(
      findSeamlessListHitGapOffenders(
        parseRules(
          "src/components/sidebar/QuickSwitcher.module.css",
          ".row::after { position: absolute; inset: calc(var(--space-1) / -2) 0; }",
        ),
      ),
    ).toContain(
      "src/components/sidebar/QuickSwitcher.module.css missing negative-inset .row::after",
    );

    expect(
      findFlowInflatingTouchLinkOffenders(
        parseRules(
          "src/components/swarm/SwarmDialog.module.css",
          ".phone .peerLink { min-height: 44px; }",
        ),
      ),
    ).toEqual([
      "src/components/swarm/SwarmDialog.module.css:1 .phone .peerLink min-height: 44px on inline .peerLink",
      "src/components/swarm/SwarmDialog.module.css missing .phone .peerLink::before 44px hit expansion",
    ]);
    expect(
      findFlowInflatingTouchLinkOffenders(
        parseRules(
          "src/components/swarm/SwarmDialog.module.css",
          ".phone .peerLink { position: relative; }",
        ),
      ),
    ).toEqual([
      "src/components/swarm/SwarmDialog.module.css missing .phone .peerLink::before 44px hit expansion",
    ]);
    expect(
      findFlowInflatingTouchLinkOffenders(
        parseRules(
          "src/components/swarm/SwarmDialog.module.css",
          '.phone .peerLink { position: relative; } .phone .peerLink::before { content: ""; position: absolute; inset: calc(50% - 22px) -4px; min-width: 44px; }',
        ),
      ),
    ).toEqual([]);

    expect(
      findFirstChildLineHeightOffenders(
        parseRules(f, ".status > :first-child { height: 1lh; } .slot { height: 1lh; }"),
      ),
    ).toEqual([`${f}:1 .status > :first-child height: 1lh on > :first-child`]);

    expect(
      findHighContrastBorderParityOffenders(
        parseRules(
          f,
          "@media (prefers-contrast: more) { .a { border-color: var(--border-subtle); } .b { border-top: 1px solid var(--border-subtle); } } @media (forced-colors: active) { .a { border-color: CanvasText; } }",
        ),
      ),
    ).toEqual([`${f}:1 .b .b missing forced-colors: active parity`]);

    expect(
      findIconPressScaleOffenders(
        parseRules(
          f,
          [
            ".bad { width: 26px; height: 26px; border-radius: var(--radius-full); } .bad:active { background: var(--bg-active); }",
            ".none { width: 26px; height: 26px; border-radius: var(--radius-full); } .none:active { transform: none; }",
            ".clear { height: 26px; border-radius: var(--radius-full); } .clearIcon { width: 26px; } .clear:active { background: var(--bg-active); }",
            ".fixedClear { height: 26px; border-radius: var(--radius-full); } .fixedClearIcon { width: 26px; } .fixedClear:active { background: var(--bg-active); } .fixedClearIcon:active { transform: var(--press-control); }",
            ".ok { width: 26px; height: 26px; border-radius: var(--radius-full); } .ok:active { transform: var(--press-control); }",
          ].join(" "),
        ),
      ),
    ).toEqual([
      `${f} .bad:active missing transform: var(--press-control)`,
      `${f} .none:active missing transform: var(--press-control)`,
      `${f} .clearIcon:active missing transform: var(--press-control)`,
    ]);

    expect(
      findUnusedModuleCustomPropertyOffenders(
        parseRules(f, ".a { --used-mod: 1px; --dead-mod: 2px; }"),
        { [f]: ".a { gap: var(--used-mod); }" },
      ),
    ).toEqual([`--dead-mod (${f})`]);

    expect(
      findDirectOnGlassTokenOffenders(
        parseRules(f, ".a { border-top: 1px solid var(--on-glass-border-subtle); }"),
      ),
    ).toEqual([`${f}:1 .a border-top: 1px solid var(--on-glass-border-subtle)`]);

    expect(
      findCornerShapeDriftOffenders(
        parseRules(
          f,
          ".hasCorner { border-radius: var(--radius-md); corner-shape: var(--corner-shape, round); } .missing { border-radius: var(--radius-lg); } .uncomp { border-radius: var(--radius-xs); corner-shape: var(--corner-shape, round); }",
        ),
      ),
    ).toEqual([
      `${f}:1 .missing missing corner-shape for var(--radius-lg)`,
      `${f}:1 .uncomp corner-shape on uncompensated var(--radius-xs)`,
    ]);

    expect(
      findInlineCodeFontDriftOffenders(
        parseRules(
          f,
          ".bad { font-size: var(--text-code-inline); } .ok { font-family: var(--font-mono); font-size: var(--text-code-inline); }",
        ),
      ),
    ).toEqual([`${f}:1 .bad uses var(--text-code-inline) on non-monospace rule`]);
  });
});
