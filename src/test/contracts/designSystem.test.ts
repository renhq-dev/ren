import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import { childNodes, isNode, walk, type AstNode } from "../ast";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SRC = path.join(ROOT, "src");
const ALLOWED_STROKE_WIDTHS = new Set([0, 1.75, 1.85, 2]);
const HTML_TITLE_ALLOWED_TAGS = new Set(["iframe"]);

function listSrcTsx(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => entry.endsWith(".tsx") && !entry.endsWith(".test.tsx"))
    .map((entry) => `src/${entry}`)
    .slice()
    .sort();
}

const lineAt = (code: string, index: number) => code.slice(0, index).split("\n").length;

function parseTsx(file: string, code: string) {
  const result = parseSync(file, code, { lang: "tsx" });
  if (result.errors.length > 0) throw new Error(`${file} does not parse`);
  return { program: result.program as unknown as AstNode, module: result.module };
}

function jsxAttributes(node: AstNode): Map<string, AstNode> {
  const map = new Map<string, AstNode>();
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  for (const attr of attrs) {
    if (!isNode(attr) || attr.type !== "JSXAttribute") continue;
    const nameNode = attr.name;
    if (
      isNode(nameNode) &&
      nameNode.type === "JSXIdentifier" &&
      typeof nameNode.name === "string"
    ) {
      map.set(nameNode.name, attr);
    }
  }
  return map;
}

function numericLiteral(attr: AstNode | undefined): number | null {
  const value = attr?.value;
  if (!isNode(value)) return null;
  if (value.type === "Literal" && typeof value.value === "string") {
    const parsed = Number(value.value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value.type === "JSXExpressionContainer" && isNode(value.expression)) {
    const expr = value.expression;
    if (expr.type === "Literal" && typeof expr.value === "number") return expr.value;
    if (
      expr.type === "UnaryExpression" &&
      expr.operator === "-" &&
      isNode(expr.argument) &&
      expr.argument.type === "Literal" &&
      typeof expr.argument.value === "number"
    ) {
      return -expr.argument.value;
    }
  }
  return null;
}

function numericBranchLiterals(attr: AstNode | undefined): number[] {
  const direct = numericLiteral(attr);
  if (direct !== null) return [direct];
  const value = attr?.value;
  if (!isNode(value) || value.type !== "JSXExpressionContainer" || !isNode(value.expression)) {
    return [];
  }
  const values: number[] = [];
  const collect = (expr: AstNode) => {
    if (expr.type === "Literal" && typeof expr.value === "number") {
      values.push(expr.value);
    } else if (expr.type === "ConditionalExpression") {
      if (isNode(expr.consequent)) collect(expr.consequent);
      if (isNode(expr.alternate)) collect(expr.alternate);
    }
  };
  collect(value.expression);
  return values;
}

function stringLiteral(attr: AstNode | undefined): string | null {
  const value = attr?.value;
  if (!isNode(value)) return null;
  if (value.type === "Literal" && typeof value.value === "string") return value.value;
  if (
    value.type === "JSXExpressionContainer" &&
    isNode(value.expression) &&
    value.expression.type === "Literal" &&
    typeof value.expression.value === "string"
  ) {
    return value.expression.value;
  }
  return null;
}

function isStaticallyDisabledBoolAttr(attr: AstNode | undefined): boolean {
  if (!attr) return true;
  const value = attr.value;
  if (value === null || value === undefined) return false;
  if (isNode(value) && value.type === "Literal") return !value.value;
  if (isNode(value) && value.type === "JSXExpressionContainer" && isNode(value.expression)) {
    const expr = value.expression;
    if (expr.type === "Literal") return !expr.value;
    if (expr.type === "Identifier" && expr.name === "undefined") return true;
  }
  return false;
}

function findMenuPopoverMotionOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || node.name.name !== "Popover") return;
    const attrs = jsxAttributes(node);
    if (stringLiteral(attrs.get("role")) !== "menu") return;
    if (isStaticallyDisabledBoolAttr(attrs.get("instantOpen"))) {
      offenders.push(
        `${file}:${lineAt(code, node.start)} <Popover role="menu"> missing instantOpen`,
      );
    }
  });
  return offenders;
}

function findHtmlTitleOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || typeof node.name.name !== "string") return;
    const tag = node.name.name;
    if (!/^[a-z]/.test(tag) || HTML_TITLE_ALLOWED_TAGS.has(tag)) return;
    const titleAttr = jsxAttributes(node).get("title");
    if (titleAttr) offenders.push(`${file}:${lineAt(code, titleAttr.start)} <${tag} title=...>`);
  });
  return offenders;
}

function findDisabledRawButtonTooltipOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || node.name.name !== "button") return;
    const attrs = jsxAttributes(node);
    if (attrs.has("disabled") && attrs.has("data-tooltip")) {
      offenders.push(`${file}:${lineAt(code, node.start)} <button disabled data-tooltip>`);
    }
  });
  return offenders;
}

const RAW_KBD_ALLOWED_FILES = new Set(["src/components/ui/Kbd.tsx"]);

const COPY_ICON_IMPORT_ALLOWLIST = new Set([
  "src/components/ui/CopyIcon.tsx",
  "src/components/ui/ContextMenu.tsx",
  "src/components/settings/HarnessesSettings.tsx",
]);

const ARMED_BUTTON_ALLOWLIST = new Set([
  "src/components/ui/ArmedButton.tsx",
  "src/components/settings/SkillsSettings.tsx",
]);

function findCopyIconImportOffenders(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const file of files) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    const code = sources.get(file);
    if (!code || !code.includes("lucide-solid/icons/copy")) continue;
    const { module } = parseTsx(file, code);
    const hasRuntimeImport = module.staticImports.some(
      (imp) =>
        imp.moduleRequest.value === "lucide-solid/icons/copy" &&
        (imp.entries.length === 0 || imp.entries.some((entry) => !entry.isType)),
    );
    if (!hasRuntimeImport) continue;
    if (allowlist.has(file)) used.add(file);
    else offenders.push(file);
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findArmedButtonOffenders(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const file of files) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    const code = sources.get(file);
    if (!code || !code.includes("data-arm")) continue;
    const { program } = parseTsx(file, code);
    walk(program, (node) => {
      if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
      if (node.name.type !== "JSXIdentifier") return;
      const tag = node.name.name;
      if (tag !== "Button" && tag !== "BaseButton") return;
      const attrs = jsxAttributes(node);
      if (!attrs.has("data-arm")) return;
      if (stringLiteral(attrs.get("role")) === "menuitem") return;
      if (allowlist.has(file)) used.add(file);
      else offenders.push(`${file}:${lineAt(code, node.start)} <${tag} data-arm>`);
    });
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function findRawKbdOffenders(file: string, code: string): string[] {
  if (RAW_KBD_ALLOWED_FILES.has(file)) return [];
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || node.name.name !== "kbd") return;
    offenders.push(`${file}:${lineAt(code, node.start)} <kbd>`);
  });
  return offenders;
}

function findLucideStrokeWidthOffenders(
  file: string,
  code: string,
): { offenders: string[]; checked: number } {
  const { program, module } = parseTsx(file, code);
  const lucideLocals = new Map<string, string>();
  for (const imp of module.staticImports) {
    if (!imp.moduleRequest.value.startsWith("lucide-solid")) continue;
    for (const entry of imp.entries) {
      if (!entry.isType) lucideLocals.set(entry.localName.value, imp.moduleRequest.value);
    }
  }
  if (lucideLocals.size === 0) return { offenders: [], checked: 0 };

  const offenders: string[] = [];
  let checked = 0;
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || typeof node.name.name !== "string") return;
    const source = lucideLocals.get(node.name.name);
    if (!source) return;
    checked++;
    const name = node.name.name;
    const attrs = jsxAttributes(node);
    const swAttr = attrs.get("strokeWidth");
    const sz = numericLiteral(attrs.get("size"));
    const sw = numericLiteral(swAttr);
    const fill = stringLiteral(attrs.get("fill"));
    const line = lineAt(code, node.start);

    const swBranches = numericBranchLiterals(swAttr);
    for (const candidate of swBranches) {
      if (!ALLOWED_STROKE_WIDTHS.has(candidate)) {
        offenders.push(`${file}:${line} <${name} strokeWidth={${candidate}}> outside allowed set`);
      }
    }

    const isCheck = source.endsWith("/check") || name === "Check";
    if (isCheck) {
      for (const candidate of swBranches) {
        if (ALLOWED_STROKE_WIDTHS.has(candidate) && candidate !== 2) {
          offenders.push(
            `${file}:${line} <${name} size={${sz ?? "dynamic"}} strokeWidth={${candidate}}> must use 2`,
          );
        }
      }
      return;
    }

    if (sz === null || sw === null || !ALLOWED_STROKE_WIDTHS.has(sw)) return;
    if (fill === "currentColor" && sw === 0) return;

    let valid = true;
    if (sz <= 12) valid = sw === 2;
    else if (sz >= 13 && sz <= 16) valid = sw === 1.85;
    else if (sz === 17) valid = sw === 2;
    else if (sz === 18) valid = sw === 1.85 || sw === 2;
    else if (sz === 20) valid = sw === 1.75 || sw === 2;
    if (!valid) {
      offenders.push(
        `${file}:${line} <${name} size={${sz}} strokeWidth={${sw}}> violates stroke scale`,
      );
    }
  });

  return { offenders, checked };
}

interface HostIdCheckContext {
  previewHostAttrLocals: ReadonlySet<string>;
  bindings: ReadonlyMap<string, AstNode | null>;
}

function unwrapExpression(node: AstNode): AstNode {
  let current = node;
  while (
    (current.type === "ParenthesizedExpression" || current.type === "ChainExpression") &&
    isNode(current.expression)
  ) {
    current = current.expression;
  }
  return current;
}

function terminalIdentifierName(node: AstNode): string | null {
  const expr = unwrapExpression(node);
  if (expr.type === "Identifier" && typeof expr.name === "string") return expr.name;
  if (
    expr.type === "MemberExpression" &&
    !expr.computed &&
    isNode(expr.property) &&
    expr.property.type === "Identifier" &&
    typeof expr.property.name === "string"
  ) {
    return expr.property.name;
  }
  return null;
}

const isLocalName = (name: string) => /^(?:is)?(?:local|primary)$/i.test(name);
const isRemoteName = (name: string) => /remote/i.test(name);

function isPositiveLocalTest(node: AstNode): boolean {
  const expr = unwrapExpression(node);
  if (expr.type === "UnaryExpression" && expr.operator === "!" && isNode(expr.argument)) {
    const name = terminalIdentifierName(expr.argument);
    return name !== null && isRemoteName(name);
  }
  if (expr.type === "LogicalExpression" && expr.operator === "||") {
    return (
      (isNode(expr.left) && isPositiveLocalTest(expr.left)) ||
      (isNode(expr.right) && isPositiveLocalTest(expr.right))
    );
  }
  const name = terminalIdentifierName(expr);
  return name !== null && isLocalName(name);
}

function isRemoteTest(node: AstNode): boolean {
  const expr = unwrapExpression(node);
  if (expr.type === "UnaryExpression" && expr.operator === "!" && isNode(expr.argument)) {
    const name = terminalIdentifierName(expr.argument);
    return name !== null && isLocalName(name);
  }
  if (expr.type === "LogicalExpression" && expr.operator === "&&") {
    return (
      (isNode(expr.left) && isRemoteTest(expr.left)) ||
      (isNode(expr.right) && isRemoteTest(expr.right))
    );
  }
  const name = terminalIdentifierName(expr);
  return name !== null && isRemoteName(name);
}

function isPreviewHostAttrCall(node: AstNode, previewHostAttrLocals: ReadonlySet<string>): boolean {
  const current = unwrapExpression(node);
  return (
    current.type === "CallExpression" &&
    isNode(current.callee) &&
    current.callee.type === "Identifier" &&
    typeof current.callee.name === "string" &&
    previewHostAttrLocals.has(current.callee.name)
  );
}

function withBlockBindings(
  statements: readonly unknown[],
  ctx: HostIdCheckContext,
): HostIdCheckContext {
  let nextBindings: Map<string, AstNode | null> | null = null;
  const setLocal = (name: string, target: AstNode) => {
    nextBindings ??= new Map(ctx.bindings);
    nextBindings.set(name, target);
  };
  for (const stmt of statements) {
    if (!isNode(stmt)) continue;
    if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
      for (const decl of stmt.declarations) {
        if (
          isNode(decl) &&
          decl.type === "VariableDeclarator" &&
          isNode(decl.id) &&
          decl.id.type === "Identifier" &&
          typeof decl.id.name === "string" &&
          isNode(decl.init)
        ) {
          setLocal(decl.id.name, decl.init);
        }
      }
    } else if (
      stmt.type === "FunctionDeclaration" &&
      isNode(stmt.id) &&
      stmt.id.type === "Identifier" &&
      typeof stmt.id.name === "string"
    ) {
      setLocal(stmt.id.name, stmt);
    }
  }
  return nextBindings ? { ...ctx, bindings: nextBindings } : ctx;
}

function containsPreviewHostAttr(
  node: AstNode,
  ctx: HostIdCheckContext,
  seen = new Set<string>(),
): boolean {
  if (isPreviewHostAttrCall(node, ctx.previewHostAttrLocals)) return true;
  if (node.type === "Identifier" && typeof node.name === "string") {
    if (seen.has(node.name)) return false;
    const target = ctx.bindings.get(node.name);
    if (!target) return false;
    const nextSeen = new Set(seen);
    nextSeen.add(node.name);
    return containsPreviewHostAttr(target, ctx, nextSeen);
  }
  if (node.type === "BlockStatement") {
    const statements = Array.isArray(node.body) ? node.body : [];
    const blockCtx = withBlockBindings(statements, ctx);
    return statements.some((stmt) => isNode(stmt) && containsPreviewHostAttr(stmt, blockCtx, seen));
  }
  if (node.type === "MemberExpression") {
    return (
      (isNode(node.object) && containsPreviewHostAttr(node.object, ctx, seen)) ||
      (node.computed === true &&
        isNode(node.property) &&
        containsPreviewHostAttr(node.property, ctx, seen))
    );
  }
  if (node.type === "VariableDeclarator") {
    return isNode(node.init) && containsPreviewHostAttr(node.init, ctx, seen);
  }
  if (node.type === "Property" || node.type === "ObjectProperty") {
    return (
      (isNode(node.value) && containsPreviewHostAttr(node.value, ctx, seen)) ||
      (node.computed === true && isNode(node.key) && containsPreviewHostAttr(node.key, ctx, seen))
    );
  }
  if (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  ) {
    return isNode(node.body) && containsPreviewHostAttr(node.body, ctx, seen);
  }
  return childNodes(node).some((child) => containsPreviewHostAttr(child, ctx, seen));
}

function isPurePreviewHostAttr(
  node: AstNode,
  ctx: HostIdCheckContext,
  seen = new Set<string>(),
): boolean {
  const expr = unwrapExpression(node);
  if (isPreviewHostAttrCall(expr, ctx.previewHostAttrLocals)) return true;
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    if (seen.has(expr.name)) return false;
    const target = ctx.bindings.get(expr.name);
    if (!target) return false;
    const nextSeen = new Set(seen);
    nextSeen.add(expr.name);
    return isPurePreviewHostAttr(target, ctx, nextSeen);
  }
  if (expr.type === "CallExpression" && isNode(expr.callee) && expr.callee.type === "Identifier") {
    if (expr.callee.name === "createMemo") {
      const args = Array.isArray(expr.arguments) ? expr.arguments : [];
      return isNode(args[0]) && isPurePreviewHostAttr(args[0], ctx, seen);
    }
    if (typeof expr.callee.name === "string" && !seen.has(expr.callee.name)) {
      const target = ctx.bindings.get(expr.callee.name);
      if (target) {
        const nextSeen = new Set(seen);
        nextSeen.add(expr.callee.name);
        return isPurePreviewHostAttr(target, ctx, nextSeen);
      }
    }
  }
  if (
    expr.type === "ArrowFunctionExpression" ||
    expr.type === "FunctionExpression" ||
    expr.type === "FunctionDeclaration"
  ) {
    if (!isNode(expr.body)) return false;
    if (expr.body.type !== "BlockStatement") {
      return isPurePreviewHostAttr(expr.body, ctx, seen);
    }
    const statements = Array.isArray(expr.body.body) ? expr.body.body : [];
    const blockCtx = withBlockBindings(statements, ctx);
    const returns: AstNode[] = [];
    walk(expr.body, (child) => {
      if (child.type === "ReturnStatement") returns.push(child);
    });
    return (
      returns.length > 0 &&
      returns.every(
        (ret) => isNode(ret.argument) && isPurePreviewHostAttr(ret.argument, blockCtx, seen),
      )
    );
  }
  return false;
}

function hasEmptyStringFallback(node: AstNode, ctx: HostIdCheckContext): boolean {
  if (node.type === "Literal") return node.value === "";
  if (node.type === "ParenthesizedExpression" && isNode(node.expression)) {
    return hasEmptyStringFallback(node.expression, ctx);
  }
  if (node.type === "LogicalExpression" && (node.operator === "??" || node.operator === "||")) {
    return isNode(node.right) && hasEmptyStringFallback(node.right, ctx);
  }
  if (node.type === "ConditionalExpression") {
    const localConsequent = isNode(node.test) && isPositiveLocalTest(node.test);
    const remoteConsequent = isNode(node.test) && isRemoteTest(node.test);
    if (localConsequent && !remoteConsequent) {
      return isNode(node.consequent) && hasEmptyStringFallback(node.consequent, ctx);
    }
    if (remoteConsequent && !localConsequent) {
      return isNode(node.alternate) && hasEmptyStringFallback(node.alternate, ctx);
    }
    return (
      isNode(node.consequent) &&
      isNode(node.alternate) &&
      hasEmptyStringFallback(node.consequent, ctx) &&
      hasEmptyStringFallback(node.alternate, ctx)
    );
  }
  if (
    node.type === "CallExpression" &&
    isNode(node.callee) &&
    node.callee.type === "Identifier" &&
    node.callee.name === "createMemo"
  ) {
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    const first = args[0];
    return isNode(first) && hasEmptyStringFallback(first, ctx);
  }
  if (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  ) {
    if (!isNode(node.body)) return false;
    if (node.body.type !== "BlockStatement") {
      return hasEmptyStringFallback(node.body, ctx);
    }
    const statements = Array.isArray(node.body.body) ? node.body.body : [];
    const blockCtx = withBlockBindings(statements, ctx);
    const lastReturn = [...statements]
      .reverse()
      .find((stmt): stmt is AstNode => isNode(stmt) && stmt.type === "ReturnStatement");
    return Boolean(
      lastReturn &&
      isNode(lastReturn.argument) &&
      hasEmptyStringFallback(lastReturn.argument, blockCtx),
    );
  }
  return false;
}

function findHostIdOffenders(
  file: string,
  code: string,
  options?: { required?: boolean },
): { offenders: string[]; checked: number } {
  const { program, module } = parseTsx(file, code);
  const previewHostAttrLocals = new Set<string>();
  for (const imp of module.staticImports) {
    if (!/(?:^|\/)filePreview(?:\.ts)?$/.test(imp.moduleRequest.value)) continue;
    for (const entry of imp.entries) {
      if (
        !entry.isType &&
        entry.importName.kind === "Name" &&
        entry.importName.name === "previewHostAttr"
      ) {
        previewHostAttrLocals.add(entry.localName.value);
      }
    }
  }

  const bindings = new Map<string, AstNode | null>();
  const registerBinding = (name: string, target: AstNode) => {
    bindings.set(name, bindings.has(name) ? null : target);
  };
  walk(program, (node) => {
    if (
      node.type === "VariableDeclarator" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      typeof node.id.name === "string" &&
      isNode(node.init)
    ) {
      registerBinding(node.id.name, node.init);
    } else if (
      node.type === "FunctionDeclaration" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      typeof node.id.name === "string"
    ) {
      registerBinding(node.id.name, node);
    }
  });
  const ctx: HostIdCheckContext = { previewHostAttrLocals, bindings };

  const hostAttrs: AstNode[] = [];
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement") return;
    const attr = jsxAttributes(node).get("data-host-id");
    if (attr) hostAttrs.push(attr);
  });
  if (hostAttrs.length === 0) {
    return {
      offenders: options?.required ? [`${file}: missing data-host-id attribute`] : [],
      checked: 0,
    };
  }

  const offenders: string[] = [];
  for (const attr of hostAttrs) {
    const val = attr.value;
    if (!isNode(val)) {
      offenders.push(`${file}:${lineAt(code, attr.start)} data-host-id has no value`);
      continue;
    }
    if (val.type === "Literal" && val.value === "") continue;
    if (val.type === "JSXExpressionContainer" && isNode(val.expression)) {
      const expr = val.expression;
      if (isPurePreviewHostAttr(expr, ctx)) continue;
      if (!containsPreviewHostAttr(expr, ctx)) {
        if (hasEmptyStringFallback(expr, ctx)) continue;
        if (
          expr.type === "CallExpression" &&
          isNode(expr.callee) &&
          expr.callee.type === "Identifier" &&
          typeof expr.callee.name === "string"
        ) {
          const target = bindings.get(expr.callee.name);
          if (target && hasEmptyStringFallback(target, ctx)) continue;
        }
      }
    }
    offenders.push(
      `${file}:${lineAt(code, attr.start)} data-host-id lacks explicit "" fallback for local host`,
    );
  }
  return { offenders, checked: hostAttrs.length };
}

describe("design system TSX contracts", () => {
  const tsxFiles = listSrcTsx();
  const sources = new Map(
    tsxFiles.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
  );

  it("bans native title= attributes on HTML elements in favor of data-tooltip", () => {
    const offenders = tsxFiles.flatMap((file) => findHtmlTitleOffenders(file, sources.get(file)!));
    expect(offenders).toEqual([]);

    expect(
      findHtmlTitleOffenders(
        "synthetic/Title.tsx",
        `
          export function Sample() {
            return (
              <div title="bad div">
                <button title="bad button">Go</button>
                <span title={label} />
                <DialogHeader title="Allowed prop" />
                <MessagePane title="Allowed prop" />
                <iframe title="Allowed a11y frame title" />
                <div data-tooltip="Allowed tooltip" />
              </div>
            );
          }
        `,
      ),
    ).toEqual([
      "synthetic/Title.tsx:4 <div title=...>",
      "synthetic/Title.tsx:5 <button title=...>",
      "synthetic/Title.tsx:6 <span title=...>",
    ]);
  });

  it("bans data-tooltip on raw disabled <button> elements", () => {
    const offenders = tsxFiles.flatMap((file) =>
      findDisabledRawButtonTooltipOffenders(file, sources.get(file)!),
    );
    expect(offenders).toEqual([]);

    expect(
      findDisabledRawButtonTooltipOffenders(
        "synthetic/Button.tsx",
        `
          export function Sample(props: { busy: boolean }) {
            return (
              <>
                <button disabled data-tooltip="Nope">A</button>
                <button disabled={props.busy} data-tooltip="Still nope">B</button>
                <BaseButton disabled={props.busy} data-tooltip="Allowed">C</BaseButton>
                <Button disabled={props.busy} data-tooltip="Allowed">D</Button>
                <button data-tooltip="Allowed when enabled">E</button>
                <button disabled={props.busy}>F</button>
              </>
            );
          }
        `,
      ),
    ).toEqual([
      "synthetic/Button.tsx:5 <button disabled data-tooltip>",
      "synthetic/Button.tsx:6 <button disabled data-tooltip>",
    ]);
  });

  it("bans raw <kbd> elements outside src/components/ui/Kbd.tsx", () => {
    const offenders = tsxFiles.flatMap((file) => findRawKbdOffenders(file, sources.get(file)!));
    expect(offenders).toEqual([]);

    expect(
      findRawKbdOffenders(
        "synthetic/Shortcut.tsx",
        `
          export function Sample() {
            return (
              <div>
                <kbd>⌘</kbd>
                <Kbd size="sm">K</Kbd>
              </div>
            );
          }
        `,
      ),
    ).toEqual(["synthetic/Shortcut.tsx:5 <kbd>"]);
    expect(
      findRawKbdOffenders(
        "src/components/ui/Kbd.tsx",
        `export function Kbd() { return <kbd>K</kbd>; }`,
      ),
    ).toEqual([]);
  });

  it("enforces Lucide icon strokeWidth scale across src/components", () => {
    const componentFiles = tsxFiles.filter((file) => file.startsWith("src/components/"));
    let totalChecked = 0;
    const offenders: string[] = [];
    for (const file of componentFiles) {
      const result = findLucideStrokeWidthOffenders(file, sources.get(file)!);
      totalChecked += result.checked;
      offenders.push(...result.offenders);
    }
    expect(totalChecked).toBeGreaterThan(0);
    expect(offenders).toEqual([]);

    expect(
      findLucideStrokeWidthOffenders(
        "synthetic/Icons.tsx",
        `
          import Check from "lucide-solid/icons/check";
          import Plus from "lucide-solid/icons/plus";
          import Square from "lucide-solid/icons/square";
          import PanelLeft from "lucide-solid/icons/panel-left";
          export function Sample(props: { compact: boolean; size: number }) {
            return (
              <>
                <Plus size={14} strokeWidth={1.9} />
                <Plus size={14} strokeWidth={2} />
                <Plus size={12} strokeWidth={1.85} />
                <Check size={14} strokeWidth={1.85} />
                <Check size={props.size} strokeWidth={1.85} />
                <PanelLeft size={20} strokeWidth={1.85} />
                <Plus size={14} strokeWidth={props.compact ? 2.2 : 1.85} />
                <Plus size={14} strokeWidth={1.85} />
                <Plus size={12} strokeWidth={2} />
                <Check size={14} strokeWidth={2} />
                <Check size={props.size} strokeWidth={2} />
                <Square size={10} fill="currentColor" strokeWidth={0} />
                <PanelLeft size={20} strokeWidth={1.75} />
              </>
            );
          }
        `,
      ).offenders,
    ).toEqual([
      "synthetic/Icons.tsx:9 <Plus strokeWidth={1.9}> outside allowed set",
      "synthetic/Icons.tsx:10 <Plus size={14} strokeWidth={2}> violates stroke scale",
      "synthetic/Icons.tsx:11 <Plus size={12} strokeWidth={1.85}> violates stroke scale",
      "synthetic/Icons.tsx:12 <Check size={14} strokeWidth={1.85}> must use 2",
      "synthetic/Icons.tsx:13 <Check size={dynamic} strokeWidth={1.85}> must use 2",
      "synthetic/Icons.tsx:14 <PanelLeft size={20} strokeWidth={1.85}> violates stroke scale",
      "synthetic/Icons.tsx:15 <Plus strokeWidth={2.2}> outside allowed set",
    ]);
  });

  it('requires an explicit "" fallback (or previewHostAttr) on every data-host-id in src/components and keeps RightSidebar required', () => {
    const rightSidebarFile = "src/components/rightSidebar/RightSidebar.tsx";
    expect(
      findHostIdOffenders(rightSidebarFile, sources.get(rightSidebarFile)!, { required: true })
        .offenders,
      'RightSidebar.tsx must keep data-host-id with explicit "" fallback for primary host',
    ).toEqual([]);

    const componentFiles = tsxFiles.filter((file) => file.startsWith("src/components/"));
    let totalChecked = 0;
    const offenders: string[] = [];
    for (const file of componentFiles) {
      const result = findHostIdOffenders(file, sources.get(file)!);
      totalChecked += result.checked;
      offenders.push(...result.offenders);
    }
    expect(totalChecked).toBeGreaterThan(0);
    expect(
      offenders,
      'Add explicit "" fallback for primary host on data-host-id (or use previewHostAttr for unresolved previews)',
    ).toEqual([]);

    expect(
      findHostIdOffenders(
        "synthetic/RightSidebarMissing.tsx",
        `export function Missing() { return <div />; }`,
        { required: true },
      ).offenders,
    ).toEqual(["synthetic/RightSidebarMissing.tsx: missing data-host-id attribute"]);

    expect(
      findHostIdOffenders(
        "synthetic/RightSidebar.tsx",
        `
          export function BadInline(props: { host?: { hostId: string; isPrimary: boolean } }) {
            return <div data-host-id={props.host && !props.host.isPrimary ? props.host.hostId : undefined} />;
          }
        `,
        { required: true },
      ).offenders,
    ).toEqual([
      'synthetic/RightSidebar.tsx:3 data-host-id lacks explicit "" fallback for local host',
    ]);

    expect(
      findHostIdOffenders(
        "synthetic/RightSidebarMemo.tsx",
        `
          export function BadMemo(props: { host?: { hostId: string; isPrimary: boolean } }) {
            const contentHostAttr = createMemo(() => {
              if (props.host && !props.host.isPrimary) return props.host.hostId;
              return undefined;
            });
            return <div data-host-id={contentHostAttr()} />;
          }
        `,
        { required: true },
      ).offenders,
    ).toEqual([
      'synthetic/RightSidebarMemo.tsx:7 data-host-id lacks explicit "" fallback for local host',
    ]);

    expect(
      findHostIdOffenders(
        "synthetic/RightSidebarInverted.tsx",
        `
          export function BadInverted(props: { host?: { hostId: string; isPrimary: boolean }; remote?: boolean }) {
            const contentHostAttr = createMemo(() => {
              if (props.host && !props.host.isPrimary) return props.host.hostId;
              return props.remote ? "" : undefined;
            });
            return <div data-host-id={contentHostAttr()} />;
          }
        `,
        { required: true },
      ).offenders,
    ).toEqual([
      'synthetic/RightSidebarInverted.tsx:7 data-host-id lacks explicit "" fallback for local host',
    ]);

    expect(
      findHostIdOffenders(
        "synthetic/RightSidebarOk.tsx",
        `
          export function GoodMemo(props: { host?: { hostId: string; isPrimary: boolean }; remote?: boolean }) {
            const contentHostAttr = createMemo(() => {
              if (props.host && !props.host.isPrimary) return props.host.hostId;
              return props.remote ? undefined : "";
            });
            return <div data-host-id={contentHostAttr()} />;
          }
        `,
        { required: true },
      ).offenders,
    ).toEqual([]);

    expect(
      findHostIdOffenders(
        "synthetic/Surfaces.tsx",
        `
          import { previewHostAttr, previewHostAttr as hostAttr } from "../../lib/media/filePreview";
          export function Sample(props: {
            hostId?: string;
            target?: { local: boolean; hostId?: string };
            ready?: boolean;
          }) {
            const wrappedPreview = createMemo(() => previewHostAttr(props.target));
            const coalescedInMemo = createMemo(() => {
              const host = previewHostAttr(props.target);
              return host ?? "";
            });
            return (
              <>
                <div data-host-id="" />
                <div data-host-id={props.hostId ?? ""} />
                <div data-host-id={previewHostAttr(props.target)} />
                <div data-host-id={hostAttr(props.target)} />
                <div data-host-id={wrappedPreview()} />
                <div data-host-id={props.target?.local ? "" : props.target?.hostId} />
                <div data-host-id />
                <div data-host-id="srv_gpu" />
                <div data-host-id={props.hostId} />
                <div data-host-id={someHelper("")} />
                <div data-host-id={previewHostAttr(props.target) ?? ""} />
                <div data-host-id={wrappedPreview() ?? ""} />
                <div data-host-id={coalescedInMemo()} />
                <div data-host-id={props.target?.local ? "" : (previewHostAttr(props.target) ?? "")} />
                <div data-host-id={props.target?.local ? undefined : (props.target?.hostId ?? "")} />
                <div data-host-id={props.ready && props.target?.local ? "" : (props.target?.hostId ?? undefined)} />
                <div data-host-id={props.ready ? undefined : ""} />
              </>
            );
          }
        `,
      ).offenders,
    ).toEqual([
      "synthetic/Surfaces.tsx:21 data-host-id has no value",
      'synthetic/Surfaces.tsx:22 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:23 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:24 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:25 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:26 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:27 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:28 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:29 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:30 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:31 data-host-id lacks explicit "" fallback for local host',
    ]);

    expect(
      findHostIdOffenders(
        "synthetic/UnimportedPreview.tsx",
        `
          export function BadPreview(props: { target?: { local: boolean } }) {
            return <div data-host-id={previewHostAttr(props.target)} />;
          }
        `,
      ).offenders,
    ).toEqual([
      'synthetic/UnimportedPreview.tsx:3 data-host-id lacks explicit "" fallback for local host',
    ]);
  });

  it("restricts lucide-solid/icons/copy imports in src/components to CopyIcon and its exact allowlist", () => {
    expect(findCopyIconImportOffenders(tsxFiles, sources, COPY_ICON_IMPORT_ALLOWLIST)).toEqual({
      offenders: [],
      stale: [],
    });

    const synthetic = new Map<string, string>([
      [
        "src/components/feature/BadCopy.tsx",
        `import Copy from "lucide-solid/icons/copy"; export const X = () => <Copy size={14} />;`,
      ],
      [
        "src/components/feature/TypeOnly.tsx",
        `import type Copy from "lucide-solid/icons/copy"; export type T = typeof Copy;`,
      ],
      [
        "src/components/design/Demo.tsx",
        `import Copy from "lucide-solid/icons/copy"; export const D = () => <Copy size={14} />;`,
      ],
      [
        "src/components/ui/CopyIcon.tsx",
        `import Copy from "lucide-solid/icons/copy"; export const CopyIcon = () => <Copy size={14} />;`,
      ],
    ]);
    expect(
      findCopyIconImportOffenders(
        [...synthetic.keys()],
        synthetic,
        new Set(["src/components/ui/CopyIcon.tsx", "src/components/feature/Stale.tsx"]),
      ),
    ).toEqual({
      offenders: ["src/components/feature/BadCopy.tsx"],
      stale: ["src/components/feature/Stale.tsx"],
    });
  });

  it("restricts data-arm on <Button> and <BaseButton> to ArmedButton and its exact allowlist", () => {
    expect(findArmedButtonOffenders(tsxFiles, sources, ARMED_BUTTON_ALLOWLIST)).toEqual({
      offenders: [],
      stale: [],
    });

    const synthetic = new Map<string, string>([
      [
        "src/components/feature/BadArm.tsx",
        `
          export function Sample() {
            return (
              <>
                <Button data-arm="del">Delete</Button>
                <BaseButton data-arm="rm">Remove</BaseButton>
                <Button role="menuitem" data-arm="menu">Menu delete</Button>
                <button role="menuitem" data-arm="raw">Raw menu</button>
                <StopButton data-arm="stop" />
              </>
            );
          }
        `,
      ],
      [
        "src/components/design/Demo.tsx",
        `export function Demo() { return <Button data-arm="demo">Delete</Button>; }`,
      ],
      [
        "src/components/ui/ArmedButton.tsx",
        `export function ArmedButton() { return <Button data-arm="ok">Delete</Button>; }`,
      ],
    ]);
    expect(
      findArmedButtonOffenders(
        [...synthetic.keys()],
        synthetic,
        new Set(["src/components/ui/ArmedButton.tsx", "src/components/feature/Stale.tsx"]),
      ),
    ).toEqual({
      offenders: [
        "src/components/feature/BadArm.tsx:5 <Button data-arm>",
        "src/components/feature/BadArm.tsx:6 <BaseButton data-arm>",
      ],
      stale: ["src/components/feature/Stale.tsx"],
    });
  });

  it('requires instantOpen on every <Popover role="menu">', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findMenuPopoverMotionOffenders(file, sources.get(file)!),
    );
    expect(offenders).toEqual([]);

    expect(
      findMenuPopoverMotionOffenders(
        "src/components/feature/BadMenu.tsx",
        `
          export function BadMenu() {
            return (
              <>
                <Popover role="menu" when={true} />
                <Popover role="menu" instantOpen={false} when={true} />
                <Popover role="menu" instantOpen={undefined} when={true} />
                <Popover role="menu" instantOpen when={true} />
                <Popover role="menu" instantOpen={true} when={true} />
                <Popover role="dialog" when={true} />
              </>
            );
          }
        `,
      ),
    ).toEqual([
      'src/components/feature/BadMenu.tsx:5 <Popover role="menu"> missing instantOpen',
      'src/components/feature/BadMenu.tsx:6 <Popover role="menu"> missing instantOpen',
      'src/components/feature/BadMenu.tsx:7 <Popover role="menu"> missing instantOpen',
    ]);
  });
});
