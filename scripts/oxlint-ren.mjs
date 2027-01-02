import solid from "eslint-plugin-solid";
import { assertionWrappers, binding, unwrapExpr, walk } from "./lib/ast.mjs";
import { repoRules } from "./lib/oxlint-repo.mjs";
import { jsxRules } from "./lib/oxlint-jsx.mjs";
import { hostRules } from "./lib/oxlint-host.mjs";

const preferFor = solid.rules["prefer-for"];

const unwrap = (node) => unwrapExpr(node, assertionWrappers);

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
  walk(root, (node) => {
    if (node !== setup && isFunction(node)) return false;
    if (node.type === "AssignmentExpression" && node.left.type === "Identifier") visit(node);
    return true;
  });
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

  const ACTION_PROP_PREFIX =
    /^(?:on|before|after|open|close|confirm|focus|blur|mark|clear|reset|refresh|reload|retry|reconnect|cancel|dismiss|select|send|submit|toggle|stop|start|load|save|delete|remove|create|update|set|show|hide|report|handle|apply|run|reconcile|canAutoClear|defer|describe|find|read|write|arm|flush|check|resolve|format|build|peek|switch|copy|paste|add|edit|move|pin|unpin|archive|rename|fork|rewind|respond|restore|append|upload|download|share|export|import|install|uninstall|enable|disable|pause|resume|kill|abort|dispose|cleanup|notify|announce|scroll|reveal|hold|holds|release|sync|request|trigger|schedule|bind|unbind|attach|detach|mount|unmount|enter|exit|leave|visit|navigate|go|back|forward|push|replace|pop|jump|step|next|prev|play|record|dictate|speak)[A-Z]|^(?:on|open|close|confirm|focus|blur|reset|refresh|reload|retry|reconnect|cancel|dismiss|select|submit|toggle|stop|start|load|save|delete|remove|update|show|hide|run|describe|find|read|write|check|resolve|format|build|peek|copy|paste|add|edit|move|pin|archive|rename|fork|rewind|respond|restore|append|share|install|enable|disable|pause|resume|kill|abort|dispose|cleanup|notify|announce|scroll|reveal|hold|holds|release|sync|request|trigger|schedule|bind|attach|detach|mount|unmount|enter|exit|leave|visit|navigate|go|back|forward|push|replace|pop|jump|step|play|record)$/;
  const NON_STORE_CREATORS = new Set([
    "createEffect",
    "createSignal",
    "createRoot",
    "createContext",
    "createUniqueId",
    "createMemo",
    "createResource",
    "createStore",
    "createMutable",
    "createProjection",
    "createBootBarrier",
  ]);
  const EFFECT_CREATORS = new Set([
    "onSettled",
    "createEffect",
    "onCleanup",
    "queueMicrotask",
    "requestAnimationFrame",
    "setTimeout",
    "setInterval",
    "addEventListener",
  ]);
  const SYNC_CALLBACK_METHODS = new Set([
    "map",
    "flatMap",
    "filter",
    "some",
    "every",
    "find",
    "findIndex",
    "findLast",
    "findLastIndex",
    "forEach",
    "reduce",
    "reduceRight",
    "sort",
    "toSorted",
  ]);

  function isRenderPassWrapper(fn, nameOf) {
    const parent = fn.parent;
    if (parent?.type !== "CallExpression" || parent.arguments[0] !== fn) return false;
    const callee = nameOf(parent.callee);
    return callee === "untrack" || callee === "createMemo";
  }

  function isInsideDeferredOrHandler(call, nameOf) {
    for (let fn = enclosingFunction(call); fn; fn = enclosingFunction(fn)) {
      if (isRenderPassWrapper(fn, nameOf)) continue;
      const parent = fn.parent;
      if (parent?.type === "VariableDeclarator") {
        if (parent.id?.type === "Identifier" && /^[A-Z]/.test(parent.id.name)) return false;
        return true;
      }
      if (
        parent?.type === "JSXExpressionContainer" ||
        parent?.type === "ArrayExpression" ||
        parent?.type === "Property"
      ) {
        return true;
      }
      if (parent?.type === "CallExpression") {
        const callee = nameOf(parent.callee);
        if (EFFECT_CREATORS.has(callee) || callee === "ownedRef" || callee === "bindObserver") {
          return true;
        }
        if (
          parent.callee?.type === "MemberExpression" &&
          parent.callee.property?.name === "addEventListener"
        ) {
          return true;
        }
      }
      if (fn.type === "FunctionDeclaration" || parent?.type === "ExportDefaultDeclaration") {
        return false;
      }
      return true;
    }
    return false;
  }

  function isSyncNestedFunction(fn, nameOf) {
    const parent = fn.parent;
    if (parent?.type !== "CallExpression") return false;
    if (parent.callee === fn) return true;
    if (parent.arguments[0] !== fn) return false;
    if (nameOf(parent.callee) === "untrack") return true;
    return (
      parent.callee?.type === "MemberExpression" &&
      !parent.callee.computed &&
      SYNC_CALLBACK_METHODS.has(parent.callee.property?.name)
    );
  }

  function walkIdentifiers(root, visit, nameOf, topFn) {
    if (!root || typeof root !== "object") return;
    if (root !== topFn && isFunction(root) && !isSyncNestedFunction(root, nameOf)) return;
    if (root.type === "Identifier") {
      visit(root);
      return;
    }
    for (const [key, value] of Object.entries(root)) {
      if (key === "parent" || key === "range" || key === "loc" || !value) continue;
      if (key === "property" && root.type === "MemberExpression" && !root.computed) continue;
      if (key === "key" && root.type === "Property" && !root.computed) continue;
      if (
        key === "id" &&
        (root.type === "VariableDeclarator" || root.type === "FunctionDeclaration")
      ) {
        continue;
      }
      if (key === "params" && isFunction(root)) continue;
      if (key === "typeAnnotation" || key === "returnType" || key === "typeParameters") continue;
      if (Array.isArray(value)) {
        for (const item of value) walkIdentifiers(item, visit, nameOf, topFn);
      } else if (typeof value === "object" && typeof value.type === "string") {
        walkIdentifiers(value, visit, nameOf, topFn);
      }
    }
  }

  function hasCallExpression(root) {
    if (!root || typeof root !== "object") return false;
    if (root.type === "CallExpression") return true;
    for (const [key, value] of Object.entries(root)) {
      if (key === "parent" || key === "range" || key === "loc" || !value) continue;
      if (Array.isArray(value)) {
        if (value.some(hasCallExpression)) return true;
      } else if (typeof value === "object" && typeof value.type === "string") {
        if (hasCallExpression(value)) return true;
      }
    }
    return false;
  }

  function checkForwardReactiveReads(fn, callNode) {
    const outerFn = enclosingFunction(callNode);
    const callEnd = callNode.range?.[1] ?? callNode.end;
    if (callEnd === undefined) return;
    const reported = new Set();
    walkIdentifiers(
      fn,
      (id) => {
        if (reported.has(id.name)) return;
        const variable = binding(context.sourceCode, id);
        const def = variable?.defs[0];
        if (def?.type !== "Variable") return;
        const defStart = def.node.range?.[0] ?? def.node.start;
        if (defStart === undefined || defStart <= callEnd) return;
        if (enclosingFunction(def.node) !== outerFn) return;
        reported.add(id.name);
        context.report({
          node: id,
          message: `Reactive read captures '${id.name}' before its declaration; declare upstream stores first or cross an effect boundary.`,
        });
      },
      nameOf,
      fn,
    );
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
      if (callee === "createMemo" && isFunction(node.arguments[0])) {
        checkForwardReactiveReads(node.arguments[0], node);
      } else if (
        typeof callee === "string" &&
        /^create[A-Z]/.test(callee) &&
        !NON_STORE_CREATORS.has(callee)
      ) {
        for (const arg of node.arguments) {
          if (arg?.type !== "ObjectExpression") continue;
          for (const entry of arg.properties) {
            if (entry.type !== "Property" || entry.computed) continue;
            const key = entry.key?.name ?? entry.key?.value;
            if (typeof key !== "string" || ACTION_PROP_PREFIX.test(key)) continue;
            if (isFunction(entry.value) && hasCallExpression(entry.value.body)) {
              checkForwardReactiveReads(entry.value, node);
            }
          }
        }
      }
      if (
        components &&
        node.callee?.type === "MemberExpression" &&
        !node.callee.computed &&
        node.callee.object?.type === "Identifier" &&
        node.callee.object.name === "props" &&
        node.callee.property?.type === "Identifier" &&
        node.callee.property.name.endsWith("Ref") &&
        !isInsideDeferredOrHandler(node, nameOf)
      ) {
        context.report({
          node,
          message:
            "Publish ref callbacks inside onSettled or an effect, not synchronously during render.",
        });
      }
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
    ...repoRules,
    ...jsxRules,
    ...hostRules,
    "solid-reactivity": {
      meta: Object.freeze({ type: "problem", schema: [] }),
      create: createGuards,
    },
    "jsx-lists": {
      meta: Object.freeze({ type: "problem", schema: [] }),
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
