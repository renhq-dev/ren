import { describe, expect, it } from "vitest";
import { isNode } from "../../test/ast";
import {
  collectCssModuleDefaultImports,
  collectJsxOpeningElements,
  collectJsxTagNames,
  label,
  parseRules,
  parseSelectors,
  parseSelectorTarget,
  parseTsModule,
  readExportedNumberConstant,
  resolveCssModuleClassRefs,
  resolveStaticStringValues,
  ruleKey,
  splitSelectorList,
  stripCssComments,
  subjectClasses,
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

  it("resolves static class maps, const aliases, ternaries, and cross-file imports while flagging unresolved indirections", () => {
    const sources: Record<string, string> = {
      "src/components/ui/maps.ts": `
        import styles from "./ReadingDialog.module.css";
        export const EXTRA_WIDTH = { file: styles.fileWidth };
        export const SURFACE_MAP = { quick: "glass", normal: "opaque" } as const;
      `,
      "src/components/ui/ReadingDialog.tsx": `
        import styles from "./ReadingDialog.module.css";
        import { EXTRA_WIDTH, SURFACE_MAP } from "./maps";
        const BASE = styles.panel;
        const WIDTH_CLASS = {
          transcript: styles.transcriptWidth,
          visual: styles.visualWidth,
          ...EXTRA_WIDTH,
        };
        export function Demo(props: { kind: "transcript" | "visual" | "file"; sheet?: boolean; dynamic: string }) {
          return (
            <>
              <Dialog
                class={\`\${BASE} \${WIDTH_CLASS[props.kind]} \${props.sheet ? styles.sheet : ""}\`}
                surface={SURFACE_MAP[props.kind]}
              />
              <Dialog class={[BASE, props.dynamic].filter(Boolean).join(" ")} />
            </>
          );
        }
      `,
    };
    const file = "src/components/ui/ReadingDialog.tsx";
    const { program } = parseTsModule(file, sources[file] ?? "");
    const dialogs = collectJsxOpeningElements(program, new Set(["Dialog"]));
    const classExpr = (i: number) => {
      const attr = dialogs[i]?.attrs.get("class");
      if (!attr || !isNode(attr.value)) throw new Error("expected JSX attribute value");
      return attr.value.type === "JSXExpressionContainer" && isNode(attr.value.expression)
        ? attr.value.expression
        : attr.value;
    };
    expect(resolveCssModuleClassRefs(file, classExpr(0), sources)).toEqual({
      refs: [
        ["src/components/ui/ReadingDialog.module.css", "panel"],
        ["src/components/ui/ReadingDialog.module.css", "transcriptWidth"],
        ["src/components/ui/ReadingDialog.module.css", "visualWidth"],
        ["src/components/ui/ReadingDialog.module.css", "fileWidth"],
        ["src/components/ui/ReadingDialog.module.css", "sheet"],
      ],
      unresolved: [],
    });
    expect(resolveCssModuleClassRefs(file, classExpr(1), sources)).toEqual({
      refs: [["src/components/ui/ReadingDialog.module.css", "panel"]],
      unresolved: ["props.dynamic"],
    });

    const surfaceAttr = dialogs[0]?.attrs.get("surface");
    if (!surfaceAttr || !isNode(surfaceAttr.value))
      throw new Error("expected surface attribute value");
    const surfaceExpr =
      surfaceAttr.value.type === "JSXExpressionContainer" && isNode(surfaceAttr.value.expression)
        ? surfaceAttr.value.expression
        : surfaceAttr.value;
    expect(resolveStaticStringValues(file, surfaceExpr, sources)).toEqual({
      values: ["glass", "opaque"],
      unresolved: [],
    });
  });
});
