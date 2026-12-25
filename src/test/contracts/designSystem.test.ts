import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import {
  auditDesignSystem,
  diffAuditBaseline,
  summarizeAudit,
} from "../../../scripts/audit-design-system.mjs";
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

function unwrapParens(node: AstNode): AstNode {
  let current = node;
  while (current.type === "ParenthesizedExpression" && isNode(current.expression)) {
    current = current.expression;
  }
  return current;
}

function isSimpleRemoteTest(node: AstNode): boolean {
  const expr = unwrapParens(node);
  if (expr.type === "Identifier" && typeof expr.name === "string") {
    return /remote/i.test(expr.name);
  }
  if (
    expr.type === "MemberExpression" &&
    !expr.computed &&
    isNode(expr.property) &&
    expr.property.type === "Identifier" &&
    typeof expr.property.name === "string"
  ) {
    return /remote/i.test(expr.property.name);
  }
  return false;
}

function isSimpleNegatedRemoteTest(node: AstNode): boolean {
  const expr = unwrapParens(node);
  return (
    expr.type === "UnaryExpression" &&
    expr.operator === "!" &&
    isNode(expr.argument) &&
    isSimpleRemoteTest(expr.argument)
  );
}

function isDirectPreviewHostAttrCall(
  node: AstNode,
  previewHostAttrLocals: ReadonlySet<string>,
): boolean {
  const expr = unwrapParens(node);
  return (
    expr.type === "CallExpression" &&
    isNode(expr.callee) &&
    expr.callee.type === "Identifier" &&
    typeof expr.callee.name === "string" &&
    previewHostAttrLocals.has(expr.callee.name)
  );
}

function nodeReferencesPreview(
  node: AstNode,
  previewHostAttrLocals: ReadonlySet<string>,
  taintedNames: ReadonlySet<string>,
): boolean {
  if (previewHostAttrLocals.size === 0) return false;
  if (isDirectPreviewHostAttrCall(node, previewHostAttrLocals)) return true;
  if (node.type === "Identifier" && typeof node.name === "string") {
    return previewHostAttrLocals.has(node.name) || taintedNames.has(node.name);
  }
  if (node.type === "MemberExpression") {
    return (
      (isNode(node.object) &&
        nodeReferencesPreview(node.object, previewHostAttrLocals, taintedNames)) ||
      (node.computed === true &&
        isNode(node.property) &&
        nodeReferencesPreview(node.property, previewHostAttrLocals, taintedNames))
    );
  }
  if (node.type === "VariableDeclarator") {
    return (
      isNode(node.init) && nodeReferencesPreview(node.init, previewHostAttrLocals, taintedNames)
    );
  }
  if (node.type === "Property" || node.type === "ObjectProperty") {
    return (
      (isNode(node.value) &&
        nodeReferencesPreview(node.value, previewHostAttrLocals, taintedNames)) ||
      (node.computed === true &&
        isNode(node.key) &&
        nodeReferencesPreview(node.key, previewHostAttrLocals, taintedNames))
    );
  }
  if (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  ) {
    return (
      isNode(node.body) && nodeReferencesPreview(node.body, previewHostAttrLocals, taintedNames)
    );
  }
  return childNodes(node).some((child) =>
    nodeReferencesPreview(child, previewHostAttrLocals, taintedNames),
  );
}

function collectTaintedPreviewNames(
  program: AstNode,
  previewHostAttrLocals: ReadonlySet<string>,
): Set<string> {
  const tainted = new Set<string>();
  if (previewHostAttrLocals.size === 0) return tainted;
  const defs: Array<{ name: string; source: AstNode }> = [];
  walk(program, (node) => {
    if (
      node.type === "VariableDeclarator" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      typeof node.id.name === "string" &&
      isNode(node.init)
    ) {
      defs.push({ name: node.id.name, source: node.init });
    } else if (
      node.type === "AssignmentExpression" &&
      isNode(node.left) &&
      node.left.type === "Identifier" &&
      typeof node.left.name === "string" &&
      isNode(node.right)
    ) {
      defs.push({ name: node.left.name, source: node.right });
    } else if (
      node.type === "FunctionDeclaration" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      typeof node.id.name === "string" &&
      isNode(node.body)
    ) {
      defs.push({ name: node.id.name, source: node.body });
    }
  });
  let changed = true;
  while (changed) {
    changed = false;
    for (const def of defs) {
      if (tainted.has(def.name)) continue;
      if (nodeReferencesPreview(def.source, previewHostAttrLocals, tainted)) {
        tainted.add(def.name);
        changed = true;
      }
    }
  }
  return tainted;
}

function hasEmptyStringFallback(node: AstNode): boolean {
  if (node.type === "Literal") return node.value === "";
  if (node.type === "ParenthesizedExpression" && isNode(node.expression)) {
    return hasEmptyStringFallback(node.expression);
  }
  if (node.type === "LogicalExpression" && (node.operator === "??" || node.operator === "||")) {
    return isNode(node.right) && hasEmptyStringFallback(node.right);
  }
  if (node.type === "ConditionalExpression") {
    if (isNode(node.test) && isSimpleRemoteTest(node.test)) {
      return isNode(node.alternate) && hasEmptyStringFallback(node.alternate);
    }
    if (isNode(node.test) && isSimpleNegatedRemoteTest(node.test)) {
      return isNode(node.consequent) && hasEmptyStringFallback(node.consequent);
    }
    return (
      isNode(node.consequent) &&
      isNode(node.alternate) &&
      hasEmptyStringFallback(node.consequent) &&
      hasEmptyStringFallback(node.alternate)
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
    return isNode(first) && hasEmptyStringFallback(first);
  }
  if (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  ) {
    if (!isNode(node.body)) return false;
    if (node.body.type !== "BlockStatement") {
      return hasEmptyStringFallback(node.body);
    }
    const statements = Array.isArray(node.body.body) ? node.body.body : [];
    const returns: AstNode[] = [];
    walk(node.body, (child) => {
      if (child.type === "ReturnStatement") returns.push(child);
    });
    const lastReturn = [...statements]
      .reverse()
      .find((stmt): stmt is AstNode => isNode(stmt) && stmt.type === "ReturnStatement");
    if (!lastReturn || !isNode(lastReturn.argument)) return false;
    const hasBareUndefinedReturn = returns.some((stmt) => {
      if (stmt === lastReturn) return false;
      if (!isNode(stmt.argument)) return true;
      const arg = unwrapParens(stmt.argument);
      return (
        (arg.type === "Identifier" && arg.name === "undefined") ||
        (arg.type === "Literal" && arg.value === null)
      );
    });
    return !hasBareUndefinedReturn && hasEmptyStringFallback(lastReturn.argument);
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

  const taintedPreviewNames = collectTaintedPreviewNames(program, previewHostAttrLocals);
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
      if (isDirectPreviewHostAttrCall(expr, previewHostAttrLocals)) continue;
      if (!nodeReferencesPreview(expr, previewHostAttrLocals, taintedPreviewNames)) {
        if (hasEmptyStringFallback(expr)) continue;
        if (
          expr.type === "CallExpression" &&
          isNode(expr.callee) &&
          expr.callee.type === "Identifier" &&
          typeof expr.callee.name === "string" &&
          Array.isArray(expr.arguments) &&
          expr.arguments.length === 0
        ) {
          const target = bindings.get(expr.callee.name);
          if (
            target &&
            !nodeReferencesPreview(target, previewHostAttrLocals, taintedPreviewNames) &&
            hasEmptyStringFallback(target)
          ) {
            continue;
          }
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
    expect(
      offenders,
      "Use data-tooltip (rendered by TooltipHost in src/components/ui/TooltipHost.tsx) instead of native title= on HTML elements (iframe is the only allowed exception)",
    ).toEqual([]);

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
    expect(
      offenders,
      'Use BaseButton (src/components/ui/BaseButton.tsx) or Button (src/components/ui/Button.tsx) instead of raw <button disabled data-tooltip>; they switch to aria-disabled="true" so tooltips stay hoverable',
    ).toEqual([]);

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
    expect(
      offenders,
      "Use Kbd or ShortcutHint from src/components/ui/Kbd.tsx instead of raw <kbd> elements",
    ).toEqual([]);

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
    expect(
      totalChecked,
      "Expected at least one Lucide icon in src/components to verify the strokeWidth scale",
    ).toBeGreaterThan(0);
    expect(
      offenders,
      'Use the Lucide strokeWidth scale: 2 at <=12px, 17px, or Check (any size); 1.85 at 13-16px; 1.85 or 2 at 18px; 1.75 or 2 at 20px; 0 only with fill="currentColor"',
    ).toEqual([]);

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
    expect(
      totalChecked,
      "Expected at least one data-host-id attribute in src/components to verify host isolation",
    ).toBeGreaterThan(0);
    expect(
      offenders,
      'Add explicit "" fallback for primary host on data-host-id (or use previewHostAttr from src/lib/media/filePreview.ts for unresolved previews)',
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
          export function Sibling(props: { hostId?: string }) {
            const host = props.hostId;
            return <div data-host-id={host ?? ""} />;
          }
          export function Sample(props: {
            hostId?: string;
            target?: { local: boolean; hostId?: string };
            ready?: boolean;
          }) {
            const host = previewHostAttr(props.target);
            const aliasedPreview = previewHostAttr;
            const earlyUndefined = createMemo(() => {
              if (props.ready) return undefined;
              return "";
            });
            const wrappedPreview = createMemo(() => previewHostAttr(props.target));
            const mutatedPreview = createMemo(() => {
              let value = previewHostAttr(props.target);
              value ??= "";
              return value;
            });
            const shadowedPreview = createMemo(() => {
              const value = previewHostAttr(props.target);
              if (props.ready) {
                const value = previewHostAttr(props.target) ?? "";
                return value;
              }
              return value;
            });
            return (
              <>
                <div data-host-id="" />
                <div data-host-id={props.hostId ?? ""} />
                <div data-host-id={previewHostAttr(props.target)} />
                <div data-host-id={hostAttr(props.target)} />
                <div data-host-id />
                <div data-host-id="srv_gpu" />
                <div data-host-id={props.hostId} />
                <div data-host-id={someHelper("")} />
                <div data-host-id={previewHostAttr(props.target) ?? ""} />
                <div data-host-id={host ?? ""} />
                <div data-host-id={aliasedPreview(props.target) ?? ""} />
                <div data-host-id={earlyUndefined()} />
                <div data-host-id={wrappedPreview} />
                <div data-host-id={wrappedPreview()} />
                <div data-host-id={mutatedPreview()} />
                <div data-host-id={shadowedPreview()} />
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
      'synthetic/Surfaces.tsx:5 data-host-id lacks explicit "" fallback for local host',
      "synthetic/Surfaces.tsx:38 data-host-id has no value",
      'synthetic/Surfaces.tsx:39 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:40 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:41 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:42 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:43 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:44 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:45 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:46 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:47 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:48 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:49 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:50 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:51 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:52 data-host-id lacks explicit "" fallback for local host',
      'synthetic/Surfaces.tsx:53 data-host-id lacks explicit "" fallback for local host',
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
    const copyImports = findCopyIconImportOffenders(tsxFiles, sources, COPY_ICON_IMPORT_ALLOWLIST);
    expect(
      copyImports.offenders,
      "Use CopyIcon (src/components/ui/CopyIcon.tsx) or CopyButton (src/components/ui/CopyButton.tsx) instead of importing lucide-solid/icons/copy directly",
    ).toEqual([]);
    expect(
      copyImports.stale,
      "Remove stale entries from COPY_ICON_IMPORT_ALLOWLIST in src/test/contracts/designSystem.test.ts",
    ).toEqual([]);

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
    const armedButtons = findArmedButtonOffenders(tsxFiles, sources, ARMED_BUTTON_ALLOWLIST);
    expect(
      armedButtons.offenders,
      "Use ArmedButton or CompactArmedButton (src/components/ui/ArmedButton.tsx) with createArmConfirm (src/lib/interaction/confirm.ts) instead of <Button data-arm> or <BaseButton data-arm>",
    ).toEqual([]);
    expect(
      armedButtons.stale,
      "Remove stale entries from ARMED_BUTTON_ALLOWLIST in src/test/contracts/designSystem.test.ts",
    ).toEqual([]);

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
    expect(
      offenders,
      'Add instantOpen to <Popover role="menu"> (src/components/ui/Popover.tsx) so menu popovers open immediately without entry animation',
    ).toEqual([]);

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

  it("registers MiddleTruncate in docs/DESIGN_SYSTEM.md and guards translate=no on MiddleTruncate, BranchPill, and CopyPathButton", () => {
    const designDoc = readFileSync(path.join(ROOT, "docs/DESIGN_SYSTEM.md"), "utf8");
    const catalogMatch = /## Primitives Catalog[\s\S]*?(?=\n## )/.exec(designDoc);
    expect(
      catalogMatch?.[0],
      "docs/DESIGN_SYSTEM.md must list MiddleTruncate in Primitives Catalog",
    ).toContain("`MiddleTruncate`");

    const hasAttr = (file: string, name: string, value?: string) => {
      const code = sources.get(file);
      if (!code) return false;
      const { program } = parseTsx(file, code);
      let found = false;
      walk(program, (node) => {
        if (found || node.type !== "JSXOpeningElement") return;
        const attr = jsxAttributes(node).get(name);
        if (!attr) return;
        if (value === undefined || stringLiteral(attr) === value) found = true;
      });
      return found;
    };

    const rendersComponent = (file: string, component: string) => {
      const code = sources.get(file);
      if (!code) return false;
      const { program } = parseTsx(file, code);
      let found = false;
      walk(program, (node) => {
        if (found || node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
        if (node.name.type === "JSXIdentifier" && node.name.name === component) found = true;
      });
      return found;
    };

    expect(
      hasAttr("src/components/ui/MiddleTruncate.tsx", "translate", "no"),
      'MiddleTruncate must apply translate="no" automatically',
    ).toBe(true);
    expect(
      rendersComponent("src/components/git/BranchPill.tsx", "MiddleTruncate") ||
        hasAttr("src/components/git/BranchPill.tsx", "translate", "no"),
      'BranchPill must render MiddleTruncate (or apply translate="no")',
    ).toBe(true);
    expect(
      rendersComponent("src/components/ui/FileActions.tsx", "MiddleTruncate") ||
        hasAttr("src/components/ui/FileActions.tsx", "translate", "no"),
      'CopyPathButton in FileActions.tsx must render MiddleTruncate (or apply translate="no")',
    ).toBe(true);
  });

  it("ensures every ContextMenu action and onContextMenu surface has a non-right-click trigger", () => {
    const contextLib = readFileSync(path.join(ROOT, "src/lib/interaction/contextMenu.ts"), "utf8");
    const actionUnionMatch = /export type ContextMenuAction =([\s\S]*?);/.exec(contextLib);
    expect(actionUnionMatch).not.toBeNull();
    const declaredActions = [...actionUnionMatch![1].matchAll(/"([^"]+)"/g)]
      .map((match) => match[1])
      .sort();

    const auditedActionPaths: Readonly<Record<string, string>> = {
      "copy-code": "visible CopyButton in CodeBlock header + Shift+F10",
      "copy-message": "visible Copy button in TurnFooter + Shift+F10",
      "copy-path": "visible CopyPathButton in FilePreviewDialog/ImageLightbox + Shift+F10",
      "copy-thread-id": "keyboard Shift+F10 / ContextMenu key on focused ThreadLink",
      fork: "visible Fork button in TurnFooter + Shift+F10",
      "open-preview": "direct click / Enter on image or file link + Shift+F10",
      "open-thread": "visible Open thread button in ThreadPeekDialog + Cmd/Ctrl+Click + Shift+F10",
      "peek-thread": "direct click / Enter on ThreadLink + Shift+F10",
      reveal: "visible FileActionsMenu Reveal in Finder + Shift+F10",
      rewind: "visible Rewind button in TurnFooter + Shift+F10",
      "save-image": "visible Save button in ImageLightbox/StandaloneImage + Shift+F10",
    };

    expect(
      declaredActions,
      "Every ContextMenuAction must have a documented visible trigger or keyboard path in auditedActionPaths",
    ).toEqual(Object.keys(auditedActionPaths).sort());
    expect(contextLib).toContain('e.key === "ContextMenu"');
    expect(contextLib).toContain('e.key === "F10" && e.shiftKey');

    const auditedOnContextMenuFiles = new Set([
      "src/components/sidebar/ThreadList.tsx",
      "src/components/terminals/TerminalView.tsx",
    ]);
    const onContextMenuFiles: string[] = [];
    for (const file of tsxFiles) {
      if (!file.startsWith("src/components/") || file.startsWith("src/components/design/"))
        continue;
      const code = sources.get(file)!;
      if (!code.includes("onContextMenu")) continue;
      const { program } = parseTsx(file, code);
      let found = false;
      walk(program, (node) => {
        if (found || node.type !== "JSXOpeningElement") return;
        if (jsxAttributes(node).has("onContextMenu")) found = true;
      });
      if (found) onContextMenuFiles.push(file);
    }
    expect(
      onContextMenuFiles.filter((file) => !auditedOnContextMenuFiles.has(file)),
      "Every component adding onContextMenu must expose a visible trigger or keyboard path and be audited here",
    ).toEqual([]);

    const auditedProvideContextMenuFiles = new Set(["src/components/timeline/TimelineRow.tsx"]);
    const provideContextMenuFiles: string[] = [];
    for (const file of tsxFiles) {
      if (
        !file.startsWith("src/components/") ||
        file.startsWith("src/components/design/") ||
        file === "src/components/ui/ContextMenu.tsx"
      ) {
        continue;
      }
      const code = sources.get(file)!;
      if (!code.includes("provideContextMenu")) continue;
      provideContextMenuFiles.push(file);
    }
    expect(
      provideContextMenuFiles.filter((file) => !auditedProvideContextMenuFiles.has(file)),
      "Every component registering provideContextMenu must expose a visible trigger or keyboard focus path and be audited here",
    ).toEqual([]);
  });

  it("ratchets design-system drift ceilings so allowlists, raw buttons, ad-hoc color-mix, and single-caller variants cannot silently grow", () => {
    const CEILINGS = {
      zeroCallerStaticUnions: 30,
      singleCallerUnions: 51,
      singleCallerProps: 114,
      rawButtons: 71,
      nonTokenColorMix: 0,
      allowlistEntries: 50,
      allowlistCounts: {
        BACKDROP_FILTER_OWNER_ALLOWLIST: 10,
        RADIUS_FULL_BADGE_ALLOWLIST: 10,
        GLASS_WITHOUT_ON_GLASS_ALLOWLIST: 6,
        UNLAYERED_UI_FILES_ALLOWLIST: 6,
        INLINE_PROSE_RING_ALLOWLIST: 5,
        NON_TOKEN_FONT_SIZE_ALLOWLIST: 5,
        STATIC_DOT_ALLOWLIST: 5,
        SHEEN_GRADIENT_ALLOWLIST: 2,
        RAW_CUBIC_BEZIER_ALLOWLIST: 1,
      },
    };

    const summary = summarizeAudit(auditDesignSystem(ROOT));
    const diff = diffAuditBaseline(summary, CEILINGS);
    expect(
      diff.regressions,
      "Design-system drift exceeded checked-in ceilings; clean up the drift instead of raising ceilings (or ratchet ceilings downward as drift drops)",
    ).toEqual([]);

    const syntheticDiff = diffAuditBaseline(
      {
        zeroCallerStaticUnions: 28,
        singleCallerUnions: 52,
        singleCallerProps: 114,
        rawButtons: 73,
        nonTokenColorMix: 2,
        allowlistEntries: 51,
        allowlistCounts: { ...CEILINGS.allowlistCounts, STATIC_DOT_ALLOWLIST: 6 },
      },
      CEILINGS,
    );
    expect(syntheticDiff.regressions).toEqual([
      "singleCallerUnions: 51 -> 52 (+1)",
      "rawButtons: 71 -> 73 (+2)",
      "nonTokenColorMix: 0 -> 2 (+2)",
      "allowlistEntries: 50 -> 51 (+1)",
      "allowlist.STATIC_DOT_ALLOWLIST: 5 -> 6 (+1)",
    ]);
    expect(syntheticDiff.improvements).toEqual(["zeroCallerStaticUnions: 30 -> 28 (-2)"]);
  });
});
