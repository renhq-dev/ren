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
import { QA_SCENARIO_NAMES } from "../../../scripts/qa-scenarios/index";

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
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "max-height",
  "top",
  "right",
  "bottom",
  "left",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "font-size",
  "font-weight",
]);

function countBareLoadingBoundaries(file: string, source: string): number {
  if (!source.includes("<Loading")) return 0;
  let count = 0;
  walk(parseTsModule(file, source).program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || node.name.name !== "Loading") return;
    const attrs = jsxAttributes(node);
    if (!attrs.has("fallback")) count++;
  });
  return count;
}

function findBareLoadingLines(file: string, source: string): string[] {
  if (!source.includes("<Loading")) return [];
  const lines: string[] = [];
  walk(parseTsModule(file, source).program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || node.name.name !== "Loading") return;
    if (!jsxAttributes(node).has("fallback")) {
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
  return prop?.toLowerCase() ?? null;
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

  it("registers the layout-stability QA scenario", () => {
    expect(QA_SCENARIO_NAMES).toContain("layout-stability");
  });
});

describe("layout stability detector non-vacuity", () => {
  it("flags bare <Loading> while allowing <Loading fallback={...}>", () => {
    expect(
      countBareLoadingBoundaries(
        "src/components/Bad.tsx",
        "export const Bad = () => <Loading><Child /></Loading>;",
      ),
    ).toBe(1);
    expect(
      countBareLoadingBoundaries(
        "src/components/Good.tsx",
        "export const Good = () => <Loading fallback={<div />}><Child /></Loading>;",
      ),
    ).toBe(0);
  });

  it("flags non-zero layout transitions while allowing transform/opacity and 0ms snaps", () => {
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
          fakeRule([
            ["transition-property", "width, opacity"],
            ["transition-duration", "150ms, 150ms"],
          ]),
        ],
        new Set(),
      ).offenders,
    ).toHaveLength(2);
    expect(
      findLayoutTransitionOffenders(
        [
          fakeRule([["transition", "transform 160ms ease, opacity 120ms ease"]]),
          fakeRule([["transition", "height 0ms linear"]]),
        ],
        new Set(),
      ).offenders,
    ).toEqual([]);
  });
});
