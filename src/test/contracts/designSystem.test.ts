import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditDesignSystem } from "../../../scripts/audit-design-system.mjs";
import {
  CSS_SOURCES,
  parseRules,
  splitSelectorList,
  type Rule,
} from "../../styles/cssInvariants/parse";
import {
  childNodes,
  isNode,
  jsxAttributes,
  lineAt,
  parseTsModule,
  unwrapExpr,
  unwrapParens,
  walk,
  walkWithAncestors,
  type AstNode,
} from "../ast";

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

const parseTsx = parseTsModule;

type Opening = { node: AstNode; ancestors: readonly AstNode[] };
const openings = new WeakMap<AstNode, Opening[]>();

function forEachOpening(
  program: AstNode,
  visit: (node: AstNode, ancestors: readonly AstNode[]) => void,
): void {
  let entries = openings.get(program);
  if (!entries) {
    const found: Opening[] = [];
    walkWithAncestors(program, (node, ancestors) => {
      if (node.type === "JSXOpeningElement") found.push({ node, ancestors: [...ancestors] });
    });
    entries = found;
    openings.set(program, entries);
  }
  for (const { node, ancestors } of entries) visit(node, ancestors);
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
  forEachOpening(program, (node) => {
    if (!isNode(node.name)) return;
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
  forEachOpening(program, (node) => {
    if (!isNode(node.name)) return;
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
  forEachOpening(program, (node) => {
    if (!isNode(node.name)) return;
    if (node.name.type !== "JSXIdentifier" || node.name.name !== "button") return;
    const attrs = jsxAttributes(node);
    if (attrs.has("disabled") && attrs.has("data-tooltip")) {
      offenders.push(`${file}:${lineAt(code, node.start)} <button disabled data-tooltip>`);
    }
  });
  return offenders;
}

const RAW_KBD_ALLOWED_FILES = new Set(["src/components/ui/Kbd.tsx"]);

const ARMED_BUTTON_ALLOWLIST = new Set([
  "src/components/ui/ArmedButton.tsx",
  "src/components/settings/SkillsSettings.tsx",
]);

const REQUIRED_HOST_ID_DIALOGS = new Set([
  "src/components/git/GitDialog.tsx",
  "src/components/terminals/TerminalDialog.tsx",
  "src/components/thread/HeartbeatDialog.tsx",
  "src/components/thread/ThreadPeekDialog.tsx",
  "src/components/thread/WorktreeSetupDialog.tsx",
  "src/components/timeline/FilePreviewDialog.tsx",
  "src/components/timeline/VisualDialog.tsx",
]);

const REQUIRED_HOST_ID_SURFACES = new Set([
  "src/components/composer/Composer.tsx",
  "src/components/composer/LocationPicker.tsx",
  "src/components/composer/NewThreadCanvas.tsx",
  "src/components/rightSidebar/RightSidebar.tsx",
  "src/components/timeline/Timeline.tsx",
  "src/components/timeline/VisualDialogView.tsx",
  "src/components/timeline/WaitingMenu.tsx",
  "src/components/ui/ImageLightboxView.tsx",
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
  "src/components/rightSidebar/SidebarDetails.tsx": 3,
  "src/components/settings/AboutView.tsx": 1,
  "src/components/settings/PrimaryHostCard.tsx": 2,
  "src/components/settings/SettingsNav.tsx": 1,
  "src/components/settings/schedules/ScheduleDetail.tsx": 1,
  "src/components/sidebar/UsageReportCard.tsx": 2,
  "src/components/timeline/OutOfQuotaCard.tsx": 1,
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

function findSingleItemToggleOffenders(file: string, code: string): string[] {
  if (!code.includes("CollapseToggle")) return [];
  const offenders: string[] = [];
  walk(parseTsx(file, code).program, (node) => {
    if (
      node.type !== "JSXElement" ||
      !isNode(node.openingElement) ||
      jsxTagName(node.openingElement) !== "Show"
    )
      return;
    const when = jsxAttributes(node.openingElement).get("when")?.value;
    if (!isNode(when) || !isNode(when.expression)) return;
    const toggle = childNodes(node).some(
      (child) =>
        child.type === "JSXElement" &&
        isNode(child.openingElement) &&
        jsxTagName(child.openingElement) === "CollapseToggle",
    );
    if (!toggle) return;
    walk(when.expression, (condition) => {
      if (
        condition.type !== "BinaryExpression" ||
        condition.operator !== ">" ||
        !isNode(condition.right) ||
        unwrapExpr(condition.right).value !== 0 ||
        !isNode(condition.left)
      )
        return;
      const left = unwrapExpr(condition.left);
      if (/(?:\.length|[\w$]*Count\s*\(\s*\))$/.test(code.slice(left.start, left.end))) {
        offenders.push(
          `${file}:${lineAt(code, condition.start)} use shouldCollapseList for list toggles`,
        );
      }
    });
  });
  return offenders;
}

function findTextareaComboboxOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  forEachOpening(program, (node) => {
    if (jsxTagName(node) !== "textarea") return;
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
  forEachOpening(program, (node) => {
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

function isActiveAriaLive(attr: AstNode | undefined): boolean {
  if (!attr) return false;
  const { literals, dynamic } = attrStringBranches(attr);
  if (dynamic) return true;
  return literals.some((lit) => lit !== "" && lit !== "off");
}

function findLiveInsideAriaHiddenOffenders(file: string, code: string): string[] {
  const offenders: string[] = [];
  const { program } = parseTsx(file, code);
  forEachOpening(program, (node, ancestors) => {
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
  forEachOpening(program, (node) => {
    if (found) return;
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

function findComponentHostIdOffenders(
  sources: ReadonlyMap<string, string>,
  requiredSurfaces: ReadonlySet<string>,
  nonHostAllowlist: ReadonlySet<string>,
) {
  const offenders: string[] = [];
  const usedAllowlist = new Set<string>();
  let checked = 0;
  for (const required of requiredSurfaces) {
    if (!sources.has(required)) {
      offenders.push(
        `${required}: required host surface missing, restore it or update REQUIRED_HOST_ID_DIALOGS / REQUIRED_HOST_ID_SURFACES`,
      );
    }
  }
  for (const [file, code] of sources) {
    if (!file.startsWith("src/components/")) continue;
    const contentDialog =
      file.endsWith("Dialog.tsx") &&
      !file.startsWith("src/components/design/") &&
      dialogHasContentMarkers(file, code);
    const required = requiredSurfaces.has(file) || contentDialog;
    const result = findHostIdOffenders(file, code, { required });
    checked += result.checked;
    if (
      contentDialog &&
      !requiredSurfaces.has(file) &&
      !result.checked &&
      nonHostAllowlist.has(file)
    ) {
      usedAllowlist.add(file);
    } else {
      offenders.push(...result.offenders);
    }
  }
  return {
    checked,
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
  forEachOpening(program, (node, ancestors) => {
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

const unwrapStaticTypeWrappers = unwrapExpr;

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
  forEachOpening(program, (node, ancestors) => {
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

function resolveAccessorExpr(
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

const isTrueVal = (node: AstNode): boolean => {
  const expr = unwrapParens(node);
  return expr.type === "Literal" && (expr.value === "true" || expr.value === true);
};

function tooltipMatchesOverflowCond(
  tip: AstNode,
  cond: AstNode,
  truthy: boolean,
  code: string,
): boolean {
  const expr = unwrapParens(tip);
  const condNode = unwrapParens(cond);
  const condSrc = exprSource(code, condNode);
  if (
    expr.type === "ConditionalExpression" &&
    isNode(expr.test) &&
    isNode(expr.consequent) &&
    isNode(expr.alternate)
  ) {
    const testSrc = exprSource(code, unwrapParens(expr.test));
    if (truthy && isNullishFallbackExpr(expr.alternate)) {
      if (testSrc === condSrc) return true;
      if (
        condNode.type === "LogicalExpression" &&
        condNode.operator === "&&" &&
        isNode(condNode.left) &&
        isNode(condNode.right) &&
        testSrc === exprSource(code, unwrapParens(condNode.left)) &&
        exprSource(code, unwrapParens(expr.consequent)) ===
          exprSource(code, unwrapParens(condNode.right))
      ) {
        return true;
      }
    }
    if (!truthy && testSrc === condSrc && isNullishFallbackExpr(expr.consequent)) return true;
  }
  if (!truthy) return false;
  if (exprSource(code, expr) === condSrc) return true;
  return (
    expr.type === "LogicalExpression" &&
    expr.operator === "||" &&
    isNode(expr.left) &&
    isNode(expr.right) &&
    exprSource(code, unwrapParens(expr.left)) === condSrc &&
    isNullishFallbackExpr(expr.right)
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
  if (value.type !== "JSXExpressionContainer" || !isNode(value.expression)) return false;

  const overflowExpr = resolveAccessorExpr(value.expression, bindings);
  if (isTrueVal(overflowExpr)) return true;
  const tooltipAttr = attrs.get("data-tooltip");
  if (
    !tooltipAttr ||
    !isNode(tooltipAttr.value) ||
    tooltipAttr.value.type !== "JSXExpressionContainer" ||
    !isNode(tooltipAttr.value.expression)
  ) {
    return false;
  }
  const rawTip = unwrapParens(tooltipAttr.value.expression);
  const resolvedTip = resolveAccessorExpr(rawTip, bindings);
  const matches = (cond: AstNode, truthy: boolean) =>
    tooltipMatchesOverflowCond(rawTip, cond, truthy, code) ||
    tooltipMatchesOverflowCond(resolvedTip, cond, truthy, code);

  if (
    overflowExpr.type === "ConditionalExpression" &&
    isNode(overflowExpr.test) &&
    isNode(overflowExpr.consequent) &&
    isNode(overflowExpr.alternate)
  ) {
    if (isTrueVal(overflowExpr.consequent) && isNullishFallbackExpr(overflowExpr.alternate)) {
      return matches(overflowExpr.test, true);
    }
    if (isNullishFallbackExpr(overflowExpr.consequent) && isTrueVal(overflowExpr.alternate)) {
      return matches(overflowExpr.test, false);
    }
  }
  return (
    overflowExpr.type === "LogicalExpression" &&
    overflowExpr.operator === "&&" &&
    isNode(overflowExpr.left) &&
    isNode(overflowExpr.right) &&
    isTrueVal(overflowExpr.right) &&
    matches(overflowExpr.left, true)
  );
}

function isTabbableExpr(node: AstNode): boolean {
  const expr = unwrapParens(node);
  if (expr.type === "Literal") {
    if (typeof expr.value === "number") return expr.value >= 0;
    if (typeof expr.value === "string") {
      const parsed = Number(expr.value);
      return Number.isFinite(parsed) && parsed >= 0;
    }
    return false;
  }
  if (expr.type === "ConditionalExpression") {
    return (
      isNode(expr.consequent) &&
      isNode(expr.alternate) &&
      isTabbableExpr(expr.consequent) &&
      isTabbableExpr(expr.alternate)
    );
  }
  return false;
}

function hasTabbableTabIndex(attrs: ReadonlyMap<string, AstNode>): boolean {
  const attr = attrs.get("tabIndex") ?? attrs.get("tabindex");
  if (!attr) return false;
  const direct = numericLiteral(attr);
  if (direct !== null) return direct >= 0;
  const value = attr.value;
  return (
    isNode(value) &&
    value.type === "JSXExpressionContainer" &&
    isNode(value.expression) &&
    isTabbableExpr(value.expression)
  );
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
    forEachOpening(program, (node) => {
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
    if (allowed === undefined) offenders.push(...sites);
    else if (sites.length > allowed) {
      offenders.push(`${file}: listed ${allowed}, found ${sites.length} (${sites.join(", ")})`);
    }
  }
  const stale = Object.entries(allowlist)
    .filter(([file, expected]) => (counts.get(file) ?? 0) !== expected)
    .map(([file, expected]) => `${file}: listed ${expected}, found ${counts.get(file) ?? 0}`);
  return { offenders, stale };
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
    forEachOpening(program, (node) => {
      if (!isNode(node.name)) return;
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
  forEachOpening(program, (node) => {
    if (!isNode(node.name)) return;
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
  forEachOpening(program, (node) => {
    if (!isNode(node.name)) return;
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

function isRemoteGuard(node: AstNode): boolean {
  const expr = unwrapParens(node);
  if (expr.type === "Identifier" && typeof expr.name === "string") return /remote/i.test(expr.name);
  return (
    expr.type === "MemberExpression" &&
    !expr.computed &&
    isNode(expr.property) &&
    expr.property.type === "Identifier" &&
    typeof expr.property.name === "string" &&
    /remote/i.test(expr.property.name)
  );
}

function hasEmptyStringFallback(node: AstNode): boolean {
  const expr = unwrapParens(node);
  if (expr.type === "Literal") return expr.value === "";
  if (expr.type === "LogicalExpression" && (expr.operator === "??" || expr.operator === "||")) {
    return isNode(expr.right) && hasEmptyStringFallback(expr.right);
  }
  if (expr.type === "ConditionalExpression" && isNode(expr.consequent) && isNode(expr.alternate)) {
    if (isNode(expr.test)) {
      const test = unwrapParens(expr.test);
      if (isRemoteGuard(test)) return hasEmptyStringFallback(expr.alternate);
      if (
        test.type === "UnaryExpression" &&
        test.operator === "!" &&
        isNode(test.argument) &&
        isRemoteGuard(test.argument)
      ) {
        return hasEmptyStringFallback(expr.consequent);
      }
    }
    return hasEmptyStringFallback(expr.consequent) && hasEmptyStringFallback(expr.alternate);
  }
  if (
    expr.type === "CallExpression" &&
    isNode(expr.callee) &&
    expr.callee.type === "Identifier" &&
    expr.callee.name === "createMemo" &&
    Array.isArray(expr.arguments) &&
    isNode(expr.arguments[0])
  ) {
    return hasEmptyStringFallback(expr.arguments[0]);
  }
  if (
    (expr.type === "ArrowFunctionExpression" ||
      expr.type === "FunctionExpression" ||
      expr.type === "FunctionDeclaration") &&
    isNode(expr.body)
  ) {
    if (expr.body.type !== "BlockStatement") return hasEmptyStringFallback(expr.body);
    const returns: AstNode[] = [];
    const collectReturns = (node: AstNode) => {
      if (node.type === "ReturnStatement") {
        returns.push(node);
        return;
      }
      if (
        node.type === "ArrowFunctionExpression" ||
        node.type === "FunctionExpression" ||
        node.type === "FunctionDeclaration"
      ) {
        return;
      }
      for (const value of Object.values(node)) {
        if (isNode(value)) collectReturns(value);
        else if (Array.isArray(value)) {
          for (const item of value) {
            if (isNode(item)) collectReturns(item);
          }
        }
      }
    };
    collectReturns(expr.body);
    return (
      returns.length > 0 &&
      returns.every((stmt) => isNode(stmt.argument) && hasEmptyStringFallback(stmt.argument))
    );
  }
  return false;
}

function findOnContextMenuFiles(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
): string[] {
  const found: string[] = [];
  for (const file of files) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    const code = sources.get(file);
    if (!code?.includes("onContextMenu")) continue;
    const { program } = parseTsx(file, code);
    let hasAttr = false;
    forEachOpening(program, (node) => {
      if (jsxAttributes(node).has("onContextMenu")) hasAttr = true;
    });
    if (hasAttr) found.push(file);
  }
  return found;
}

type HostAttrHelper = "previewHostAttr" | "contentHostAttr" | "optionalContentHostAttr";

interface HostBinding {
  kind: HostAttrHelper | "local";
  defs: Array<{ node: AstNode; scope: HostScope }>;
  tainted: boolean;
  canTrustFallback: boolean;
  aliasOf: HostBinding | null;
}

interface HostScope {
  parent: HostScope | null;
  fnScope: HostScope | null;
  bindings: Map<string, HostBinding>;
}

function createHostScope(parent: HostScope | null, isFnScope: boolean): HostScope {
  const scope: HostScope = { parent, fnScope: null, bindings: new Map() };
  scope.fnScope = isFnScope ? scope : (parent?.fnScope ?? scope);
  return scope;
}

function resolveHostBinding(scope: HostScope, name: string): HostBinding | null {
  let cur: HostScope | null = scope;
  while (cur) {
    const found = cur.bindings.get(name);
    if (found) return found;
    cur = cur.parent;
  }
  return null;
}

function ensureHostBinding(
  scope: HostScope,
  name: string,
  allBindings: HostBinding[],
): HostBinding {
  let binding = scope.bindings.get(name);
  if (!binding) {
    binding = {
      kind: "local",
      defs: [],
      tainted: false,
      canTrustFallback: false,
      aliasOf: null,
    };
    scope.bindings.set(name, binding);
    allBindings.push(binding);
  }
  return binding;
}

function predeclarePattern(pattern: AstNode, scope: HostScope, allBindings: HostBinding[]): void {
  const names = new Set<string>();
  collectPatternNames(pattern, names);
  for (const name of names) ensureHostBinding(scope, name, allBindings);
}

function bindHostPattern(
  rootPattern: AstNode,
  rootInit: AstNode | null,
  rootInitScope: HostScope,
  declScope: HostScope,
  mode: "declare" | "assign",
  allBindings: HostBinding[],
  rootTrustDirect: boolean,
  isConstDirect = false,
  defaultScope: HostScope = rootInitScope,
): void {
  const targetFor = (name: string): HostBinding | null =>
    mode === "assign"
      ? resolveHostBinding(declScope, name)
      : ensureHostBinding(declScope, name, allBindings);

  const walkPattern = (
    pattern: AstNode,
    init: AstNode | null,
    initScope: HostScope,
    trustDirect: boolean,
  ): void => {
    if (pattern.type === "Identifier" && typeof pattern.name === "string") {
      const binding = targetFor(pattern.name);
      if (!binding) return;
      if (mode === "assign") {
        binding.canTrustFallback = false;
        binding.aliasOf = null;
      } else if (trustDirect && init !== null && binding.defs.length === 0) {
        binding.canTrustFallback = true;
        if (isConstDirect) {
          const unwrapped = unwrapExpr(init);
          if (unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
            const target = resolveHostBinding(initScope, unwrapped.name);
            if (target && target !== binding) binding.aliasOf = target;
          }
        }
      } else {
        binding.canTrustFallback = false;
        binding.aliasOf = null;
      }
      if (init) binding.defs.push({ node: init, scope: initScope });
      return;
    }
    if (pattern.type === "AssignmentPattern" && isNode(pattern.left)) {
      walkPattern(pattern.left, init, initScope, false);
      if (isNode(pattern.right)) {
        walkPattern(pattern.left, pattern.right, defaultScope, false);
      }
      return;
    }
    if (pattern.type === "RestElement" && isNode(pattern.argument)) {
      walkPattern(pattern.argument, init, initScope, false);
      return;
    }
    if (pattern.type === "ObjectPattern" && Array.isArray(pattern.properties)) {
      for (const prop of pattern.properties) {
        if (!isNode(prop)) continue;
        if (prop.type === "RestElement" && isNode(prop.argument)) {
          walkPattern(prop.argument, init, initScope, false);
        } else if (
          (prop.type === "Property" || prop.type === "ObjectProperty") &&
          isNode(prop.value)
        ) {
          walkPattern(prop.value, init, initScope, false);
        }
      }
      return;
    }
    if (pattern.type === "ArrayPattern" && Array.isArray(pattern.elements)) {
      for (const el of pattern.elements) {
        if (isNode(el)) walkPattern(el, init, initScope, false);
      }
    }
  };

  walkPattern(rootPattern, rootInit, rootInitScope, rootTrustDirect);
}

function analyzeHostScopes(
  program: AstNode,
  hostImports: ReadonlyMap<string, HostAttrHelper>,
): {
  hostAttrs: Array<{ attr: AstNode; scope: HostScope }>;
  scopeByNode: WeakMap<AstNode, HostScope>;
  allBindings: HostBinding[];
} {
  const rootScope = createHostScope(null, true);
  const allBindings: HostBinding[] = [];
  for (const [name, kind] of hostImports) {
    const binding: HostBinding = {
      kind,
      defs: [],
      tainted: true,
      canTrustFallback: false,
      aliasOf: null,
    };
    rootScope.bindings.set(name, binding);
    allBindings.push(binding);
  }
  const scopeByNode = new WeakMap<AstNode, HostScope>();
  const hostAttrs: Array<{ attr: AstNode; scope: HostScope }> = [];
  const memberWrites: Array<{ target: HostBinding; rhs: AstNode; scope: HostScope }> = [];

  const predeclareStmts = (stmts: readonly unknown[], blockScope: HostScope): void => {
    for (const raw of stmts) {
      if (!isNode(raw)) continue;
      const stmt =
        (raw.type === "ExportNamedDeclaration" || raw.type === "ExportDefaultDeclaration") &&
        isNode(raw.declaration)
          ? raw.declaration
          : raw;
      if (
        stmt.type === "FunctionDeclaration" &&
        isNode(stmt.id) &&
        stmt.id.type === "Identifier" &&
        typeof stmt.id.name === "string"
      ) {
        bindHostPattern(stmt.id, stmt, blockScope, blockScope, "declare", allBindings, true);
      } else if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
        const targetScope = stmt.kind === "var" ? (blockScope.fnScope ?? blockScope) : blockScope;
        for (const decl of stmt.declarations) {
          if (isNode(decl) && decl.type === "VariableDeclarator" && isNode(decl.id)) {
            predeclarePattern(decl.id, targetScope, allBindings);
          }
        }
      }
    }
  };

  const visit = (node: AstNode, scope: HostScope): void => {
    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      const fnScope = createHostScope(scope, true);
      scopeByNode.set(node, fnScope);
      if (
        node.type === "FunctionExpression" &&
        isNode(node.id) &&
        node.id.type === "Identifier" &&
        typeof node.id.name === "string"
      ) {
        bindHostPattern(node.id, node, scope, fnScope, "declare", allBindings, true);
      }
      const params = Array.isArray(node.params) ? node.params : [];
      for (const param of params) {
        if (isNode(param)) {
          bindHostPattern(param, null, fnScope, fnScope, "declare", allBindings, false);
          visit(param, fnScope);
        }
      }
      if (isNode(node.body)) visit(node.body, fnScope);
      return;
    }
    if (node.type === "BlockStatement" && Array.isArray(node.body)) {
      const blockScope = createHostScope(scope, false);
      scopeByNode.set(node, blockScope);
      predeclareStmts(node.body, blockScope);
      for (const stmt of node.body) {
        if (isNode(stmt)) visit(stmt, blockScope);
      }
      return;
    }
    if (node.type === "SwitchStatement") {
      if (isNode(node.discriminant)) visit(node.discriminant, scope);
      const switchScope = createHostScope(scope, false);
      scopeByNode.set(node, switchScope);
      const cases = Array.isArray(node.cases) ? node.cases.filter(isNode) : [];
      const caseStmts = cases.flatMap((c) => (Array.isArray(c.consequent) ? c.consequent : []));
      predeclareStmts(caseStmts, switchScope);
      for (const c of cases) {
        if (isNode(c.test)) visit(c.test, switchScope);
        for (const stmt of Array.isArray(c.consequent) ? c.consequent : []) {
          if (isNode(stmt)) visit(stmt, switchScope);
        }
      }
      return;
    }
    if (node.type === "CatchClause") {
      const catchScope = createHostScope(scope, false);
      scopeByNode.set(node, catchScope);
      if (isNode(node.param)) {
        bindHostPattern(node.param, null, catchScope, catchScope, "declare", allBindings, false);
        visit(node.param, catchScope);
      }
      if (isNode(node.body)) visit(node.body, catchScope);
      return;
    }
    if (node.type === "ForStatement") {
      const forScope = createHostScope(scope, false);
      scopeByNode.set(node, forScope);
      if (isNode(node.init) && node.init.type === "VariableDeclaration") {
        predeclareStmts([node.init], forScope);
      }
      for (const child of childNodes(node)) visit(child, forScope);
      return;
    }
    if (node.type === "ForInStatement" || node.type === "ForOfStatement") {
      const forScope = createHostScope(scope, false);
      scopeByNode.set(node, forScope);
      const right = isNode(node.right) ? node.right : null;
      const iterSource = node.type === "ForOfStatement" ? right : null;
      if (right) visit(right, scope);
      if (isNode(node.left)) {
        if (node.left.type === "VariableDeclaration" && Array.isArray(node.left.declarations)) {
          const targetScope = node.left.kind === "var" ? (forScope.fnScope ?? forScope) : forScope;
          for (const decl of node.left.declarations) {
            if (isNode(decl) && decl.type === "VariableDeclarator" && isNode(decl.id)) {
              bindHostPattern(
                decl.id,
                iterSource,
                scope,
                targetScope,
                "declare",
                allBindings,
                false,
                false,
                forScope,
              );
              visit(decl.id, forScope);
            }
          }
        } else {
          bindHostPattern(
            node.left,
            iterSource,
            scope,
            forScope,
            "assign",
            allBindings,
            false,
            false,
            forScope,
          );
          visit(node.left, forScope);
        }
      }
      if (isNode(node.body)) visit(node.body, forScope);
      return;
    }
    if (node.type === "VariableDeclaration" && Array.isArray(node.declarations)) {
      const targetScope = node.kind === "var" ? (scope.fnScope ?? scope) : scope;
      for (const decl of node.declarations) {
        if (isNode(decl) && decl.type === "VariableDeclarator" && isNode(decl.id)) {
          const init = isNode(decl.init) ? decl.init : null;
          const isDirect = decl.id.type === "Identifier" && init !== null;
          bindHostPattern(
            decl.id,
            init,
            scope,
            targetScope,
            "declare",
            allBindings,
            isDirect,
            isDirect && node.kind === "const",
          );
          visit(decl.id, scope);
          if (init) visit(init, scope);
        }
      }
      return;
    }
    if (node.type === "AssignmentExpression" && isNode(node.left) && isNode(node.right)) {
      if (node.left.type === "MemberExpression") {
        const root = memberRootIdentifier(node.left);
        const target = root ? resolveHostBinding(scope, root) : null;
        if (target) memberWrites.push({ target, rhs: node.right, scope });
      } else {
        bindHostPattern(node.left, node.right, scope, scope, "assign", allBindings, false);
      }
    } else if (node.type === "JSXOpeningElement") {
      const attr = jsxAttributes(node).get("data-host-id");
      if (attr) hostAttrs.push({ attr, scope });
    }
    for (const child of childNodes(node)) visit(child, scope);
  };

  scopeByNode.set(program, rootScope);
  const topStmts = Array.isArray(program.body) ? program.body : [];
  predeclareStmts(topStmts, rootScope);
  for (const stmt of topStmts) {
    if (isNode(stmt)) visit(stmt, rootScope);
  }
  for (const write of memberWrites) {
    let cur: HostBinding | null = write.target;
    const seen = new Set<HostBinding>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      cur.canTrustFallback = false;
      cur.defs.push({ node: write.rhs, scope: write.scope });
      cur = cur.aliasOf;
    }
  }
  return { hostAttrs, scopeByNode, allBindings };
}

function isValidHostAttrCall(
  expr: AstNode,
  scope: HostScope,
  scopeByNode: WeakMap<AstNode, HostScope>,
  required: boolean,
): boolean {
  if (
    expr.type !== "CallExpression" ||
    !isNode(expr.callee) ||
    expr.callee.type !== "Identifier" ||
    typeof expr.callee.name !== "string" ||
    !Array.isArray(expr.arguments) ||
    expr.arguments.length !== 1 ||
    !isNode(expr.arguments[0])
  ) {
    return false;
  }
  const kind = resolveHostBinding(scope, expr.callee.name)?.kind;
  if (kind === "previewHostAttr") return true;
  if (kind !== "contentHostAttr" && kind !== "optionalContentHostAttr") return false;
  if (required && kind === "optionalContentHostAttr") return false;
  const host = unwrapExpr(expr.arguments[0]);
  return (
    !(host.type === "Identifier" && host.name === "undefined") &&
    !(host.type === "UnaryExpression" && host.operator === "void") &&
    !exprReferencesHostAttr(host, scope, scopeByNode)
  );
}

function patternDefaultsReferenceHostAttr(
  pattern: AstNode,
  scope: HostScope,
  scopeByNode: WeakMap<AstNode, HostScope>,
): boolean {
  if (pattern.type === "AssignmentPattern") {
    return (
      (isNode(pattern.right) && exprReferencesHostAttr(pattern.right, scope, scopeByNode)) ||
      (isNode(pattern.left) && patternDefaultsReferenceHostAttr(pattern.left, scope, scopeByNode))
    );
  }
  if (pattern.type === "RestElement") {
    return (
      isNode(pattern.argument) &&
      patternDefaultsReferenceHostAttr(pattern.argument, scope, scopeByNode)
    );
  }
  if (pattern.type === "ArrayPattern" && Array.isArray(pattern.elements)) {
    return pattern.elements.some(
      (el) => isNode(el) && patternDefaultsReferenceHostAttr(el, scope, scopeByNode),
    );
  }
  if (pattern.type === "ObjectPattern" && Array.isArray(pattern.properties)) {
    return pattern.properties.some((prop) => {
      if (!isNode(prop)) return false;
      if (prop.type === "RestElement") {
        return (
          isNode(prop.argument) &&
          patternDefaultsReferenceHostAttr(prop.argument, scope, scopeByNode)
        );
      }
      return (
        (prop.computed === true &&
          isNode(prop.key) &&
          exprReferencesHostAttr(prop.key, scope, scopeByNode)) ||
        (isNode(prop.value) && patternDefaultsReferenceHostAttr(prop.value, scope, scopeByNode))
      );
    });
  }
  return false;
}

function exprReferencesHostAttr(
  node: AstNode,
  scope: HostScope,
  scopeByNode: WeakMap<AstNode, HostScope>,
): boolean {
  if (node.type === "Identifier" && typeof node.name === "string") {
    return resolveHostBinding(scope, node.name)?.tainted === true;
  }
  if (node.type === "MemberExpression") {
    return (
      (isNode(node.object) && exprReferencesHostAttr(node.object, scope, scopeByNode)) ||
      (node.computed === true &&
        isNode(node.property) &&
        exprReferencesHostAttr(node.property, scope, scopeByNode))
    );
  }
  if (node.type === "VariableDeclarator") {
    return (
      (isNode(node.init) && exprReferencesHostAttr(node.init, scope, scopeByNode)) ||
      (isNode(node.id) && patternDefaultsReferenceHostAttr(node.id, scope, scopeByNode))
    );
  }
  if (node.type === "Property" || node.type === "ObjectProperty") {
    return (
      (isNode(node.value) && exprReferencesHostAttr(node.value, scope, scopeByNode)) ||
      (node.computed === true &&
        isNode(node.key) &&
        exprReferencesHostAttr(node.key, scope, scopeByNode))
    );
  }
  if (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  ) {
    const fnScope = scopeByNode.get(node) ?? scope;
    const params = Array.isArray(node.params) ? node.params : [];
    if (
      params.some((p) => isNode(p) && patternDefaultsReferenceHostAttr(p, fnScope, scopeByNode))
    ) {
      return true;
    }
    return isNode(node.body) && exprReferencesHostAttr(node.body, fnScope, scopeByNode);
  }
  const nextScope = scopeByNode.get(node) ?? scope;
  return childNodes(node).some((child) => exprReferencesHostAttr(child, nextScope, scopeByNode));
}

function findHostIdOffenders(
  file: string,
  code: string,
  options?: { required?: boolean },
): { offenders: string[]; checked: number } {
  const missing = {
    offenders: options?.required
      ? [
          `${file}:1 missing data-host-id attribute, add data-host-id={hostId ?? ""} to the host surface`,
        ]
      : [],
    checked: 0,
  };
  if (!code.includes("data-host-id")) return missing;
  const { program, module } = parseTsx(file, code);
  const hostImports = new Map<string, HostAttrHelper>();
  for (const imp of module.staticImports) {
    const source = imp.moduleRequest.value.replace(/\.ts$/, "");
    for (const entry of imp.entries) {
      if (entry.isType || entry.importName.kind !== "Name") continue;
      const name = entry.importName.name;
      if (
        (source.endsWith("/lib/media/filePreview") && name === "previewHostAttr") ||
        (source.endsWith("/lib/daemon/hostRef") &&
          (name === "contentHostAttr" || name === "optionalContentHostAttr"))
      ) {
        hostImports.set(entry.localName.value, name);
      }
    }
  }

  const { hostAttrs, scopeByNode, allBindings } = analyzeHostScopes(program, hostImports);
  if (hostAttrs.length === 0) return missing;

  if (hostImports.size > 0) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const binding of allBindings) {
        if (binding.tainted) continue;
        if (binding.defs.some((def) => exprReferencesHostAttr(def.node, def.scope, scopeByNode))) {
          binding.tainted = true;
          changed = true;
        }
      }
    }
  }

  const offenders: string[] = [];
  for (const { attr, scope } of hostAttrs) {
    const val = attr.value;
    if (!isNode(val)) {
      offenders.push(
        `${file}:${lineAt(code, attr.start)} data-host-id has no value, use data-host-id={hostId ?? ""}`,
      );
      continue;
    }
    if (val.type === "Literal" && val.value === "") continue;
    if (val.type === "JSXExpressionContainer" && isNode(val.expression)) {
      const expr = unwrapParens(val.expression);
      if (isValidHostAttrCall(expr, scope, scopeByNode, !!options?.required)) continue;
      if (!exprReferencesHostAttr(expr, scope, scopeByNode)) {
        if (hasEmptyStringFallback(expr)) continue;
        if (
          expr.type === "CallExpression" &&
          isNode(expr.callee) &&
          expr.callee.type === "Identifier" &&
          typeof expr.callee.name === "string" &&
          Array.isArray(expr.arguments) &&
          expr.arguments.length === 0
        ) {
          const target = resolveHostBinding(scope, expr.callee.name);
          const soleDef =
            target && !target.tainted && target.canTrustFallback && target.defs.length === 1
              ? target.defs[0]
              : null;
          if (
            soleDef &&
            !exprReferencesHostAttr(soleDef.node, soleDef.scope, scopeByNode) &&
            hasEmptyStringFallback(soleDef.node)
          ) {
            continue;
          }
        }
      }
    }
    offenders.push(
      `${file}:${lineAt(code, attr.start)} data-host-id requires hostId ?? "" or contentHostAttr(resolvedHost) for local scope, use previewHostAttr(target) directly for unresolved previews`,
    );
  }
  return { offenders, checked: hostAttrs.length };
}

const SPINNER_WRAPPER_DISPLAYS = new Set(["flex", "inline-flex", "grid", "inline-grid"]);
const SPINNER_COMPONENT_TAGS = new Set(["Spinner", "DelayedSpinner"]);
const LOADING_CONTAINER_TAGS = new Set(["LoadingPane", "InlineLoading"]);

function collectCssModuleImports(file: string, program: AstNode): Map<string, string> {
  const imports = new Map<string, string>();
  const body = Array.isArray(program.body) ? program.body : [];
  const dir = path.posix.dirname(file);
  for (const stmt of body) {
    if (!isNode(stmt) || stmt.type !== "ImportDeclaration") continue;
    const source =
      isNode(stmt.source) && typeof stmt.source.value === "string" ? stmt.source.value : null;
    if (!source?.endsWith(".module.css")) continue;
    const specifiers = Array.isArray(stmt.specifiers) ? stmt.specifiers : [];
    const def = specifiers.find((s) => isNode(s) && s.type === "ImportDefaultSpecifier");
    if (!isNode(def) || !isNode(def.local) || typeof def.local.name !== "string") continue;
    imports.set(def.local.name, path.posix.normalize(path.posix.join(dir, source)));
  }
  return imports;
}

function collectClassRefsFromExpr(
  expr: AstNode,
  cssImports: ReadonlyMap<string, string>,
  out: { file: string; className: string }[],
): void {
  const node = unwrapParens(expr);
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    isNode(node.object) &&
    node.object.type === "Identifier" &&
    typeof node.object.name === "string" &&
    isNode(node.property) &&
    node.property.type === "Identifier" &&
    typeof node.property.name === "string"
  ) {
    const cssFile = cssImports.get(node.object.name);
    if (cssFile) out.push({ file: cssFile, className: node.property.name });
    return;
  }
  if (node.type === "TemplateLiteral" && Array.isArray(node.expressions)) {
    for (const sub of node.expressions) {
      if (isNode(sub)) collectClassRefsFromExpr(sub, cssImports, out);
    }
    return;
  }
  if (node.type === "ConditionalExpression") {
    if (isNode(node.consequent)) collectClassRefsFromExpr(node.consequent, cssImports, out);
    if (isNode(node.alternate)) collectClassRefsFromExpr(node.alternate, cssImports, out);
    return;
  }
  if (node.type === "LogicalExpression") {
    if (isNode(node.left)) collectClassRefsFromExpr(node.left, cssImports, out);
    if (isNode(node.right)) collectClassRefsFromExpr(node.right, cssImports, out);
  }
}

function collectAttrClassRefs(
  attr: AstNode | undefined,
  cssImports: ReadonlyMap<string, string>,
): { file: string; className: string }[] {
  const value = attr?.value;
  if (!isNode(value) || value.type !== "JSXExpressionContainer" || !isNode(value.expression)) {
    return [];
  }
  const out: { file: string; className: string }[] = [];
  collectClassRefsFromExpr(value.expression, cssImports, out);
  return out;
}

function baseClassDecls(
  rulesByFile: ReadonlyMap<string, readonly Rule[]>,
  cssFile: string,
  className: string,
): Map<string, string> {
  const rules = rulesByFile.get(cssFile) ?? [];
  const target = `.${className}`;
  const decls = new Map<string, string>();
  for (const r of rules) {
    if (r.context.some((c) => c.startsWith("@media"))) continue;
    if (!splitSelectorList(r.selector).includes(target)) continue;
    for (const [prop, val] of r.entries) decls.set(prop, val);
  }
  return decls;
}

function findSpinnerCenteringContractOffenders(
  files: readonly string[],
  sourceByFile: ReadonlyMap<string, string>,
  rulesByFile: ReadonlyMap<string, readonly Rule[]>,
): string[] {
  const offenders: string[] = [];
  for (const file of files) {
    if (file.startsWith("src/components/design/")) continue;
    const code = sourceByFile.get(file);
    if (!code) continue;
    const { program } = parseTsx(file, code);
    const cssImports = collectCssModuleImports(file, program);
    if (cssImports.size === 0) continue;

    walk(program, (node) => {
      if (
        node.type === "JSXOpeningElement" &&
        isNode(node.name) &&
        node.name.type === "JSXIdentifier" &&
        typeof node.name.name === "string"
      ) {
        const tag = node.name.name;
        if (!LOADING_CONTAINER_TAGS.has(tag)) return;
        const attrs = jsxAttributes(node);
        const refs = collectAttrClassRefs(attrs.get("class"), cssImports);
        for (const ref of refs) {
          const decls = baseClassDecls(rulesByFile, ref.file, ref.className);
          const justify = decls.get("justify-content");
          if (justify !== undefined && justify !== "center") {
            offenders.push(
              `${file}:${lineAt(code, node.start)} <${tag}> class ${ref.className} overrides justify-content: ${justify}`,
            );
          }
          const align = decls.get("align-items");
          if (align !== undefined && align !== "center") {
            offenders.push(
              `${file}:${lineAt(code, node.start)} <${tag}> class ${ref.className} overrides align-items: ${align}`,
            );
          }
          if (tag === "LoadingPane" && decls.get("position") === "absolute") {
            const minH = decls.get("min-height");
            if (minH !== "0" && minH !== "0px") {
              offenders.push(
                `${file}:${lineAt(code, node.start)} <LoadingPane> absolute class ${ref.className} missing min-height: 0`,
              );
            }
          }
        }
        return;
      }

      if (
        node.type === "JSXElement" &&
        isNode(node.openingElement) &&
        isNode(node.openingElement.name) &&
        node.openingElement.name.type === "JSXIdentifier" &&
        (node.openingElement.name.name === "span" || node.openingElement.name.name === "div")
      ) {
        const children = (Array.isArray(node.children) ? node.children : []).filter((child) => {
          if (!isNode(child)) return false;
          if (child.type === "JSXText" && typeof child.value === "string") {
            return child.value.trim().length > 0;
          }
          return true;
        });
        if (children.length !== 1) return;
        const only = children[0];
        if (
          !isNode(only) ||
          only.type !== "JSXElement" ||
          !isNode(only.openingElement) ||
          !isNode(only.openingElement.name) ||
          only.openingElement.name.type !== "JSXIdentifier" ||
          typeof only.openingElement.name.name !== "string" ||
          !SPINNER_COMPONENT_TAGS.has(only.openingElement.name.name)
        ) {
          return;
        }
        const wrapperTag = node.openingElement.name.name;
        const spinnerTag = only.openingElement.name.name;
        const attrs = jsxAttributes(node.openingElement);
        const refs = collectAttrClassRefs(attrs.get("class"), cssImports);
        if (refs.length === 0) return;
        const merged = new Map<string, string>();
        for (const ref of refs) {
          for (const [k, v] of baseClassDecls(rulesByFile, ref.file, ref.className)) {
            merged.set(k, v);
          }
        }
        const display = merged.get("display");
        const aligned =
          merged.get("align-items") === "center" || merged.get("place-items") === "center";
        if (!display || !SPINNER_WRAPPER_DISPLAYS.has(display) || !aligned) {
          offenders.push(
            `${file}:${lineAt(code, node.start)} <${wrapperTag}> wrapping <${spinnerTag}> must use flex/grid centering (display=${display ?? "missing"}, align-items=${merged.get("align-items") ?? "missing"})`,
          );
        }
      }
    });
  }
  return offenders;
}

describe("design system TSX contracts", () => {
  const report = auditDesignSystem(ROOT);
  const tsxFiles = listSrcTsx();
  const sources = new Map(
    tsxFiles.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
  );

  it("requires list toggles to hide at least two items", () => {
    expect(
      tsxFiles.flatMap((file) => findSingleItemToggleOffenders(file, sources.get(file)!)),
    ).toEqual([]);
  });

  it("bans native title= attributes on HTML elements in favor of data-tooltip", () => {
    const offenders = tsxFiles.flatMap((file) => findHtmlTitleOffenders(file, sources.get(file)!));
    expect(
      offenders,
      "Use data-tooltip (rendered by TooltipHost in src/components/ui/TooltipHost.tsx) instead of native title= on HTML elements (iframe is the only allowed exception)",
    ).toEqual([]);
  });

  it("bans data-tooltip on raw disabled <button> elements", () => {
    const offenders = tsxFiles.flatMap((file) =>
      findDisabledRawButtonTooltipOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Use BaseButton (src/components/ui/BaseButton.tsx) or Button (src/components/ui/Button.tsx) instead of raw <button disabled data-tooltip>; they switch to aria-disabled="true" so tooltips stay hoverable',
    ).toEqual([]);
  });

  it("bans raw <kbd> elements outside src/components/ui/Kbd.tsx", () => {
    const offenders = tsxFiles.flatMap((file) => findRawKbdOffenders(file, sources.get(file)!));
    expect(
      offenders,
      "Use Kbd or ShortcutHint from src/components/ui/Kbd.tsx instead of raw <kbd> elements",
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
  });

  it("requires explicit host provenance on content dialogs and core surfaces and checks every data-host-id", () => {
    const { checked, offenders, staleAllowlist } = findComponentHostIdOffenders(
      sources,
      new Set([...REQUIRED_HOST_ID_DIALOGS, ...REQUIRED_HOST_ID_SURFACES]),
      NON_HOST_CONTENT_DIALOG_ALLOWLIST,
    );
    expect(checked).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
    expect(
      staleAllowlist,
      "Remove stale entries from NON_HOST_CONTENT_DIALOG_ALLOWLIST in src/test/contracts/designSystem.test.ts",
    ).toEqual([]);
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
  });

  it('requires instantOpen on every <Popover role="menu">', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findMenuPopoverMotionOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Add instantOpen to <Popover role="menu"> (src/components/ui/Popover.tsx) so menu popovers open immediately without entry animation',
    ).toEqual([]);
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
    const onContextMenuFiles = findOnContextMenuFiles(tsxFiles, sources);
    expect(onContextMenuFiles.length).toBeGreaterThan(0);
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
  });

  it('requires a non-empty aria-label or aria-labelledby on every <Popover role="menu"> and <div role="menu">', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findUnnamedMenuOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Give every <Popover role="menu"> and <div role="menu"> an explicit non-empty aria-label or aria-labelledby',
    ).toEqual([]);
  });

  it("keeps LoadingPane, InlineLoading, and direct Spinner wrappers centered", () => {
    const files = listSrcTsx();
    const sourceByFile = new Map(
      files.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
    );
    const rulesByFile = new Map(
      Object.entries(CSS_SOURCES).map(([cssFile, css]) => [cssFile, parseRules(cssFile, css)]),
    );
    expect(
      findSpinnerCenteringContractOffenders(files, sourceByFile, rulesByFile),
      "Keep LoadingPane/InlineLoading centered (no non-center justify-content/align-items overrides, min-height: 0 on absolute LoadingPane overlays) and wrap bare Spinner/DelayedSpinner in flex/grid centering",
    ).toEqual([]);
  });

  it('bans role="status", aria-live, and <BusyLabel> inside aria-hidden="true" ancestors', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findLiveInsideAriaHiddenOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Do not place role="status", aria-live, or <BusyLabel> inside an aria-hidden="true" subtree; assistive technology suppresses hidden live regions',
    ).toEqual([]);
  });

  it('bans role="alert" / <ErrorBanner> inside role="menu", role="listbox", or role="option", non-option <div> inside role="group" in role="listbox", and <Popover role="listbox"> wrapping non-option chrome', () => {
    const offenders = tsxFiles.flatMap((file) =>
      findAlertInMenuOrListboxAndPopoverListboxOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      'Place alerts/ErrorBanner outside role="menu"/role="listbox"/role="option", keep only options or aria-hidden/presentation/labelledby headings inside role="group" in role="listbox", and keep role="listbox" on the inner option list rather than a Popover wrapping chrome/empty states',
    ).toEqual([]);
  });

  it("flags attachRovingTabIndex called inside a JSX ref callback on dynamic-role containers", () => {
    const offenders = tsxFiles.flatMap((file) =>
      findRovingRefWithDynamicRoleOffenders(file, sources.get(file)!),
    );
    expect(
      offenders,
      "Attach attachRovingTabIndex in a reactive createEffect (with cleanup) instead of a one-shot JSX ref callback when the container or its composite parent has a dynamic role={...}",
    ).toEqual([]);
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
  });

  it("indexes every public src/components/ui/ component in docs/DESIGN_SYSTEM.md Primitives Catalog with a pruned internal-helper allowlist", () => {
    expect(
      report.primitiveCatalog.uncataloged,
      "Add new public src/components/ui/ primitives to ## Primitives Catalog in docs/DESIGN_SYSTEM.md (or, for genuine internal view helpers, UI_CATALOG_INTERNAL_HELPER_ALLOWLIST in scripts/audit-design-system.mjs)",
    ).toEqual([]);
    expect(
      report.primitiveCatalog.staleAllowlist,
      "Remove dead or already-cataloged entries from UI_CATALOG_INTERNAL_HELPER_ALLOWLIST in scripts/audit-design-system.mjs",
    ).toEqual([]);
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
  });

  it("ratchets design-system allowlist and raw-button ceilings so structural debt cannot silently grow", () => {
    const CEILINGS = {
      rawButtons: 1,
      allowlistEntries: 29,
      allowlistCounts: {
        BACKDROP_FILTER_OWNER_ALLOWLIST: 9,
        RADIUS_FULL_BADGE_ALLOWLIST: 7,
        OUTLINE_NONE_SHELL_ALLOWLIST: 6,
        STATIC_DOT_ALLOWLIST: 4,
        INLINE_PROSE_RING_ALLOWLIST: 3,
      } as Readonly<Record<string, number>>,
    };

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

describe("design system TSX detector non-vacuity", () => {
  it("recognizes direct length and count checks on list toggles", () => {
    const check = (when: string) =>
      findSingleItemToggleOffenders("Toggle.tsx", `<Show when={${when}}><CollapseToggle /></Show>`);
    expect(check("rows().other.length > 0")).toHaveLength(1);
    expect(check("!searching() && dormantCount() > 0")).toHaveLength(1);
    expect(check("shouldCollapseList(rows().length)")).toEqual([]);
    expect(check("rows().length >= 2")).toEqual([]);
    expect(check("dormantCount() > 1")).toEqual([]);
  });

  it("keeps nested JSX ancestry and rescans changed contents at the same path", () => {
    const file = "s/Changed.tsx";
    const nested = '<div aria-hidden="true"><span role="status" title="hint" /></div>';
    expect(findHtmlTitleOffenders(file, nested)).toHaveLength(1);
    expect(findLiveInsideAriaHiddenOffenders(file, nested)).toHaveLength(1);
    expect(findHtmlTitleOffenders(file, "<span />")).toEqual([]);
  });

  it.each(["void 0", "undefined as string | undefined", "null!"])(
    "rejects a nullish early host return of %s",
    (value) => {
      const code = `const id = createMemo(() => { if (missing()) return ${value}; return ""; });
        const view = <div data-host-id={id()} />;`;
      expect(findHostIdOffenders("s/Host.tsx", code).offenders).toHaveLength(1);
    },
  );

  it("rejects shadowed helpers, missing hosts and preview fallbacks even through contentHostAttr", () => {
    const code = `import { contentHostAttr, contentHostAttr as resolved, optionalContentHostAttr as optional } from "../../lib/daemon/hostRef";
      import { previewHostAttr } from "../../lib/media/filePreview";
      const preview = previewHostAttr(target);
      function Shadow(contentHostAttr: (host: string) => undefined) {
        return <div data-host-id={contentHostAttr(host)} />;
      }
      const view = <>
        <div data-host-id={contentHostAttr(null)} />
        <div data-host-id={resolved(host)} />
        <div data-host-id={contentHostAttr(undefined)} />
        <div data-host-id={resolved(void 0)} />
        <div data-host-id={resolved(preview ?? "")} />
        <div data-host-id={contentHostAttr(previewHostAttr(target)) ?? ""} />
        <div data-host-id={optional(props.hostId)} />
        <div data-host-id={optional(props.hostId) ?? ""} />
      </>;`;
    const scan = (required: boolean) =>
      findHostIdOffenders("s/Host.tsx", code, { required }).offenders.map(
        (issue) => issue.split(" ")[0],
      );
    const issue = (line: number) => `s/Host.tsx:${line}`;
    expect(scan(true)).toEqual([5, 10, 11, 12, 13, 14, 15].map(issue));
    expect(scan(false)).toEqual([5, 10, 11, 12, 13, 15].map(issue));
  });

  it("tracks multi-hop previewHostAttr aliases and catches missing or leaky data-host-id fallbacks", () => {
    expect(
      findHostIdOffenders("s/Missing.tsx", "export const A = () => <div />;", { required: true })
        .offenders,
    ).toEqual([
      's/Missing.tsx:1 missing data-host-id attribute, add data-host-id={hostId ?? ""} to the host surface',
    ]);

    const hostCases = `
      import { previewHostAttr, previewHostAttr as hostAttr } from "../../lib/media/filePreview";
      export function MemberClean(p: { host?: string }) { return <div data-host-id={p.host ?? ""} />; }
      export function SiblingClean(p: { hostId?: string }) { const host = p.hostId; return <div data-host-id={host ?? ""} />; }
      export function Shadowed() { const previewHostAttr = () => undefined; return <div data-host-id={previewHostAttr()} />; }
      export function ParamFallbackOverride(read: () => string | undefined = () => "") { return <div data-host-id={read()} />; }
      export function SwitchLeak(p: { kind: string; target?: { local: boolean } }) {
        switch (p.kind) {
          case "image":
            const preview = previewHostAttr(p.target);
            const id = preview;
            return <div data-host-id={id ?? ""} />;
          default:
            return null;
        }
      }
      export function ForOfLeak(p: { target?: { local: boolean }; hostId?: string }) {
        const rows = [["preview", previewHostAttr(p.target)]] as const;
        for (const [, id] of rows) {
          return <div data-host-id={id ?? ""} />;
        }
        for (const { fallback = previewHostAttr(p.target), id = fallback } of [{}]) {
          return <div data-host-id={id ?? ""} />;
        }
        const map = { key: previewHostAttr(p.target) };
        for (const key in map) {
          return <div data-host-id={key ?? ""} />;
        }
        return null;
      }
      export function MutableClosureLeak(p: { hostId?: string; target?: { local: boolean } }) {
        let attrs = { id: p.hostId };
        const render = () => {
          const { id } = attrs;
          return <div data-host-id={id ?? ""} />;
        };
        attrs = { id: previewHostAttr(p.target) };
        return render();
      }
      export function AliasWriteLeak(p: { hostId?: string; target?: { local: boolean } }) {
        const attrs = { id: p.hostId };
        const ref = attrs;
        ref.id = previewHostAttr(p.target);
        const { id } = attrs;
        return <div data-host-id={id ?? ""} />;
      }
      export function Sample(p: { hostId?: string; target?: { local: boolean }; remote?: boolean; box?: { id?: string } }) {
        const fnAlias = previewHostAttr;
        const hop1 = fnAlias(p.target);
        const hop2 = hop1;
        const memoHop = createMemo(() => hop2 ?? "");
        const cleanObj = { cleanHost: p.hostId };
        const { cleanHost } = cleanObj;
        const mixed = { destr: hop2, sibling: p.hostId };
        const { destr, sibling } = mixed;
        const paramDefault = (id = previewHostAttr(p.target)) => id ?? "";
        const destrDefault = createMemo(() => { const { id = previewHostAttr(p.target) } = p.box ?? {}; return id ?? ""; });
        let reassigned: string | undefined = "";
        reassigned = hop2;
        const host = previewHostAttr(p.target);
        const earlyUndef = createMemo(() => { if (p.remote) return undefined; return ""; });
        const goodMemo = createMemo(() => (p.remote ? undefined : ""));
        return (
          <>
            <div data-host-id="" />
            <div data-host-id={p.hostId ?? ""} />
            <div data-host-id={cleanHost ?? ""} />
            <div data-host-id={previewHostAttr(p.target)} />
            <div data-host-id={hostAttr(p.target)} />
            <div data-host-id={goodMemo()} />
            <div data-host-id />
            <div data-host-id="srv_gpu" />
            <div data-host-id={p.hostId} />
            <div data-host-id={previewHostAttr(p.target) ?? ""} />
            <div data-host-id={hop2 ?? ""} />
            <div data-host-id={memoHop()} />
            <div data-host-id={destr ?? ""} />
            <div data-host-id={sibling ?? ""} />
            <div data-host-id={paramDefault()} />
            <div data-host-id={destrDefault()} />
            <div data-host-id={reassigned ?? ""} />
            <div data-host-id={host ?? ""} />
            <div data-host-id={earlyUndef()} />
            <div data-host-id={p.target?.local ? undefined : (p.hostId ?? "")} />
          </>
        );
      }
    `;
    const lack = (line: number) =>
      `s/Host.tsx:${line} data-host-id requires hostId ?? "" or contentHostAttr(resolvedHost) for local scope, use previewHostAttr(target) directly for unresolved previews`;
    expect(findHostIdOffenders("s/Host.tsx", hostCases).offenders).toEqual([
      lack(5),
      lack(6),
      lack(12),
      lack(20),
      lack(23),
      lack(35),
      lack(45),
      's/Host.tsx:71 data-host-id has no value, use data-host-id={hostId ?? ""}',
      lack(72),
      lack(73),
      lack(74),
      lack(75),
      lack(76),
      lack(77),
      lack(78),
      lack(79),
      lack(80),
      lack(81),
      lack(82),
      lack(83),
      lack(84),
    ]);
    expect(
      findHostIdOffenders(
        "s/Unimp.tsx",
        "export const X = (p: any) => <div data-host-id={previewHostAttr(p)} />;",
      ).offenders,
    ).toEqual([
      's/Unimp.tsx:1 data-host-id requires hostId ?? "" or contentHostAttr(resolvedHost) for local scope, use previewHostAttr(target) directly for unresolved previews',
    ]);

    expect(
      findHostIdOffenders(
        "s/EarlyNullable.tsx",
        'export const M = (p: { hostId?: string; cond?: boolean }) => { const h = createMemo(() => { if (p.cond) return p.hostId; return ""; }); return <div data-host-id={h()} />; };',
      ).offenders,
    ).toEqual([
      's/EarlyNullable.tsx:1 data-host-id requires hostId ?? "" or contentHostAttr(resolvedHost) for local scope, use previewHostAttr(target) directly for unresolved previews',
    ]);

    const dlgs = new Map([
      ["src/components/f/Surface.tsx", "const view = <main />;"],
      [
        "src/components/f/BadDialog.tsx",
        'export const B = () => <div data-selectable="true">Hi</div>;',
      ],
      [
        "src/components/f/OkDialog.tsx",
        'export const O = (p: { hostId?: string }) => <div data-host-id={p.hostId ?? ""}><Markdown text="hi" /></div>;',
      ],
    ]);
    expect(
      findComponentHostIdOffenders(
        dlgs,
        new Set(["src/components/f/MissingDialog.tsx", "src/components/f/Surface.tsx"]),
        new Set(["src/components/f/OkDialog.tsx"]),
      ),
    ).toEqual({
      checked: 1,
      offenders: [
        "src/components/f/MissingDialog.tsx: required host surface missing, restore it or update REQUIRED_HOST_ID_DIALOGS / REQUIRED_HOST_ID_SURFACES",
        'src/components/f/Surface.tsx:1 missing data-host-id attribute, add data-host-id={hostId ?? ""} to the host surface',
        'src/components/f/BadDialog.tsx:1 missing data-host-id attribute, add data-host-id={hostId ?? ""} to the host surface',
      ],
      staleAllowlist: ["src/components/f/OkDialog.tsx"],
    });
  });

  it("catches dynamic <For> inside interactive surfaces and remaining TSX contract violations", () => {
    const pickerFiles = new Map([
      [
        "src/components/f/Picker.tsx",
        [
          'import { For } from "solid-js";',
          'const STATIC = ["a"] as const;',
          "function Wrap(p: { children: unknown }) { return <MenuPopover>{p.children}</MenuPopover>; }",
          "export const S = (p: { r: () => string[] }) => (<>",
          "<PickerList><For each={p.r()}>{(x) => <div>{x}</div>}</For></PickerList>",
          "<Wrap><For each={p.r()}>{(x) => <div>{x}</div>}</For></Wrap>",
          "<PickerList><For each={STATIC}>{(x) => <div>{x}</div>}</For><Keyed each={p.r()} by={(x) => x}>{(x) => <div>{x()}</div>}</Keyed></PickerList>",
          "<div><For each={p.r()}>{(x) => <div>{x}</div>}</For></div></> );",
        ].join("\n"),
      ],
    ]);
    expect(findInteractiveSurfaceForOffenders([...pickerFiles.keys()], pickerFiles)).toEqual([
      "src/components/f/Picker.tsx:5 <For> inside <PickerList>",
      "src/components/f/Picker.tsx:6 <For> inside <MenuPopover>",
    ]);

    expect(
      findHtmlTitleOffenders(
        "s/a.tsx",
        'export const A = () => <><div title="bad" /><iframe title="ok" /></>;',
      ),
    ).toEqual(["s/a.tsx:1 <div title=...>"]);
    expect(
      findDisabledRawButtonTooltipOffenders(
        "s/a.tsx",
        'export const A = () => <button disabled data-tooltip="t" />;',
      ),
    ).toEqual(["s/a.tsx:1 <button disabled data-tooltip>"]);
    expect(findRawKbdOffenders("s/a.tsx", "export const A = () => <kbd>K</kbd>;")).toEqual([
      "s/a.tsx:1 <kbd>",
    ]);
    expect(
      findLucideStrokeWidthOffenders(
        "s/a.tsx",
        'import { Check, Plus } from "lucide-solid";\nexport const A = () => <><Plus size={16} strokeWidth={2} /><Check strokeWidth={1.85} /><Plus size={16} strokeWidth={1.85} /></>;',
      ).offenders,
    ).toEqual([
      "s/a.tsx:2 <Plus size={16} strokeWidth={2}> violates stroke scale",
      "s/a.tsx:2 <Check size={dynamic} strokeWidth={1.85}> must use 2",
    ]);
    expect(
      findArmedButtonOffenders(
        ["src/components/f/a.tsx"],
        new Map([
          [
            "src/components/f/a.tsx",
            'export const A = () => <><Button data-arm /><Button data-arm role="menuitem" /></>;',
          ],
        ]),
        new Set(["src/components/f/stale.tsx"]),
      ),
    ).toEqual({
      offenders: ["src/components/f/a.tsx:1 <Button data-arm>"],
      stale: ["src/components/f/stale.tsx"],
    });
    expect(
      findMenuPopoverMotionOffenders(
        "s/a.tsx",
        'export const A = () => <><Popover role="menu" /><Popover role="menu" instantOpen /></>;',
      ),
    ).toEqual(['s/a.tsx:1 <Popover role="menu"> missing instantOpen']);
    expect(
      findTextareaComboboxOffenders(
        "s/a.tsx",
        'export const A = () => <textarea role="combobox" />;',
      ),
    ).toEqual(['s/a.tsx:1 <textarea role="combobox">']);
    expect(
      findUnnamedMenuOffenders(
        "s/a.tsx",
        'export const A = () => <><MenuPopover /><div role="menu" /><MenuPopover aria-label="M" /></>;',
      ),
    ).toEqual(["s/a.tsx:1 <MenuPopover>", 's/a.tsx:1 <div role="menu">']);
    expect(
      findLiveInsideAriaHiddenOffenders(
        "s/a.tsx",
        'export const A = () => <div aria-hidden="true"><BusyLabel /></div>;',
      ),
    ).toEqual(['s/a.tsx:1 <BusyLabel> inside aria-hidden="true"']);
    expect(
      findAlertInMenuOrListboxAndPopoverListboxOffenders(
        "s/a.tsx",
        'export const A = () => <><div role="menu"><ErrorBanner /></div><div role="listbox"><div role="group"><div>x</div></div></div><Popover role="listbox"><InlineEmpty /></Popover></>;',
      ),
    ).toEqual([
      's/a.tsx:1 <ErrorBanner> inside role="menu"',
      's/a.tsx:1 non-option <div> inside role="group" in role="listbox"',
      's/a.tsx:1 <Popover role="listbox"> wrapping non-option chrome',
    ]);
    expect(
      findRovingRefWithDynamicRoleOffenders(
        "s/a.tsx",
        "export const A = (p: { r: () => string }) => <div role={p.r()} ref={(el) => attachRovingTabIndex(el)} />;",
      ),
    ).toEqual(["s/a.tsx:1 <div> attachRovingTabIndex in ref with dynamic role"]);
    expect(
      findStaticTagTooltipOffenders(
        ["src/components/f/a.tsx"],
        new Map([
          [
            "src/components/f/a.tsx",
            'export const A = () => <><span data-tooltip="b" /><span data-tooltip="o" data-tooltip-overflow="true" /></>;',
          ],
        ]),
        { "src/components/f/stale.tsx": 1 },
      ),
    ).toEqual({
      offenders: ["src/components/f/a.tsx:1 <span data-tooltip>"],
      stale: ["src/components/f/stale.tsx: listed 1, found 0"],
    });
    expect(
      findOnContextMenuFiles(
        ["src/components/f/bad.tsx", "src/components/f/textOnly.tsx"],
        new Map([
          ["src/components/f/bad.tsx", "export const A = () => <div onContextMenu={() => {}} />;"],
          ["src/components/f/textOnly.tsx", 'export const B = () => <div>{"onContextMenu"}</div>;'],
        ]),
      ),
    ).toEqual(["src/components/f/bad.tsx"]);

    const spinnerCss = "src/components/f/a.module.css";
    const spinnerFiles = new Map([
      [
        "src/components/f/a.tsx",
        [
          'import styles from "./a.module.css";',
          "export const A = () => (",
          "  <>",
          '    <InlineLoading class={styles.left} label="x" />',
          '    <LoadingPane class={styles.abs} label="x" />',
          "    <span class={styles.inlineWrap}><DelayedSpinner size={14} /></span>",
          '    <LoadingPane class={styles.absOk} label="x" />',
          "    <span class={styles.okWrap}><Spinner size={14} /></span>",
          "  </>",
          ");",
        ].join("\n"),
      ],
    ]);
    const spinnerRules = new Map<string, readonly Rule[]>([
      [
        spinnerCss,
        parseRules(
          spinnerCss,
          [
            ".left { justify-content: flex-start; }",
            ".abs { position: absolute; inset: 0; }",
            ".inlineWrap { margin-right: 8px; }",
            ".absOk { position: absolute; inset: 0; min-height: 0; }",
            ".okWrap { display: inline-flex; align-items: center; justify-content: center; }",
          ].join("\n"),
        ),
      ],
    ]);
    expect(
      findSpinnerCenteringContractOffenders([...spinnerFiles.keys()], spinnerFiles, spinnerRules),
    ).toEqual([
      "src/components/f/a.tsx:4 <InlineLoading> class left overrides justify-content: flex-start",
      "src/components/f/a.tsx:5 <LoadingPane> absolute class abs missing min-height: 0",
      "src/components/f/a.tsx:6 <span> wrapping <DelayedSpinner> must use flex/grid centering (display=missing, align-items=missing)",
    ]);
  });
});
