import { binding, childNodes, unwrapExpr, walk } from "./ast.mjs";
import { attrStringBranches, jsxAttributes } from "./jsx.mjs";
import { ownedRule, rule } from "./oxlint-rule.mjs";

function hostCasts(report) {
  const brands = new Set(["HostId", "HostKey", "RawId", "RegistrationId"]);
  const aliases = [];
  const casts = [];
  function refs(type) {
    const hits = [];
    walk(type, (node) => {
      if (node.type === "TSTypeReference") {
        const name = node.typeName.right?.name ?? node.typeName.name;
        if (brands.has(name)) hits.push([node, name]);
      }
      return (
        node.parent.type === "TSTypeParameterInstantiation" || !node.parent.params?.includes(node)
      );
    });
    return hits;
  }
  function cast(node) {
    casts.push(node.typeAnnotation);
  }
  return {
    ImportSpecifier(node) {
      if (brands.has(node.imported.name ?? node.imported.value)) brands.add(node.local.name);
    },
    TSTypeAliasDeclaration(node) {
      aliases.push(node);
    },
    TSAsExpression: cast,
    TSTypeAssertion: cast,
    "Program:exit"() {
      let size;
      do {
        size = brands.size;
        for (const alias of aliases)
          if (!brands.has(alias.id.name) && refs(alias.typeAnnotation).length)
            brands.add(alias.id.name);
      } while (brands.size !== size);
      for (const type of casts) {
        for (const [node, name] of refs(type))
          report(node, `Replace raw assertion to ${name} with a hostRef.ts conversion helper.`);
      }
    },
  };
}

function hostHelper(variable) {
  const spec = variable?.defs[0]?.node;
  if (
    spec?.type !== "ImportSpecifier" ||
    spec.importKind === "type" ||
    spec.parent.importKind === "type"
  )
    return null;
  const source = spec.parent.source.value.replace(/\.ts$/, "");
  const name = spec.imported.name ?? spec.imported.value;
  if (source.endsWith("/lib/media/filePreview") && name === "previewHostAttr") return name;
  if (
    source.endsWith("/lib/daemon/hostRef") &&
    ["contentHostAttr", "optionalContentHostAttr"].includes(name)
  )
    return name;
  return null;
}

function remoteGuard(node) {
  const name =
    node.type === "Identifier"
      ? node.name
      : node.type === "MemberExpression" && !node.computed
        ? node.property.name
        : "";
  return /remote/i.test(name);
}

const functions = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
function emptyFallback(expr) {
  if (expr?.type === "Literal") return expr.value === "";
  if (expr?.type === "LogicalExpression" && ["??", "||"].includes(expr.operator))
    return emptyFallback(expr.right);
  if (expr?.type === "ConditionalExpression") {
    if (remoteGuard(expr.test)) return emptyFallback(expr.alternate);
    if (expr.test.operator === "!" && remoteGuard(expr.test.argument))
      return emptyFallback(expr.consequent);
    return emptyFallback(expr.consequent) && emptyFallback(expr.alternate);
  }
  if (expr?.type === "CallExpression" && expr.callee.name === "createMemo")
    return emptyFallback(expr.arguments[0]);
  if (!functions.has(expr?.type) || !expr.body) return false;
  if (expr.body.type !== "BlockStatement") return emptyFallback(expr.body);
  const returns = [];
  walk(expr.body, (node) => {
    if (functions.has(node.type)) return false;
    if (node.type === "ReturnStatement") returns.push(node.argument);
    return true;
  });
  return returns.length > 0 && returns.every(emptyFallback);
}

function hostId(context) {
  const source = context.sourceCode;
  const [mode] = context.options;
  const attrs = [];
  const writes = new Map();
  const dialog =
    context.filename.endsWith("Dialog.tsx") &&
    !context.filename.replaceAll("\\", "/").includes("/components/design/");
  let content = false;

  function recordWrite(node) {
    if (node.left.type !== "MemberExpression") return;
    let root = node.left;
    while (root.type === "MemberExpression") root = unwrapExpr(root.object);
    const seen = new Set();
    while (root?.type === "Identifier") {
      const variable = binding(source, root);
      if (!variable || seen.has(variable)) return;
      seen.add(variable);
      if (!writes.has(variable)) writes.set(variable, []);
      writes.get(variable).push(node.right);
      const def = variable.defs[0];
      if (def?.parent?.kind !== "const" || def.node.id.type !== "Identifier") return;
      root = unwrapExpr(def.node.init);
    }
  }

  function referencesHelper(expr, seen = new Set()) {
    if (expr.type === "Identifier") {
      const variable = binding(source, expr);
      if (
        !variable ||
        seen.has(variable) ||
        !variable.references.some((r) => r.identifier === expr && r.isRead())
      )
        return false;
      seen.add(variable);
      if (hostHelper(variable)) return true;
      const values = writes.get(variable) ?? [];
      if (values.some((value) => referencesHelper(value, seen))) return true;
      for (const ref of variable.references) {
        if (
          ref.writeExpr &&
          ref.writeExpr.parent.type !== "ForInStatement" &&
          referencesHelper(ref.writeExpr, seen)
        )
          return true;
      }
      return variable.defs.some(
        (def) => def.type === "FunctionName" && referencesHelper(def.node, seen),
      );
    }
    for (const child of childNodes(expr)) if (referencesHelper(child, seen)) return true;
    return false;
  }

  function valid(attr, required) {
    if (attr.value?.value === "") return true;
    const expr = attr.value?.expression;
    if (!expr) return false;
    if (expr.type === "CallExpression" && expr.callee.type === "Identifier") {
      const variable = binding(source, expr.callee);
      const kind = hostHelper(variable);
      if (kind && expr.arguments.length === 1) {
        if (kind === "previewHostAttr") return true;
        if (required && kind === "optionalContentHostAttr") return false;
        const host = unwrapExpr(expr.arguments[0]);
        return host.name !== "undefined" && host.operator !== "void" && !referencesHelper(host);
      }
      if (
        expr.arguments.length === 0 &&
        variable?.defs.length === 1 &&
        !writes.has(variable) &&
        !variable.references.some((ref) => ref.isWrite() && !ref.init)
      ) {
        const def = variable.defs[0];
        const target =
          def.type === "FunctionName"
            ? def.node
            : def.type === "Variable" && def.node.id.type === "Identifier"
              ? def.node.init
              : null;
        return emptyFallback(target) && !referencesHelper(expr);
      }
    }
    return emptyFallback(expr) && !referencesHelper(expr);
  }

  return {
    AssignmentExpression: recordWrite,
    JSXOpeningElement(node) {
      const attributes = jsxAttributes(node);
      if (attributes.has("data-host-id")) attrs.push(attributes.get("data-host-id"));
      if (
        dialog &&
        (["Markdown", "FileDiff", "TerminalCanvas"].includes(node.name.name) ||
          attrStringBranches(attributes.get("data-selectable")).literals.includes("true"))
      )
        content = true;
    },
    "Program:exit"(node) {
      const required = mode === "required" || content;
      if (mode === "non-host") {
        if (content && !attrs.length) return;
        context.report({ node, message: "Remove the stale non-host dialog exception." });
      }
      if (required && !attrs.length)
        context.report({
          node,
          message: 'Missing data-host-id. Add data-host-id={hostId ?? ""} to the host surface.',
        });
      for (const attr of attrs) {
        if (!valid(attr, required))
          context.report({
            node: attr,
            message: attr.value
              ? 'data-host-id requires hostId ?? "" or contentHostAttr(resolvedHost). Use previewHostAttr(target) directly for unresolved previews.'
              : 'data-host-id has no value. Use data-host-id={hostId ?? ""}.',
          });
      }
    },
  };
}

export const hostRules = {
  "host-id": rule(hostId, [{ enum: ["required", "non-host"] }]),
  "no-host-cast": ownedRule(hostCasts),
  "no-host-tag": ownedRule((report) => ({
    JSXAttribute(node) {
      if (node.name.name === "data-host-tag")
        report(node, "Render <HostTag /> instead of using raw data-host-tag.");
    },
  })),
};
