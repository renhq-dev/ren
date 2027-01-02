import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isNode,
  lineAt,
  memberPropertyName,
  parseTsModule,
  propertyKeyName,
  staticStringValue,
  unwrapExpr,
  walk,
  walkWithAncestors,
  type AstNode,
} from "../ast";
import { read, ROOT } from "./lib/sources";

const CANONICAL_SQLITE_OPENERS = new Set([
  "packages/daemon/packages/server/src/server/ren/sqlite-primitives.ts",
]);

const APPROVED_READONLY_OPENERS = new Set([
  "server/hostRuntime.ts",
  "packages/daemon/plugins/codex-usage-source/server/stores.ts",
  "packages/daemon/plugins/cursor-usage-source/server/usage.ts",
]);

const APPROVED_SQLITE_OPENERS = new Set([
  ...CANONICAL_SQLITE_OPENERS,
  ...APPROVED_READONLY_OPENERS,
]);

const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "target",
  ".git",
  "test-utils",
  "test-fixtures",
]);

const FUNCTION_NODE_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

function collectShippedFiles(prefix: string): string[] {
  const results: string[] = [];
  const visit = (relativeDir: string): void => {
    const absDir = path.join(ROOT, relativeDir);
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        visit(`${relativeDir}/${entry.name}`);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      if (/\.(test|spec|fixtures)\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      if (entry.name === "testkit.ts") continue;
      results.push(`${relativeDir}/${entry.name}`);
    }
  };
  visit(prefix);
  return results.sort();
}

function collectNumericConsts(program: AstNode): Map<string, number> {
  const numbers = new Map<string, number>();
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    if (!isNode(stmt)) continue;
    const decl =
      stmt.type === "ExportNamedDeclaration" && isNode(stmt.declaration) ? stmt.declaration : stmt;
    if (decl.type !== "VariableDeclaration" || decl.kind !== "const") continue;
    const declarations = Array.isArray(decl.declarations) ? decl.declarations : [];
    for (const item of declarations) {
      if (!isNode(item) || !isNode(item.id) || !isNode(item.init)) continue;
      if (item.id.type !== "Identifier" || typeof item.id.name !== "string") continue;
      const value = resolveNumericValue(item.init, numbers);
      if (value !== null) numbers.set(item.id.name, value);
    }
  }
  return numbers;
}

function resolveNumericValue(node: AstNode, consts: ReadonlyMap<string, number>): number | null {
  const expr = unwrapExpr(node);
  if (expr.type === "Literal" && typeof expr.value === "number") return expr.value;
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    return consts.get(expr.name) ?? null;
  }
  if (expr.type === "UnaryExpression" && isNode(expr.argument)) {
    const inner = resolveNumericValue(expr.argument, consts);
    if (inner === null) return null;
    if (expr.operator === "-") return -inner;
    if (expr.operator === "+") return inner;
  }
  return null;
}

function resolveBooleanValue(node: AstNode): boolean | null {
  const expr = unwrapExpr(node);
  return expr.type === "Literal" && typeof expr.value === "boolean" ? expr.value : null;
}

function collectDatabaseSyncAliases(
  program: AstNode,
  module: ReturnType<typeof parseTsModule>["module"],
): Set<string> {
  const aliases = new Set<string>(["DatabaseSync"]);
  for (const item of module.staticImports) {
    if (item.moduleRequest.value !== "node:sqlite") continue;
    for (const entry of item.entries) {
      if (entry.importName.name === "DatabaseSync") aliases.add(entry.localName.value);
    }
  }
  walk(program, (node) => {
    if (node.type !== "VariableDeclarator" || !isNode(node.id)) return;
    if (node.id.type !== "ObjectPattern" || !Array.isArray(node.id.properties)) return;
    for (const prop of node.id.properties) {
      if (!isNode(prop) || prop.type !== "Property") continue;
      if (propertyKeyName(prop) !== "DatabaseSync") continue;
      if (
        isNode(prop.value) &&
        prop.value.type === "Identifier" &&
        typeof prop.value.name === "string"
      ) {
        aliases.add(prop.value.name);
      }
    }
  });
  return aliases;
}

function isDatabaseSyncCallee(callee: AstNode, aliases: ReadonlySet<string>): boolean {
  const unwrapped = unwrapExpr(callee);
  if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
    return aliases.has(unwrapped.name);
  }
  if (unwrapped.type === "MemberExpression") {
    return memberPropertyName(unwrapped) === "DatabaseSync";
  }
  return false;
}

function inspectDatabaseSyncOptions(
  node: AstNode,
  consts: ReadonlyMap<string, number>,
): { hasTimeout: boolean; timeout: number | null; readOnly: boolean | null } {
  const args = Array.isArray(node.arguments) ? node.arguments : [];
  const rawOptions = args[1];
  if (!isNode(rawOptions)) return { hasTimeout: false, timeout: null, readOnly: null };
  const options = unwrapExpr(rawOptions);
  if (options.type !== "ObjectExpression" || !Array.isArray(options.properties)) {
    return { hasTimeout: false, timeout: null, readOnly: null };
  }
  let hasTimeout = false;
  let timeout: number | null = null;
  let readOnly: boolean | null = null;
  for (const prop of options.properties) {
    if (!isNode(prop) || prop.type !== "Property" || !isNode(prop.value)) continue;
    const key = propertyKeyName(prop);
    if (key === "timeout") {
      hasTimeout = true;
      timeout = resolveNumericValue(prop.value, consts);
    } else if (key === "readOnly") {
      readOnly = resolveBooleanValue(prop.value);
    }
  }
  return { hasTimeout, timeout, readOnly };
}

function findSqliteOpenerOffenders(
  sources: ReadonlyMap<string, string>,
  requireApproved = true,
): string[] {
  const offenders: string[] = [];
  const seenApproved = new Set<string>();
  for (const [file, code] of sources) {
    if (!code.includes("DatabaseSync") && !APPROVED_SQLITE_OPENERS.has(file)) continue;
    const { program, module } = parseTsModule(file, code);
    const consts = collectNumericConsts(program);
    const aliases = collectDatabaseSyncAliases(program, module);
    walk(program, (node) => {
      if (node.type !== "NewExpression" || !isNode(node.callee)) return;
      if (!isDatabaseSyncCallee(node.callee, aliases)) return;
      const line = lineAt(code, node.start);
      const isApproved = APPROVED_SQLITE_OPENERS.has(file);
      if (!isApproved) {
        offenders.push(`${file}:${line} raw new DatabaseSync(...) outside approved SQLite openers`);
      } else {
        seenApproved.add(file);
      }
      const { hasTimeout, timeout, readOnly } = inspectDatabaseSyncOptions(node, consts);
      if (APPROVED_READONLY_OPENERS.has(file)) {
        if (readOnly !== true) {
          offenders.push(`${file}:${line} read-only opener must pass readOnly: true`);
        }
        if (timeout === null || timeout <= 0) {
          offenders.push(`${file}:${line} read-only DatabaseSync missing positive timeout`);
        }
      } else if (CANONICAL_SQLITE_OPENERS.has(file)) {
        if (!hasTimeout || (timeout !== null && timeout <= 0)) {
          offenders.push(`${file}:${line} canonical opener missing positive timeout`);
        }
      } else if (readOnly === true && (timeout === null || timeout <= 0)) {
        offenders.push(`${file}:${line} read-only DatabaseSync missing positive timeout`);
      }
    });
  }
  if (requireApproved) {
    for (const expected of APPROVED_SQLITE_OPENERS) {
      if (!seenApproved.has(expected)) {
        offenders.push(`${expected} missing expected DatabaseSync opener`);
      }
    }
  }
  return offenders;
}

type StringSegment = { kind: "static"; value: string } | { kind: "dynamic"; start: number };

function appendSegment(segments: StringSegment[], next: StringSegment): void {
  const prev = segments.at(-1);
  if (prev?.kind === "static" && next.kind === "static") {
    prev.value += next.value;
    return;
  }
  segments.push(next);
}

function flattenStringExpr(node: AstNode, segments: StringSegment[]): void {
  const expr = unwrapExpr(node);
  const literal = staticStringValue(expr);
  if (literal !== null) {
    appendSegment(segments, { kind: "static", value: literal });
    return;
  }
  if (expr.type === "TemplateLiteral") {
    const quasis = Array.isArray(expr.quasis) ? expr.quasis : [];
    const expressions = Array.isArray(expr.expressions) ? expr.expressions : [];
    for (let i = 0; i < quasis.length; i++) {
      const quasi = quasis[i];
      if (isNode(quasi)) {
        const value = quasi.value as { cooked?: unknown; raw?: unknown } | undefined;
        const text =
          typeof value?.cooked === "string"
            ? value.cooked
            : typeof value?.raw === "string"
              ? value.raw
              : "";
        appendSegment(segments, { kind: "static", value: text });
      }
      const sub = expressions[i];
      if (isNode(sub)) flattenStringExpr(sub, segments);
    }
    return;
  }
  if (
    expr.type === "BinaryExpression" &&
    expr.operator === "+" &&
    isNode(expr.left) &&
    isNode(expr.right)
  ) {
    flattenStringExpr(expr.left, segments);
    flattenStringExpr(expr.right, segments);
    return;
  }
  appendSegment(segments, { kind: "dynamic", start: expr.start });
}

function findDynamicSqlInOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (!/\bin\s*\(/i.test(code)) continue;
    const { program } = parseTsModule(file, code);
    walkWithAncestors(program, (node, ancestors) => {
      const isTemplate =
        node.type === "TemplateLiteral" &&
        Array.isArray(node.expressions) &&
        node.expressions.length > 0;
      const isConcat = node.type === "BinaryExpression" && node.operator === "+";
      if (!isTemplate && !isConcat) return;
      const parent = ancestors.at(-1);
      if (parent?.type === "BinaryExpression" && parent.operator === "+") return;
      if (!ancestors.some((ancestor) => FUNCTION_NODE_TYPES.has(ancestor.type))) return;
      const segments: StringSegment[] = [];
      flattenStringExpr(node, segments);
      for (let i = 1; i < segments.length - 1; i++) {
        const curr = segments[i];
        const prev = segments[i - 1];
        const next = segments[i + 1];
        if (curr?.kind !== "dynamic" || prev?.kind !== "static" || next?.kind !== "static") {
          continue;
        }
        if (/\bIN\s*\(\s*$/i.test(prev.value) && /^\s*\)/.test(next.value)) {
          offenders.push(
            `${file}:${lineAt(code, curr.start)} dynamic SQL IN (...) interpolation; use IN (SELECT value FROM json_each(?))`,
          );
        }
      }
    });
  }
  return offenders;
}

describe("SQLite invariants", () => {
  const shippedFiles = [
    ...collectShippedFiles("server"),
    ...collectShippedFiles("packages/daemon"),
  ];
  const sources = new Map(shippedFiles.map((file) => [file, read(file)]));

  it("restricts DatabaseSync construction to approved openers with positive busy timeouts", () => {
    expect(findSqliteOpenerOffenders(sources)).toEqual([]);
  });

  it("forbids dynamic SQL IN (...) interpolations in shipped daemon and server files", () => {
    expect(findDynamicSqlInOffenders(sources)).toEqual([]);
  });

  it("configures a busy timeout on native sqlite3 CLI reads in host_install.rs", () => {
    const rust = read("src-tauri/src/host_install.rs");
    expect(rust).toContain('"-cmd"');
    expect(rust).toContain('".timeout 5000"');
  });

  it("catches rogue DatabaseSync openers and missing read-only timeouts while ignoring strings", () => {
    const synthetic = new Map<string, string>([
      [
        "packages/daemon/packages/server/src/server/rogue-store.ts",
        [
          'import { DatabaseSync } from "node:sqlite";',
          'const note = "new DatabaseSync(path)";',
          "export const open = (p: string) => new DatabaseSync(p);",
          "export const ro = (p: string) => new sqlite.DatabaseSync(p, { readOnly: true });",
        ].join("\n"),
      ],
      [
        "server/hostRuntime.ts",
        [
          'const { DatabaseSync } = process.getBuiltinModule("node:sqlite");',
          "export const a = (p: string) => new DatabaseSync(p, { readOnly: true });",
          "export const b = (p: string) => new DatabaseSync(p, { readOnly: true, timeout: 0 });",
          "export const c = (p: string) => new DatabaseSync(p, { timeout: 5000 });",
        ].join("\n"),
      ],
    ]);
    expect(findSqliteOpenerOffenders(synthetic, false)).toEqual([
      "packages/daemon/packages/server/src/server/rogue-store.ts:3 raw new DatabaseSync(...) outside approved SQLite openers",
      "packages/daemon/packages/server/src/server/rogue-store.ts:4 raw new DatabaseSync(...) outside approved SQLite openers",
      "packages/daemon/packages/server/src/server/rogue-store.ts:4 read-only DatabaseSync missing positive timeout",
      "server/hostRuntime.ts:2 read-only DatabaseSync missing positive timeout",
      "server/hostRuntime.ts:3 read-only DatabaseSync missing positive timeout",
      "server/hostRuntime.ts:4 read-only opener must pass readOnly: true",
    ]);
  });

  it("catches dynamic SQL IN (...) interpolations while allowing json_each and static module constants", () => {
    const synthetic = new Map<string, string>([
      [
        "packages/daemon/packages/server/src/server/query-check.ts",
        [
          'const STATIC_SQL = `status IN (${["a", "b"].map((s) => s).join(", ")})`;',
          'const note = "WHERE id IN (${placeholders})";',
          "export function badTemplate(ids: string[]) {",
          '  const ph = ids.map(() => "?").join(",");',
          "  return `SELECT * FROM t WHERE id IN (${ph}) AND active = 1`;",
          "}",
          "export function badConcat(ph: string) {",
          '  return "SELECT * FROM t WHERE id IN (" + ph + ")";',
          "}",
          "export function goodJsonEach(ids: string[]) {",
          '  return ["SELECT * FROM t WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(ids)];',
          "}",
        ].join("\n"),
      ],
    ]);
    expect(findDynamicSqlInOffenders(synthetic)).toEqual([
      "packages/daemon/packages/server/src/server/query-check.ts:5 dynamic SQL IN (...) interpolation; use IN (SELECT value FROM json_each(?))",
      "packages/daemon/packages/server/src/server/query-check.ts:8 dynamic SQL IN (...) interpolation; use IN (SELECT value FROM json_each(?))",
    ]);
  });
});
