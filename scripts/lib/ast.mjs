import { parseSync } from "vite";

export function parseModule(file, code) {
  const result = parseSync(file, code, { sourceType: "module" });
  if (result.errors.length) throw new Error(`Failed to parse ${file}: ${result.errors[0].message}`);
  return result;
}

export function* childNodes(node, skip) {
  for (const key of Object.keys(node)) {
    if (key === "parent" || skip?.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item?.type === "string") yield item;
    } else if (typeof value?.type === "string") yield value;
  }
}

export function walk(node, visit) {
  if (visit(node) === false) return;
  for (const child of childNodes(node)) walk(child, visit);
}

export const assertionWrappers = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
]);
const parens = new Set(["ParenthesizedExpression"]);
export const expressionWrappers = new Set([
  ...parens,
  ...assertionWrappers,
  "TSTypeAssertion",
  "TSInstantiationExpression",
]);

export function unwrapExpr(input, wrappers = expressionWrappers) {
  let node = input;
  while (wrappers.has(node?.type)) node = node.expression;
  return node;
}

export const unwrapParens = (node) => unwrapExpr(node, parens);
export const staticString = (node) => literalString(unwrapExpr(node));

export function literalString(expr) {
  if (expr?.type === "Literal" && typeof expr.value === "string") return expr.value;
  if (expr?.type === "TemplateLiteral" && !expr.expressions.length)
    return expr.quasis[0].value.cooked;
  return null;
}

export function memberName(node) {
  if (node?.type !== "MemberExpression") return null;
  return node.computed ? staticString(node.property) : node.property.name;
}

export function binding(source, node) {
  for (let scope = source.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable) return variable;
  }
  return undefined;
}
