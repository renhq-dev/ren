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

const APPROVED_WORKER_OPENERS = new Set([
  "packages/daemon/packages/server/src/server/database/internal/wal-checkpointer.ts",
]);

const APPROVED_SQLITE_OPENERS = new Set([
  ...CANONICAL_SQLITE_OPENERS,
  ...APPROVED_READONLY_OPENERS,
  ...APPROVED_WORKER_OPENERS,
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

function templateElementText(quasi: AstNode): string {
  const { value } = quasi;
  if (typeof value !== "object" || value === null) return "";
  if ("cooked" in value && typeof value.cooked === "string") return value.cooked;
  if ("raw" in value && typeof value.raw === "string") return value.raw;
  return "";
}

function collectTopLevelConsts(program: AstNode): Map<string, AstNode> {
  const consts = new Map<string, AstNode>();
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
      consts.set(item.id.name, item.init);
    }
  }
  return consts;
}

function collectNumericConsts(topLevelConsts: ReadonlyMap<string, AstNode>): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const [name, init] of topLevelConsts) {
    const value = resolveNumericValue(init, numbers);
    if (value !== null) numbers.set(name, value);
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

function collectWorkerAliases(module: ReturnType<typeof parseTsModule>["module"]): Set<string> {
  const aliases = new Set<string>(["Worker"]);
  for (const item of module.staticImports) {
    if (
      item.moduleRequest.value !== "node:worker_threads" &&
      item.moduleRequest.value !== "worker_threads"
    ) {
      continue;
    }
    for (const entry of item.entries) {
      if (entry.importName.name === "Worker") aliases.add(entry.localName.value);
    }
  }
  return aliases;
}

function collectImportedTimeoutConsts(
  module: ReturnType<typeof parseTsModule>["module"],
): Set<string> {
  const names = new Set<string>();
  for (const item of module.staticImports) {
    if (!/(?:^|\/)sqlite-primitives(?:\.[cm]?[jt]s)?$/.test(item.moduleRequest.value)) continue;
    for (const entry of item.entries) {
      if (entry.importName.name === "SQLITE_BUSY_TIMEOUT_MS") {
        names.add(entry.localName.value);
      }
    }
  }
  return names;
}

function isCalleeNamed(callee: AstNode, aliases: ReadonlySet<string>, memberName: string): boolean {
  const unwrapped = unwrapExpr(callee);
  if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
    return aliases.has(unwrapped.name);
  }
  if (unwrapped.type === "MemberExpression") {
    return memberPropertyName(unwrapped) === memberName;
  }
  return false;
}

function objectPropertyMap(node: AstNode): Map<string, AstNode> | null {
  const expr = unwrapExpr(node);
  if (expr.type !== "ObjectExpression" || !Array.isArray(expr.properties)) return null;
  const props = new Map<string, AstNode>();
  for (const prop of expr.properties) {
    if (!isNode(prop) || prop.type !== "Property" || !isNode(prop.value)) continue;
    const key = propertyKeyName(prop);
    if (key !== null) props.set(key, prop.value);
  }
  return props;
}

function inspectDatabaseSyncOptions(
  node: AstNode,
  consts: ReadonlyMap<string, number>,
): {
  hasTimeout: boolean;
  timeout: number | null;
  timeoutExpr: AstNode | null;
  readOnly: boolean | null;
} {
  const args = Array.isArray(node.arguments) ? node.arguments : [];
  const rawOptions = args[1];
  if (!isNode(rawOptions)) {
    return { hasTimeout: false, timeout: null, timeoutExpr: null, readOnly: null };
  }
  const props = objectPropertyMap(rawOptions);
  if (!props) return { hasTimeout: false, timeout: null, timeoutExpr: null, readOnly: null };
  const timeoutExpr = props.get("timeout") ?? null;
  const readOnlyExpr = props.get("readOnly") ?? null;
  return {
    hasTimeout: timeoutExpr !== null,
    timeout: timeoutExpr ? resolveNumericValue(timeoutExpr, consts) : null,
    timeoutExpr,
    readOnly: readOnlyExpr ? resolveBooleanValue(readOnlyExpr) : null,
  };
}

function extractEvalWorkerSource(
  node: AstNode,
  topLevelConsts: ReadonlyMap<string, AstNode>,
): string | null {
  const expr = unwrapExpr(node);
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    const resolved = topLevelConsts.get(expr.name);
    return resolved ? extractEvalWorkerSource(resolved, topLevelConsts) : null;
  }
  const literal = staticStringValue(expr);
  if (literal !== null) return literal;
  if (expr.type === "TemplateLiteral") {
    const quasis = Array.isArray(expr.quasis) ? expr.quasis : [];
    const expressions = Array.isArray(expr.expressions) ? expr.expressions : [];
    let out = "";
    for (let i = 0; i < quasis.length; i++) {
      const quasi = quasis[i];
      if (isNode(quasi)) out += templateElementText(quasi);
      if (i < expressions.length) out += "0";
    }
    return out;
  }
  return null;
}

function workerDataPropertyRef(node: AstNode): string | null {
  const expr = unwrapExpr(node);
  if (expr.type !== "MemberExpression" || !isNode(expr.object)) return null;
  const obj = unwrapExpr(expr.object);
  if (obj.type !== "Identifier" || obj.name !== "workerData") return null;
  return memberPropertyName(expr);
}

function hasPositiveTimeoutDefault(
  node: AstNode,
  consts: ReadonlyMap<string, number>,
  importedTimeoutConsts: ReadonlySet<string>,
): boolean {
  const expr = unwrapExpr(node);
  const numeric = resolveNumericValue(expr, consts);
  if (numeric !== null) return numeric > 0;
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    return importedTimeoutConsts.has(expr.name);
  }
  if (
    expr.type === "LogicalExpression" &&
    (expr.operator === "??" || expr.operator === "||") &&
    isNode(expr.right)
  ) {
    return hasPositiveTimeoutDefault(expr.right, consts, importedTimeoutConsts);
  }
  return false;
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
    const topLevelConsts = collectTopLevelConsts(program);
    const consts = collectNumericConsts(topLevelConsts);
    const aliases = collectDatabaseSyncAliases(program, module);
    const workerAliases = collectWorkerAliases(module);
    const importedTimeoutConsts = collectImportedTimeoutConsts(module);

    if (CANONICAL_SQLITE_OPENERS.has(file)) {
      const busyTimeout = consts.get("SQLITE_BUSY_TIMEOUT_MS");
      if (busyTimeout === undefined || busyTimeout <= 0) {
        offenders.push(`${file} SQLITE_BUSY_TIMEOUT_MS must be a positive constant`);
      }
    }

    walk(program, (node) => {
      if (node.type !== "NewExpression" || !isNode(node.callee)) return;
      const line = lineAt(code, node.start);

      if (isCalleeNamed(node.callee, aliases, "DatabaseSync")) {
        const isApproved = APPROVED_SQLITE_OPENERS.has(file);
        if (!isApproved) {
          offenders.push(
            `${file}:${line} raw new DatabaseSync(...) outside approved SQLite openers`,
          );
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
        return;
      }

      if (!isCalleeNamed(node.callee, workerAliases, "Worker")) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      if (!isNode(args[0]) || !isNode(args[1])) return;
      const workerOptions = objectPropertyMap(args[1]);
      const evalFlag = workerOptions?.get("eval");
      if (!evalFlag || resolveBooleanValue(evalFlag) !== true) return;
      const workerSource = extractEvalWorkerSource(args[0], topLevelConsts);
      if (!workerSource?.includes("DatabaseSync")) return;

      const workerDataNode = workerOptions?.get("workerData");
      const workerDataProps = workerDataNode ? objectPropertyMap(workerDataNode) : null;
      const parsedWorker = parseTsModule(`${file}#worker:${line}.js`, workerSource);
      const workerConsts = collectNumericConsts(collectTopLevelConsts(parsedWorker.program));
      const workerDbAliases = collectDatabaseSyncAliases(parsedWorker.program, parsedWorker.module);

      walk(parsedWorker.program, (workerNode) => {
        if (workerNode.type !== "NewExpression" || !isNode(workerNode.callee)) return;
        if (!isCalleeNamed(workerNode.callee, workerDbAliases, "DatabaseSync")) return;
        if (!APPROVED_WORKER_OPENERS.has(file)) {
          offenders.push(
            `${file}:${line} raw new DatabaseSync(...) inside eval Worker outside approved SQLite openers`,
          );
          return;
        }
        seenApproved.add(file);
        const { timeout, timeoutExpr } = inspectDatabaseSyncOptions(workerNode, workerConsts);
        if (timeout !== null && timeout > 0) return;
        const forwardedProp = timeoutExpr ? workerDataPropertyRef(timeoutExpr) : null;
        const forwardedExpr = forwardedProp ? workerDataProps?.get(forwardedProp) : undefined;
        if (
          !forwardedExpr ||
          !hasPositiveTimeoutDefault(forwardedExpr, consts, importedTimeoutConsts)
        ) {
          offenders.push(
            `${file}:${line} eval Worker DatabaseSync missing positive timeout forwarding`,
          );
        }
      });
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
        appendSegment(segments, { kind: "static", value: templateElementText(quasi) });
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

  it("catches rogue direct and eval-Worker DatabaseSync openers and missing timeouts while ignoring strings", () => {
    const synthetic = new Map<string, string>([
      [
        "packages/daemon/packages/server/src/server/rogue-store.ts",
        [
          'import { DatabaseSync } from "node:sqlite";',
          'import { Worker } from "node:worker_threads";',
          'const note = "new DatabaseSync(path)";',
          "export const open = (p: string) => new DatabaseSync(p);",
          "export const ro = (p: string) => new sqlite.DatabaseSync(p, { readOnly: true });",
          'const WORKER = `new (process.getBuiltinModule("node:sqlite").DatabaseSync)(p)`;',
          "export const spawn = () => new Worker(WORKER, { eval: true });",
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
      [
        "packages/daemon/packages/server/src/server/database/internal/wal-checkpointer.ts",
        [
          'import { Worker } from "node:worker_threads";',
          'const SRC = `new (process.getBuiltinModule("node:sqlite").DatabaseSync)(workerData.path, { timeout: workerData.busyTimeoutMs })`;',
          "export const w1 = () => new Worker(SRC, { eval: true, workerData: {} });",
          "export const w2 = () => new Worker(SRC, { eval: true, workerData: { busyTimeoutMs: 0 } });",
        ].join("\n"),
      ],
    ]);
    expect(findSqliteOpenerOffenders(synthetic, false)).toEqual([
      "packages/daemon/packages/server/src/server/rogue-store.ts:4 raw new DatabaseSync(...) outside approved SQLite openers",
      "packages/daemon/packages/server/src/server/rogue-store.ts:5 raw new DatabaseSync(...) outside approved SQLite openers",
      "packages/daemon/packages/server/src/server/rogue-store.ts:5 read-only DatabaseSync missing positive timeout",
      "packages/daemon/packages/server/src/server/rogue-store.ts:7 raw new DatabaseSync(...) inside eval Worker outside approved SQLite openers",
      "server/hostRuntime.ts:2 read-only DatabaseSync missing positive timeout",
      "server/hostRuntime.ts:3 read-only DatabaseSync missing positive timeout",
      "server/hostRuntime.ts:4 read-only opener must pass readOnly: true",
      "packages/daemon/packages/server/src/server/database/internal/wal-checkpointer.ts:3 eval Worker DatabaseSync missing positive timeout forwarding",
      "packages/daemon/packages/server/src/server/database/internal/wal-checkpointer.ts:4 eval Worker DatabaseSync missing positive timeout forwarding",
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
