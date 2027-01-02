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

function eventListeners(eventName, handlerName, message) {
  return (report) => ({
    CallExpression(node) {
      const callee = unwrapExpr(node.callee);
      if (
        (callee.name ?? memberName(callee)) === "addEventListener" &&
        staticString(node.arguments[0]) === eventName
      )
        report(node, message);
    },
    AssignmentExpression(node) {
      if ((node.left.name ?? memberName(node.left)) === handlerName) report(node, message);
    },
    VariableDeclarator(node) {
      if (node.id.name === handlerName && node.init) report(node, message);
    },
  });
}

const REDUCED_MOTION_QUERY_RE = /\(prefers-reduced-motion:\s*reduce\)/;
function reducedMotionQuery(report) {
  const message = "Use prefersReducedMotion from src/lib/platform/media.ts.";
  function inspect(node) {
    const text =
      node.type === "TemplateElement" ? (node.value.cooked ?? node.value.raw) : node.value;
    if (typeof text === "string" && REDUCED_MOTION_QUERY_RE.test(text)) report(node, message);
  }
  return { Literal: inspect, TemplateElement: inspect };
}

function localIsRecord(report) {
  const message = "Import isRecord from @ren/protocol/ren/records.";
  return {
    FunctionDeclaration(node) {
      if (node.id?.name === "isRecord") report(node, message);
    },
    VariableDeclarator(node) {
      if (node.id?.type === "Identifier" && node.id.name === "isRecord") {
        report(node, message);
      }
    },
  };
}

function testRaw(context) {
  const message = "Test public behavior without ?raw source imports.";
  function check(node) {
    const spec = staticString(node.source);
    if (spec && /\?raw\b/.test(spec)) context.report({ node, message });
  }
  return {
    ImportDeclaration: check,
    ImportExpression: check,
    ExportNamedDeclaration: check,
    ExportAllDeclaration: check,
  };
}

const TEST_SCAN_APIS = new Set(["readFileSync", "readdirSync", "globSync"]);
function bindingIdentifierName(node) {
  if (node?.type === "Identifier") return node.name;
  if (node?.type === "AssignmentPattern" && node.left?.type === "Identifier") return node.left.name;
  return null;
}

function testScan(context) {
  const message = "Test public behavior and keep filesystem scans in shared contract suites.";
  const reportedLocals = new Set();
  return {
    ImportSpecifier(node) {
      const source = staticString(node.parent.source);
      if (source !== "node:fs" && source !== "fs") return;
      const imported = node.imported.name ?? node.imported.value;
      if (!TEST_SCAN_APIS.has(imported)) return;
      reportedLocals.add(node.local.name);
      context.report({ node, message });
    },
    Property(node) {
      if (node.parent?.type !== "ObjectPattern") return;
      const key =
        !node.computed && node.key?.type === "Identifier" ? node.key.name : staticString(node.key);
      if (!TEST_SCAN_APIS.has(key)) return;
      const local = bindingIdentifierName(node.value);
      if (local) reportedLocals.add(local);
      context.report({ node, message });
    },
    MemberExpression(node) {
      if (!TEST_SCAN_APIS.has(memberName(node))) return;
      context.report({ node, message });
    },
    CallExpression(node) {
      const callee = unwrapExpr(node.callee);
      if (callee.type !== "Identifier") return;
      if (reportedLocals.has(callee.name) || !TEST_SCAN_APIS.has(callee.name)) return;
      context.report({ node, message });
    },
  };
}

function definiteAssignment(context) {
  const message =
    "Initialize explicitly or use an optional type instead of a definite-assignment assertion.";
  function inspect(node) {
    if (node.definite) context.report({ node, message });
  }
  return {
    VariableDeclarator: inspect,
    PropertyDefinition: inspect,
  };
}

function rawResizeObserver(report) {
  const message =
    "Use observeSize from src/lib/motion/observeSize.ts instead of new ResizeObserver.";
  return {
    NewExpression(node) {
      if (globalName(unwrapExpr(node.callee)) === "ResizeObserver") report(node, message);
    },
  };
}

const ROOT_DOC_PROPS = new Set(["documentElement", "body"]);
const ROOT_STYLE_WRITE_METHODS = new Set(["setProperty", "removeProperty"]);

function unwrapChain(node) {
  let cur = unwrapExpr(node);
  while (cur?.type === "ChainExpression") cur = unwrapExpr(cur.expression);
  return cur;
}

function isGlobalDocument(node) {
  const expr = unwrapChain(node);
  return expr != null && globalName(expr) === "document";
}

function isRootElementExpr(node, rootEls) {
  const expr = unwrapChain(node);
  if (!expr) return false;
  if (expr.type === "Identifier") return rootEls.has(expr.name);
  if (expr.type === "MemberExpression") {
    return isGlobalDocument(expr.object) && ROOT_DOC_PROPS.has(memberName(expr));
  }
  return false;
}

function isRootStyleExpr(node, rootEls, rootStyles) {
  const expr = unwrapChain(node);
  if (!expr) return false;
  if (expr.type === "Identifier") return rootStyles.has(expr.name);
  if (expr.type === "MemberExpression") {
    return memberName(expr) === "style" && isRootElementExpr(expr.object, rootEls);
  }
  return false;
}

function noRootStyleWrite(report) {
  const message =
    "Do not write inline styles on document.documentElement or document.body outside src/lib/platform/viewport.ts; scope custom properties to consumer containers.";
  const rootEls = new Set();
  const rootStyles = new Set();
  return {
    VariableDeclarator(node) {
      if (!node.init) return;
      if (node.id?.type === "Identifier") {
        if (isRootElementExpr(node.init, rootEls)) rootEls.add(node.id.name);
        else if (isRootStyleExpr(node.init, rootEls, rootStyles)) rootStyles.add(node.id.name);
        return;
      }
      if (node.id?.type === "ObjectPattern") {
        const initIsDoc = isGlobalDocument(node.init);
        const initIsRootEl = isRootElementExpr(node.init, rootEls);
        for (const prop of node.id.properties) {
          if (prop.type !== "Property") continue;
          const key =
            !prop.computed && prop.key?.type === "Identifier"
              ? prop.key.name
              : staticString(prop.key);
          const local = bindingIdentifierName(prop.value);
          if (!local) continue;
          if (initIsDoc && ROOT_DOC_PROPS.has(key)) rootEls.add(local);
          else if (initIsRootEl && key === "style") rootStyles.add(local);
        }
      }
    },
    CallExpression(node) {
      const callee = unwrapChain(node.callee);
      if (callee?.type !== "MemberExpression") return;
      if (!ROOT_STYLE_WRITE_METHODS.has(memberName(callee))) return;
      if (isRootStyleExpr(callee.object, rootEls, rootStyles)) report(node, message);
    },
    AssignmentExpression(node) {
      const left = unwrapChain(node.left);
      if (left?.type !== "MemberExpression") return;
      if (isRootStyleExpr(left.object, rootEls, rootStyles)) report(node, message);
    },
  };
}

function componentEffect(context) {
  const message =
    "Do not call raw createEffect in feature components; use audited primitives in src/lib/interaction/reactive.ts, src/lib/settings/hostResource.ts, or a controller in src/lib/.";
  const effectAliases = new Set(["createEffect"]);
  const solidNamespaces = new Set();
  return {
    ImportDeclaration(node) {
      if (node.importKind === "type" || staticString(node.source) !== "solid-js") return;
      for (const spec of node.specifiers) {
        if (spec.importKind === "type") continue;
        if (
          spec.type === "ImportSpecifier" &&
          (spec.imported.name ?? spec.imported.value) === "createEffect"
        ) {
          effectAliases.add(spec.local.name);
        } else if (spec.type === "ImportNamespaceSpecifier") {
          solidNamespaces.add(spec.local.name);
        }
      }
    },
    CallExpression(node) {
      const callee = unwrapExpr(node.callee);
      if (callee.type === "Identifier" && effectAliases.has(callee.name)) {
        context.report({ node, message });
        return;
      }
      if (
        callee.type === "MemberExpression" &&
        memberName(callee) === "createEffect" &&
        unwrapExpr(callee.object)?.type === "Identifier" &&
        solidNamespaces.has(unwrapExpr(callee.object).name)
      ) {
        context.report({ node, message });
      }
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

function noLabelSelector(context) {
  return {
    CallExpression(node) {
      if (
        !["closest", "matches", "querySelector", "querySelectorAll"].includes(
          memberName(node.callee),
        )
      )
        return;
      const selector = staticString(node.arguments[0]);
      if (selector && /\[\s*aria-label\s*[*^$~|]?=\s*["']?[a-z]/i.test(selector))
        context.report({
          node,
          message: "Use a structural selector instead of matching a translated aria-label.",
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

const HOT_HANDLER_EVENTS = new Set(["pointerover", "pointermove", "touchmove", "wheel", "scroll"]);
const HOT_HANDLER_JSX_ATTRS = new Set([
  "onPointerOver",
  "onPointerMove",
  "onTouchMove",
  "onWheel",
  "onScroll",
]);
const HOT_LAYOUT_CALLS = new Set(["isElementOverflowing", "getComputedStyle"]);
const HOT_LAYOUT_METHODS = new Set([
  "getBoundingClientRect",
  "getClientRects",
  "isElementOverflowing",
  "getComputedStyle",
]);
const HOT_LAYOUT_PROPS = new Set([
  "offsetWidth",
  "offsetHeight",
  "scrollWidth",
  "scrollHeight",
  "clientWidth",
  "clientHeight",
]);
const DEFERRED_CALLBACK_SCHEDULERS = new Set([
  "requestAnimationFrame",
  "setTimeout",
  "queueMicrotask",
]);
const SYNC_ARRAY_CALLBACK_METHODS = new Set([
  "forEach",
  "map",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "flatMap",
  "reduce",
]);

function isFnNode(node) {
  return (
    node != null &&
    (node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionExpression" ||
      node.type === "FunctionDeclaration")
  );
}

function noHotHandlerLayoutRead(report) {
  const message =
    "Avoid synchronous layout reads inside hot pointerover/pointermove/touchmove/wheel/scroll handlers; defer to requestAnimationFrame, an open timer, or ResizeObserver borderBoxSize.";
  const localFns = new Map();
  const hotHandlers = [];

  const addLocalFn = (name, fn) => {
    const existing = localFns.get(name);
    if (existing) existing.push(fn);
    else localFns.set(name, [fn]);
  };

  const isDeferredSchedulerCall = (callNode) => {
    const callee = unwrapChain(callNode.callee);
    if (!callee) return false;
    const name = globalName(callee);
    if (name && DEFERRED_CALLBACK_SCHEDULERS.has(name)) return true;
    return false;
  };

  const inspectHandlerNode = (raw, visited, reported) => {
    const node = unwrapChain(raw);
    if (!node || visited.has(node)) return;
    if (node.type === "Identifier") {
      visited.add(node);
      for (const target of localFns.get(node.name) ?? []) {
        inspectHandlerNode(target, visited, reported);
      }
      return;
    }
    if (!isFnNode(node) || !node.body) return;
    visited.add(node);

    const scan = (current) => {
      if (!current || typeof current !== "object") return;
      if (current !== node.body && isFnNode(current)) return;

      if (current.type === "CallExpression") {
        const callee = unwrapChain(current.callee);
        if (callee) {
          if (callee.type === "Identifier" && HOT_LAYOUT_CALLS.has(callee.name)) {
            if (!reported.has(current)) {
              reported.add(current);
              report(current, message);
            }
          } else if (
            callee.type === "MemberExpression" &&
            HOT_LAYOUT_METHODS.has(memberName(callee))
          ) {
            if (!reported.has(current)) {
              reported.add(current);
              report(current, message);
            }
          } else if (callee.type === "Identifier" && localFns.has(callee.name)) {
            for (const target of localFns.get(callee.name)) {
              inspectHandlerNode(target, visited, reported);
            }
          }
        }
        if (isDeferredSchedulerCall(current)) return;
        const isSyncArrayCall =
          callee?.type === "MemberExpression" &&
          SYNC_ARRAY_CALLBACK_METHODS.has(memberName(callee));
        scan(current.callee);
        for (const arg of current.arguments ?? []) {
          const unwrapped = unwrapChain(arg);
          if (isSyncArrayCall && isFnNode(unwrapped)) {
            inspectHandlerNode(unwrapped, visited, reported);
          } else {
            scan(arg);
          }
        }
        return;
      }

      if (current.type === "MemberExpression") {
        const prop = memberName(current);
        if (prop && HOT_LAYOUT_PROPS.has(prop) && !reported.has(current)) {
          reported.add(current);
          report(current, message);
        }
      }

      if (current.type === "ObjectPattern") {
        for (const prop of current.properties ?? []) {
          if (prop?.type !== "Property") continue;
          const key =
            !prop.computed && prop.key?.type === "Identifier"
              ? prop.key.name
              : staticString(prop.key);
          if (key && HOT_LAYOUT_PROPS.has(key) && !reported.has(prop)) {
            reported.add(prop);
            report(prop, message);
          }
        }
      }

      for (const [key, value] of Object.entries(current)) {
        if (key === "parent" || key === "loc" || key === "range") continue;
        if (Array.isArray(value)) {
          for (const item of value) {
            if (item && typeof item.type === "string") scan(item);
          }
        } else if (value && typeof value.type === "string") {
          scan(value);
        }
      }
    };

    scan(node.body);
  };

  return {
    FunctionDeclaration(node) {
      if (node.id?.name) addLocalFn(node.id.name, node);
    },
    VariableDeclarator(node) {
      if (node.id?.type === "Identifier" && node.init) {
        const init = unwrapChain(node.init);
        if (isFnNode(init)) addLocalFn(node.id.name, init);
      }
    },
    CallExpression(node) {
      const callee = unwrapChain(node.callee);
      if (
        callee &&
        (callee.name ?? memberName(callee)) === "addEventListener" &&
        HOT_HANDLER_EVENTS.has(staticString(node.arguments?.[0])) &&
        node.arguments?.[1]
      ) {
        hotHandlers.push(node.arguments[1]);
      }
    },
    JSXAttribute(node) {
      const name = node.name?.type === "JSXIdentifier" ? node.name.name : null;
      if (
        name &&
        HOT_HANDLER_JSX_ATTRS.has(name) &&
        node.value?.type === "JSXExpressionContainer" &&
        node.value.expression
      ) {
        hotHandlers.push(node.value.expression);
      }
    },
    "Program:exit"() {
      const reported = new Set();
      for (const handler of hotHandlers) {
        inspectHandlerNode(handler, new Set(), reported);
      }
    },
  };
}

export const repoRules = {
  "no-label-selector": rule(noLabelSelector),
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
  "no-test-raw": rule(testRaw),
  "no-test-scan": rule(testScan),
  "no-reduced-motion-query": ownedRule(reducedMotionQuery),
  "no-local-is-record": ownedRule(localIsRecord),
  "no-online-listener": ownedRule(
    eventListeners("online", "ononline", "Use onWake from src/lib/platform/wake.ts for online."),
  ),
  "no-visibility-listener": ownedRule(
    eventListeners(
      "visibilitychange",
      "onvisibilitychange",
      "Use onVisibilityChange from src/lib/platform/wake.ts for visibilitychange.",
    ),
  ),
  "no-definite-assignment": rule(definiteAssignment),
  "no-raw-resize-observer": ownedRule(rawResizeObserver),
  "no-root-style-write": ownedRule(noRootStyleWrite),
  "no-hot-handler-layout-read": ownedRule(noHotHandlerLayoutRead),
  "no-component-effect": rule(componentEffect),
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
