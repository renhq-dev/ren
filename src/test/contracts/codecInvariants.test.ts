import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isNode,
  lineAt,
  memberPropertyName,
  parseTsModule,
  propertyKeyName,
  unwrapExpr,
  walk,
  walkWithAncestors,
  type AstNode,
} from "../ast";
import { filesUnder, isFixture, isShipped, isTest, readSources, ROOT } from "./lib/sources";

const FUNCTION_NODE_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const WRAPPER_EXPR_TYPES = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSInstantiationExpression",
]);

type DecoderBinding = { kind: "identifier"; name: string } | { kind: "thisProperty"; name: string };

function isShippedDaemonFile(file: string): boolean {
  if (isTest(file) || isFixture(file)) return false;
  if (/\.spec\.tsx?$/.test(file) || /-test\.tsx?$/.test(file) || file.endsWith(".d.ts")) {
    return false;
  }
  if (/(?:^|\/)(?:node_modules|dist|test-utils|test-fixtures)(?:\/|$)/.test(file)) {
    return false;
  }
  if (/(?:^|\/)(?:testkit|testing)\.ts$/.test(file)) return false;
  return true;
}

function listShippedDaemonFiles(): string[] {
  const files: string[] = [];
  const packagesDir = path.join(ROOT, "packages/daemon/packages");
  if (existsSync(packagesDir)) {
    for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      for (const subdir of ["src", "scripts"] as const) {
        const dir = path.join(packagesDir, pkg.name, subdir);
        if (!existsSync(dir)) continue;
        for (const file of filesUnder(`packages/daemon/packages/${pkg.name}/${subdir}`)) {
          if (isShippedDaemonFile(file)) files.push(file);
        }
      }
    }
  }
  const pluginsDir = path.join(ROOT, "packages/daemon/plugins");
  if (existsSync(pluginsDir)) {
    for (const plugin of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!plugin.isDirectory() || plugin.name === "node_modules") continue;
      for (const file of filesUnder(`packages/daemon/plugins/${plugin.name}`)) {
        if (isShippedDaemonFile(file)) files.push(file);
      }
    }
  }
  return files.sort();
}

function codecConstructorName(node: AstNode): "TextEncoder" | "TextDecoder" | null {
  if (node.type !== "NewExpression" || !isNode(node.callee)) return null;
  const callee = unwrapExpr(node.callee);
  if (
    callee.type === "Identifier" &&
    (callee.name === "TextEncoder" || callee.name === "TextDecoder")
  ) {
    return callee.name;
  }
  if (callee.type === "MemberExpression") {
    const prop = memberPropertyName(callee);
    if (prop === "TextEncoder" || prop === "TextDecoder") return prop;
  }
  return null;
}

function findEnclosingScope(
  ancestors: readonly AstNode[],
): { scope: AstNode; classBody: AstNode | null } | null {
  let scope: AstNode | null = null;
  let classBody: AstNode | null = null;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const ancestor = ancestors[i];
    if (!ancestor) continue;
    if (classBody === null && ancestor.type === "ClassBody") {
      classBody = ancestor;
    }
    if (scope !== null) continue;
    if (ancestor.type === "StaticBlock") return null;
    if (FUNCTION_NODE_TYPES.has(ancestor.type)) {
      scope = ancestor;
    } else if (ancestor.type === "PropertyDefinition") {
      if (ancestor.static === true) return null;
      scope = ancestor;
    }
  }
  if (scope === null) return null;
  if (scope.type === "PropertyDefinition") {
    return classBody ? { scope: classBody, classBody } : { scope, classBody: null };
  }
  return { scope, classBody };
}

function extractDecoderBinding(
  node: AstNode,
  ancestors: readonly AstNode[],
): DecoderBinding | null {
  let idx = ancestors.length - 1;
  while (idx >= 0 && WRAPPER_EXPR_TYPES.has(ancestors[idx]?.type ?? "")) {
    idx -= 1;
  }
  const parent = ancestors[idx];
  if (!parent) return null;
  if (
    parent.type === "VariableDeclarator" &&
    isNode(parent.init) &&
    unwrapExpr(parent.init) === node &&
    isNode(parent.id) &&
    parent.id.type === "Identifier" &&
    typeof parent.id.name === "string"
  ) {
    return { kind: "identifier", name: parent.id.name };
  }
  if (
    parent.type === "AssignmentExpression" &&
    isNode(parent.right) &&
    unwrapExpr(parent.right) === node &&
    isNode(parent.left)
  ) {
    const left = unwrapExpr(parent.left);
    if (left.type === "Identifier" && typeof left.name === "string") {
      return { kind: "identifier", name: left.name };
    }
    if (
      left.type === "MemberExpression" &&
      isNode(left.object) &&
      unwrapExpr(left.object).type === "ThisExpression"
    ) {
      const prop = memberPropertyName(left);
      if (prop) return { kind: "thisProperty", name: prop };
    }
  }
  if (
    parent.type === "PropertyDefinition" &&
    parent.static !== true &&
    isNode(parent.value) &&
    unwrapExpr(parent.value) === node
  ) {
    const prop = propertyKeyName(parent);
    if (prop) return { kind: "thisProperty", name: prop };
  }
  return null;
}

function hasStreamTrueOption(call: AstNode): boolean {
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  const options = args[1];
  if (!isNode(options)) return false;
  const obj = unwrapExpr(options);
  if (obj.type !== "ObjectExpression" || !Array.isArray(obj.properties)) return false;
  for (const prop of obj.properties) {
    if (!isNode(prop) || prop.type !== "Property") continue;
    if (propertyKeyName(prop) !== "stream" || !isNode(prop.value)) continue;
    const value = unwrapExpr(prop.value);
    if (value.type === "Literal" && value.value === true) return true;
  }
  return false;
}

function matchesDecoderBinding(target: AstNode, binding: DecoderBinding): boolean {
  const unwrapped = unwrapExpr(target);
  if (binding.kind === "identifier") {
    return unwrapped.type === "Identifier" && unwrapped.name === binding.name;
  }
  return (
    unwrapped.type === "MemberExpression" &&
    isNode(unwrapped.object) &&
    unwrapExpr(unwrapped.object).type === "ThisExpression" &&
    memberPropertyName(unwrapped) === binding.name
  );
}

function isInvokedWithStreamTrue(searchRoot: AstNode, binding: DecoderBinding): boolean {
  let found = false;
  walk(searchRoot, (node) => {
    if (found || node.type !== "CallExpression" || !isNode(node.callee)) return;
    const callee = unwrapExpr(node.callee);
    if (callee.type !== "MemberExpression") return;
    if (memberPropertyName(callee) !== "decode") return;
    if (!isNode(callee.object) || !matchesDecoderBinding(callee.object, binding)) return;
    if (hasStreamTrueOption(node)) found = true;
  });
  return found;
}

export function findPerCallCodecOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (!code.includes("TextEncoder") && !code.includes("TextDecoder")) continue;
    walkWithAncestors(parseTsModule(file, code).program, (node, ancestors) => {
      const codec = codecConstructorName(node);
      if (!codec) return;
      const enclosing = findEnclosingScope(ancestors);
      if (!enclosing) return;
      if (codec === "TextDecoder") {
        const binding = extractDecoderBinding(node, ancestors);
        if (binding) {
          const searchRoot =
            binding.kind === "thisProperty" && enclosing.classBody
              ? enclosing.classBody
              : enclosing.scope;
          if (isInvokedWithStreamTrue(searchRoot, binding)) return;
        }
      }
      offenders.push(
        `${file}:${lineAt(code, node.start)} allocates new ${codec}() inside a function`,
      );
    });
  }
  return offenders;
}

describe("codec invariant contracts", () => {
  const shippedFiles = [
    ...filesUnder("src").filter(isShipped),
    ...filesUnder("server").filter(isShipped),
    ...listShippedDaemonFiles(),
  ];
  const sources = readSources(shippedFiles);

  it("hoists all stateless TextEncoder and TextDecoder allocations out of functions across src, server, and packages/daemon", () => {
    expect(sources.has("packages/daemon/packages/server/src/server/file-explorer/service.ts")).toBe(
      true,
    );
    expect(sources.has("packages/daemon/packages/server/scripts/supervisor-entrypoint.ts")).toBe(
      true,
    );
    expect(sources.has("server/voiceLive.ts")).toBe(true);
    expect(sources.has("src/lib/platform/qrCode.ts")).toBe(true);
    expect(findPerCallCodecOffenders(sources)).toEqual([]);
  });

  it("flags inline or non-streaming codecs while allowing module-scope singletons and streaming decoders", () => {
    const sample = new Map<string, string>([
      [
        "allowed.ts",
        `
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const guarded = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

export function encode(text: string) {
  return enc.encode(text);
}

export function decode(bytes: Uint8Array) {
  return dec.decode(bytes);
}

export function streamDeclared(chunks: Uint8Array[]) {
  const streaming = new TextDecoder("utf-8", { fatal: true });
  return chunks.map((chunk) => streaming.decode(chunk, { stream: true })).join("") + streaming.decode();
}

export function streamAssigned(chunks: Uint8Array[]) {
  let streaming: TextDecoder | null = null;
  streaming = new TextDecoder("utf-8", { fatal: true });
  return chunks.map((chunk) => streaming.decode(chunk, { stream: true })).join("");
}

export class StreamingReader {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  push(chunk: Uint8Array) {
    return this.decoder.decode(chunk, { stream: true });
  }
}

export const useGuarded = (s: string) => guarded?.encode(s);
`,
      ],
      [
        "offenders.ts",
        `
export function inlineEncode(s: string) {
  return new TextEncoder().encode(s);
}

export const arrowEncode = (s: string) => {
  const encoder = new TextEncoder();
  return encoder.encode(s);
};

export function inlineDecode(b: Uint8Array) {
  return new TextDecoder().decode(b);
}

export function nonStreamingDecode(b: Uint8Array) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return decoder.decode(b);
}

export function falseStreamDecode(b: Uint8Array) {
  const decoder = new TextDecoder();
  return decoder.decode(b, { stream: false });
}

export function unboundStreamDecode(b: Uint8Array) {
  return new TextDecoder().decode(b, { stream: true });
}

export class BadCodec {
  private readonly decoder = new TextDecoder();
  decode(b: Uint8Array) {
    return this.decoder.decode(b);
  }
}
`,
      ],
    ]);

    expect(findPerCallCodecOffenders(sample)).toEqual([
      "offenders.ts:3 allocates new TextEncoder() inside a function",
      "offenders.ts:7 allocates new TextEncoder() inside a function",
      "offenders.ts:12 allocates new TextDecoder() inside a function",
      "offenders.ts:16 allocates new TextDecoder() inside a function",
      "offenders.ts:21 allocates new TextDecoder() inside a function",
      "offenders.ts:26 allocates new TextDecoder() inside a function",
      "offenders.ts:30 allocates new TextDecoder() inside a function",
    ]);
  });
});
