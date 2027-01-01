import { globSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { managedTooltipTags, staticTooltips } from "../../../oxlint.config.ts";
import { importAliases, keyedRemount, lucideImports } from "../../../scripts/lib/oxlint-jsx.mjs";
import { focusManagedTags } from "../../../scripts/lib/oxlint-coverage";
import {
  CSS_SOURCES,
  parseRules,
  splitSelectorList,
  type Rule,
} from "../../styles/cssInvariants/parse";
import {
  isNode,
  jsxAttributes,
  lineAt,
  parseTsModule,
  unwrapExpr,
  unwrapParens,
  walk,
  type AstNode,
} from "../ast";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SRC = path.join(ROOT, "src");

function listSrcTsx(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => entry.endsWith(".tsx") && !entry.endsWith(".test.tsx"))
    .map((entry) => `src/${entry}`)
    .sort();
}

function forEachOpening(program: AstNode, visit: (node: AstNode) => void) {
  walk(program, (node) => {
    if (node.type === "JSXOpeningElement") visit(node);
  });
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

function findOnContextMenuFiles(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
): string[] {
  const found: string[] = [];
  for (const file of files) {
    if (!file.startsWith("src/components/") || file.startsWith("src/components/design/")) continue;
    const code = sources.get(file);
    if (!code?.includes("onContextMenu")) continue;
    const { program } = parseTsModule(file, code);
    let hasAttr = false;
    forEachOpening(program, (node) => {
      if (jsxAttributes(node).has("onContextMenu")) hasAttr = true;
    });
    if (hasAttr) found.push(file);
  }
  return found;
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
    const { program } = parseTsModule(file, code);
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

describe("design system TSX contracts", () => {
  const tsxFiles = listSrcTsx();
  const sources = new Map(
    tsxFiles.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
  );

  it("keeps the keyed reset inventory exact and exercises the icon and host rules", () => {
    const remounts: string[] = [];
    let icons = 0;
    let hosts = 0;
    for (const [file, code] of sources) {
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
    expect(focusManagedTags(sources)).toEqual(new Set(managedTooltipTags));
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

  it("keeps LoadingPane, InlineLoading, and direct Spinner wrappers centered", () => {
    const rulesByFile = new Map(
      Object.entries(CSS_SOURCES).map(([cssFile, css]) => [cssFile, parseRules(cssFile, css)]),
    );
    expect(
      findSpinnerCenteringContractOffenders(tsxFiles, sources, rulesByFile),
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
        staticTooltips: Object.values(staticTooltips).reduce((total, count) => total + count, 0),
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
  it("checks context triggers and spinner centering across sources", () => {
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
