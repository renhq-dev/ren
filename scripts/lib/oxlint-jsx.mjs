import fs from "node:fs";
import path from "node:path";
import { binding, memberName, parseModule, staticString, unwrapExpr, walk } from "./ast.mjs";
import {
  ariaHidden,
  attrStringBranches,
  attrValue,
  disabled,
  exprSource,
  jsxAttributes,
  nullish,
  stringBranches,
  stringLiteral,
} from "./jsx.mjs";
import { ownedRule, rule } from "./oxlint-rule.mjs";
import { staticTooltip } from "./oxlint-tooltip.mjs";

const ALLOWED_STROKE_WIDTHS = new Set([0, 1.75, 1.85, 2]);
const CONTROL_FLOW_TAGS = new Set(["Show", "For", "Keyed", "Switch", "Match", "Index"]);
const LAZY_BOUNDARY_WRAPPERS = new Set([
  ...CONTROL_FLOW_TAGS,
  "Errored",
  "Loading",
  "Portal",
  "Suspense",
]);

const ROVING_WIDGET_ROLES = new Set([
  "menu",
  "menubar",
  "listbox",
  "toolbar",
  "radiogroup",
  "tablist",
  "tree",
]);

const POPOVER_LISTBOX_NON_OPTION_TAGS = new Set([
  "InlineEmpty",
  "InlineLoading",
  "ErrorBanner",
  "SearchField",
  "Tabs",
  "MessagePane",
  "LoadingPane",
  "Callout",
]);

const LIVE_COMPONENTS = new Set(["Shimmer", "FloatingNotice"]);
const ALERT_DISALLOWED_ANCESTOR_ROLES = new Set(["option", "menu", "listbox"]);
const DIALOG_BOUNDARY_ROLES = new Set(["dialog", "alertdialog"]);
const LISTBOX_ONLY_ROLES = new Set(["listbox"]);
const LISTBOX_GROUP_STOP_ROLES = new Set(["dialog", "alertdialog", "option"]);
const ALLOWED_LISTBOX_GROUP_CHILD_ROLES = new Set(["option", "presentation", "none"]);

function* parents(node) {
  for (let parent = node.parent.parent; parent; parent = parent.parent) {
    if (parent.type === "JSXElement" && !CONTROL_FLOW_TAGS.has(parent.openingElement.name.name))
      yield parent.openingElement;
  }
}

function roles(node) {
  return node.name.name === "MenuPopover"
    ? ["menu"]
    : attrStringBranches(jsxAttributes(node).get("role")).literals;
}

function enclosingRole(node, targets, boundaries) {
  for (const parent of parents(node)) {
    const values = roles(parent);
    const match = values.find((role) => targets.has(role));
    if (match) return match;
    if (values.some((role) => boundaries.has(role))) break;
  }
  return null;
}

function rawAttribute(attr, code) {
  if (attr?.value?.type === "Literal") return JSON.stringify(attr.value.value);
  if (attr?.value?.expression) return exprSource(code, attr.value.expression);
  return null;
}

function accessible(attr, when, code) {
  let expr = attrValue(attr);
  if (!expr) return false;
  if (
    when?.value?.expression &&
    expr.type === "ConditionalExpression" &&
    nullish(expr.alternate) &&
    exprSource(code, expr.test) === exprSource(code, when.value.expression)
  )
    expr = expr.consequent;
  const { literals, dynamic, hasEmptyBranch } = stringBranches(expr);
  return !hasEmptyBranch && (dynamic || literals.length > 0);
}

function listboxContent(context) {
  return {
    JSXOpeningElement(node) {
      const tag = node.name.name;
      if (!tag) return;
      const attrs = jsxAttributes(node);
      const own = attrStringBranches(attrs.get("role"));
      if (tag === "ErrorBanner" || own.literals.includes("alert")) {
        const ancestor = enclosingRole(
          node,
          ALERT_DISALLOWED_ANCESTOR_ROLES,
          DIALOG_BOUNDARY_ROLES,
        );
        if (ancestor)
          context.report({ node, message: `Place <${tag}> outside role="${ancestor}".` });
      }
      if (tag === "div") {
        const [parent] = parents(node);
        if (
          !parent ||
          !roles(parent).includes("group") ||
          !enclosingRole(parent, LISTBOX_ONLY_ROLES, LISTBOX_GROUP_STOP_ROLES)
        )
          return;
        if (
          ariaHidden(attrs.get("aria-hidden")) ||
          (!own.dynamic &&
            !own.hasEmptyBranch &&
            own.literals.length &&
            own.literals.every((role) => ALLOWED_LISTBOX_GROUP_CHILD_ROLES.has(role)))
        )
          return;
        const code = context.sourceCode.text;
        const label = rawAttribute(jsxAttributes(parent).get("aria-labelledby"), code);
        if (label && label === rawAttribute(attrs.get("id"), code)) return;
        context.report({
          node,
          message:
            "Keep only options, presentation, hidden children or the labelled heading inside a listbox group.",
        });
      }
      if (tag === "Popover" && own.literals.includes("listbox")) {
        let chrome = false;
        walk(node.parent, (child) => {
          if (
            child === node ||
            child.type !== "JSXOpeningElement" ||
            CONTROL_FLOW_TAGS.has(child.name.name)
          )
            return true;
          if (
            POPOVER_LISTBOX_NON_OPTION_TAGS.has(child.name.name) ||
            attrStringBranches(jsxAttributes(child).get("role")).literals.some(
              (r) => r === "status" || r === "alert",
            )
          )
            chrome = true;
          return !chrome;
        });
        if (chrome)
          context.report({
            node,
            message: "Move the listbox role to the inner option list, outside of popover chrome.",
          });
      }
    },
  };
}

function dynamicRole(node, composite) {
  const expr = jsxAttributes(node).get("role")?.value?.expression;
  if (!expr || expr.type === "Literal") return false;
  const { literals, dynamic } = stringBranches(expr);
  return !composite || dynamic || literals.some((role) => ROVING_WIDGET_ROLES.has(role));
}

function rovingRef(context) {
  return {
    JSXOpeningElement(node) {
      const ref = jsxAttributes(node).get("ref")?.value?.expression;
      if (!ref) return;
      const [parent] = parents(node);
      if (!dynamicRole(node, false) && !(parent && dynamicRole(parent, true))) return;
      let roving = false;
      walk(ref, (child) => {
        if (child.type === "CallExpression" && child.callee.name === "attachRovingTabIndex")
          roving = true;
      });
      if (roving)
        context.report({
          node,
          message:
            "Use a reactive createEffect with cleanup for attachRovingTabIndex when the role can change.",
        });
    },
  };
}

function hiddenLive(context) {
  return {
    JSXOpeningElement(node) {
      const attrs = jsxAttributes(node);
      const live = attrStringBranches(attrs.get("aria-live"));
      if (
        node.name.name !== "BusyLabel" &&
        !attrStringBranches(attrs.get("role")).literals.includes("status") &&
        !live.dynamic &&
        !live.literals.some((value) => value && value !== "off")
      )
        return;
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (
          parent.type === "JSXElement" &&
          ariaHidden(jsxAttributes(parent.openingElement).get("aria-hidden"))
        ) {
          context.report({
            node,
            message: "Move the live region outside the aria-hidden subtree.",
          });
          return;
        }
      }
    },
  };
}

function numeric(attr) {
  const value = attrValue(attr);
  if (attr?.value?.type === "Literal") {
    const parsed = Number(value.value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value?.type === "Literal" && typeof value.value === "number") return value.value;
  if (value?.operator === "-" && typeof value.argument?.value === "number")
    return -value.argument.value;
  return null;
}

function strokeBranches(expr) {
  if (expr?.type === "ConditionalExpression")
    return [...strokeBranches(expr.consequent), ...strokeBranches(expr.alternate)];
  return expr?.type === "Literal" && typeof expr.value === "number" ? [expr.value] : [];
}

export function lucideImports(program) {
  const icons = new Map();
  for (const imp of program.body) {
    if (
      imp.type !== "ImportDeclaration" ||
      imp.importKind === "type" ||
      !imp.source.value.startsWith("@lucide/solid")
    )
      continue;
    for (const spec of imp.specifiers)
      if (spec.importKind !== "type") icons.set(spec.local.name, imp.source.value);
  }
  return icons;
}

function expectedStrokeWidths(size) {
  if (size === null) return null;
  if (size <= 12 || size === 17) return [2];
  if (size >= 13 && size <= 16) return [1.85];
  if (size === 18) return [1.85, 2];
  if (size === 20) return [1.75, 2];
  return null;
}

function lucide(context) {
  const icons = lucideImports(context.sourceCode.ast);
  return {
    JSXOpeningElement(node) {
      const source = icons.get(node.name.name);
      if (!source) return;
      const attrs = jsxAttributes(node);
      const attr = attrs.get("strokeWidth");
      const size = numeric(attrs.get("size"));
      const width = numeric(attr);
      const check = source.endsWith("/check") || node.name.name === "Check";
      if (!attr) {
        if (check) {
          context.report({ node, message: "Use strokeWidth={2} on Check." });
          return;
        }
        const expected = expectedStrokeWidths(size);
        context.report({
          node,
          message: expected
            ? `Use strokeWidth ${expected.join(" or ")} at ${size}px.`
            : "Use a Lucide strokeWidth of 1.75, 1.85, 2 or 0 for filled icons.",
        });
        return;
      }
      for (const value of width === null ? strokeBranches(attrValue(attr)) : [width]) {
        if (!ALLOWED_STROKE_WIDTHS.has(value) || (check && value !== 2))
          context.report({
            node,
            message: check
              ? "Use strokeWidth={2} on Check."
              : "Use a Lucide strokeWidth of 1.75, 1.85, 2 or 0 for filled icons.",
          });
      }
      if (
        check ||
        size === null ||
        !ALLOWED_STROKE_WIDTHS.has(width) ||
        (width === 0 && stringLiteral(attrs.get("fill")) === "currentColor")
      )
        return;
      const expected = expectedStrokeWidths(size);
      if (expected && !expected.includes(width))
        context.report({ node, message: `Use strokeWidth ${expected.join(" or ")} at ${size}px.` });
    },
  };
}

export function importAliases(program) {
  const aliases = new Map();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const spec of statement.specifiers)
      if (spec.type === "ImportSpecifier")
        aliases.set(spec.local.name, spec.imported.name ?? spec.imported.value);
  }
  return aliases;
}

function tagName(node, aliases) {
  return aliases.get(node.name.name) ?? node.name.name ?? node.name.property?.name;
}

export function keyedRemount(node, aliases, code) {
  const tag = tagName(node, aliases);
  if (tag !== "Show" && tag !== "Match") return null;
  const attrs = jsxAttributes(node);
  if (disabled(attrs.get("keyed"))) return null;
  return `${tag} ${rawAttribute(attrs.get("when"), code)}`;
}

function motion(context) {
  const aliases = importAliases(context.sourceCode.ast);
  return {
    JSXOpeningElement(node) {
      const attrs = jsxAttributes(node);
      if (attrs.has("data-arrive")) {
        for (const event of ["onAnimationEnd", "onAnimationCancel"]) {
          const handler = attrs.get(event);
          if (handler?.value?.type !== "JSXExpressionContainer" || disabled(handler))
            context.report({
              node,
              message: `Settle data-arrive on the arriving element with ${event}.`,
            });
        }
      }
      const tag = tagName(node, aliases);
      if (
        !LIVE_COMPONENTS.has(tag) &&
        !(
          tag === "StatusDot" && attrStringBranches(attrs.get("pulse")).literals.includes("live")
        ) &&
        !attrs.has("aria-live") &&
        !attrStringBranches(attrs.get("role")).literals.includes("status")
      )
        return;
      for (let parent = node.parent.parent; parent; parent = parent.parent) {
        if (parent.type !== "JSXElement") continue;
        if (keyedRemount(parent.openingElement, aliases, context.sourceCode.text))
          context.report({
            node,
            message: "Keep live children mounted outside keyed Show or Match resets.",
          });
        break;
      }
    },
  };
}

function collapseToggle(context) {
  return {
    JSXOpeningElement(node) {
      if (
        node.name.name !== "Show" ||
        !node.parent.children.some((child) => child.openingElement?.name.name === "CollapseToggle")
      )
        return;
      const when = jsxAttributes(node).get("when")?.value?.expression;
      if (!when) return;
      walk(when, (expr) => {
        if (
          expr.type !== "BinaryExpression" ||
          expr.operator !== ">" ||
          unwrapExpr(expr.right).value !== 0
        )
          return;
        if (
          /(?:\.length|[\w$]*Count\s*\(\s*\))$/.test(
            context.sourceCode.getText(unwrapExpr(expr.left)),
          )
        )
          context.report({
            node: expr,
            message: "Use shouldCollapseList to hide at least two items.",
          });
      });
    },
  };
}

function opening(check) {
  return rule((context) => ({
    JSXOpeningElement(node) {
      const message = check(node.name.name, jsxAttributes(node), node, context);
      if (message) context.report({ node, message });
    },
  }));
}

const lazyModuleExportsCache = new Map();

function resolveLocalModule(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.mjs`]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function exportedLazyBindings(filePath) {
  if (lazyModuleExportsCache.has(filePath)) return lazyModuleExportsCache.get(filePath);
  const lazyExports = new Set();
  try {
    const code = fs.readFileSync(filePath, "utf8");
    const { program } = parseModule(filePath, code);
    const lazyAliases = new Set(["lazy"]);
    const solidNamespaces = new Set();
    const localLazy = new Set();
    for (const statement of program.body) {
      if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
      if (staticString(statement.source) !== "solid-js") continue;
      for (const spec of statement.specifiers) {
        if (spec.importKind === "type") continue;
        if (
          spec.type === "ImportSpecifier" &&
          (spec.imported.name ?? spec.imported.value) === "lazy"
        ) {
          lazyAliases.add(spec.local.name);
        } else if (spec.type === "ImportNamespaceSpecifier") {
          solidNamespaces.add(spec.local.name);
        }
      }
    }
    const isLazy = (expr) => {
      const unwrapped = unwrapExpr(expr);
      if (unwrapped?.type !== "CallExpression") return false;
      const callee = unwrapExpr(unwrapped.callee);
      if (callee?.type === "Identifier") return lazyAliases.has(callee.name);
      return (
        callee?.type === "MemberExpression" &&
        memberName(callee) === "lazy" &&
        unwrapExpr(callee.object)?.type === "Identifier" &&
        solidNamespaces.has(unwrapExpr(callee.object).name)
      );
    };
    const recordDecl = (decl, exported) => {
      if (decl?.type !== "VariableDeclaration") return;
      for (const d of decl.declarations) {
        if (d.id?.type !== "Identifier") continue;
        if (isLazy(d.init)) {
          localLazy.add(d.id.name);
          if (exported) lazyExports.add(d.id.name);
        }
      }
    };
    for (const statement of program.body) {
      if (statement.type === "VariableDeclaration") {
        recordDecl(statement, false);
      } else if (statement.type === "ExportNamedDeclaration") {
        recordDecl(statement.declaration, true);
        for (const spec of statement.specifiers ?? []) {
          if (spec.exportKind === "type") continue;
          if (localLazy.has(spec.local.name)) {
            lazyExports.add(spec.exported.name ?? spec.exported.value);
          }
        }
      } else if (statement.type === "ExportDefaultDeclaration") {
        const decl = unwrapExpr(statement.declaration);
        if (isLazy(decl) || (decl?.type === "Identifier" && localLazy.has(decl.name))) {
          lazyExports.add("default");
        }
      }
    }
  } catch {
    lazyModuleExportsCache.set(filePath, lazyExports);
    return lazyExports;
  }
  lazyModuleExportsCache.set(filePath, lazyExports);
  return lazyExports;
}

function lazyBoundaryRequiresLazy(context) {
  const lazyAliases = new Set(["lazy"]);
  const solidNamespaces = new Set();
  const lazyBoundaryNames = new Set(["LazyBoundary"]);
  const ast = context.sourceCode.ast;
  for (const statement of ast.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    const source = staticString(statement.source);
    for (const spec of statement.specifiers) {
      if (spec.importKind === "type") continue;
      if (source === "solid-js") {
        if (
          spec.type === "ImportSpecifier" &&
          (spec.imported.name ?? spec.imported.value) === "lazy"
        ) {
          lazyAliases.add(spec.local.name);
        } else if (spec.type === "ImportNamespaceSpecifier") {
          solidNamespaces.add(spec.local.name);
        }
      }
      if (
        spec.type === "ImportSpecifier" &&
        (spec.imported.name ?? spec.imported.value) === "LazyBoundary"
      ) {
        lazyBoundaryNames.add(spec.local.name);
      }
    }
  }

  function isLazyCall(expr) {
    const unwrapped = unwrapExpr(expr);
    if (unwrapped?.type !== "CallExpression") return false;
    const callee = unwrapExpr(unwrapped.callee);
    if (callee?.type === "Identifier") return lazyAliases.has(callee.name);
    return (
      callee?.type === "MemberExpression" &&
      memberName(callee) === "lazy" &&
      unwrapExpr(callee.object)?.type === "Identifier" &&
      solidNamespaces.has(unwrapExpr(callee.object).name)
    );
  }

  function classifyBinding(idNode, seen = new Set()) {
    const variable = binding(context.sourceCode, idNode);
    if (!variable || seen.has(variable)) return "unknown";
    seen.add(variable);
    const def = variable.defs[0];
    if (!def) return "unknown";
    if (def.type === "ImportBinding") {
      const imported =
        def.node.type === "ImportSpecifier"
          ? (def.node.imported.name ?? def.node.imported.value)
          : def.node.type === "ImportDefaultSpecifier"
            ? "default"
            : def.node.local?.name;
      if (LAZY_BOUNDARY_WRAPPERS.has(imported)) return "wrapper";
      const source = staticString(def.parent?.source);
      const target =
        source && context.filename ? resolveLocalModule(context.filename, source) : null;
      if (target && imported && exportedLazyBindings(target).has(imported)) return "lazy";
      return "static-import";
    }
    if (def.type === "Variable") {
      const init = unwrapExpr(def.node.init);
      if (isLazyCall(init)) return "lazy";
      if (init?.type === "Identifier") return classifyBinding(init, seen);
      return "dynamic";
    }
    return "dynamic";
  }

  function inspectExpr(expr) {
    const unwrapped = unwrapExpr(expr);
    if (!unwrapped) return;
    if (unwrapped.type === "JSXElement" || unwrapped.type === "JSXFragment") {
      inspectNode(unwrapped);
      return;
    }
    if (unwrapped.type === "ConditionalExpression") {
      inspectExpr(unwrapped.consequent);
      inspectExpr(unwrapped.alternate);
      return;
    }
    if (unwrapped.type === "LogicalExpression") {
      inspectExpr(unwrapped.left);
      inspectExpr(unwrapped.right);
      return;
    }
    if (unwrapped.type === "ArrowFunctionExpression" || unwrapped.type === "FunctionExpression") {
      if (unwrapped.body?.type === "BlockStatement") {
        walk(unwrapped.body, (inner) => {
          if (
            inner !== unwrapped.body &&
            (inner.type === "ArrowFunctionExpression" ||
              inner.type === "FunctionExpression" ||
              inner.type === "FunctionDeclaration")
          ) {
            return false;
          }
          if (inner.type === "ReturnStatement") {
            inspectExpr(inner.argument);
            return false;
          }
          return true;
        });
      } else {
        inspectExpr(unwrapped.body);
      }
    }
  }

  function inspectNode(node) {
    if (!node) return;
    if (node.type === "JSXFragment") {
      for (const child of node.children) inspectNode(child);
      return;
    }
    if (node.type === "JSXExpressionContainer") {
      inspectExpr(node.expression);
      return;
    }
    if (node.type !== "JSXElement") return;
    const nameNode = node.openingElement.name;
    if (nameNode.type === "JSXIdentifier") {
      const tag = nameNode.name;
      if (/^[a-z]/.test(tag)) {
        for (const child of node.children) inspectNode(child);
        return;
      }
      if (lazyBoundaryNames.has(tag)) return;
      if (LAZY_BOUNDARY_WRAPPERS.has(tag)) {
        for (const child of node.children) inspectNode(child);
        return;
      }
      const kind = classifyBinding(nameNode);
      if (kind === "wrapper") {
        for (const child of node.children) inspectNode(child);
        return;
      }
      if (kind === "static-import") {
        context.report({
          node: node.openingElement,
          message: `<${tag}> inside <LazyBoundary> is statically imported; load it with lazy(() => import(...)) or remove <LazyBoundary>.`,
        });
      }
      return;
    }
    if (nameNode.type === "JSXMemberExpression") {
      let root = nameNode;
      while (root.type === "JSXMemberExpression") root = root.object;
      if (root.type === "JSXIdentifier" && classifyBinding(root) === "static-import") {
        context.report({
          node: node.openingElement,
          message: `<${context.sourceCode.getText(nameNode)}> inside <LazyBoundary> is statically imported; load it with lazy(() => import(...)) or remove <LazyBoundary>.`,
        });
      }
    }
  }

  return {
    JSXElement(node) {
      const nameNode = node.openingElement.name;
      if (nameNode.type !== "JSXIdentifier" || !lazyBoundaryNames.has(nameNode.name)) return;
      for (const child of node.children) inspectNode(child);
    },
  };
}

const FORWARDING_TITLE_TAGS = new Set(["Button", "BaseButton", "SectionAction", "StopButton"]);

export const jsxRules = {
  "static-tooltip": staticTooltip,
  "no-native-title": opening(
    (tag, attrs) =>
      tag &&
      ((/^[a-z]/.test(tag) && tag !== "iframe") || FORWARDING_TITLE_TAGS.has(tag)) &&
      attrs.has("title") &&
      "Use data-tooltip instead of native title.",
  ),
  "no-disabled-tooltip": opening(
    (tag, attrs) =>
      tag === "button" &&
      attrs.has("disabled") &&
      attrs.has("data-tooltip") &&
      "Use Button or BaseButton so the disabled tooltip stays reachable.",
  ),
  "no-raw-kbd": opening((tag) => tag === "kbd" && "Use Kbd or ShortcutHint instead of raw <kbd>."),
  "lucide-stroke": rule(lucide),
  "armed-button": ownedRule((report) => ({
    JSXOpeningElement(node) {
      if (!["Button", "BaseButton"].includes(node.name.name)) return;
      const attrs = jsxAttributes(node);
      if (attrs.has("data-arm") && stringLiteral(attrs.get("role")) !== "menuitem")
        report(node, "Use ArmedButton or CompactArmedButton instead of data-arm.");
    },
  })),
  "instant-menu": opening(
    (tag, attrs) =>
      tag === "Popover" &&
      stringLiteral(attrs.get("role")) === "menu" &&
      disabled(attrs.get("instantOpen")) &&
      "Add instantOpen to menu popovers.",
  ),
  "menu-label": opening((tag, attrs, node, context) => {
    if (!["Popover", "MenuPopover", "div"].includes(tag) || !roles(node).includes("menu"))
      return null;
    const when = tag === "div" ? null : attrs.get("when");
    if (
      !["aria-label", "aria-labelledby"].some((name) =>
        accessible(attrs.get(name), when, context.sourceCode.text),
      )
    )
      return "Give this menu a non-empty aria-label or aria-labelledby.";
    return null;
  }),
  "no-textarea-combobox": opening(
    (tag, attrs) =>
      tag === "textarea" &&
      attrStringBranches(attrs.get("role")).literals.includes("combobox") &&
      "Keep the native textarea role and announce suggestions politely.",
  ),
  "visible-live-region": rule(hiddenLive),
  "listbox-content": rule(listboxContent),
  "reactive-roving": rule(rovingRef),
  "collapse-toggle": rule(collapseToggle),
  "lazy-boundary-requires-lazy": rule(lazyBoundaryRequiresLazy),
  "component-motion": rule(motion),
  "input-semantics": opening((tag, attrs) => {
    if (tag !== "input") return null;
    const typeBranches = attrStringBranches(attrs.get("type"));
    const nonText = new Set(["file", "checkbox", "radio", "hidden"]);
    if (
      attrs.has("checked") ||
      (!typeBranches.dynamic &&
        typeBranches.literals.length > 0 &&
        typeBranches.literals.every((v) => nonText.has(v)))
    ) {
      return null;
    }
    if (!attrs.has("type")) {
      return 'Set an explicit type attribute (e.g. type="text", "url", "search", or "password") on <input>.';
    }
    if (!attrs.has("name")) {
      return "Set a name attribute on text-entry <input> controls.";
    }
    if (!attrs.has("enterkeyhint")) {
      return 'Set enterkeyhint (e.g. "done", "send", "search", or "next") on text-entry <input> controls.';
    }
    if (typeBranches.literals.includes("password") && !attrs.has("autocomplete")) {
      return 'Set autocomplete (e.g. "new-password" or "off") on password <input> controls.';
    }
    return null;
  }),
  "untranslated-code": opening((tag, attrs, node) => {
    if (tag !== "code") return null;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.type !== "JSXElement") continue;
      const translate = jsxAttributes(parent.openingElement).get("translate");
      if (translate) {
        if (stringLiteral(translate) === "no") return null;
        break;
      }
    }
    return 'Set translate="no" on <code> or its enclosing element.';
  }),
};
