import path from "node:path";
import { expressionWrappers, memberName, staticString, unwrapExpr } from "./ast.mjs";
import { ownedRule, rule } from "./oxlint-rule.mjs";

function globalName(expr) {
  if (expr.type === "Identifier") return expr.name;
  if (["window", "self", "globalThis"].includes(expr.object?.name)) return memberName(expr);
  return null;
}

function castRule(check, message) {
  return rule((context) => {
    function inspect(node) {
      if (check(node.expression)) context.report({ node, message });
    }
    return { TSAsExpression: inspect, TSTypeAssertion: inspect };
  });
}

function textRule(pattern, message) {
  return ownedRule((report, context) => ({
    Program(node) {
      const match = pattern.exec(context.sourceCode.text);
      if (match) report(context.sourceCode.getNodeByRangeIndex(match.index) ?? node, message);
    },
  }));
}

function visibilityListeners(report) {
  const message = "Use onVisibilityChange from src/lib/platform/wake.ts for visibilitychange.";
  return {
    CallExpression(node) {
      const callee = unwrapExpr(node.callee);
      if (
        (callee.name ?? memberName(callee)) === "addEventListener" &&
        staticString(node.arguments[0]) === "visibilitychange"
      )
        report(node, message);
    },
    AssignmentExpression(node) {
      if ((node.left.name ?? memberName(node.left)) === "onvisibilitychange") report(node, message);
    },
    VariableDeclarator(node) {
      if (node.id.name === "onvisibilitychange" && node.init) report(node, message);
    },
  };
}

function discarded(input) {
  let node = input;
  while (expressionWrappers.has(node.parent.type)) node = node.parent;
  const parent = node.parent;
  return (
    parent.operator === "void" ||
    parent.type === "ExpressionStatement" ||
    (parent.type === "SequenceExpression" && parent.expressions.at(-1) !== node) ||
    (parent.type === "ArrowFunctionExpression" &&
      parent.body === node &&
      ["CallExpression", "JSXExpressionContainer", "ExpressionStatement"].includes(
        parent.parent.type,
      ))
  );
}

const timers = new Map([
  ["requestAnimationFrame", "cancelAnimationFrame"],
  ["setTimeout", "clearTimeout"],
]);

function componentTimers(context) {
  const starts = [];
  const calls = new Set();
  return {
    CallExpression(node) {
      const name = globalName(node.callee);
      calls.add(name);
      if (timers.has(name)) starts.push([node, timers.get(name)]);
    },
    "Program:exit"() {
      for (const [node, cancel] of starts) {
        if (!calls.has(cancel) || discarded(node))
          context.report({
            node,
            message: `Keep the handle and call ${cancel} on cleanup or use src/lib/platform/clock.ts.`,
          });
      }
    },
  };
}
const EDGE_PATH_LITERAL_RE = /^\/(?:api\/|local-)/i;
const EDGE_HTTP_URL_LITERAL_RE = /^https?:\/\/[^/\s]+\/(?:api\/|local-)/i;
const EDGE_ROUTE_REGEX_RE =
  /(?:^|[^a-z0-9_@])\\?\/(?:api\\?\/|local-)|local-(?:image|video|visual)/i;
const FOCUSABLE_HELPER_NAME_RE =
  /^(?:canTakeFocus|tabbableIn|focusablesIn|isFocusable\w*|focusableCandidate\w*)$/;
const FOCUSABLE_SELECTOR_RE =
  /\bbutton\b[\s\S]*\btextarea\b[\s\S]*\[tabindex|\btextarea\b[\s\S]*\bbutton\b[\s\S]*\[tabindex/;

function edgeRoutes(report) {
  const message = "Use paths and builders from src/lib/platform/edgeContract.ts.";
  function inspect(node) {
    if (
      node.parent.source === node &&
      ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(
        node.parent.type,
      )
    )
      return;
    const text =
      node.type === "TemplateElement" ? (node.value.cooked ?? node.value.raw) : node.value;
    if (
      (typeof text === "string" &&
        (EDGE_PATH_LITERAL_RE.test(text) || EDGE_HTTP_URL_LITERAL_RE.test(text))) ||
      (node.regex && EDGE_ROUTE_REGEX_RE.test(node.regex.pattern))
    )
      report(node, message);
  }
  return { Literal: inspect, TemplateElement: inspect };
}

function allowedComposition(node, kind) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (kind === "input-handler" && parent.type === "JSXAttribute")
      return ["onBeforeInput", "onInput"].includes(parent.name.name);
    if (
      kind === "ime-adapter" &&
      parent.type === "CallExpression" &&
      ["isImeKeyEvent", "isImeComposing"].includes(parent.callee.name) &&
      parent.arguments[0]?.type === "ObjectExpression"
    )
      return parent.arguments[0].properties.some((prop) => prop.key?.name === "keyCode");
  }
  return false;
}

function composition(context) {
  const [kind, expected = 0] = context.options;
  let allowed = 0;
  return {
    MemberExpression(node) {
      if (memberName(node) !== "isComposing") return;
      if (kind && allowedComposition(node, kind)) allowed++;
      else
        context.report({
          node,
          message: "Use isImeKeyEvent or isImeComposing from inputGuards.ts to handle keyCode 229.",
        });
    },
    "Program:exit"(node) {
      if (allowed !== expected)
        context.report({
          node,
          message: `Expected ${expected} ${kind} accesses, found ${allowed}. Remove extra accesses or tighten the override.`,
        });
    },
  };
}

function focusability(context) {
  function inspect(node) {
    const name = node.id?.name;
    const helper =
      node.type === "FunctionDeclaration" ||
      ["ArrowFunctionExpression", "FunctionExpression"].includes(node.init?.type);
    if (
      helper &&
      FOCUSABLE_HELPER_NAME_RE.test(name) &&
      !(name === "isFocusableTarget" && context.options[0] === "handoff")
    )
      context.report({
        node,
        message: "Use canTakeFocus or tabbableIn from overlay.ts instead of copying focus helpers.",
      });
    if (typeof node.init?.value === "string" && FOCUSABLE_SELECTOR_RE.test(node.init.value))
      context.report({
        node,
        message: "Use tabbableIn from overlay.ts instead of duplicating focus selectors.",
      });
  }
  return { FunctionDeclaration: inspect, VariableDeclarator: inspect };
}

function imports(context) {
  const file = context.filename.replaceAll("\\", "/");
  const lib = /(?:^|\/)src\/lib\//.test(file);
  const daemon = /(?:^|\/)src\/lib\/daemon\//.test(file);
  function check(node) {
    const spec = staticString(node.source);
    if (!spec) return;
    const dynamic = node.type === "ImportExpression" || node.type === "TSImportType";
    if (dynamic && !daemon && spec.startsWith("@ren/client/internal/"))
      context.report({ node, message: "Import client helpers and types through src/lib/daemon/." });
    if (!dynamic && /^(?:\.\.\/){1,3}components\//.test(spec)) return;
    if (
      !lib ||
      !spec.startsWith(".") ||
      node.type === "TSImportType" ||
      node.importKind === "type" ||
      node.exportKind === "type" ||
      (node.specifiers?.length &&
        node.specifiers.every((s) => s.importKind === "type" || s.exportKind === "type"))
    )
      return;
    const target = path.posix.join(path.posix.dirname(file), spec.split("?")[0]);
    if (/(?:^|\/)src\/components\//.test(target))
      context.report({ node, message: "Use import type or move UI dependencies out of src/lib/." });
  }
  return {
    ImportDeclaration: check,
    ImportExpression: check,
    TSImportType: check,
    ExportNamedDeclaration: check,
    ExportAllDeclaration: check,
  };
}

export const repoRules = {
  "no-json-cast": castRule(
    (expr) =>
      expr.type === "CallExpression" &&
      memberName(expr.callee) === "parse" &&
      globalName(expr.callee.object) === "JSON",
    "Assign JSON.parse to unknown and narrow the result with a type guard.",
  ),
  "no-double-cast": castRule((expr) => {
    if (!["TSAsExpression", "TSTypeAssertion"].includes(expr.type)) return false;
    let type = expr.typeAnnotation;
    while (type.type === "TSParenthesizedType") type = type.typeAnnotation;
    return type.type === "TSUnknownKeyword";
  }, "Replace the double cast through unknown with a type guard."),
  "no-test-raw": textRule(/\?raw\b/, "Test public behavior without ?raw source imports."),
  "no-test-scan": textRule(
    /\b(?:readFileSync|readdirSync)\b/,
    "Test public behavior and keep filesystem scans in shared contract suites.",
  ),
  "no-reduced-motion-query": textRule(
    /\(prefers-reduced-motion:\s*reduce\)/,
    "Use prefersReducedMotion from src/lib/platform/media.ts.",
  ),
  "no-local-is-record": textRule(
    /\b(?:function\s+isRecord\b|(?:const|let|var)\s+isRecord\s*=)/,
    "Import isRecord from @ren/protocol/ren/records.",
  ),
  "no-online-listener": textRule(
    /\baddEventListener\s*\(\s*(["'`])online\1\s*,|\bononline\s*=(?!=)/,
    "Use onWake from src/lib/platform/wake.ts for online.",
  ),
  "no-visibility-listener": ownedRule(visibilityListeners),
  "component-timers": rule(componentTimers),
  "no-edge-literals": ownedRule(edgeRoutes),
  "no-raw-composition": rule(composition, [
    { enum: ["input-handler", "ime-adapter"] },
    { type: "integer" },
  ]),
  "shared-focusability": rule(focusability, [{ enum: ["handoff"] }]),
  "module-boundaries": rule(imports),
  "no-barrels": rule((context) => {
    function report(node) {
      context.report({
        node,
        message: "Import from the owning module directly. Only named type re-exports are allowed.",
      });
    }
    return {
      ExportAllDeclaration: report,
      ExportNamedDeclaration(node) {
        if (
          node.source &&
          node.exportKind !== "type" &&
          node.specifiers.some((s) => s.exportKind !== "type")
        )
          report(node);
      },
    };
  }),
};
