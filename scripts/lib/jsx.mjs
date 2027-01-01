export function jsxAttributes(node) {
  return new Map(
    node.attributes
      .filter((attr) => attr.name?.type === "JSXIdentifier")
      .map((attr) => [attr.name.name, attr]),
  );
}

export function attrValue(attr) {
  return attr?.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr?.value;
}

export function stringLiteral(attr) {
  const value = attrValue(attr);
  return typeof value?.value === "string" ? value.value : null;
}

export function disabled(attr) {
  if (!attr) return true;
  const value = attrValue(attr);
  return value?.type === "Literal"
    ? !value.value
    : value?.type === "Identifier" && value.name === "undefined";
}

export function isTrue(expr) {
  return expr?.type === "Literal" && (expr.value === true || expr.value === "true");
}

export function ariaHidden(attr) {
  return !!attr && (!attr.value || isTrue(attrValue(attr)));
}

export function nullish(expr) {
  return (
    (expr.type === "Identifier" && expr.name === "undefined") ||
    (expr.type === "Literal" && expr.value === null)
  );
}

export function exprSource(code, node) {
  return code.slice(node.start, node.end).replace(/\s+/g, " ").trim();
}

export function stringBranches(expr) {
  if (expr?.type === "TSAsExpression") return stringBranches(expr.expression);
  if (expr?.type === "ConditionalExpression" || expr?.type === "LogicalExpression") {
    const right = stringBranches(expr.alternate ?? expr.right);
    if (expr.operator === "&&") return { ...right, hasEmptyBranch: true, hasNullishBranch: true };
    const left = stringBranches(expr.consequent ?? expr.left);
    const combined = {
      literals: [...left.literals, ...right.literals],
      dynamic: left.dynamic || right.dynamic,
    };
    if (expr.operator === "||") return { ...right, ...combined };
    const hasEmptyStringBranch = left.hasEmptyStringBranch || right.hasEmptyStringBranch;
    if (expr.operator === "??") {
      return {
        ...combined,
        hasEmptyStringBranch,
        hasNullishBranch: right.hasNullishBranch,
        hasEmptyBranch:
          hasEmptyStringBranch ||
          right.hasNullishBranch ||
          (left.hasEmptyBranch && !left.hasNullishBranch && !left.hasEmptyStringBranch),
      };
    }
    return {
      ...combined,
      hasEmptyStringBranch,
      hasEmptyBranch: left.hasEmptyBranch || right.hasEmptyBranch,
      hasNullishBranch: left.hasNullishBranch || right.hasNullishBranch,
    };
  }
  const text =
    expr?.type === "TemplateLiteral" && !expr.expressions.length
      ? (expr.quasis[0].value.cooked ?? expr.quasis[0].value.raw)
      : expr?.type === "Literal" && typeof expr.value === "string"
        ? expr.value
        : null;
  const hasEmptyStringBranch = text?.trim() === "";
  const hasNullishBranch = !expr || nullish(expr);
  const hasEmptyBranch =
    hasEmptyStringBranch || hasNullishBranch || typeof expr.value === "boolean";
  return {
    literals: text === null ? [] : [text],
    dynamic: text === null && !hasEmptyBranch,
    hasEmptyBranch,
    hasEmptyStringBranch,
    hasNullishBranch,
  };
}

export function attrStringBranches(attr) {
  return stringBranches(attrValue(attr));
}
