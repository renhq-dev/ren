import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import { checkGeneratedArtifacts, validateI18nCatalogs } from "../../../scripts/i18n/compile.mjs";
import { SUPPORTED_LOCALES } from "../../lib/i18n/locales.ts";
import { childNodes, isNode, type AstNode } from "../ast";
import {
  allCopy,
  collectCopy,
  computeCopyBaseline,
  diffCopyBaseline,
  type CopyBaselineSnapshot,
} from "./copyCorpus";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const BASELINE_PATH = path.resolve(import.meta.dirname, "copyCorpusBaseline.json");

const NODE_SHARED_I18N_FILES = [
  "src/lib/i18n/locales.ts",
  "src/lib/i18n/format.ts",
  "src/lib/i18n/messages.ts",
  "src/lib/i18n/startup.ts",
  "src/lib/i18n/generated/types.ts",
  "src/lib/i18n/generated/startup.ts",
] as const;

const EAGER_I18N_FILES = [
  "src/lib/i18n/locales.ts",
  "src/lib/i18n/format.ts",
  "src/lib/i18n/messages.ts",
  "src/lib/i18n/startup.ts",
  "src/lib/i18n/runtime.ts",
] as const;

const BROWSER_GLOBALS = new Set([
  "window",
  "document",
  "navigator",
  "localStorage",
  "sessionStorage",
  "location",
]);

const NODE_EXT = /\.(?:ts|mjs|js|json)$/;

function inspectNodePurity(fileRel: string, code: string): string[] {
  const issues: string[] = [];
  const parsed = parseSync(fileRel, code, { lang: "ts" });
  if (parsed.errors.length > 0) {
    return [`${fileRel}: failed to parse`];
  }

  for (const item of parsed.module.staticImports) {
    const spec = item.moduleRequest.value;
    const isRuntime = item.entries.length === 0 || item.entries.some((entry) => !entry.isType);
    if (!isRuntime) continue;
    if (spec === "solid-js" || spec.startsWith("solid-js/")) {
      issues.push(`${fileRel}: Node-shared i18n module must not import "${spec}"`);
      continue;
    }
    if (!spec.startsWith(".")) continue;
    if (!NODE_EXT.test(spec)) {
      issues.push(
        `${fileRel}: relative runtime import "${spec}" must include an explicit .ts/.mjs/.js/.json extension`,
      );
      continue;
    }
    const targetRel = path.posix.normalize(path.posix.join(path.posix.dirname(fileRel), spec));
    if (!existsSync(path.join(ROOT, targetRel))) {
      issues.push(`${fileRel}: relative runtime import "${spec}" does not exist at ${targetRel}`);
    }
  }

  for (const item of parsed.module.staticExports) {
    for (const entry of item.entries) {
      if (!entry.moduleRequest || entry.isType) continue;
      const spec = entry.moduleRequest.value;
      if (spec.startsWith(".") && !NODE_EXT.test(spec)) {
        issues.push(
          `${fileRel}: relative runtime re-export "${spec}" must include an explicit extension`,
        );
      }
    }
  }

  const walkWithParent = (node: AstNode, parent: AstNode | null): void => {
    if (
      node.type.startsWith("TS") &&
      node.type !== "TSAsExpression" &&
      node.type !== "TSSatisfiesExpression"
    ) {
      return;
    }
    if (node.type === "MetaProperty") {
      issues.push(`${fileRel}: Node-shared i18n module must not reference import.meta`);
      return;
    }
    if (
      node.type === "Identifier" &&
      typeof node.name === "string" &&
      BROWSER_GLOBALS.has(node.name)
    ) {
      const isNonReference =
        parent !== null &&
        ((parent.type === "MemberExpression" && !parent.computed && parent.property === node) ||
          ((parent.type === "Property" || parent.type === "ObjectProperty") &&
            !parent.computed &&
            parent.key === node) ||
          parent.type === "ImportSpecifier" ||
          (parent.type === "VariableDeclarator" && parent.id === node));
      if (!isNonReference) {
        issues.push(`${fileRel}: Node-shared i18n module references browser global "${node.name}"`);
      }
    }
    for (const child of childNodes(node)) walkWithParent(child, node);
  };

  walkWithParent(parsed.program as unknown as AstNode, null);

  return issues;
}

function findStaticCatalogImports(fileRel: string, code: string): string[] {
  const parsed = parseSync(fileRel, code, { lang: "ts" });
  if (parsed.errors.length > 0) throw new Error(`${fileRel} does not parse`);
  const offenders: string[] = [];
  for (const item of parsed.module.staticImports) {
    const spec = item.moduleRequest.value;
    if (spec.includes("generated/catalogs/")) {
      offenders.push(`${fileRel}: static import "${spec}"`);
    }
  }
  return offenders;
}

function inspectLoadersIsolation(code: string): string[] {
  const parsed = parseSync("src/lib/i18n/generated/loaders.ts", code, { lang: "ts" });
  if (parsed.errors.length > 0) return ["loaders.ts failed to parse"];
  const issues: string[] = [];
  for (const item of parsed.module.staticImports) {
    const isRuntime = item.entries.length === 0 || item.entries.some((entry) => !entry.isType);
    if (isRuntime) {
      issues.push(`loaders.ts must not have runtime static import "${item.moduleRequest.value}"`);
    }
  }
  const dynamicTargets: string[] = [];
  for (const item of parsed.module.dynamicImports) {
    const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
    const match = /^["'](\.\/catalogs\/[a-zA-Z0-9-]+\.ts)["']$/.exec(raw);
    if (!match?.[1]) {
      issues.push(`loaders.ts dynamic import must use a static literal catalog path, got ${raw}`);
    } else {
      dynamicTargets.push(match[1]);
    }
  }
  for (const locale of SUPPORTED_LOCALES) {
    const expected = `./catalogs/${locale}.ts`;
    if (!dynamicTargets.includes(expected)) {
      issues.push(`loaders.ts missing lazy dynamic loader for ${expected}`);
    }
  }
  if (!dynamicTargets.includes("./catalogs/en-XA.ts")) {
    issues.push("loaders.ts missing lazy dynamic loader for ./catalogs/en-XA.ts");
  }
  return issues;
}

describe("i18n contracts", () => {
  it("validates all source catalogs and glossaries with zero errors", () => {
    const result = validateI18nCatalogs(ROOT);
    expect(result.errors).toEqual([]);
  });

  it("keeps checked-in generated i18n declarations and compiled catalogs in sync", () => {
    const result = checkGeneratedArtifacts(ROOT);
    expect(
      result.errors,
      'Generated i18n artifacts are out of date. Run "pnpm run i18n:gen".',
    ).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("keeps pure Node-shared src/lib/i18n modules free of browser/Vite globals and missing extensions", () => {
    const issues = NODE_SHARED_I18N_FILES.flatMap((fileRel) =>
      inspectNodePurity(fileRel, readFileSync(path.join(ROOT, fileRel), "utf8")),
    );
    expect(issues).toEqual([]);

    const plantedIssues = inspectNodePurity(
      "src/lib/i18n/planted.ts",
      'import { x } from "./locales";\nexport const ok = { location: "en" };\nexport const y = window.location.href;\nexport const z = import.meta.env;\n',
    );
    expect(plantedIssues).toEqual([
      'src/lib/i18n/planted.ts: relative runtime import "./locales" must include an explicit .ts/.mjs/.js/.json extension',
      'src/lib/i18n/planted.ts: Node-shared i18n module references browser global "window"',
      "src/lib/i18n/planted.ts: Node-shared i18n module must not reference import.meta",
    ]);
  });

  it("never statically imports compiled locale catalogs from eager i18n modules", () => {
    const offenders = EAGER_I18N_FILES.flatMap((fileRel) =>
      findStaticCatalogImports(fileRel, readFileSync(path.join(ROOT, fileRel), "utf8")),
    );
    expect(offenders).toEqual([]);

    const loadersCode = readFileSync(path.join(ROOT, "src/lib/i18n/generated/loaders.ts"), "utf8");
    expect(inspectLoadersIsolation(loadersCode)).toEqual([]);
  });

  it("enforces the file-scoped copyCorpus baseline ratchet without relying on line numbers", () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as CopyBaselineSnapshot;
    const current = computeCopyBaseline(allCopy);
    const diff = diffCopyBaseline(baseline, current);

    expect(
      diff.newFiles,
      "New files with raw UI copy were introduced. Route new UI copy through src/lib/i18n/.",
    ).toEqual([]);
    expect(
      diff.increased,
      "Raw UI copy count increased in an existing file. Route new UI copy through src/lib/i18n/.",
    ).toEqual([]);
    expect(
      diff.stale,
      "Update src/test/contracts/copyCorpusBaseline.json downward to lock in migrated copy reductions.",
    ).toEqual([]);

    const beforeMoved = collectCopy("demo.tsx", "export const A = () => <button>Save</button>;");
    const afterMoved = collectCopy(
      "demo.tsx",
      "\n\n\nexport const A = () => <button>Save</button>;",
    );
    expect(
      diffCopyBaseline(
        computeCopyBaseline(beforeMoved.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
        computeCopyBaseline(afterMoved.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
      ),
    ).toEqual({ newFiles: [], increased: [], stale: [] });

    const syntheticBase: CopyBaselineSnapshot = {
      version: 1,
      files: {
        "src/a.tsx": { "jsx-text": 2 },
        "src/stale.tsx": { "jsx-text": 1 },
      },
    };
    const syntheticCurrent: CopyBaselineSnapshot = {
      version: 1,
      files: {
        "src/a.tsx": { "jsx-text": 3 },
        "src/newFile.tsx": { "jsx-attr:aria-label:literal": 1 },
      },
    };
    expect(diffCopyBaseline(syntheticBase, syntheticCurrent)).toEqual({
      newFiles: ["src/newFile.tsx (1 raw copy entries)"],
      increased: ["src/a.tsx [jsx-text]: baseline 2, found 3"],
      stale: ["src/stale.tsx: listed in baseline, found 0"],
    });
  });

  it("verifies AST walker helper is reachable for node purity checks", () => {
    const parsed = parseSync("sample.ts", "export const a = 1;", { lang: "ts" });
    expect(isNode(parsed.program)).toBe(true);
  });
});
