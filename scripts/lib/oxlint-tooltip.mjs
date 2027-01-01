import { unwrapExpr } from "./ast.mjs";
import { attrValue, disabled, exprSource, isTrue, jsxAttributes, nullish } from "./jsx.mjs";
import { rule } from "./oxlint-rule.mjs";

const STATIC_TOOLTIP_TAGS = new Set([
  "span",
  "div",
  "label",
  "p",
  "dd",
  "dt",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "time",
  "code",
  "li",
]);

const STATIC_TOOLTIP_WRAPPERS = new Set(["Pill", "HostTag", "AccountTag", "FileChip"]);

function resolveAccessor(expr, bindings) {
  if (expr.type !== "CallExpression" || expr.arguments.length) return expr;
  let fn = bindings.get(expr.callee.name);
  while (fn?.type === "CallExpression" && fn.callee.name === "createMemo") fn = fn.arguments[0];
  if (!["ArrowFunctionExpression", "FunctionExpression"].includes(fn?.type)) return expr;
  if (fn.body.type !== "BlockStatement") return fn.body;
  const [stmt] = fn.body.body;
  return fn.body.body.length === 1 && stmt.type === "ReturnStatement" && stmt.argument
    ? stmt.argument
    : expr;
}

function matchesCondition(tip, condition, truthy, code) {
  const text = (node) => exprSource(code, node);
  const cond = text(condition);
  if (tip.type === "ConditionalExpression") {
    const test = text(tip.test);
    if (truthy && nullish(tip.alternate)) {
      if (test === cond) return true;
      if (
        condition.operator === "&&" &&
        test === text(condition.left) &&
        text(tip.consequent) === text(condition.right)
      )
        return true;
    }
    if (!truthy && test === cond && nullish(tip.consequent)) return true;
  }
  return (
    truthy &&
    (text(tip) === cond || (tip.operator === "||" && text(tip.left) === cond && nullish(tip.right)))
  );
}

function overflowOnly(attrs, code, bindings) {
  const attr = attrs.get("data-tooltip-overflow");
  if (!attr) return false;
  if (!attr.value) return true;
  const overflow = resolveAccessor(attrValue(attr), bindings);
  if (isTrue(overflow)) return true;
  const tip = attrs.get("data-tooltip")?.value?.expression;
  if (!tip) return false;
  const matches = (condition, truthy) =>
    matchesCondition(tip, condition, truthy, code) ||
    matchesCondition(resolveAccessor(tip, bindings), condition, truthy, code);
  if (overflow.type === "ConditionalExpression") {
    if (isTrue(overflow.consequent) && nullish(overflow.alternate))
      return matches(overflow.test, true);
    if (nullish(overflow.consequent) && isTrue(overflow.alternate))
      return matches(overflow.test, false);
  }
  return overflow.operator === "&&" && isTrue(overflow.right) && matches(overflow.left, true);
}

function tabbable(expr) {
  if (expr?.type === "ConditionalExpression")
    return tabbable(expr.consequent) && tabbable(expr.alternate);
  if (expr?.type !== "Literal" || !["number", "string"].includes(typeof expr.value)) return false;
  const value = Number(expr.value);
  return Number.isFinite(value) && value >= 0;
}

function conditionalFocus(attrs, code) {
  const focus = unwrapExpr(attrValue(attrs.get("tabIndex") ?? attrs.get("tabindex")));
  let tip = unwrapExpr(attrValue(attrs.get("data-tooltip")));
  if (!tip || focus?.type !== "ConditionalExpression" || !tabbable(focus.consequent)) return false;
  const test = exprSource(code, focus.test);
  if (test === exprSource(code, tip)) return true;
  if (tip.type === "ChainExpression" && tip.expression.type === "MemberExpression")
    return test === exprSource(code, tip.expression.object);
  const overflow = unwrapExpr(attrValue(attrs.get("data-tooltip-overflow")));
  if (
    overflow?.type !== "ConditionalExpression" ||
    !isTrue(overflow.consequent) ||
    overflow.test.operator !== "==="
  )
    return false;
  const guards = [];
  if (tip.type === "ConditionalExpression" && nullish(tip.alternate)) {
    guards.push(exprSource(code, tip.test));
    tip = unwrapExpr(tip.consequent);
  }
  if (tip.operator === "??" && nullish(tip.right)) tip = unwrapExpr(tip.left);
  guards.push(exprSource(code, tip), exprSource(code, overflow.test).replace("===", "!=="));
  return test === guards.join(" && ");
}

export function usesTooltipFocus(attrs) {
  const ref = unwrapExpr(attrValue(attrs.get("ref")));
  return ref?.type === "CallExpression" && ref.callee.name === "tooltipFocusRef";
}

export const staticTooltip = rule(
  (context) => {
    const [expected = 0, managed = []] = context.options;
    const bindings = new Map();
    const candidates = [];
    return {
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && node.init)
          bindings.set(node.id.name, bindings.has(node.id.name) ? null : node.init);
      },
      JSXOpeningElement(node) {
        const tag = node.name.name;
        if (!STATIC_TOOLTIP_TAGS.has(tag) && !STATIC_TOOLTIP_WRAPPERS.has(tag)) return;
        const attrs = jsxAttributes(node);
        if (
          tag === "FileChip" &&
          (!disabled(attrs.get("interactive")) || !disabled(attrs.get("onClick")))
        )
          return;
        if (
          tabbable(attrValue(attrs.get("tabIndex") ?? attrs.get("tabindex"))) ||
          usesTooltipFocus(attrs)
        )
          return;
        for (const name of STATIC_TOOLTIP_WRAPPERS.has(tag)
          ? ["data-tooltip", "tooltip"]
          : ["data-tooltip"]) {
          if (disabled(attrs.get(name)) || (name === "tooltip" && managed.includes(tag))) continue;
          candidates.push({ node, attrs, name });
        }
      },
      "Program:exit"(program) {
        const code = context.sourceCode.text;
        const sites = candidates.filter(
          ({ attrs }) => !overflowOnly(attrs, code, bindings) && !conditionalFocus(attrs, code),
        );
        if (expected) {
          if (sites.length !== expected)
            context.report({
              node: sites[expected]?.node ?? program,
              message: `Expected ${expected} unreachable tooltips, found ${sites.length}. Make extra targets tabbable or tighten the override.`,
            });
          return;
        }
        for (const { node, name } of sites)
          context.report({
            node,
            message: `Make <${node.name.name} ${name}> keyboard reachable or use an overflow-only tooltip.`,
          });
      },
    };
  },
  [{ type: "integer" }, { type: "array", items: { type: "string" } }],
);
