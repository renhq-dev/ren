import { parseSync } from "vite";

export interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export const isNode = (value: unknown): value is AstNode =>
  Boolean(value) && typeof (value as AstNode).type === "string";

export const childNodes = (node: AstNode): AstNode[] => Object.values(node).flat().filter(isNode);

export function walk(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  for (const child of childNodes(node)) walk(child, visit);
}

export function walkWithAncestors(
  node: AstNode,
  visit: (node: AstNode, ancestors: readonly AstNode[]) => void,
  ancestors: AstNode[] = [],
): void {
  visit(node, ancestors);
  ancestors.push(node);
  for (const child of childNodes(node)) walkWithAncestors(child, visit, ancestors);
  ancestors.pop();
}

export interface ParsedTsModule {
  program: AstNode;
  module: ReturnType<typeof parseSync>["module"];
}

const MAX_PARSE_CACHE_ENTRIES = 1024;
const parseCache = new Map<string, { code: string; parsed: ParsedTsModule }>();

export function parseTsModule(file: string, code: string): ParsedTsModule {
  const cached = parseCache.get(file);
  if (cached?.code === code) return cached.parsed;
  const lang = file.endsWith(".tsx")
    ? "tsx"
    : file.endsWith(".jsx")
      ? "jsx"
      : /\.[cm]?js$/.test(file)
        ? "js"
        : "ts";
  const result = parseSync(file, code, { lang });
  if (result.errors.length > 0) throw new Error(`${file} doesn't parse`);
  const parsed: ParsedTsModule = {
    program: result.program as unknown as AstNode,
    module: result.module,
  };
  if (parseCache.size >= MAX_PARSE_CACHE_ENTRIES) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) parseCache.delete(oldest);
  }
  parseCache.set(file, { code, parsed });
  return parsed;
}

export function parseProgram(file: string, code: string): AstNode {
  return parseTsModule(file, code).program;
}

const PAREN_TYPE = "ParenthesizedExpression";

export function unwrapParens(node: AstNode): AstNode {
  let current = node;
  while (current.type === PAREN_TYPE && isNode(current.expression)) {
    current = current.expression;
  }
  return current;
}

export function unwrapExpr(node: AstNode): AstNode {
  let current = node;
  while (
    (current.type === PAREN_TYPE ||
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSInstantiationExpression") &&
    isNode(current.expression)
  ) {
    current = current.expression;
  }
  return current;
}

export const lineAt = (code: string, index: number): number =>
  code.slice(0, index).split("\n").length;

export function jsxAttributes(node: AstNode): Map<string, AstNode> {
  const map = new Map<string, AstNode>();
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  for (const attr of attrs) {
    if (!isNode(attr) || attr.type !== "JSXAttribute") continue;
    const nameNode = attr.name;
    if (
      isNode(nameNode) &&
      nameNode.type === "JSXIdentifier" &&
      typeof nameNode.name === "string"
    ) {
      map.set(nameNode.name, attr);
    }
  }
  return map;
}

export function staticStringValue(node: AstNode): string | null {
  const expr = unwrapExpr(node);
  if (expr.type === "Literal" && typeof expr.value === "string") return expr.value;
  if (
    expr.type === "TemplateLiteral" &&
    Array.isArray(expr.expressions) &&
    expr.expressions.length === 0 &&
    Array.isArray(expr.quasis) &&
    expr.quasis.length === 1 &&
    isNode(expr.quasis[0])
  ) {
    const cooked = (expr.quasis[0].value as { cooked?: unknown } | undefined)?.cooked;
    return typeof cooked === "string" ? cooked : null;
  }
  return null;
}

export function memberPropertyName(node: AstNode): string | null {
  if (!isNode(node.property)) return null;
  if (
    !node.computed &&
    node.property.type === "Identifier" &&
    typeof node.property.name === "string"
  ) {
    return node.property.name;
  }
  if (node.computed) return staticStringValue(node.property);
  return null;
}

export function propertyKeyName(prop: AstNode): string | null {
  if (!isNode(prop.key)) return null;
  if (!prop.computed && prop.key.type === "Identifier" && typeof prop.key.name === "string") {
    return prop.key.name;
  }
  return staticStringValue(prop.key);
}
