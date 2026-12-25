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
  it("accepts dot, bracket, and template access on a default import", () => {
    const dir = createFixture({
      "src/Card.module.css": `
        .root { display: block; }
        .title { font-weight: 600; }
        .body { color: inherit; }
      `,
      "src/Card.tsx": `
        import styles from "./Card.module.css";
        type StylesMap = typeof styles;
        export function Card() {
          return <h1 class={styles.root}>{styles["title"]}{styles?.[\`body\`]}</h1>;
        }
      `,
    });
    const result = checkCssModules(dir);
    expect(result.moduleCount).toBe(1);
    expect(result.errors).toEqual([]);
  });

  it("reports missing class typos across dot and bracket accesses", () => {
    const dir = createFixture({
      "src/Box.module.css": `.ok { color: red; }`,
      "src/Box.tsx": `
        import styles from "./Box.module.css";
        export const out = [styles.ok, styles.missing, styles["alsoMissing"]];
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.name])).toEqual([
      ["missing-class", "alsoMissing"],
      ["missing-class", "missing"],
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
  ])("rejects %s", (_, code) => {
    const dir = createFixture({ "src/Box.module.css": `.ok { color: red; }`, "src/Box.ts": code });
    const forms = checkCssModules(dir).errors.filter((e) => e.kind === "unsupported-form");
    expect(forms.map((e) => [e.file, e.line])).toEqual([["src/Box.ts", 1]]);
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

  it("exempts dynamic styles[key] modules from unused checks while still catching static typos", () => {
    const dir = createFixture({
      "src/Badge.module.css": `
        .info { color: blue; }
        .warn { color: orange; }
      `,
      "src/Badge.tsx": `
        import styles from "./Badge.module.css";
        export function cls(tone: "info" | "warn") {
          return styles[tone] + " " + styles.typo;
        }
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors.map((e) => [e.kind, e.name])).toEqual([["missing-class", "typo"]]);
  });

  it("ignores shadowed local variables named styles", () => {
    const dir = createFixture({
      "src/Shadow.module.css": `.card { padding: 8px; }`,
      "src/Shadow.tsx": `
        import styles from "./Shadow.module.css";
        export function helper(styles: { anything: string }) {
          return styles.anything;
        }
        export const cls = styles.card;
      `,
    });
    const result = checkCssModules(dir);
    expect(result.errors).toEqual([]);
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
