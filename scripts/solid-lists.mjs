import solid from "eslint-plugin-solid";

const preferFor = solid.rules["prefer-for"];

const mutators = new Set([
  "copyWithin",
  "fill",
  "pop",
  "push",
  "reverse",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

function unwrap(expression) {
  let node = expression;
  while (
    node?.type === "TSAsExpression" ||
    node?.type === "TSSatisfiesExpression" ||
    node?.type === "TSNonNullExpression"
  )
    node = node.expression;
  return node;
}

function literal(node) {
  const value = unwrap(node);
  switch (value?.type) {
    case "Literal":
      return true;
    case "TemplateLiteral":
      return !value.expressions.length;
    case "UnaryExpression":
      return ["-", "+"].includes(value.operator) && typeof value.argument.value === "number";
    case "ArrayExpression":
      return value.elements.every(literal);
    case "ObjectExpression":
      return value.properties.every((p) => p.kind === "init" && !p.computed && literal(p.value));
    default:
      return false;
  }
}

function constantArray(node) {
  const expr = unwrap(node);
  if (expr?.type === "ArrayExpression") return literal(expr);
  return (
    expr?.type === "CallExpression" &&
    expr.callee.object?.name === "Object" &&
    !expr.callee.computed &&
    expr.callee.property.name === "freeze" &&
    expr.arguments.length === 1 &&
    constantArray(expr.arguments[0])
  );
}

function mutated({ identifier }) {
  let node = identifier;
  while (node.parent.type === "MemberExpression" && node.parent.object === node) {
    node = node.parent;
    if (
      node.parent.type === "CallExpression" &&
      mutators.has(node.computed ? node.property.value : node.property.name)
    )
      return true;
  }
  return (
    (node.parent.left === node && node.parent.type === "AssignmentExpression") ||
    node.parent.type === "UpdateExpression" ||
    node.parent.operator === "delete"
  );
}

function binding(source, node) {
  for (let scope = source.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable) return variable;
  }
  return undefined;
}

function stableList(source, each) {
  if (each?.type !== "Identifier") return constantArray(each);
  const variable = binding(source, each);
  const def = variable?.defs[0];
  return (
    variable?.scope.block.type === "Program" &&
    def?.parent?.kind === "const" &&
    def.node.id.type === "Identifier" &&
    constantArray(def.node.init) &&
    !variable.references.some(mutated)
  );
}

function isFunction(node) {
  return (
    node?.type === "ArrowFunctionExpression" ||
    node?.type === "FunctionExpression" ||
    node?.type === "FunctionDeclaration"
  );
}

function explicitKey(source, key) {
  if (key?.value === false || isFunction(key)) return true;
  if (key?.type !== "Identifier") return false;
  const def = binding(source, key)?.defs[0];
  return (
    def?.type === "ImportBinding" || isFunction(def?.node) || isFunction(unwrap(def?.node.init))
  );
}

function prop(node, name) {
  return unwrap(node.attributes.find((attr) => attr.name?.name === name)?.value?.expression);
}

function createGuards(context) {
  const file = context.filename.replaceAll("\\", "/");
  if (!/(^|\/)src\//.test(file)) return {};
  const production = !/(^|\/)src\/(?:test|components\/design)\/|\.test\.tsx?$/.test(file);
  const components = /(^|\/)src\/components\//.test(file);
  const names = new Map();
  const nameOf = (node) => names.get(node.name) ?? node.name ?? node.property?.name;
  const list = (node) => ["For", "Keyed"].includes(nameOf(node.name));

  function checkMemo(jsx) {
    let node = jsx.parent;
    let returned = false;
    while (node && !isFunction(node)) {
      if (node.type === "JSXElement" || node.type === "JSXFragment") return;
      if (node.type === "ReturnStatement") returned = true;
      node = node.parent;
    }
    if (
      node?.parent.type === "CallExpression" &&
      (returned || node.expression) &&
      node.parent.arguments[0] === node &&
      nameOf(node.parent.callee) === "createMemo"
    )
      context.report({
        node: jsx,
        message: "Memoize data and render JSX in a stable component or control-flow branch.",
      });
  }

  return {
    ImportSpecifier(node) {
      names.set(node.local.name, node.imported.name);
    },
    Property(node) {
      if ((node.key.name ?? node.key.value) === "ownedWrite" && unwrap(node.value)?.value === true)
        context.report({
          node,
          message: "Use a writable derived signal or move writes outside owned computations.",
        });
    },
    JSXOpeningElement(node) {
      const name = nameOf(node.name);
      if (
        production &&
        name === "For" &&
        !explicitKey(context.sourceCode, prop(node, "keyed")) &&
        !stableList(context.sourceCode, prop(node, "each"))
      )
        context.report({
          node,
          message: "Use <Keyed>, a key function, or keyed={false} for dynamic lists.",
        });
      if (name !== "BaseButton" && name !== "Button") return;
      const style = prop(node, "style");
      if (style?.type !== "ObjectExpression") return;
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent.type === "JSXElement" && list(parent.openingElement)) {
          context.report({
            node: style,
            message: "Use a class or stable style reference on buttons in lists.",
          });
          return;
        }
      }
    },
    ...(components && { JSXElement: checkMemo, JSXFragment: checkMemo }),
  };
}

export default {
  meta: { name: "ren" },
  rules: {
    "solid-reactivity": {
      meta: Object.freeze({ type: "problem", schema: [] }),
      create: createGuards,
    },
    "jsx-lists": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return preferFor.create({
          options: context.options,
          settings: context.settings,
          report({ node }) {
            context.report({
              node,
              message:
                "Use <Keyed> for daemon rows, <For> for constant arrays or <For keyed={false}> for stable positions.",
            });
          },
        });
      },
    },
  },
};
