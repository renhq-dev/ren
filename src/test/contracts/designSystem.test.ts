import { globSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import solidLists from "../../../scripts/solid-lists.mjs";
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
  "src/components/ui/MediaViewerDialog.tsx",
]);

const NON_HOST_CONTENT_DIALOG_ALLOWLIST = new Set([
  "src/components/thread/ArchiveWarningDialog.tsx",
  "src/components/timeline/RewindDialog.tsx",
]);

const STATIC_TOOLTIP_TAGS = new Set([
  "span",
  "div",
  "label",
  "p",
  "dd",
  "dt",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "time",
  "code",
  "li",
]);

const STATIC_TOOLTIP_WRAPPERS = new Set(["Pill", "HostTag", "AccountTag", "FileChip"]);

const STATIC_TOOLTIP_ALLOWLIST: Readonly<Record<string, number>> = {
  "src/components/rightSidebar/RightSidebarDetails.tsx": 1,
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

const KEYED_REMOUNT_ALLOWLIST = [
  "composer/PromptCard.tsx Show requestId()",
  "firstRun/HarnessSetup.tsx Show props.client",
  "firstRun/HostSetupCard.tsx Match itemOf(step())",
  "git/FileDiff.tsx Show diffKey()",
  "git/GitWindow.tsx Show phone()",
  "rightSidebar/PrWatchBackgroundRows.tsx Show props.threadKey",
  "settings/DictationSettings.tsx Show props.client",
  'settings/GeneralSettings.tsx Match page() === "titles" && store()',
  'settings/GeneralSettings.tsx Match page() === "predictions" && store()',
  "settings/HarnessesSettings.tsx Match ctrl.openHarnessId()",
  "settings/HostsSettings.tsx Match ctrl.editingHostId()",
  "settings/InstructionsSettings.tsx Match editing()",
  "settings/ProjectsSettings.tsx Match ctrl.editingId()",
  "settings/SettingsDialog.tsx Show activePage()",
  "settings/schedules/SchedulesSettings.tsx Show editing() ? null : selected()?.id",
  "settings/schedules/SchedulesSettings.tsx Show editing()",
  "sidebar/QuickSwitcher.tsx Show historySession()",
  "sidebar/SwitcherResults.tsx Match action()?.action",
  "sidebar/ThreadListMenus.tsx Show m().menu",
  "swarm/SwarmOverlay.tsx Show store",
  "swarm/SwarmOverlay.tsx Show current()",
  "swarm/SwarmOverlay.tsx Show git.value()",
  "terminals/TerminalView.tsx Match store.activeId()",
  "thread/ArchiveWarningDialog.tsx Show entry()",
  "thread/HeartbeatDialog.tsx Show value()",
  "thread/SubagentView.tsx Show timeline()",
  "timeline/FilePreviewDialog.tsx Show path()",
  "timeline/FilePreviewView.tsx Show mountedSession()",
  "timeline/FilePreviewView.tsx Match videoFile()",
  "timeline/FilePreviewView.tsx Show path()",
  "timeline/Timeline.tsx Show !embedded && props.tail && ready() && renderedThreadId()",
  "timeline/TimelineMedia.tsx Show image.imgMountKey()",
  'timeline/VisualDialog.tsx Show `${target().hostId ?? ""}\\0${target().path}`',
  "topBar/TopBar.tsx Show props.thread?.id",
  "ui/Dialog.tsx Show session.id()",
  "ui/HarnessIcon.tsx Show mark()",
  "ui/ImageFrame.tsx Show activeMountKey()",
  "ui/ModelIcon.tsx Show mark()",
  "ui/NameDialog.tsx Show props.request.hint",
  "ui/Popover.tsx Show session.id()",
];

const LIVE_COMPONENTS = new Set(["Shimmer", "LiveDot", "FloatingNotice"]);

function inspectComponentMotion(file: string, code: string) {
  const remounts: string[] = [];
  const offenders: string[] = [];
  const keyed = new Set<AstNode>();
  const { program, module } = parseTsx(file, code);
  const aliases = new Map<string, string>();
  for (const imp of module.staticImports) {
    for (const entry of imp.entries) {
      if (entry.importName.kind === "Name" && entry.importName.name) {
        aliases.set(entry.localName.value, entry.importName.name);
      }
    }
  }
  forEachOpening(program, (node, ancestors) => {
    const name = jsxTagName(node);
    const member = isNode(node.name) && isNode(node.name.property) ? node.name.property.name : null;
    const tag = name ? (aliases.get(name) ?? name) : typeof member === "string" ? member : null;
    const attrs = jsxAttributes(node);
    if ((tag === "Show" || tag === "Match") && !isStaticallyDisabledBoolAttr(attrs.get("keyed"))) {
      keyed.add(node);
      remounts.push(
        `${file.slice("src/components/".length)} ${tag} ${attrRawSource(attrs.get("when"), code)}`,
      );
    }
    if (attrs.has("data-arrive")) {
      for (const event of ["onAnimationEnd", "onAnimationCancel"]) {
        const handler = attrs.get(event);
        if (
          !isNode(handler?.value) ||
          handler.value.type !== "JSXExpressionContainer" ||
          isStaticallyDisabledBoolAttr(handler)
        ) {
          offenders.push(`${file}:${lineAt(code, node.start)} data-arrive missing ${event}`);
        }
      }
    }
    if (!keyed.size) return;
    const parent = ancestors.findLast(
      (ancestor) => ancestor.type === "JSXElement" && ancestor.openingElement !== node,
    );
    if (!isNode(parent?.openingElement) || !keyed.has(parent.openingElement)) return;
    if (
      (tag && LIVE_COMPONENTS.has(tag)) ||
      attrStringBranches(attrs.get("role")).literals.includes("status") ||
      attrs.has("aria-live")
    ) {
      offenders.push(`${file}:${lineAt(code, node.start)} keyed remount of live <${tag}>`);
    }
  });
  return { remounts, offenders };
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

function memberRootIdentifier(node: AstNode): string | null {
  let current = unwrapExpr(node);
  while (current.type === "MemberExpression" && isNode(current.object)) {
    current = unwrapExpr(current.object);
  }
  return current.type === "Identifier" && typeof current.name === "string" ? current.name : null;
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

function attributeExpression(attr: AstNode | undefined): AstNode | null {
  const value = attr?.value;
  if (!isNode(value)) return null;
  return value.type === "JSXExpressionContainer" && isNode(value.expression)
    ? unwrapExpr(value.expression)
    : value;
}

function usesTooltipFocus(attrs: ReadonlyMap<string, AstNode>): boolean {
  const ref = attributeExpression(attrs.get("ref"));
  return (
    ref?.type === "CallExpression" && isNode(ref.callee) && ref.callee.name === "tooltipFocusRef"
  );
}

function hasConditionalTooltipFocus(attrs: ReadonlyMap<string, AstNode>, code: string): boolean {
  const focus = attributeExpression(attrs.get("tabIndex") ?? attrs.get("tabindex"));
  let tip = attributeExpression(attrs.get("data-tooltip"));
  if (
    !tip ||
    focus?.type !== "ConditionalExpression" ||
    !isTabbableExpr(focus.consequent as AstNode)
  )
    return false;
  const test = exprSource(code, focus.test as AstNode);
  if (test === exprSource(code, tip)) return true;
  if (
    tip.type === "ChainExpression" &&
    isNode(tip.expression) &&
    tip.expression.type === "MemberExpression"
  ) {
    return test === exprSource(code, tip.expression.object as AstNode);
  }

  const overflow = attributeExpression(attrs.get("data-tooltip-overflow"));
  if (overflow?.type !== "ConditionalExpression" || !isTrueVal(overflow.consequent as AstNode))
    return false;
  const comparison = overflow.test as AstNode;
  if (comparison.type !== "BinaryExpression" || comparison.operator !== "===") return false;
  const guards: string[] = [];
  if (tip.type === "ConditionalExpression" && isNullishFallbackExpr(tip.alternate as AstNode)) {
    guards.push(exprSource(code, tip.test as AstNode));
    tip = unwrapExpr(tip.consequent as AstNode);
  }
  if (
    tip.type === "LogicalExpression" &&
    tip.operator === "??" &&
    isNullishFallbackExpr(tip.right as AstNode)
  ) {
    tip = unwrapExpr(tip.left as AstNode);
  }
  guards.push(exprSource(code, tip), exprSource(code, comparison).replace("===", "!=="));
  return test === guards.join(" && ");
}

function focusManagedTags(files: readonly string[], sources: ReadonlyMap<string, string>) {
  const managed = new Set<string>();
  for (const file of files) {
    const code = sources.get(file);
    if (!code?.includes("tooltipFocusRef")) continue;
    forEachOpening(parseTsx(file, code).program, (node, ancestors) => {
      const attrs = jsxAttributes(node);
      if (!attrs.has("data-tooltip") || !usesTooltipFocus(attrs)) return;
      const owner = ancestors.findLast((parent) => parent.type === "FunctionDeclaration");
      if (isNode(owner?.id)) managed.add(String(owner.id.name));
    });
  }
  return managed;
}

function findStaticTagTooltipOffenders(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, number>>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const counts = new Map<string, number>();
  const managed = focusManagedTags(files, sources);
  for (const file of files) {
    const code = sources.get(file);
    if (!code?.includes("tooltip")) continue;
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
      if (!tag || (!STATIC_TOOLTIP_TAGS.has(tag) && !STATIC_TOOLTIP_WRAPPERS.has(tag))) return;
      const attrs = jsxAttributes(node);
      if (
        tag === "FileChip" &&
        (!isStaticallyDisabledBoolAttr(attrs.get("interactive")) ||
          !isStaticallyDisabledBoolAttr(attrs.get("onClick")))
      )
        return;
      if (hasTabbableTabIndex(attrs) || usesTooltipFocus(attrs)) return;
      for (const name of STATIC_TOOLTIP_WRAPPERS.has(tag)
        ? ["data-tooltip", "tooltip"]
        : ["data-tooltip"]) {
        if (isStaticallyDisabledBoolAttr(attrs.get(name))) continue;
        if (name === "tooltip" && managed.has(tag)) continue;
        if (
          hasOverflowTooltipAttr(attrs, code, bindings) ||
          hasConditionalTooltipFocus(attrs, code)
        )
          continue;
        sites.push(`${file}:${lineAt(code, node.start)} <${tag} ${name}>`);
      }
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
    if (!imp.moduleRequest.value.startsWith("@lucide/solid")) continue;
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

function rawButtonCount(file: string, code: string) {
  let count = 0;
  forEachOpening(parseTsModule(file, code).program, ({ name }) => {
    if (isNode(name) && name.type === "JSXIdentifier" && name.name === "button") count++;
  });
  return count;
}

function cssAllowlistCounts(file: string, code: string) {
  const counts: [string, number][] = [];
  walk(parseTsModule(file, code).program, ({ type, id, init }) => {
    if (
      type !== "VariableDeclarator" ||
      !isNode(id) ||
      typeof id.name !== "string" ||
      !id.name.endsWith("ALLOWLIST")
    )
      return;
    if (
      !isNode(init) ||
      init.type !== "NewExpression" ||
      !isNode(init.callee) ||
      init.callee.name !== "Set"
    )
      return;
    const arg = Array.isArray(init.arguments) && init.arguments[0];
    const entries = isNode(arg) ? unwrapExpr(arg).elements : [];
    if (!Array.isArray(entries) || entries.some((entry) => entry?.type === "SpreadElement")) {
      throw new Error(file + ": cannot count " + id.name);
    }
    counts.push([id.name, entries.length]);
  });
  return counts;
}

function findUntranslatedCodeOffenders(
  files: readonly string[],
  sourceMap: ReadonlyMap<string, string>,
): string[] {
  const offenders: string[] = [];
  for (const file of files) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    const code = sourceMap.get(file);
    if (!code?.includes("<code")) continue;
    const { program } = parseTsModule(file, code);
    forEachOpening(program, (node, ancestors) => {
      if (!isNode(node.name)) return;
      if (node.name.type !== "JSXIdentifier" || node.name.name !== "code") return;
      const owner = ancestors.findLast(
        (anc) =>
          anc.type === "JSXElement" &&
          isNode(anc.openingElement) &&
          jsxAttributes(anc.openingElement).has("translate"),
      );
      if (
        !isNode(owner?.openingElement) ||
        stringLiteral(jsxAttributes(owner.openingElement).get("translate")) !== "no"
      ) {
        offenders.push(`${file}:${lineAt(code, node.start)} <code>`);
      }
    });
  }
  return offenders;
}

describe("design system TSX contracts", () => {
  const tsxFiles = listSrcTsx();
  const sources = new Map(
    tsxFiles.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
  );

  it("keeps live children mounted and settles every arrival on end and cancellation", () => {
    const motion = tsxFiles
      .filter(
        (file) => file.startsWith("src/components/") && !file.startsWith("src/components/design/"),
      )
      .map((file) => inspectComponentMotion(file, sources.get(file)!));
    expect(motion.flatMap(({ offenders }) => offenders)).toEqual([]);
    expect(
      motion.flatMap(({ remounts }) => remounts).sort(),
      "Reserve keyed Show and Match for reviewed resets and remove stale entries",
    ).toEqual([...KEYED_REMOUNT_ALLOWLIST].sort());
  });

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
      "copy-path": "visible CopyPathButton in FilePreviewDialog/MediaViewer + Shift+F10",
      "copy-thread-id": "keyboard Shift+F10 / ContextMenu key on focused ThreadLink",
      fork: "visible Fork button in TurnFooter + Shift+F10",
      "open-preview": "direct click / Enter on image or file link + Shift+F10",
      "open-thread": "visible Open thread button in ThreadPeekDialog + Cmd/Ctrl+Click + Shift+F10",
      "peek-thread": "direct click / Enter on ThreadLink + Shift+F10",
      reveal: "visible FileActionsMenu Reveal in Finder + Shift+F10",
      rewind: "visible Rewind button in TurnFooter + Shift+F10",
      "save-image": "visible Save button in MediaViewer/StandaloneImage + Shift+F10",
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

  it("keeps non-overflow tooltips on static tags and wrappers keyboard reachable", () => {
    const result = findStaticTagTooltipOffenders(tsxFiles, sources, STATIC_TOOLTIP_ALLOWLIST);
    expect(
      result.offenders,
      "Move tooltip content to a keyboard-reachable target or make it overflow-only",
    ).toEqual([]);
    expect(
      result.stale,
      "Update or remove stale entries in STATIC_TOOLTIP_ALLOWLIST in src/test/contracts/designSystem.test.ts",
    ).toEqual([]);
  });

  it("detects unreachable static targets and distinguishes outer chip and removal controls", () => {
    const file = "src/example.tsx";
    const check = (code: string, allowlist = {}) =>
      findStaticTagTooltipOffenders([file], new Map([[file, code]]), allowlist);
    for (const tag of [
      "dd",
      "dt",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "time",
      "code",
      "li",
      "Pill",
      "AccountTag",
      "HostTag",
      "FileChip",
    ]) {
      const name = tag.endsWith("Tag") ? "tooltip" : "data-tooltip";
      const code = `<>
        <${tag} ${name}="Info" tabindex={-1} />
        <${tag} ${name}="Info" data-tooltip-overflow="true" />
        <${tag} ${name}="Info" tabIndex={0} />
      </>`;
      expect(check(code).offenders).toEqual([`${file}:2 <${tag} ${name}>`]);
    }
    const code = `
      function AccountTag(props) { return <Pill ref={tooltipFocusRef(active)} data-tooltip={props.tooltip} />; }
      const view = <>
        <AccountTag tooltip="Account" />
        <AccountTag data-tooltip="Account" />
        <FileChip onRemove={remove} removeTooltip="Remove" />
        <FileChip interactive={false} onRemove={remove} data-tooltip="Path" />
        <FileChip interactive data-tooltip="Open" />
        <FileChip onClick={open} data-tooltip="Open" />
        <Pill tabindex={full && short !== full ? 0 : undefined} data-tooltip={full} data-tooltip-overflow={short === full ? "true" : undefined} />
        <Pill tabindex={unrelated ? 0 : undefined} data-tooltip={full} data-tooltip-overflow={short === full ? "true" : undefined} />
        <dd tabindex={info ? 0 : undefined} data-tooltip={info?.text} />
        <dd tabindex={ready ? 0 : undefined} data-tooltip={info?.text} />
      </>;
    `;
    expect(check(code).offenders).toEqual([
      `${file}:5 <AccountTag data-tooltip>`,
      `${file}:7 <FileChip data-tooltip>`,
      `${file}:11 <Pill data-tooltip>`,
      `${file}:13 <dd data-tooltip>`,
    ]);
    expect(check(code, { [file]: 2 }).offenders).toHaveLength(1);
    expect(check(code, { [file]: 4 })).toEqual({ offenders: [], stale: [] });
    expect(check(code, { [file]: 5 }).stale).toHaveLength(1);
  });

  it("counts raw buttons and asserted allowlists and rejects indirect entries", () => {
    expect(rawButtonCount("app.tsx", "const app = < button />;")).toBe(1);
    expect(
      cssAllowlistCounts("lists.ts", 'const TEST_ALLOWLIST = new Set(["a", "b"] as const);'),
    ).toEqual([["TEST_ALLOWLIST", 2]]);
    expect(() =>
      cssAllowlistCounts("lists.ts", "const TEST_ALLOWLIST = new Set([...entries]);"),
    ).toThrow(/cannot count TEST_ALLOWLIST/);
  });

  it('requires translate="no" on every product <code> element or its ancestor', () => {
    expect(
      findUntranslatedCodeOffenders(tsxFiles, sources),
      'Add translate="no" to every <code> element (or an enclosing <pre translate="no">) so browser translation never rewrites commands, SHAs, or error codes',
    ).toEqual([]);
  });

  it("ratchets design-system allowlist and raw-button ceilings so structural debt cannot silently grow", () => {
    const rawButtons = tsxFiles
      .filter((file) => !/^src\/components\/(design|ui)\//.test(file))
      .reduce((sum, file) => sum + rawButtonCount(file, sources.get(file)!), 0);
    const counts = globSync(
      ["src/styles/cssInvariants.test.ts", "src/styles/cssInvariants/**/*.ts"],
      { cwd: ROOT },
    ).flatMap((file) => cssAllowlistCounts(file, readFileSync(path.join(ROOT, file), "utf8")));
    const CEILINGS = {
      rawButtons: 1,
      keyedRemounts: 40,
      staticTooltips: 1,
      allowlistEntries: 38,
      allowlistCounts: {
        BACKDROP_FILTER_OWNER_ALLOWLIST: 9,
        FADE_IN_ENTRANCE_ALLOWLIST: 11,
        RADIUS_FULL_BADGE_ALLOWLIST: 7,
        OUTLINE_NONE_SHELL_ALLOWLIST: 4,
        STATIC_DOT_ALLOWLIST: 4,
        INLINE_PROSE_RING_ALLOWLIST: 3,
      } as Readonly<Record<string, number>>,
    };

    expect(
      {
        rawButtons,
        keyedRemounts: KEYED_REMOUNT_ALLOWLIST.length,
        staticTooltips: Object.values(STATIC_TOOLTIP_ALLOWLIST).reduce(
          (total, count) => total + count,
          0,
        ),
        allowlistEntries: counts.reduce((sum, [, count]) => sum + count, 0),
        allowlistCounts: Object.fromEntries(counts),
      },
      "Clean up new drift or tighten ceilings as entries are removed",
    ).toEqual(CEILINGS);
  });

  it("scans a non-empty set of src TSX files", () => {
    expect(tsxFiles.length).toBeGreaterThan(0);
    expect(sources.size).toBe(tsxFiles.length);
  });
});

describe("design system TSX detector non-vacuity", () => {
  it('requires translate="no" on product <code> elements unless inherited from an ancestor', () => {
    const file = "src/components/Example.tsx";
    const synthetic = [
      "export function Demo() {",
      "  return (",
      "    <div>",
      "      <code>bad_code</code>",
      '      <code translate="no">good_code</code>',
      '      <pre translate="no"><code>inherited_code</code></pre>',
      '      <pre translate="no"><code translate="yes">bad_override</code></pre>',
      "    </div>",
      "  );",
      "}",
    ].join("\n");
    expect(findUntranslatedCodeOffenders([file], new Map([[file, synthetic]]))).toEqual([
      `${file}:4 <code>`,
      `${file}:7 <code>`,
    ]);
  });

  it("detects keyed live children through fragments and render callbacks independently of the allowlist", () => {
    const check = (code: string) => inspectComponentMotion("src/components/Example.tsx", code);
    for (const child of [
      "<Shimmer />",
      "<LiveDot />",
      "<FloatingNotice />",
      '<span role={"status"} />',
      '<div aria-live="polite" />',
    ]) {
      expect(check(`<Show keyed when={id()}>{() => <>${child}</>}</Show>`).offenders).toHaveLength(
        1,
      );
      expect(check(`<Match when={id()} keyed={true}>${child}</Match>`).offenders).toHaveLength(1);
      expect(check(`<Show when={id()}>${child}</Show>`).offenders).toEqual([]);
    }
    expect(
      check("<Solid.Show keyed when={id()}><UI.LiveDot /></Solid.Show>").offenders,
    ).toHaveLength(1);
    expect(
      check(`
      import { Match as Case } from "solid-js";
      <><Show when={session()} keyed><Panel /></Show>
        <Case keyed when={file()}><Video /></Case>
        <Show keyed={false} when={label()}><LiveDot /></Show></>
    `),
    ).toEqual({
      remounts: ["Example.tsx Show session()", "Example.tsx Match file()"],
      offenders: [],
    });
  });

  it("requires end and cancellation cleanup on the arriving element itself", () => {
    const check = (code: string) =>
      inspectComponentMotion("src/components/Example.tsx", code).offenders;
    expect(
      check(
        "<div data-arrive={arrival.motion()} onAnimationEnd={arrival.settle} onAnimationCancel={arrival.settle} />",
      ),
    ).toEqual([]);
    expect(
      check(
        "<div data-arrive={active()}><span onAnimationEnd={done} onAnimationCancel={done}/></div>",
      ),
    ).toHaveLength(2);
    expect(
      check("<div data-arrive={active()} onAnimationEnd={done} onAnimationCancel={undefined} />"),
    ).toHaveLength(1);
    expect(check("<div data-arrive={active()} onAnimationCancel={done} />")).toHaveLength(1);
  });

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

  it("reports JSX maps without autofixing daemon lists to identity-keyed For", () => {
    const reports: unknown[] = [];
    const rule = solidLists.rules["jsx-lists"].create({
      options: [],
      settings: { solid: { version: 2 } },
      report: (finding: unknown) => reports.push(finding),
    });
    const code =
      "const rows = items.map(render); const ui = <>{items.map(x => <Row item={x} />)}</>;";
    walkWithAncestors(parseTsx("lists.tsx", code).program, (node, ancestors) => {
      if (node.type === "CallExpression")
        rule.CallExpression?.({
          ...node,
          parent: { ...ancestors.at(-1), parent: ancestors.at(-2) },
        });
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]).not.toHaveProperty("fix");
  });

  it("catches remaining TSX contract violations", () => {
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
        'import { Check, Plus } from "@lucide/solid";\nexport const A = () => <><Plus size={16} strokeWidth={2} /><Check strokeWidth={1.85} /><Plus size={16} strokeWidth={1.85} /></>;',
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
            'export const A = () => <><span data-tooltip="b" /><span data-tooltip="o" data-tooltip-overflow="true" /><time data-tooltip="date" /><time tabindex={0} data-tooltip="date" /><h3 data-tooltip="path" /></>;',
          ],
        ]),
        { "src/components/f/stale.tsx": 1 },
      ),
    ).toEqual({
      offenders: [
        "src/components/f/a.tsx:1 <span data-tooltip>",
        "src/components/f/a.tsx:1 <time data-tooltip>",
        "src/components/f/a.tsx:1 <h3 data-tooltip>",
      ],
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
