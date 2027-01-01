import { describe, expect, it } from "vitest";
import { isNode, jsxAttributes, lineAt, parseTsModule, walk } from "../ast";
import {
  NON_TEST_SOURCES,
  RULES,
  label,
  ruleKey,
  splitTopLevel,
  type Rule,
} from "../../styles/cssInvariants/parse";

const BARE_LOADING_ALLOWLIST: Readonly<Record<string, number>> = {
  "src/components/AppNewThreadStage.tsx": 1,
  "src/components/composer/QueueBar.tsx": 3,
  "src/components/rightSidebar/RightSidebar.tsx": 1,
  "src/components/swarm/SwarmOverlay.tsx": 1,
  "src/components/timeline/StatusRow.tsx": 1,
  "src/components/timeline/TimelineRow.tsx": 3,
  "src/components/timeline/WaitingMenu.tsx": 1,
  "src/components/ui/MediaViewer.tsx": 1,
};
const BARE_LOADING_MAX_CALLS = 12;

const LAYOUT_TRANSITION_ALLOWLIST = new Set([
  "src/components/topBar/TopChrome.module.css .mobileSlot",
]);

const LAYOUT_TRANSITION_PROPS = new Set([
  "all",
  "width",
  "min-width",
  "max-width",
  "inline-size",
  "min-inline-size",
  "max-inline-size",
  "height",
  "min-height",
  "max-height",
  "block-size",
  "min-block-size",
  "max-block-size",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "inset-block",
  "inset-inline",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "margin-block",
  "margin-inline",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-block",
  "padding-inline",
  "grid-template-rows",
  "grid-template-columns",
  "flex-basis",
  "gap",
  "row-gap",
  "column-gap",
  "font-size",
  "font-weight",
]);

function isNullishFallbackAttr(attr: unknown): boolean {
  if (!isNode(attr) || attr.type !== "JSXAttribute") return true;
  const value = attr.value;
  if (!isNode(value) || value.type !== "JSXExpressionContainer") return false;
  const expr = value.expression;
  if (!isNode(expr)) return false;
  if (expr.type === "Literal" && (expr.value === null || expr.value === false)) return true;
  if (expr.type === "Identifier" && expr.name === "undefined") return true;
  return false;
}

function isBareLoadingElement(node: unknown): boolean {
  if (!isNode(node) || node.type !== "JSXOpeningElement" || !isNode(node.name)) return false;
  if (node.name.type !== "JSXIdentifier" || node.name.name !== "Loading") return false;
  const attrs = jsxAttributes(node);
  if (!attrs.has("fallback")) return true;
  return isNullishFallbackAttr(attrs.get("fallback"));
}

function countBareLoadingBoundaries(file: string, source: string): number {
  if (!source.includes("<Loading")) return 0;
  let count = 0;
  walk(parseTsModule(file, source).program, (node) => {
    if (isBareLoadingElement(node)) count++;
  });
  return count;
}

function findBareLoadingLines(file: string, source: string): string[] {
  if (!source.includes("<Loading")) return [];
  const lines: string[] = [];
  walk(parseTsModule(file, source).program, (node) => {
    if (isBareLoadingElement(node)) {
      lines.push(`${file}:${lineAt(source, node.start)}`);
    }
  });
  return lines;
}

function transitionPropertyFromLayer(layer: string): string | null {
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
  if (tokens.length === 0) return null;
  if (tokens.some((token) => token.toLowerCase() === "none")) return null;
  const prop =
    tokens.find(
      (token) =>
        !/^-?(?:\d+\.?\d*|\.\d+)m?s$/i.test(token) &&
        !/^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|allow-discrete|normal)$/i.test(
          token,
        ) &&
        !/^(?:cubic-bezier|steps|linear)\(/i.test(token) &&
        !/^var\(--(?:dur|ease)-/i.test(token),
    ) ?? null;
  const duration =
    tokens.find((token) => /^(?:-?(?:\d+\.?\d*|\.\d+)m?s|var\(--dur-[\w-]+\))$/i.test(token)) ??
    null;
  if (duration && /^0(?:\.0+)?m?s$/i.test(duration)) return null;
  if (!prop) return duration ? "all" : null;
  return prop.toLowerCase();
}

function findLayoutTransitionOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string> = LAYOUT_TRANSITION_ALLOWLIST,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const rule of rules) {
    if (!rule.file.endsWith(".module.css") || rule.file.startsWith("src/components/design/")) {
      continue;
    }
    const key = ruleKey(rule);
    let flagged = false;
    for (const [property, value] of rule.entries) {
      if (property === "transition") {
        for (const layer of splitTopLevel(value)) {
          const prop = transitionPropertyFromLayer(layer);
          if (prop && LAYOUT_TRANSITION_PROPS.has(prop)) {
            if (allowlist.has(key)) used.add(key);
            else offenders.push(`${label(rule)} transition: ${layer}`);
            flagged = true;
          }
        }
      } else if (property === "transition-property") {
        const durations = splitTopLevel(rule.decls.get("transition-duration") ?? "");
        const props = splitTopLevel(value);
        for (let i = 0; i < props.length; i++) {
          const prop = (props[i] ?? "").trim().toLowerCase();
          if (!LAYOUT_TRANSITION_PROPS.has(prop)) continue;
          const dur = durations.length ? (durations[i % durations.length] ?? "").trim() : "";
          if (!/^0(?:\.0+)?m?s$/i.test(dur)) {
            if (allowlist.has(key)) used.add(key);
            else offenders.push(`${label(rule)} transition-property: ${prop}`);
            flagged = true;
          }
        }
      }
    }
    if (flagged && allowlist.has(key)) used.add(key);
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

describe("layout stability contracts", () => {
  it("confines bare <Loading> boundaries without fallback to the ratcheted allowlist", () => {
    const counts: Record<string, number> = {};
    const unexpected: string[] = [];
    for (const [file, source] of Object.entries(NON_TEST_SOURCES)) {
      if (!file.startsWith("src/components/") || !file.endsWith(".tsx")) continue;
      const count = countBareLoadingBoundaries(file, source);
      if (count > 0) {
        counts[file] = count;
        if (!(file in BARE_LOADING_ALLOWLIST) || count > (BARE_LOADING_ALLOWLIST[file] ?? 0)) {
          unexpected.push(...findBareLoadingLines(file, source));
        }
      }
    }
    expect(
      unexpected,
      "Do not add bare <Loading> boundaries in flow; use LazyBoundary, preload before reveal, or reserve space with a fallback",
    ).toEqual([]);
    expect(
      counts,
      "Tighten or remove stale entries in BARE_LOADING_ALLOWLIST in src/test/contracts/layoutStability.test.ts",
    ).toEqual(BARE_LOADING_ALLOWLIST);
    expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(
      BARE_LOADING_MAX_CALLS,
    );
  });

  it("bans layout-property CSS transitions in shipped component stylesheets", () => {
    const result = findLayoutTransitionOffenders(RULES);
    expect(result.offenders).toEqual([]);
    expect(
      result.stale,
      "Remove stale entries from LAYOUT_TRANSITION_ALLOWLIST in src/test/contracts/layoutStability.test.ts",
    ).toEqual([]);
  });
});

describe("layout stability detector non-vacuity", () => {
  it("flags bare <Loading> and nullish fallbacks while allowing real fallbacks", () => {
    expect(
      countBareLoadingBoundaries(
        "src/components/Bad.tsx",
        "export const Bad = () => <Loading><Child /></Loading>;",
      ),
    ).toBe(1);
    expect(
      countBareLoadingBoundaries(
        "src/components/BadNull.tsx",
        "export const BadNull = () => <Loading fallback={null}><Child /></Loading>;",
      ),
    ).toBe(1);
    expect(
      countBareLoadingBoundaries(
        "src/components/BadUndef.tsx",
        "export const BadUndef = () => <Loading fallback={undefined}><Child /></Loading>;",
      ),
    ).toBe(1);
    expect(
      countBareLoadingBoundaries(
        "src/components/Good.tsx",
        "export const Good = () => <Loading fallback={<div />}><Child /></Loading>;",
      ),
    ).toBe(0);
  });

  it("flags layout, all, omitted-property, and grid/logical transitions while allowing compositor props and 0ms/none", () => {
    const fakeRule = (entries: Array<[string, string]>): Rule => ({
      file: "src/components/Example.module.css",
      selector: ".box",
      context: [],
      line: 1,
      entries,
      decls: new Map(entries),
    });
    expect(
      findLayoutTransitionOffenders(
        [
          fakeRule([["transition", "height 160ms ease, opacity 120ms ease"]]),
          fakeRule([["transition", "all 150ms ease"]]),
          fakeRule([["transition", "150ms ease"]]),
          fakeRule([["transition", "grid-template-rows 180ms ease"]]),
          fakeRule([["transition", "gap 120ms ease, inline-size 120ms ease"]]),
          fakeRule([
            ["transition-property", "width, flex-basis, opacity"],
            ["transition-duration", "150ms, 150ms, 150ms"],
          ]),
        ],
        new Set(),
      ).offenders,
    ).toHaveLength(8);
    expect(
      findLayoutTransitionOffenders(
        [
          fakeRule([["transition", "transform 160ms ease, opacity 120ms ease"]]),
          fakeRule([["transition", "height 0ms linear"]]),
          fakeRule([["transition", "none"]]),
          fakeRule([["transition", "0ms ease"]]),
        ],
        new Set(),
      ).offenders,
    ).toEqual([]);
  });
});
