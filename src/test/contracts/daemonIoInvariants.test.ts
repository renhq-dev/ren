import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AstNode,
  childNodes,
  isNode,
  lineAt,
  memberPropertyName,
  parseTsModule,
  propertyKeyName,
  staticStringValue,
  unwrapExpr,
  walk,
  walkWithAncestors,
} from "../ast";
import { ROOT, readSources } from "./lib/sources";

const APPROVED_RAW_FILE_HANDLE_READ_FILES = new Set([
  "packages/daemon/packages/plugin/src/server/ren/file-io.ts",
  "packages/daemon/packages/server/src/server/file-explorer/service.ts",
]);

const FILE_HANDLE_RECEIVER_RE = /^(?:.*(?:handle|fd|file))$/i;

const LOOP_NODE_TYPES = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);

const FUNCTION_NODE_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

function collectDaemonAndServerSources(): string[] {
  const files: string[] = [];
  for (const root of ["packages/daemon", "server"]) {
    const entries = readdirSync(path.join(ROOT, root), { recursive: true, encoding: "utf8" });
    for (const raw of entries) {
      const normalized = raw.replaceAll("\\", "/");
      if (!/\.[cm]?[jt]sx?$/.test(normalized)) continue;
      const full = `${root}/${normalized}`;
      if (
        full.includes("/node_modules/") ||
        full.includes("/dist/") ||
        full.includes("/test-utils/") ||
        full.includes("/test-fixtures/") ||
        full.includes("/fixtures/") ||
        full.startsWith("server/test/") ||
        /\.(test|spec|fixtures)\.[cm]?[jt]sx?$/.test(full)
      ) {
        continue;
      }
      files.push(full);
    }
  }
  return files.sort();
}

function receiverName(node: AstNode): string | null {
  const unwrapped = unwrapExpr(node);
  if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
    return unwrapped.name;
  }
  if (unwrapped.type === "MemberExpression") {
    return memberPropertyName(unwrapped);
  }
  return null;
}

function isObjectWithBufferProperty(node: AstNode): boolean {
  const unwrapped = unwrapExpr(node);
  if (unwrapped.type !== "ObjectExpression" || !Array.isArray(unwrapped.properties)) return false;
  return unwrapped.properties.some(
    (prop) => isNode(prop) && prop.type === "Property" && propertyKeyName(prop) === "buffer",
  );
}

function isRawFileHandleReadCall(node: AstNode): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const callee = unwrapExpr(node.callee);
  if (callee.type !== "MemberExpression" || memberPropertyName(callee) !== "read") return false;
  if (!isNode(callee.object)) return false;
  const args = Array.isArray(node.arguments) ? node.arguments.filter(isNode) : [];
  const [firstArgNode] = args;
  if (args.length === 4) return true;
  if (args.length === 1 && firstArgNode && isObjectWithBufferProperty(firstArgNode)) return true;
  const name = receiverName(callee.object);
  if (!name || !FILE_HANDLE_RECEIVER_RE.test(name)) return false;
  if (!firstArgNode) return true;
  const firstArg = unwrapExpr(firstArgNode);
  return !FUNCTION_NODE_TYPES.has(firstArg.type);
}

function findRawFileHandleReadOffenders(
  sources: ReadonlyMap<string, string>,
  allowedFiles: ReadonlySet<string> = APPROVED_RAW_FILE_HANDLE_READ_FILES,
): string[] {
  const offenders: string[] = [];
  const seenAllowed = new Set<string>();
  for (const [file, code] of sources) {
    if (!code.includes(".read(")) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (!isRawFileHandleReadCall(node)) return;
      if (allowedFiles.has(file)) {
        seenAllowed.add(file);
        return;
      }
      offenders.push(`${file}:${lineAt(code, node.start)} unchecked raw FileHandle.read()`);
    });
  }
  for (const expected of allowedFiles) {
    if (sources.has(expected) && !seenAllowed.has(expected)) {
      offenders.push(`${expected} missing expected FileHandle.read()`);
    }
  }
  return offenders;
}

function isBufferConcatCall(node: AstNode): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const callee = unwrapExpr(node.callee);
  if (callee.type !== "MemberExpression" || memberPropertyName(callee) !== "concat") return false;
  if (!isNode(callee.object)) return false;
  const obj = unwrapExpr(callee.object);
  return obj.type === "Identifier" && obj.name === "Buffer";
}

function isPairwiseBufferConcat(node: AstNode): boolean {
  if (!isBufferConcatCall(node)) return false;
  const args = Array.isArray(node.arguments) ? node.arguments.filter(isNode) : [];
  const [firstArg] = args;
  if (!firstArg) return false;
  const list = unwrapExpr(firstArg);
  if (list.type !== "ArrayExpression" || !Array.isArray(list.elements)) return false;
  const elements = list.elements.filter(isNode);
  if (elements.length < 2) return false;
  return elements.every((element) => element.type !== "SpreadElement");
}

function targetExpressionKey(node: AstNode): string | null {
  const expr = unwrapExpr(node);
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    return expr.name;
  }
  if (expr.type === "MemberExpression" && isNode(expr.object)) {
    const obj = unwrapExpr(expr.object);
    const prop = memberPropertyName(expr);
    if (!prop) return null;
    if (obj.type === "ThisExpression") return `this.${prop}`;
    const parent = targetExpressionKey(obj);
    return parent ? `${parent}.${prop}` : null;
  }
  return null;
}

function collectExpressionKeys(node: AstNode): Set<string> {
  const keys = new Set<string>();
  walk(node, (child) => {
    const key = targetExpressionKey(child);
    if (key) keys.add(key);
  });
  return keys;
}

function expressionReferencesIdentifier(node: AstNode, name: string): boolean {
  let found = false;
  walkWithAncestors(node, (child, ancestors) => {
    if (found || child.type !== "Identifier" || child.name !== name) return;
    const parent = ancestors[ancestors.length - 1];
    if (
      parent?.type === "MemberExpression" &&
      parent.computed === false &&
      parent.property === child
    ) {
      return;
    }
    if (parent?.type === "Property" && parent.computed === false && parent.key === child) {
      return;
    }
    found = true;
  });
  return found;
}

function walkFunctionBody(node: AstNode, visit: (child: AstNode) => void): void {
  visit(node);
  for (const child of childNodes(node)) {
    if (FUNCTION_NODE_TYPES.has(child.type)) continue;
    walkFunctionBody(child, visit);
  }
}

function isInsideSameFunctionLoop(ancestors: readonly AstNode[]): boolean {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const ancestor = ancestors[i];
    if (!ancestor) continue;
    if (LOOP_NODE_TYPES.has(ancestor.type)) return true;
    if (FUNCTION_NODE_TYPES.has(ancestor.type)) return false;
  }
  return false;
}

function isOnDataListenerCall(node: AstNode): AstNode | null {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return null;
  const callee = unwrapExpr(node.callee);
  if (callee.type !== "MemberExpression") return null;
  const method = memberPropertyName(callee);
  if (method !== "on" && method !== "addListener") return null;
  const args = Array.isArray(node.arguments) ? node.arguments.filter(isNode) : [];
  const [eventArg, callbackArg] = args;
  if (!eventArg || !callbackArg) return null;
  if (staticStringValue(eventArg) !== "data") return null;
  return unwrapExpr(callbackArg);
}

function collectDataHandlerFunctions(program: AstNode): Set<AstNode> {
  const namedFunctions = new Map<string, AstNode>();
  const classMethods = new Map<AstNode, Map<string, AstNode>>();

  walkWithAncestors(program, (node, ancestors) => {
    if (
      node.type === "FunctionDeclaration" &&
      isNode(node.id) &&
      typeof node.id.name === "string"
    ) {
      namedFunctions.set(node.id.name, node);
    }
    if (
      node.type === "MethodDefinition" &&
      isNode(node.value) &&
      FUNCTION_NODE_TYPES.has(node.value.type)
    ) {
      const methodName = propertyKeyName(node);
      const ownerClass = [...ancestors].reverse().find((a) => a.type === "ClassBody");
      if (methodName && ownerClass) {
        let map = classMethods.get(ownerClass);
        if (!map) {
          map = new Map();
          classMethods.set(ownerClass, map);
        }
        map.set(methodName, node.value);
      }
    }
  });

  const queue: Array<{ fn: AstNode; ownerClass: AstNode | null }> = [];
  const visited = new Set<AstNode>();

  const enqueue = (fn: AstNode, ownerClass: AstNode | null) => {
    if (visited.has(fn)) return;
    visited.add(fn);
    queue.push({ fn, ownerClass });
  };

  walkWithAncestors(program, (node, ancestors) => {
    const callback = isOnDataListenerCall(node);
    if (!callback) return;
    const ownerClass = [...ancestors].reverse().find((a) => a.type === "ClassBody") ?? null;
    if (FUNCTION_NODE_TYPES.has(callback.type)) {
      enqueue(callback, ownerClass);
    } else if (callback.type === "Identifier" && typeof callback.name === "string") {
      const target = namedFunctions.get(callback.name);
      if (target) enqueue(target, ownerClass);
    }
  });

  while (queue.length > 0) {
    const { fn, ownerClass } = queue.shift()!;
    walk(fn, (node) => {
      if (node.type !== "CallExpression" || !isNode(node.callee)) return;
      const callee = unwrapExpr(node.callee);
      if (callee.type === "Identifier" && typeof callee.name === "string") {
        const target = namedFunctions.get(callee.name);
        if (target) enqueue(target, ownerClass);
      } else if (
        callee.type === "MemberExpression" &&
        isNode(callee.object) &&
        unwrapExpr(callee.object).type === "ThisExpression" &&
        ownerClass
      ) {
        const methodName = memberPropertyName(callee);
        const target = methodName ? classMethods.get(ownerClass)?.get(methodName) : undefined;
        if (target) enqueue(target, ownerClass);
      }
    });
  }

  return visited;
}

function isAccumulatorWrite(
  concatNode: AstNode,
  ancestors: readonly AstNode[],
  scopeRoot: AstNode,
): boolean {
  const args = Array.isArray(concatNode.arguments) ? concatNode.arguments.filter(isNode) : [];
  const [list] = args;
  if (!list) return false;

  const inputKeys = collectExpressionKeys(list);
  let boundLocal: string | null = null;

  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const ancestor = ancestors[i];
    if (!ancestor) continue;
    if (FUNCTION_NODE_TYPES.has(ancestor.type)) break;
    if (ancestor.type === "AssignmentExpression" && isNode(ancestor.left)) {
      const key = targetExpressionKey(ancestor.left);
      if (key && inputKeys.has(key)) return true;
      if (boundLocal === null) {
        const left = unwrapExpr(ancestor.left);
        if (left.type === "Identifier" && typeof left.name === "string") {
          boundLocal = left.name;
        }
      }
    }
    if (
      boundLocal === null &&
      ancestor.type === "VariableDeclarator" &&
      isNode(ancestor.id) &&
      ancestor.id.type === "Identifier" &&
      typeof ancestor.id.name === "string"
    ) {
      boundLocal = ancestor.id.name;
    }
    if (ancestor.type === "CallExpression" && isNode(ancestor.callee)) {
      const callee = unwrapExpr(ancestor.callee);
      if (callee.type === "MemberExpression" && memberPropertyName(callee) === "set") {
        return true;
      }
    }
  }

  if (!boundLocal) return false;
  const localName = boundLocal;
  let flowsBackToInput = false;
  walkFunctionBody(scopeRoot, (node) => {
    if (flowsBackToInput) return;
    if (node.type === "AssignmentExpression" && isNode(node.left) && isNode(node.right)) {
      const key = targetExpressionKey(node.left);
      if (
        key &&
        key !== localName &&
        inputKeys.has(key) &&
        expressionReferencesIdentifier(node.right, localName)
      ) {
        flowsBackToInput = true;
      }
      return;
    }
    if (node.type === "CallExpression" && isNode(node.callee)) {
      const callee = unwrapExpr(node.callee);
      if (callee.type === "MemberExpression" && memberPropertyName(callee) === "set") {
        const callArgs = Array.isArray(node.arguments) ? node.arguments.filter(isNode) : [];
        if (callArgs.some((arg) => expressionReferencesIdentifier(arg, localName))) {
          flowsBackToInput = true;
        }
      }
    }
  });
  return flowsBackToInput;
}

function findQuadraticBufferConcatOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (!code.includes("Buffer.concat")) continue;
    const { program } = parseTsModule(file, code);
    const dataFunctions = collectDataHandlerFunctions(program);
    const reported = new Set<number>();

    walkWithAncestors(program, (node, ancestors) => {
      if (!isPairwiseBufferConcat(node)) return;
      if (reported.has(node.start)) return;

      const enclosingFn = [...ancestors].reverse().find((a) => FUNCTION_NODE_TYPES.has(a.type));
      if (isInsideSameFunctionLoop(ancestors)) {
        reported.add(node.start);
        offenders.push(`${file}:${lineAt(code, node.start)} Buffer.concat() inside loop`);
        return;
      }
      if (enclosingFn && dataFunctions.has(enclosingFn)) {
        reported.add(node.start);
        offenders.push(`${file}:${lineAt(code, node.start)} Buffer.concat() in data handler`);
        return;
      }
      if (isAccumulatorWrite(node, ancestors, enclosingFn ?? program)) {
        reported.add(node.start);
        offenders.push(
          `${file}:${lineAt(code, node.start)} Buffer.concat() reassigning accumulator`,
        );
      }
    });
  }
  return offenders;
}

describe("daemon I/O invariants", () => {
  const sources = readSources(collectDaemonAndServerSources());

  it("allows raw FileHandle.read() only in approved short-read-safe helpers", () => {
    expect(findRawFileHandleReadOffenders(sources)).toEqual([]);
  });

  it("forbids O(N^2) Buffer.concat() in loops, data handlers, and accumulator reassignments", () => {
    expect(findQuadraticBufferConcatOffenders(sources)).toEqual([]);
  });

  it("catches unchecked raw FileHandle.read() violations while ignoring safe non-FS calls", () => {
    const sample = new Map([
      [
        "packages/daemon/packages/server/src/example.ts",
        [
          'const note = "await handle.read(buf, 0, len, 0)";',
          "database.read((sql) => sql.all('SELECT 1'));",
          "const next = await reader.read();",
          "await handle.read(buf, 0, len, 0);",
          "await fd.read(content, 0, size, 0);",
          "await file.read({ buffer, position: 0 });",
          "await custom.read(buf, 0, len, pos);",
          "const auto = (await handle.read()).buffer;",
          "await fd.read();",
          "await file.read();",
        ].join("\n"),
      ],
    ]);

    expect(findRawFileHandleReadOffenders(sample, new Set())).toEqual([
      "packages/daemon/packages/server/src/example.ts:4 unchecked raw FileHandle.read()",
      "packages/daemon/packages/server/src/example.ts:5 unchecked raw FileHandle.read()",
      "packages/daemon/packages/server/src/example.ts:6 unchecked raw FileHandle.read()",
      "packages/daemon/packages/server/src/example.ts:7 unchecked raw FileHandle.read()",
      "packages/daemon/packages/server/src/example.ts:8 unchecked raw FileHandle.read()",
      "packages/daemon/packages/server/src/example.ts:9 unchecked raw FileHandle.read()",
      "packages/daemon/packages/server/src/example.ts:10 unchecked raw FileHandle.read()",
    ]);
  });

  it("catches O(N^2) Buffer.concat() in loops, data handlers, and accumulators while allowing chunk-list flushes", () => {
    const sample = new Map([
      [
        "packages/daemon/packages/server/src/bad-loops.ts",
        [
          'const note = "acc = Buffer.concat([acc, chunk])";',
          "function readAll(chunks: Buffer[]) {",
          "  let acc = Buffer.alloc(0);",
          "  for (const chunk of chunks) {",
          "    acc = Buffer.concat([acc, chunk]);",
          "  }",
          "  return acc;",
          "}",
          "function streamBad(stream: NodeJS.ReadableStream) {",
          "  let pending = Buffer.alloc(0);",
          '  stream.on("data", (chunk: Buffer) => {',
          "    pending = Buffer.concat([pending, chunk]);",
          "  });",
          "}",
          "class BadCapture {",
          "  private pending = new Map<string, Buffer>();",
          "  constructor(stream: NodeJS.ReadableStream) {",
          '    stream.on("data", (chunk: Buffer) => this.write("stdout", chunk));',
          "  }",
          "  private write(name: string, chunk: Buffer) {",
          "    this.append(name, chunk);",
          "  }",
          "  private append(name: string, chunk: Buffer) {",
          "    const current = this.pending.get(name) ?? Buffer.alloc(0);",
          "    this.pending.set(name, Buffer.concat([current, chunk]));",
          "  }",
          "}",
          "class BadPoller {",
          "  private pending = Buffer.alloc(0);",
          "  poll(chunk: Buffer) {",
          "    this.pending = Buffer.concat([this.pending, chunk]);",
          "  }",
          "}",
          "class BadTwoStepPiPoller {",
          "  private pending = Buffer.alloc(0);",
          "  readNew(buffer: Buffer, bytesRead: number) {",
          "    const data = Buffer.concat([this.pending, buffer.subarray(0, bytesRead)]);",
          "    const lastNewline = data.lastIndexOf(10);",
          "    if (lastNewline < 0) {",
          "      this.pending = data;",
          "      return [];",
          "    }",
          "    this.pending = data.subarray(lastNewline + 1);",
          "    return [data.subarray(0, lastNewline).toString('utf8')];",
          "  }",
          "}",
        ].join("\n"),
      ],
      [
        "packages/daemon/packages/server/src/good-streaming.ts",
        [
          "function readLines(chunks: Buffer[]) {",
          "  let parts: Buffer[] = [];",
          "  const out: string[] = [];",
          "  for (const chunk of chunks) {",
          "    const nl = chunk.indexOf(10);",
          "    if (nl !== -1) {",
          "      out.push(Buffer.concat([...parts, chunk.subarray(0, nl)]).toString('utf8'));",
          "      parts = [];",
          "    } else {",
          "      parts.push(chunk);",
          "    }",
          "  }",
          "  return Buffer.concat(parts);",
          "}",
          "function collect(stream: NodeJS.ReadableStream) {",
          "  const chunks: Buffer[] = [];",
          '  stream.on("data", (chunk: Buffer) => chunks.push(chunk));',
          '  stream.on("end", () => Buffer.concat(chunks));',
          "}",
          "function oneShot(prefix: Buffer, key: Buffer) {",
          "  const combined = Buffer.concat([prefix, key]);",
          "  return combined;",
          "}",
        ].join("\n"),
      ],
    ]);

    expect(findQuadraticBufferConcatOffenders(sample)).toEqual([
      "packages/daemon/packages/server/src/bad-loops.ts:5 Buffer.concat() inside loop",
      "packages/daemon/packages/server/src/bad-loops.ts:12 Buffer.concat() in data handler",
      "packages/daemon/packages/server/src/bad-loops.ts:25 Buffer.concat() in data handler",
      "packages/daemon/packages/server/src/bad-loops.ts:31 Buffer.concat() reassigning accumulator",
      "packages/daemon/packages/server/src/bad-loops.ts:37 Buffer.concat() reassigning accumulator",
    ]);
  });
});
