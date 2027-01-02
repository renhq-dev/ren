import { describe, expect, it } from "vitest";
import { must } from "../../test/assert";
import {
  collectCssModuleDefaultImports,
  collectJsxTagNames,
  hasStatefulFeature,
  isFeaturelessCompound,
  label,
  parseRules,
  parseSelectors,
  parseSelectorTarget,
  readExportedNumberConstant,
  resolveRuleSelectors,
  ruleKey,
  selectorCompounds,
  splitSelectorList,
  stripCssComments,
  subjectClasses,
  subjectCompound,
} from "./parse";

describe("cssInvariants PostCSS and AST parsers", () => {
  it("preserves escaped quotes, comments inside strings, and unbalanced quotes in url()", () => {
    const rules = parseRules(
      "synthetic/strings.module.css",
      `
        .escaped {
          content: "a \\" } ; b";
          color: var(--text-primary);
        }
        .commentInString {
          content: "/* not a comment */";
          /* real comment */
          background: /* inline comment */ var(--bg-surface);
        }
        .dataUrl {
          background-image: url("data:image/svg+xml,<svg attr='1'></svg>");
          opacity: 1;
        }
      `,
    );
    expect(rules.map((r) => [r.selector, r.line])).toEqual([
      [".escaped", 2],
      [".commentInString", 6],
      [".dataUrl", 11],
    ]);
    expect(rules[0]?.decls.get("content")).toBe('"a \\" } ; b"');
    expect(rules[0]?.decls.get("color")).toBe("var(--text-primary)");
    expect(rules[1]?.decls.get("content")).toBe('"/* not a comment */"');
    expect(rules[1]?.decls.get("background")).toBe("var(--bg-surface)");
    expect(rules[2]?.decls.get("opacity")).toBe("1");
  });

  it("handles CSS nesting, @property at-rules, duplicate declarations, and :line labels", () => {
    const rules = parseRules(
      "synthetic/nested.module.css",
      `
        @property --demo {
          syntax: "<number>";
          inherits: false;
        }
        @media (any-hover: hover) {
          .parent {
            color: var(--text-muted);
            color: var(--text-primary);
            &:hover {
              opacity: 0.8;
            }
          }
        }
      `,
    );
    expect(rules.map(label)).toEqual([
      "synthetic/nested.module.css:2 @property --demo",
      "synthetic/nested.module.css:7 .parent",
      "synthetic/nested.module.css:10 &:hover",
    ]);
    expect(rules.map(ruleKey)).toEqual([
      "synthetic/nested.module.css @property --demo",
      "synthetic/nested.module.css .parent",
      "synthetic/nested.module.css &:hover",
    ]);
    expect(rules[0]?.decls.get("inherits")).toBe("false");
    expect(rules[1]?.entries).toEqual([
      ["color", "var(--text-muted)"],
      ["color", "var(--text-primary)"],
    ]);
    expect(rules[1]?.decls.get("color")).toBe("var(--text-primary)");
    expect(rules[1]?.context).toEqual(["@media (any-hover: hover)"]);
    expect(rules[2]?.context).toEqual(["@media (any-hover: hover)", ".parent"]);
  });

  it("strips real CSS comments while preserving comments inside string literals", () => {
    const stripped = stripCssComments(
      "synthetic/comments.css",
      `
        /* var(--dead) */
        .a {
          content: "/* var(--kept-string) */";
          padding: /* var(--dead-inline) */ var(--used);
        }
      `,
    );
    expect(stripped).not.toContain("--dead");
    expect(stripped).toContain("--kept-string");
    expect(stripped).toContain("--used");
  });

  it("parses selector targets and subject classes without tripping on :not(), attributes, or combinators", () => {
    expect(splitSelectorList('.a[data-x="1,2"]:not(.b, .c), .d > .e')).toEqual([
      '.a[data-x="1,2"]:not(.b, .c)',
      ".d > .e",
    ]);
    expect(
      parseSelectors(".wrap > .phone[data-short]:not(.x)::after").map(parseSelectorTarget),
    ).toEqual([{ target: ".phone::after", host: ".phone" }]);
    expect(parseSelectors(".wrap > .phone[data-short]:not(.x)::after").map(subjectClasses)).toEqual(
      [[".phone"]],
    );
    expect(parseSelectors("@property --go")).toEqual([]);
  });

  it("extracts JSX tags and CSS module imports via AST rather than regex", () => {
    const code = `
      import styles from "./Panel.module.css";
      import type { Props } from "./types";
      const text = "<Dialog class={fake} /> <dl>";
      export function View() {
        return <ReadingDialog class={styles.panel}><ReadingHeader /></ReadingDialog>;
      }
    `;
    const { modules } = collectCssModuleDefaultImports("src/components/x/View.tsx", code);
    expect([...modules.entries()]).toEqual([["styles", "src/components/x/Panel.module.css"]]);
    expect([...collectJsxTagNames("src/components/x/View.tsx", code)].sort()).toEqual([
      "ReadingDialog",
      "ReadingHeader",
    ]);
    expect(
      readExportedNumberConstant("synthetic/consts.ts", "LIMIT", {
        "synthetic/consts.ts": "export const LIMIT = 768;\nexport const NEG = -12;",
      }),
    ).toBe(768);
  });

  it("classifies featureless and stateful compounds, including :global(...) wrappers", () => {
    const subj = (sel: string) => subjectCompound(must(parseSelectors(sel)[0], sel));
    const first = (sel: string) =>
      must(selectorCompounds(must(parseSelectors(sel)[0], sel))[0], sel);

    expect(isFeaturelessCompound(subj(".a > *"))).toBe(true);
    expect(isFeaturelessCompound(subj(".a > :last-child"))).toBe(true);
    expect(isFeaturelessCompound(subj(".a > :not(.header)"))).toBe(true);
    expect(isFeaturelessCompound(subj(".a > :global(*)"))).toBe(true);
    expect(isFeaturelessCompound(subj(".a > :is(.ok, *)"))).toBe(true);
    expect(isFeaturelessCompound(subj(".a > :global(.ren-thread-link)"))).toBe(false);
    expect(isFeaturelessCompound(subj(".a > :is(.x, [data-y])"))).toBe(false);
    expect(isFeaturelessCompound(subj(".a > :where(button, .b)"))).toBe(false);

    expect(hasStatefulFeature(first(".a[data-open] .b"))).toBe(true);
    expect(hasStatefulFeature(first(".a:not([data-centered]) .b"))).toBe(true);
    expect(hasStatefulFeature(first(":global([data-self-host]) .b"))).toBe(true);
    expect(hasStatefulFeature(first(".a:has(:focus-visible) .b"))).toBe(true);
    expect(hasStatefulFeature(first(".a.b .c"))).toBe(false);
  });

  it("resolves native CSS nesting across explicit &, subject refinement, implicit descendants, and nested @media blocks", () => {
    const rules = parseRules(
      "synthetic/nesting.module.css",
      `
        .fileBar:has(:focus-visible) {
          & > * { pointer-events: auto; }
        }
        .rail[data-ready] {
          @media (min-width: 768px) {
            .tab.active > * { opacity: 0; }
          }
        }
        .item:nth-child(2n of .visible) {
          @media (min-width: 768px) { color: red; }
        }
        .a, .b {
          & + * { margin-top: 8px; }
        }
        .canvas:not([data-centered]) .below > * {
          &:last-child { margin-bottom: 20px; }
          :last-child& { margin-bottom: 20px; }
        }
        :root[data-window-active="false"] button {
          &:hover { color: gray; }
        }
        @keyframes fade {
          to { opacity: 1; }
        }
      `,
    );
    expect(
      rules.map((r) => [r.line, resolveRuleSelectors(r).map((sel) => sel.toString().trim())]),
    ).toEqual([
      [3, [".fileBar:has(:focus-visible) > *"]],
      [7, [".rail[data-ready] .tab.active > *"]],
      [11, [".item:nth-child(2n of .visible)"]],
      [14, [".a + *", ".b + *"]],
      [17, [".canvas:not([data-centered]) .below > *:last-child"]],
      [18, [".canvas:not([data-centered]) .below > :last-child:is(*)"]],
      [21, [':root[data-window-active="false"] button:hover']],
      [24, []],
    ]);
  });
});
