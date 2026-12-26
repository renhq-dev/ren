import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkCssModules } from "./check-css-modules.mjs";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-css-modules-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("check-css-modules", () => {
  it("accepts dot, optional chain, bracket, template, and parenthesized access on a default import", () => {
    const dir = createFixture({
      "src/Card.module.css": `
        .root { display: block; }
        .opt { display: flex; }
        .title { font-weight: 600; }
        .optBracket { opacity: 1; }
        .tpl { margin: 0; }
        .body { color: inherit; }
        .paren { padding: 4px; }
      `,
      "src/Card.tsx": `
        import styles from "./Card.module.css";
        import type TypeOnly from "./TypeOnly.module.css";
        export type { default as TypeReExport } from "./TypeOnly.module.css";
        export type * from "./TypeOnly.module.css";
        export type { styles };
        type StylesMap = typeof styles;
        type RootType = typeof styles.root;
        export type UnusedRef = TypeOnly | StylesMap | RootType;
        export function Card() {
          return (
            <h1 class={styles.root} data-opt={styles?.opt} data-paren={(styles).paren}>
              {styles["title"]}
              {styles?.["optBracket"]}
              {styles[\`tpl\`]}
              {styles?.[\`body\`]}
            </h1>
          );
        }
      `,
    });
    const result = checkCssModules(dir);
    expect(result.moduleCount).toBe(1);
    expect(result.errors).toEqual([]);
  });

  it("reports missing CSS module files and missing composes target files", () => {
    const dir = createFixture({
      "src/Local.module.css": `
        .btn {
          composes: base from "./Ghost.module.css";
        }
      `,
      "src/App.tsx": `
        import styles from "./Missing.module.css";
        import local from "./Local.module.css";
        export const out = [styles.foo, local.btn];
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.file, e.line])).toEqual([
      ["missing-module", "src/App.tsx", 2],
      ["missing-composes-module", "src/Local.module.css", 3],
    ]);
  });

  it("reports missing class typos across dot and bracket accesses with accurate line numbers including multibyte characters and CRLF", () => {
    const dir = createFixture({
      "src/Box.module.css": `.ok { color: red; }`,
      "src/Box.tsx": [
        `const label = "日本語 🚀 café";`,
        `import styles from "./Box.module.css";`,
        `export const out = [`,
        `  styles.ok,`,
        `  styles.missing,`,
        `  styles["alsoMissing"],`,
        `  styles?.[\`tplMissing\`],`,
        `];`,
      ].join("\r\n"),
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.name, e.line])).toEqual([
      ["missing-class", "missing", 5],
      ["missing-class", "alsoMissing", 6],
      ["missing-class", "tplMissing", 7],
    ]);
  });

  it.each([
    ["a namespace import", `import * as ns from "./Box.module.css";`],
    ["a named import", `import { ok } from "./Box.module.css";`],
    ["a named default import", `import { default as styles } from "./Box.module.css";`],
    ["a default import with a namespace", `import styles, * as ns from "./Box.module.css";`],
    ["a side-effect import", `import "./Box.module.css";`],
    ["a re-export", `export { default } from "./Box.module.css";`],
    ["a wildcard re-export", `export * from "./Box.module.css";`],
    ["destructuring", `import styles from "./Box.module.css"; const { ok } = styles;`],
    ["an alias", `import styles from "./Box.module.css"; const s = styles;`],
    ["passing the class map on", `import styles from "./Box.module.css"; use(styles);`],
    ["object spread", `import styles from "./Box.module.css"; export const o = { ...styles };`],
    [
      "shorthand object property",
      `import styles from "./Box.module.css"; export const o = { styles };`,
    ],
    ["local named export", `import styles from "./Box.module.css"; export { styles };`],
    ["default export", `import styles from "./Box.module.css"; export default styles;`],
  ])("rejects %s", (_, code) => {
    const dir = createFixture({ "src/Box.module.css": `.ok { color: red; }`, "src/Box.ts": code });
    const forms = checkCssModules(dir).errors.filter((e) => e.kind === "unsupported-form");
    expect(forms.map((e) => [e.file, e.line])).toEqual([["src/Box.ts", 1]]);
  });

  it("rejects escaping bindings in JSX spreads and JSX component positions", () => {
    const dir = createFixture({
      "src/Box.module.css": `.ok { color: red; }`,
      "src/Box.tsx": `
        import styles from "./Box.module.css";
        import Styles from "./Box.module.css";
        export const a = <div {...styles} class={styles.ok} />;
        export const b = <Styles />;
        export const c = <styles.ok />;
      `,
    });
    const forms = checkCssModules(dir).errors.filter((e) => e.kind === "unsupported-form");
    expect(forms.map((e) => [e.file, e.line])).toEqual([
      ["src/Box.tsx", 4],
      ["src/Box.tsx", 5],
      ["src/Box.tsx", 6],
    ]);
  });

  it("counts cross-file and local composes references, allows global composes forms, and flags missing targets", () => {
    const dir = createFixture({
      "src/shared.module.css": `
        .glass { opacity: 1; }
        .unusedShared { opacity: 0; }
      `,
      "src/Button.module.css": `
        .base { border: 0; }
        .btn {
          composes: base global(red);
          composes: external from global;
          composes: glass from "./shared.module.css";
          composes: missingGlass from "./shared.module.css";
        }
      `,
      "src/Button.tsx": `
        import styles from "./Button.module.css";
        export const cls = styles.btn;
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.file, e.name])).toEqual([
      ["missing-composes-class", "src/Button.module.css", "missingGlass"],
      ["unused-class", "src/shared.module.css", "unusedShared"],
    ]);
  });

  it("tracks local keyframes as valid exports without flagging CSS-only keyframes as unused", () => {
    const dir = createFixture({
      "src/Anim.module.css": `
        @keyframes spin { from { opacity: 0; } to { opacity: 1; } }
        @keyframes pulse { from { opacity: 0.5; } to { opacity: 1; } }
        @keyframes :global(ext) { from { opacity: 0; } to { opacity: 1; } }
        .box { animation: pulse 1s linear infinite; }
      `,
      "src/Anim.tsx": `
        import styles from "./Anim.module.css";
        export const out = [styles.box, styles.spin, styles.ext];
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.name])).toEqual([["missing-class", "ext"]]);
  });

  it("excludes classes inside :global(...) and standalone :global segments", () => {
    const dir = createFixture({
      "src/Theme.module.css": `
        .host :global(.external) { color: red; }
        :global .alsoExternal :local .localAgain { color: blue; }
        .host:global(.active) { opacity: 1; }
        .unusedLocal { display: block; }
      `,
      "src/Theme.tsx": `
        import styles from "./Theme.module.css";
        export const cls = styles.host + " " + styles.localAgain;
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.name])).toEqual([["unused-class", "unusedLocal"]]);
  });

  it("exempts dynamic styles[key] and styles?.[key] modules from unused checks while checking inner key expressions and static typos", () => {
    const dir = createFixture({
      "src/Badge.module.css": `
        .info { color: blue; }
        .warn { color: orange; }
      `,
      "src/Other.module.css": `
        .variant { display: inline; }
      `,
      "src/Badge.tsx": `
        import styles from "./Badge.module.css";
        import other from "./Other.module.css";
        export function cls(tone: "info" | "warn") {
          return styles[tone] + " " + styles?.[other.variant] + " " + styles.typo;
        }
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.name])).toEqual([["missing-class", "typo"]]);
  });

  it("respects lexical shadowing across blocks, declarations, params, loops, catches, switches, and classes without marking real classes used", () => {
    const dir = createFixture({
      "src/Shadow.module.css": `
        .card { padding: 8px; }
        .fromParamDefault { margin: 4px; }
        .onlyShadowed { color: red; }
      `,
      "src/Shadow.tsx": `
        import styles from "./Shadow.module.css";

        export function blockShadow() {
          {
            const styles = { fake: "a", onlyShadowed: "b" };
            console.log(styles, styles.fake, styles.onlyShadowed);
          }
          {
            let styles = { fake: "a" };
            styles = { fake: "b" };
            console.log(styles.fake);
          }
        }

        export function varShadow() {
          const before = styles.fakeBefore;
          if (before) {
            var styles = { fakeBefore: "a", fakeAfter: "b" };
          }
          return styles.fakeAfter;
        }

        export function paramShadow(styles: { fake: string }) {
          return styles.fake;
        }

        export const arrowShadow = (styles: { fake: string }) => styles.fake;
        export const destructuredParam = ({ styles }: { styles: { fake: string } }) => styles.fake;
        export const defaultCallbackShadowedByLaterParam = (
          getClass = () => styles.onlyShadowed,
          styles = { onlyShadowed: "x" },
        ) => getClass();
        export function defaultBeforeBodyVarShadow(cls = styles.fromParamDefault) {
          var styles = { fake: "x" };
          return cls + styles.fake;
        }

        export function catchAndLoops(items: Array<{ fake: string }>) {
          try {
            for (const styles of items) {
              console.log(styles.fake);
            }
            for (const styles in items) {
              console.log(styles.length);
            }
            for (let styles = 0; styles < 1; styles++) {
              console.log(styles);
            }
          } catch (styles) {
            console.log(styles);
          }
        }

        export function nestedDecls() {
          const hoisted = styles.fake;
          function styles() {
            return hoisted;
          }
          return styles();
        }

        export function classAndFnExpr() {
          const a = function styles() {
            return styles.name;
          };
          const b = class styles {
            m() {
              return styles.name;
            }
          };
          class C {
            constructor(public styles: { fake: string }) {
              console.log(styles.fake);
            }
          }
          return [a, b, C];
        }

        export function switchShadow(n: number) {
          switch (n) {
            case 1: {
              const styles = { fake: "a" };
              return styles.fake;
            }
            case 2:
              return styles.card;
            default:
              return "";
          }
        }
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.file, e.name])).toEqual([
      ["unused-class", "src/Shadow.module.css", "onlyShadowed"],
    ]);
  });

  it("ignores non-reference identifier positions and type-only declarations without letting types shadow values", () => {
    const dir = createFixture({
      "src/NonRef.module.css": `
        .card { padding: 8px; }
        .unusedTypeOnly { opacity: 0; }
      `,
      "src/NonRef.tsx": `
        import styles from "./NonRef.module.css";

        type styles = { fake: string };
        type Query = typeof styles;
        type PropQuery = typeof styles.unusedTypeOnly;
        interface Holder {
          styles: Query | PropQuery | styles;
        }

        export function genericDoesNotShadow<styles>(input: styles, other: { styles: string }) {
          const obj = { styles: 1 };
          const { styles: renamed } = other;
          let target = "";
          ({ styles: target } = other);
          styles: for (let i = 0; i < 1; i++) {
            break styles;
          }
          class Box {
            styles = 1;
            get stylesProp() {
              return this.styles;
            }
          }
          return (
            <div styles="attr" class={styles.card} data-other={other.styles}>
              <styles />
              {String(input) + renamed + target + obj.styles + new Box().stylesProp}
            </div>
          );
        }
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.file, e.name])).toEqual([
      ["unused-class", "src/NonRef.module.css", "unusedTypeOnly"],
    ]);
  });

  it("throws a clear error when a TS/TSX file importing a CSS module fails to parse", () => {
    const dir = createFixture({
      "src/Broken.module.css": `.ok { color: red; }`,
      "src/Broken.tsx": `import styles from "./Broken.module.css"; const = ;`,
    });
    expect(() => checkCssModules(dir)).toThrow(/Failed to parse .*Broken\.tsx/);
  });

  it("rejects a module that is both composed and imported by source code", () => {
    const files = {
      "src/shared.module.css": `.glass { opacity: 1; }`,
      "src/Card.module.css": `
        .base { color: red; }
        .card { composes: base; composes: glass from "./shared.module.css"; }
      `,
      "src/Card.tsx": `
        import styles from "./Card.module.css";
        export const cls = styles.card;
      `,
    };
    expect(checkCssModules(createFixture(files)).errors).toEqual([]);

    const mixed = createFixture({
      ...files,
      "src/Panel.tsx": `
        import shared from "./shared.module.css";
        export const cls = shared.glass;
      `,
    });
    const { errors } = checkCssModules(mixed);
    expect(errors.map((e) => [e.kind, e.file, e.target])).toEqual([
      ["composed-and-imported", "src/Panel.tsx", "src/shared.module.css"],
    ]);
    expect(errors[0]?.message).toContain("Compose the class");
  });
});
