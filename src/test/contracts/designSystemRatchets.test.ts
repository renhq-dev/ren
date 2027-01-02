import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { managedTooltipTags, staticTooltips } from "../../../oxlint.config.ts";
import { importAliases, keyedRemount, lucideImports } from "../../../scripts/lib/oxlint-jsx.mjs";
import { focusManagedTags } from "../../../scripts/lib/oxlint-coverage";
import { CSS_SOURCES, parseRules, type Rule } from "../../styles/cssInvariants/parse";
import { isNode, jsxAttributes, parseTsModule, walk, type AstNode } from "../ast";
import {
  countRawResizeObservers,
  cssAllowlistCounts,
  findDisallowedComponentEffects,
  isFeatureComponentFile,
} from "./lib/designCounts";
import { findSpinnerCenteringContractOffenders } from "./lib/spinnerCentering";
import { filesUnder, isShipped, isTest, read, readSources, ROOT } from "./lib/sources";

const RAW_RESIZE_OBSERVER_ALLOWLIST: Readonly<Record<string, number>> = {
  "src/lib/motion/observeSize.ts": 1,
};
const RAW_RESIZE_OBSERVER_MAX_CALLS = 1;

const COMPONENT_CREATE_EFFECT_ALLOWLIST: Readonly<Record<string, number>> = {};
const COMPONENT_CREATE_EFFECT_MAX_FILES = 0;
const COMPONENT_CREATE_EFFECT_MAX_CALLS = 0;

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
  "topBar/TopBar.tsx Show workspace.presentedReadyThread()?.id",
  "ui/Dialog.tsx Show session.id()",
  "ui/Popover.tsx Show session.id()",
];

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

function findEmptyTurnFooterOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    if (!code.includes("TurnFooter")) continue;
    forEachOpening(parseTsModule(file, code).program, (node) => {
      if (
        !isNode(node.name) ||
        node.name.type !== "JSXIdentifier" ||
        node.name.name !== "TurnFooter"
      )
        return;
      const textAttr = jsxAttributes(node).get("text");
      if (
        isNode(textAttr) &&
        textAttr.type === "JSXAttribute" &&
        isNode(textAttr.value) &&
        textAttr.value.type === "Literal" &&
        textAttr.value.value === ""
      ) {
        offenders.push(file);
      }
    });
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
  "src/components/rightSidebar/WorkflowParts.tsx": ["name"],
  "src/components/settings/schedules/SchedulesSettings.tsx": ["rowTitle"],
  "src/components/settings/ProfileList.tsx": ["name"],
  "src/components/settings/SkillsSettings.tsx": ["title"],
  "src/components/swarm/PeerLink.tsx": ["clip"],
  "src/components/timeline/SwarmRow.tsx": ["clip"],
  "src/components/timeline/VisualFrame.tsx": ["title"],
  "src/components/ui/DialogHeader.tsx": ["crumbLabel"],
  "src/components/ui/Select.tsx": ["value", "optionLabel"],
  "src/components/shared/EntityTags.tsx": ["text", "label"],
  "src/components/composer/MentionPopover.tsx": ["title"],
  "src/components/composer/NewThreadCanvas.tsx": ["forkSource"],
  "src/components/composer/LocationPickerViews.tsx": ["rowTitle"],
  "src/components/composer/LocationHostMenu.tsx": ["selectorLabel", "rowLabel"],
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

function findRawAlertBannerOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of sources) {
    if (
      !file.startsWith("src/components/") ||
      file.startsWith("src/components/design/") ||
      file.startsWith("src/components/ui/")
    )
      continue;
    if (!code.includes("alert")) continue;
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
      if (attrs.has("class")) return;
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
      if (hasButton) offenders.push(file);
    });
  }
  return offenders;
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
      'Pass timestamp directly to MessageCard instead of rendering an orphan <TurnFooter text="" />',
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
      "Use <ErrorBanner>, <Callout>, or <MessagePane error> instead of raw <div role='alert'> with buttons",
    ).toEqual([]);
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

  it("confines raw ResizeObserver construction to observeSize", () => {
    const counts: Record<string, number> = {};
    for (const file of shippedSrc) {
      const count = countRawResizeObservers(file, sources.get(file)!);
      if (count) counts[file] = count;
    }
    expect(counts, "Use observeSize or remove stale ResizeObserver entries").toEqual(
      RAW_RESIZE_OBSERVER_ALLOWLIST,
    );
    expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(
      RAW_RESIZE_OBSERVER_MAX_CALLS,
    );
  });

  it("confines raw createEffect calls in feature src/components/ to the ratcheted allowlist", () => {
    expect(shippedSrc.filter(isFeatureComponentFile).length).toBeGreaterThan(0);
    const result = findDisallowedComponentEffects(sources, COMPONENT_CREATE_EFFECT_ALLOWLIST);
    expect(
      result.offenders,
      "Do not add raw createEffect calls in feature src/components/; use audited primitives in src/lib/interaction/reactive.ts, src/lib/settings/hostResource.ts, or a controller in src/lib/",
    ).toEqual([]);
    expect(
      result.stale,
      "Tighten or remove stale entries in COMPONENT_CREATE_EFFECT_ALLOWLIST in designSystemRatchets.test.ts",
    ).toEqual([]);

    const allowlistEntries = Object.entries(COMPONENT_CREATE_EFFECT_ALLOWLIST);
    const totalAllowedCalls = allowlistEntries.reduce((sum, [, count]) => sum + count, 0);
    expect(
      allowlistEntries.length,
      `Do not expand COMPONENT_CREATE_EFFECT_ALLOWLIST beyond ${COMPONENT_CREATE_EFFECT_MAX_FILES} files`,
    ).toBeLessThanOrEqual(COMPONENT_CREATE_EFFECT_MAX_FILES);
    expect(
      totalAllowedCalls,
      `Do not expand COMPONENT_CREATE_EFFECT_ALLOWLIST beyond ${COMPONENT_CREATE_EFFECT_MAX_CALLS} calls`,
    ).toBeLessThanOrEqual(COMPONENT_CREATE_EFFECT_MAX_CALLS);
  });

  it("keeps focus handoff and terminal actions delegated to overlay.ts", () => {
    const focusHandoff = sources.get("src/lib/interaction/focusHandoff.ts") ?? "";
    expect(
      focusHandoff,
      "focusHandoff.ts must delegate isFocusableTarget and focusablesInScope to overlay.ts",
    ).toContain("canTakeFocus(");
    expect(
      focusHandoff,
      "focusHandoff.ts must delegate focusablesInScope to tabbableIn from overlay.ts",
    ).toContain("tabbableIn(");
    const terminalViewActions = sources.get("src/lib/terminals/terminalViewActions.ts") ?? "";
    expect(
      terminalViewActions,
      "terminalViewActions.ts must delegate focusability checks to canTakeFocus / firstFocusable from overlay.ts",
    ).toContain("canTakeFocus(");
    expect(
      terminalViewActions,
      "terminalViewActions.ts must not define a local focusableCandidate helper",
    ).not.toContain("focusableCandidate");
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
      keyedRemounts: 39,
      staticTooltips: 1,
      allowlistEntries: 37,
      allowlistCounts: {
        BACKDROP_FILTER_OWNER_ALLOWLIST: 9,
        FADE_IN_ENTRANCE_ALLOWLIST: 11,
        RADIUS_FULL_BADGE_ALLOWLIST: 7,
        OUTLINE_NONE_SHELL_ALLOWLIST: 4,
        STATIC_DOT_ALLOWLIST: 4,
        INLINE_PROSE_RING_ALLOWLIST: 2,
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

  it("counts only direct and global ResizeObserver construction", () => {
    const count = (code: string) => countRawResizeObservers("src/example.ts", code);
    expect(
      count(
        'new ResizeObserver(sync); new window.ResizeObserver(sync); new globalThis["ResizeObserver"](sync);',
      ),
    ).toBe(3);
    expect(
      count(
        'const example = "new ResizeObserver(sync)"; observeSize([el], sync); new other.ResizeObserver(sync);',
      ),
    ).toBe(0);
  });

  it("detects aliased effects in features and stale entries while allowing UI primitives", () => {
    const fxFiles = new Map([
      [
        "src/components/feature/A.tsx",
        'import { createEffect as fx } from "solid-js";\nfx(() => value(), () => {});',
      ],
      [
        "src/components/ui/Btn.tsx",
        'import { createEffect } from "solid-js";\ncreateEffect(() => value(), () => {});',
      ],
    ]);
    expect(
      findDisallowedComponentEffects(fxFiles, { "src/components/feature/Stale.tsx": 1 }),
    ).toEqual({
      offenders: ["src/components/feature/A.tsx:2"],
      stale: ["src/components/feature/Stale.tsx: listed 1, found 0"],
    });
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
          ["src/components/a/Bad.tsx", 'export const A = () => <TurnFooter text="" />;'],
          ["src/components/a/Ok.tsx", "export const B = () => <TurnFooter text={body()} />;"],
        ]),
      ),
    ).toEqual(["src/components/a/Bad.tsx"]);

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
            "src/components/a/Ok.tsx",
            "export const B = () => <div class={styles.srOnly} role='alert'>Err</div>;",
          ],
        ]),
      ),
    ).toEqual(["src/components/a/Bad.tsx"]);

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
});
