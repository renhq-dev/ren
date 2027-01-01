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
  "src/components/composer/NewThreadCanvas.tsx": 1,
  "src/components/composer/PromptCard.tsx": 1,
  "src/components/composer/SuggestionPopover.tsx": 1,
  "src/components/design/ChromeSection.tsx": 1,
  "src/components/terminals/TerminalCanvas.tsx": 1,
  "src/components/ui/ImageFrame.tsx": 1,
  "src/components/ui/LinkPreview.tsx": 1,
  "src/components/ui/Popover.tsx": 1,
  "src/components/ui/States.tsx": 1,
  "src/components/ui/TooltipHost.tsx": 1,
  "src/lib/composer/composerDock.ts": 2,
  "src/lib/motion/gestures.ts": 2,
  "src/lib/motion/hoverGlide.ts": 1,
  "src/lib/motion/observeSize.ts": 1,
  "src/lib/motion/scrollAnchor.ts": 1,
  "src/lib/motion/scrollFade.ts": 1,
  "src/lib/timeline/timelineEffects.ts": 1,
  "src/lib/timeline/virtualLines.ts": 1,
};
const RAW_RESIZE_OBSERVER_MAX_CALLS = 20;

const COMPONENT_CREATE_EFFECT_ALLOWLIST: Readonly<Record<string, number>> = {
  "src/components/composer/ComposerToolbar.tsx": 1,
  "src/components/composer/DictationBar.tsx": 1,
  "src/components/composer/ModelPicker.tsx": 1,
  "src/components/composer/NewThreadCanvas.tsx": 2,
  "src/components/composer/PromptCard.tsx": 3,
  "src/components/composer/SuggestionPopover.tsx": 1,
  "src/components/git/FileDiff.tsx": 1,
  "src/components/git/gitNav.tsx": 3,
  "src/components/rightSidebar/RightSidebar.tsx": 1,
  "src/components/settings/ThreadTitlesSection.tsx": 1,
  "src/components/settings/schedules/ScheduleEditor.tsx": 1,
  "src/components/setup/ServerSetup.tsx": 1,
  "src/components/sidebar/QuickSwitcher.tsx": 1,
  "src/components/sidebar/ThreadList.tsx": 1,
  "src/components/sidebar/ThreadListRow.tsx": 1,
  "src/components/terminals/TerminalCanvas.tsx": 2,
  "src/components/thread/SubagentView.tsx": 1,
  "src/components/thread/ThreadActions.tsx": 1,
  "src/components/timeline/CodeBlock.tsx": 1,
  "src/components/timeline/FilePreviewMarkdown.tsx": 2,
  "src/components/timeline/OutOfQuotaTail.tsx": 1,
  "src/components/timeline/StepsGroup.tsx": 1,
  "src/components/timeline/TimelineSearchBar.tsx": 1,
  "src/components/timeline/VisualDialogView.tsx": 1,
  "src/components/timeline/WaitingMenu.tsx": 1,
  "src/components/topBar/ContextMeter.tsx": 1,
  "src/components/topBar/TopChrome.tsx": 1,
};

const COMPONENT_CREATE_EFFECT_MAX_FILES = 27;
const COMPONENT_CREATE_EFFECT_MAX_CALLS = 34;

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

describe("design system ratchets", () => {
  const srcFiles = filesUnder("src");
  const shippedSrc = srcFiles.filter(isShipped);
  const tsxFiles = srcFiles.filter((file) => file.endsWith(".tsx") && !isTest(file));
  const sources = readSources([...new Set([...shippedSrc, ...tsxFiles])]);
  const tsxSources = new Map(tsxFiles.map((file) => [file, sources.get(file)!]));

  it("scans a non-empty set of src TSX files", () => {
    expect(tsxFiles.length).toBeGreaterThan(0);
    expect(tsxSources.size).toBe(tsxFiles.length);
  });

  it("requires synchronous observeSize outside the raw ResizeObserver allowlist", () => {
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
        file === "src/components/ui/ContextMenu.tsx"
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
