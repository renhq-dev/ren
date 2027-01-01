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

function constantExpr(node) {
  const expr = unwrap(node);
  if (!expr) return true;
  if (literal(expr)) return true;
  if (expr.type === "Identifier" && expr.name === "undefined") return true;
  if (expr.type === "UnaryExpression" && expr.operator === "void")
    return constantExpr(expr.argument);
  return false;
}

function resolveFunction(source, node) {
  const expr = unwrap(node);
  if (!expr) return null;
  if (isFunction(expr)) return expr;
  if (expr.type !== "Identifier") return null;
  const def = binding(source, expr)?.defs[0];
  if (!def) return null;
  if (def.node?.type === "FunctionDeclaration") return def.node;
  if (def.parent?.kind === "const") {
    const init = unwrap(def.node.init);
    return isFunction(init) ? init : null;
  }
  return null;
}

function constantCompute(source, node) {
  const fn = resolveFunction(source, node);
  if (!fn) return false;
  if (fn.expression) return constantExpr(fn.body);
  if (fn.body?.type !== "BlockStatement") return false;
  if (fn.body.body.length === 0) return true;
  return (
    fn.body.body.length === 1 &&
    fn.body.body[0].type === "ReturnStatement" &&
    constantExpr(fn.body.body[0].argument)
  );
}

function isInside(node, ancestor) {
  for (let cur = node; cur; cur = cur.parent) {
    if (cur === ancestor) return true;
  }
  return false;
}

function enclosingFunction(node) {
  for (let cur = node?.parent; cur; cur = cur.parent) {
    if (isFunction(cur)) return cur;
  }
  return null;
}

function visitSetupAssignments(root, setup, visit) {
  if (!root || typeof root !== "object") return;
  if (root !== setup && isFunction(root)) return;
  if (root.type === "AssignmentExpression" && root.left?.type === "Identifier") visit(root);
  for (const key of Object.keys(root)) {
    if (key === "parent" || key === "start" || key === "end" || key === "loc" || key === "range")
      continue;
    const value = root[key];
    if (Array.isArray(value)) {
      for (const item of value) visitSetupAssignments(item, setup, visit);
    } else if (value && typeof value.type === "string") {
      visitSetupAssignments(value, setup, visit);
    }
  }
}

function createGuards(context) {
  const file = context.filename.replaceAll("\\", "/");
  if (!/(^|\/)src\//.test(file) || /(^|\/)packages\/daemon\//.test(file)) return {};
  const production = !/(^|\/)src\/(?:test|components\/design)\/|\.(?:test|fixtures)\.tsx?$/.test(
    file,
  );
  const components = /(^|\/)src\/components\//.test(file);
  const names = new Map();
  const nameOf = (node) => names.get(node.name) ?? node.name ?? node.property?.name;
  const list = (node) => ["For", "Keyed"].includes(nameOf(node.name));

  function enclosingEffectCall(node, setup) {
    for (let cur = node; cur; cur = cur.parent) {
      if (cur === setup) return null;
      if (cur.type === "CallExpression") {
        const callee = nameOf(cur.callee);
        if (callee === "createEffect" || callee === "bindObserver") return cur;
      }
    }
    return null;
  }

  function enclosingLocalHelper(node, stopBlock) {
    for (let cur = node.parent; cur; cur = cur.parent) {
      if (cur === stopBlock) return null;
      if (cur.type === "FunctionDeclaration" && cur.id) return cur.id;
      if (isFunction(cur)) {
        if (cur.parent?.type === "VariableDeclarator" && cur.parent.id?.type === "Identifier") {
          return cur.parent.id;
        }
        return null;
      }
    }
    return null;
  }

  function reachesSiblingEffect(variable, setup) {
    const seen = new Set([variable]);
    const queue = [variable];
    while (queue.length) {
      const current = queue.pop();
      const ownerBlock = current.scope?.block;
      for (const ref of current.references) {
        if (!ref.isRead() || isInside(ref.identifier, setup)) continue;
        if (enclosingEffectCall(ref.identifier, setup)) return true;
        const helperId = enclosingLocalHelper(ref.identifier, ownerBlock);
        if (!helperId) continue;
        const helperVar = binding(context.sourceCode, helperId);
        if (helperVar && !seen.has(helperVar)) {
          seen.add(helperVar);
          queue.push(helperVar);
        }
      }
    }
    return false;
  }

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
    VariableDeclarator(node) {
      if (production && node.definite) {
        context.report({
          node,
          message:
            "Initialize explicitly or use an optional type instead of a definite-assignment assertion.",
        });
      }
    },
    CallExpression(node) {
      if (!production) return;
      const callee = nameOf(node.callee);
      if (
        callee === "createEffect" &&
        node.arguments.length >= 2 &&
        constantCompute(context.sourceCode, node.arguments[0])
      ) {
        context.report({
          node: node.arguments[0],
          message:
            "Use onSettled for mount setup or a lazy accessor with onCleanup when sibling effects depend on it.",
        });
        return;
      }
      if (callee === "onSettled" && node.arguments.length >= 1) {
        const setup = resolveFunction(context.sourceCode, node.arguments[0]);
        if (!setup) return;
        const owner = enclosingFunction(node);
        visitSetupAssignments(setup.body, setup, (assign) => {
          const variable = binding(context.sourceCode, assign.left);
          const def = variable?.defs[0];
          if (def?.parent?.kind !== "let" || isInside(def.node, setup)) return;
          if (enclosingFunction(def.node) !== owner) return;
          if (reachesSiblingEffect(variable, setup)) {
            context.report({
              node: assign,
              message:
                "Do not initialize a mutable variable in onSettled and read it from a sibling effect; use a signal or lazy accessor with onCleanup.",
            });
          }
        });
      }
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
