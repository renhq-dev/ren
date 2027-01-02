import { globSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { managedTooltipTags, staticTooltips } from "../../../oxlint.config.ts";
import { importAliases, keyedRemount, lucideImports } from "../../../scripts/lib/oxlint-jsx.mjs";
import { focusManagedTags } from "../../../scripts/lib/oxlint-coverage";
import {
  CSS_SOURCES,
  hasPseudoElement,
  parseRules,
  parseSelectors,
  subjectClasses,
  subjectCompound,
  type Rule,
} from "../../styles/cssInvariants/parse";
import { isNode, jsxAttributes, parseTsModule, walk, type AstNode } from "../ast";
import { cssAllowlistCounts } from "./lib/designCounts";
import { findSpinnerCenteringContractOffenders } from "./lib/spinnerCentering";
import { filesUnder, isShipped, isTest, read, readSources, ROOT } from "./lib/sources";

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
  "shared/BrandIcons.tsx Show props.mark",
  "shared/ImageFrame.tsx Show activeMountKey()",
  "shell/NameDialog.tsx Show props.request.hint",
  "sidebar/QuickSwitcher.tsx Show historySession()",
  "sidebar/SwitcherResults.tsx Match action()?.action",
  "sidebar/ThreadListMenus.tsx Show m().menu",
  "swarm/SwarmOverlay.tsx Show store",
  "swarm/SwarmOverlay.tsx Show current()",
  "swarm/SwarmOverlay.tsx Show git.value()",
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
  "topBar/TopBar.tsx Show workspace.presentedReadyThread()?.id",
  "ui/Dialog.tsx Show session.id()",
  "ui/Popover.tsx Show session.id()",
];

const INTERNAL_UI_PRIMITIVE_HELPERS = new Set([
  "BaseButton",
  "DialogBackdrop",
  "DisclosureChevron",
  "Localized",
  "Popover",
]);

function findUiPrimitiveGalleryProblems(
  uiPrimitives: readonly string[],
  designUiImports: ReadonlySet<string>,
  internalHelpers: ReadonlySet<string>,
): string[] {
  const uiSet = new Set(uiPrimitives);
  const missing = uiPrimitives
    .filter((name) => !designUiImports.has(name) && !internalHelpers.has(name))
    .map((name) => `missing in design gallery: src/components/ui/${name}.tsx`);
  const stale = [...internalHelpers]
    .filter((name) => !uiSet.has(name) || designUiImports.has(name))
    .sort()
    .map((name) => `stale internal helper: ${name}`);
  return [...missing, ...stale];
}

function collectDesignUiImports(sources: ReadonlyMap<string, string>): Set<string> {
  const imported = new Set<string>();
  for (const [file, code] of sources) {
    if (!file.startsWith("src/components/design/") || !file.endsWith(".tsx")) continue;
    for (const item of parseTsModule(file, code).module.staticImports) {
      const match = /^\.\.\/ui\/([^/.]+)(?:\.tsx?)?$/.exec(item.moduleRequest.value);
      if (match?.[1]) imported.add(match[1]);
    }
  }
  return imported;
}

function forEachOpening(program: AstNode, visit: (node: AstNode) => void) {
  walk(program, (node) => {
    if (node.type === "JSXOpeningElement") visit(node);
  });
}

function findOnContextMenuFiles(sources: ReadonlyMap<string, string>): string[] {
  const found: string[] = [];
  for (const [file, code] of sources) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    if (!code.includes("onContextMenu")) continue;
    const { program } = parseTsModule(file, code);
    let hasAttr = false;
    forEachOpening(program, (node) => {
      if (jsxAttributes(node).has("onContextMenu")) hasAttr = true;
    });
    if (hasAttr) found.push(file);
  }
  return found;
}

function rawButtonCount(file: string, code: string) {
  let count = 0;
  forEachOpening(parseTsModule(file, code).program, ({ name }) => {
    if (isNode(name) && name.type === "JSXIdentifier" && name.name === "button") count++;
  });
  return count;
}

const TURN_FOOTER_CONTENT_PROPS = [
  "timestamp",
  "durationMs",
  "duration",
  "onFork",
  "onRewind",
  "reserveFork",
  "reserveRewind",
] as const;

function findEmptyTurnFooterOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    if (!code.includes("TurnFooter")) continue;
    const visit = (node: unknown, insideShow: boolean): void => {
      if (!isNode(node)) return;
      if (node.type === "JSXElement" && isNode(node.openingElement)) {
        const open = node.openingElement;
        const tag = isNode(open.name) && open.name.type === "JSXIdentifier" ? open.name.name : null;
        if (tag === "TurnFooter") {
          const attrs = jsxAttributes(open);
          const textAttr = attrs.get("text");
          const hasExplicitEmptyText =
            isNode(textAttr) &&
            textAttr.type === "JSXAttribute" &&
            isNode(textAttr.value) &&
            textAttr.value.type === "Literal" &&
            typeof textAttr.value.value === "string" &&
            textAttr.value.value.trim() === "";
          const hasOtherContentProp = TURN_FOOTER_CONTENT_PROPS.some((prop) => attrs.has(prop));
          if (hasExplicitEmptyText || (!hasOtherContentProp && (!textAttr || !insideShow))) {
            offenders.push(file);
          }
        }
        const nextInsideShow = insideShow || tag === "Show";
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) {
            for (const item of value) visit(item, nextInsideShow);
          } else {
            visit(value, nextInsideShow);
          }
        }
        return;
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
          for (const item of value) visit(item, insideShow);
        } else {
          visit(value, insideShow);
        }
      }
    };
    visit(parseTsModule(file, code).program, false);
  }
  return offenders;
}

const SCROLL_FADE_SLOTS: Readonly<Record<string, readonly string[]>> = {
  "src/components/composer/QueueBar.tsx": ["attachments"],
  "src/components/composer/PromptCard.tsx": ["code", "plan", "scope", "questions"],
  "src/components/timeline/WorkflowRow.tsx": ["json"],
  "src/components/timeline/WaitingMenu.tsx": ["list"],
};

function refUsesScrollFade(attr: AstNode | undefined): boolean {
  if (!isNode(attr) || attr.type !== "JSXAttribute" || !isNode(attr.value)) return false;
  let found = false;
  walk(attr.value, (node) => {
    if (
      !found &&
      node.type === "Identifier" &&
      (node.name === "scrollFadeRef" || node.name === "attachScrollFade")
    ) {
      found = true;
    }
  });
  return found;
}

function findMissingScrollFadeOffenders(
  sources: ReadonlyMap<string, string>,
  slotsByFile: Readonly<Record<string, readonly string[]>> = SCROLL_FADE_SLOTS,
): string[] {
  const offenders: string[] = [];
  for (const [file, slots] of Object.entries(slotsByFile)) {
    const code = sources.get(file);
    if (!code) {
      offenders.push(`${file} missing`);
      continue;
    }
    const seen = new Set<string>();
    forEachOpening(parseTsModule(file, code).program, (node) => {
      const attrs = jsxAttributes(node);
      const refs = classRefsInAttr(attrs.get("class"));
      const matched = slots.filter((slot) => refs.has(slot));
      if (matched.length === 0) return;
      for (const slot of matched) seen.add(slot);
      if (!refUsesScrollFade(attrs.get("ref"))) {
        offenders.push(`${file} .${matched.join("/.")} missing scrollFadeRef`);
      }
    });
    for (const slot of slots) {
      if (!seen.has(slot)) offenders.push(`${file} missing .${slot}`);
    }
  }
  return offenders;
}

const BUTTON_FEEDBACK_PROPS = ["background", "background-color", "border-color", "color"] as const;
const BUTTON_BASE_FILL_PROPS = ["background", "background-color", "border-color"] as const;

function collectButtonConsumerClasses(
  sources: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const classesByCss = new Map<string, Set<string>>();
  for (const [file, code] of sources) {
    if (
      !file.startsWith("src/components/") ||
      file.startsWith("src/components/design/") ||
      file.startsWith("src/components/ui/")
    ) {
      continue;
    }
    if (!code.includes("<Button")) continue;
    const parsed = parseTsModule(file, code);
    const cssImports = new Map<string, string>();
    for (const item of parsed.module.staticImports) {
      const spec = item.moduleRequest.value;
      if (!spec.endsWith(".module.css")) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      for (const entry of item.entries) {
        if (entry.importName.kind === "Default" && entry.localName.value) {
          cssImports.set(entry.localName.value, resolved);
        }
      }
    }
    if (cssImports.size === 0) continue;
    forEachOpening(parsed.program, (node) => {
      if (!isNode(node.name) || node.name.type !== "JSXIdentifier" || node.name.name !== "Button") {
        return;
      }
      const classAttr = jsxAttributes(node).get("class");
      if (!isNode(classAttr) || classAttr.type !== "JSXAttribute" || !isNode(classAttr.value)) {
        return;
      }
      walk(classAttr.value, (expr) => {
        if (
          expr.type === "MemberExpression" &&
          !expr.computed &&
          isNode(expr.object) &&
          expr.object.type === "Identifier" &&
          typeof expr.object.name === "string" &&
          isNode(expr.property) &&
          expr.property.type === "Identifier" &&
          typeof expr.property.name === "string"
        ) {
          const cssFile = cssImports.get(expr.object.name);
          if (!cssFile) return;
          const set = classesByCss.get(cssFile) ?? new Set<string>();
          set.add(`.${expr.property.name}`);
          classesByCss.set(cssFile, set);
        }
      });
    });
  }
  return classesByCss;
}

function findButtonLayerShadowOffenders(
  sources: ReadonlyMap<string, string>,
  rulesByFile: ReadonlyMap<string, readonly Rule[]>,
): string[] {
  const classesByCss = collectButtonConsumerClasses(sources);
  const offenders: string[] = [];
  for (const [cssFile, classes] of [...classesByCss.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const fileRules = rulesByFile.get(cssFile);
    if (!fileRules) continue;
    for (const cls of [...classes].sort()) {
      const baseProps = new Set<string>();
      const hoverProps = new Set<string>();
      const activeProps = new Set<string>();
      for (const r of fileRules) {
        if (r.context.includes("@layer primitives")) continue;
        if (r.context.some((c) => c.includes("forced-colors: active"))) continue;
        for (const sel of parseSelectors(r.selector)) {
          const subject = subjectCompound(sel);
          if (hasPseudoElement(subject)) continue;
          if (!subjectClasses(sel).includes(cls)) continue;
          const subjectText = subject.map((part) => part.toString()).join("");
          const hasHover = /:hover\b/i.test(subjectText);
          const hasActive = /:active\b/i.test(subjectText);
          const hasDisabled = /:disabled\b|aria-disabled/i.test(subjectText);
          const hasStateAttr =
            /aria-expanded|aria-pressed|data-state|data-arm/i.test(subjectText) ||
            subjectClasses(sel).some((c) => /(?:Open|Active)$/.test(c));
          if (hasHover || hasActive) {
            const touchesFeedback =
              BUTTON_FEEDBACK_PROPS.some((p) => r.decls.has(p)) || r.decls.has("transform");
            if (touchesFeedback && !hasDisabled) {
              offenders.push(`${cssFile}:${r.line} ${cls} unguarded :hover/:active override`);
            }
            for (const prop of BUTTON_FEEDBACK_PROPS) {
              if (!r.decls.has(prop)) continue;
              const canonical = prop === "background-color" ? "background" : prop;
              if (hasHover) hoverProps.add(canonical);
              if (hasActive) activeProps.add(canonical);
            }
          } else if (!hasDisabled && !hasStateAttr) {
            for (const prop of BUTTON_BASE_FILL_PROPS) {
              if (!r.decls.has(prop)) continue;
              baseProps.add(prop === "background-color" ? "background" : prop);
            }
          }
        }
      }
      for (const prop of baseProps) {
        if (!hoverProps.has(prop) || !activeProps.has(prop)) {
          offenders.push(
            `${cssFile} ${cls} unlayered base ${prop} shadows @layer primitives Button :hover/:active`,
          );
        }
      }
      for (const prop of hoverProps) {
        if (!activeProps.has(prop)) {
          offenders.push(`${cssFile} ${cls} unlayered :hover ${prop} missing paired :active`);
        }
      }
    }
  }
  return offenders;
}

function findEditorialListProseOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    if (!code.includes("EditorialList")) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (node.type !== "JSXElement" || !isNode(node.openingElement)) return;
      const name = node.openingElement.name;
      if (!isNode(name) || name.type !== "JSXIdentifier" || name.name !== "EditorialList") return;
      const children = Array.isArray(node.children) ? node.children : [];
      for (const child of children) {
        if (
          isNode(child) &&
          child.type === "JSXElement" &&
          isNode(child.openingElement) &&
          isNode(child.openingElement.name) &&
          child.openingElement.name.type === "JSXIdentifier" &&
          child.openingElement.name.name === "p"
        ) {
          offenders.push(file);
        }
      }
    });
  }
  return offenders;
}

function isBooleanTrueAttr(attr: AstNode | undefined): boolean {
  if (!isNode(attr) || attr.type !== "JSXAttribute") return false;
  if (attr.value === null) return true;
  return (
    isNode(attr.value) &&
    attr.value.type === "JSXExpressionContainer" &&
    isNode(attr.value.expression) &&
    attr.value.expression.type === "Literal" &&
    attr.value.expression.value === true
  );
}

const FILE_LIST_DIFF_COUNTS_SPECS: ReadonlyArray<{
  file: string;
  enclosingFn?: string;
  requireDelCol?: boolean;
}> = [
  { file: "src/components/git/FileTree.tsx", requireDelCol: true },
  { file: "src/components/git/gitNav.tsx", enclosingFn: "FileRow" },
  { file: "src/components/git/DiffFileList.tsx", requireDelCol: true },
  { file: "src/components/timeline/TurnDiffStrip.tsx", requireDelCol: true },
];

function findUnalignedFileListDiffCountsOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const spec of FILE_LIST_DIFF_COUNTS_SPECS) {
    const code = sources.get(spec.file);
    if (!code) {
      offenders.push(`${spec.file} missing`);
      continue;
    }
    const { program } = parseTsModule(spec.file, code);
    if (spec.requireDelCol) {
      if (!code.includes("--diff-del-col") || !code.includes("diffRemovalColWidth")) {
        offenders.push(`${spec.file} missing shared --diff-del-col width`);
      }
      if (spec.file === "src/components/git/DiffFileList.tsx") continue;
    }
    let alignedFound = false;
    const inspect = (root: AstNode, strictEveryCall: boolean) => {
      forEachOpening(root, (node) => {
        if (
          !isNode(node.name) ||
          node.name.type !== "JSXIdentifier" ||
          node.name.name !== "DiffCounts"
        )
          return;
        const aligned = isBooleanTrueAttr(jsxAttributes(node).get("aligned"));
        if (aligned) alignedFound = true;
        else if (strictEveryCall) offenders.push(`${spec.file} unaligned DiffCounts`);
      });
    };
    if (spec.enclosingFn) {
      let foundFn = false;
      walk(program, (node) => {
        if (
          node.type === "FunctionDeclaration" &&
          isNode(node.id) &&
          node.id.name === spec.enclosingFn
        ) {
          foundFn = true;
          inspect(node, true);
        }
      });
      if (!foundFn) offenders.push(`${spec.file} missing ${spec.enclosingFn}`);
    } else if (spec.file === "src/components/timeline/TurnDiffStrip.tsx") {
      let foundDisclosure = false;
      walk(program, (node) => {
        if (
          node.type === "JSXElement" &&
          isNode(node.openingElement) &&
          isNode(node.openingElement.name) &&
          node.openingElement.name.type === "JSXIdentifier" &&
          node.openingElement.name.name === "Disclosure"
        ) {
          foundDisclosure = true;
          inspect(node, true);
        }
      });
      if (!foundDisclosure) offenders.push(`${spec.file} missing Disclosure`);
    } else {
      inspect(program, true);
    }
    if (!alignedFound) offenders.push(`${spec.file} missing aligned DiffCounts`);
  }
  return offenders;
}

const BIDI_TITLE_SLOTS: Readonly<Record<string, readonly string[]>> = {
  "src/components/topBar/ThreadTitleMenu.tsx": ["title", "titleOut", "project"],
  "src/components/sidebar/ThreadListRow.tsx": ["name", "nameOut"],
  "src/components/sidebar/ThreadListFolder.tsx": ["folderName"],
  "src/components/sidebar/ThreadListDragOverlay.tsx": ["dragGhostName", "folderName"],
  "src/components/sidebar/SwitcherResults.tsx": ["title"],
  "src/components/sidebar/SwitcherHistory.tsx": ["historyTitle"],
  "src/components/rightSidebar/ActivityRows.tsx": ["navLabel"],
  "src/components/rightSidebar/RightSidebarContent.tsx": ["metaVal"],
  "src/components/rightSidebar/SwarmSection.tsx": ["summaryTitle", "name"],
  "src/components/rightSidebar/WorkflowParts.tsx": ["name", "title", "label"],
  "src/components/settings/schedules/SchedulesSettings.tsx": ["rowTitle"],
  "src/components/settings/ProfileList.tsx": ["name"],
  "src/components/settings/SkillsSettings.tsx": ["title"],
  "src/components/swarm/PeerLink.tsx": ["clip"],
  "src/components/timeline/PrWatchRows.tsx": [
    "threadMessageSender",
    "threadMessagePrLabel",
    "queuedTitle",
  ],
  "src/components/timeline/SwarmRow.tsx": ["clip"],
  "src/components/timeline/ThreadMessageCard.tsx": ["threadMessageSender"],
  "src/components/timeline/VisualFrame.tsx": ["title"],
  "src/components/ui/DialogHeader.tsx": ["crumbLabel"],
  "src/components/ui/Select.tsx": ["value", "optionLabel"],
  "src/components/shared/EntityTags.tsx": ["text", "label"],
  "src/components/composer/MentionPopover.tsx": ["title"],
  "src/components/composer/NewThreadCanvas.tsx": ["forkSource"],
  "src/components/composer/LocationPickerViews.tsx": ["rowTitle"],
  "src/components/composer/LocationHostMenu.tsx": ["selectorLabel", "rowLabel"],
  "src/components/composer/QueueBar.tsx": ["threadMessageSender"],
  "src/components/terminals/TerminalLocationMenu.tsx": ["rowLabel"],
};

function classRefsInAttr(attr: AstNode | undefined): Set<string> {
  const refs = new Set<string>();
  if (!isNode(attr) || attr.type !== "JSXAttribute" || !isNode(attr.value)) return refs;
  walk(attr.value, (node) => {
    if (
      node.type === "MemberExpression" &&
      !node.computed &&
      isNode(node.property) &&
      node.property.type === "Identifier" &&
      typeof node.property.name === "string"
    ) {
      refs.add(node.property.name);
    }
  });
  return refs;
}

function elementIsIsolated(el: AstNode): boolean {
  const open = el.openingElement;
  if (
    isNode(open) &&
    isNode(open.name) &&
    open.name.type === "JSXIdentifier" &&
    (open.name.name === "bdi" || open.name.name === "MiddleTruncate")
  ) {
    return true;
  }
  const children = Array.isArray(el.children) ? el.children : [];
  let hasBdiChild = false;
  for (const child of children) {
    if (!isNode(child)) continue;
    if (child.type === "JSXText" && typeof child.value === "string" && child.value.trim() === "")
      continue;
    if (
      child.type === "JSXElement" &&
      isNode(child.openingElement) &&
      isNode(child.openingElement.name) &&
      child.openingElement.name.type === "JSXIdentifier" &&
      child.openingElement.name.name === "bdi"
    ) {
      hasBdiChild = true;
      continue;
    }
    return false;
  }
  return hasBdiChild;
}

function findUnisolatedTitleOffenders(
  sources: ReadonlyMap<string, string>,
  slotsByFile: Readonly<Record<string, readonly string[]>> = BIDI_TITLE_SLOTS,
): string[] {
  const offenders: string[] = [];
  for (const [file, slots] of Object.entries(slotsByFile)) {
    const code = sources.get(file);
    if (!code) {
      offenders.push(`${file} missing`);
      continue;
    }
    const seen = new Set<string>();
    walk(parseTsModule(file, code).program, (node) => {
      if (node.type !== "JSXElement" || !isNode(node.openingElement)) return;
      const refs = classRefsInAttr(jsxAttributes(node.openingElement).get("class"));
      const matched = slots.filter((slot) => refs.has(slot));
      if (matched.length === 0) return;
      for (const slot of matched) seen.add(slot);
      if (!elementIsIsolated(node)) {
        offenders.push(`${file} unisolated .${matched.join("/.")}`);
      }
    });
    for (const slot of slots) {
      if (!seen.has(slot)) offenders.push(`${file} missing .${slot}`);
    }
  }
  return offenders;
}

function findRawButtonInMessagePaneOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    if (!code.includes("MessagePane") || !code.includes("Button")) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (
        node.type !== "JSXElement" ||
        !isNode(node.openingElement) ||
        !isNode(node.openingElement.name) ||
        node.openingElement.name.type !== "JSXIdentifier" ||
        node.openingElement.name.name !== "MessagePane"
      )
        return;
      forEachOpening(node, (inner) => {
        if (
          isNode(inner.name) &&
          inner.name.type === "JSXIdentifier" &&
          inner.name.name === "Button"
        ) {
          offenders.push(file);
        }
      });
    });
  }
  return offenders;
}

function findRawSectionHeadingOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (
      !file.startsWith("src/components/") ||
      file.startsWith("src/components/design/") ||
      file.startsWith("src/components/ui/")
    )
      continue;
    if (!code.includes("<h3")) continue;
    forEachOpening(parseTsModule(file, code).program, (node) => {
      if (!isNode(node.name) || node.name.type !== "JSXIdentifier" || node.name.name !== "h3")
        return;
      if (classRefsInAttr(jsxAttributes(node).get("class")).has("section")) {
        offenders.push(file);
      }
    });
  }
  return offenders;
}

const RAW_ALERT_BANNER_ALLOWLIST = new Set(["src/components/whatsNew/ReleaseNotesContent.tsx"]);

function findRawAlertBannerOffenders(
  sources: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string> = RAW_ALERT_BANNER_ALLOWLIST,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const [file, code] of sources) {
    if (
      !file.startsWith("src/components/") ||
      file.startsWith("src/components/design/") ||
      file.startsWith("src/components/ui/")
    )
      continue;
    if (!code.includes("alert")) continue;
    let flagged = false;
    walk(parseTsModule(file, code).program, (node) => {
      if (
        node.type !== "JSXElement" ||
        !isNode(node.openingElement) ||
        !isNode(node.openingElement.name) ||
        node.openingElement.name.type !== "JSXIdentifier" ||
        node.openingElement.name.name !== "div"
      )
        return;
      const attrs = jsxAttributes(node.openingElement);
      const role = attrs.get("role");
      if (
        !isNode(role) ||
        role.type !== "JSXAttribute" ||
        !isNode(role.value) ||
        role.value.type !== "Literal" ||
        role.value.value !== "alert"
      )
        return;
      let hasButton = false;
      forEachOpening(node, (inner) => {
        if (
          isNode(inner.name) &&
          inner.name.type === "JSXIdentifier" &&
          (inner.name.name === "Button" || inner.name.name === "BaseButton")
        ) {
          hasButton = true;
        }
      });
      if (hasButton) flagged = true;
    });
    if (!flagged) continue;
    if (allowlist.has(file)) used.add(file);
    else offenders.push(file);
  }
  const stale = [...allowlist].filter((entry) => !used.has(entry)).sort();
  return { offenders, stale };
}

const ROW_CONTAINERS = new Set([
  "div",
  "span",
  "header",
  "footer",
  "nav",
  "section",
  "form",
  "search",
  "menu",
  "fieldset",
]);
const FLOW_WRAPPERS = new Set(["Show", "Switch", "Match", "For", "Keyed"]);

function collectDirectRowButtons(children: readonly unknown[], out: string[]) {
  for (const child of children) {
    if (!isNode(child)) continue;
    if (child.type === "JSXFragment" && Array.isArray(child.children)) {
      collectDirectRowButtons(child.children, out);
      continue;
    }
    if (child.type !== "JSXElement" || !isNode(child.openingElement)) continue;
    const tag = child.openingElement.name;
    if (!isNode(tag) || tag.type !== "JSXIdentifier" || typeof tag.name !== "string") continue;
    if (tag.name === "Button") {
      const sizeAttr = jsxAttributes(child.openingElement).get("size");
      if (!sizeAttr) {
        out.push("md");
      } else if (
        isNode(sizeAttr) &&
        sizeAttr.type === "JSXAttribute" &&
        isNode(sizeAttr.value) &&
        sizeAttr.value.type === "Literal" &&
        typeof sizeAttr.value.value === "string"
      ) {
        out.push(sizeAttr.value.value);
      }
      continue;
    }
    if (FLOW_WRAPPERS.has(tag.name)) {
      const fallback = jsxAttributes(child.openingElement).get("fallback");
      if (isNode(fallback) && fallback.type === "JSXAttribute" && isNode(fallback.value)) {
        const expr =
          fallback.value.type === "JSXExpressionContainer" ? fallback.value.expression : null;
        if (expr) collectDirectRowButtons([expr], out);
      }
      if (Array.isArray(child.children)) collectDirectRowButtons(child.children, out);
    }
  }
}

function findSameRowButtonSizeMismatchOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (
      !file.startsWith("src/components/") ||
      file.startsWith("src/components/design/") ||
      file.startsWith("src/components/ui/")
    )
      continue;
    if (!code.includes("<Button")) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (node.type !== "JSXElement" || !isNode(node.openingElement)) return;
      const tag = node.openingElement.name;
      if (
        !isNode(tag) ||
        tag.type !== "JSXIdentifier" ||
        typeof tag.name !== "string" ||
        !ROW_CONTAINERS.has(tag.name)
      )
        return;
      const sizes: string[] = [];
      if (Array.isArray(node.children)) collectDirectRowButtons(node.children, sizes);
      if (sizes.length < 2 || !sizes.includes("xs")) return;
      const others = [...new Set(sizes.filter((s) => s !== "xs"))].sort();
      if (others.length > 0) {
        offenders.push(
          `${file} mixes Button size="xs" with ${others.map((s) => `size="${s}"`).join(", ")}`,
        );
      }
    });
  }
  return offenders;
}

describe("design system ratchets", () => {
  const srcFiles = filesUnder("src");
  const shippedSrc = srcFiles.filter(isShipped);
  const tsxFiles = srcFiles.filter((file) => file.endsWith(".tsx") && !isTest(file));
  const sources = readSources([...new Set([...shippedSrc, ...tsxFiles])]);
  const tsxSources = new Map(tsxFiles.map((file) => [file, sources.get(file)!]));

  it("keeps empty-text TurnFooters out of wake cards", () => {
    expect(
      findEmptyTurnFooterOffenders(tsxSources),
      "Guard dynamic text-only <TurnFooter> with <Show> or pass timestamp/actions instead of rendering an empty footer",
    ).toEqual([]);
  });

  it("attaches scroll-fade refs on timeline and composer scroll regions including QueueBar .attachments", () => {
    expect(
      findMissingScrollFadeOffenders(tsxSources),
      "Attach scrollFadeRef() or attachScrollFade() to every bounded timeline/composer scroll region",
    ).toEqual([]);
    const queueCss = CSS_SOURCES["src/components/composer/QueueBar.module.css"] ?? "";
    const queueRules = parseRules("src/components/composer/QueueBar.module.css", queueCss);
    expect(
      queueRules.some(
        (r) =>
          r.selector === ".attachments" &&
          r.entries.some(([prop, val]) => prop === "composes" && /\bthin\b/.test(val)),
      ),
      "Keep QueueBar .attachments composing scroll.module.css thin so vertical overflow scrolls with fade",
    ).toBe(true);
  });

  it("prevents unlayered Button consumer rules from shadowing @layer primitives :hover/:active feedback", () => {
    const rulesByFile = new Map(
      Object.entries(CSS_SOURCES).map(([cssFile, css]) => [cssFile, parseRules(cssFile, css)]),
    );
    expect(
      findButtonLayerShadowOffenders(tsxSources, rulesByFile),
      "Wrap Button overrides in @layer primitives or pair unlayered base/:hover rules with matching :active and :not(:disabled, [aria-disabled='true']) guards",
    ).toEqual([]);
  });

  it("keeps prose notes outside EditorialList cards", () => {
    expect(
      findEditorialListProseOffenders(tsxSources),
      "Render notes outside EditorialList via EditorialSplitCard asideFooter instead of <p> inside .groupCard",
    ).toEqual([]);
  });

  it("aligns DiffCounts columns in multi-row file lists", () => {
    expect(
      findUnalignedFileListDiffCountsOffenders(tsxSources),
      "Pass aligned to <DiffCounts> in multi-row file lists so additions and deletions keep separate tabular tracks",
    ).toEqual([]);
  });

  it("isolates dynamic user titles with <bdi>", () => {
    expect(
      findUnisolatedTitleOffenders(tsxSources),
      "Wrap dynamic thread, folder, schedule, and profile titles in <bdi> so mixed RTL/CJK strings cannot reorder adjacent chrome",
    ).toEqual([]);
  });

  it("routes MessagePane CTAs through PaneAction, section headings through SectionHeader, and actionable alerts through ErrorBanner/Callout", () => {
    expect(
      findRawButtonInMessagePaneOffenders(tsxSources),
      "Use <PaneAction> instead of raw <Button> inside <MessagePane>",
    ).toEqual([]);
    expect(
      findRawSectionHeadingOffenders(tsxSources),
      "Use <SectionHeader as='h3'> instead of raw <h3 class={styles.section}>",
    ).toEqual([]);
    expect(
      findRawAlertBannerOffenders(tsxSources),
      "Use <ErrorBanner>, <Callout>, or <MessagePane error> instead of raw <div role='alert'> with buttons, and prune stale entries from RAW_ALERT_BANNER_ALLOWLIST",
    ).toEqual({ offenders: [], stale: [] });
  });

  it("keeps same-row Buttons matched when pairing text and xs icon controls", () => {
    expect(
      findSameRowButtonSizeMismatchOffenders(tsxSources),
      'Match sibling Button heights in the same row using size="xs" instead of mixing size="sm" beside size="xs" icon controls',
    ).toEqual([]);
  });

  it("uses semantic headings for SplitDialog rail titles, names focusable SwarmFeed scrollers, and routes offline Settings panes through OfflinePane", () => {
    const divRailTitles: string[] = [];
    for (const [file, code] of tsxSources) {
      if (!file.startsWith("src/components/") || file.startsWith("src/components/design/"))
        continue;
      if (!code.includes("railTitle")) continue;
      forEachOpening(parseTsModule(file, code).program, (node) => {
        if (!isNode(node.name) || node.name.type !== "JSXIdentifier" || node.name.name !== "div")
          return;
        if (classRefsInAttr(jsxAttributes(node).get("class")).has("railTitle")) {
          divRailTitles.push(file);
        }
      });
    }
    expect(divRailTitles, "Render SplitDialog .railTitle with <h2> instead of <div>").toEqual([]);

    const swarmFeed = tsxSources.get("src/components/swarm/SwarmFeed.tsx") ?? "";
    expect(swarmFeed).toContain('role="region"');
    expect(swarmFeed).toContain("aria-label=");

    const bareOfflinePanes: string[] = [];
    for (const [file, code] of tsxSources) {
      if (
        !file.startsWith("src/components/settings/") ||
        file === "src/components/settings/SettingsParts.tsx"
      )
        continue;
      if (code.includes('<MessagePane title={t("errors.common.notConnected")}')) {
        bareOfflinePanes.push(file);
      }
    }
    expect(
      bareOfflinePanes,
      "Use <OfflinePane /> from SettingsParts.tsx instead of bare <MessagePane title={t('errors.common.notConnected')} />",
    ).toEqual([]);
  });

  it("scans a non-empty set of src TSX files", () => {
    expect(tsxFiles.length).toBeGreaterThan(0);
    expect(tsxSources.size).toBe(tsxFiles.length);
  });

  it("keeps the keyed reset inventory exact and exercises the icon and host rules", () => {
    const remounts: string[] = [];
    let icons = 0;
    let hosts = 0;
    for (const [file, code] of tsxSources) {
      if (!file.startsWith("src/components/")) continue;
      const { program } = parseTsModule(file, code);
      const imports = lucideImports(program);
      const aliases = importAliases(program);
      forEachOpening(program, (node) => {
        if (isNode(node.name) && imports.has(node.name.name)) icons++;
        if (jsxAttributes(node).has("data-host-id")) hosts++;
        if (file.startsWith("src/components/design/")) return;
        const reset = keyedRemount(node, aliases, code);
        if (reset) remounts.push(`${file.slice("src/components/".length)} ${reset}`);
      });
    }
    expect(icons).toBeGreaterThan(0);
    expect(hosts).toBeGreaterThan(0);
    expect(
      remounts.sort(),
      "Reserve keyed Show and Match for reviewed resets and remove stale entries",
    ).toEqual([...KEYED_REMOUNT_ALLOWLIST].sort());
  });

  it("exempts only tooltip wrappers that manage keyboard focus themselves", () => {
    expect(focusManagedTags(tsxSources)).toEqual(new Set(managedTooltipTags));
  });

  it("ensures every ContextMenu action and onContextMenu surface has a non-right-click trigger", () => {
    const contextLib = sources.get("src/lib/interaction/contextMenu.ts")!;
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
    const onContextMenuFiles = findOnContextMenuFiles(tsxSources);
    expect(onContextMenuFiles.length).toBeGreaterThan(0);
    expect(
      onContextMenuFiles.filter((file) => !auditedOnContextMenuFiles.has(file)),
      "Every component adding onContextMenu must expose a visible trigger or keyboard path and be audited here",
    ).toEqual([]);

    const auditedProvideContextMenuFiles = new Set(["src/components/timeline/TimelineRow.tsx"]);
    const provideContextMenuFiles: string[] = [];
    for (const [file, code] of tsxSources) {
      if (
        !file.startsWith("src/components/") ||
        file.startsWith("src/components/design/") ||
        file === "src/components/shell/ContextMenu.tsx"
      ) {
        continue;
      }
      if (!code.includes("provideContextMenu")) continue;
      provideContextMenuFiles.push(file);
    }
    expect(
      provideContextMenuFiles.filter((file) => !auditedProvideContextMenuFiles.has(file)),
      "Every component registering provideContextMenu must expose a visible trigger or keyboard focus path and be audited here",
    ).toEqual([]);
  });

  it("keeps LoadingPane, InlineLoading, and direct Spinner wrappers centered", () => {
    const rulesByFile = new Map(
      Object.entries(CSS_SOURCES).map(([cssFile, css]) => [cssFile, parseRules(cssFile, css)]),
    );
    expect(
      findSpinnerCenteringContractOffenders(tsxSources, rulesByFile),
      "Keep LoadingPane/InlineLoading centered (no non-center justify-content/align-items overrides, min-height: 0 on absolute LoadingPane overlays) and wrap bare Spinner/DelayedSpinner in flex/grid centering",
    ).toEqual([]);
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

  it("ratchets design-system allowlist and raw-button ceilings so structural debt cannot silently grow", () => {
    const rawButtons = tsxFiles
      .filter((file) => !/^src\/components\/(design|ui)\//.test(file))
      .reduce((sum, file) => sum + rawButtonCount(file, tsxSources.get(file)!), 0);
    const counts = globSync(
      ["src/styles/cssInvariants.test.ts", "src/styles/cssInvariants/**/*.ts"],
      { cwd: ROOT },
    ).flatMap((file) => cssAllowlistCounts(file, read(file)));
    const CEILINGS = {
      rawButtons: 1,
      keyedRemounts: 38,
      staticTooltips: 1,
      allowlistEntries: 44,
      allowlistCounts: {
        BACKDROP_FILTER_OWNER_ALLOWLIST: 9,
        DIRECT_ON_GLASS_ALLOWLIST: 7,
        FADE_IN_ENTRANCE_ALLOWLIST: 11,
        RADIUS_FULL_BADGE_ALLOWLIST: 7,
        OUTLINE_NONE_SHELL_ALLOWLIST: 4,
        STATIC_DOT_ALLOWLIST: 3,
        INLINE_PROSE_RING_ALLOWLIST: 2,
        STATEFUL_SUBTREE_SUBJECT_ALLOWLIST: 1,
      } as Readonly<Record<string, number>>,
    };

    expect(
      {
        rawButtons,
        keyedRemounts: KEYED_REMOUNT_ALLOWLIST.length,
        staticTooltips: Object.values(staticTooltips).reduce((total, count) => total + count, 0),
        allowlistEntries: counts.reduce((sum, [, count]) => sum + count, 0),
        allowlistCounts: Object.fromEntries(counts),
      },
      "Clean up new drift or tighten ceilings as entries are removed",
    ).toEqual(CEILINGS);
  });

  it("distinguishes context menu handlers from JSX text", () => {
    expect(
      findOnContextMenuFiles(
        new Map([
          ["src/components/f/bad.tsx", "export const A = () => <div onContextMenu={() => {}} />;"],
          ["src/components/f/textOnly.tsx", 'export const B = () => <div>{"onContextMenu"}</div>;'],
        ]),
      ),
    ).toEqual(["src/components/f/bad.tsx"]);
  });

  it("catches empty TurnFooters, prose inside EditorialList, unaligned file DiffCounts, and unisolated titles", () => {
    expect(
      findEmptyTurnFooterOffenders(
        new Map([
          ["src/components/a/BadStatic.tsx", 'export const A = () => <TurnFooter text="" />;'],
          ["src/components/a/BadEmpty.tsx", "export const E = () => <TurnFooter />;"],
          [
            "src/components/a/BadStaticMeta.tsx",
            'export const F = () => <TurnFooter text="" timestamp={ts()} />;',
          ],
          [
            "src/components/a/BadDynamic.tsx",
            "export const B = () => <TurnFooter text={body()} />;",
          ],
          [
            "src/components/a/OkGuarded.tsx",
            "export const C = () => <Show when={body().trim()}><TurnFooter text={body()} /></Show>;",
          ],
          [
            "src/components/a/OkTimestamp.tsx",
            "export const D = () => <TurnFooter text={body()} timestamp={ts()} />;",
          ],
          [
            "src/components/a/OkMetaOnly.tsx",
            "export const G = () => <TurnFooter align='right' timestamp={ts()} duration={dur()} />;",
          ],
        ]),
      ),
    ).toEqual([
      "src/components/a/BadStatic.tsx",
      "src/components/a/BadEmpty.tsx",
      "src/components/a/BadStaticMeta.tsx",
      "src/components/a/BadDynamic.tsx",
    ]);

    expect(
      findMissingScrollFadeOffenders(
        new Map([
          [
            "src/components/composer/QueueBar.tsx",
            "export const Bad = () => <div class={styles.attachments} />;",
          ],
          [
            "src/components/timeline/WorkflowRow.tsx",
            "export const Ok = () => <pre ref={scrollFadeRef()} class={styles.json} />;",
          ],
        ]),
        {
          "src/components/composer/QueueBar.tsx": ["attachments"],
          "src/components/timeline/WorkflowRow.tsx": ["json"],
        },
      ),
    ).toEqual(["src/components/composer/QueueBar.tsx .attachments missing scrollFadeRef"]);

    const buttonCss = "src/components/f/Btn.module.css";
    const buttonTsx = new Map([
      [
        "src/components/f/Btn.tsx",
        [
          'import styles from "./Btn.module.css";',
          "export const A = () => (",
          "  <>",
          "    <Button class={styles.baseShadow} />",
          "    <Button class={styles.hoverOnly} />",
          "    <Button class={styles.unguarded} />",
          "    <Button class={styles.layeredOk} />",
          "    <Button class={styles.pairedOk} />",
          "  </>",
          ");",
        ].join("\n"),
      ],
    ]);
    const buttonRules = new Map<string, readonly Rule[]>([
      [
        buttonCss,
        parseRules(
          buttonCss,
          [
            ".baseShadow { background: var(--bg-surface); }",
            '.hoverOnly:hover:not(:disabled, [aria-disabled="true"]) { color: var(--text-primary); }',
            ".unguarded:hover { color: var(--text-primary); }",
            ".unguarded:active { color: var(--text-primary); }",
            "@layer primitives { .layeredOk { background: var(--bg-active); } }",
            ".pairedOk { background: transparent; color: var(--text-muted); }",
            '.pairedOk:hover:not(:disabled, [aria-disabled="true"]) { background: var(--bg-hover); color: var(--text-primary); }',
            '.pairedOk:active:not(:disabled, [aria-disabled="true"]) { background: var(--bg-active); color: var(--text-primary); }',
          ].join("\n"),
        ),
      ],
    ]);
    expect(findButtonLayerShadowOffenders(buttonTsx, buttonRules)).toEqual([
      `${buttonCss} .baseShadow unlayered base background shadows @layer primitives Button :hover/:active`,
      `${buttonCss} .hoverOnly unlayered :hover color missing paired :active`,
      `${buttonCss}:3 .unguarded unguarded :hover/:active override`,
      `${buttonCss}:4 .unguarded unguarded :hover/:active override`,
    ]);

    expect(
      findEditorialListProseOffenders(
        new Map([
          [
            "src/components/a/Bad.tsx",
            "export const A = () => <EditorialList><p>Note</p></EditorialList>;",
          ],
          [
            "src/components/a/Ok.tsx",
            "export const B = () => <EditorialList><a href='/'>Go</a></EditorialList>;",
          ],
        ]),
      ),
    ).toEqual(["src/components/a/Bad.tsx"]);

    expect(
      findUnalignedFileListDiffCountsOffenders(
        new Map([
          [
            "src/components/git/FileTree.tsx",
            "export const A = () => <DiffCounts added={1} removed={0} hideZero aligned={false} />;",
          ],
          [
            "src/components/git/gitNav.tsx",
            "export function FileRow() { return <DiffCounts added={1} removed={0} hideZero />; } export function FileTitle() { return <DiffCounts added={1} removed={0} hideZero />; }",
          ],
          [
            "src/components/git/DiffFileList.tsx",
            'export const L = () => <div style={{ "--diff-del-col": diffRemovalColWidth([]) }} />;',
          ],
          [
            "src/components/timeline/TurnDiffStrip.tsx",
            'export const B = () => <><DiffCounts added={1} removed={0} /><Disclosure><div style={{ "--diff-del-col": diffRemovalColWidth([]) }}><DiffCounts added={1} removed={0} hideZero aligned /></div></Disclosure></>;',
          ],
        ]),
      ),
    ).toEqual([
      "src/components/git/FileTree.tsx missing shared --diff-del-col width",
      "src/components/git/FileTree.tsx unaligned DiffCounts",
      "src/components/git/FileTree.tsx missing aligned DiffCounts",
      "src/components/git/gitNav.tsx unaligned DiffCounts",
      "src/components/git/gitNav.tsx missing aligned DiffCounts",
    ]);

    expect(
      findUnisolatedTitleOffenders(
        new Map([
          [
            "src/components/topBar/ThreadTitleMenu.tsx",
            "export const A = () => <><bdi class={styles.title}>{t()}</bdi><span class={styles.titleOut}>{prev()}</span></>;",
          ],
          [
            "src/components/sidebar/ThreadListRow.tsx",
            "export const B = () => <><span class={styles.name}>{n()}</span><bdi class={styles.nameOut}>{prev()}</bdi></>;",
          ],
          [
            "src/components/sidebar/ThreadListFolder.tsx",
            "export const C = () => <bdi class={styles.folderName}>{name}</bdi>;",
          ],
          [
            "src/components/sidebar/ThreadListDragOverlay.tsx",
            "export const D = () => <><span class={styles.dragGhostName}><bdi>{a}</bdi></span><span class={styles.folderName}><bdi>{b}</bdi></span></>;",
          ],
          [
            "src/components/sidebar/SwitcherResults.tsx",
            "export const E = () => <bdi class={styles.title}>{title}</bdi>;",
          ],
          [
            "src/components/sidebar/SwitcherHistory.tsx",
            "export const F = () => <span class={styles.historyTitle}><bdi>{title}</bdi></span>;",
          ],
          [
            "src/components/rightSidebar/ActivityRows.tsx",
            "export const G = () => <bdi class={styles.navLabel}>{label}</bdi>;",
          ],
          [
            "src/components/settings/schedules/SchedulesSettings.tsx",
            "export const H = () => <span class={styles.rowTitle}><bdi>{title}</bdi></span>;",
          ],
          [
            "src/components/settings/ProfileList.tsx",
            "export const I = () => <><span class={styles.name}><bdi>{p().name}</bdi></span><span class={styles.name}>{ghost().name}</span></>;",
          ],
        ]),
        {
          "src/components/topBar/ThreadTitleMenu.tsx": ["title", "titleOut"],
          "src/components/sidebar/ThreadListRow.tsx": ["name", "nameOut"],
          "src/components/sidebar/ThreadListFolder.tsx": ["folderName"],
          "src/components/sidebar/ThreadListDragOverlay.tsx": ["dragGhostName", "folderName"],
          "src/components/sidebar/SwitcherResults.tsx": ["title"],
          "src/components/sidebar/SwitcherHistory.tsx": ["historyTitle"],
          "src/components/rightSidebar/ActivityRows.tsx": ["navLabel"],
          "src/components/settings/schedules/SchedulesSettings.tsx": ["rowTitle"],
          "src/components/settings/ProfileList.tsx": ["name"],
        },
      ),
    ).toEqual([
      "src/components/topBar/ThreadTitleMenu.tsx unisolated .titleOut",
      "src/components/sidebar/ThreadListRow.tsx unisolated .name",
      "src/components/settings/ProfileList.tsx unisolated .name",
    ]);
    expect(
      findRawButtonInMessagePaneOffenders(
        new Map([
          [
            "src/components/a/Bad.tsx",
            "export const A = () => <MessagePane title='x'><Button>Retry</Button></MessagePane>;",
          ],
          [
            "src/components/a/Ok.tsx",
            "export const B = () => <MessagePane title='x'><PaneAction>Retry</PaneAction></MessagePane>;",
          ],
        ]),
      ),
    ).toEqual(["src/components/a/Bad.tsx"]);

    expect(
      findRawSectionHeadingOffenders(
        new Map([
          [
            "src/components/a/Bad.tsx",
            "export const A = () => <h3 class={styles.section}>Peers</h3>;",
          ],
          [
            "src/components/a/Ok.tsx",
            "export const B = () => <SectionHeader as='h3' label='Peers' />;",
          ],
        ]),
      ),
    ).toEqual(["src/components/a/Bad.tsx"]);

    expect(
      findRawAlertBannerOffenders(
        new Map([
          [
            "src/components/a/Bad.tsx",
            "export const A = () => <div role='alert'>Err <Button>Retry</Button></div>;",
          ],
          [
            "src/components/a/BadStyled.tsx",
            "export const B = () => <div class={styles.banner} role='alert'>Err <Button>Retry</Button></div>;",
          ],
          [
            "src/components/a/Allowed.tsx",
            "export const C = () => <div class={styles.inlineError} role='alert'><Button>Retry</Button></div>;",
          ],
          [
            "src/components/a/Ok.tsx",
            "export const D = () => <div class={styles.srOnly} role='alert'>Err</div>;",
          ],
        ]),
        new Set(["src/components/a/Allowed.tsx", "src/components/a/Stale.tsx"]),
      ),
    ).toEqual({
      offenders: ["src/components/a/Bad.tsx", "src/components/a/BadStyled.tsx"],
      stale: ["src/components/a/Stale.tsx"],
    });

    expect(
      findSameRowButtonSizeMismatchOffenders(
        new Map([
          [
            "src/components/a/BadTransfer.tsx",
            'export const A = () => <div><Show when={ok()}><Button size="sm">Choose</Button></Show><Button size="xs" icon /></div>;',
          ],
          [
            "src/components/a/BadSearch.tsx",
            'export const B = () => <div><Show when={err()} fallback={<Button size="xs" icon />}><Button size="sm">Retry</Button></Show><Button size="xs" icon /></div>;',
          ],
          [
            "src/components/a/OkRow.tsx",
            'export const C = () => <div><Show when={err()} fallback={<Button size="xs" icon />}><Button size="xs">Retry</Button></Show><Button size="xs" icon /></div>;',
          ],
        ]),
      ),
    ).toEqual([
      'src/components/a/BadTransfer.tsx mixes Button size="xs" with size="sm"',
      'src/components/a/BadSearch.tsx mixes Button size="xs" with size="sm"',
    ]);
  });

  it("catches misaligned loaders and accepts centered wrappers", () => {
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
    expect(findSpinnerCenteringContractOffenders(spinnerFiles, spinnerRules)).toEqual([
      "src/components/f/a.tsx:4 <InlineLoading> class left overrides justify-content: flex-start",
      "src/components/f/a.tsx:5 <LoadingPane> absolute class abs missing min-height: 0",
      "src/components/f/a.tsx:6 <span> wrapping <DelayedSpinner> must use flex/grid centering (display=missing, align-items=missing)",
    ]);
  });

  it("showcases every public src/components/ui primitive in the design gallery", () => {
    const uiPrimitives = filesUnder("src/components/ui")
      .filter((file) => file.endsWith(".tsx") && isShipped(file))
      .map((file) => path.basename(file, ".tsx"))
      .sort();
    const designSources = readSources(filesUnder("src/components/design").filter(isShipped));
    const designUiImports = collectDesignUiImports(designSources);
    expect(uiPrimitives.length).toBeGreaterThan(0);
    expect(designUiImports.size).toBeGreaterThan(0);
    expect(
      findUiPrimitiveGalleryProblems(uiPrimitives, designUiImports, INTERNAL_UI_PRIMITIVE_HELPERS),
    ).toEqual([]);
    expect(
      findUiPrimitiveGalleryProblems(
        ["Button", "NewWidget", "Helper"],
        new Set(["Button", "Helper"]),
        new Set(["Helper", "Removed"]),
      ),
    ).toEqual([
      "missing in design gallery: src/components/ui/NewWidget.tsx",
      "stale internal helper: Helper",
      "stale internal helper: Removed",
    ]);
  });
});
