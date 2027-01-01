import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import featureMap from "../../../docs/FEATURE_MAP.json";
import type { OxlintOverride } from "oxlint";
import oxlint from "../../../oxlint.config.ts";
import bridge from "../../../src-tauri/src/bridge.json";
import { createBundleManifest } from "../../lib/platform/bundleManifest";
import { checkFeatureMap } from "../../../scripts/feature-map.mjs";
import { createLocalRoutes } from "../../../server/localRoutes";
import { EDGE_ROUTES, EDGE_WS_ROUTES } from "../../lib/platform/edgeContract";
import { VOICE_LIVE_PATH } from "../../lib/voice/voiceLiveProtocol";
import {
  isNode,
  lineAt,
  memberPropertyName,
  parseTsModule,
  propertyKeyName,
  staticStringValue,
  unwrapExpr,
  unwrapParens,
  walk,
  walkWithAncestors,
  type AstNode,
} from "../ast";
import folderImportsJson from "./folderImports.json";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SRC = path.join(ROOT, "src");
const SERVER = path.join(ROOT, "server");
const DAEMON_PACKAGES = path.join(ROOT, "packages/daemon/packages");
const RAW_QUERY = new RegExp("\\?" + "raw\\b");
const FS_SCAN_CALL = /\b(?:readFileSync|readdirSync)\b/;
const REDUCED_MOTION_QUERY = /\(prefers-reduced-motion:\s*reduce\)/;
const IS_RECORD_DEF = /\b(?:function\s+isRecord\b|(?:const|let|var)\s+isRecord\s*=)/;
const ONLINE_LISTENER = /\baddEventListener\s*\(\s*(["'`])online\1\s*,|\bononline\s*=(?!=)/;
const ONLINE_LISTENER_OWNER = "src/lib/platform/wake.ts";
const VISIBILITY_LISTENER_OWNER = "src/lib/platform/wake.ts";
const EDGE_CONTRACT_OWNER = "src/lib/platform/edgeContract.ts";
const EDGE_PATH_LITERAL_RE = /^\/(?:api\/|local-)/i;
const EDGE_HTTP_URL_LITERAL_RE = /^https?:\/\/[^/\s]+\/(?:api\/|local-)/i;
const EDGE_ROUTE_REGEX_RE =
  /(?:^|[^a-z0-9_@])\\?\/(?:api\\?\/|local-)|local-(?:image|video|visual)/i;
const SERVER_EDGE_ROUTE_FILES = [
  "server/localRoutes.ts",
  "server/localMediaRoutes.ts",
  "server/service.ts",
  "server/update.ts",
] as const;
const MAIN_ENTRY_FILE = "src/index.tsx";
const BLOCKED_MAIN_ENTRY_PACKAGES = ["@xterm/*", "@tauri-apps/api", "zod"] as const;
const NODE_EXT = /\.(?:ts|mjs|js|json)$/;
const GLOBAL_RECEIVERS = new Set(["window", "globalThis", "self"]);

const FOLDER_IMPORTS_EXCLUDED = new Set<string>(folderImportsJson.excluded);
const FOLDER_IMPORTS: Readonly<Record<string, readonly string[]>> = folderImportsJson.allowed;

const FS_SCAN_ALLOWLIST = new Set([
  "src/components/settings/settingsBoundary.test.ts",
  "src/components/ui/TooltipHost.test.ts",
  "src/components/timeline/VisualDialog.test.ts",
  "src/test/contracts/docsBudget.test.ts",
  "src/test/contracts/repoContracts.test.ts",
  "src/test/contracts/designSystem.test.ts",
  "src/test/contracts/copy.test.ts",
  "src/test/contracts/i18n.test.ts",
  "src/test/contracts/terminology.test.ts",
  "src/lib/platform/viewport.test.ts",
]);

const REDUCED_MOTION_ALLOWLIST = new Set(["src/lib/platform/media.ts"]);

const RAW_IS_COMPOSING_OWNER = "src/lib/interaction/inputGuards.ts";

type AllowedIsComposingKind = "input-handler" | "ime-adapter";

const RAW_IS_COMPOSING_ALLOWLIST: Readonly<
  Record<string, { kind: AllowedIsComposingKind; count: number }>
> = {
  "src/components/composer/ComposerInput.tsx": { kind: "input-handler", count: 2 },
  "src/lib/interaction/shortcuts.ts": { kind: "ime-adapter", count: 1 },
};

const FOCUSABLE_HELPER_OWNERS = new Set(["src/lib/interaction/overlay.ts"]);
const FOCUSABLE_SELECTOR_OWNERS = new Set(["src/lib/interaction/overlay.ts"]);
const FOCUSABLE_HELPER_NAME_RE =
  /^(?:canTakeFocus|tabbableIn|focusablesIn|isFocusable\w*|focusableCandidate\w*)$/;
const FOCUSABLE_SELECTOR_RE =
  /\bbutton\b[\s\S]*\btextarea\b[\s\S]*\[tabindex|\btextarea\b[\s\S]*\bbutton\b[\s\S]*\[tabindex/;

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
  "src/components/firstRun/HostSetupCard.tsx": 1,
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

const COMPONENT_CREATE_EFFECT_MAX_FILES = 28;
const COMPONENT_CREATE_EFFECT_MAX_CALLS = 35;

function isFeatureComponentFile(file: string): boolean {
  return (
    file.startsWith("src/components/") &&
    !file.startsWith("src/components/ui/") &&
    !file.startsWith("src/components/design/") &&
    !isTest(file) &&
    !isFixture(file)
  );
}

function findDisallowedComponentEffects(
  files: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, number>>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const counts = new Map<string, number>();

  for (const [file, code] of files) {
    if (!isFeatureComponentFile(file)) continue;
    if (!code.includes("createEffect")) continue;
    const result = parseTsModule(file, code);

    const effectAliases = new Set<string>(["createEffect"]);
    const solidNamespaces = new Set<string>();
    for (const item of result.module.staticImports) {
      if (item.moduleRequest.value !== "solid-js") continue;
      for (const entry of item.entries) {
        if (entry.isType) continue;
        if (entry.importName.kind === "Name" && entry.importName.name === "createEffect") {
          effectAliases.add(entry.localName.value);
        } else if (entry.importName.kind === "NamespaceObject") {
          solidNamespaces.add(entry.localName.value);
        }
      }
    }

    const hits: number[] = [];
    walk(result.program, (node) => {
      if (node.type !== "CallExpression" || !isNode(node.callee)) return;
      const callee = unwrapExpr(node.callee);
      if (
        callee.type === "Identifier" &&
        typeof callee.name === "string" &&
        effectAliases.has(callee.name)
      ) {
        hits.push(lineAt(code, node.start));
        return;
      }
      if (
        callee.type === "MemberExpression" &&
        isNode(callee.object) &&
        memberPropertyName(callee) === "createEffect"
      ) {
        const obj = unwrapExpr(callee.object);
        if (
          obj.type === "Identifier" &&
          typeof obj.name === "string" &&
          solidNamespaces.has(obj.name)
        ) {
          hits.push(lineAt(code, node.start));
        }
      }
    });

    counts.set(file, hits.length);
    const allowed = Object.hasOwn(allowlist, file) ? (allowlist[file] ?? 0) : 0;
    for (const line of hits.slice(allowed)) {
      offenders.push(`${file}:${line}`);
    }
  }

  const stale: string[] = [];
  for (const [file, listed] of Object.entries(allowlist)) {
    const found = counts.get(file) ?? 0;
    if (listed <= 0 || found !== listed) {
      stale.push(`${file}: listed ${listed}, found ${found}`);
    }
  }

  return { offenders: offenders.sort(), stale: stale.sort() };
}

function listDirMatching(dir: string, prefix: string, pattern = /\.tsx?$/): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => pattern.test(entry))
    .map((entry) => `${prefix}/${entry}`)
    .sort();
}

const isTest = (file: string) => /\.test\.tsx?$/.test(file);
const isFixture = (file: string) => /\.fixtures\.tsx?$/.test(file);

function listDaemonRenTs(): string[] {
  if (!existsSync(DAEMON_PACKAGES)) return [];
  const files: string[] = [];
  for (const pkg of readdirSync(DAEMON_PACKAGES, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const srcDir = path.join(DAEMON_PACKAGES, pkg.name, "src");
    if (!existsSync(srcDir)) continue;
    for (const file of listDirMatching(srcDir, `packages/daemon/packages/${pkg.name}/src`)) {
      if (!/(?:^|\/)ren\//.test(file)) continue;
      if (isTest(file) || isFixture(file) || /(?:^|\/)testkit\.ts$/.test(file)) continue;
      files.push(file);
    }
  }
  return files.sort();
}

function collectModuleSpecifiers(file: string, code: string) {
  const { module: mod, program } = parseTsModule(file, code);
  const staticRuntimeImports: string[] = [];
  const runtimeImports: string[] = [];
  const allImports: string[] = [];
  for (const item of mod.staticImports) {
    const spec = item.moduleRequest.value;
    allImports.push(spec);
    if (item.entries.length === 0 || item.entries.some((entry) => !entry.isType)) {
      staticRuntimeImports.push(spec);
      runtimeImports.push(spec);
    }
  }
  if (mod.dynamicImports.length || /\bimport\s*[(/]/.test(code)) {
    walk(program, (node) => {
      if (node.type !== "ImportExpression" && node.type !== "TSImportType") return;
      if (!isNode(node.source)) return;
      const spec = staticStringValue(node.source);
      if (spec === null) return;
      allImports.push(spec);
      if (node.type === "ImportExpression") runtimeImports.push(spec);
    });
  }
  const runtimeReExports: string[] = [];
  const wildcardReExports: string[] = [];
  for (const item of mod.staticExports) {
    for (const entry of item.entries) {
      if (!entry.moduleRequest) continue;
      allImports.push(entry.moduleRequest.value);
      if (
        entry.exportName.kind === "None" &&
        (entry.importName.kind === "AllButDefault" || entry.importName.kind === "All")
      ) {
        wildcardReExports.push(entry.moduleRequest.value);
      }
      if (!entry.isType) {
        staticRuntimeImports.push(entry.moduleRequest.value);
        runtimeImports.push(entry.moduleRequest.value);
        runtimeReExports.push(entry.moduleRequest.value);
      }
    }
  }
  return { staticRuntimeImports, runtimeImports, allImports, runtimeReExports, wildcardReExports };
}

function resolveRelative(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const clean = spec.split("?")[0] ?? "";
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), clean));
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    const full = path.join(ROOT, candidate);
    if (existsSync(full) && statSync(full).isFile()) return candidate;
  }
  return base;
}

function listAllSrcFolders(): string[] {
  const folders: string[] = [];
  for (const parent of ["components", "lib"] as const) {
    for (const entry of readdirSync(path.join(SRC, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      folders.push(`${parent}/${entry.name}`);
    }
  }
  return folders.sort();
}

function listProductFolders(): string[] {
  return listAllSrcFolders().filter((area) => !FOLDER_IMPORTS_EXCLUDED.has(area));
}

function findMissingFolderBoundaries(
  folders: readonly string[],
  boundaries: Readonly<Record<string, readonly string[]>>,
): string[] {
  return folders.filter((area) => !Object.hasOwn(boundaries, area));
}

function findFolderCycles(graph: Readonly<Record<string, readonly string[]>>): string[][] {
  const reachable = new Map<string, Set<string>>();
  for (const [source, direct] of Object.entries(graph)) {
    const targets = new Set(direct);
    for (const target of targets) {
      for (const next of graph[target] ?? []) targets.add(next);
    }
    reachable.set(source, targets);
  }

  const cycles: string[][] = [];
  for (const [source, targets] of reachable) {
    if (!targets.has(source)) continue;
    const cycle = [...targets].filter((target) => reachable.get(target)?.has(source)).sort();
    if (cycle[0] === source) cycles.push(cycle);
  }
  return cycles.sort(([a = ""], [b = ""]) => a.localeCompare(b));
}

function findDisallowedReducedMotionQueries(
  files: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string> = REDUCED_MOTION_ALLOWLIST,
): { offenders: string[]; stale: string[] } {
  const matched = new Set<string>();
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (!REDUCED_MOTION_QUERY.test(code)) continue;
    matched.add(file);
    if (!allowlist.has(file)) offenders.push(file);
  }
  const stale = [...allowlist].filter((file) => !matched.has(file)).sort();
  return { offenders: offenders.sort(), stale };
}

function findLibComponentRuntimeImports(
  files: readonly string[],
  getRuntimeImports: (file: string) => readonly string[],
  resolve: (from: string, spec: string) => string | null,
): string[] {
  const offenders: string[] = [];
  for (const file of files) {
    if (!file.startsWith("src/lib/")) continue;
    for (const spec of getRuntimeImports(file)) {
      const target = resolve(file, spec);
      if (target?.startsWith("src/components/")) offenders.push(`${file} -> ${target}`);
    }
  }
  return offenders.sort();
}

function findInternalClientImports(files: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  const prefix = "@ren/client/internal/";
  for (const [file, code] of files) {
    if (!file.startsWith("src/") || file.startsWith("src/lib/daemon/") || !code.includes(prefix))
      continue;
    const { program } = parseTsModule(file, code);
    walk(program, (node) => {
      if (!isNode(node.source)) return;
      const spec = staticStringValue(node.source);
      if (spec?.startsWith(prefix)) offenders.push(`${file} -> ${spec}`);
    });
  }
  return offenders.sort();
}

function findDisallowedReExportBarrels(
  files: readonly string[],
  getSpecifiers: (file: string) => ReturnType<typeof collectModuleSpecifiers>,
): { wildcards: string[]; offenders: string[] } {
  const wildcards: string[] = [];
  const offenders: string[] = [];
  for (const file of files) {
    if (file === "src/env.d.ts") continue;
    const info = getSpecifiers(file);
    for (const spec of info.wildcardReExports) {
      wildcards.push(`${file}: export * from ${spec}`);
    }
    if (info.runtimeReExports.length > 0) {
      for (const spec of new Set([...info.wildcardReExports, ...info.runtimeReExports])) {
        offenders.push(`${file}: re-exports from ${spec}`);
      }
    }
  }
  return { wildcards: wildcards.sort(), offenders: offenders.sort() };
}

function findDirectOnlineListeners(files: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (file === ONLINE_LISTENER_OWNER) continue;
    if (ONLINE_LISTENER.test(code)) offenders.push(file);
  }
  return offenders;
}

function findDirectVisibilityListeners(
  files: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string> = new Set(),
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (allowlist.has(file) || !code.includes("visibilitychange")) continue;
    const { program } = parseTsModule(file, code);
    walk(program, (node) => {
      if (node.type === "CallExpression" && isNode(node.callee)) {
        const callee = unwrapExpr(node.callee);
        const firstArg = Array.isArray(node.arguments) ? node.arguments[0] : undefined;
        if (
          callee.type === "MemberExpression" &&
          memberPropertyName(callee) === "addEventListener" &&
          isNode(firstArg) &&
          staticStringValue(firstArg) === "visibilitychange"
        ) {
          offenders.push(`${file}:${lineAt(code, node.start)}`);
        }
        return;
      }
      if (
        node.type === "AssignmentExpression" &&
        isNode(node.left) &&
        node.left.type === "MemberExpression" &&
        memberPropertyName(node.left) === "onvisibilitychange"
      ) {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
      }
    });
  }
  return offenders;
}

function isDiscardedCallResult(node: AstNode, ancestors: readonly AstNode[]): boolean {
  let child = node;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const parent = ancestors[i];
    if (!parent) return false;
    if (
      parent.type === "ParenthesizedExpression" ||
      TS_RUNTIME_EXPRESSION_PARENTS.has(parent.type)
    ) {
      child = parent;
      continue;
    }
    if (parent.type === "UnaryExpression" && parent.operator === "void") return true;
    if (parent.type === "ExpressionStatement") return true;
    if (
      parent.type === "SequenceExpression" &&
      Array.isArray(parent.expressions) &&
      parent.expressions.at(-1) !== child
    ) {
      return true;
    }
    if (
      parent.type === "ArrowFunctionExpression" &&
      parent.expression === true &&
      parent.body === child
    ) {
      const grandParent = ancestors[i - 1];
      if (!grandParent) return false;
      if (
        grandParent.type === "CallExpression" ||
        grandParent.type === "JSXExpressionContainer" ||
        grandParent.type === "ExpressionStatement"
      ) {
        return true;
      }
    }
    return false;
  }
  return false;
}

function findUncancelledComponentTimers(
  files: ReadonlyMap<string, string>,
  startFn: "requestAnimationFrame" | "setTimeout",
  cancelFn: "cancelAnimationFrame" | "clearTimeout",
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (!code.includes(startFn)) continue;
    const { program } = parseTsModule(file, code);
    const starts: number[] = [];
    const discarded: number[] = [];
    let cancels = 0;
    walkWithAncestors(program, (node, ancestors) => {
      if (isGlobalCall(node, startFn)) {
        const line = lineAt(code, node.start);
        starts.push(line);
        if (isDiscardedCallResult(node, ancestors)) discarded.push(line);
      } else if (isGlobalCall(node, cancelFn)) {
        cancels++;
      }
    });
    const flagged = cancels === 0 ? starts : discarded;
    for (const line of flagged) offenders.push(`${file}:${line}`);
  }
  return offenders;
}

function isGlobalReference(node: AstNode, name: string): boolean {
  const target = unwrapParens(node);
  if (target.type === "Identifier") return target.name === name;
  if (target.type !== "MemberExpression" || !isNode(target.object)) return false;
  const receiver = unwrapParens(target.object);
  return (
    receiver.type === "Identifier" &&
    typeof receiver.name === "string" &&
    GLOBAL_RECEIVERS.has(receiver.name) &&
    memberPropertyName(target) === name
  );
}

function countRawResizeObservers(file: string, code: string): number {
  if (!code.includes("ResizeObserver")) return 0;
  let count = 0;
  walk(parseTsModule(file, code).program, (node) => {
    if (
      node.type === "NewExpression" &&
      isNode(node.callee) &&
      isGlobalReference(node.callee, "ResizeObserver")
    )
      count++;
  });
  return count;
}

function isGlobalCall(node: AstNode, name: string): boolean {
  return (
    node.type === "CallExpression" && isNode(node.callee) && isGlobalReference(node.callee, name)
  );
}

const TS_RUNTIME_EXPRESSION_PARENTS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSInstantiationExpression",
]);

function isModuleSpecifierNode(node: AstNode, ancestors: readonly AstNode[]): boolean {
  const parent = ancestors.at(-1);
  if (!parent) return false;
  return (
    (parent.type === "ImportDeclaration" ||
      parent.type === "ExportNamedDeclaration" ||
      parent.type === "ExportAllDeclaration") &&
    parent.source === node
  );
}

function matchesRawEdgePath(text: string): boolean {
  return EDGE_PATH_LITERAL_RE.test(text) || EDGE_HTTP_URL_LITERAL_RE.test(text);
}

function findRawEdgeRouteLiterals(
  files: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string> = new Set(),
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (allowlist.has(file) || !/api|local-/i.test(code)) continue;
    const { program } = parseTsModule(file, code);
    walkWithAncestors(program, (node, ancestors) => {
      if (isModuleSpecifierNode(node, ancestors)) return;
      if (node.type === "Literal") {
        if (typeof node.value === "string" && matchesRawEdgePath(node.value)) {
          offenders.push(`${file}:${lineAt(code, node.start)} ${JSON.stringify(node.value)}`);
        } else if (
          node.regex &&
          typeof node.regex === "object" &&
          "pattern" in node.regex &&
          typeof node.regex.pattern === "string" &&
          EDGE_ROUTE_REGEX_RE.test(node.regex.pattern)
        ) {
          offenders.push(`${file}:${lineAt(code, node.start)} /${node.regex.pattern}/`);
        }
        return;
      }
      if (node.type === "TemplateElement" && node.value && typeof node.value === "object") {
        const val = node.value as { cooked?: unknown; raw?: unknown };
        const text =
          typeof val.cooked === "string" ? val.cooked : typeof val.raw === "string" ? val.raw : "";
        if (text && matchesRawEdgePath(text)) {
          offenders.push(`${file}:${lineAt(code, node.start)} ${JSON.stringify(text)}`);
        }
      }
    });
  }
  return offenders;
}

interface RouteSpecLike {
  readonly path: string;
  readonly methods: readonly string[];
}

function findEdgeRouteParityProblems(
  registered: readonly RouteSpecLike[],
  contract: readonly RouteSpecLike[],
): string[] {
  const problems: string[] = [];
  const collect = (label: string, list: readonly RouteSpecLike[]): Set<string> => {
    const seen = new Set<string>();
    for (const route of list) {
      for (const method of route.methods) {
        const key = `${method} ${route.path}`;
        if (seen.has(key)) problems.push(`duplicate in ${label}: ${key}`);
        seen.add(key);
      }
    }
    return seen;
  };
  const registeredSet = collect("server routes", registered);
  const contractSet = collect("EDGE_ROUTES", contract);
  for (const key of [...registeredSet].sort()) {
    if (!contractSet.has(key)) {
      problems.push(`missing in EDGE_ROUTES (registered on server): ${key}`);
    }
  }
  for (const key of [...contractSet].sort()) {
    if (!registeredSet.has(key)) {
      problems.push(`missing on server (declared in EDGE_ROUTES): ${key}`);
    }
  }
  return problems;
}

function isJsonParseCall(node: AstNode): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const callee = unwrapParens(node.callee);
  return (
    callee.type === "MemberExpression" &&
    isNode(callee.object) &&
    memberPropertyName(callee) === "parse" &&
    isGlobalReference(callee.object, "JSON")
  );
}

function findCasts(
  files: ReadonlyMap<string, string>,
  hint: string,
  matches: (inner: AstNode) => boolean,
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (!code.includes(hint)) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (node.type !== "TSAsExpression" && node.type !== "TSTypeAssertion") return;
      if (isNode(node.expression) && matches(unwrapParens(node.expression))) {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
      }
    });
  }
  return offenders;
}

function unwrapTypeParen(node: AstNode): AstNode {
  let current = node;
  while (current.type === "TSParenthesizedType" && isNode(current.typeAnnotation)) {
    current = current.typeAnnotation;
  }
  return current;
}

const HOST_BRANDS = new Set(["HostId", "HostKey", "RawId", "RegistrationId"]);

function collectBrandRefs(
  node: AstNode,
  brands: ReadonlySet<string>,
  found: Array<{ name: string; start: number }>,
): void {
  const type = unwrapTypeParen(node);
  if (type.type === "TSTypeReference") {
    if (isNode(type.typeName)) {
      const name =
        type.typeName.type === "TSQualifiedName" && isNode(type.typeName.right)
          ? type.typeName.right.name
          : type.typeName.name;
      if (typeof name === "string" && brands.has(name)) {
        found.push({ name, start: type.start });
      }
    }
    const typeArgs = isNode(type.typeArguments)
      ? type.typeArguments
      : isNode(type.typeParameters)
        ? type.typeParameters
        : null;
    if (typeArgs && Array.isArray(typeArgs.params)) {
      for (const param of typeArgs.params) {
        if (isNode(param)) collectBrandRefs(param, brands, found);
      }
    }
    return;
  }
  if (type.type === "TSUnionType" || type.type === "TSIntersectionType") {
    if (Array.isArray(type.types)) {
      for (const member of type.types) {
        if (isNode(member)) collectBrandRefs(member, brands, found);
      }
    }
    return;
  }
  if (type.type === "TSArrayType" && isNode(type.elementType)) {
    collectBrandRefs(type.elementType, brands, found);
    return;
  }
  if (type.type === "TSTupleType" && Array.isArray(type.elementTypes)) {
    for (const member of type.elementTypes) {
      if (!isNode(member)) continue;
      if (member.type === "TSNamedTupleMember" && isNode(member.elementType)) {
        collectBrandRefs(member.elementType, brands, found);
      } else {
        collectBrandRefs(member, brands, found);
      }
    }
    return;
  }
  if (type.type === "TSTypeOperator" && isNode(type.typeAnnotation)) {
    collectBrandRefs(type.typeAnnotation, brands, found);
    return;
  }
  if (type.type === "TSTypeLiteral" && Array.isArray(type.members)) {
    for (const member of type.members) {
      if (!isNode(member)) continue;
      if (
        (member.type === "TSPropertySignature" || member.type === "TSIndexSignature") &&
        isNode(member.typeAnnotation) &&
        isNode(member.typeAnnotation.typeAnnotation)
      ) {
        collectBrandRefs(member.typeAnnotation.typeAnnotation, brands, found);
      } else if (
        (member.type === "TSMethodSignature" || member.type === "TSCallSignatureDeclaration") &&
        isNode(member.returnType)
      ) {
        const ret = isNode(member.returnType.typeAnnotation)
          ? member.returnType.typeAnnotation
          : member.returnType;
        collectBrandRefs(ret, brands, found);
      }
    }
    return;
  }
  if (type.type === "TSFunctionType" && isNode(type.returnType)) {
    const ret = isNode(type.returnType.typeAnnotation)
      ? type.returnType.typeAnnotation
      : type.returnType;
    collectBrandRefs(ret, brands, found);
  }
}

function findRawHostMarkers(files: ReadonlyMap<string, string>) {
  const offenders: string[] = [];
  let checkedCasts = 0;
  let checkedTags = 0;
  for (const [file, code] of files) {
    if (!/HostId|HostKey|RawId|RegistrationId|data-host-tag/.test(code)) continue;
    const { program, module } = parseTsModule(file, code);
    const brands = new Set(HOST_BRANDS);
    for (const imp of module.staticImports) {
      for (const entry of imp.entries) {
        const name = entry.importName.name;
        if (name && HOST_BRANDS.has(name)) brands.add(entry.localName.value);
      }
    }
    const aliases: Array<{ name: string; annotation: AstNode }> = [];
    walk(program, (node) => {
      if (
        node.type === "TSTypeAliasDeclaration" &&
        isNode(node.id) &&
        typeof node.id.name === "string" &&
        isNode(node.typeAnnotation)
      ) {
        aliases.push({ name: node.id.name, annotation: node.typeAnnotation });
      }
    });
    let changed = true;
    while (changed) {
      changed = false;
      for (const alias of aliases) {
        if (brands.has(alias.name)) continue;
        const refs: Array<{ name: string; start: number }> = [];
        collectBrandRefs(alias.annotation, brands, refs);
        if (refs.length > 0) {
          brands.add(alias.name);
          changed = true;
        }
      }
    }
    walk(program, (node) => {
      if (node.type === "JSXAttribute" && isNode(node.name) && node.name.name === "data-host-tag") {
        checkedTags++;
        if (file !== "src/components/ui/HostTag.tsx") {
          offenders.push(
            `${file}:${lineAt(code, node.start)} raw data-host-tag is reserved for src/components/ui/HostTag.tsx, render <HostTag /> instead`,
          );
        }
      }
      if (
        (node.type !== "TSAsExpression" && node.type !== "TSTypeAssertion") ||
        !isNode(node.typeAnnotation)
      ) {
        return;
      }
      const found: Array<{ name: string; start: number }> = [];
      collectBrandRefs(node.typeAnnotation, brands, found);
      for (const hit of found) {
        checkedCasts++;
        if (file !== "src/lib/daemon/hostRef.ts") {
          offenders.push(
            `${file}:${lineAt(code, hit.start)} raw assertion to ${hit.name} is reserved for src/lib/daemon/hostRef.ts, use asHostId, asHostKey, toHostKey, parseHostKey, asRawId or asRegistrationId instead`,
          );
        }
      }
    });
  }
  return { offenders, checkedCasts, checkedTags };
}

function isUnknownCast(node: AstNode): boolean {
  return (
    (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") &&
    isNode(node.typeAnnotation) &&
    unwrapTypeParen(node.typeAnnotation).type === "TSUnknownKeyword"
  );
}

function isAllowedIsComposingSite(
  kind: AllowedIsComposingKind,
  ancestors: readonly AstNode[],
): boolean {
  if (kind === "input-handler") {
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const anc = ancestors[i];
      if (anc?.type !== "JSXAttribute" || !isNode(anc.name) || anc.name.type !== "JSXIdentifier") {
        continue;
      }
      return anc.name.name === "onBeforeInput" || anc.name.name === "onInput";
    }
    return false;
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc?.type !== "CallExpression" || !isNode(anc.callee)) continue;
    if (
      anc.callee.type !== "Identifier" ||
      (anc.callee.name !== "isImeKeyEvent" && anc.callee.name !== "isImeComposing")
    ) {
      continue;
    }
    const firstArg = Array.isArray(anc.arguments) ? anc.arguments[0] : undefined;
    if (!isNode(firstArg) || firstArg.type !== "ObjectExpression") continue;
    const props = Array.isArray(firstArg.properties) ? firstArg.properties : [];
    return props.some(
      (prop) =>
        isNode(prop) &&
        (prop.type === "Property" || prop.type === "ObjectProperty") &&
        isNode(prop.key) &&
        prop.key.type === "Identifier" &&
        prop.key.name === "keyCode",
    );
  }
  return false;
}

function findRawIsComposingAccesses(
  files: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, { kind: AllowedIsComposingKind; count: number }>>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const validCounts = new Map<string, number>();
  for (const [file, code] of files) {
    if (file === RAW_IS_COMPOSING_OWNER || !code.includes("isComposing")) continue;
    const result = parseTsModule(file, code);
    const spec = allowlist[file];
    let allowedCount = 0;
    walkWithAncestors(result.program, (node, ancestors) => {
      if (node.type !== "MemberExpression" || !isNode(node.property)) return;
      const matches =
        (!node.computed &&
          node.property.type === "Identifier" &&
          node.property.name === "isComposing") ||
        (node.computed &&
          node.property.type === "Literal" &&
          node.property.value === "isComposing");
      if (!matches) return;
      if (spec && isAllowedIsComposingSite(spec.kind, ancestors)) {
        allowedCount++;
      } else {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
      }
    });
    if (allowedCount > 0) validCounts.set(file, allowedCount);
    if (spec && allowedCount > spec.count) {
      offenders.push(`${file}: listed ${spec.count}, found ${allowedCount}`);
    }
  }
  const stale = Object.entries(allowlist)
    .filter(([file, spec]) => (validCounts.get(file) ?? 0) !== spec.count)
    .map(([file, spec]) => `${file}: listed ${spec.count}, found ${validCounts.get(file) ?? 0}`);
  return { offenders, stale };
}

function findDuplicateFocusabilityOffenders(files: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (
      !code.includes("tabindex") &&
      !code.includes("canTakeFocus") &&
      !code.includes("tabbableIn") &&
      !code.includes("focusablesIn") &&
      !code.includes("isFocusable") &&
      !code.includes("focusableCandidate")
    ) {
      continue;
    }
    const result = parseTsModule(file, code);
    walk(result.program, (node) => {
      if (
        node.type === "FunctionDeclaration" &&
        isNode(node.id) &&
        node.id.type === "Identifier" &&
        typeof node.id.name === "string" &&
        FOCUSABLE_HELPER_NAME_RE.test(node.id.name) &&
        !FOCUSABLE_HELPER_OWNERS.has(file) &&
        !(file === "src/lib/interaction/focusHandoff.ts" && node.id.name === "isFocusableTarget")
      ) {
        offenders.push(`${file}:${lineAt(code, node.start)} function ${node.id.name}`);
      }
      if (
        node.type === "VariableDeclarator" &&
        isNode(node.id) &&
        node.id.type === "Identifier" &&
        typeof node.id.name === "string" &&
        isNode(node.init)
      ) {
        if (
          FOCUSABLE_HELPER_NAME_RE.test(node.id.name) &&
          (node.init.type === "ArrowFunctionExpression" ||
            node.init.type === "FunctionExpression") &&
          !FOCUSABLE_HELPER_OWNERS.has(file) &&
          !(file === "src/lib/interaction/focusHandoff.ts" && node.id.name === "isFocusableTarget")
        ) {
          offenders.push(`${file}:${lineAt(code, node.start)} const ${node.id.name}`);
        }
        if (
          !FOCUSABLE_SELECTOR_OWNERS.has(file) &&
          node.init.type === "Literal" &&
          typeof node.init.value === "string" &&
          FOCUSABLE_SELECTOR_RE.test(node.init.value)
        ) {
          offenders.push(`${file}:${lineAt(code, node.start)} selector ${node.id.name}`);
        }
      }
    });
  }
  return offenders;
}

function areaOf(file: string): string {
  const parts = file.split("/");
  if (parts[0] === "server") return "server";
  if (
    parts[0] === "src" &&
    (parts[1] === "lib" || parts[1] === "components") &&
    parts.length >= 4
  ) {
    return `${parts[1]}/${parts[2]}`;
  }
  return file;
}

function resolveLiteralRelative(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  return path.posix.normalize(path.posix.join(path.posix.dirname(from), spec.split("?")[0] ?? ""));
}

function isExistingFile(relPath: string): boolean {
  const full = path.join(ROOT, relPath);
  return existsSync(full) && statSync(full).isFile();
}

function resolveViteOrWorkspace(
  from: string,
  spec: string,
  exists: (relPath: string) => boolean = isExistingFile,
): string | null {
  const clean = spec.split("?")[0] ?? "";
  if (clean.startsWith(".")) {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), clean));
    const candidates = [
      ...(base.endsWith(".js") ? [`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`] : []),
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}.jsx`,
      `${base}.mjs`,
      `${base}/index.ts`,
      `${base}/index.tsx`,
      `${base}/index.js`,
    ];
    for (const candidate of candidates) {
      if (exists(candidate)) return candidate;
    }
    return null;
  }
  if (clean === "@ren/client") {
    const candidate = "packages/daemon/packages/client/src/index.ts";
    return exists(candidate) ? candidate : null;
  }
  if (clean === "@ren/client/node") {
    const candidate = "packages/daemon/packages/client/src/node/index.ts";
    return exists(candidate) ? candidate : null;
  }
  if (clean.startsWith("@ren/client/internal/")) {
    const sub = clean.slice("@ren/client/internal/".length);
    for (const candidate of [
      `packages/daemon/packages/client/src/${sub}.ts`,
      `packages/daemon/packages/client/src/${sub}/index.ts`,
    ]) {
      if (exists(candidate)) return candidate;
    }
    return null;
  }
  if (clean.startsWith("@ren/protocol/")) {
    const sub = clean.slice("@ren/protocol/".length);
    for (const candidate of [
      `packages/daemon/packages/protocol/src/${sub}.ts`,
      `packages/daemon/packages/protocol/src/${sub}/index.ts`,
    ]) {
      if (exists(candidate)) return candidate;
    }
    return null;
  }
  return null;
}

function findPlatformRuntimeImports(
  entries: readonly string[],
  getRuntimeImports: (file: string) => readonly string[],
  resolve: (from: string, spec: string) => string | null,
): string[] {
  const visited = new Set<string>();
  const offenders = new Set<string>();
  const queue: { file: string; chain: readonly string[] }[] = entries.map((file) => ({
    file,
    chain: [file],
  }));

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current.file)) continue;
    visited.add(current.file);
    for (const spec of getRuntimeImports(current.file)) {
      const target = resolve(current.file, spec);
      if (!target) continue;
      const nextChain = [...current.chain, target];
      const targetArea = areaOf(target);
      if (targetArea === "lib/platform" || /^src\/lib\/[^/]+\.tsx?$/.test(target)) {
        if (!visited.has(target)) queue.push({ file: target, chain: nextChain });
        continue;
      }
      if (target.startsWith("src/")) {
        offenders.add(nextChain.join(" -> "));
      }
    }
  }
  return [...offenders].sort();
}

function matchesBlockedPackage(spec: string, patterns: readonly string[]): string | null {
  const clean = spec.split("?")[0] ?? "";
  for (const pattern of patterns) {
    if (pattern.endsWith("/*")) {
      const scope = pattern.slice(0, -1);
      if (clean.startsWith(scope)) return pattern;
    } else if (clean === pattern || clean.startsWith(`${pattern}/`)) {
      return pattern;
    }
  }
  return null;
}

function findBlockedEntryImports(
  entry: string,
  blockedPatterns: readonly string[],
  getStaticRuntimeImports: (file: string) => readonly string[],
  resolve: (from: string, spec: string) => string | null,
): string[] {
  const visited = new Set<string>();
  const offenders: string[] = [];
  const reported = new Set<string>();
  const queue: { file: string; chain: readonly string[] }[] = [{ file: entry, chain: [entry] }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current.file)) continue;
    visited.add(current.file);
    if (!/\.[cm]?[jt]sx?$/.test(current.file)) continue;
    for (const spec of getStaticRuntimeImports(current.file)) {
      const matched = matchesBlockedPackage(spec, blockedPatterns);
      if (matched) {
        const key = `${current.file} -> ${spec}`;
        if (!reported.has(key)) {
          reported.add(key);
          offenders.push(`${matched}: ${[...current.chain, spec].join(" -> ")}`);
        }
        continue;
      }
      const target = resolve(current.file, spec);
      if (target && !visited.has(target)) {
        queue.push({ file: target, chain: [...current.chain, target] });
      }
    }
  }
  return offenders.sort();
}

function findServerMissingExtensions(
  entries: readonly string[],
  read: (file: string) => string,
  exists: (file: string) => boolean = isExistingFile,
): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  const problems: string[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const { runtimeImports } = collectModuleSpecifiers(file, read(file));
    for (const spec of runtimeImports) {
      if (!spec.startsWith(".")) continue;
      const literal = resolveLiteralRelative(file, spec)!;
      if (!NODE_EXT.test(spec)) {
        problems.push(`${file}: Node requires an explicit file extension on "${spec}"`);
      } else if (!exists(literal)) {
        problems.push(`${file}: literal Node import "${spec}" does not exist at ${literal}`);
      }
      const next = exists(literal) ? literal : exists(`${literal}.ts`) ? `${literal}.ts` : null;
      if (next && /\.tsx?$/.test(next) && !seen.has(next)) queue.push(next);
    }
  }
  return problems;
}

function findVersionMismatches(
  expected: string,
  files: {
    cargoLock: string;
    projectYml: string;
    infoPlist: string;
    homebrewCask: string;
  },
): string[] {
  const problems: string[] = [];
  const check = (label: string, actual: string | undefined) => {
    if (actual !== expected)
      problems.push(`${label}: expected ${expected}, found ${actual ?? "missing"}`);
  };
  check(
    "src-tauri/Cargo.lock",
    /\[\[package\]\]\r?\nname = "ren"\r?\nversion = "([^"]+)"/.exec(files.cargoLock)?.[1],
  );
  check(
    "src-tauri/gen/apple/project.yml CFBundleShortVersionString",
    /^\s*CFBundleShortVersionString:\s*"?([^\s"]+)"?/m.exec(files.projectYml)?.[1],
  );
  check(
    "src-tauri/gen/apple/project.yml CFBundleVersion",
    /^\s*CFBundleVersion:\s*"?([^\s"]+)"?/m.exec(files.projectYml)?.[1],
  );
  check(
    "src-tauri/gen/apple/ren_iOS/Info.plist CFBundleShortVersionString",
    /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(files.infoPlist)?.[1],
  );
  check(
    "src-tauri/gen/apple/ren_iOS/Info.plist CFBundleVersion",
    /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(files.infoPlist)?.[1],
  );
  check("packaging/homebrew/ren.rb", /^\s*version\s+"([^"]+)"/m.exec(files.homebrewCask)?.[1]);
  return problems;
}

function unwrapChainExpr(node: AstNode): AstNode {
  let current = unwrapExpr(node);
  while (current.type === "ChainExpression" && isNode(current.expression)) {
    current = unwrapExpr(current.expression);
  }
  return current;
}

function datasetPropertyName(node: AstNode): string | null {
  const expr = unwrapChainExpr(node);
  if (expr.type !== "MemberExpression" || !isNode(expr.object)) return null;
  const owner = unwrapChainExpr(expr.object);
  if (owner.type !== "MemberExpression" || memberPropertyName(owner) !== "dataset") return null;
  return memberPropertyName(expr);
}

function collectDatasetProps(...asts: AstNode[]) {
  const all = new Set<string>();
  const deletes = new Set<string>();
  const writeValues = new Map<string, Set<string>>();
  const compareValues = new Map<string, Set<string>>();
  const record = (map: Map<string, Set<string>>, member: AstNode, rhs: AstNode) => {
    const key = datasetPropertyName(member);
    if (!key) return;
    const value = staticStringValue(rhs);
    const values = map.get(key) ?? new Set<string>();
    if (value !== null) values.add(value);
    map.set(key, values);
  };
  const visit = (node: AstNode) => {
    const prop = datasetPropertyName(node);
    if (prop) all.add(prop);
    if (isNode(node.left) && isNode(node.right)) {
      if (node.type === "AssignmentExpression") record(writeValues, node.left, node.right);
      if (
        node.type === "BinaryExpression" &&
        (node.operator === "===" || node.operator === "!==")
      ) {
        record(compareValues, node.left, node.right);
        record(compareValues, node.right, node.left);
      }
    }
    if (node.type === "UnaryExpression" && node.operator === "delete" && isNode(node.argument)) {
      const target = datasetPropertyName(node.argument);
      if (target) deletes.add(target);
    }
  };
  for (const ast of asts) walk(ast, visit);
  return { all, deletes, writeValues, compareValues };
}

const isNativeEvent = (name: string | null): name is string =>
  !!name && /^ren-native-(?!test-)[^\s"'`]+$/.test(name);

function nativeListeners(files: ReadonlyMap<string, string>) {
  const constants = new Map<string, string>();
  const listened = new Set<string>();
  const raw: string[] = [];
  const events = new Set<string>();
  for (const [file, code] of files) {
    if (!file.startsWith("src/lib/platform/")) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (node.type !== "VariableDeclarator" || !isNode(node.id) || !isNode(node.init)) return;
      const value = staticStringValue(node.init);
      if (isNativeEvent(value) && typeof node.id.name === "string")
        constants.set(`${file}::${node.id.name}`, value);
    });
  }
  for (const [file, code] of files) {
    if (!code.includes("addEventListener") && !code.includes("ren-native-")) continue;
    const { program, module } = parseTsModule(file, code);
    const imports = new Map<string, string>();
    const namespaces = new Map<string, string>();
    for (const item of module.staticImports) {
      const target = resolveRelative(file, item.moduleRequest.value);
      if (!target?.startsWith("src/lib/platform/")) continue;
      for (const entry of item.entries) {
        if (entry.isType) continue;
        const name = entry.localName.value;
        if (entry.importName.kind === "NamespaceObject") namespaces.set(name, target);
        else imports.set(name, `${target}::${entry.importName.name}`);
      }
    }
    walk(program, (node) => {
      const value = staticStringValue(node);
      if (isNativeEvent(value) && !file.startsWith("src/lib/platform/"))
        raw.push(`${file}: ${value}`);
      const arg = callArgument(node, "addEventListener");
      if (!arg) return;
      const literal = staticStringValue(arg);
      if (isNativeEvent(literal)) events.add(literal);
      let key: string | undefined;
      if (arg.type === "Identifier" && typeof arg.name === "string") {
        key = imports.get(arg.name) ?? `${file}::${arg.name}`;
      } else if (arg.type === "MemberExpression" && isNode(arg.object)) {
        const obj = unwrapExpr(arg.object);
        if (typeof obj.name === "string")
          key = `${namespaces.get(obj.name)}::${memberPropertyName(arg)}`;
      }
      if (key && constants.has(key)) {
        listened.add(key);
        events.add(constants.get(key)!);
      }
    });
  }
  return { events, raw, unused: [...constants.keys()].filter((name) => !listened.has(name)) };
}

function callArgument(node: AstNode, name: string) {
  if (node.type !== "CallExpression" || !isNode(node.callee) || !Array.isArray(node.arguments))
    return undefined;
  const callee = unwrapChainExpr(node.callee);
  const target = callee.type === "MemberExpression" ? memberPropertyName(callee) : callee.name;
  if (target === name && isNode(node.arguments[0])) return unwrapExpr(node.arguments[0]);
  return undefined;
}

function shellTokens(program: AstNode) {
  const globals = new Set<string>();
  const fields = new Set<string>();
  const platforms = new Set<string>();
  walk(program, (fn) => {
    if (fn.type !== "FunctionDeclaration" || !isNode(fn.id)) return;
    const name = fn.id.name;
    walk(fn, (node) => {
      if (
        name === "nativeShell" &&
        node.type === "MemberExpression" &&
        isNode(node.object) &&
        unwrapExpr(node.object).name === "window"
      ) {
        const prop = memberPropertyName(node);
        if (prop) globals.add(prop);
      }
      if (
        name === "readNativeShell" &&
        node.type === "ObjectPattern" &&
        Array.isArray(node.properties)
      ) {
        for (const prop of node.properties)
          if (isNode(prop)) fields.add(propertyKeyName(prop) ?? "");
      }
      if (
        name === "isPlatform" &&
        node.type === "BinaryExpression" &&
        node.operator === "===" &&
        isNode(node.left) &&
        isNode(node.right)
      ) {
        const value = staticStringValue(node.right) ?? staticStringValue(node.left);
        if (value) platforms.add(value);
      }
    });
  });
  return { globals, fields, platforms };
}

function assertBridgeDatasets(
  files: ReadonlyMap<string, string>,
  css: string,
  html: string,
  keyboard: AstNode,
) {
  const parse = (file: string) => parseTsModule(file, files.get(file)!).program;
  const platform = parse("src/lib/platform/platform.ts");
  const surface = parse("src/lib/surface.ts");
  const active = parse("src/lib/platform/windowActive.ts");
  const viewport = collectDatasetProps(parse("src/lib/platform/viewport.ts"));
  const native = collectDatasetProps(keyboard);
  const boot = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (m) => parseTsModule("boot.js", m[1] ?? "").program,
  );

  const attr = (name: string) => "data-" + name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  const selectors = new Map<string, Set<string>>();
  for (const match of css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .matchAll(/\[(data-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?\]/g)) {
    const key = match[1] ?? "";
    const values = selectors.get(key) ?? new Set<string>();
    const value = match[2] ?? match[3] ?? match[4];
    if (value !== undefined) values.add(value);
    selectors.set(key, values);
  }
  const check = (label: string, actual: Set<string> | undefined, allowed: readonly string[]) => {
    expect(actual?.size ?? 0, label).toBeGreaterThan(0);
    for (const value of actual!) expect(allowed, label).toContain(value);
  };
  const compare = (
    prop: string,
    values: readonly string[],
    ...readers: ReturnType<typeof collectDatasetProps>[]
  ) => {
    check(attr(prop), selectors.get(attr(prop)), values);
    for (const reader of readers) check(`dataset.${prop}`, reader.compareValues.get(prop), values);
  };
  expect(collectDatasetProps(parse("src/index.tsx")).writeValues.keys()).toContain("shell");
  compare("shell", bridge.platforms, collectDatasetProps(platform));
  compare(
    "vibrancy",
    [bridge.vibrancy],
    collectDatasetProps(surface),
    collectDatasetProps(...boot),
  );
  compare("nativeKeyboard", [...(native.writeValues.get("nativeKeyboard") ?? [])], viewport);
  compare("keyboardFlying", [...(viewport.writeValues.get("keyboardFlying") ?? [])]);
  expect(viewport.deletes).toContain("keyboardFlying");

  const filters = new Set<string>();
  walk(surface, (node) => {
    if (
      node.type !== "Property" ||
      propertyKeyName(node) !== "attributeFilter" ||
      !isNode(node.value) ||
      !Array.isArray(node.value.elements)
    )
      return;
    for (const item of node.value.elements)
      if (isNode(item)) filters.add(staticStringValue(item) ?? "");
  });
  expect(filters, "MutationObserver attributeFilter").toContain("data-vibrancy");
  const consumed = new Set(selectors.keys());
  for (const prop of [...viewport.all, ...collectDatasetProps(active).all])
    consumed.add(attr(prop));
  walk(active, (node) => {
    const value = staticStringValue(node);
    if (value?.startsWith("data-")) consumed.add(value);
  });
  for (const prop of [...bridge.dataset, ...native.writeValues.keys()])
    expect(consumed, attr(prop)).toContain(attr(prop));
}

interface BootColorFiles {
  tokensCss: string;
  indexHtml: string;
  manifest: string;
  themeColorTs: string;
  tauriConf: string;
  tauriLibRs: string;
  launchStoryboard: string;
}

function normalizeHex6(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function hexToRgbBytes(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function rgbBytesToHex(r: number, g: number, b: number): string {
  const byte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function parseRustFloatExpr(expr: string): number | null {
  const trimmed = expr.trim();
  const ratio = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (ratio) {
    const num = Number(ratio[1]);
    const den = Number(ratio[2]);
    return Number.isFinite(num) && Number.isFinite(den) && den > 0 ? num / den : null;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function parseRustRgbTuple(body: string): [number, number, number] | null {
  const match = /\(\s*([^,()]+)\s*,\s*([^,()]+)\s*,\s*([^,()]+)\s*,?\s*\)/.exec(body);
  if (!match) return null;
  const r = parseRustFloatExpr(match[1] ?? "");
  const g = parseRustFloatExpr(match[2] ?? "");
  const b = parseRustFloatExpr(match[3] ?? "");
  if (r === null || g === null || b === null) return null;
  return [r, g, b];
}

function srgbMatchesHex(channels: readonly [number, number, number], expectedHex: string): boolean {
  const [er, eg, eb] = hexToRgbBytes(expectedHex);
  const [r, g, b] = channels;
  return (
    [
      [r, er],
      [g, eg],
      [b, eb],
    ] as const
  ).every(([channel, expected]) => {
    if (!Number.isFinite(channel) || channel < 0 || channel > 1) return false;
    return Math.abs(channel * 255 - expected) < 0.5;
  });
}

function formatSrgbChannels(channels: readonly [number, number, number]): string {
  const rounded = rgbBytesToHex(channels[0] * 255, channels[1] * 255, channels[2] * 255);
  return `${rounded} (${channels.map((c) => Number(c.toFixed(6))).join(", ")})`;
}

function extractTsStringConst(source: string, file: string, name: string): string | undefined {
  const result = parseSync(file, source, { lang: "ts" });
  if (result.errors.length > 0) return undefined;
  let value: string | undefined;
  walk(result.program as unknown as AstNode, (node) => {
    if (
      node.type === "VariableDeclarator" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      node.id.name === name &&
      isNode(node.init) &&
      node.init.type === "Literal" &&
      typeof node.init.value === "string"
    ) {
      value = node.init.value;
    }
  });
  return value;
}

function parseCanonicalBootColors(tokensCss: string): { shell: string; canvas: string } | null {
  const rootBlock = /(?:^|\r?\n):root\s*\{([\s\S]*?)\r?\n\}/.exec(tokensCss)?.[1];
  const shell = normalizeHex6(
    /--bg-shell\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/.exec(rootBlock ?? "")?.[1],
  );
  const canvas = normalizeHex6(
    /--bg-canvas\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/.exec(rootBlock ?? "")?.[1],
  );
  return shell && canvas ? { shell, canvas } : null;
}

const UNIFIED_BOOT_SPLASH_HEX = "#000000";

function findBootColorMismatches(files: BootColorFiles): string[] {
  const problems: string[] = [];
  const canonical = parseCanonicalBootColors(files.tokensCss);
  if (!canonical) {
    return [
      "src/styles/tokens.css: could not parse canonical :root --bg-shell and --bg-canvas hex values",
    ];
  }
  const { shell, canvas } = canonical;

  const expectedFor = (token: "--bg-shell" | "--bg-canvas" | "unified boot splash"): string =>
    token === "--bg-shell" ? shell : token === "--bg-canvas" ? canvas : UNIFIED_BOOT_SPLASH_HEX;

  const checkHex = (
    label: string,
    token: "--bg-shell" | "--bg-canvas" | "unified boot splash",
    actual: string | undefined,
  ) => {
    const expected = expectedFor(token);
    const normalized = normalizeHex6(actual);
    if (normalized !== expected) {
      problems.push(`${label}: expected ${expected} (${token}), found ${actual ?? "missing"}`);
    }
  };

  const checkSrgb = (
    label: string,
    token: "--bg-shell" | "--bg-canvas" | "unified boot splash",
    channels: readonly [number, number, number] | null,
  ) => {
    const expected = expectedFor(token);
    if (!channels) {
      problems.push(`${label}: expected ${expected} (${token}), found missing/unparseable sRGB`);
      return;
    }
    if (!srgbMatchesHex(channels, expected)) {
      problems.push(
        `${label}: expected ${expected} (${token}), found ${formatSrgbChannels(channels)}`,
      );
    }
  };

  const themeMetaTag = /<meta\b[^>]*name=["']theme-color["'][^>]*>/i.exec(files.indexHtml)?.[0];
  checkHex(
    'index.html <meta name="theme-color">',
    "--bg-shell",
    /\bcontent=["']([^"']+)["']/i.exec(themeMetaTag ?? "")?.[1],
  );

  const headScript = /<script>([\s\S]*?)<\/script>/i.exec(files.indexHtml)?.[1] ?? "";
  const bootScriptPhoneMeta =
    /\(max-width:\s*767px\)[\s\S]*?meta\.setAttribute\(\s*["']content["']\s*,\s*["']([^"']+)["']\s*\)/.exec(
      headScript,
    )?.[1];
  checkHex("index.html phone theme-color script", "--bg-canvas", bootScriptPhoneMeta);

  const resetBlock = /@layer\s+reset\s*\{([\s\S]*?)<\/style>/i.exec(files.indexHtml)?.[1] ?? "";
  checkHex(
    "index.html @layer reset html, body background",
    "--bg-shell",
    /html\s*,\s*body\s*\{[^}]*\bbackground\s*:\s*(#[0-9a-fA-F]{3,6})\b/i.exec(resetBlock)?.[1],
  );
  const resetPhoneBody =
    /@media\s*\(\s*max-width\s*:\s*767px\s*\)\s*\{\s*html\s*,\s*body\s*\{([^}]*)\}\s*\}/i.exec(
      resetBlock,
    )?.[1] ?? "";
  checkHex(
    "index.html @layer reset phone html, body background",
    "--bg-canvas",
    /\bbackground\s*:\s*(#[0-9a-fA-F]{3,6})\b/i.exec(resetPhoneBody)?.[1],
  );

  const splashBlock = /#ren-boot-splash\s*\{([^}]*)\}/.exec(files.indexHtml)?.[1] ?? "";
  checkHex(
    "index.html #ren-boot-splash background",
    "unified boot splash",
    /\bbackground\s*:\s*(#[0-9a-fA-F]{3,6})\b/i.exec(splashBlock)?.[1],
  );

  try {
    const manifest: unknown = JSON.parse(files.manifest);
    const record =
      manifest && typeof manifest === "object" && !Array.isArray(manifest)
        ? (manifest as Record<string, unknown>)
        : {};
    checkHex(
      "public/manifest.webmanifest background_color",
      "unified boot splash",
      typeof record.background_color === "string" ? record.background_color : undefined,
    );
    checkHex(
      "public/manifest.webmanifest theme_color",
      "unified boot splash",
      typeof record.theme_color === "string" ? record.theme_color : undefined,
    );
  } catch {
    problems.push("public/manifest.webmanifest: invalid JSON");
  }

  checkHex(
    "src/lib/platform/themeColor.ts WIDE_THEME_COLOR",
    "--bg-shell",
    extractTsStringConst(files.themeColorTs, "src/lib/platform/themeColor.ts", "WIDE_THEME_COLOR"),
  );
  checkHex(
    "src/lib/platform/themeColor.ts PHONE_THEME_COLOR",
    "--bg-canvas",
    extractTsStringConst(files.themeColorTs, "src/lib/platform/themeColor.ts", "PHONE_THEME_COLOR"),
  );

  try {
    const conf: unknown = JSON.parse(files.tauriConf);
    const windows =
      conf &&
      typeof conf === "object" &&
      "app" in conf &&
      conf.app &&
      typeof conf.app === "object" &&
      "windows" in conf.app &&
      Array.isArray(conf.app.windows)
        ? conf.app.windows
        : [];
    const mainWindow = windows.find(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry) &&
        typeof entry === "object" &&
        (entry as { label?: unknown }).label === "main",
    );
    checkHex(
      "src-tauri/tauri.conf.json main window backgroundColor",
      "unified boot splash",
      typeof mainWindow?.backgroundColor === "string" ? mainWindow.backgroundColor : undefined,
    );
  } catch {
    problems.push("src-tauri/tauri.conf.json: invalid JSON");
  }

  const shellBgMatch = /const\s+SHELL_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*([^;]+);/.exec(
    files.tauriLibRs,
  );
  const shellBgRgb = shellBgMatch?.[1] ? parseRustRgbTuple(shellBgMatch[1]) : null;
  checkSrgb("src-tauri/src/lib.rs SHELL_BG_RGB", "--bg-shell", shellBgRgb);

  const launchBgMatch = /const\s+LAUNCH_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*([^;]+);/.exec(
    files.tauriLibRs,
  );
  const launchBgRgb = launchBgMatch?.[1] ? parseRustRgbTuple(launchBgMatch[1]) : null;
  checkSrgb("src-tauri/src/lib.rs LAUNCH_BG_RGB", "unified boot splash", launchBgRgb);

  const storyboardTag = /<color\b[^>]*key=["']backgroundColor["'][^>]*>/i.exec(
    files.launchStoryboard,
  )?.[0];
  const storyboardAttr = (name: string): number | null => {
    const raw = new RegExp(`\\b${name}=["']([^"']+)["']`, "i").exec(storyboardTag ?? "")?.[1];
    return raw !== undefined ? parseRustFloatExpr(raw) : null;
  };
  const sbR = storyboardAttr("red");
  const sbG = storyboardAttr("green");
  const sbB = storyboardAttr("blue");
  checkSrgb(
    "src-tauri/gen/apple/LaunchScreen.storyboard backgroundColor",
    "unified boot splash",
    sbR !== null && sbG !== null && sbB !== null ? [sbR, sbG, sbB] : null,
  );

  return problems;
}

describe("repoContracts", () => {
  const srcFiles = listDirMatching(SRC, "src");
  const serverFiles = listDirMatching(SERVER, "server");
  const testFiles = srcFiles.filter(isTest);
  const testSources = new Map(
    testFiles.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
  );
  const shippedSrc = srcFiles.filter(
    (file) =>
      !isTest(file) &&
      !file.startsWith("src/test/") &&
      !file.startsWith("src/styles/cssInvariants/"),
  );
  const shippedServer = serverFiles.filter((file) => !isTest(file));
  const shippedDaemonRen = listDaemonRenTs();
  const sources = new Map(
    [...shippedSrc, ...shippedServer].map((file) => [
      file,
      readFileSync(path.join(ROOT, file), "utf8"),
    ]),
  );
  const daemonRenSources = new Map(
    shippedDaemonRen.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
  );
  const specs = new Map(
    [...sources].map(([file, code]) => [file, collectModuleSpecifiers(file, code)]),
  );

  const allSrcFolders = listAllSrcFolders();
  const folderSet = new Set(allSrcFolders);
  const folderImports = srcFiles.flatMap((file) => {
    const area = areaOf(file);
    if (!folderSet.has(area)) return [];
    const { allImports } =
      specs.get(file) ??
      collectModuleSpecifiers(
        file,
        testSources.get(file) ?? readFileSync(path.join(ROOT, file), "utf8"),
      );
    return allImports.flatMap((spec) => {
      const target = resolveRelative(file, spec);
      return target ? [{ file, area, target, targetArea: areaOf(target) }] : [];
    });
  });

  it("preloads inline lazy timeline components before measurement completes", () => {
    const overlays = new Set([
      "StatusRow.tsx:WaitingMenu",
      "WaitingMenu.tsx:PrWatchBackgroundRows",
      "VisualDialog.tsx:VisualDialogView",
      "FilePreviewDialog.tsx:FilePreviewView",
    ]);
    const inline: string[] = [];
    const preloaded = new Set<string>();
    let measured = false;
    for (const [file, code] of sources) {
      const dir = "src/components/timeline/";
      if (!file.startsWith(dir)) continue;
      const relative = file.slice(dir.length);
      const { program, module } = parseTsModule(file, code);
      const aliases = new Set(["lazy"]);
      for (const item of module.staticImports) {
        if (item.moduleRequest.value !== "solid-js") continue;
        for (const entry of item.entries) {
          if (entry.importName.name === "lazy") aliases.add(entry.localName.value);
        }
      }
      walkWithAncestors(program, (node, ancestors) => {
        if (node.type !== "CallExpression" || !isNode(node.callee)) return;
        const callee = unwrapExpr(node.callee);
        const name = callee.type === "MemberExpression" ? memberPropertyName(callee) : callee.name;
        if (typeof name !== "string") return;
        if (aliases.has(name)) {
          const declaration = ancestors.at(-1);
          const id =
            declaration?.type === "VariableDeclarator" &&
            isNode(declaration.id) &&
            typeof declaration.id.name === "string"
              ? declaration.id.name
              : lineAt(code, node.start);
          const key = `${relative}:${id}`;
          if (!overlays.delete(key)) inline.push(key);
        }
        if (
          relative === "timelinePreload.ts" &&
          name === "preload" &&
          isNode(callee.object) &&
          typeof callee.object.name === "string" &&
          ancestors.some(
            (parent) =>
              parent.type === "FunctionDeclaration" &&
              isNode(parent.id) &&
              parent.id.name === "preloadTimelineRows",
          )
        )
          preloaded.add(`${relative}:${callee.object.name}`);
        if (
          relative === "timelineViewport.ts" &&
          name === "preloadTimelineRows" &&
          ancestors.some(
            (parent) => parent.type === "Property" && propertyKeyName(parent) === "measure",
          )
        )
          measured = true;
      });
    }
    expect(measured).toBe(true);
    expect(inline.length).toBeGreaterThan(0);
    expect(inline.filter((key) => !preloaded.has(key))).toEqual([]);
    expect([...overlays]).toEqual([]);
  });

  it("scans non-empty file sets across src/, server/, daemon ren/, and folder registries", () => {
    expect(srcFiles.length).toBeGreaterThan(0);
    expect(serverFiles.length).toBeGreaterThan(0);
    expect(testFiles.length).toBeGreaterThan(0);
    expect(shippedSrc.length).toBeGreaterThan(0);
    expect(shippedServer.length).toBeGreaterThan(0);
    expect(shippedDaemonRen.length).toBeGreaterThan(0);
    expect(sources.size).toBe(shippedSrc.length + shippedServer.length);
    expect(daemonRenSources.size).toBe(shippedDaemonRen.length);
    expect(listProductFolders().length).toBeGreaterThan(0);
    expect(allSrcFolders.length).toBeGreaterThan(0);
    expect(folderImports.length).toBeGreaterThan(0);
    expect(sources.has(MAIN_ENTRY_FILE)).toBe(true);
    expect(specs.get(MAIN_ENTRY_FILE)?.staticRuntimeImports.length ?? 0).toBeGreaterThan(0);
  });

  it("bans ?raw imports and references across all src test files", () => {
    const offenders = testFiles.filter((file) => {
      if (file === "src/test/contracts/repoContracts.test.ts") return false;
      return RAW_QUERY.test(testSources.get(file)!);
    });
    expect(
      offenders,
      "Avoid ?raw source-pinning imports in tests; test behavior through public interfaces instead (see AGENTS.md)",
    ).toEqual([]);
  });

  it("restricts readFileSync and readdirSync in src tests to the explicit allowlist", () => {
    const offenders = testFiles.filter((file) => {
      if (FS_SCAN_ALLOWLIST.has(file)) return false;
      return FS_SCAN_CALL.test(testSources.get(file)!);
    });
    expect(
      offenders,
      "Avoid filesystem source scans in unit tests; test behavior directly or add contract checks in src/test/contracts/ (or update FS_SCAN_ALLOWLIST in src/test/contracts/repoContracts.test.ts)",
    ).toEqual([]);
  });

  it("keeps the allowlist pruned to existing files", () => {
    const existing = new Set(testFiles);
    const stale = [...FS_SCAN_ALLOWLIST].filter((file) => !existing.has(file));
    expect(
      stale,
      "Remove deleted test files from FS_SCAN_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
  });

  it("does not re-enable css raw imports in vitest.config.ts", () => {
    const config = readFileSync(path.join(ROOT, "vitest.config.ts"), "utf8");
    expect(
      RAW_QUERY.test(config),
      "Keep ?raw CSS imports disabled in vitest.config.ts; do not pin component stylesheets in tests",
    ).toBe(false);
  });

  it("declares a FOLDER_IMPORTS entry for every non-design src/components/* and src/lib/* folder", () => {
    const productFolders = listProductFolders();
    const productFolderSet = new Set(productFolders);
    const missing = findMissingFolderBoundaries(productFolders, FOLDER_IMPORTS);
    expect(
      missing,
      "Declare every new src/components/* (except components/design) and src/lib/* folder in FOLDER_IMPORTS in src/test/contracts/repoContracts.test.ts with its allowed cross-folder imports",
    ).toEqual([]);
    const stale = Object.keys(FOLDER_IMPORTS).filter((area) => !productFolderSet.has(area));
    expect(
      stale,
      "Remove deleted or excluded folders from FOLDER_IMPORTS in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
    expect(
      findMissingFolderBoundaries([...productFolders, "components/newArea"], FOLDER_IMPORTS),
      "Folder boundary coverage check must report unlisted product folders",
    ).toEqual(["components/newArea"]);
  });

  it("keeps folders with a listed boundary to the folders they may import, in tests and dynamic imports too", () => {
    const used = new Set<string>();
    const offenders: string[] = [];
    for (const { file, area, target, targetArea } of folderImports) {
      if (!Object.hasOwn(FOLDER_IMPORTS, area)) continue;
      const allowed = FOLDER_IMPORTS[area];
      if (!allowed || !target.startsWith(`src/${area.split("/")[0]}/`)) continue;
      if (
        targetArea === area ||
        targetArea === "components/ui" ||
        targetArea.startsWith("src/lib/")
      )
        continue;
      used.add(`${area} -> ${targetArea}`);
      if (!allowed.includes(targetArea)) {
        const implicit =
          area.startsWith("components/") && area !== "components/ui"
            ? ["components/ui"]
            : area.startsWith("lib/")
              ? ["src/lib/*.ts"]
              : [];
        const effectiveAllowed = [...implicit, ...allowed];
        const allowedLabel = effectiveAllowed.length > 0 ? effectiveAllowed.join(", ") : "none";
        offenders.push(`${file} -> ${target} (allowed for ${area}: ${allowedLabel})`);
      }
    }
    expect(
      offenders,
      "Move cross-area dependency into an allowed folder or update FOLDER_IMPORTS in src/test/contracts/repoContracts.test.ts intentionally",
    ).toEqual([]);
    const listed = Object.entries(FOLDER_IMPORTS).flatMap(([area, targets]) =>
      targets.map((target) => `${area} -> ${target}`),
    );
    expect(
      listed.filter((edge) => !used.has(edge)),
      "Remove unused edges from FOLDER_IMPORTS in src/test/contracts/repoContracts.test.ts to keep folder boundaries tight",
    ).toEqual([]);
    expect(
      Object.keys(FOLDER_IMPORTS).filter((area) => !existsSync(path.join(SRC, area))),
      "Remove deleted folders from FOLDER_IMPORTS in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
    expect(
      collectModuleSpecifiers(
        "planted.ts",
        'const a = () => import("../thread/ThreadActions");\nconst b = () => import(`../daemon/hostRef`);',
      ).allImports,
      "Module specifier collector in repoContracts.test.ts must detect quoted and static template-literal dynamic imports",
    ).toEqual(["../thread/ThreadActions", "../daemon/hostRef"]);
  });

  it("includes inline import types and wrapped dynamic targets only in the appropriate graphs", () => {
    const imports = collectModuleSpecifiers(
      "sample.ts",
      [
        'type Ref = import("../daemon/hostRef").Ref;',
        'const lazy = () => import(("../thread/ThreadActions" as const));',
        "const other = () => import(`../${area}/other`);",
      ].join("\n"),
    );
    expect(imports.allImports).toEqual(["../daemon/hostRef", "../thread/ThreadActions"]);
    expect(imports.runtimeImports).toEqual(["../thread/ThreadActions"]);
    expect(imports.staticRuntimeImports).toEqual([]);
  });

  it("enforces an acyclic folder DAG across FOLDER_IMPORTS and actual src/lib/* and src/components/* imports", () => {
    expect(
      FOLDER_IMPORTS["lib/platform"],
      "Keep lib/platform as a strict leaf with zero cross-folder imports",
    ).toEqual([]);

    expect(
      findFolderCycles(FOLDER_IMPORTS),
      "Break folder-level cycles in FOLDER_IMPORTS so src/lib/* and src/components/* remain an acyclic DAG",
    ).toEqual([]);

    const actualEdges = new Map<string, Set<string>>(
      allSrcFolders.map((folder) => [folder, new Set()]),
    );
    for (const { area, targetArea } of folderImports) {
      if (targetArea !== area && folderSet.has(targetArea)) actualEdges.get(area)?.add(targetArea);
    }
    const actualGraph: Record<string, string[]> = Object.fromEntries(
      [...actualEdges.entries()].map(([area, targets]) => [area, [...targets].sort()]),
    );
    expect(
      findFolderCycles(actualGraph),
      "Break folder-level runtime or type import cycles across src/lib/* and src/components/*",
    ).toEqual([]);
    expect(
      actualGraph["lib/platform"],
      "Keep src/lib/platform/ free of all runtime and type imports from sibling folders",
    ).toEqual([]);

    expect(findFolderCycles({ a: ["b", "c"], b: ["d"], c: ["d"], d: [] })).toEqual([]);
    expect(
      findFolderCycles({
        root: ["a"],
        a: ["b", "c"],
        b: ["a"],
        c: ["d"],
        d: ["e"],
        e: ["c", "leaf"],
        leaf: [],
        self: ["self"],
      }),
    ).toEqual([["a", "b"], ["c", "d", "e"], ["self"]]);
  });

  it("keeps src/lib/platform/ free of direct or transitive runtime imports from sibling src/lib/* folders", () => {
    const platformEntries = shippedSrc.filter((file) => file.startsWith("src/lib/platform/"));
    expect(platformEntries.length).toBeGreaterThan(0);
    const offenders = findPlatformRuntimeImports(
      platformEntries,
      (file) =>
        specs.get(file)?.runtimeImports ??
        collectModuleSpecifiers(file, readFileSync(path.join(ROOT, file), "utf8")).runtimeImports,
      resolveRelative,
    );
    expect(
      offenders,
      "Keep src/lib/platform/ as a runtime leaf layer with zero direct or transitive runtime imports from sibling src/lib/* folders or src/components/ (move shared platform facts into src/lib/platform/ or use import type)",
    ).toEqual([]);

    const planted: Record<string, string> = {
      "src/lib/platform/direct.ts":
        'import { MOBILE_BREAKPOINT } from "../shell/layout";\nexport const bp = MOBILE_BREAKPOINT;\n',
      "src/lib/platform/dynamic.ts": 'export const load = () => import("../motion/gestures");\n',
      "src/lib/platform/transitive.ts":
        'import { helper } from "../shared";\nexport const v = helper;\n',
      "src/lib/platform/clean.ts":
        'import type { DaemonConnState } from "../daemon/daemon";\nimport { ok } from "./leaf";\nimport { isRecord } from "../records";\nexport type State = DaemonConnState;\nexport const check = (x: unknown) => ok && isRecord(x);\n',
      "src/lib/platform/leaf.ts": "export const ok = true;\n",
      "src/lib/shared.ts":
        'import { isCoarsePointer } from "./composer/composerKeys";\nexport const helper = isCoarsePointer;\n',
      "src/lib/records.ts": "export const isRecord = (v: unknown) => Boolean(v);\n",
      "src/lib/shell/layout.ts": "export const MOBILE_BREAKPOINT = 768;\n",
      "src/lib/motion/gestures.ts": "export const g = 1;\n",
      "src/lib/composer/composerKeys.ts": "export const isCoarsePointer = () => false;\n",
      "src/lib/daemon/daemon.ts": 'export type DaemonConnState = "connected";\n',
    };
    const plantedResolve = (from: string, spec: string) =>
      resolveViteOrWorkspace(from, spec, (rel) => Object.hasOwn(planted, rel));
    expect(
      findPlatformRuntimeImports(
        [
          "src/lib/platform/direct.ts",
          "src/lib/platform/dynamic.ts",
          "src/lib/platform/transitive.ts",
          "src/lib/platform/clean.ts",
          "src/lib/platform/leaf.ts",
        ],
        (file) => collectModuleSpecifiers(file, planted[file] ?? "").runtimeImports,
        plantedResolve,
      ),
      "Platform runtime-leaf check in repoContracts.test.ts must catch direct, dynamic, and transitive runtime imports while allowing type-only and clean top-level helper imports",
    ).toEqual([
      "src/lib/platform/direct.ts -> src/lib/shell/layout.ts",
      "src/lib/platform/dynamic.ts -> src/lib/motion/gestures.ts",
      "src/lib/platform/transitive.ts -> src/lib/shared.ts -> src/lib/composer/composerKeys.ts",
    ]);
  });

  it("keeps @xterm/*, @tauri-apps/api, and zod unreachable from the static main-entry import graph", () => {
    const getStaticRuntimeImports = (file: string) =>
      specs.get(file)?.staticRuntimeImports ??
      collectModuleSpecifiers(file, readFileSync(path.join(ROOT, file), "utf8"))
        .staticRuntimeImports;
    const offenders = findBlockedEntryImports(
      MAIN_ENTRY_FILE,
      BLOCKED_MAIN_ENTRY_PACKAGES,
      getStaticRuntimeImports,
      resolveViteOrWorkspace,
    );
    expect(
      offenders,
      "Keep @xterm/* behind loadTerminalRenderer, @tauri-apps/api out of the main chunk (use window.__TAURI_INTERNALS__ in src/lib/platform/platform.ts or dynamic import()), and zod / schema modules out of the static import graph from src/index.tsx (use dynamic import() or import type; see docs/ARCHITECTURE.md#bundle)",
    ).toEqual([]);

    const planted: Record<string, string> = {
      "src/index.tsx": [
        'import { boot } from "./App";',
        'import type { Terminal } from "@xterm/xterm";',
        'import type { z } from "zod";',
        "export type MainTypes = [Terminal, z.ZodType];",
        'export const lazyPanel = () => import("./lazyPanel");',
        "boot();",
      ].join("\n"),
      "src/App.tsx": [
        'import { openShell } from "./shell";',
        'import { parseMsg } from "@ren/protocol/messages";',
        'export const boot = () => [openShell, parseMsg, () => import("@xterm/xterm")];',
      ].join("\n"),
      "src/shell.ts": [
        'import { invoke } from "@tauri-apps/api/core";',
        'export { FitAddon } from "@xterm/addon-fit";',
        "export const openShell = () => invoke;",
      ].join("\n"),
      "src/lazyPanel.ts": [
        'import { Terminal } from "@xterm/xterm";',
        'import { invoke } from "@tauri-apps/api/core";',
        'import { z } from "zod";',
        "export const panel = [Terminal, invoke, z];",
      ].join("\n"),
      "packages/daemon/packages/protocol/src/messages.ts": [
        'import { z } from "zod";',
        "export const parseMsg = () => z;",
      ].join("\n"),
    };
    const plantedResolve = (from: string, spec: string) =>
      resolveViteOrWorkspace(from, spec, (rel) => Object.hasOwn(planted, rel));
    expect(
      findBlockedEntryImports(
        MAIN_ENTRY_FILE,
        BLOCKED_MAIN_ENTRY_PACKAGES,
        (file) => collectModuleSpecifiers(file, planted[file] ?? "").staticRuntimeImports,
        plantedResolve,
      ),
      "Main-entry import-graph check in repoContracts.test.ts must catch direct, re-exported, and transitive workspace static imports of @xterm/*, @tauri-apps/api, and zod while stopping at dynamic import() and ignoring import type",
    ).toEqual([
      "@tauri-apps/api: src/index.tsx -> src/App.tsx -> src/shell.ts -> @tauri-apps/api/core",
      "@xterm/*: src/index.tsx -> src/App.tsx -> src/shell.ts -> @xterm/addon-fit",
      "zod: src/index.tsx -> src/App.tsx -> packages/daemon/packages/protocol/src/messages.ts -> zod",
    ]);
  });

  it("keeps src/lib free of runtime imports from src/components", () => {
    const libFiles = shippedSrc.filter((entry) => entry.startsWith("src/lib/"));
    expect(libFiles.length).toBeGreaterThan(0);
    expect(
      findLibComponentRuntimeImports(
        libFiles,
        (file) => specs.get(file)!.runtimeImports,
        resolveRelative,
      ),
      "Keep src/lib independent of src/components at runtime; invert the dependency, use import type, or move UI code into src/components/",
    ).toEqual([]);
  });

  it("keeps internal client imports in src/lib/daemon/", () => {
    expect(
      findInternalClientImports(sources),
      "Use the types and helpers in src/lib/daemon/ instead of importing @ren/client/internal/*",
    ).toEqual([]);
  });

  it("keeps top-level src/lib modules shared across at least two areas", () => {
    const topLevel = shippedSrc.filter((file) => /^src\/lib\/[^/]+\.ts$/.test(file));
    const areasByTarget = new Map<string, Set<string>>(topLevel.map((file) => [file, new Set()]));
    for (const [file, info] of specs) {
      for (const spec of info.allImports) {
        const target = resolveRelative(file, spec);
        if (!target || target === file) continue;
        areasByTarget.get(target)?.add(areaOf(file));
      }
    }
    const singleArea = topLevel
      .filter((file) => (areasByTarget.get(file)?.size ?? 0) < 2)
      .map(
        (file) => `${file} (areas: ${[...(areasByTarget.get(file) ?? [])].join(", ") || "none"})`,
      );
    expect(
      singleArea,
      "Move single-area modules from top-level src/lib/*.ts into their owning src/lib/<subsystem>/ folder (see AGENTS.md)",
    ).toEqual([]);
  });

  it("bans wildcard and runtime re-export barrels in shipped src and server modules", () => {
    const shipped = [...sources.keys()].filter((file) => file !== "src/env.d.ts");
    expect(shipped.length).toBeGreaterThan(0);
    const { wildcards, offenders } = findDisallowedReExportBarrels(shipped, (file) =>
      specs.get(file)!,
    );
    expect(
      wildcards,
      "Replace export * wildcard re-exports with direct imports from the owning module",
    ).toEqual([]);
    expect(
      offenders,
      "Import directly from the owning module instead of adding runtime re-export barrels (export type is allowed)",
    ).toEqual([]);
  });

  it("requires explicit, existing file paths on every transitive runtime import from server/", () => {
    const offenders = findServerMissingExtensions(
      shippedServer,
      (file) => sources.get(file) ?? readFileSync(path.join(ROOT, file), "utf8"),
    );
    expect(
      offenders,
      "Add an explicit existing .ts/.mjs/.js/.json file extension on relative runtime imports reachable from server/ for Node ESM compatibility",
    ).toEqual([]);
  });

  it("centralizes prefers-reduced-motion checks in src/lib/platform/media.ts and src/lib/motion", () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(shippedSources.size).toBeGreaterThan(0);
    const { offenders, stale } = findDisallowedReducedMotionQueries(
      shippedSources,
      REDUCED_MOTION_ALLOWLIST,
    );
    expect(
      offenders,
      "Use prefersReducedMotion from src/lib/platform/media.ts (or the motion listeners in src/lib/motion/) instead of querying (prefers-reduced-motion: reduce) directly",
    ).toEqual([]);
    expect(
      stale,
      "Remove files that no longer match prefers-reduced-motion from REDUCED_MOTION_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
  });

  it("keeps isRecord in the shared protocol", () => {
    const offenders = [...sources.keys()].filter((file) => IS_RECORD_DEF.test(sources.get(file)!));
    expect(
      offenders,
      "Use isRecord from @ren/protocol/ren/records instead of defining a duplicate helper",
    ).toEqual([]);
  });

  it('centralizes "online" and "visibilitychange" listeners in src/lib/platform/wake.ts', () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(
      findDirectOnlineListeners(shippedSources),
      'Use onWake from src/lib/platform/wake.ts instead of adding direct "online" listeners',
    ).toEqual([]);
    expect(
      ONLINE_LISTENER.test(sources.get(ONLINE_LISTENER_OWNER) ?? ""),
      `Keep the centralized "online" listener in ${ONLINE_LISTENER_OWNER}`,
    ).toBe(true);
    expect(
      findDirectVisibilityListeners(shippedSources, new Set([VISIBILITY_LISTENER_OWNER])),
      'Use onWake or onVisibilityChange from src/lib/platform/wake.ts instead of raw "visibilitychange" listeners',
    ).toEqual([]);
    expect(
      findDirectVisibilityListeners(
        new Map([[VISIBILITY_LISTENER_OWNER, sources.get(VISIBILITY_LISTENER_OWNER) ?? ""]]),
      ).length,
      `Keep centralized "visibilitychange" listeners in ${VISIBILITY_LISTENER_OWNER}`,
    ).toBeGreaterThan(0);
  });

  it("bans uncancelled raw requestAnimationFrame and setTimeout calls in shipped src/components/", () => {
    const componentSources = new Map(
      shippedSrc
        .filter(
          (file) =>
            file.startsWith("src/components/") && !file.startsWith("src/components/design/"),
        )
        .map((file) => [file, sources.get(file)!]),
    );
    expect(
      findUncancelledComponentTimers(
        componentSources,
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ),
      "Use createAnimationFrames / scheduleAnimationFrame from src/lib/platform/clock.ts or pair every raw requestAnimationFrame with cancelAnimationFrame in shipped src/components/",
    ).toEqual([]);
    expect(
      findUncancelledComponentTimers(componentSources, "setTimeout", "clearTimeout"),
      "Use createTimeouts from src/lib/platform/clock.ts or pair every raw setTimeout with clearTimeout in shipped src/components/",
    ).toEqual([]);
  });

  it("bans raw /api/* and /local-* route literals in shipped src/ and server route modules outside edgeContract.ts", () => {
    const checkedSources = new Map(
      [...shippedSrc, ...SERVER_EDGE_ROUTE_FILES].map((file) => [file, sources.get(file)!]),
    );
    expect(checkedSources.size).toBeGreaterThan(0);
    expect(
      findRawEdgeRouteLiterals(checkedSources, new Set([EDGE_CONTRACT_OWNER])),
      "Import Edge HTTP and local media paths/builders from src/lib/platform/edgeContract.ts instead of hardcoding /api/* or /local-* literals",
    ).toEqual([]);
    expect(
      findRawEdgeRouteLiterals(
        new Map([[EDGE_CONTRACT_OWNER, sources.get(EDGE_CONTRACT_OWNER) ?? ""]]),
      ).length,
      `Keep canonical Edge route literals centralized in ${EDGE_CONTRACT_OWNER}`,
    ).toBeGreaterThan(0);
  });

  it("keeps server/localRoutes.ts and server/localMediaRoutes.ts in exact parity with EDGE_ROUTES", () => {
    const local = createLocalRoutes({
      stateDir: os.tmpdir(),
      releaseCheckEnabled: false,
      env: {},
    });
    try {
      const contractRoutes: RouteSpecLike[] = Object.values(EDGE_ROUTES).map((route) => ({
        path: route.path,
        methods: "methods" in route ? route.methods : [route.method],
      }));
      expect(
        findEdgeRouteParityProblems(local.routes, contractRoutes),
        "Every HTTP route and method registered by createLocalRoutes() must match EDGE_ROUTES in src/lib/platform/edgeContract.ts with zero drift",
      ).toEqual([]);
      expect(VOICE_LIVE_PATH).toBe(EDGE_WS_ROUTES.voiceLive.path);
    } finally {
      local.close();
    }
  });

  it("keeps oxlint.config.ts override file lists pruned to existing, non-duplicate paths", () => {
    const problems: string[] = [];
    for (const [index, override] of oxlint.overrides.entries()) {
      const seen = new Set<string>();
      const globPrefixes = override.files
        .filter((entry) => entry.endsWith("/**/*.{ts,tsx}"))
        .map((entry) => entry.slice(0, -"/**/*.{ts,tsx}".length) + "/");
      for (const entry of override.files) {
        if (seen.has(entry)) problems.push(`override[${index}]: duplicate ${entry}`);
        seen.add(entry);
        if (entry.includes("*")) continue;
        if (!existsSync(path.join(ROOT, entry)))
          problems.push(`override[${index}]: missing ${entry}`);
        if (globPrefixes.some((prefix) => entry.startsWith(prefix))) {
          problems.push(
            `override[${index}]: ${entry} is already covered by a glob in the same override`,
          );
        }
      }
    }
    expect(
      problems,
      "Prune missing, duplicate, or glob-covered entries from overrides in oxlint.config.ts",
    ).toEqual([]);
  });

  it("disallows solid/reactivity overrides in oxlint.config.ts", () => {
    const reactivityOverrides = oxlint.overrides.filter(
      ({ rules }: OxlintOverride) => rules?.["solid/reactivity"] === "off",
    );
    expect(
      reactivityOverrides,
      "solid/reactivity overrides in oxlint.config.ts are ratcheted to 0 across shipped and test files",
    ).toEqual([]);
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
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(shippedSrc.filter(isFeatureComponentFile).length).toBeGreaterThan(0);
    const result = findDisallowedComponentEffects(
      shippedSources,
      COMPONENT_CREATE_EFFECT_ALLOWLIST,
    );
    expect(
      result.offenders,
      "Do not add raw createEffect calls in feature src/components/; use audited primitives in src/lib/interaction/reactive.ts, src/lib/settings/hostResource.ts, or a controller in src/lib/",
    ).toEqual([]);
    expect(
      result.stale,
      "Tighten or remove stale entries in COMPONENT_CREATE_EFFECT_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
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

  it("bans raw .isComposing accesses outside src/lib/interaction/inputGuards.ts and its exact allowlist", () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    const result = findRawIsComposingAccesses(shippedSources, RAW_IS_COMPOSING_ALLOWLIST);
    expect(
      result.offenders,
      "Use isImeKeyEvent or isImeComposing (src/lib/interaction/inputGuards.ts) instead of raw .isComposing so IME keyCode === 229 is never missed",
    ).toEqual([]);
    expect(
      result.stale,
      "Update or remove stale entries in RAW_IS_COMPOSING_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
  });

  it("bans duplicate focusability selectors and helpers outside src/lib/interaction/overlay.ts", () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(
      findDuplicateFocusabilityOffenders(shippedSources),
      "Delegate focusability checks to canTakeFocus / tabbableIn in src/lib/interaction/overlay.ts (or focusHandoff.ts helpers) instead of copying focusability selectors or helpers",
    ).toEqual([]);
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

  it("keeps host branding and data-host-tag inside their owners across shipped src/", () => {
    const { checkedCasts, checkedTags, offenders } = findRawHostMarkers(
      new Map([...sources].filter(([file]) => file.startsWith("src/"))),
    );
    expect(checkedCasts, "Expected host branding in src/lib/daemon/hostRef.ts").toBeGreaterThan(0);
    expect(checkedTags, "Expected data-host-tag in src/components/ui/HostTag.tsx").toBeGreaterThan(
      0,
    );
    expect(offenders).toEqual([]);
  });

  it("rejects raw host assertions including aliases, containers and angle brackets", () => {
    const code = `import type { HostId as Peer } from "./lib/daemon/hostRef";
      type LocalPeer = HostId;
      const a = id as HostId;
      const b = id as (HostKey);
      const c = <RawId>id;
      const d = id as hosts.RegistrationId;
      const e = id as Peer | null;
      const f = ids as HostId[];
      const g = ids as readonly HostId[];
      const h = map as Record<string, HostId>;
      const i = row as { hostId: HostId };
      const j = id as (HostId | null) | undefined;
      const k = id as LocalPeer;
      const l = map as { [key: string]: HostId };
      const m = obj as { get(): HostId };
      const fn = f as (id: HostId) => void;
      const ok = "as HostId";
      const input = id as HostIdInput;`;
    const { offenders } = findRawHostMarkers(new Map([["src/sample.ts", code]]));
    expect(offenders).toEqual(
      [
        ["HostId", 3],
        ["HostKey", 4],
        ["RawId", 5],
        ["RegistrationId", 6],
        ["Peer", 7],
        ["HostId", 8],
        ["HostId", 9],
        ["HostId", 10],
        ["HostId", 11],
        ["HostId", 12],
        ["LocalPeer", 13],
        ["HostId", 14],
        ["HostId", 15],
      ].map(([name, line]) =>
        expect.stringContaining(`src/sample.ts:${line} raw assertion to ${name} `),
      ),
    );
  });

  it("rejects raw data-host-tag attributes while allowing HostTag and selectors", () => {
    const code = `
      const view = <span data-host-tag="" />;
      const bare = <Badge data-host-tag />;
      const ok = <HostTag />;
      const selector = "[data-host-tag]";
    `;
    const { offenders } = findRawHostMarkers(new Map([["src/sample.tsx", code]]));
    expect(offenders).toEqual(
      [2, 3].map((line) => expect.stringContaining(`src/sample.tsx:${line} raw data-host-tag`)),
    );
  });

  it("bans unchecked JSON.parse(...) as casts in shipped src/, server/, and daemon ren/ files", () => {
    const shippedAll = new Map([...sources, ...daemonRenSources]);
    expect(shippedAll.size).toBeGreaterThan(0);
    expect(daemonRenSources.size).toBeGreaterThan(0);
    expect(
      findCasts(shippedAll, "JSON", isJsonParseCall),
      "Assign JSON.parse(...) to `unknown` (e.g. `const parsed: unknown = JSON.parse(...)`) and narrow with `isRecord` / `asRecord` or type guards instead of casting `JSON.parse(...) as T`",
    ).toEqual([]);
  });

  it("bans `as unknown as` double casts in shipped non-fixture src/, server/, and daemon ren/ files", () => {
    const runtimeFiles = new Map(
      [...sources, ...daemonRenSources].filter(
        ([file]) => !isFixture(file) && !file.startsWith("src/components/design/"),
      ),
    );
    expect(runtimeFiles.size).toBeGreaterThan(0);
    expect(
      findCasts(runtimeFiles, "unknown", isUnknownCast),
      "Replace `as unknown as` double casts in shipped runtime code with proper typing, `asRecord`/`isRecord`, or a runtime type guard",
    ).toEqual([]);
  });

  it("keeps native and Homebrew release versions in sync across host-only releases", () => {
    const cargoToml = readFileSync(path.join(ROOT, "src-tauri/Cargo.toml"), "utf8");
    const cargoPkg =
      /(?:^|\r?\n)\[package\]\r?\n([\s\S]*?)(?=\r?\n\[|$)/.exec(cargoToml)?.[1] ?? "";
    const version = /^version\s*=\s*"([^"]+)"/m.exec(cargoPkg)?.[1];
    if (!version) throw new Error("Missing version in src-tauri/Cargo.toml");
    const files = {
      cargoLock: readFileSync(path.join(ROOT, "src-tauri/Cargo.lock"), "utf8"),
      projectYml: readFileSync(path.join(ROOT, "src-tauri/gen/apple/project.yml"), "utf8"),
      infoPlist: readFileSync(path.join(ROOT, "src-tauri/gen/apple/ren_iOS/Info.plist"), "utf8"),
      homebrewCask: readFileSync(path.join(ROOT, "packaging/homebrew/ren.rb"), "utf8"),
    };
    expect(
      findVersionMismatches(version, files),
      "Sync Cargo.lock, Apple manifests, and packaging/homebrew/ren.rb with src-tauri/Cargo.toml",
    ).toEqual([]);
    expect(
      findVersionMismatches(version, { ...files, homebrewCask: '  version "0.0.0"\n' }),
    ).toEqual([`packaging/homebrew/ren.rb: expected ${version}, found 0.0.0`]);
  });

  it("keeps advertised commands, local invokes and the native API in sync with the shell", () => {
    const { desktop, mobile, web } = featureMap.shellCommands;
    expect(desktop).toEqual([...bridge.desktop].sort());
    expect(mobile).toEqual([...bridge.mobile].sort());
    expect(web.length).toBeGreaterThan(0);
    expect(new Set(web)).toEqual(new Set([...bridge.desktop, ...bridge.mobile]));
    const local: string[] = [];
    const file = "src/lib/platform/shellBridge.ts";
    walk(parseTsModule(file, sources.get(file)!).program, (node) => {
      const arg = callArgument(node, "invoke");
      if (arg) local.push(staticStringValue(arg) ?? "");
    });
    expect(new Set(local)).toEqual(new Set(bridge.local));
    const manifest = createBundleManifest({
      revision: null,
      appVersion: "1",
      now: new Date(0),
      nonce: "test",
    });
    expect(Number.isSafeInteger(manifest.minNativeApi)).toBe(true);
    expect(manifest.minNativeApi).toBeGreaterThan(0);
    expect(bridge.nativeApi).toBeGreaterThanOrEqual(manifest.minNativeApi);
  });

  it("requires a shipped listener for each native event and platform constant", () => {
    const scriptEvents = new Set<string>();
    for (const file of listDirMatching(
      path.join(ROOT, "src-tauri/src"),
      "src-tauri/src",
      /\.js$/,
    )) {
      walk(parseTsModule(file, readFileSync(path.join(ROOT, file), "utf8")).program, (node) => {
        const name = staticStringValue(node);
        if (isNativeEvent(name)) scriptEvents.add(name);
      });
    }
    expect(scriptEvents).toEqual(new Set(bridge.scriptEvents));
    const listeners = nativeListeners(
      new Map(shippedSrc.map((file) => [file, sources.get(file)!])),
    );
    expect(listeners.events.size).toBeGreaterThan(0);
    expect(listeners).toEqual({
      events: new Set([...bridge.rustEvents, ...bridge.scriptEvents]),
      raw: [],
      unused: [],
    });
  });

  it("keeps the native global, payload, platforms and dataset consumers in sync", () => {
    const file = "src/lib/platform/platform.ts";
    const tokens = shellTokens(parseTsModule(file, sources.get(file)!).program);
    expect(tokens.globals).toContain(bridge.global);
    expect(tokens.fields).toEqual(new Set(bridge.fields));
    expect(tokens.platforms).toEqual(new Set(bridge.platforms));
    const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
    const css = listDirMatching(SRC, "src", /\.css$/)
      .map(read)
      .join("\n");
    const html = read("index.html");
    const keyboard = parseTsModule("keyboard.js", read("src-tauri/src/keyboard.js")).program;
    assertBridgeDatasets(sources, css, html, keyboard);
    expect(() =>
      assertBridgeDatasets(sources, css + '[data-shell="linux"]', html, keyboard),
    ).toThrow("data-shell");
    expect(() =>
      assertBridgeDatasets(
        sources,
        css,
        "<script>root.dataset.vibrancy === true</script>",
        keyboard,
      ),
    ).toThrow("dataset.vibrancy");
    const badSelectors = css.replaceAll('[data-native-keyboard="true"]', "[data-native-keyboard]");
    expect(() => assertBridgeDatasets(sources, badSelectors, html, keyboard)).toThrow(
      "data-native-keyboard",
    );
    const orphan = parseTsModule(
      "keyboard.js",
      read("src-tauri/src/keyboard.js") + "\n;root.dataset.orphanFlag = '1'",
    ).program;
    expect(() => assertBridgeDatasets(sources, css, html, orphan)).toThrow("data-orphan-flag");
  });

  it("keeps runtime Slate chrome/surface colors and unified #000000 boot splash surfaces synced", () => {
    const files: BootColorFiles = {
      tokensCss: readFileSync(path.join(ROOT, "src/styles/tokens.css"), "utf8"),
      indexHtml: readFileSync(path.join(ROOT, "index.html"), "utf8"),
      manifest: readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8"),
      themeColorTs: readFileSync(path.join(ROOT, "src/lib/platform/themeColor.ts"), "utf8"),
      tauriConf: readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8"),
      tauriLibRs: readFileSync(path.join(ROOT, "src-tauri/src/lib.rs"), "utf8"),
      launchStoryboard: readFileSync(
        path.join(ROOT, "src-tauri/gen/apple/LaunchScreen.storyboard"),
        "utf8",
      ),
    };
    expect(
      findBootColorMismatches(files),
      "Sync runtime Slate --bg-shell/--bg-canvas (index.html, themeColor.ts, SHELL_BG_RGB) and unified #000000 boot/splash surfaces (#ren-boot-splash, manifest.webmanifest, tauri.conf.json, LAUNCH_BG_RGB, LaunchScreen.storyboard) — see docs/DESIGN_SYSTEM.md#color-and-signals",
    ).toEqual([]);
    const badLaunchRs = files.tauriLibRs.replace(
      /(const\s+LAUNCH_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*\(\s*)([^,()]+)(\s*,)/,
      "$11.0 / 255.0$3",
    );
    const badStoryboard = files.launchStoryboard.replace(
      /(<color\b[^>]*key=["']backgroundColor["'][^>]*\bred=["'])[^"']+(["'])/i,
      `$1${1 / 255}$2`,
    );
    const drifted = formatSrgbChannels([1 / 255, 0, 0]);
    expect(
      findBootColorMismatches({
        ...files,
        tauriLibRs: badLaunchRs,
        launchStoryboard: badStoryboard,
      }),
    ).toEqual([
      `src-tauri/src/lib.rs LAUNCH_BG_RGB: expected ${UNIFIED_BOOT_SPLASH_HEX} (unified boot splash), found ${drifted}`,
      `src-tauri/gen/apple/LaunchScreen.storyboard backgroundColor: expected ${UNIFIED_BOOT_SPLASH_HEX} (unified boot splash), found ${drifted}`,
    ]);
  });

  it("keeps public/manifest.webmanifest structure and icon files valid", () => {
    const manifestRaw = readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8");
    const manifest = JSON.parse(manifestRaw) as {
      id?: unknown;
      scope?: unknown;
      start_url?: unknown;
      icons?: { src?: string; sizes?: unknown; type?: unknown; purpose?: unknown }[];
    };
    expect(manifest.id).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.icons).toEqual([
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-192-maskable.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
    for (const icon of manifest.icons ?? []) {
      const iconPath = path.join(ROOT, "public", (icon.src ?? "").replace(/^\//, ""));
      expect(existsSync(iconPath), `Missing manifest icon ${icon.src}`).toBe(true);
    }
  });

  it("keeps docs/FEATURE_MAP.json up to date with canonical registries", () => {
    const fresh = checkFeatureMap(ROOT);
    expect(
      fresh.ok,
      'docs/FEATURE_MAP.json is out of date with canonical code registries. Run "pnpm run feature-map" to regenerate it.',
    ).toBe(true);
    expect(
      fresh.actual,
      'docs/FEATURE_MAP.json must match scripts/feature-map.mjs output. Run "pnpm run feature-map".',
    ).toBe(fresh.expected);
    expect(checkFeatureMap(ROOT, `${fresh.expected.trimEnd()}\n  "stale": true\n`).ok).toBe(false);
    expect(checkFeatureMap(ROOT, null).ok).toBe(false);
  });
});

describe("contract detector non-vacuity", () => {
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

  it("tracks aliased and namespace listeners, orphaned constants and raw native events", () => {
    expect(
      nativeListeners(
        new Map([
          [
            "src/lib/platform/platform.ts",
            'export const OK = "ren-native-ok", OTHER = "ren-native-other", ORPHAN = "ren-native-orphan";',
          ],
          [
            "src/components/bad.tsx",
            `
        import { OK as alias } from "../lib/platform/platform";
        import * as ns from "../lib/platform/platform";
        window.addEventListener(alias, handler);
        window?.addEventListener(ns.OTHER, handler);
        window.addEventListener("ren-native-raw", handler);
      `,
          ],
        ]),
      ),
    ).toEqual({
      events: new Set(["ren-native-ok", "ren-native-other", "ren-native-raw"]),
      raw: ["src/components/bad.tsx: ren-native-raw"],
      unused: ["src/lib/platform/platform.ts::ORPHAN"],
    });
  });

  it("catches architecture and code-hygiene contract violations", () => {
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

    const libCode: Record<string, string> = {
      "src/lib/bad.ts": 'import { Foo } from "../components/Foo";\nexport const x = Foo;',
      "src/lib/dynamic.ts":
        'export const load = () => import(("./folder/../../components/Foo" as const));',
      "src/lib/clean.ts": 'import type { Foo } from "../components/Foo";\nexport type T = Foo;',
    };
    const libBad = findLibComponentRuntimeImports(
      Object.keys(libCode),
      (f) => collectModuleSpecifiers(f, libCode[f] ?? "").runtimeImports,
      (from, spec) =>
        path.posix.normalize(path.posix.join(path.posix.dirname(from), `${spec}.tsx`)),
    );
    expect(libBad).toEqual([
      "src/lib/bad.ts -> src/components/Foo.tsx",
      "src/lib/dynamic.ts -> src/components/Foo.tsx",
    ]);

    const internal = 'import { DaemonClient } from "@ren/client/internal/daemon-client";';
    expect(
      findInternalClientImports(
        new Map([
          ["src/lib/daemon/client.ts", internal],
          ["src/lib/git/runtime.ts", internal],
          ["src/lib/git/types.ts", 'import type { Host } from "@ren/client/internal/hosts";'],
          ["src/lib/git/inline.ts", 'type Host = import("@ren/client/internal/hosts").Host;'],
          ["src/lib/git/public.ts", 'import type { RenAgent } from "@ren/client";'],
        ]),
      ),
    ).toEqual([
      "src/lib/git/inline.ts -> @ren/client/internal/hosts",
      "src/lib/git/runtime.ts -> @ren/client/internal/daemon-client",
      "src/lib/git/types.ts -> @ren/client/internal/hosts",
    ]);

    const barrelCode: Record<string, string> = {
      "src/lib/wild.ts": 'export * from "./a";',
      "src/lib/re.ts": 'export { x } from "./b";',
      "src/lib/types.ts": 'export type { T } from "./c";',
    };
    expect(
      findDisallowedReExportBarrels(Object.keys(barrelCode), (f) =>
        collectModuleSpecifiers(f, barrelCode[f] ?? ""),
      ),
    ).toEqual({
      wildcards: ["src/lib/wild.ts: export * from ./a"],
      offenders: ["src/lib/re.ts: re-exports from ./b", "src/lib/wild.ts: re-exports from ./a"],
    });

    const srv: Record<string, string> = {
      "server/a.ts": 'import "./b";\nimport "./missing.ts";\nimport "./ok.ts";',
      "server/b.ts": "export const b = 1;",
      "server/ok.ts": "export const ok = 1;",
    };
    expect(
      findServerMissingExtensions(
        ["server/a.ts"],
        (f) => srv[f] ?? "",
        (f) => Object.hasOwn(srv, f),
      ),
    ).toEqual([
      'server/a.ts: Node requires an explicit file extension on "./b"',
      'server/a.ts: literal Node import "./missing.ts" does not exist at server/missing.ts',
    ]);

    const rm = findDisallowedReducedMotionQueries(
      new Map([["src/components/a.ts", 'matchMedia("(prefers-reduced-motion: reduce)")']]),
      new Set(["src/lib/platform/stale.ts"]),
    );
    expect(rm).toEqual({
      offenders: ["src/components/a.ts"],
      stale: ["src/lib/platform/stale.ts"],
    });

    expect(
      findDirectOnlineListeners(new Map([["src/a.ts", 'window.addEventListener("online", fn);']])),
    ).toEqual(["src/a.ts"]);
    const vis = findDirectVisibilityListeners(
      new Map([
        [
          "src/a.ts",
          'document.addEventListener("visibilitychange", fn);\ndocument.onvisibilitychange = fn;',
        ],
      ]),
    );
    expect(vis).toEqual(["src/a.ts:1", "src/a.ts:2"]);

    const timerFiles = new Map([
      ["src/components/a.tsx", "requestAnimationFrame(cb);"],
      [
        "src/components/b.tsx",
        "const id = setTimeout(cb, 1);\nclearTimeout(id);\nsetTimeout(cb, 2);",
      ],
    ]);
    expect(
      findUncancelledComponentTimers(timerFiles, "requestAnimationFrame", "cancelAnimationFrame"),
    ).toEqual(["src/components/a.tsx:1"]);
    expect(findUncancelledComponentTimers(timerFiles, "setTimeout", "clearTimeout")).toEqual([
      "src/components/b.tsx:3",
    ]);

    const edge = findRawEdgeRouteLiterals(
      new Map([
        [
          "src/a.ts",
          'import x from "./api/ok";\nexport const u = "/api/foo";\nexport const r = /\\/local-image/;',
        ],
      ]),
    );
    expect(edge).toEqual(['src/a.ts:2 "/api/foo"', "src/a.ts:3 /\\/local-image/"]);

    const parity = findEdgeRouteParityProblems(
      [
        { path: "/api/a", methods: ["GET", "GET"] },
        { path: "/api/srv", methods: ["POST"] },
      ],
      [
        { path: "/api/a", methods: ["GET"] },
        { path: "/api/contract", methods: ["GET"] },
      ],
    );
    expect(parity).toEqual([
      "duplicate in server routes: GET /api/a",
      "missing in EDGE_ROUTES (registered on server): POST /api/srv",
      "missing on server (declared in EDGE_ROUTES): GET /api/contract",
    ]);

    expect(
      findCasts(
        new Map([
          ["src/bad.ts", "const x = JSON.parse(s) as Foo;"],
          ["src/ok.ts", "const x: unknown = JSON.parse(s);"],
        ]),
        "JSON",
        isJsonParseCall,
      ),
    ).toEqual(["src/bad.ts:1"]);
    expect(
      findCasts(
        new Map([
          ["src/bad.ts", "const x = y as unknown as Foo;"],
          ["src/angle.ts", "const x = <Foo>(<unknown>y);"],
          ["src/ok.ts", "const x = y as Foo;"],
        ]),
        "unknown",
        isUnknownCast,
      ),
    ).toEqual(["src/bad.ts:1", "src/angle.ts:1"]);

    const ime = findRawIsComposingAccesses(
      new Map([["src/components/a.tsx", "export const f = (e: KeyboardEvent) => e.isComposing;"]]),
      { "src/components/stale.tsx": { kind: "input-handler", count: 1 } },
    );
    expect(ime).toEqual({
      offenders: ["src/components/a.tsx:1"],
      stale: ["src/components/stale.tsx: listed 1, found 0"],
    });

    const foc = findDuplicateFocusabilityOffenders(
      new Map([
        [
          "src/components/a.ts",
          'function isFocusableCustom() { return true; }\nconst SEL = "button, textarea, [tabindex]";',
        ],
      ]),
    );
    expect(foc).toEqual([
      "src/components/a.ts:1 function isFocusableCustom",
      "src/components/a.ts:2 selector SEL",
    ]);
  });
});
