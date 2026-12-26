import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import { auditDesignSystem, auditPrimitiveCatalog } from "../../../scripts/audit-design-system.mjs";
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

const RAW_COPY_IMPORT_ALLOWLIST = new Set([
  "src/components/timeline/TimelineRow.tsx",
  "src/components/timeline/VisualDialog.tsx",
  "src/components/ui/ContextMenu.tsx",
]);

const REQUIRED_HOST_ID_DIALOGS = new Set([
  "src/components/git/GitDialog.tsx",
  "src/components/terminals/TerminalDialog.tsx",
  "src/components/thread/ThreadPeekDialog.tsx",
  "src/components/timeline/FilePreviewDialog.tsx",
  "src/components/timeline/VisualDialog.tsx",
]);

const NON_HOST_CONTENT_DIALOG_ALLOWLIST = new Set([
  "src/components/thread/ArchiveWarningDialog.tsx",
  "src/components/timeline/RewindDialog.tsx",
]);

const STATIC_TOOLTIP_TAGS = new Set(["span", "div", "label", "p"]);

const STATIC_TOOLTIP_ALLOWLIST: Readonly<Record<string, number>> = {
  "src/components/composer/ComposerAttachments.tsx": 3,
  "src/components/git/CommitsPane.tsx": 3,
  "src/components/git/gitNav.tsx": 1,
  "src/components/rightSidebar/ActivityRows.tsx": 1,
  "src/components/rightSidebar/RightSidebar.tsx": 3,
  "src/components/settings/AboutView.tsx": 1,
  "src/components/settings/PrimaryHostCard.tsx": 2,
  "src/components/settings/SettingsNav.tsx": 1,
  "src/components/settings/schedules/ScheduleDetail.tsx": 1,
  "src/components/sidebar/UsageReportCard.tsx": 2,
  "src/components/timeline/OutOfQuotaCard.tsx": 1,
  "src/components/timeline/StatusRow.tsx": 1,
  "src/components/timeline/TurnFooter.tsx": 1,
};

const CONTROL_FLOW_TAGS = new Set(["Show", "For", "Keyed", "Switch", "Match", "Index"]);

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

function walkWithAncestors(
  node: AstNode,
  visit: (node: AstNode, ancestors: readonly AstNode[]) => void,
  ancestors: AstNode[] = [],
): void {
  visit(node, ancestors);
  ancestors.push(node);
  for (const child of childNodes(node)) walkWithAncestors(child, visit, ancestors);
  ancestors.pop();
}

function collectExprStringLiterals(expr: AstNode): {
  literals: string[];
  dynamic: boolean;
  hasEmptyBranch: boolean;
  hasEmptyStringBranch: boolean;
  hasNullishBranch: boolean;
} {
  const unwrapped = unwrapParens(expr);
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
    const empty = unwrapped.value.trim().length === 0;
    return {
      literals: [unwrapped.value],
      dynamic: false,
      hasEmptyBranch: empty,
      hasEmptyStringBranch: empty,
      hasNullishBranch: false,
    };
  }
  if (
    unwrapped.type === "Literal" &&
    (unwrapped.value === null || unwrapped.value === false || unwrapped.value === true)
  ) {
    const isNull = unwrapped.value === null;
    return {
      literals: [],
      dynamic: false,
      hasEmptyBranch: true,
      hasEmptyStringBranch: false,
      hasNullishBranch: isNull,
    };
  }
  if (unwrapped.type === "Identifier" && unwrapped.name === "undefined") {
    return {
      literals: [],
      dynamic: false,
      hasEmptyBranch: true,
      hasEmptyStringBranch: false,
      hasNullishBranch: true,
    };
  }
  if (
    unwrapped.type === "TemplateLiteral" &&
    Array.isArray(unwrapped.expressions) &&
    unwrapped.expressions.length === 0 &&
    Array.isArray(unwrapped.quasis)
  ) {
    const first = unwrapped.quasis[0] as
      | { value?: { cooked?: unknown; raw?: unknown } }
      | undefined;
    const text =
      typeof first?.value?.cooked === "string"
        ? first.value.cooked
        : typeof first?.value?.raw === "string"
          ? first.value.raw
          : null;
    if (text !== null) {
      const empty = text.trim().length === 0;
      return {
        literals: [text],
        dynamic: false,
        hasEmptyBranch: empty,
        hasEmptyStringBranch: empty,
        hasNullishBranch: false,
      };
    }
    return {
      literals: [],
      dynamic: false,
      hasEmptyBranch: true,
      hasEmptyStringBranch: true,
      hasNullishBranch: false,
    };
  }
  if (unwrapped.type === "TSAsExpression" && isNode(unwrapped.expression)) {
    return collectExprStringLiterals(unwrapped.expression);
  }
  if (unwrapped.type === "ConditionalExpression") {
    const fallback = {
      literals: [] as string[],
      dynamic: true,
      hasEmptyBranch: false,
      hasEmptyStringBranch: false,
      hasNullishBranch: false,
    };
    const left = isNode(unwrapped.consequent)
      ? collectExprStringLiterals(unwrapped.consequent)
      : fallback;
    const right = isNode(unwrapped.alternate)
      ? collectExprStringLiterals(unwrapped.alternate)
      : fallback;
    return {
      literals: [...left.literals, ...right.literals],
      dynamic: left.dynamic || right.dynamic,
      hasEmptyBranch: left.hasEmptyBranch || right.hasEmptyBranch,
      hasEmptyStringBranch: left.hasEmptyStringBranch || right.hasEmptyStringBranch,
      hasNullishBranch: left.hasNullishBranch || right.hasNullishBranch,
    };
  }
  if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&" && isNode(unwrapped.right)) {
      const right = collectExprStringLiterals(unwrapped.right);
      return {
        literals: right.literals,
        dynamic: right.dynamic,
        hasEmptyBranch: true,
        hasEmptyStringBranch: right.hasEmptyStringBranch,
        hasNullishBranch: true,
      };
    }
    const fallback = {
      literals: [] as string[],
      dynamic: true,
      hasEmptyBranch: false,
      hasEmptyStringBranch: false,
      hasNullishBranch: false,
    };
    const left = isNode(unwrapped.left) ? collectExprStringLiterals(unwrapped.left) : fallback;
    const right = isNode(unwrapped.right) ? collectExprStringLiterals(unwrapped.right) : fallback;
    if (unwrapped.operator === "??") {
      const hasEmptyStringBranch = left.hasEmptyStringBranch || right.hasEmptyStringBranch;
      const hasNullishBranch = right.hasNullishBranch;
      const hasOtherEmptyLeft =
        left.hasEmptyBranch && !left.hasNullishBranch && !left.hasEmptyStringBranch;
      return {
        literals: [...left.literals, ...right.literals],
        dynamic: left.dynamic || right.dynamic,
        hasEmptyBranch: hasEmptyStringBranch || hasNullishBranch || hasOtherEmptyLeft,
        hasEmptyStringBranch,
        hasNullishBranch,
      };
    }
    if (unwrapped.operator === "||") {
      return {
        literals: [...left.literals, ...right.literals],
        dynamic: left.dynamic || right.dynamic,
        hasEmptyBranch: right.hasEmptyBranch,
        hasEmptyStringBranch: right.hasEmptyStringBranch,
        hasNullishBranch: right.hasNullishBranch,
      };
    }
    return {
      literals: [...left.literals, ...right.literals],
      dynamic: left.dynamic || right.dynamic,
      hasEmptyBranch: left.hasEmptyBranch || right.hasEmptyBranch,
      hasEmptyStringBranch: left.hasEmptyStringBranch || right.hasEmptyStringBranch,
      hasNullishBranch: left.hasNullishBranch || right.hasNullishBranch,
    };
  }
  return {
    literals: [],
    dynamic: true,
    hasEmptyBranch: false,
    hasEmptyStringBranch: false,
    hasNullishBranch: false,
  };
}

function attrStringBranches(attr: AstNode | undefined): {
  literals: string[];
  dynamic: boolean;
  hasEmptyBranch: boolean;
} {
  const value = attr?.value;
  if (!isNode(value)) return { literals: [], dynamic: false, hasEmptyBranch: true };
  if (value.type === "Literal" && typeof value.value === "string") {
    return {
      literals: [value.value],
      dynamic: false,
      hasEmptyBranch: value.value.trim().length === 0,
    };
  }
  if (value.type === "JSXExpressionContainer" && isNode(value.expression)) {
    return collectExprStringLiterals(value.expression);
  }
  return { literals: [], dynamic: true, hasEmptyBranch: false };
}

function isNullishFallbackExpr(expr: AstNode): boolean {
  const unwrapped = unwrapParens(expr);
  return (
    (unwrapped.type === "Identifier" && unwrapped.name === "undefined") ||
    (unwrapped.type === "Literal" && unwrapped.value === null)
  );
}

function exprSource(code: string, node: AstNode): string {
  return code.slice(node.start, node.end).replace(/\s+/g, " ").trim();
}

function isNonEmptyAccessibleNameAttr(
  attr: AstNode | undefined,
  code: string,
  popoverWhenAttr?: AstNode,
): boolean {
  if (!attr) return false;
  const value = attr.value;
  if (!isNode(value)) return false;
  if (value.type === "Literal") {
    return typeof value.value === "string" && value.value.trim().length > 0;
  }
  if (value.type === "JSXExpressionContainer" && isNode(value.expression)) {
    const expr = unwrapParens(value.expression);
    if (
      popoverWhenAttr &&
      isNode(popoverWhenAttr.value) &&
      popoverWhenAttr.value.type === "JSXExpressionContainer" &&
      isNode(popoverWhenAttr.value.expression) &&
      expr.type === "ConditionalExpression" &&
      isNode(expr.test) &&
      isNode(expr.consequent) &&
      isNode(expr.alternate) &&
      isNullishFallbackExpr(expr.alternate) &&
      exprSource(code, unwrapParens(expr.test)) ===
        exprSource(code, unwrapParens(popoverWhenAttr.value.expression))
    ) {
      const consequent = collectExprStringLiterals(expr.consequent);
      return !consequent.hasEmptyBranch && (consequent.dynamic || consequent.literals.length > 0);
    }
    const { literals, dynamic, hasEmptyBranch } = collectExprStringLiterals(expr);
    if (hasEmptyBranch) return false;
    return dynamic || literals.length > 0;
  }
  return true;
}

function isAriaHiddenTrue(attr: AstNode | undefined): boolean {
  if (!attr) return false;
  const value = attr.value;
  if (value === null || value === undefined) return true;
  if (!isNode(value)) return false;
  if (value.type === "Literal") return value.value === "true" || value.value === true;
  if (value.type === "JSXExpressionContainer" && isNode(value.expression)) {
    const expr = unwrapParens(value.expression);
    return expr.type === "Literal" && (expr.value === true || expr.value === "true");
  }
  return false;
}

function jsxTagName(opening: AstNode): string | null {
  if (!isNode(opening.name) || opening.name.type !== "JSXIdentifier") return null;
  return typeof opening.name.name === "string" ? opening.name.name : null;
}

function findTextareaComboboxOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement" || jsxTagName(node) !== "textarea") return;
    const roleAttr = jsxAttributes(node).get("role");
    if (!roleAttr) return;
    if (attrStringBranches(roleAttr).literals.includes("combobox")) {
      offenders.push(`${file}:${lineAt(code, node.start)} <textarea role="combobox">`);
    }
  });
  return offenders;
}

function findUnnamedMenuOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walk(program, (node) => {
    if (node.type !== "JSXOpeningElement") return;
    const tag = jsxTagName(node);
    if (tag !== "Popover" && tag !== "MenuPopover" && tag !== "div") return;
    const attrs = jsxAttributes(node);
    const isMenu =
      tag === "MenuPopover" || attrStringBranches(attrs.get("role")).literals.includes("menu");
    if (!isMenu) return;
    const whenAttr = tag === "Popover" || tag === "MenuPopover" ? attrs.get("when") : undefined;
    if (
      !isNonEmptyAccessibleNameAttr(attrs.get("aria-label"), code, whenAttr) &&
      !isNonEmptyAccessibleNameAttr(attrs.get("aria-labelledby"), code, whenAttr)
    ) {
      offenders.push(
        tag === "MenuPopover"
          ? `${file}:${lineAt(code, node.start)} <MenuPopover>`
          : `${file}:${lineAt(code, node.start)} <${tag} role="menu">`,
      );
    }
  });
  return offenders;
}

function findRawCopyImportOffenders(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const file of files) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    const code = sources.get(file);
    if (!code || (!code.includes("copyText") && !code.includes("copyPendingText"))) continue;
    const { module } = parseTsx(file, code);
    const importsRawCopy = module.staticImports.some((imp) =>
      imp.entries.some(
        (entry) =>
          !entry.isType &&
          entry.importName.kind === "Name" &&
          (entry.importName.name === "copyText" || entry.importName.name === "copyPendingText"),
      ),
    );
    if (!importsRawCopy) continue;
    if (allowlist.has(file)) used.add(file);
    else offenders.push(file);
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

function isActiveAriaLive(attr: AstNode | undefined): boolean {
  if (!attr) return false;
  const { literals, dynamic } = attrStringBranches(attr);
  if (dynamic) return true;
  return literals.some((lit) => lit !== "" && lit !== "off");
}

function findLiveInsideAriaHiddenOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walkWithAncestors(program, (node, ancestors) => {
    if (node.type !== "JSXOpeningElement") return;
    const tag = jsxTagName(node);
    if (!tag) return;
    const attrs = jsxAttributes(node);
    const isLive =
      tag === "BusyLabel" ||
      attrStringBranches(attrs.get("role")).literals.includes("status") ||
      isActiveAriaLive(attrs.get("aria-live"));
    if (!isLive) return;
    const hiddenSelf = isAriaHiddenTrue(attrs.get("aria-hidden"));
    const hiddenAncestor = ancestors.some(
      (anc) =>
        anc.type === "JSXElement" &&
        isNode(anc.openingElement) &&
        isAriaHiddenTrue(jsxAttributes(anc.openingElement).get("aria-hidden")),
    );
    if (hiddenSelf || hiddenAncestor) {
      offenders.push(`${file}:${lineAt(code, node.start)} <${tag}> inside aria-hidden="true"`);
    }
  });
  return offenders;
}

function dialogHasContentMarkers(file: string, code: string): boolean {
  const { program } = parseTsx(file, code);
  let found = false;
  walk(program, (node) => {
    if (found || node.type !== "JSXOpeningElement") return;
    const tag = jsxTagName(node);
    if (tag === "Markdown" || tag === "FileDiff" || tag === "TerminalCanvas") {
      found = true;
      return;
    }
    const selectable = jsxAttributes(node).get("data-selectable");
    if (selectable && attrStringBranches(selectable).literals.includes("true")) {
      found = true;
    }
  });
  return found;
}

function findContentDialogHostIdOffenders(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
  requiredDialogs: ReadonlySet<string>,
  nonHostAllowlist: ReadonlySet<string>,
): { offenders: string[]; staleAllowlist: string[] } {
  const offenders: string[] = [];
  const usedAllowlist = new Set<string>();
  const fileSet = new Set(files);
  for (const required of requiredDialogs) {
    if (!fileSet.has(required) || !sources.has(required)) {
      offenders.push(`${required}: required dialog not found`);
    }
  }
  for (const file of files) {
    if (
      !file.startsWith("src/components/") ||
      file.startsWith("src/components/design/") ||
      !file.endsWith("Dialog.tsx")
    ) {
      continue;
    }
    const code = sources.get(file)!;
    const isRequired = requiredDialogs.has(file) || dialogHasContentMarkers(file, code);
    if (!isRequired) continue;
    const result = findHostIdOffenders(file, code, { required: true });
    if (result.offenders.length === 0) continue;
    if (nonHostAllowlist.has(file)) usedAllowlist.add(file);
    else offenders.push(...result.offenders);
  }
  return {
    offenders,
    staleAllowlist: [...nonHostAllowlist].filter((entry) => !usedAllowlist.has(entry)),
  };
}

function enclosingSemanticJsxElement(
  ancestors: readonly AstNode[],
  selfOpening: AstNode,
): AstNode | null {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc?.type !== "JSXElement" || !isNode(anc.openingElement)) continue;
    if (anc.openingElement === selfOpening) continue;
    const tag = jsxTagName(anc.openingElement);
    if (tag && CONTROL_FLOW_TAGS.has(tag)) continue;
    return anc;
  }
  return null;
}

function attrRawSource(attr: AstNode | undefined, code: string): string | null {
  if (!attr || !isNode(attr.value)) return null;
  if (attr.value.type === "Literal" && typeof attr.value.value === "string") {
    return JSON.stringify(attr.value.value);
  }
  if (attr.value.type === "JSXExpressionContainer" && isNode(attr.value.expression)) {
    return exprSource(code, unwrapParens(attr.value.expression));
  }
  return null;
}

function findEnclosingRoleAncestor(
  ancestors: readonly AstNode[],
  selfOpening: AstNode,
  targetRoles: ReadonlySet<string>,
  stopRoles: ReadonlySet<string>,
): { element: AstNode; role: string } | null {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc?.type !== "JSXElement" || !isNode(anc.openingElement)) continue;
    if (anc.openingElement === selfOpening) continue;
    const tag = jsxTagName(anc.openingElement);
    if (tag && CONTROL_FLOW_TAGS.has(tag)) continue;
    const roles =
      tag === "MenuPopover"
        ? ["menu"]
        : attrStringBranches(jsxAttributes(anc.openingElement).get("role")).literals;
    const matched = roles.find((r) => targetRoles.has(r));
    if (matched) return { element: anc, role: matched };
    if (roles.some((r) => stopRoles.has(r))) return null;
  }
  return null;
}

const ALERT_DISALLOWED_ANCESTOR_ROLES = new Set(["option", "menu", "listbox"]);
const DIALOG_BOUNDARY_ROLES = new Set(["dialog", "alertdialog"]);
const LISTBOX_ONLY_ROLES = new Set(["listbox"]);
const LISTBOX_GROUP_STOP_ROLES = new Set(["dialog", "alertdialog", "option"]);
const ALLOWED_LISTBOX_GROUP_CHILD_ROLES = new Set(["option", "presentation", "none"]);

function findAlertInMenuOrListboxAndPopoverListboxOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walkWithAncestors(program, (node, ancestors) => {
    if (node.type !== "JSXOpeningElement") return;
    const tag = jsxTagName(node);
    if (!tag) return;
    const attrs = jsxAttributes(node);

    const isAlert =
      tag === "ErrorBanner" || attrStringBranches(attrs.get("role")).literals.includes("alert");
    if (isAlert) {
      const ancestor = findEnclosingRoleAncestor(
        ancestors,
        node,
        ALERT_DISALLOWED_ANCESTOR_ROLES,
        DIALOG_BOUNDARY_ROLES,
      );
      if (ancestor) {
        offenders.push(
          `${file}:${lineAt(code, node.start)} <${tag}> inside role="${ancestor.role}"`,
        );
      }
    }

    if (tag === "div") {
      const parent = enclosingSemanticJsxElement(ancestors, node);
      if (
        parent &&
        isNode(parent.openingElement) &&
        attrStringBranches(jsxAttributes(parent.openingElement).get("role")).literals.includes(
          "group",
        )
      ) {
        const parentIdx = ancestors.lastIndexOf(parent);
        const listboxAncestor = findEnclosingRoleAncestor(
          parentIdx >= 0 ? ancestors.slice(0, parentIdx) : ancestors,
          parent.openingElement,
          LISTBOX_ONLY_ROLES,
          LISTBOX_GROUP_STOP_ROLES,
        );
        if (listboxAncestor) {
          const ownRoleBranches = attrStringBranches(attrs.get("role"));
          const isValidChildRole =
            !ownRoleBranches.dynamic &&
            !ownRoleBranches.hasEmptyBranch &&
            ownRoleBranches.literals.length > 0 &&
            ownRoleBranches.literals.every((r) => ALLOWED_LISTBOX_GROUP_CHILD_ROLES.has(r));
          const isHidden = isAriaHiddenTrue(attrs.get("aria-hidden"));
          const groupLabelledBy = attrRawSource(
            jsxAttributes(parent.openingElement).get("aria-labelledby"),
            code,
          );
          const ownId = attrRawSource(attrs.get("id"), code);
          const isGroupHeading = Boolean(groupLabelledBy && ownId && groupLabelledBy === ownId);
          if (!isValidChildRole && !isHidden && !isGroupHeading) {
            offenders.push(
              `${file}:${lineAt(code, node.start)} non-option <div> inside role="group" in role="listbox"`,
            );
          }
        }
      }
    }

    if (tag === "Popover" && attrStringBranches(attrs.get("role")).literals.includes("listbox")) {
      const parentEl = ancestors.at(-1);
      if (parentEl?.type !== "JSXElement") return;
      let wrapsNonOptionChrome = false;
      walk(parentEl, (desc) => {
        if (wrapsNonOptionChrome || desc === node || desc.type !== "JSXOpeningElement") return;
        const dTag = jsxTagName(desc);
        if (!dTag || CONTROL_FLOW_TAGS.has(dTag)) return;
        const dAttrs = jsxAttributes(desc);
        const dRoles = attrStringBranches(dAttrs.get("role")).literals;
        if (
          POPOVER_LISTBOX_NON_OPTION_TAGS.has(dTag) ||
          dRoles.includes("status") ||
          dRoles.includes("alert")
        ) {
          wrapsNonOptionChrome = true;
        }
      });
      if (wrapsNonOptionChrome) {
        offenders.push(
          `${file}:${lineAt(code, node.start)} <Popover role="listbox"> wrapping non-option chrome`,
        );
      }
    }
  });
  return offenders;
}

function isDynamicRovingRoleAttr(
  attr: AstNode | undefined,
  requireRovingOrOpaque: boolean,
): boolean {
  if (!attr || !isNode(attr.value) || attr.value.type !== "JSXExpressionContainer") return false;
  if (!isNode(attr.value.expression)) return false;
  const expr = unwrapParens(attr.value.expression);
  if (expr.type === "Literal") return false;
  if (!requireRovingOrOpaque) return true;
  const { literals, dynamic } = collectExprStringLiterals(expr);
  return dynamic || literals.some((lit) => ROVING_WIDGET_ROLES.has(lit));
}

const INTERACTIVE_FOR_SURFACE_TAGS = new Set([
  "PickerList",
  "MenuPopover",
  "Popover",
  "PromptCard",
]);

const MUTATING_ARRAY_METHODS = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

function unwrapStaticTypeWrappers(node: AstNode): AstNode {
  let current = node;
  while (
    (current.type === "ParenthesizedExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression") &&
    isNode(current.expression)
  ) {
    current = current.expression;
  }
  return current;
}

function isStaticConstValue(node: AstNode): boolean {
  const expr = unwrapStaticTypeWrappers(node);
  if (expr.type === "Literal") return true;
  if (expr.type === "Identifier" && expr.name === "undefined") return true;
  if (
    expr.type === "UnaryExpression" &&
    (expr.operator === "-" || expr.operator === "+") &&
    isNode(expr.argument)
  ) {
    const inner = unwrapStaticTypeWrappers(expr.argument);
    return inner.type === "Literal" && typeof inner.value === "number";
  }
  if (
    expr.type === "TemplateLiteral" &&
    Array.isArray(expr.expressions) &&
    expr.expressions.length === 0
  ) {
    return true;
  }
  if (expr.type === "ArrayExpression" && Array.isArray(expr.elements)) {
    return expr.elements.every(
      (el) => isNode(el) && el.type !== "SpreadElement" && isStaticConstValue(el),
    );
  }
  if (expr.type === "ObjectExpression" && Array.isArray(expr.properties)) {
    return expr.properties.every(
      (prop) =>
        isNode(prop) &&
        prop.type === "Property" &&
        prop.kind === "init" &&
        !prop.computed &&
        !prop.method &&
        isNode(prop.value) &&
        isStaticConstValue(prop.value),
    );
  }
  return false;
}

function isStaticConstArrayLiteral(node: AstNode): boolean {
  const expr = unwrapStaticTypeWrappers(node);
  if (expr.type === "ArrayExpression") return isStaticConstValue(expr);
  if (
    expr.type === "CallExpression" &&
    isNode(expr.callee) &&
    expr.callee.type === "MemberExpression" &&
    !expr.callee.computed &&
    isNode(expr.callee.object) &&
    expr.callee.object.type === "Identifier" &&
    expr.callee.object.name === "Object" &&
    isNode(expr.callee.property) &&
    expr.callee.property.type === "Identifier" &&
    expr.callee.property.name === "freeze" &&
    Array.isArray(expr.arguments) &&
    expr.arguments.length === 1 &&
    isNode(expr.arguments[0])
  ) {
    return isStaticConstArrayLiteral(expr.arguments[0]);
  }
  return false;
}

function collectPatternNames(pattern: AstNode, names: Set<string>): void {
  if (pattern.type === "Identifier" && typeof pattern.name === "string") {
    names.add(pattern.name);
    return;
  }
  if (pattern.type === "AssignmentPattern" && isNode(pattern.left)) {
    collectPatternNames(pattern.left, names);
    return;
  }
  if (pattern.type === "RestElement" && isNode(pattern.argument)) {
    collectPatternNames(pattern.argument, names);
    return;
  }
  if (pattern.type === "ArrayPattern" && Array.isArray(pattern.elements)) {
    for (const el of pattern.elements) {
      if (isNode(el)) collectPatternNames(el, names);
    }
    return;
  }
  if (pattern.type === "ObjectPattern" && Array.isArray(pattern.properties)) {
    for (const prop of pattern.properties) {
      if (!isNode(prop)) continue;
      if (prop.type === "RestElement" && isNode(prop.argument)) {
        collectPatternNames(prop.argument, names);
      } else if (prop.type === "Property" && isNode(prop.value)) {
        collectPatternNames(prop.value, names);
      }
    }
  }
}

function isShadowedInAncestors(name: string, ancestors: readonly AstNode[]): boolean {
  for (let i = ancestors.length - 1; i >= 1; i--) {
    const anc = ancestors[i];
    if (!anc) continue;
    if (
      anc.type === "FunctionDeclaration" ||
      anc.type === "FunctionExpression" ||
      anc.type === "ArrowFunctionExpression"
    ) {
      if (Array.isArray(anc.params)) {
        const paramNames = new Set<string>();
        for (const param of anc.params) {
          if (isNode(param)) collectPatternNames(param, paramNames);
        }
        if (paramNames.has(name)) return true;
      }
    } else if (anc.type === "BlockStatement" && Array.isArray(anc.body)) {
      const blockNames = new Set<string>();
      for (const stmt of anc.body) {
        if (!isNode(stmt)) continue;
        if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
          for (const decl of stmt.declarations) {
            if (isNode(decl) && decl.type === "VariableDeclarator" && isNode(decl.id)) {
              collectPatternNames(decl.id, blockNames);
            }
          }
        } else if (
          stmt.type === "FunctionDeclaration" &&
          isNode(stmt.id) &&
          stmt.id.type === "Identifier" &&
          typeof stmt.id.name === "string"
        ) {
          blockNames.add(stmt.id.name);
        }
      }
      if (blockNames.has(name)) return true;
    } else if (anc.type === "CatchClause" && isNode(anc.param)) {
      const catchNames = new Set<string>();
      collectPatternNames(anc.param, catchNames);
      if (catchNames.has(name)) return true;
    }
  }
  return false;
}

function solidForTagsForModule(module: ReturnType<typeof parseTsx>["module"]): Set<string> {
  const tags = new Set<string>();
  let forBoundElsewhere = false;
  for (const imp of module.staticImports) {
    const fromSolid = imp.moduleRequest.value === "solid-js";
    for (const entry of imp.entries) {
      if (entry.isType) continue;
      if (fromSolid && entry.importName.kind === "Name" && entry.importName.name === "For") {
        tags.add(entry.localName.value);
      } else if (entry.localName.value === "For") {
        forBoundElsewhere = true;
      }
    }
  }
  if (tags.size === 0 && !forBoundElsewhere) tags.add("For");
  return tags;
}

function memberRootIdentifier(node: AstNode): string | null {
  let current = unwrapStaticTypeWrappers(node);
  while (current.type === "MemberExpression" && isNode(current.object)) {
    current = unwrapStaticTypeWrappers(current.object);
  }
  return current.type === "Identifier" && typeof current.name === "string" ? current.name : null;
}

function resolveRelativeTsxImport(
  fromFile: string,
  specifier: string,
  fileSet: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  for (const cand of [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`]) {
    if (fileSet.has(cand)) return cand;
  }
  return null;
}

function extractLazyImportTarget(
  expr: AstNode,
  fromFile: string,
  fileSet: ReadonlySet<string>,
  lazyLoaders: ReadonlyMap<string, string>,
): { file: string; exported: string } | null {
  const unwrapped = unwrapStaticTypeWrappers(expr);
  if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
    const target = lazyLoaders.get(unwrapped.name);
    return target ? { file: target, exported: "default" } : null;
  }
  const body = extractSingleReturnExpr(unwrapped);
  if (!body) return null;
  if (
    body.type === "ImportExpression" &&
    isNode(body.source) &&
    body.source.type === "Literal" &&
    typeof body.source.value === "string"
  ) {
    const target = resolveRelativeTsxImport(fromFile, body.source.value, fileSet);
    return target ? { file: target, exported: "default" } : null;
  }
  if (
    body.type === "CallExpression" &&
    isNode(body.callee) &&
    body.callee.type === "MemberExpression" &&
    !body.callee.computed &&
    isNode(body.callee.property) &&
    body.callee.property.type === "Identifier" &&
    body.callee.property.name === "then" &&
    isNode(body.callee.object) &&
    body.callee.object.type === "ImportExpression" &&
    isNode(body.callee.object.source) &&
    body.callee.object.source.type === "Literal" &&
    typeof body.callee.object.source.value === "string"
  ) {
    const target = resolveRelativeTsxImport(fromFile, body.callee.object.source.value, fileSet);
    if (!target) return null;
    let exported = "default";
    const thenFn =
      Array.isArray(body.arguments) && isNode(body.arguments[0])
        ? extractSingleReturnExpr(body.arguments[0])
        : null;
    if (thenFn?.type === "ObjectExpression" && Array.isArray(thenFn.properties)) {
      for (const prop of thenFn.properties) {
        if (
          isNode(prop) &&
          prop.type === "Property" &&
          !prop.computed &&
          isNode(prop.key) &&
          prop.key.type === "Identifier" &&
          prop.key.name === "default" &&
          isNode(prop.value) &&
          prop.value.type === "MemberExpression" &&
          !prop.value.computed &&
          isNode(prop.value.property) &&
          prop.value.property.type === "Identifier" &&
          typeof prop.value.property.name === "string"
        ) {
          exported = prop.value.property.name;
        }
      }
    }
    return { file: target, exported };
  }
  return null;
}

interface ParsedSurfaceFile {
  readonly file: string;
  readonly code: string;
  readonly program: AstNode;
  readonly solidForTags: ReadonlySet<string>;
  readonly moduleConstArrays: Set<string>;
  readonly components: ReadonlyMap<string, AstNode>;
  readonly fnAncestors: ReadonlyMap<AstNode, readonly AstNode[]>;
  readonly imports: ReadonlyMap<string, { file: string; exported: string }>;
  readonly exports: ReadonlyMap<
    string,
    { kind: "local"; name: string } | { kind: "reexport"; file: string; exported: string }
  >;
}

function isFunctionNode(node: AstNode): boolean {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

function resolveLocalFunctionInAncestors(
  name: string,
  ancestors: readonly AstNode[],
): AstNode | null {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (!anc || (anc.type !== "BlockStatement" && anc.type !== "Program")) continue;
    const stmts = Array.isArray(anc.body) ? anc.body : [];
    for (const rawStmt of stmts) {
      if (!isNode(rawStmt)) continue;
      const stmt =
        (rawStmt.type === "ExportNamedDeclaration" ||
          rawStmt.type === "ExportDefaultDeclaration") &&
        isNode(rawStmt.declaration)
          ? rawStmt.declaration
          : rawStmt;
      if (
        stmt.type === "FunctionDeclaration" &&
        isNode(stmt.id) &&
        stmt.id.type === "Identifier" &&
        stmt.id.name === name
      ) {
        return stmt;
      }
      if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
        for (const decl of stmt.declarations) {
          if (
            isNode(decl) &&
            decl.type === "VariableDeclarator" &&
            isNode(decl.id) &&
            decl.id.type === "Identifier" &&
            decl.id.name === name &&
            isNode(decl.init)
          ) {
            const init = unwrapStaticTypeWrappers(decl.init);
            if (isFunctionNode(init)) return init;
          }
        }
      }
    }
  }
  return null;
}

function parseSurfaceFile(
  file: string,
  code: string,
  fileSet: ReadonlySet<string>,
): ParsedSurfaceFile {
  const { program, module } = parseTsx(file, code);
  const solidForTags = solidForTagsForModule(module);
  const moduleConstArrays = new Set<string>();
  const components = new Map<string, AstNode>();
  const fnAncestors = new Map<AstNode, readonly AstNode[]>();
  const imports = new Map<string, { file: string; exported: string }>();
  const exports = new Map<
    string,
    { kind: "local"; name: string } | { kind: "reexport"; file: string; exported: string }
  >();
  const lazyLoaders = new Map<string, string>();

  walkWithAncestors(program, (node, ancestors) => {
    if (isFunctionNode(node)) fnAncestors.set(node, [...ancestors]);
  });

  for (const imp of module.staticImports) {
    const target = resolveRelativeTsxImport(file, imp.moduleRequest.value, fileSet);
    if (!target) continue;
    for (const entry of imp.entries) {
      if (entry.isType) continue;
      if (entry.importName.kind === "Name" && entry.importName.name !== null) {
        imports.set(entry.localName.value, { file: target, exported: entry.importName.name });
      } else if (entry.importName.kind === "Default") {
        imports.set(entry.localName.value, { file: target, exported: "default" });
      }
    }
  }

  const topLevelStmts = Array.isArray(program.body) ? program.body : [];
  for (const rawStmt of topLevelStmts) {
    if (!isNode(rawStmt)) continue;
    if (rawStmt.type === "ExportNamedDeclaration" && !isNode(rawStmt.declaration)) {
      const target =
        isNode(rawStmt.source) &&
        rawStmt.source.type === "Literal" &&
        typeof rawStmt.source.value === "string"
          ? resolveRelativeTsxImport(file, rawStmt.source.value, fileSet)
          : null;
      const specifiers = Array.isArray(rawStmt.specifiers) ? rawStmt.specifiers : [];
      for (const spec of specifiers) {
        if (
          !isNode(spec) ||
          spec.type !== "ExportSpecifier" ||
          !isNode(spec.local) ||
          spec.local.type !== "Identifier" ||
          typeof spec.local.name !== "string" ||
          !isNode(spec.exported) ||
          spec.exported.type !== "Identifier" ||
          typeof spec.exported.name !== "string"
        ) {
          continue;
        }
        if (target) {
          exports.set(spec.exported.name, {
            kind: "reexport",
            file: target,
            exported: spec.local.name,
          });
        } else {
          exports.set(spec.exported.name, { kind: "local", name: spec.local.name });
        }
      }
      continue;
    }

    const isExportNamed = rawStmt.type === "ExportNamedDeclaration";
    const isExportDefault = rawStmt.type === "ExportDefaultDeclaration";
    const stmt =
      (isExportNamed || isExportDefault) && isNode(rawStmt.declaration)
        ? rawStmt.declaration
        : rawStmt;

    if (isExportDefault && stmt.type === "Identifier" && typeof stmt.name === "string") {
      exports.set("default", { kind: "local", name: stmt.name });
      continue;
    }

    if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
      for (const decl of stmt.declarations) {
        if (
          !isNode(decl) ||
          decl.type !== "VariableDeclarator" ||
          !isNode(decl.id) ||
          decl.id.type !== "Identifier" ||
          typeof decl.id.name !== "string" ||
          !isNode(decl.init)
        ) {
          continue;
        }
        const name = decl.id.name;
        if (stmt.kind === "const" && isStaticConstArrayLiteral(decl.init)) {
          moduleConstArrays.add(name);
        }
        const loaderBody = extractSingleReturnExpr(decl.init);
        if (
          loaderBody?.type === "ImportExpression" &&
          isNode(loaderBody.source) &&
          loaderBody.source.type === "Literal" &&
          typeof loaderBody.source.value === "string"
        ) {
          const target = resolveRelativeTsxImport(file, loaderBody.source.value, fileSet);
          if (target) lazyLoaders.set(name, target);
        }
        const init = unwrapStaticTypeWrappers(decl.init);
        if (
          init.type === "CallExpression" &&
          isNode(init.callee) &&
          init.callee.type === "Identifier" &&
          init.callee.name === "lazy" &&
          Array.isArray(init.arguments) &&
          isNode(init.arguments[0])
        ) {
          const lazyRef = extractLazyImportTarget(init.arguments[0], file, fileSet, lazyLoaders);
          if (lazyRef) imports.set(name, lazyRef);
        }
        if (isFunctionNode(init)) {
          components.set(name, init);
          if (isExportNamed) exports.set(name, { kind: "local", name });
          if (isExportDefault) exports.set("default", { kind: "local", name });
        }
      }
    } else if (
      stmt.type === "FunctionDeclaration" &&
      isNode(stmt.id) &&
      stmt.id.type === "Identifier" &&
      typeof stmt.id.name === "string"
    ) {
      components.set(stmt.id.name, stmt);
      if (isExportNamed) exports.set(stmt.id.name, { kind: "local", name: stmt.id.name });
      if (isExportDefault) exports.set("default", { kind: "local", name: stmt.id.name });
    }
  }

  if (moduleConstArrays.size > 0) {
    walk(program, (node) => {
      if (node.type === "AssignmentExpression" && isNode(node.left)) {
        const root = memberRootIdentifier(node.left);
        if (root && moduleConstArrays.has(root)) moduleConstArrays.delete(root);
      } else if (
        node.type === "CallExpression" &&
        isNode(node.callee) &&
        node.callee.type === "MemberExpression" &&
        !node.callee.computed &&
        isNode(node.callee.object) &&
        isNode(node.callee.property) &&
        node.callee.property.type === "Identifier" &&
        typeof node.callee.property.name === "string" &&
        MUTATING_ARRAY_METHODS.has(node.callee.property.name)
      ) {
        const obj = unwrapStaticTypeWrappers(node.callee.object);
        if (obj.type === "Identifier" && typeof obj.name === "string") {
          moduleConstArrays.delete(obj.name);
        }
      }
    });
  }

  return {
    file,
    code,
    program,
    solidForTags,
    moduleConstArrays,
    components,
    fnAncestors,
    imports,
    exports,
  };
}

function findInteractiveSurfaceForOffenders(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
): string[] {
  const fileSet = new Set(files);
  const parsed = new Map<string, ParsedSurfaceFile>();
  for (const file of files) {
    const code = sources.get(file);
    if (code !== undefined) parsed.set(file, parseSurfaceFile(file, code, fileSet));
  }

  const componentKey = (file: string, comp: string) => `${file}::${comp}`;

  const resolveExport = (
    file: string,
    exported: string,
    seen = new Set<string>(),
  ): { file: string; comp: string; fn: AstNode } | null => {
    const visitKey = `${file}::${exported}`;
    if (seen.has(visitKey)) return null;
    seen.add(visitKey);
    const info = parsed.get(file);
    if (!info) return null;
    const entry = info.exports.get(exported);
    if (!entry) {
      const fn = info.components.get(exported);
      return fn ? { file, comp: exported, fn } : null;
    }
    if (entry.kind === "reexport") {
      return resolveExport(entry.file, entry.exported, seen);
    }
    const localFn = info.components.get(entry.name);
    if (localFn) return { file, comp: entry.name, fn: localFn };
    const imp = info.imports.get(entry.name);
    return imp ? resolveExport(imp.file, imp.exported, seen) : null;
  };

  const resolveIdentifierTarget = (
    file: string,
    name: string,
    ancestors: readonly AstNode[],
  ): { file: string; comp: string | null; fn: AstNode } | null => {
    const info = parsed.get(file);
    if (!info) return null;
    const localFn = resolveLocalFunctionInAncestors(name, ancestors);
    if (localFn) {
      return {
        file,
        comp: info.components.get(name) === localFn ? name : null,
        fn: localFn,
      };
    }
    const imp = info.imports.get(name);
    return imp ? resolveExport(imp.file, imp.exported) : null;
  };

  const wrapperSurfaces = new Map<string, string>();
  const surfaceForTag = (
    file: string,
    tag: string,
    ancestors: readonly AstNode[],
  ): string | null => {
    if (INTERACTIVE_FOR_SURFACE_TAGS.has(tag)) return tag;
    const target = resolveIdentifierTarget(file, tag, ancestors);
    return target?.comp
      ? (wrapperSurfaces.get(componentKey(target.file, target.comp)) ?? null)
      : null;
  };

  let wrapperChanged = true;
  while (wrapperChanged) {
    wrapperChanged = false;
    for (const info of parsed.values()) {
      for (const [comp, fnNode] of info.components) {
        if (!/^[A-Z]/.test(comp)) continue;
        const key = componentKey(info.file, comp);
        if (wrapperSurfaces.has(key)) continue;
        let wrappedSurface: string | null = null;
        const baseAnc = info.fnAncestors.get(fnNode) ?? [info.program];
        walkWithAncestors(
          fnNode,
          (node, ancestors) => {
            if (wrappedSurface) return;
            const isChildrenAccess =
              node.type === "MemberExpression" &&
              !node.computed &&
              isNode(node.property) &&
              node.property.type === "Identifier" &&
              node.property.name === "children";
            if (!isChildrenAccess) return;
            for (let i = ancestors.length - 1; i >= 0; i--) {
              const anc = ancestors[i];
              if (anc?.type !== "JSXElement" || !isNode(anc.openingElement)) continue;
              const ancTag = jsxTagName(anc.openingElement);
              const surf = ancTag ? surfaceForTag(info.file, ancTag, ancestors) : null;
              if (surf) {
                wrappedSurface = surf;
                break;
              }
            }
          },
          [...baseAnc],
        );
        if (wrappedSurface) {
          wrapperSurfaces.set(key, wrappedSurface);
          wrapperChanged = true;
        }
      }
    }
  }

  const reachedFns = new Map<AstNode, string>();
  const queue: { file: string; fn: AstNode; surface: string }[] = [];
  const enqueueFn = (file: string, fn: AstNode, surface: string) => {
    if (reachedFns.has(fn)) return;
    reachedFns.set(fn, surface);
    queue.push({ file, fn, surface });
  };

  const enqueueFromNode = (
    file: string,
    node: AstNode,
    ancestors: readonly AstNode[],
    surface: string,
  ) => {
    if (node.type === "JSXOpeningElement") {
      const tag = jsxTagName(node);
      if (!tag || !/^[A-Z]/.test(tag)) return;
      const target = resolveIdentifierTarget(file, tag, ancestors);
      if (target) enqueueFn(target.file, target.fn, surface);
      return;
    }
    if (node.type === "CallExpression" && isNode(node.callee)) {
      const callee = unwrapStaticTypeWrappers(node.callee);
      if (callee.type === "Identifier" && typeof callee.name === "string") {
        const target = resolveIdentifierTarget(file, callee.name, ancestors);
        if (target) enqueueFn(target.file, target.fn, surface);
      }
      if (Array.isArray(node.arguments)) {
        for (const rawArg of node.arguments) {
          if (!isNode(rawArg)) continue;
          const arg = unwrapStaticTypeWrappers(rawArg);
          if (arg.type === "Identifier" && typeof arg.name === "string") {
            const target = resolveIdentifierTarget(file, arg.name, ancestors);
            if (target) enqueueFn(target.file, target.fn, surface);
          }
        }
      }
    }
  };

  for (const info of parsed.values()) {
    for (const [comp, fnNode] of info.components) {
      if (INTERACTIVE_FOR_SURFACE_TAGS.has(comp)) {
        enqueueFn(info.file, fnNode, comp);
      }
    }
    walkWithAncestors(info.program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement" && node.type !== "CallExpression") return;
      let surface: string | null = null;
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const anc = ancestors[i];
        if (
          anc?.type !== "JSXElement" ||
          !isNode(anc.openingElement) ||
          anc.openingElement === node
        )
          continue;
        const ancTag = jsxTagName(anc.openingElement);
        const surf = ancTag ? surfaceForTag(info.file, ancTag, ancestors) : null;
        if (surf) {
          surface = surf;
          break;
        }
      }
      if (surface) enqueueFromNode(info.file, node, ancestors, surface);
    });
  }

  while (queue.length > 0) {
    const { file, fn, surface } = queue.shift()!;
    const info = parsed.get(file);
    if (!info) continue;
    const baseAnc = info.fnAncestors.get(fn) ?? [info.program];
    walkWithAncestors(
      fn,
      (desc, ancestors) => {
        if (desc === fn) return;
        enqueueFromNode(file, desc, ancestors, surface);
      },
      [...baseAnc],
    );
  }

  const offenders: string[] = [];
  for (const info of parsed.values()) {
    if (!info.code.includes("For") || info.solidForTags.size === 0) continue;
    walkWithAncestors(info.program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement") return;
      const tag = jsxTagName(node);
      if (!tag || !info.solidForTags.has(tag)) return;

      let surface: string | null = null;
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const anc = ancestors[i];
        if (
          anc?.type === "JSXElement" &&
          isNode(anc.openingElement) &&
          anc.openingElement !== node
        ) {
          const ancTag = jsxTagName(anc.openingElement);
          const surf = ancTag ? surfaceForTag(info.file, ancTag, ancestors) : null;
          if (surf) {
            surface = surf;
            break;
          }
        }
      }
      if (!surface) {
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const anc = ancestors[i];
          if (!anc) continue;
          const matched = reachedFns.get(anc);
          if (matched) {
            surface = matched;
            break;
          }
        }
      }
      if (!surface) return;

      const eachAttr = jsxAttributes(node).get("each");
      const isStatic =
        eachAttr !== undefined &&
        isNode(eachAttr.value) &&
        eachAttr.value.type === "JSXExpressionContainer" &&
        isNode(eachAttr.value.expression) &&
        (() => {
          const expr = unwrapStaticTypeWrappers(eachAttr.value.expression);
          if (isStaticConstArrayLiteral(expr)) return true;
          return (
            expr.type === "Identifier" &&
            typeof expr.name === "string" &&
            info.moduleConstArrays.has(expr.name) &&
            !isShadowedInAncestors(expr.name, ancestors)
          );
        })();
      if (!isStatic) {
        offenders.push(
          `${info.file}:${lineAt(info.code, node.start)} <${tag}> inside <${surface}>`,
        );
      }
    });
  }
  return offenders;
}

function findRovingRefWithDynamicRoleOffenders(file: string, code: string): string[] {
  if (!code.includes("attachRovingTabIndex")) return [];
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  walkWithAncestors(program, (node, ancestors) => {
    if (node.type !== "JSXOpeningElement") return;
    const tag = jsxTagName(node);
    if (!tag) return;
    const attrs = jsxAttributes(node);
    const refAttr = attrs.get("ref");
    if (!refAttr || !isNode(refAttr.value) || refAttr.value.type !== "JSXExpressionContainer") {
      return;
    }
    let callsRoving = false;
    walk(refAttr.value, (inner) => {
      if (
        !callsRoving &&
        inner.type === "CallExpression" &&
        isNode(inner.callee) &&
        inner.callee.type === "Identifier" &&
        inner.callee.name === "attachRovingTabIndex"
      ) {
        callsRoving = true;
      }
    });
    if (!callsRoving) return;
    if (isDynamicRovingRoleAttr(attrs.get("role"), false)) {
      offenders.push(
        `${file}:${lineAt(code, node.start)} <${tag}> attachRovingTabIndex in ref with dynamic role`,
      );
      return;
    }
    const parent = enclosingSemanticJsxElement(ancestors, node);
    if (
      parent &&
      isNode(parent.openingElement) &&
      isDynamicRovingRoleAttr(jsxAttributes(parent.openingElement).get("role"), true)
    ) {
      offenders.push(
        `${file}:${lineAt(code, node.start)} <${tag}> attachRovingTabIndex in ref inside dynamic-role parent`,
      );
    }
  });
  return offenders;
}

function extractSingleReturnExpr(fnNode: AstNode): AstNode | null {
  const unwrapped = unwrapParens(fnNode);
  if (
    unwrapped.type === "CallExpression" &&
    isNode(unwrapped.callee) &&
    unwrapped.callee.type === "Identifier" &&
    unwrapped.callee.name === "createMemo" &&
    Array.isArray(unwrapped.arguments) &&
    isNode(unwrapped.arguments[0])
  ) {
    return extractSingleReturnExpr(unwrapped.arguments[0]);
  }
  if (
    (unwrapped.type === "ArrowFunctionExpression" || unwrapped.type === "FunctionExpression") &&
    isNode(unwrapped.body)
  ) {
    if (unwrapped.body.type !== "BlockStatement") return unwrapParens(unwrapped.body);
    const stmts = Array.isArray(unwrapped.body.body) ? unwrapped.body.body : [];
    if (
      stmts.length === 1 &&
      isNode(stmts[0]) &&
      stmts[0].type === "ReturnStatement" &&
      isNode(stmts[0].argument)
    ) {
      return unwrapParens(stmts[0].argument);
    }
  }
  return null;
}

function resolveZeroArgAccessorExpr(
  expr: AstNode,
  bindings: ReadonlyMap<string, AstNode | null>,
): AstNode {
  const unwrapped = unwrapParens(expr);
  if (
    unwrapped.type === "CallExpression" &&
    isNode(unwrapped.callee) &&
    unwrapped.callee.type === "Identifier" &&
    typeof unwrapped.callee.name === "string" &&
    Array.isArray(unwrapped.arguments) &&
    unwrapped.arguments.length === 0
  ) {
    const target = bindings.get(unwrapped.callee.name);
    const resolved = target ? extractSingleReturnExpr(target) : null;
    if (resolved) return resolved;
  }
  return unwrapped;
}

function isTrueStringLiteral(node: AstNode): boolean {
  const unwrapped = unwrapParens(node);
  return unwrapped.type === "Literal" && (unwrapped.value === "true" || unwrapped.value === true);
}

function tooltipDisabledWhenCond(
  tooltipExpr: AstNode,
  cond: AstNode,
  expectedWhenCondTruthy: boolean,
  code: string,
): boolean {
  const tip = unwrapParens(tooltipExpr);
  const condText = exprSource(code, unwrapParens(cond));
  if (
    tip.type === "ConditionalExpression" &&
    isNode(tip.test) &&
    isNode(tip.consequent) &&
    isNode(tip.alternate)
  ) {
    const tipTestText = exprSource(code, unwrapParens(tip.test));
    if (expectedWhenCondTruthy) {
      if (tipTestText === condText && isNullishFallbackExpr(tip.alternate)) return true;
      const condUnwrapped = unwrapParens(cond);
      if (
        condUnwrapped.type === "LogicalExpression" &&
        condUnwrapped.operator === "&&" &&
        isNode(condUnwrapped.left) &&
        isNode(condUnwrapped.right) &&
        tipTestText === exprSource(code, unwrapParens(condUnwrapped.left)) &&
        exprSource(code, unwrapParens(tip.consequent)) ===
          exprSource(code, unwrapParens(condUnwrapped.right)) &&
        isNullishFallbackExpr(tip.alternate)
      ) {
        return true;
      }
    } else if (tipTestText === condText && isNullishFallbackExpr(tip.consequent)) {
      return true;
    }
  }
  if (expectedWhenCondTruthy) {
    if (exprSource(code, tip) === condText) return true;
    if (
      tip.type === "LogicalExpression" &&
      tip.operator === "||" &&
      isNode(tip.left) &&
      isNode(tip.right) &&
      exprSource(code, unwrapParens(tip.left)) === condText &&
      isNullishFallbackExpr(tip.right)
    ) {
      return true;
    }
  }
  return false;
}

function isAlwaysOverflowTrueExpr(node: AstNode): boolean {
  const expr = unwrapParens(node);
  if (isTrueStringLiteral(expr)) return true;
  if (expr.type === "ConditionalExpression") {
    return (
      isNode(expr.consequent) &&
      isNode(expr.alternate) &&
      isAlwaysOverflowTrueExpr(expr.consequent) &&
      isAlwaysOverflowTrueExpr(expr.alternate)
    );
  }
  const branches = collectExprStringLiterals(expr);
  return (
    !branches.dynamic &&
    !branches.hasEmptyBranch &&
    branches.literals.length > 0 &&
    branches.literals.every((lit) => lit === "true")
  );
}

function hasOverflowTooltipAttr(
  attrs: ReadonlyMap<string, AstNode>,
  code: string,
  bindings: ReadonlyMap<string, AstNode | null>,
): boolean {
  const attr = attrs.get("data-tooltip-overflow");
  if (!attr) return false;
  const value = attr.value;
  if (value === null || value === undefined) return true;
  if (!isNode(value)) return false;
  if (value.type === "Literal") return value.value === "true" || value.value === true;
  if (value.type === "JSXExpressionContainer" && isNode(value.expression)) {
    const overflowExpr = resolveZeroArgAccessorExpr(value.expression, bindings);
    if (isAlwaysOverflowTrueExpr(overflowExpr)) return true;
    const tooltipAttr = attrs.get("data-tooltip");
    if (
      !tooltipAttr ||
      !isNode(tooltipAttr.value) ||
      tooltipAttr.value.type !== "JSXExpressionContainer" ||
      !isNode(tooltipAttr.value.expression)
    ) {
      return false;
    }
    const rawTooltipExpr = unwrapParens(tooltipAttr.value.expression);
    const resolvedTooltipExpr = resolveZeroArgAccessorExpr(rawTooltipExpr, bindings);
    const matchesCond = (cond: AstNode, expectedWhenCondTruthy: boolean) =>
      tooltipDisabledWhenCond(rawTooltipExpr, cond, expectedWhenCondTruthy, code) ||
      tooltipDisabledWhenCond(resolvedTooltipExpr, cond, expectedWhenCondTruthy, code);
    if (
      overflowExpr.type === "ConditionalExpression" &&
      isNode(overflowExpr.test) &&
      isNode(overflowExpr.consequent) &&
      isNode(overflowExpr.alternate)
    ) {
      if (
        isTrueStringLiteral(overflowExpr.consequent) &&
        isNullishFallbackExpr(overflowExpr.alternate)
      ) {
        return matchesCond(overflowExpr.test, true);
      }
      if (
        isNullishFallbackExpr(overflowExpr.consequent) &&
        isTrueStringLiteral(overflowExpr.alternate)
      ) {
        return matchesCond(overflowExpr.test, false);
      }
    }
    if (
      overflowExpr.type === "LogicalExpression" &&
      overflowExpr.operator === "&&" &&
      isNode(overflowExpr.left) &&
      isNode(overflowExpr.right) &&
      isTrueStringLiteral(overflowExpr.right)
    ) {
      return matchesCond(overflowExpr.left, true);
    }
    return false;
  }
  return false;
}

function hasTabbableTabIndex(attrs: ReadonlyMap<string, AstNode>): boolean {
  const attr = attrs.get("tabIndex") ?? attrs.get("tabindex");
  if (!attr) return false;
  const direct = numericLiteral(attr);
  if (direct !== null) return direct >= 0;
  const value = attr.value;
  if (!isNode(value) || value.type !== "JSXExpressionContainer" || !isNode(value.expression)) {
    return false;
  }
  let hasNonTabbable = false;
  const values: number[] = [];
  const collect = (node: AstNode) => {
    const expr = unwrapParens(node);
    if (expr.type === "Literal" && typeof expr.value === "number") {
      values.push(expr.value);
    } else if (expr.type === "Literal" && typeof expr.value === "string") {
      const parsed = Number(expr.value);
      if (Number.isFinite(parsed)) values.push(parsed);
      else hasNonTabbable = true;
    } else if (
      expr.type === "UnaryExpression" &&
      expr.operator === "-" &&
      isNode(expr.argument) &&
      expr.argument.type === "Literal" &&
      typeof expr.argument.value === "number"
    ) {
      values.push(-expr.argument.value);
    } else if (expr.type === "ConditionalExpression") {
      if (isNode(expr.consequent)) collect(expr.consequent);
      else hasNonTabbable = true;
      if (isNode(expr.alternate)) collect(expr.alternate);
      else hasNonTabbable = true;
    } else {
      hasNonTabbable = true;
    }
  };
  collect(value.expression);
  return !hasNonTabbable && values.length > 0 && values.every((n) => n >= 0);
}

function findStaticTagTooltipOffenders(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, number>>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const counts = new Map<string, number>();
  for (const file of files) {
    if (!file.startsWith("src/components/")) continue;
    const code = sources.get(file);
    if (!code?.includes("data-tooltip")) continue;
    const { program } = parseTsx(file, code);
    const bindings = new Map<string, AstNode | null>();
    walk(program, (node) => {
      if (
        node.type === "VariableDeclarator" &&
        isNode(node.id) &&
        node.id.type === "Identifier" &&
        typeof node.id.name === "string" &&
        isNode(node.init)
      ) {
        bindings.set(node.id.name, bindings.has(node.id.name) ? null : node.init);
      }
    });
    const sites: string[] = [];
    walk(program, (node) => {
      if (node.type !== "JSXOpeningElement") return;
      const tag = jsxTagName(node);
      if (!tag || !STATIC_TOOLTIP_TAGS.has(tag)) return;
      const attrs = jsxAttributes(node);
      if (!attrs.has("data-tooltip")) return;
      if (hasOverflowTooltipAttr(attrs, code, bindings) || hasTabbableTabIndex(attrs)) return;
      sites.push(`${file}:${lineAt(code, node.start)} <${tag} data-tooltip>`);
    });
    if (sites.length === 0) continue;
    counts.set(file, sites.length);
    const allowed = allowlist[file];
    if (allowed === undefined) {
      offenders.push(...sites);
    } else if (sites.length > allowed) {
      offenders.push(`${file}: listed ${allowed}, found ${sites.length} (${sites.join(", ")})`);
    }
  }
  const stale = Object.entries(allowlist)
    .filter(([file, expected]) => (counts.get(file) ?? 0) !== expected)
    .map(([file, expected]) => `${file}: listed ${expected}, found ${counts.get(file) ?? 0}`);
  return { offenders, stale };
}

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
    if (!code?.includes("lucide-solid/icons/copy")) continue;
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
    if (!code?.includes("data-arm")) continue;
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
    const lastReturn = statements
      .toReversed()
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
    const actionUnionBody = actionUnionMatch?.[1];
    expect(actionUnionBody).toBeDefined();
    const declaredActions = [...(actionUnionBody ?? "").matchAll(/"([^"]+)"/g)]
      .map((match) => match[1])
      .filter((action): action is string => action !== undefined)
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
      "src/components/sidebar/PaneResizer.tsx",
      "src/components/sidebar/ThreadListFolder.tsx",
      "src/components/sidebar/ThreadListRow.tsx",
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

  it("bans role=combobox on intrinsic <textarea> elements", () => {
    const offenders = tsxFiles.flatMap((file) =>
      findTextareaComboboxOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Keep native <textarea> without role="combobox" (W3C HTML-ARIA); announce suggestions politely instead',
    ).toEqual([]);

    expect(
      findTextareaComboboxOffenders(
        "synthetic/Composer.tsx",
        `
          export function Sample(props: { open: boolean }) {
            return (
              <>
                <textarea role="combobox" />
                <textarea role={\`combobox\`} />
                <textarea role={props.open ? "combobox" : undefined} />
                <textarea role={props.open && "combobox"} />
                <input role="combobox" />
                <textarea aria-controls="list" />
              </>
            );
          }
        `,
      ),
    ).toEqual([
      'synthetic/Composer.tsx:5 <textarea role="combobox">',
      'synthetic/Composer.tsx:6 <textarea role="combobox">',
      'synthetic/Composer.tsx:7 <textarea role="combobox">',
      'synthetic/Composer.tsx:8 <textarea role="combobox">',
    ]);
  });

  it('requires a non-empty aria-label or aria-labelledby on every <Popover role="menu"> and <div role="menu">', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findUnnamedMenuOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Give every <Popover role="menu"> and <div role="menu"> an explicit non-empty aria-label or aria-labelledby',
    ).toEqual([]);

    expect(
      findUnnamedMenuOffenders(
        "synthetic/Menus.tsx",
        `
          export function Sample(props: { title: string; open: boolean }) {
            return (
              <>
                <Popover role="menu" when={true} />
                <div role="menu" aria-label="" />
                <div role={props.open ? "menu" : undefined} aria-label="   " />
                <Popover role="menu" aria-label={undefined} when={true} />
                <div role="menu" aria-label={props.open ? "Folder actions" : ""} />
                <Popover role="menu" aria-label={props.open ? "Actions" : undefined} when={true} />
                <div role="menu" aria-label={(props.open ? "Edit" : "") ?? "Actions"} />
                <Popover role="menu" aria-label="Thread actions" when={true} />
                <div role="menu" aria-labelledby="menu-heading" />
                <Popover role="menu" aria-label={props.title} when={true} />
                <Popover role="menu" aria-label={props.open ? "A" : "B"} when={true} />
                <div role="menu" aria-label={(props.open ? "Edit" : undefined) ?? "Actions"} />
                <div role="menu" aria-label={(props.open ? "Edit" : "") || "Actions"} />
                <MenuPopover when={true} />
                <MenuPopover aria-label="Row actions" when={true} />
                <div role="dialog" />
              </>
            );
          }
        `,
      ),
    ).toEqual([
      'synthetic/Menus.tsx:5 <Popover role="menu">',
      'synthetic/Menus.tsx:6 <div role="menu">',
      'synthetic/Menus.tsx:7 <div role="menu">',
      'synthetic/Menus.tsx:8 <Popover role="menu">',
      'synthetic/Menus.tsx:9 <div role="menu">',
      'synthetic/Menus.tsx:10 <Popover role="menu">',
      'synthetic/Menus.tsx:11 <div role="menu">',
      "synthetic/Menus.tsx:18 <MenuPopover>",
    ]);
  });

  it("restricts raw copyText and copyPendingText imports in src/components/ to createCopyFeedback and its exact allowlist", () => {
    const result = findRawCopyImportOffenders(tsxFiles, sources, RAW_COPY_IMPORT_ALLOWLIST);
    expect(
      result.offenders,
      "Use createCopyFeedback (src/lib/copyFeedback.ts) or CopyButton (src/components/ui/CopyButton.tsx) so copies emit CopyAnnouncer feedback instead of importing copyText/copyPendingText directly",
    ).toEqual([]);
    expect(
      result.stale,
      "Remove stale entries from RAW_COPY_IMPORT_ALLOWLIST in src/test/contracts/designSystem.test.ts",
    ).toEqual([]);

    const synthetic = new Map<string, string>([
      [
        "src/components/feature/BadCopy.tsx",
        `import { copyText } from "../../lib/platform/clipboard"; export const f = () => copyText("x");`,
      ],
      [
        "src/components/feature/BadPending.tsx",
        `import { copyPendingText } from "../../lib/platform/clipboard"; export const f = (p: Promise<string>) => copyPendingText(p);`,
      ],
      [
        "src/components/feature/GoodCopy.tsx",
        `import { createCopyFeedback } from "../../lib/copyFeedback"; export const f = () => createCopyFeedback();`,
      ],
      [
        "src/components/timeline/VisualDialog.tsx",
        `import { copyText } from "../../lib/platform/clipboard"; export const f = () => copyText("x");`,
      ],
    ]);
    expect(
      findRawCopyImportOffenders(
        [...synthetic.keys()],
        synthetic,
        new Set(["src/components/timeline/VisualDialog.tsx", "src/components/feature/Stale.tsx"]),
      ),
    ).toEqual({
      offenders: ["src/components/feature/BadCopy.tsx", "src/components/feature/BadPending.tsx"],
      stale: ["src/components/feature/Stale.tsx"],
    });
  });

  it('bans role="status", aria-live, and <BusyLabel> inside aria-hidden="true" ancestors', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findLiveInsideAriaHiddenOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Do not place role="status", aria-live, or <BusyLabel> inside an aria-hidden="true" subtree; assistive technology suppresses hidden live regions',
    ).toEqual([]);

    expect(
      findLiveInsideAriaHiddenOffenders(
        "synthetic/LiveHidden.tsx",
        `
          export function Sample() {
            return (
              <>
                <div aria-hidden="true"><span><BusyLabel busy label="Saving">Save</BusyLabel></span></div>
                <div aria-hidden={true}><p aria-live="polite">Saved</p></div>
                <span aria-hidden="true" role="status">Working</span>
                <div aria-hidden="false"><span role="status">Visible</span></div>
                <div aria-hidden="true"><span aria-live="off">Muted</span></div>
              </>
            );
          }
        `,
      ),
    ).toEqual([
      'synthetic/LiveHidden.tsx:5 <BusyLabel> inside aria-hidden="true"',
      'synthetic/LiveHidden.tsx:6 <p> inside aria-hidden="true"',
      'synthetic/LiveHidden.tsx:7 <span> inside aria-hidden="true"',
    ]);
  });

  it("requires data-host-id with explicit fallback on all content dialogs", () => {
    const result = findContentDialogHostIdOffenders(
      tsxFiles,
      sources,
      REQUIRED_HOST_ID_DIALOGS,
      NON_HOST_CONTENT_DIALOG_ALLOWLIST,
    );
    expect(
      result.offenders,
      'Add data-host-id with an explicit "" fallback (or previewHostAttr) on every content *Dialog.tsx',
    ).toEqual([]);
    expect(
      result.staleAllowlist,
      "Remove stale entries from NON_HOST_CONTENT_DIALOG_ALLOWLIST in src/test/contracts/designSystem.test.ts",
    ).toEqual([]);

    const synthetic = new Map<string, string>([
      [
        "src/components/feature/BadMarkdownDialog.tsx",
        `export function BadMarkdownDialog() { return <div><Markdown text="hi" /></div>; }`,
      ],
      [
        "src/components/feature/BadDiffDialog.tsx",
        `export function BadDiffDialog() { return <div><FileDiff /></div>; }`,
      ],
      [
        "src/components/feature/BadTerminalDialog.tsx",
        `export function BadTerminalDialog() { return <div><TerminalCanvas /></div>; }`,
      ],
      [
        "src/components/feature/GoodMarkdownDialog.tsx",
        `export function GoodMarkdownDialog(props: { hostId?: string }) { return <div data-host-id={props.hostId ?? ""}><Markdown text="hi" /></div>; }`,
      ],
    ]);
    expect(
      findContentDialogHostIdOffenders(
        [...synthetic.keys()],
        synthetic,
        new Set(),
        new Set(["src/components/feature/StaleDialog.tsx"]),
      ),
    ).toEqual({
      offenders: [
        "src/components/feature/BadMarkdownDialog.tsx: missing data-host-id attribute",
        "src/components/feature/BadDiffDialog.tsx: missing data-host-id attribute",
        "src/components/feature/BadTerminalDialog.tsx: missing data-host-id attribute",
      ],
      staleAllowlist: ["src/components/feature/StaleDialog.tsx"],
    });
  });

  it('bans role="alert" / <ErrorBanner> inside role="menu", role="listbox", or role="option", non-option <div> inside role="group" in role="listbox", and <Popover role="listbox"> wrapping non-option chrome', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findAlertInMenuOrListboxAndPopoverListboxOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Place alerts/ErrorBanner outside role="menu"/role="listbox"/role="option", keep only options or aria-hidden/presentation/labelledby headings inside role="group" in role="listbox", and keep role="listbox" on the inner option list rather than a Popover wrapping chrome/empty states',
    ).toEqual([]);

    expect(
      findAlertInMenuOrListboxAndPopoverListboxOffenders(
        "synthetic/Composite.tsx",
        `
          export function Sample(props: { err: string | null; headingId: string }) {
            return (
              <>
                <div role="menu" aria-label="Actions">
                  <Show when={props.err}><ErrorBanner message={props.err} /></Show>
                </div>
                <div role="listbox" aria-label="Items">
                  <p role="alert">Failed</p>
                </div>
                <div role="listbox" aria-label="Items">
                  <div role="option">
                    <span><span role="alert">Option error</span></span>
                  </div>
                </div>
                <div role="listbox" aria-label="Grouped">
                  <div role="group" aria-label="This branch">
                    <div class="note">No commits yet</div>
                    <div role={props.err ? "status" : "option"}>Mixed role</div>
                    <div role="option">Commit A</div>
                  </div>
                </div>
                <div role="listbox" aria-label="Valid grouped">
                  <div role="group" aria-labelledby={props.headingId}>
                    <div id={props.headingId}>Heading</div>
                    <div role="presentation">Divider</div>
                    <div aria-hidden="true">Meta</div>
                    <div role="option">Commit B</div>
                  </div>
                </div>
                <Popover role="listbox" when={true}>
                  <InlineEmpty>Nothing here</InlineEmpty>
                </Popover>
                <Popover role="dialog" when={true}>
                  <ErrorBanner message={props.err} />
                  <div role="listbox" aria-label="Items">
                    <button role="option">One</button>
                  </div>
                </Popover>
                <MenuPopover aria-label="Row actions" when={true}>
                  {() => (
                    <>
                      <ErrorBanner message={props.err} />
                      <div role="alert">Boom</div>
                      <div role="dialog">
                        <ErrorBanner message={props.err} />
                      </div>
                    </>
                  )}
                </MenuPopover>
              </>
            );
          }
        `,
      ),
    ).toEqual([
      'synthetic/Composite.tsx:6 <ErrorBanner> inside role="menu"',
      'synthetic/Composite.tsx:9 <p> inside role="listbox"',
      'synthetic/Composite.tsx:13 <span> inside role="option"',
      'synthetic/Composite.tsx:18 non-option <div> inside role="group" in role="listbox"',
      'synthetic/Composite.tsx:19 non-option <div> inside role="group" in role="listbox"',
      'synthetic/Composite.tsx:31 <Popover role="listbox"> wrapping non-option chrome',
      'synthetic/Composite.tsx:43 <ErrorBanner> inside role="menu"',
      'synthetic/Composite.tsx:44 <div> inside role="menu"',
    ]);
  });

  it("flags attachRovingTabIndex called inside a JSX ref callback on dynamic-role containers", () => {
    const offenders = tsxFiles.flatMap((file) =>
      findRovingRefWithDynamicRoleOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      "Attach attachRovingTabIndex in a reactive createEffect (with cleanup) instead of a one-shot JSX ref callback when the container or its composite parent has a dynamic role={...}",
    ).toEqual([]);

    expect(
      findRovingRefWithDynamicRoleOffenders(
        "synthetic/Roving.tsx",
        `
          export function Sample(props: { isMenu: boolean; dynamicRole?: string }) {
            return (
              <>
                <div role={props.isMenu ? "menu" : "dialog"} ref={(el) => attachRovingTabIndex(el, { items: MENU_ITEMS })} />
                <Popover role={props.isMenu ? "listbox" : "dialog"}>
                  <div ref={(el) => attachRovingTabIndex(el, { items: LISTBOX_OPTIONS })} />
                </Popover>
                <div role={props.isMenu ? "tabpanel" : undefined}>
                  <div ref={(el) => attachRovingTabIndex(el, { items: LISTBOX_OPTIONS })} />
                </div>
                <div role="menu" ref={(el) => attachRovingTabIndex(el, { items: MENU_ITEMS })} />
              </>
            );
          }
        `,
      ),
    ).toEqual([
      "synthetic/Roving.tsx:5 <div> attachRovingTabIndex in ref with dynamic role",
      "synthetic/Roving.tsx:7 <div> attachRovingTabIndex in ref inside dynamic-role parent",
    ]);
  });

  it("bans data-tooltip on static non-interactive HTML tags without guaranteed data-tooltip-overflow or tabbable tabIndex", () => {
    const result = findStaticTagTooltipOffenders(tsxFiles, sources, STATIC_TOOLTIP_ALLOWLIST);
    expect(
      result.offenders,
      'Do not attach data-tooltip to static <span>, <div>, <label>, or <p> elements without guaranteed overflow-only data-tooltip-overflow="true" or tabbable tabIndex (>= 0); move tooltips onto focusable controls so keyboard users can reach them',
    ).toEqual([]);
    expect(
      result.stale,
      "Update or remove stale entries in STATIC_TOOLTIP_ALLOWLIST in src/test/contracts/designSystem.test.ts",
    ).toEqual([]);

    const synthetic = new Map<string, string>([
      [
        "src/components/feature/BadTooltip.tsx",
        `
          export function Sample(props: { cond: boolean; text?: string; flag?: string }) {
            return (
              <>
                <span data-tooltip="Hidden from keyboard">Status</span>
                <div data-tooltip="Also unreachable">Card</div>
                <span data-tooltip="Dynamic overflow bypass" data-tooltip-overflow={props.cond ? "true" : undefined}>Bypass</span>
                <span data-tooltip="Opaque overflow bypass" data-tooltip-overflow={props.flag}>Opaque</span>
                <div data-tooltip="Negative tabIndex" tabIndex={-1}>Programmatic</div>
                <span data-tooltip="Negative string tabIndex" tabIndex="-1">Programmatic2</span>
                <span data-tooltip="Mixed tabIndex" data-tooltip-overflow={props.cond ? "true" : undefined} tabIndex={props.cond ? 0 : -1}>Mixed</span>
                <span data-tooltip="False overflow" data-tooltip-overflow={false}>False</span>
                <span data-tooltip="Bool overflow" data-tooltip-overflow={true}>Bool</span>
                <span data-tooltip={props.cond ? props.text : undefined} data-tooltip-overflow={props.cond ? "true" : undefined}>Matched cond</span>
                <span data-tooltip="Full path" data-tooltip-overflow="true">path</span>
                <div data-tooltip="Focusable" tabIndex={0}>Box</div>
                <button data-tooltip="Reachable">Action</button>
              </>
            );
          }
        `,
      ],
    ]);
    expect(
      findStaticTagTooltipOffenders([...synthetic.keys()], synthetic, {
        "src/components/feature/Stale.tsx": 1,
      }),
    ).toEqual({
      offenders: [
        "src/components/feature/BadTooltip.tsx:5 <span data-tooltip>",
        "src/components/feature/BadTooltip.tsx:6 <div data-tooltip>",
        "src/components/feature/BadTooltip.tsx:7 <span data-tooltip>",
        "src/components/feature/BadTooltip.tsx:8 <span data-tooltip>",
        "src/components/feature/BadTooltip.tsx:9 <div data-tooltip>",
        "src/components/feature/BadTooltip.tsx:10 <span data-tooltip>",
        "src/components/feature/BadTooltip.tsx:11 <span data-tooltip>",
        "src/components/feature/BadTooltip.tsx:12 <span data-tooltip>",
      ],
      stale: ["src/components/feature/Stale.tsx: listed 1, found 0"],
    });
  });

  it("indexes every public src/components/ui/ component in docs/DESIGN_SYSTEM.md Primitives Catalog with a pruned internal-helper allowlist", () => {
    const report = auditDesignSystem(ROOT);
    expect(
      report.primitiveCatalog.uncataloged,
      "Add new public src/components/ui/ primitives to ## Primitives Catalog in docs/DESIGN_SYSTEM.md (or, for genuine internal view helpers, UI_CATALOG_INTERNAL_HELPER_ALLOWLIST in scripts/audit-design-system.mjs)",
    ).toEqual([]);
    expect(
      report.primitiveCatalog.staleAllowlist,
      "Remove dead or already-cataloged entries from UI_CATALOG_INTERNAL_HELPER_ALLOWLIST in scripts/audit-design-system.mjs",
    ).toEqual([]);

    const syntheticExports = [
      { name: "Button", file: "src/components/ui/Button.tsx" },
      { name: "MissingWidget", file: "src/components/ui/MissingWidget.tsx" },
      { name: "DecisionOnlyWidget", file: "src/components/ui/DecisionOnlyWidget.tsx" },
      { name: "InternalHelper", file: "src/components/ui/InternalHelper.tsx" },
      { name: "AlreadyCataloged", file: "src/components/ui/AlreadyCataloged.tsx" },
    ];
    const syntheticDoc = [
      "# Design System",
      "",
      "## Primitives Catalog",
      "",
      "- **Core:** `Button`, `AlreadyCataloged`",
      "",
      "### Sibling-Primitive Decision Map",
      "",
      "| `DecisionOnlyWidget` | only in decision map |",
      "",
      "## Other Section",
      "",
      "Mentions `MissingWidget` outside the catalog.",
    ].join("\n");

    expect(
      auditPrimitiveCatalog(
        syntheticExports,
        syntheticDoc,
        new Set(["InternalHelper", "AlreadyCataloged", "GhostHelper"]),
      ),
    ).toEqual({
      totalExports: 5,
      catalogedCount: 2,
      allowlistedCount: 1,
      uncataloged: [
        { component: "DecisionOnlyWidget", file: "src/components/ui/DecisionOnlyWidget.tsx" },
        { component: "MissingWidget", file: "src/components/ui/MissingWidget.tsx" },
      ],
      staleAllowlist: [
        "AlreadyCataloged (already in Primitives Catalog)",
        "GhostHelper (not exported from src/components/ui/)",
      ],
    });
  });

  it("bans SolidJS <For> over dynamic lists inside interactive picker, menu, popover, and prompt surfaces", () => {
    const prodComponentFiles = tsxFiles.filter(
      (file) => file.startsWith("src/components/") && !file.startsWith("src/components/design/"),
    );
    const offenders = findInteractiveSurfaceForOffenders(prodComponentFiles, sources);
    expect(
      offenders,
      "Use <Keyed> (src/lib/keyed.ts) instead of SolidJS <For> for dynamic or derived lists inside PickerList, MenuPopover, Popover, and PromptCard surfaces so updates never remount focused or clicked rows",
    ).toEqual([]);

    const synthetic = new Map<string, string>([
      [
        "synthetic/PickerWrapper.tsx",
        `
          export function PickerWrapper(props: { children: unknown }) {
            return <Popover when={true}>{props.children}</Popover>;
          }
        `,
      ],
      [
        "synthetic/ImportedBody.tsx",
        `
          import { For } from "solid-js";
          export function ImportedBody(props: { options: () => string[] }) {
            return <For each={props.options()}>{(opt) => <button>{opt}</button>}</For>;
          }
        `,
      ],
      [
        "synthetic/LazyPanel.tsx",
        `
          import { For } from "solid-js";
          export default function LazyPanel(props: { rows: string[] }) {
            return <For each={props.rows}>{(row) => <div>{row}</div>}</For>;
          }
        `,
      ],
      [
        "synthetic/CallbackChild.tsx",
        `
          import { For } from "solid-js";
          export function CallbackChild(props: { projects: string[] }) {
            return <For each={props.projects}>{(p) => <button>{p}</button>}</For>;
          }
        `,
      ],
      [
        "synthetic/InteractiveFor.tsx",
        `
          import { For as SolidFor, lazy } from "solid-js";
          import { PickerWrapper } from "./PickerWrapper";
          import { ImportedBody } from "./ImportedBody";
          import { CallbackChild } from "./CallbackChild";
          const loadLazy = () => import("./LazyPanel");
          const LazyPanel = lazy(loadLazy);
          const STATIC_MODES = ["attention", "recent", "name"] as const;
          const STATIC_OPTS = [{ id: "tree" as const, labelKey: "a" as const }];
          const FROZEN_OPTS = Object.freeze(["x", "y"]);
          const MUTATED_OPTS = ["a", "b"];
          MUTATED_OPTS.push("c");
          let REASSIGNABLE = ["a", "b"];

          function PromptBody(props: { actions: string[] }) {
            return <SolidFor each={props.actions}>{(a) => <button>{a}</button>}</SolidFor>;
          }

          export function PromptCard(props: { actions: string[] }) {
            return <PromptBody actions={props.actions} />;
          }

          function DynamicMenuHelper(props: { items: string[] }) {
            return <SolidFor each={props.items}>{(item) => <div>{item}</div>}</SolidFor>;
          }

          function StaticMenuHelper() {
            return <SolidFor each={STATIC_OPTS}>{(opt) => <div>{opt.id}</div>}</SolidFor>;
          }

          export function Sample(props: { items: () => string[]; cond: boolean }) {
            const shadowed = () => {
              const STATIC_MODES = props.items();
              return (
                <PickerList label="Shadowed">
                  <SolidFor each={STATIC_MODES}>{(m) => <div>{m}</div>}</SolidFor>
                </PickerList>
              );
            };
            const projectsColumn = () => <CallbackChild projects={props.items()} />;
            const popoverContent = () => projectsColumn();
            const renderPickerContent = (content: () => unknown) => content();
            const panel = () => <LazyPanel rows={props.items()} />;
            return (
              <>
                {shadowed()}
                <PickerList label="Dynamic">
                  <SolidFor each={props.items()}>{(item) => <div>{item}</div>}</SolidFor>
                </PickerList>
                <MenuPopover when={true} aria-label="Dynamic menu">
                  {() => <DynamicMenuHelper items={props.items()} />}
                </MenuPopover>
                <Popover when={true}>
                  <ImportedBody options={props.items} />
                  {() => panel()}
                  {() => renderPickerContent(popoverContent)}
                  <SolidFor each={MUTATED_OPTS}>{(item) => <div>{item}</div>}</SolidFor>
                  <SolidFor each={REASSIGNABLE}>{(item) => <div>{item}</div>}</SolidFor>
                  <SolidFor each={props.cond ? STATIC_MODES : FROZEN_OPTS}>{(item) => <div>{item}</div>}</SolidFor>
                </Popover>
                <PickerWrapper>
                  <SolidFor each={props.items()}>{(item) => <div>{item}</div>}</SolidFor>
                </PickerWrapper>
                <PromptCard actions={props.items()}>
                  <SolidFor each={props.items()}>{(item) => <div>{item}</div>}</SolidFor>
                </PromptCard>
                <PickerList label="Static">
                  <SolidFor each={STATIC_MODES}>{(m) => <div>{m}</div>}</SolidFor>
                  <SolidFor each={FROZEN_OPTS}>{(m) => <div>{m}</div>}</SolidFor>
                  <SolidFor each={["a", "b"]}>{(m) => <div>{m}</div>}</SolidFor>
                </PickerList>
                <MenuPopover when={true} aria-label="Static menu">
                  {() => <StaticMenuHelper />}
                </MenuPopover>
                <div>
                  <SolidFor each={props.items()}>{(item) => <div>{item}</div>}</SolidFor>
                </div>
              </>
            );
          }
        `,
      ],
    ]);

    expect(findInteractiveSurfaceForOffenders([...synthetic.keys()], synthetic)).toEqual([
      "synthetic/ImportedBody.tsx:4 <For> inside <Popover>",
      "synthetic/LazyPanel.tsx:4 <For> inside <Popover>",
      "synthetic/CallbackChild.tsx:4 <For> inside <Popover>",
      "synthetic/InteractiveFor.tsx:16 <SolidFor> inside <PromptCard>",
      "synthetic/InteractiveFor.tsx:24 <SolidFor> inside <MenuPopover>",
      "synthetic/InteractiveFor.tsx:36 <SolidFor> inside <PickerList>",
      "synthetic/InteractiveFor.tsx:48 <SolidFor> inside <PickerList>",
      "synthetic/InteractiveFor.tsx:57 <SolidFor> inside <Popover>",
      "synthetic/InteractiveFor.tsx:58 <SolidFor> inside <Popover>",
      "synthetic/InteractiveFor.tsx:59 <SolidFor> inside <Popover>",
      "synthetic/InteractiveFor.tsx:62 <SolidFor> inside <Popover>",
      "synthetic/InteractiveFor.tsx:65 <SolidFor> inside <PromptCard>",
    ]);
  });

  it("ratchets design-system allowlist and raw-button ceilings so structural debt cannot silently grow", () => {
    const CEILINGS = {
      rawButtons: 8,
      allowlistEntries: 40,
      allowlistCounts: {
        BACKDROP_FILTER_OWNER_ALLOWLIST: 10,
        RADIUS_FULL_BADGE_ALLOWLIST: 10,
        OUTLINE_NONE_SHELL_ALLOWLIST: 8,
        STATIC_DOT_ALLOWLIST: 5,
        INLINE_PROSE_RING_ALLOWLIST: 4,
        SHEEN_GRADIENT_ALLOWLIST: 2,
        RAW_CUBIC_BEZIER_ALLOWLIST: 1,
        GLASS_WITHOUT_ON_GLASS_ALLOWLIST: 0,
        NON_TOKEN_FONT_SIZE_ALLOWLIST: 0,
        UNLAYERED_UI_FILES_ALLOWLIST: 0,
      } as Readonly<Record<string, number>>,
    };

    const report = auditDesignSystem(ROOT);
    const regressions: string[] = [];
    if (report.rawButtons.total > CEILINGS.rawButtons) {
      regressions.push(`rawButtons: ${CEILINGS.rawButtons} -> ${report.rawButtons.total}`);
    }
    if (report.cssInvariantAllowlists.totalEntries > CEILINGS.allowlistEntries) {
      regressions.push(
        `allowlistEntries: ${CEILINGS.allowlistEntries} -> ${report.cssInvariantAllowlists.totalEntries}`,
      );
    }
    for (const item of report.cssInvariantAllowlists.allowlists) {
      const cap = CEILINGS.allowlistCounts[item.name] ?? 0;
      if (item.count > cap) {
        regressions.push(`allowlist.${item.name}: ${cap} -> ${item.count}`);
      }
    }
    expect(
      regressions,
      "Design-system drift exceeded checked-in ceilings; clean up the drift instead of raising ceilings (or ratchet ceilings downward as drift drops)",
    ).toEqual([]);
  });

  it("scans a non-empty set of src TSX files", () => {
    expect(tsxFiles.length).toBeGreaterThan(0);
    expect(sources.size).toBe(tsxFiles.length);
  });
});

describe("designSystem TSX detector non-vacuity", () => {
  it("catches native HTML title attributes and allows data-tooltip and iframe titles", () => {
    expect(
      findHtmlTitleOffenders(
        "synthetic/TitleBad.tsx",
        `export function Bad() { return <div title="x">Hover</div>; }`,
      ),
    ).toEqual(["synthetic/TitleBad.tsx:1 <div title=...>"]);

    expect(
      findHtmlTitleOffenders(
        "synthetic/TitleClean.tsx",
        `export function Clean() { return <div data-tooltip="x"><iframe title="Frame" /><DialogHeader title="Title" /></div>; }`,
      ),
    ).toEqual([]);
  });

  it("catches disabled raw buttons with data-tooltip and allows BaseButton or tooltip-free disabled buttons", () => {
    expect(
      findDisabledRawButtonTooltipOffenders(
        "synthetic/BtnBad.tsx",
        `export function Bad() { return <button disabled data-tooltip="x">Save</button>; }`,
      ),
    ).toEqual(["synthetic/BtnBad.tsx:1 <button disabled data-tooltip>"]);

    expect(
      findDisabledRawButtonTooltipOffenders(
        "synthetic/BtnClean.tsx",
        `export function Clean() { return <><BaseButton disabled data-tooltip="x">Save</BaseButton><button disabled>Plain</button><button data-tooltip="x">Active</button></>; }`,
      ),
    ).toEqual([]);
  });

  it("catches textarea role=combobox and allows input combobox or plain textarea", () => {
    expect(
      findTextareaComboboxOffenders(
        "synthetic/ComboBad.tsx",
        `export function Bad() { return <textarea role="combobox" />; }`,
      ),
    ).toEqual(['synthetic/ComboBad.tsx:1 <textarea role="combobox">']);

    expect(
      findTextareaComboboxOffenders(
        "synthetic/ComboClean.tsx",
        `export function Clean() { return <><input role="combobox" /><textarea aria-controls="suggestions" /></>; }`,
      ),
    ).toEqual([]);
  });

  it("catches unnamed menus and allows non-empty aria-label, aria-labelledby, or when-coupled labels", () => {
    expect(
      findUnnamedMenuOffenders(
        "synthetic/MenuBad.tsx",
        `export function Bad() { return <><div role="menu" /><Popover role="menu" when={true} /><MenuPopover when={true} /></>; }`,
      ),
    ).toEqual([
      'synthetic/MenuBad.tsx:1 <div role="menu">',
      'synthetic/MenuBad.tsx:1 <Popover role="menu">',
      "synthetic/MenuBad.tsx:1 <MenuPopover>",
    ]);

    expect(
      findUnnamedMenuOffenders(
        "synthetic/MenuClean.tsx",
        `
          export function Clean(props: { target?: { name: string } }) {
            return (
              <>
                <div role="menu" aria-label="Actions" />
                <div role="menu" aria-labelledby="menu-title" />
                <Popover role="menu" when={props.target} aria-label={props.target ? props.target.name : undefined} />
              </>
            );
          }
        `,
      ),
    ).toEqual([]);
  });

  it("catches live regions inside aria-hidden subtrees and allows visible or muted regions", () => {
    expect(
      findLiveInsideAriaHiddenOffenders(
        "synthetic/HiddenLiveBad.tsx",
        `
          export function Bad(props: { mode: string }) {
            return (
              <>
                <div aria-hidden="true"><span role="status">Saving</span></div>
                <div aria-hidden="true"><span aria-live="polite">Updated</span></div>
                <div aria-hidden><span aria-live={props.mode}>Dynamic</span></div>
                <div aria-hidden="true"><BusyLabel busy label="Working">Run</BusyLabel></div>
              </>
            );
          }
        `,
      ),
    ).toEqual([
      'synthetic/HiddenLiveBad.tsx:5 <span> inside aria-hidden="true"',
      'synthetic/HiddenLiveBad.tsx:6 <span> inside aria-hidden="true"',
      'synthetic/HiddenLiveBad.tsx:7 <span> inside aria-hidden="true"',
      'synthetic/HiddenLiveBad.tsx:8 <BusyLabel> inside aria-hidden="true"',
    ]);

    expect(
      findLiveInsideAriaHiddenOffenders(
        "synthetic/HiddenLiveClean.tsx",
        `
          export function Clean() {
            return (
              <>
                <div aria-hidden="false"><span role="status">Visible</span></div>
                <div aria-hidden="true"><span aria-live="off">Muted</span></div>
                <span aria-live="polite">Standalone</span>
              </>
            );
          }
        `,
      ),
    ).toEqual([]);
  });

  it("catches alerts inside menu or listbox and allows alerts outside composite roles or inside dialogs", () => {
    expect(
      findAlertInMenuOrListboxAndPopoverListboxOffenders(
        "synthetic/AlertMenuBad.tsx",
        `
          export function Bad() {
            return (
              <>
                <div role="menu" aria-label="Actions"><span role="alert">Fail</span></div>
                <div role="listbox" aria-label="Choices"><span role="alert">Fail</span></div>
              </>
            );
          }
        `,
      ),
    ).toEqual([
      'synthetic/AlertMenuBad.tsx:5 <span> inside role="menu"',
      'synthetic/AlertMenuBad.tsx:6 <span> inside role="listbox"',
    ]);

    expect(
      findAlertInMenuOrListboxAndPopoverListboxOffenders(
        "synthetic/AlertMenuClean.tsx",
        `
          export function Clean(props: { err: string }) {
            return (
              <>
                <div role="alert">{props.err}</div>
                <div role="menu" aria-label="Actions">
                  <div role="dialog"><ErrorBanner message={props.err} /></div>
                </div>
                <div role="listbox" aria-label="Choices">
                  <div role="option">Item A</div>
                </div>
              </>
            );
          }
        `,
      ),
    ).toEqual([]);
  });

  it("catches raw kbd, direct copy-icon imports, armed buttons, and static tag tooltips with clean and stale-allowlist counterparts", () => {
    expect(
      findRawKbdOffenders("synthetic/KbdBad.tsx", `export function Bad() { return <kbd>K</kbd>; }`),
    ).toEqual(["synthetic/KbdBad.tsx:1 <kbd>"]);
    expect(
      findRawKbdOffenders(
        "synthetic/KbdClean.tsx",
        `export function Clean() { return <Kbd size="sm">K</Kbd>; }`,
      ),
    ).toEqual([]);

    const copyFiles = new Map<string, string>([
      [
        "src/components/feature/Bad.tsx",
        `import Copy from "lucide-solid/icons/copy"; export const Bad = () => <Copy size={14} />;`,
      ],
      [
        "src/components/feature/Clean.tsx",
        `import { CopyIcon } from "../ui/CopyIcon"; export const Clean = () => <CopyIcon />;`,
      ],
    ]);
    expect(
      findCopyIconImportOffenders(
        [...copyFiles.keys()],
        copyFiles,
        new Set(["src/components/feature/Clean.tsx"]),
      ),
    ).toEqual({
      offenders: ["src/components/feature/Bad.tsx"],
      stale: ["src/components/feature/Clean.tsx"],
    });
    expect(
      findCopyIconImportOffenders(["src/components/feature/Clean.tsx"], copyFiles, new Set()),
    ).toEqual({ offenders: [], stale: [] });

    const armFiles = new Map<string, string>([
      [
        "src/components/feature/BadArm.tsx",
        `export function Bad() { return <Button data-arm="delete">Delete</Button>; }`,
      ],
      [
        "src/components/feature/CleanArm.tsx",
        `export function Clean() { return <><ArmedButton onConfirm={() => {}}>Delete</ArmedButton><Button role="menuitem" data-arm="ok">Menu</Button></>; }`,
      ],
    ]);
    expect(
      findArmedButtonOffenders(
        [...armFiles.keys()],
        armFiles,
        new Set(["src/components/feature/CleanArm.tsx"]),
      ),
    ).toEqual({
      offenders: ["src/components/feature/BadArm.tsx:1 <Button data-arm>"],
      stale: ["src/components/feature/CleanArm.tsx"],
    });
    expect(
      findArmedButtonOffenders(["src/components/feature/CleanArm.tsx"], armFiles, new Set()),
    ).toEqual({ offenders: [], stale: [] });

    const tooltipFiles = new Map<string, string>([
      [
        "src/components/feature/OverCap.tsx",
        `export function Over() { return <><span data-tooltip="A">A</span><p data-tooltip="B">B</p></>; }`,
      ],
      [
        "src/components/feature/CleanTip.tsx",
        `export function Clean() { return <><span data-tooltip="Full" data-tooltip-overflow="true">Text</span><div data-tooltip="Focus" tabIndex={0}>Box</div></>; }`,
      ],
    ]);
    expect(
      findStaticTagTooltipOffenders([...tooltipFiles.keys()], tooltipFiles, {
        "src/components/feature/OverCap.tsx": 1,
        "src/components/feature/CleanTip.tsx": 1,
      }),
    ).toEqual({
      offenders: [
        "src/components/feature/OverCap.tsx: listed 1, found 2 (src/components/feature/OverCap.tsx:1 <span data-tooltip>, src/components/feature/OverCap.tsx:1 <p data-tooltip>)",
      ],
      stale: [
        "src/components/feature/OverCap.tsx: listed 1, found 2",
        "src/components/feature/CleanTip.tsx: listed 1, found 0",
      ],
    });
    expect(
      findStaticTagTooltipOffenders(["src/components/feature/CleanTip.tsx"], tooltipFiles, {}),
    ).toEqual({ offenders: [], stale: [] });
  });

  it("catches missing data-host-id, missing required dialogs, and tainted nullable aliases while allowing explicit fallbacks", () => {
    const dialogFiles = new Map<string, string>([
      [
        "src/components/feature/MissingHostDialog.tsx",
        `export function Missing() { return <div data-selectable="true">Text</div>; }`,
      ],
      [
        "src/components/feature/TaintedAliasDialog.tsx",
        `
          import { previewHostAttr } from "../../lib/media/filePreview";
          export function Tainted(props: { target?: { local: boolean } }) {
            const host = previewHostAttr(props.target);
            return <div data-host-id={host ?? ""}><Markdown text="hi" /></div>;
          }
        `,
      ],
      [
        "src/components/feature/CleanHostDialog.tsx",
        `export function Clean(props: { hostId?: string }) { return <div data-host-id={props.hostId ?? ""}><Markdown text="hi" /></div>; }`,
      ],
    ]);
    expect(
      findContentDialogHostIdOffenders(
        [...dialogFiles.keys()],
        dialogFiles,
        new Set(["src/components/feature/DeletedDialog.tsx"]),
        new Set(["src/components/feature/CleanHostDialog.tsx"]),
      ),
    ).toEqual({
      offenders: [
        "src/components/feature/DeletedDialog.tsx: required dialog not found",
        "src/components/feature/MissingHostDialog.tsx: missing data-host-id attribute",
        'src/components/feature/TaintedAliasDialog.tsx:5 data-host-id lacks explicit "" fallback for local host',
      ],
      staleAllowlist: ["src/components/feature/CleanHostDialog.tsx"],
    });

    expect(
      findContentDialogHostIdOffenders(
        ["src/components/feature/CleanHostDialog.tsx"],
        dialogFiles,
        new Set(["src/components/feature/CleanHostDialog.tsx"]),
        new Set(),
      ),
    ).toEqual({ offenders: [], staleAllowlist: [] });

    expect(
      findHostIdOffenders(
        "synthetic/CleanHost.tsx",
        `
          import { previewHostAttr } from "../../lib/media/filePreview";
          export function Clean(props: { hostId?: string; target?: { local: boolean } }) {
            return (
              <>
                <div data-host-id="" />
                <div data-host-id={props.hostId ?? ""} />
                <div data-host-id={previewHostAttr(props.target)} />
              </>
            );
          }
        `,
        { required: true },
      ),
    ).toEqual({ offenders: [], checked: 3 });
  });

  it("catches dynamic <For> inside interactive surfaces and passes clean <Keyed> or static arrays", () => {
    const badFiles = new Map<string, string>([
      [
        "src/components/feature/BadPicker.tsx",
        `
          import { For } from "solid-js";
          export function BadPicker(props: { rows: () => string[] }) {
            return <PickerList label="Rows"><For each={props.rows()}>{(r) => <div>{r}</div>}</For></PickerList>;
          }
        `,
      ],
    ]);
    expect(findInteractiveSurfaceForOffenders([...badFiles.keys()], badFiles)).toEqual([
      "src/components/feature/BadPicker.tsx:4 <For> inside <PickerList>",
    ]);

    const cleanFiles = new Map<string, string>([
      [
        "src/components/feature/CleanPicker.tsx",
        `
          import { For } from "solid-js";
          const STATIC = ["a", "b"] as const;
          export function CleanPicker(props: { rows: () => string[] }) {
            return (
              <>
                <PickerList label="Rows">
                  <Keyed each={props.rows()} by={(r) => r}>{(r) => <div>{r()}</div>}</Keyed>
                  <For each={STATIC}>{(s) => <div>{s}</div>}</For>
                </PickerList>
                <div><For each={props.rows()}>{(r) => <div>{r}</div>}</For></div>
              </>
            );
          }
        `,
      ],
    ]);
    expect(findInteractiveSurfaceForOffenders([...cleanFiles.keys()], cleanFiles)).toEqual([]);
  });
});
