import type { LazyI18nNamespace } from "../../../lib/i18n/namespaces.ts";
import {
  childNodes,
  isNode,
  jsxAttributes,
  memberPropertyName,
  parseTsModule,
  staticStringValue,
  unwrapExpr,
  walk,
  walkWithAncestors,
  type AstNode,
} from "../../ast";
import { collectModuleSpecifiers, resolveViteOrWorkspace } from "./importGraph";
import { read } from "./sources";

export interface NamespaceParityReport {
  readonly namespace: LazyI18nNamespace;
  readonly reachableKeys: readonly string[];
  readonly missing: readonly string[];
  readonly stale: readonly string[];
  readonly duplicates: readonly string[];
  readonly unresolvableTemplates: readonly string[];
}

export interface BootSharedKeyParityOptions {
  readonly entries: readonly string[];
  readonly namespaces: readonly LazyI18nNamespace[];
  readonly bootSharedKeys: Readonly<Record<LazyI18nNamespace, readonly string[]>>;
  readonly validKeysByNamespace: ReadonlyMap<LazyI18nNamespace, ReadonlySet<string>>;
  readonly readFile?: (relPath: string) => string;
  readonly resolveImport?: (from: string, spec: string) => string | null;
}

const CODE_FILE_RE = /\.[cm]?[jt]sx?$/;

const TS_EXPR_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSInstantiationExpression",
]);

function coversNamespace(argNode: AstNode, namespace: LazyI18nNamespace): boolean {
  const arg = unwrapExpr(argNode);
  if (arg.type === "Identifier" && arg.name === "LAZY_I18N_NAMESPACES") return true;
  if (arg.type === "ArrayExpression" && Array.isArray(arg.elements)) {
    return arg.elements.some((el) => isNode(el) && staticStringValue(el) === namespace);
  }
  return false;
}

function isNamespaceHelperCall(
  node: AstNode,
  fnName: string,
  methodName: string,
  namespace: LazyI18nNamespace,
): boolean {
  const expr = unwrapExpr(node);
  if (expr.type !== "CallExpression" || !isNode(expr.callee) || !Array.isArray(expr.arguments)) {
    return false;
  }
  const firstArg = expr.arguments[0];
  if (!isNode(firstArg) || !coversNamespace(firstArg, namespace)) return false;
  const callee = unwrapExpr(expr.callee);
  if (callee.type === "Identifier" && callee.name === fnName) return true;
  if (callee.type === "MemberExpression" && memberPropertyName(callee) === methodName) return true;
  return false;
}

function isHasNamespacesCall(node: AstNode, namespace: LazyI18nNamespace): boolean {
  return isNamespaceHelperCall(node, "hasI18nNamespaces", "hasNamespaces", namespace);
}

function isPromiseAllCall(node: AstNode): node is AstNode & { arguments: unknown[] } {
  if (node.type !== "CallExpression" || !isNode(node.callee) || !Array.isArray(node.arguments)) {
    return false;
  }
  const callee = unwrapExpr(node.callee);
  if (callee.type !== "MemberExpression" || !isNode(callee.object)) return false;
  const obj = unwrapExpr(callee.object);
  return (
    obj.type === "Identifier" && obj.name === "Promise" && memberPropertyName(callee) === "all"
  );
}

function extractGuardedNamespaces(ancestors: readonly AstNode[]): ReadonlySet<string> | "all" {
  const guarded = new Set<string>();
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const ancestor = ancestors[i];
    if (!ancestor || !isPromiseAllCall(ancestor)) continue;
    const listArg = ancestor.arguments[0];
    if (!isNode(listArg)) continue;
    const unwrapped = unwrapExpr(listArg);
    if (unwrapped.type !== "ArrayExpression" || !Array.isArray(unwrapped.elements)) continue;
    for (const el of unwrapped.elements) {
      if (!isNode(el)) continue;
      const expr = unwrapExpr(el);
      if (
        expr.type !== "CallExpression" ||
        !isNode(expr.callee) ||
        !Array.isArray(expr.arguments)
      ) {
        continue;
      }
      const callee = unwrapExpr(expr.callee);
      const isEnsure =
        (callee.type === "Identifier" && callee.name === "ensureI18nNamespaces") ||
        (callee.type === "MemberExpression" && memberPropertyName(callee) === "ensureNamespaces");
      if (!isEnsure) continue;
      const firstArg = expr.arguments[0];
      if (!isNode(firstArg)) continue;
      const arg = unwrapExpr(firstArg);
      if (arg.type === "Identifier" && arg.name === "LAZY_I18N_NAMESPACES") return "all";
      if (arg.type === "ArrayExpression" && Array.isArray(arg.elements)) {
        for (const item of arg.elements) {
          if (!isNode(item)) continue;
          const ns = staticStringValue(item);
          if (ns !== null) guarded.add(ns);
        }
      }
    }
  }
  return guarded;
}

function collectGuardVars(program: AstNode, namespace: LazyI18nNamespace): ReadonlySet<string> {
  const vars = new Set<string>();
  walk(program, (node) => {
    if (node.type !== "VariableDeclarator" || !isNode(node.id) || !isNode(node.init)) return;
    if (node.id.type !== "Identifier" || typeof node.id.name !== "string") return;
    const init = unwrapExpr(node.init);
    if (isHasNamespacesCall(init, namespace)) {
      vars.add(node.id.name);
      return;
    }
    if (
      init.type === "CallExpression" &&
      isNode(init.callee) &&
      Array.isArray(init.arguments) &&
      isNode(init.arguments[0])
    ) {
      const fn = unwrapExpr(init.arguments[0]);
      if (fn.type === "ArrowFunctionExpression" && isNode(fn.body)) {
        const body = unwrapExpr(fn.body);
        if (isHasNamespacesCall(body, namespace)) {
          vars.add(node.id.name);
        } else if (body.type === "BlockStatement" && Array.isArray(body.body)) {
          const only = body.body.length === 1 ? body.body[0] : null;
          if (
            isNode(only) &&
            only.type === "ReturnStatement" &&
            isNode(only.argument) &&
            isHasNamespacesCall(only.argument, namespace)
          ) {
            vars.add(node.id.name);
          }
        }
      }
    }
  });
  return vars;
}

function isNamespaceGuardExpr(
  node: AstNode,
  guardVars: ReadonlySet<string>,
  namespace: LazyI18nNamespace,
): boolean {
  const expr = unwrapExpr(node);
  if (isHasNamespacesCall(expr, namespace)) return true;
  if (expr.type === "Identifier" && typeof expr.name === "string" && guardVars.has(expr.name)) {
    return true;
  }
  if (
    expr.type === "CallExpression" &&
    isNode(expr.callee) &&
    Array.isArray(expr.arguments) &&
    expr.arguments.length === 0
  ) {
    const callee = unwrapExpr(expr.callee);
    if (
      callee.type === "Identifier" &&
      typeof callee.name === "string" &&
      guardVars.has(callee.name)
    ) {
      return true;
    }
  }
  if (expr.type === "LogicalExpression" && expr.operator === "&&") {
    return (
      (isNode(expr.left) && isNamespaceGuardExpr(expr.left, guardVars, namespace)) ||
      (isNode(expr.right) && isNamespaceGuardExpr(expr.right, guardVars, namespace))
    );
  }
  return false;
}

function collectConstStringArrays(program: AstNode): ReadonlyMap<string, readonly string[]> {
  const rawArrays = new Map<string, AstNode>();
  walk(program, (node) => {
    if (node.type !== "VariableDeclarator" || !isNode(node.id) || !isNode(node.init)) return;
    if (node.id.type !== "Identifier" || typeof node.id.name !== "string") return;
    const init = unwrapExpr(node.init);
    if (init.type === "ArrayExpression") rawArrays.set(node.id.name, init);
  });

  const resolved = new Map<string, readonly string[]>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, arr] of rawArrays) {
      if (resolved.has(name) || !Array.isArray(arr.elements)) continue;
      const items: string[] = [];
      let ok = true;
      for (const el of arr.elements) {
        if (!isNode(el)) {
          ok = false;
          break;
        }
        if (el.type === "SpreadElement" && isNode(el.argument)) {
          const spread = unwrapExpr(el.argument);
          if (spread.type === "Identifier" && typeof spread.name === "string") {
            const target = resolved.get(spread.name);
            if (!target) {
              ok = false;
              break;
            }
            items.push(...target);
            continue;
          }
          ok = false;
          break;
        }
        const literal = staticStringValue(el);
        if (literal === null) {
          ok = false;
          break;
        }
        items.push(literal);
      }
      if (ok) {
        resolved.set(name, [...new Set(items)]);
        changed = true;
      }
    }
  }
  return resolved;
}

function resolveTypeNodeStrings(
  typeNode: AstNode,
  constArrays: ReadonlyMap<string, readonly string[]>,
  typeUnions: ReadonlyMap<string, readonly string[]>,
): readonly string[] | null {
  if (typeNode.type === "TSParenthesizedType" && isNode(typeNode.typeAnnotation)) {
    return resolveTypeNodeStrings(typeNode.typeAnnotation, constArrays, typeUnions);
  }
  if (typeNode.type === "TSLiteralType" && isNode(typeNode.literal)) {
    const value = staticStringValue(typeNode.literal);
    return value !== null ? [value] : null;
  }
  if (typeNode.type === "TSUnionType" && Array.isArray(typeNode.types)) {
    const out: string[] = [];
    for (const member of typeNode.types) {
      if (!isNode(member)) return null;
      const resolved = resolveTypeNodeStrings(member, constArrays, typeUnions);
      if (!resolved) return null;
      out.push(...resolved);
    }
    return [...new Set(out)];
  }
  if (typeNode.type === "TSTypeReference" && isNode(typeNode.typeName)) {
    if (typeNode.typeName.type === "Identifier" && typeof typeNode.typeName.name === "string") {
      return typeUnions.get(typeNode.typeName.name) ?? null;
    }
  }
  if (
    typeNode.type === "TSIndexedAccessType" &&
    isNode(typeNode.objectType) &&
    isNode(typeNode.indexType) &&
    typeNode.indexType.type === "TSNumberKeyword"
  ) {
    const obj =
      typeNode.objectType.type === "TSParenthesizedType" &&
      isNode(typeNode.objectType.typeAnnotation)
        ? typeNode.objectType.typeAnnotation
        : typeNode.objectType;
    if (
      obj.type === "TSTypeQuery" &&
      isNode(obj.exprName) &&
      obj.exprName.type === "Identifier" &&
      typeof obj.exprName.name === "string"
    ) {
      return constArrays.get(obj.exprName.name) ?? null;
    }
  }
  return null;
}

function collectTypeStringUnions(
  program: AstNode,
  constArrays: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  const aliases = new Map<string, AstNode>();
  walk(program, (node) => {
    if (
      node.type === "TSTypeAliasDeclaration" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      typeof node.id.name === "string" &&
      isNode(node.typeAnnotation)
    ) {
      aliases.set(node.id.name, node.typeAnnotation);
    }
  });

  const resolved = new Map<string, readonly string[]>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, annotation] of aliases) {
      if (resolved.has(name)) continue;
      const values = resolveTypeNodeStrings(annotation, constArrays, resolved);
      if (values) {
        resolved.set(name, values);
        changed = true;
      }
    }
  }
  return resolved;
}

function templateQuasiCooked(quasi: unknown): string | null {
  if (!isNode(quasi)) return null;
  const val = quasi.value;
  if (typeof val !== "object" || val === null || !("cooked" in val)) return null;
  return typeof val.cooked === "string" ? val.cooked : null;
}

function resolveExprFiniteStrings(
  node: AstNode,
  scopedValues: ReadonlyMap<string, readonly string[]>,
  exclusions: ReadonlyMap<string, ReadonlySet<string>>,
): readonly string[] | null {
  const expr = unwrapExpr(node);
  const literal = staticStringValue(expr);
  if (literal !== null) return [literal];
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    const candidates = scopedValues.get(expr.name);
    if (!candidates) return null;
    const excluded = exclusions.get(expr.name);
    return excluded ? candidates.filter((value) => !excluded.has(value)) : candidates;
  }
  if (expr.type === "ConditionalExpression" && isNode(expr.consequent) && isNode(expr.alternate)) {
    const left = resolveExprFiniteStrings(expr.consequent, scopedValues, exclusions);
    const right = resolveExprFiniteStrings(expr.alternate, scopedValues, exclusions);
    if (!left || !right) return null;
    return [...new Set([...left, ...right])];
  }
  return null;
}

function extractEqualityComparison(
  testNode: AstNode,
): { readonly ident: string; readonly value: string; readonly equals: boolean } | null {
  const test = unwrapExpr(testNode);
  if (
    test.type !== "BinaryExpression" ||
    (test.operator !== "===" && test.operator !== "!==") ||
    !isNode(test.left) ||
    !isNode(test.right)
  ) {
    return null;
  }
  const left = unwrapExpr(test.left);
  const right = unwrapExpr(test.right);
  const equals = test.operator === "===";
  if (left.type === "Identifier" && typeof left.name === "string") {
    const value = staticStringValue(right);
    if (value !== null) return { ident: left.name, value, equals };
  }
  if (right.type === "Identifier" && typeof right.name === "string") {
    const value = staticStringValue(left);
    if (value !== null) return { ident: right.name, value, equals };
  }
  return null;
}

function withExclusion(
  base: ReadonlyMap<string, ReadonlySet<string>>,
  ident: string,
  value: string,
): ReadonlyMap<string, ReadonlySet<string>> {
  const next = new Map(base);
  const current = next.get(ident);
  next.set(ident, new Set([...(current ?? []), value]));
  return next;
}

function extractFileNamespaceKeys(
  file: string,
  code: string,
  program: AstNode,
  namespace: LazyI18nNamespace,
  validKeys: ReadonlySet<string>,
  reachableKeys: Set<string>,
  unresolvableTemplates: string[],
): void {
  const guardVars = collectGuardVars(program, namespace);
  const constArrays = collectConstStringArrays(program);
  const typeUnions = collectTypeStringUnions(program, constArrays);
  const prefix = `${namespace}.`;

  const visit = (
    node: AstNode,
    scopedValues: ReadonlyMap<string, readonly string[]>,
    exclusions: ReadonlyMap<string, ReadonlySet<string>>,
  ): void => {
    if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration") return;
    if (node.type === "ExportNamedDeclaration") {
      if (isNode(node.declaration)) visit(node.declaration, scopedValues, exclusions);
      return;
    }
    if (node.type.startsWith("TS")) {
      if (TS_EXPR_WRAPPERS.has(node.type) && isNode(node.expression)) {
        visit(node.expression, scopedValues, exclusions);
      }
      return;
    }

    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      let nextScoped: Map<string, readonly string[]> | null = null;
      if (Array.isArray(node.params)) {
        for (const param of node.params) {
          if (!isNode(param)) continue;
          const target =
            param.type === "AssignmentPattern" && isNode(param.left) ? param.left : param;
          if (
            target.type === "Identifier" &&
            typeof target.name === "string" &&
            isNode(target.typeAnnotation) &&
            target.typeAnnotation.type === "TSTypeAnnotation" &&
            isNode(target.typeAnnotation.typeAnnotation)
          ) {
            const values = resolveTypeNodeStrings(
              target.typeAnnotation.typeAnnotation,
              constArrays,
              typeUnions,
            );
            if (values) {
              nextScoped ??= new Map(scopedValues);
              nextScoped.set(target.name, values);
            }
          }
        }
      }
      const fnScoped = nextScoped ?? scopedValues;
      if (Array.isArray(node.params)) {
        for (const param of node.params) {
          if (isNode(param)) visit(param, fnScoped, exclusions);
        }
      }
      if (isNode(node.body)) visit(node.body, fnScoped, exclusions);
      return;
    }

    if (node.type === "ConditionalExpression") {
      if (isNode(node.test)) visit(node.test, scopedValues, exclusions);
      const guarded = isNode(node.test) && isNamespaceGuardExpr(node.test, guardVars, namespace);
      const cmp = isNode(node.test) ? extractEqualityComparison(node.test) : null;
      if (!guarded && isNode(node.consequent)) {
        const nextExcl =
          cmp && !cmp.equals ? withExclusion(exclusions, cmp.ident, cmp.value) : exclusions;
        visit(node.consequent, scopedValues, nextExcl);
      }
      if (isNode(node.alternate)) {
        const nextExcl = cmp?.equals ? withExclusion(exclusions, cmp.ident, cmp.value) : exclusions;
        visit(node.alternate, scopedValues, nextExcl);
      }
      return;
    }

    if (node.type === "LogicalExpression" && node.operator === "&&") {
      if (isNode(node.left)) visit(node.left, scopedValues, exclusions);
      const guarded = isNode(node.left) && isNamespaceGuardExpr(node.left, guardVars, namespace);
      if (!guarded && isNode(node.right)) visit(node.right, scopedValues, exclusions);
      return;
    }

    if (node.type === "IfStatement") {
      if (isNode(node.test)) visit(node.test, scopedValues, exclusions);
      const guarded = isNode(node.test) && isNamespaceGuardExpr(node.test, guardVars, namespace);
      if (!guarded && isNode(node.consequent)) visit(node.consequent, scopedValues, exclusions);
      if (isNode(node.alternate)) visit(node.alternate, scopedValues, exclusions);
      return;
    }

    if (node.type === "JSXElement" && isNode(node.openingElement)) {
      const nameNode = node.openingElement.name;
      if (isNode(nameNode) && nameNode.type === "JSXIdentifier" && nameNode.name === "Show") {
        const whenAttr = jsxAttributes(node.openingElement).get("when");
        const whenExpr =
          whenAttr &&
          isNode(whenAttr.value) &&
          whenAttr.value.type === "JSXExpressionContainer" &&
          isNode(whenAttr.value.expression)
            ? whenAttr.value.expression
            : null;
        if (whenExpr && isNamespaceGuardExpr(whenExpr, guardVars, namespace)) {
          visit(node.openingElement, scopedValues, exclusions);
          return;
        }
      }
    }

    if (node.type === "Literal" && typeof node.value === "string") {
      if (validKeys.has(node.value)) reachableKeys.add(node.value);
      return;
    }

    if (
      node.type === "TemplateLiteral" &&
      Array.isArray(node.quasis) &&
      Array.isArray(node.expressions)
    ) {
      if (node.expressions.length === 0) {
        const cooked = templateQuasiCooked(node.quasis[0]);
        if (cooked !== null && validKeys.has(cooked)) reachableKeys.add(cooked);
        return;
      }
      const firstQuasi = templateQuasiCooked(node.quasis[0]);
      if (firstQuasi?.startsWith(prefix)) {
        let candidates: string[] = [firstQuasi];
        let resolvedAll = true;
        for (let i = 0; i < node.expressions.length; i++) {
          const expr = node.expressions[i];
          const nextQuasi = templateQuasiCooked(node.quasis[i + 1]);
          if (!isNode(expr) || nextQuasi === null) {
            resolvedAll = false;
            break;
          }
          const values = resolveExprFiniteStrings(expr, scopedValues, exclusions);
          if (!values || values.length === 0) {
            resolvedAll = false;
            break;
          }
          const nextCandidates: string[] = [];
          for (const base of candidates) {
            for (const value of values) {
              nextCandidates.push(`${base}${value}${nextQuasi}`);
            }
          }
          candidates = nextCandidates;
        }
        if (!resolvedAll) {
          const raw = code.slice(node.start, node.end);
          unresolvableTemplates.push(`${file}: unresolvable dynamic "${namespace}" key ${raw}`);
        } else {
          let matched = 0;
          for (const candidate of candidates) {
            if (validKeys.has(candidate)) {
              reachableKeys.add(candidate);
              matched += 1;
            }
          }
          if (matched === 0) {
            const raw = code.slice(node.start, node.end);
            unresolvableTemplates.push(
              `${file}: template "${raw}" expanded to zero valid "${namespace}" catalog keys`,
            );
          }
        }
        for (const expr of node.expressions) {
          if (isNode(expr)) visit(expr, scopedValues, exclusions);
        }
        return;
      }
    }

    for (const child of childNodes(node)) visit(child, scopedValues, exclusions);
  };

  visit(program, new Map(), new Map());
}

export function analyzeBootSharedKeyParity(
  options: BootSharedKeyParityOptions,
): readonly NamespaceParityReport[] {
  const readFile = options.readFile ?? read;
  const resolveImport = options.resolveImport ?? resolveViteOrWorkspace;

  interface DynamicEdge {
    readonly spec: string;
    readonly guarded: ReadonlySet<string> | "all";
  }

  const parsedCache = new Map<
    string,
    {
      readonly code: string;
      readonly staticRuntimeImports: readonly string[];
      readonly dynamicEdges: readonly DynamicEdge[];
      readonly program: AstNode;
    }
  >();

  const loadParsed = (file: string) => {
    const existing = parsedCache.get(file);
    if (existing) return existing;
    const code = readFile(file);
    const { staticRuntimeImports } = collectModuleSpecifiers(file, code);
    const { program, module } = parseTsModule(file, code);
    const dynamicEdges: DynamicEdge[] = [];
    if (module.dynamicImports.length > 0 || /\bimport\s*\(/.test(code)) {
      walkWithAncestors(program, (node, ancestors) => {
        if (node.type !== "ImportExpression" || !isNode(node.source)) return;
        const spec = staticStringValue(node.source);
        if (spec === null) return;
        dynamicEdges.push({ spec, guarded: extractGuardedNamespaces(ancestors) });
      });
    }
    const entry = { code, staticRuntimeImports, dynamicEdges, program };
    parsedCache.set(file, entry);
    return entry;
  };

  const reports: NamespaceParityReport[] = [];

  for (const namespace of options.namespaces) {
    const validKeys = options.validKeysByNamespace.get(namespace) ?? new Set<string>();
    const visited = new Set<string>(options.entries);
    const queue = [...options.entries];

    while (queue.length > 0) {
      const file = queue.shift();
      if (!file || !CODE_FILE_RE.test(file)) continue;
      const { staticRuntimeImports, dynamicEdges } = loadParsed(file);

      for (const spec of staticRuntimeImports) {
        const target = resolveImport(file, spec);
        if (target && !visited.has(target)) {
          visited.add(target);
          queue.push(target);
        }
      }

      for (const edge of dynamicEdges) {
        if (edge.guarded === "all" || edge.guarded.has(namespace)) continue;
        const target = resolveImport(file, edge.spec);
        if (target && !visited.has(target)) {
          visited.add(target);
          queue.push(target);
        }
      }
    }

    const reachableSet = new Set<string>();
    const unresolvableTemplates: string[] = [];
    const prefix = `${namespace}.`;

    for (const file of [...visited].sort()) {
      if (!CODE_FILE_RE.test(file) || file.startsWith("src/lib/i18n/")) continue;
      const { code, program } = loadParsed(file);
      if (!code.includes(prefix) && !code.includes("\\u") && !code.includes("\\x")) continue;
      extractFileNamespaceKeys(
        file,
        code,
        program,
        namespace,
        validKeys,
        reachableSet,
        unresolvableTemplates,
      );
    }

    const declaredList = options.bootSharedKeys[namespace];
    const declaredSet = new Set<string>();
    const duplicates: string[] = [];
    for (const key of declaredList) {
      if (declaredSet.has(key)) duplicates.push(key);
      else declaredSet.add(key);
    }

    const reachableKeys = [...reachableSet].sort((a, b) => a.localeCompare(b));
    const missing = reachableKeys.filter((key) => !declaredSet.has(key));
    const stale = [...declaredSet]
      .filter((key) => !reachableSet.has(key))
      .sort((a, b) => a.localeCompare(b));

    reports.push({
      namespace,
      reachableKeys,
      missing,
      stale,
      duplicates: duplicates.sort((a, b) => a.localeCompare(b)),
      unresolvableTemplates: unresolvableTemplates.sort((a, b) => a.localeCompare(b)),
    });
  }

  return reports;
}
