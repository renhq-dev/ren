import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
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

const COMPONENT_CREATE_EFFECT_ALLOWLIST: Readonly<Record<string, number>> = {
  "src/components/composer/ComposerToolbar.tsx": 1,
  "src/components/composer/ContextMeter.tsx": 2,
  "src/components/composer/DictationBar.tsx": 1,
  "src/components/composer/LocationHostMenu.tsx": 1,
  "src/components/composer/ModelPicker.tsx": 1,
  "src/components/composer/NewThreadCanvas.tsx": 2,
  "src/components/composer/PermissionsPicker.tsx": 1,
  "src/components/composer/PromptCard.tsx": 3,
  "src/components/composer/ReasoningPicker.tsx": 1,
  "src/components/composer/SuggestionPopover.tsx": 2,
  "src/components/firstRun/HostSetupCard.tsx": 1,
  "src/components/git/FileDiff.tsx": 1,
  "src/components/git/GitView.tsx": 2,
  "src/components/git/gitNav.tsx": 3,
  "src/components/rightSidebar/ActivityRows.tsx": 1,
  "src/components/rightSidebar/PrWatchBackgroundRows.tsx": 1,
  "src/components/rightSidebar/RightSidebar.tsx": 1,
  "src/components/settings/HostSystemActions.tsx": 1,
  "src/components/settings/ModelField.tsx": 2,
  "src/components/settings/ThreadTitlesSection.tsx": 1,
  "src/components/settings/schedules/ScheduleEditor.tsx": 1,
  "src/components/setup/ServerSetup.tsx": 1,
  "src/components/sidebar/QuickSwitcher.tsx": 1,
  "src/components/sidebar/SwitcherHistory.tsx": 2,
  "src/components/sidebar/ThreadList.tsx": 1,
  "src/components/sidebar/ThreadListMenus.tsx": 1,
  "src/components/sidebar/ThreadListRow.tsx": 1,
  "src/components/sidebar/UsageUnresolvedSection.tsx": 1,
  "src/components/terminals/TerminalCanvas.tsx": 2,
  "src/components/thread/SubagentView.tsx": 1,
  "src/components/thread/ThreadActions.tsx": 1,
  "src/components/thread/ThreadPeekView.tsx": 1,
  "src/components/timeline/CodeBlock.tsx": 1,
  "src/components/timeline/FilePreviewMarkdown.tsx": 2,
  "src/components/timeline/OutOfQuotaTail.tsx": 1,
  "src/components/timeline/StepsGroup.tsx": 1,
  "src/components/timeline/TimelineSearchBar.tsx": 1,
  "src/components/timeline/VisualDialogView.tsx": 1,
  "src/components/timeline/WaitingMenu.tsx": 1,
  "src/components/topBar/ThreadTitleMenu.tsx": 1,
  "src/components/topBar/TopChrome.tsx": 1,
};

const COMPONENT_CREATE_EFFECT_MAX_FILES = 42;
const COMPONENT_CREATE_EFFECT_MAX_CALLS = 54;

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

function listDirTs(dir: string, prefix: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => /\.tsx?$/.test(entry))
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
    for (const file of listDirTs(srcDir, `packages/daemon/packages/${pkg.name}/src`)) {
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

function findStronglyConnectedComponents(
  graph: Readonly<Record<string, readonly string[]>>,
): string[][] {
  const nodes = new Set<string>(Object.keys(graph));
  for (const targets of Object.values(graph)) {
    for (const target of targets) nodes.add(target);
  }
  const sortedNodes = [...nodes].sort();
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  let nextIndex = 0;

  const visit = (node: string): void => {
    indices.set(node, nextIndex);
    lowlink.set(node, nextIndex);
    nextIndex++;
    stack.push(node);
    onStack.add(node);

    for (const target of (graph[node] ?? []).toSorted()) {
      if (!indices.has(target)) {
        visit(target);
        lowlink.set(node, Math.min(lowlink.get(node)!, lowlink.get(target)!));
      } else if (onStack.has(target)) {
        lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(target)!));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component: string[] = [];
      while (true) {
        const member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
        if (member === node) break;
      }
      sccs.push(component.sort());
    }
  };

  for (const node of sortedNodes) {
    if (!indices.has(node)) visit(node);
  }
  return sccs.sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
}

function findFolderCycles(graph: Readonly<Record<string, readonly string[]>>): string[][] {
  return findStronglyConnectedComponents(graph).filter((component) => {
    if (component.length > 1) return true;
    const [sole] = component;
    return sole !== undefined && (graph[sole]?.includes(sole) ?? false);
  });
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

function isGlobalCall(node: AstNode, target: string): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const callee = unwrapParens(node.callee);
  if (callee.type === "Identifier" && callee.name === target) return true;
  if (callee.type !== "MemberExpression" || !isNode(callee.object) || !isNode(callee.property)) {
    return false;
  }
  const obj = unwrapParens(callee.object);
  if (
    obj.type !== "Identifier" ||
    typeof obj.name !== "string" ||
    !GLOBAL_RECEIVERS.has(obj.name)
  ) {
    return false;
  }
  if (!callee.computed && callee.property.type === "Identifier") {
    return callee.property.name === target;
  }
  if (callee.computed && callee.property.type === "Literal") {
    return callee.property.value === target;
  }
  return false;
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

function isJsonObject(node: AstNode): boolean {
  const target = unwrapParens(node);
  if (target.type === "Identifier" && target.name === "JSON") return true;
  if (target.type !== "MemberExpression" || !isNode(target.object)) return false;
  const receiver = unwrapParens(target.object);
  return (
    receiver.type === "Identifier" &&
    typeof receiver.name === "string" &&
    GLOBAL_RECEIVERS.has(receiver.name) &&
    memberPropertyName(target) === "JSON"
  );
}

function isJsonParseCall(node: AstNode): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const callee = unwrapParens(node.callee);
  return (
    callee.type === "MemberExpression" &&
    isNode(callee.object) &&
    memberPropertyName(callee) === "parse" &&
    isJsonObject(callee.object)
  );
}

function findJsonParseCasts(files: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (!code.includes("JSON") || !code.includes("parse")) continue;
    const { program } = parseTsModule(file, code);
    walk(program, (node) => {
      if (
        (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") &&
        isNode(node.expression) &&
        isJsonParseCall(unwrapParens(node.expression))
      ) {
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

function findDoubleCasts(files: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (!code.includes("unknown")) continue;
    const { program } = parseTsModule(file, code);
    walk(program, (node) => {
      if (node.type !== "TSAsExpression" || !isNode(node.expression)) return;
      const inner = unwrapParens(node.expression);
      if (
        inner.type === "TSAsExpression" &&
        isNode(inner.typeAnnotation) &&
        unwrapTypeParen(inner.typeAnnotation).type === "TSUnknownKeyword"
      ) {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
      }
    });
  }
  return offenders;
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
    cargoToml: string;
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
  const cargoPkg =
    /(?:^|\r?\n)\[package\]\r?\n([\s\S]*?)(?=\r?\n\[|$)/.exec(files.cargoToml)?.[1] ?? "";
  check("src-tauri/Cargo.toml", /^version\s*=\s*"([^"]+)"/m.exec(cargoPkg)?.[1]);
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

function extractTsNativeCommandKeys(
  platformSource: string,
): { keys: string[]; unsupported: string[] } | null {
  const result = parseSync("src/lib/platform/platform.ts", platformSource, { lang: "ts" });
  if (result.errors.length > 0) return null;
  let parsed: { keys: string[]; unsupported: string[] } | null = null;
  walk(result.program as unknown as AstNode, (node) => {
    if (
      node.type !== "VariableDeclarator" ||
      !isNode(node.id) ||
      node.id.type !== "Identifier" ||
      node.id.name !== "NATIVE_COMMAND_MAP" ||
      !isNode(node.init)
    ) {
      return;
    }
    const init = unwrapExpr(node.init);
    if (init.type !== "ObjectExpression" || !Array.isArray(init.properties)) return;
    const keys: string[] = [];
    const unsupported: string[] = [];
    for (const prop of init.properties) {
      if (!isNode(prop)) {
        unsupported.push("unknown property node");
        continue;
      }
      if (prop.type !== "Property" && prop.type !== "ObjectProperty") {
        unsupported.push(`unsupported ${prop.type} entry`);
        continue;
      }
      if (!isNode(prop.key)) {
        unsupported.push("missing property key");
        continue;
      }
      if (!prop.computed && prop.key.type === "Identifier" && typeof prop.key.name === "string") {
        keys.push(prop.key.name);
      } else if (prop.key.type === "Literal" && typeof prop.key.value === "string") {
        keys.push(prop.key.value);
      } else {
        unsupported.push("unsupported computed or non-string property key");
      }
    }
    parsed = { keys, unsupported };
  });
  return parsed;
}

function extractRustShellCommands(rustNativeSource: string): {
  targets: string[];
  commands: string[];
} {
  const blockRe =
    /#\[cfg\((desktop|mobile)\)\]\s*pub\s+const\s+SHELL_COMMANDS\s*:\s*&\[\s*&str\s*\]\s*=\s*&\[([\s\S]*?)\];/g;
  const targets: string[] = [];
  const commands: string[] = [];
  for (const match of rustNativeSource.matchAll(blockRe)) {
    if (match[1]) targets.push(match[1]);
    const body = (match[2] ?? "").replace(/\/\/.*$/gm, "");
    for (const item of body.matchAll(/"([^"]+)"/g)) {
      if (item[1]) commands.push(item[1]);
    }
  }
  return { targets, commands };
}

function findNativeCommandMismatches(platformSource: string, rustNativeSource: string): string[] {
  const problems: string[] = [];
  const ts = extractTsNativeCommandKeys(platformSource);
  if (!ts || ts.keys.length === 0) {
    problems.push(
      "src/lib/platform/platform.ts: could not parse non-empty NATIVE_COMMAND_MAP keys",
    );
  }
  if (ts) {
    for (const reason of ts.unsupported) {
      problems.push(
        `src/lib/platform/platform.ts NATIVE_COMMAND_MAP: ${reason} (declare static literal command keys directly)`,
      );
    }
  }
  const rust = extractRustShellCommands(rustNativeSource);
  for (const required of ["desktop", "mobile"]) {
    if (!rust.targets.includes(required)) {
      problems.push(`src-tauri/src/native.rs: missing #[cfg(${required})] SHELL_COMMANDS block`);
    }
  }
  if (!ts || ts.keys.length === 0 || rust.commands.length === 0) return problems;

  const tsSet = new Set(ts.keys);
  const rustSet = new Set(rust.commands);
  for (const cmd of [...rustSet].sort()) {
    if (!tsSet.has(cmd)) {
      problems.push(
        `missing in src/lib/platform/platform.ts NATIVE_COMMAND_MAP (present in src-tauri/src/native.rs SHELL_COMMANDS): ${cmd}`,
      );
    }
  }
  for (const cmd of [...tsSet].sort()) {
    if (!rustSet.has(cmd)) {
      problems.push(
        `missing in src-tauri/src/native.rs SHELL_COMMANDS (present in src/lib/platform/platform.ts NATIVE_COMMAND_MAP): ${cmd}`,
      );
    }
  }
  return problems;
}

const NATIVE_BRIDGE_EVENT_RE = /^ren-native-[^\s"'`]+$/;
const NATIVE_BRIDGE_EVENT_IN_STR_RE = /(["'`])(ren-native-[^\s"'`]+)\1/g;
const TEST_ONLY_NATIVE_EVENT_PREFIX = "ren-native-test-";

function listDirMatching(dir: string, prefix: string, pattern: RegExp): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => pattern.test(entry))
    .map((entry) => `${prefix}/${entry}`)
    .sort();
}

function isRustIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function scanRustRawString(source: string, index: number): { end: number; content: string } | null {
  const prev = index > 0 ? source[index - 1] : undefined;
  if (isRustIdentChar(prev)) return null;
  let pos = index;
  if (source[pos] === "b" || source[pos] === "c") pos++;
  if (source[pos] !== "r") return null;
  pos++;
  let hashes = 0;
  while (source[pos] === "#") {
    hashes++;
    pos++;
  }
  if (source[pos] !== '"') return null;
  const contentStart = pos + 1;
  const closing = `"${"#".repeat(hashes)}`;
  const closeIdx = source.indexOf(closing, contentStart);
  if (closeIdx === -1) return { end: source.length, content: source.slice(contentStart) };
  return { end: closeIdx + closing.length, content: source.slice(contentStart, closeIdx) };
}

function scanRustQuotedString(
  source: string,
  index: number,
): { end: number; content: string } | null {
  const prev = index > 0 ? source[index - 1] : undefined;
  let pos = index;
  if (source[pos] === "b" || source[pos] === "c") {
    if (isRustIdentChar(prev)) return null;
    pos++;
  }
  if (source[pos] !== '"') return null;
  pos++;
  let content = "";
  while (pos < source.length) {
    const ch = source[pos];
    if (ch === "\\") {
      const next = source[pos + 1];
      if (next === undefined) {
        pos++;
        break;
      }
      if (next === "n") content += "\n";
      else if (next === "r") content += "\r";
      else if (next === "t") content += "\t";
      else if (next === "0") content += "\0";
      else content += next;
      pos += 2;
      continue;
    }
    if (ch === '"') return { end: pos + 1, content };
    content += ch;
    pos++;
  }
  return { end: pos, content };
}

function scanRustCharLiteral(source: string, index: number): number {
  const prev = index > 0 ? source[index - 1] : undefined;
  let pos = index;
  if (source[pos] === "b") {
    if (isRustIdentChar(prev)) return -1;
    pos++;
  }
  if (source[pos] !== "'") return -1;
  if (source[pos + 1] === "\\") {
    let cursor = pos + 2;
    if (cursor < source.length) cursor++;
    while (cursor < source.length && source[cursor] !== "'") cursor++;
    return cursor < source.length ? cursor + 1 : source.length;
  }
  if (pos + 2 < source.length && source[pos + 1] !== "'" && source[pos + 2] === "'") {
    return pos + 3;
  }
  return -1;
}

function skipRustStringOrChar(source: string, index: number): number {
  const raw = scanRustRawString(source, index);
  if (raw) return raw.end;
  const quoted = scanRustQuotedString(source, index);
  if (quoted) return quoted.end;
  return scanRustCharLiteral(source, index);
}

function skipRustAttribute(source: string, start: number): { end: number; body: string } | null {
  if (source[start] !== "#" || source[start + 1] !== "[") return null;
  let pos = start + 2;
  let depth = 1;
  while (pos < source.length && depth > 0) {
    const litEnd = skipRustStringOrChar(source, pos);
    if (litEnd > pos) {
      pos = litEnd;
      continue;
    }
    const ch = source[pos];
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    pos++;
  }
  return { end: pos, body: source.slice(start + 2, pos - 1) };
}

function stripRustCommentsAndTestBlocks(source: string): string {
  let noComments = "";
  let i = 0;
  while (i < source.length) {
    const litEnd = skipRustStringOrChar(source, i);
    if (litEnd > i) {
      noComments += source.slice(i, litEnd);
      i = litEnd;
      continue;
    }
    if (source[i] === "/" && source[i + 1] === "/") {
      noComments += " ";
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (source[i] === "/" && source[i + 1] === "*") {
      noComments += " ";
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    noComments += source[i];
    i++;
  }

  let cleaned = "";
  i = 0;
  while (i < noComments.length) {
    const litEnd = skipRustStringOrChar(noComments, i);
    if (litEnd > i) {
      cleaned += noComments.slice(i, litEnd);
      i = litEnd;
      continue;
    }
    const attr = skipRustAttribute(noComments, i);
    if (attr?.body.replace(/\s+/g, "") === "cfg(test)") {
      let pos = attr.end;
      while (pos < noComments.length) {
        while (pos < noComments.length && /\s/.test(noComments[pos] ?? "")) pos++;
        const nextAttr = skipRustAttribute(noComments, pos);
        if (!nextAttr) break;
        pos = nextAttr.end;
      }
      let braceDepth = 0;
      let seenBrace = false;
      while (pos < noComments.length) {
        const innerLitEnd = skipRustStringOrChar(noComments, pos);
        if (innerLitEnd > pos) {
          pos = innerLitEnd;
          continue;
        }
        const ch = noComments[pos];
        if (ch === "{") {
          braceDepth++;
          seenBrace = true;
          pos++;
        } else if (ch === "}") {
          braceDepth--;
          pos++;
          if (seenBrace && braceDepth === 0) break;
        } else if (ch === ";" && !seenBrace) {
          pos++;
          break;
        } else {
          pos++;
        }
      }
      cleaned += " ";
      i = pos;
      continue;
    }
    cleaned += noComments[i];
    i++;
  }
  return cleaned;
}

function extractRustStringLiterals(cleanedRust: string): string[] {
  const literals: string[] = [];
  let i = 0;
  while (i < cleanedRust.length) {
    const raw = scanRustRawString(cleanedRust, i);
    if (raw) {
      literals.push(raw.content);
      i = raw.end;
      continue;
    }
    const quoted = scanRustQuotedString(cleanedRust, i);
    if (quoted) {
      literals.push(quoted.content);
      i = quoted.end;
      continue;
    }
    const charEnd = scanRustCharLiteral(cleanedRust, i);
    if (charEnd > i) {
      i = charEnd;
      continue;
    }
    i++;
  }
  return literals;
}

function camelToKebab(name: string): string {
  return name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function normalizeRustFormatJs(template: string): string {
  return template.replace(/\{\{|\}\}|\{[a-zA-Z0-9_]*\}/g, (token) => {
    if (token === "{{") return "{";
    if (token === "}}") return "}";
    return "0";
  });
}

function parseJsAst(code: string, label: string): AstNode | null {
  const result = parseSync(label, code, { lang: "js" });
  if (result.errors.length > 0) return null;
  return result.program as unknown as AstNode;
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

function collectDatasetProps(...asts: AstNode[]): {
  all: Set<string>;
  writes: Set<string>;
  deletes: Set<string>;
  writeValues: Map<string, Set<string>>;
  compareValues: Map<string, Set<string>>;
} {
  const all = new Set<string>();
  const writes = new Set<string>();
  const deletes = new Set<string>();
  const writeValues = new Map<string, Set<string>>();
  const compareValues = new Map<string, Set<string>>();
  const addValue = (map: Map<string, Set<string>>, key: string, value: string) => {
    let set = map.get(key);
    if (!set) {
      set = new Set<string>();
      map.set(key, set);
    }
    set.add(value);
  };
  const visit = (node: AstNode) => {
    const prop = datasetPropertyName(node);
    if (prop) all.add(prop);
    if (node.type === "AssignmentExpression" && isNode(node.left) && isNode(node.right)) {
      const target = datasetPropertyName(node.left);
      if (target) {
        writes.add(target);
        const val = staticStringValue(unwrapExpr(node.right));
        if (val !== null) addValue(writeValues, target, val);
      }
    }
    if (
      node.type === "BinaryExpression" &&
      (node.operator === "===" || node.operator === "!==") &&
      isNode(node.left) &&
      isNode(node.right)
    ) {
      const leftProp = datasetPropertyName(node.left);
      const rightProp = datasetPropertyName(node.right);
      if (leftProp) {
        const val = staticStringValue(unwrapExpr(node.right));
        if (val !== null) addValue(compareValues, leftProp, val);
      } else if (rightProp) {
        const val = staticStringValue(unwrapExpr(node.left));
        if (val !== null) addValue(compareValues, rightProp, val);
      }
    }
    if (node.type === "UnaryExpression" && node.operator === "delete" && isNode(node.argument)) {
      const target = datasetPropertyName(node.argument);
      if (target) deletes.add(target);
    }
  };
  for (const ast of asts) walk(ast, visit);
  return { all, writes, deletes, writeValues, compareValues };
}

function extractRustNativeEvents(rustFiles: ReadonlyMap<string, string>): {
  events: Set<string>;
  errors: string[];
} {
  const events = new Set<string>();
  const errors: string[] = [];
  for (const [file, code] of rustFiles) {
    if (file.endsWith(".js")) {
      const ast = parseJsAst(code, file);
      if (!ast) {
        errors.push(`${file}: failed to parse JS bridge script`);
        continue;
      }
      walk(ast, (node) => {
        const value = staticStringValue(node);
        if (
          value &&
          NATIVE_BRIDGE_EVENT_RE.test(value) &&
          !value.startsWith(TEST_ONLY_NATIVE_EVENT_PREFIX)
        ) {
          events.add(value);
        }
      });
      continue;
    }
    if (!file.endsWith(".rs")) continue;
    const cleaned = stripRustCommentsAndTestBlocks(code);
    for (const literal of extractRustStringLiterals(cleaned)) {
      if (
        NATIVE_BRIDGE_EVENT_RE.test(literal) &&
        !literal.startsWith(TEST_ONLY_NATIVE_EVENT_PREFIX)
      ) {
        events.add(literal);
      }
      for (const match of literal.matchAll(NATIVE_BRIDGE_EVENT_IN_STR_RE)) {
        const name = match[2];
        if (name && !name.startsWith(TEST_ONLY_NATIVE_EVENT_PREFIX)) {
          events.add(name);
        }
      }
    }
  }
  return { events, errors };
}

function findNativeBridgeEventMismatches(
  rustFiles: ReadonlyMap<string, string>,
  shippedSrcFiles: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  const rust = extractRustNativeEvents(rustFiles);
  problems.push(...rust.errors);
  if (rust.events.size === 0) {
    problems.push("src-tauri/src/: could not find any production ren-native-* event emissions");
  }

  interface PlatformEventConst {
    file: string;
    constName: string;
    eventName: string;
    listened: boolean;
  }

  const platformConsts: PlatformEventConst[] = [];
  const constByFileAndName = new Map<string, PlatformEventConst>();
  const tsListenedEvents = new Set<string>();

  for (const [file, code] of shippedSrcFiles) {
    if (!file.startsWith("src/lib/platform/")) continue;
    let result;
    try {
      result = parseTsModule(file, code);
    } catch {
      problems.push(`${file}: failed to parse`);
      continue;
    }
    walk(result.program, (node) => {
      if (
        node.type !== "VariableDeclarator" ||
        !isNode(node.id) ||
        node.id.type !== "Identifier" ||
        typeof node.id.name !== "string" ||
        !isNode(node.init)
      ) {
        return;
      }
      const value = staticStringValue(unwrapExpr(node.init));
      if (
        !value ||
        !NATIVE_BRIDGE_EVENT_RE.test(value) ||
        value.startsWith(TEST_ONLY_NATIVE_EVENT_PREFIX)
      ) {
        return;
      }
      const entry: PlatformEventConst = {
        file,
        constName: node.id.name,
        eventName: value,
        listened: false,
      };
      platformConsts.push(entry);
      constByFileAndName.set(`${file}::${node.id.name}`, entry);
    });
  }

  for (const [file, code] of shippedSrcFiles) {
    if (!code.includes("addEventListener") && !code.includes("ren-native-")) continue;
    let result;
    try {
      result = parseTsModule(file, code);
    } catch {
      problems.push(`${file}: failed to parse`);
      continue;
    }

    const importedPlatformConsts = new Map<string, PlatformEventConst>();
    const importedPlatformNamespaces = new Map<string, string>();
    for (const item of result.module.staticImports) {
      const resolved = resolveRelative(file, item.moduleRequest.value);
      if (!resolved?.startsWith("src/lib/platform/")) continue;
      for (const entry of item.entries) {
        if (entry.isType) continue;
        if (entry.importName.kind === "NamespaceObject") {
          importedPlatformNamespaces.set(entry.localName.value, resolved);
          continue;
        }
        if (entry.importName.kind !== "Name") continue;
        const target = constByFileAndName.get(`${resolved}::${entry.importName.name}`);
        if (target) importedPlatformConsts.set(entry.localName.value, target);
      }
    }

    walk(result.program, (node) => {
      if (
        node.type === "CallExpression" &&
        isNode(node.callee) &&
        Array.isArray(node.arguments) &&
        node.arguments.length > 0 &&
        isNode(node.arguments[0])
      ) {
        const callee = unwrapChainExpr(node.callee);
        if (
          callee.type === "MemberExpression" &&
          memberPropertyName(callee) === "addEventListener"
        ) {
          const arg0 = unwrapExpr(node.arguments[0]);
          const literal = staticStringValue(arg0);
          if (
            literal &&
            NATIVE_BRIDGE_EVENT_RE.test(literal) &&
            !literal.startsWith(TEST_ONLY_NATIVE_EVENT_PREFIX)
          ) {
            tsListenedEvents.add(literal);
            if (!file.startsWith("src/lib/platform/")) {
              problems.push(
                `${file}: raw "${literal}" addEventListener literal must reference a constant from src/lib/platform/`,
              );
            }
          } else if (arg0.type === "Identifier" && typeof arg0.name === "string") {
            const bound =
              constByFileAndName.get(`${file}::${arg0.name}`) ??
              importedPlatformConsts.get(arg0.name);
            if (bound) {
              bound.listened = true;
              tsListenedEvents.add(bound.eventName);
            }
          } else if (
            arg0.type === "MemberExpression" &&
            isNode(arg0.object) &&
            unwrapExpr(arg0.object).type === "Identifier" &&
            typeof unwrapExpr(arg0.object).name === "string"
          ) {
            const nsObj = unwrapExpr(arg0.object);
            const nsFile =
              typeof nsObj.name === "string"
                ? importedPlatformNamespaces.get(nsObj.name)
                : undefined;
            const prop = memberPropertyName(arg0);
            const bound = nsFile && prop ? constByFileAndName.get(`${nsFile}::${prop}`) : undefined;
            if (bound) {
              bound.listened = true;
              tsListenedEvents.add(bound.eventName);
            }
          }
        }
      }

      if (!file.startsWith("src/lib/platform/")) {
        const literal = staticStringValue(node);
        if (
          literal &&
          NATIVE_BRIDGE_EVENT_RE.test(literal) &&
          !literal.startsWith(TEST_ONLY_NATIVE_EVENT_PREFIX)
        ) {
          problems.push(
            `${file}: hardcoded "${literal}" string must use a constant exported from src/lib/platform/`,
          );
        }
      }
    });
  }

  for (const entry of platformConsts) {
    if (!entry.listened) {
      problems.push(
        `${entry.file}: ${entry.constName} ("${entry.eventName}") has no shipped addEventListener consumer`,
      );
    }
  }

  if (tsListenedEvents.size === 0) {
    problems.push("src/lib/platform/: could not find any listened ren-native-* event constants");
  }

  for (const event of [...rust.events].sort()) {
    if (!tsListenedEvents.has(event)) {
      problems.push(`missing in src/lib/platform/ (emitted by src-tauri/src/): ${event}`);
    }
  }
  for (const event of [...tsListenedEvents].sort()) {
    if (!rust.events.has(event)) {
      problems.push(`missing in src-tauri/src/ (listened by src/lib/platform/): ${event}`);
    }
  }

  return [...new Set(problems)].sort();
}

function findNativeApiBoundMismatches(navigationRs: string, bundleManifestTs: string): string[] {
  const problems: string[] = [];
  const cleanedRust = stripRustCommentsAndTestBlocks(navigationRs);
  const rustMatches = [
    ...cleanedRust.matchAll(/\bpub\s+const\s+APP_NATIVE_API\s*:\s*u32\s*=\s*([0-9][0-9_]*)\s*;/g),
  ];
  let appNativeApi: number | null = null;
  if (rustMatches.length !== 1) {
    problems.push(
      `src-tauri/src/navigation.rs: expected exactly 1 pub const APP_NATIVE_API: u32 declaration, found ${rustMatches.length}`,
    );
  } else {
    const parsed = Number.parseInt((rustMatches[0]?.[1] ?? "").replace(/_/g, ""), 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      problems.push("src-tauri/src/navigation.rs: APP_NATIVE_API must be a positive integer");
    } else {
      appNativeApi = parsed;
    }
  }

  const tsResult = parseSync("src/lib/platform/bundleManifest.ts", bundleManifestTs, {
    lang: "ts",
  });
  let minNativeApi: number | null = null;
  if (tsResult.errors.length > 0) {
    problems.push("src/lib/platform/bundleManifest.ts: failed to parse");
  } else {
    const tsValues: number[] = [];
    walk(tsResult.program as unknown as AstNode, (node) => {
      if (
        node.type === "VariableDeclarator" &&
        isNode(node.id) &&
        node.id.type === "Identifier" &&
        node.id.name === "MIN_NATIVE_API" &&
        isNode(node.init)
      ) {
        const init = unwrapExpr(node.init);
        if (init.type === "Literal" && typeof init.value === "number") {
          tsValues.push(init.value);
        }
      }
    });
    if (tsValues.length !== 1) {
      problems.push(
        `src/lib/platform/bundleManifest.ts: expected exactly 1 numeric MIN_NATIVE_API declaration, found ${tsValues.length}`,
      );
    } else {
      const value = tsValues[0];
      if (value === undefined || !Number.isSafeInteger(value) || value < 1) {
        problems.push(
          "src/lib/platform/bundleManifest.ts: MIN_NATIVE_API must be a positive integer",
        );
      } else {
        minNativeApi = value;
      }
    }
  }

  if (appNativeApi !== null && minNativeApi !== null && appNativeApi < minNativeApi) {
    problems.push(
      `src-tauri/src/navigation.rs APP_NATIVE_API (${appNativeApi}) must be >= src/lib/platform/bundleManifest.ts MIN_NATIVE_API (${minNativeApi})`,
    );
  }
  return problems;
}

interface ShellBridgeFiles {
  libRs: string;
  navigationRs: string;
  keyboardJs: string;
  indexHtml: string;
  indexTsx: string;
  platformTs: string;
  viewportTs: string;
  surfaceTs: string;
  windowActiveTs: string;
  cssFiles: ReadonlyMap<string, string>;
}

function extractCssDataAttrs(cssFiles: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const attrs = new Map<string, Set<string>>();
  for (const [, code] of cssFiles) {
    const cleaned = code.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of cleaned.matchAll(
      /\[(data-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?\]/g,
    )) {
      const attr = match[1];
      if (!attr) continue;
      let values = attrs.get(attr);
      if (!values) {
        values = new Set<string>();
        attrs.set(attr, values);
      }
      const value = match[2] ?? match[3] ?? match[4];
      if (value !== undefined) values.add(value);
    }
  }
  return attrs;
}

function extractRustShellScriptBridge(navigationRs: string): {
  globalName: string | null;
  keys: string[];
  datasetAttrs: Set<string>;
  vibrancyScriptValues: Set<string>;
  vibrancySeedValues: Set<string>;
} {
  const cleaned = stripRustCommentsAndTestBlocks(navigationRs);
  let globalName: string | null = null;
  let keys: string[] = [];
  const datasetAttrs = new Set<string>();

  for (const literal of extractRustStringLiterals(cleaned)) {
    const normalized = normalizeRustFormatJs(literal);
    const ast = parseJsAst(normalized, "src-tauri/src/navigation.rs");
    if (!ast) continue;
    const ds = collectDatasetProps(ast);
    for (const prop of ds.all) datasetAttrs.add(`data-${camelToKebab(prop)}`);

    walk(ast, (node) => {
      if (
        node.type !== "CallExpression" ||
        !isNode(node.callee) ||
        !Array.isArray(node.arguments) ||
        node.arguments.length < 3
      ) {
        return;
      }
      const callee = unwrapExpr(node.callee);
      if (
        callee.type !== "MemberExpression" ||
        !isNode(callee.object) ||
        unwrapExpr(callee.object).type !== "Identifier" ||
        unwrapExpr(callee.object).name !== "Object" ||
        memberPropertyName(callee) !== "defineProperty"
      ) {
        return;
      }
      const target = isNode(node.arguments[0]) ? unwrapExpr(node.arguments[0]) : null;
      const propArg = isNode(node.arguments[1])
        ? staticStringValue(unwrapExpr(node.arguments[1]))
        : null;
      const descriptor = isNode(node.arguments[2]) ? unwrapExpr(node.arguments[2]) : null;
      if (
        target?.type !== "Identifier" ||
        target.name !== "window" ||
        !propArg ||
        descriptor?.type !== "ObjectExpression" ||
        !Array.isArray(descriptor.properties)
      ) {
        return;
      }
      globalName = propArg;
      const valueProp = descriptor.properties.find(
        (prop) => isNode(prop) && propertyKeyName(prop) === "value",
      );
      if (!isNode(valueProp) || !isNode(valueProp.value)) return;
      const valueExpr = unwrapExpr(valueProp.value);
      const objExpr =
        valueExpr.type === "CallExpression" &&
        Array.isArray(valueExpr.arguments) &&
        isNode(valueExpr.arguments[0])
          ? unwrapExpr(valueExpr.arguments[0])
          : valueExpr;
      if (objExpr.type !== "ObjectExpression" || !Array.isArray(objExpr.properties)) return;
      keys = objExpr.properties
        .filter((prop): prop is AstNode => isNode(prop))
        .map((prop) => propertyKeyName(prop))
        .filter((name): name is string => name !== null);
    });
  }

  const extractRustFnBody = (fnName: string): string | null => {
    const sigMatch = new RegExp(`\\bfn\\s+${fnName}\\b`).exec(cleaned);
    if (!sigMatch) return null;
    let pos = sigMatch.index + sigMatch[0].length;
    while (pos < cleaned.length) {
      const litEnd = skipRustStringOrChar(cleaned, pos);
      if (litEnd > pos) {
        pos = litEnd;
        continue;
      }
      if (cleaned[pos] === "{") break;
      pos++;
    }
    if (cleaned[pos] !== "{") return null;
    const bodyStart = pos + 1;
    let depth = 1;
    pos++;
    while (pos < cleaned.length && depth > 0) {
      const litEnd = skipRustStringOrChar(cleaned, pos);
      if (litEnd > pos) {
        pos = litEnd;
        continue;
      }
      if (cleaned[pos] === "{") depth++;
      else if (cleaned[pos] === "}") depth--;
      pos++;
    }
    return depth === 0 ? cleaned.slice(bodyStart, pos - 1) : null;
  };

  const fnVibrancyWriteValues = (fnName: string): Set<string> => {
    const values = new Set<string>();
    const body = extractRustFnBody(fnName);
    if (!body) return values;
    for (const literal of extractRustStringLiterals(body)) {
      const ast = parseJsAst(literal, `src-tauri/src/navigation.rs:${fnName}`);
      if (!ast) continue;
      for (const val of collectDatasetProps(ast).writeValues.get("vibrancy") ?? []) {
        values.add(val);
      }
    }
    return values;
  };

  const vibrancyScriptValues = fnVibrancyWriteValues("vibrancy_script");
  const vibrancySeedValues = fnVibrancyWriteValues("vibrancy_seed_script");

  return {
    globalName,
    keys,
    datasetAttrs,
    vibrancyScriptValues,
    vibrancySeedValues,
  };
}

function extractRustPlatformValues(cleanedLibRs: string): Set<string> {
  const platforms = new Set<string>();
  for (const match of cleanedLibRs.matchAll(/\bconst\s+PLATFORM\s*:\s*&str\s*=\s*([\s\S]*?);/g)) {
    const rhs = (match[1] ?? "").trim();
    if (!rhs) continue;
    if (/^(?:if|match)\b/.test(rhs)) {
      let pos = 0;
      while (pos < rhs.length) {
        const litEnd = skipRustStringOrChar(rhs, pos);
        if (litEnd > pos) {
          pos = litEnd;
          continue;
        }
        if (rhs[pos] === "{") {
          const bodyStart = pos + 1;
          let depth = 1;
          pos++;
          while (pos < rhs.length && depth > 0) {
            const innerLitEnd = skipRustStringOrChar(rhs, pos);
            if (innerLitEnd > pos) {
              pos = innerLitEnd;
              continue;
            }
            if (rhs[pos] === "{") depth++;
            else if (rhs[pos] === "}") depth--;
            pos++;
          }
          if (depth === 0) {
            for (const literal of extractRustStringLiterals(rhs.slice(bodyStart, pos - 1))) {
              platforms.add(literal);
            }
          }
          continue;
        }
        pos++;
      }
    } else {
      for (const literal of extractRustStringLiterals(rhs)) {
        platforms.add(literal);
      }
    }
  }
  return platforms;
}

function findShellBridgeTokenMismatches(files: ShellBridgeFiles): string[] {
  const problems: string[] = [];

  const rustBridge = extractRustShellScriptBridge(files.navigationRs);
  if (!rustBridge.globalName) {
    problems.push(
      "src-tauri/src/navigation.rs: could not parse window.__REN_SHELL__ defineProperty",
    );
  }
  if (rustBridge.keys.length === 0) {
    problems.push("src-tauri/src/navigation.rs: could not parse __REN_SHELL__ payload keys");
  }

  const cleanedLibRs = stripRustCommentsAndTestBlocks(files.libRs);
  const rustPlatforms = extractRustPlatformValues(cleanedLibRs);
  if (rustPlatforms.size === 0) {
    problems.push("src-tauri/src/lib.rs: could not parse PLATFORM string values");
  }

  const parseBridgeTs = (file: string, code: string): AstNode | null => {
    const result = parseSync(file, code, { lang: "ts" });
    if (!result.errors.length) return result.program as unknown as AstNode;
    problems.push(`${file}: failed to parse`);
    return null;
  };
  const platformAst = parseBridgeTs("src/lib/platform/platform.ts", files.platformTs);
  const tsShellGlobals = new Set<string>();
  const tsShellPayloadKeys = new Set<string>();
  const tsPlatforms = new Set<string>();
  if (platformAst) {
    walk(platformAst, (node) => {
      if (
        node.type !== "FunctionDeclaration" ||
        !isNode(node.id) ||
        node.id.type !== "Identifier"
      ) {
        return;
      }
      if (node.id.name === "nativeShell") {
        walk(node, (inner) => {
          if (inner.type === "MemberExpression" && isNode(inner.object)) {
            const obj = unwrapExpr(inner.object);
            if (obj.type === "Identifier" && obj.name === "window") {
              const prop = memberPropertyName(inner);
              if (prop) tsShellGlobals.add(prop);
            }
          }
        });
      } else if (node.id.name === "readNativeShell") {
        walk(node, (inner) => {
          if (inner.type === "ObjectPattern" && Array.isArray(inner.properties)) {
            for (const prop of inner.properties) {
              const key = isNode(prop) ? propertyKeyName(prop) : null;
              if (key) tsShellPayloadKeys.add(key);
            }
          }
        });
      } else if (node.id.name === "isPlatform") {
        walk(node, (inner) => {
          if (
            inner.type === "BinaryExpression" &&
            inner.operator === "===" &&
            isNode(inner.left) &&
            isNode(inner.right)
          ) {
            const val =
              staticStringValue(unwrapExpr(inner.right)) ??
              staticStringValue(unwrapExpr(inner.left));
            if (val) tsPlatforms.add(val);
          }
        });
      }
    });
  }

  if (rustBridge.globalName && !tsShellGlobals.has(rustBridge.globalName)) {
    problems.push(
      `src/lib/platform/platform.ts nativeShell(): does not read window.${rustBridge.globalName} defined in src-tauri/src/navigation.rs`,
    );
  }
  const rustKeySet = new Set(rustBridge.keys);
  for (const key of [...rustKeySet].sort()) {
    if (!tsShellPayloadKeys.has(key)) {
      problems.push(
        `src/lib/platform/platform.ts readNativeShell(): missing __REN_SHELL__ field "${key}" emitted by src-tauri/src/navigation.rs`,
      );
    }
  }
  for (const key of [...tsShellPayloadKeys].sort()) {
    if (!rustKeySet.has(key)) {
      problems.push(
        `src-tauri/src/navigation.rs shell_script: missing __REN_SHELL__ field "${key}" read by src/lib/platform/platform.ts`,
      );
    }
  }
  for (const plat of [...rustPlatforms].sort()) {
    if (!tsPlatforms.has(plat)) {
      problems.push(
        `src/lib/platform/platform.ts isPlatform(): missing platform "${plat}" from src-tauri/src/lib.rs PLATFORM`,
      );
    }
  }
  for (const plat of [...tsPlatforms].sort()) {
    if (!rustPlatforms.has(plat)) {
      problems.push(
        `src-tauri/src/lib.rs PLATFORM: missing platform "${plat}" accepted by src/lib/platform/platform.ts isPlatform()`,
      );
    }
  }

  const indexTsxParsed = parseSync("src/index.tsx", files.indexTsx, { lang: "tsx" });
  const indexTsxWritesShell =
    indexTsxParsed.errors.length === 0 &&
    collectDatasetProps(indexTsxParsed.program as unknown as AstNode).writes.has("shell");
  if (!indexTsxWritesShell) {
    problems.push("src/index.tsx: missing documentElement.dataset.shell writer for data-shell");
  }

  const cssDataAttrs = extractCssDataAttrs(files.cssFiles);
  const checkReader = (
    label: string,
    dataset: ReturnType<typeof collectDatasetProps> | null,
    prop: "shell" | "vibrancy" | "nativeKeyboard",
    allowed: ReadonlySet<string>,
    producer: string,
  ) => {
    const target = prop === "nativeKeyboard" ? "keyboard.js" : `data-${prop}`;
    const comparisons = dataset?.compareValues.get(prop);
    if (!dataset?.all.has(prop)) {
      problems.push(`${label} missing dataset.${prop} reader for ${target}`);
    } else if (!comparisons?.size) {
      problems.push(`${label} missing string comparison on dataset.${prop} for ${target}`);
    } else {
      for (const value of [...comparisons].sort()) {
        if (!allowed.has(value)) {
          const mismatch = prop === "shell" ? "is not in" : "does not match";
          problems.push(`${label} dataset.${prop} comparison "${value}" ${mismatch} ${producer}`);
        }
      }
    }
  };
  const checkCss = (attr: string, allowed: ReadonlySet<string>, source: string) => {
    const values = cssDataAttrs.get(attr);
    if (!values) {
      problems.push(`src/ CSS: no [${attr}] selector consumes ${attr}`);
    } else if (!values.size) {
      problems.push(`src/ CSS: no [${attr}] selector compares a value`);
    } else {
      for (const value of [...values].sort()) {
        if (!allowed.has(value)) {
          problems.push(`src/ CSS: [${attr}="${value}"] does not match any ${source}`);
        }
      }
    }
  };

  const platformDataset = platformAst ? collectDatasetProps(platformAst) : null;
  const platformSource = "src-tauri/src/lib.rs PLATFORM";
  checkReader(
    "src/lib/platform/platform.ts:",
    platformDataset,
    "shell",
    rustPlatforms,
    platformSource,
  );
  checkCss("data-shell", rustPlatforms, `${platformSource} value`);

  const navigationFile = "src-tauri/src/navigation.rs";
  const vibrancyValues = new Set([
    ...rustBridge.vibrancyScriptValues,
    ...rustBridge.vibrancySeedValues,
  ]);
  if (rustBridge.vibrancyScriptValues.size === 0) {
    problems.push(`${navigationFile} vibrancy_script: missing dataset.vibrancy writer`);
  }
  if (rustBridge.vibrancySeedValues.size === 0) {
    problems.push(`${navigationFile} vibrancy_seed_script: missing dataset.vibrancy writer`);
  }
  for (const val of [...rustBridge.vibrancySeedValues].sort()) {
    if (!rustBridge.vibrancyScriptValues.has(val)) {
      problems.push(
        `${navigationFile} vibrancy_seed_script: dataset.vibrancy="${val}" does not match vibrancy_script`,
      );
    }
  }
  const surfaceAst = parseBridgeTs("src/lib/surface.ts", files.surfaceTs);
  const surfaceDataset = surfaceAst ? collectDatasetProps(surfaceAst) : null;
  let surfaceObservesVibrancy = false;
  if (surfaceAst) {
    walk(surfaceAst, (node) => {
      if (
        (node.type === "Property" || node.type === "ObjectProperty") &&
        propertyKeyName(node) === "attributeFilter" &&
        isNode(node.value) &&
        node.value.type === "ArrayExpression" &&
        Array.isArray(node.value.elements)
      ) {
        for (const el of node.value.elements) {
          if (isNode(el) && staticStringValue(unwrapExpr(el)) === "data-vibrancy") {
            surfaceObservesVibrancy = true;
          }
        }
      }
    });
  }
  checkReader("src/lib/surface.ts:", surfaceDataset, "vibrancy", vibrancyValues, navigationFile);
  if (!surfaceObservesVibrancy) {
    problems.push('src/lib/surface.ts: MutationObserver attributeFilter missing "data-vibrancy"');
  }
  const bootScripts: AstNode[] = [];
  for (const match of files.indexHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const ast = parseJsAst(match[1] ?? "", "index.html");
    if (ast) bootScripts.push(ast);
  }
  const bootDataset = collectDatasetProps(...bootScripts);
  checkReader("index.html: boot script", bootDataset, "vibrancy", vibrancyValues, navigationFile);
  checkCss("data-vibrancy", vibrancyValues, `value written by ${navigationFile}`);

  const keyboardFile = "src-tauri/src/keyboard.js";
  const keyboardAst = parseJsAst(files.keyboardJs, keyboardFile);
  if (!keyboardAst) problems.push(`${keyboardFile}: failed to parse`);
  const keyboardDataset = keyboardAst ? collectDatasetProps(keyboardAst) : null;
  const keyboardValues = keyboardDataset?.writeValues.get("nativeKeyboard") ?? new Set<string>();
  if (keyboardValues.size === 0) {
    problems.push(`${keyboardFile}: missing dataset.nativeKeyboard writer`);
  }

  const viewportFile = "src/lib/platform/viewport.ts";
  const viewportAst = parseBridgeTs(viewportFile, files.viewportTs);
  const viewportDataset = viewportAst ? collectDatasetProps(viewportAst) : null;
  const flyingValues = viewportDataset?.writeValues.get("keyboardFlying") ?? new Set<string>();
  if (viewportDataset) {
    checkReader(
      `${viewportFile}:`,
      viewportDataset,
      "nativeKeyboard",
      keyboardValues,
      keyboardFile,
    );
    if (!viewportDataset.writes.has("keyboardFlying") || flyingValues.size === 0) {
      problems.push(
        `${viewportFile}: missing dataset.keyboardFlying writer for data-keyboard-flying`,
      );
    }
    if (!viewportDataset.deletes.has("keyboardFlying")) {
      problems.push(
        `${viewportFile}: missing delete dataset.keyboardFlying cleanup for data-keyboard-flying`,
      );
    }
  }
  checkCss("data-native-keyboard", keyboardValues, `value written by ${keyboardFile}`);
  checkCss("data-keyboard-flying", flyingValues, `value written by ${viewportFile}`);

  const tsConsumedDataAttrs = new Set<string>();
  if (surfaceDataset?.all.has("vibrancy")) tsConsumedDataAttrs.add("data-vibrancy");
  if (viewportDataset) {
    for (const prop of viewportDataset.all) tsConsumedDataAttrs.add(`data-${camelToKebab(prop)}`);
  }
  const waAst = parseBridgeTs("src/lib/platform/windowActive.ts", files.windowActiveTs);
  if (waAst) {
    for (const prop of collectDatasetProps(waAst).all) {
      tsConsumedDataAttrs.add(`data-${camelToKebab(prop)}`);
    }
    walk(waAst, (node) => {
      const value = staticStringValue(node);
      if (value && /^data-[a-z0-9-]+$/.test(value)) tsConsumedDataAttrs.add(value);
    });
  }

  const allRustDatasetAttrs = new Set(rustBridge.datasetAttrs);
  for (const prop of keyboardDataset?.writes ?? []) {
    allRustDatasetAttrs.add(`data-${camelToKebab(prop)}`);
  }
  for (const attr of [...allRustDatasetAttrs].sort()) {
    if (!cssDataAttrs.has(attr) && !tsConsumedDataAttrs.has(attr)) {
      problems.push(
        `Rust bridge attribute "${attr}" emitted by src-tauri/src/ has no shipped TS or CSS consumer in src/`,
      );
    }
  }

  return problems;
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
  const srcFiles = listDirTs(SRC, "src");
  const serverFiles = listDirTs(SERVER, "server");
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

    const declaredSccs = findStronglyConnectedComponents(FOLDER_IMPORTS);
    expect(
      declaredSccs.every((scc) => scc.length === 1),
      "Every SCC in FOLDER_IMPORTS must have size 1 (no folder-level cycles)",
    ).toBe(true);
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
    const actualSccs = findStronglyConnectedComponents(actualGraph);
    expect(
      actualSccs.every((scc) => scc.length === 1),
      "Every SCC in actual runtime and type imports across src/lib/* and src/components/* must have size 1",
    ).toBe(true);
    expect(
      findFolderCycles(actualGraph),
      "Break folder-level runtime or type import cycles across src/lib/* and src/components/*",
    ).toEqual([]);
    expect(
      actualGraph["lib/platform"],
      "Keep src/lib/platform/ free of all runtime and type imports from sibling folders",
    ).toEqual([]);

    expect(
      findFolderCycles({
        "lib/platform": [],
        "lib/daemon": ["lib/platform"],
        "lib/motion": ["lib/platform"],
        "lib/shell": ["lib/daemon", "lib/motion", "lib/platform"],
      }),
      "Tarjan SCC checker must pass an acyclic diamond DAG",
    ).toEqual([]);
    expect(
      findFolderCycles({
        "lib/alpha": ["lib/beta"],
        "lib/beta": ["lib/alpha", "lib/leaf"],
        "lib/leaf": [],
      }),
      "Tarjan SCC checker must detect a synthetic 2-folder cycle",
    ).toEqual([["lib/alpha", "lib/beta"]]);
    expect(
      findFolderCycles({
        "lib/root": ["lib/a"],
        "lib/a": ["lib/b"],
        "lib/b": ["lib/c"],
        "lib/c": ["lib/a", "lib/leaf"],
        "lib/leaf": [],
      }),
      "Tarjan SCC checker must detect a synthetic 3-folder cycle",
    ).toEqual([["lib/a", "lib/b", "lib/c"]]);
    expect(
      findFolderCycles({
        "lib/self": ["lib/self"],
      }),
      "Tarjan SCC checker must detect a self-loop",
    ).toEqual([["lib/self"]]);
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

  it("keeps isRecord defined only in src/lib/records.ts", () => {
    const offenders = [...sources.keys()].filter(
      (file) => file !== "src/lib/records.ts" && IS_RECORD_DEF.test(sources.get(file)!),
    );
    expect(
      offenders,
      "Use isRecord from src/lib/records.ts instead of defining a duplicate helper",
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

  it("keeps .oxlintrc.json override file lists pruned to existing, non-duplicate paths", () => {
    const config = JSON.parse(readFileSync(path.join(ROOT, ".oxlintrc.json"), "utf8")) as {
      overrides?: { files?: string[] }[];
    };
    const problems: string[] = [];
    for (const [index, override] of (config.overrides ?? []).entries()) {
      const seen = new Set<string>();
      const globPrefixes = (override.files ?? [])
        .filter((entry) => entry.endsWith("/**/*.{ts,tsx}"))
        .map((entry) => entry.slice(0, -"/**/*.{ts,tsx}".length) + "/");
      for (const entry of override.files ?? []) {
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
      "Prune missing, duplicate, or glob-covered entries from overrides in .oxlintrc.json",
    ).toEqual([]);
  });

  it("disallows solid/reactivity overrides in .oxlintrc.json", () => {
    const config = JSON.parse(readFileSync(path.join(ROOT, ".oxlintrc.json"), "utf8")) as {
      overrides?: { files?: string[]; rules?: Record<string, unknown> }[];
    };
    const reactivityOverrides = (config.overrides ?? []).filter(
      (override) => override.rules?.["solid/reactivity"] === "off",
    );
    expect(
      reactivityOverrides,
      "solid/reactivity overrides in .oxlintrc.json are ratcheted to 0 across shipped and test files",
    ).toEqual([]);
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
      findJsonParseCasts(shippedAll),
      "Assign JSON.parse(...) to `unknown` (e.g. `const parsed: unknown = JSON.parse(...)`) and narrow with `isRecord` / `readRecord` or type guards instead of casting `JSON.parse(...) as T`",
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
      findDoubleCasts(runtimeFiles),
      "Replace `as unknown as` double casts in shipped runtime code with proper typing, `readRecord`/`isRecord`, or a runtime type guard",
    ).toEqual([]);
  });

  it("keeps release version strings synced with package.json across native and Homebrew manifests", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      version: string;
    };
    const files = {
      cargoToml: readFileSync(path.join(ROOT, "src-tauri/Cargo.toml"), "utf8"),
      cargoLock: readFileSync(path.join(ROOT, "src-tauri/Cargo.lock"), "utf8"),
      projectYml: readFileSync(path.join(ROOT, "src-tauri/gen/apple/project.yml"), "utf8"),
      infoPlist: readFileSync(path.join(ROOT, "src-tauri/gen/apple/ren_iOS/Info.plist"), "utf8"),
      homebrewCask: readFileSync(path.join(ROOT, "packaging/homebrew/ren.rb"), "utf8"),
    };
    expect(
      findVersionMismatches(pkg.version, files),
      "Sync release version strings in src-tauri/Cargo.toml, src-tauri/Cargo.lock, Apple manifests, and packaging/homebrew/ren.rb with package.json",
    ).toEqual([]);
    expect(
      findVersionMismatches(pkg.version, { ...files, homebrewCask: '  version "0.0.0"\n' }),
    ).toEqual([`packaging/homebrew/ren.rb: expected ${pkg.version}, found 0.0.0`]);
  });

  it("keeps TypeScript native commands in src/lib/platform/platform.ts synced with Rust SHELL_COMMANDS", () => {
    const platformSource = readFileSync(path.join(ROOT, "src/lib/platform/platform.ts"), "utf8");
    const rustNativeSource = readFileSync(path.join(ROOT, "src-tauri/src/native.rs"), "utf8");
    expect(
      findNativeCommandMismatches(platformSource, rustNativeSource),
      "Keep NATIVE_COMMAND_MAP in src/lib/platform/platform.ts in sync with desktop + mobile SHELL_COMMANDS in src-tauri/src/native.rs (and update src-tauri/AGENTS.md ACL lists when adding commands)",
    ).toEqual([]);
  });

  it("keeps Rust-emitted ren-native-* events synced with TS listeners in src/lib/platform/", () => {
    const rustFileNames = listDirMatching(
      path.join(ROOT, "src-tauri/src"),
      "src-tauri/src",
      /\.(?:rs|js)$/,
    );
    expect(rustFileNames.length).toBeGreaterThan(0);
    const rustFiles = new Map(
      rustFileNames.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
    );
    const shippedSrcMap = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));

    expect(
      findNativeBridgeEventMismatches(rustFiles, shippedSrcMap),
      "Keep Rust-emitted ren-native-* events in src-tauri/src/ in exact set parity with listened ren-native-* constants in src/lib/platform/",
    ).toEqual([]);
  });

  it("keeps Rust APP_NATIVE_API >= TS MIN_NATIVE_API", () => {
    const navigationRs = readFileSync(path.join(ROOT, "src-tauri/src/navigation.rs"), "utf8");
    const bundleManifestTs = readFileSync(
      path.join(ROOT, "src/lib/platform/bundleManifest.ts"),
      "utf8",
    );

    expect(
      findNativeApiBoundMismatches(navigationRs, bundleManifestTs),
      "Keep APP_NATIVE_API in src-tauri/src/navigation.rs >= MIN_NATIVE_API in src/lib/platform/bundleManifest.ts",
    ).toEqual([]);
  });

  it("keeps __REN_SHELL__, data-shell, data-vibrancy, data-keyboard-flying, and native dataset bridge tokens synced", () => {
    const cssFileNames = listDirMatching(SRC, "src", /\.css$/);
    expect(cssFileNames.length).toBeGreaterThan(0);
    const cssFiles = new Map(
      cssFileNames.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
    );
    const bridgeFiles: ShellBridgeFiles = {
      libRs: readFileSync(path.join(ROOT, "src-tauri/src/lib.rs"), "utf8"),
      navigationRs: readFileSync(path.join(ROOT, "src-tauri/src/navigation.rs"), "utf8"),
      keyboardJs: readFileSync(path.join(ROOT, "src-tauri/src/keyboard.js"), "utf8"),
      indexHtml: readFileSync(path.join(ROOT, "index.html"), "utf8"),
      indexTsx: readFileSync(path.join(ROOT, "src/index.tsx"), "utf8"),
      platformTs: readFileSync(path.join(ROOT, "src/lib/platform/platform.ts"), "utf8"),
      viewportTs: readFileSync(path.join(ROOT, "src/lib/platform/viewport.ts"), "utf8"),
      surfaceTs: readFileSync(path.join(ROOT, "src/lib/surface.ts"), "utf8"),
      windowActiveTs: readFileSync(path.join(ROOT, "src/lib/platform/windowActive.ts"), "utf8"),
      cssFiles,
    };

    expect(
      findShellBridgeTokenMismatches(bridgeFiles),
      "Keep __REN_SHELL__, data-shell, data-vibrancy, data-keyboard-flying, and all Rust-written dataset.* bridge tokens synced between src-tauri/src/ and src/ consumers",
    ).toEqual([]);
    const badCss = new Map(cssFiles);
    badCss.set(
      "src/styles/tokens.css",
      `${cssFiles.get("src/styles/tokens.css")}\n:root[data-shell="linux"] {}\n`,
    );
    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        navigationRs: bridgeFiles.navigationRs
          .replace("__REN_SHELL__", "__REN_SHELL_V2__")
          .concat("\nfn extra() { \"document.documentElement.dataset.orphanFlag = '1';\"; }"),
        surfaceTs: bridgeFiles.surfaceTs.replace(
          'attributeFilter: ["data-vibrancy"]',
          'attributeFilter: ["data-vibrant"]',
        ),
        cssFiles: badCss,
      }),
    ).toEqual([
      "src/lib/platform/platform.ts nativeShell(): does not read window.__REN_SHELL_V2__ defined in src-tauri/src/navigation.rs",
      'src/ CSS: [data-shell="linux"] does not match any src-tauri/src/lib.rs PLATFORM value',
      'src/lib/surface.ts: MutationObserver attributeFilter missing "data-vibrancy"',
      'Rust bridge attribute "data-orphan-flag" emitted by src-tauri/src/ has no shipped TS or CSS consumer in src/',
    ]);

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        indexHtml: "<script>root.dataset.vibrancy === true</script>",
        cssFiles: new Map(
          [...cssFiles].map(([file, css]) => [
            file,
            css.replaceAll('[data-native-keyboard="true"]', "[data-native-keyboard]"),
          ]),
        ),
      }),
    ).toEqual([
      "index.html: boot script missing string comparison on dataset.vibrancy for data-vibrancy",
      "src/ CSS: no [data-native-keyboard] selector compares a value",
    ]);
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
  it("catches cross-language native command, bridge event, and native API bound mismatches", () => {
    const okCmdRs =
      '#[cfg(desktop)]\npub const SHELL_COMMANDS: &[&str] = &["ok_cmd"];\n#[cfg(mobile)]\npub const SHELL_COMMANDS: &[&str] = &["ok_cmd"];';
    expect(
      findNativeCommandMismatches("const NATIVE_COMMAND_MAP = { ok_cmd: 1 };", okCmdRs),
    ).toEqual([]);
    const cmdErrs = findNativeCommandMismatches(
      "const NATIVE_COMMAND_MAP = { ok_cmd: 1, ts_only: 1, ...extra, [dyn]: 1 };",
      '#[cfg(desktop)]\npub const SHELL_COMMANDS: &[&str] = &["ok_cmd", "rs_only"];\n#[cfg(mobile)]\npub const SHELL_COMMANDS: &[&str] = &["ok_cmd"];',
    );
    expect(cmdErrs).toEqual([
      "src/lib/platform/platform.ts NATIVE_COMMAND_MAP: unsupported SpreadElement entry (declare static literal command keys directly)",
      "src/lib/platform/platform.ts NATIVE_COMMAND_MAP: unsupported computed or non-string property key (declare static literal command keys directly)",
      "missing in src/lib/platform/platform.ts NATIVE_COMMAND_MAP (present in src-tauri/src/native.rs SHELL_COMMANDS): rs_only",
      "missing in src-tauri/src/native.rs SHELL_COMMANDS (present in src/lib/platform/platform.ts NATIVE_COMMAND_MAP): ts_only",
    ]);

    const rustEv = new Map([
      [
        "src-tauri/src/nav.rs",
        'pub fn a() -> &str { "ren-native-ok" }\npub fn b() -> &str { "ren-native-rust-only" }\n#[cfg(test)] mod t { const SKIP: &str = "ren-native-ignored"; }\npub fn tmp() -> &str { "ren-native-test-tmp" }',
      ],
    ]);
    const tsEv = new Map([
      [
        "src/lib/platform/synth.ts",
        'const OK = "ren-native-ok";\nconst ORPHAN = "ren-native-orphan";\nwindow.addEventListener(OK, () => {});',
      ],
      ["src/components/bad.tsx", 'window.addEventListener("ren-native-raw", () => {});'],
    ]);
    expect(findNativeBridgeEventMismatches(rustEv, tsEv)).toEqual([
      "missing in src-tauri/src/ (listened by src/lib/platform/): ren-native-raw",
      "missing in src/lib/platform/ (emitted by src-tauri/src/): ren-native-rust-only",
      'src/components/bad.tsx: hardcoded "ren-native-raw" string must use a constant exported from src/lib/platform/',
      'src/components/bad.tsx: raw "ren-native-raw" addEventListener literal must reference a constant from src/lib/platform/',
      'src/lib/platform/synth.ts: ORPHAN ("ren-native-orphan") has no shipped addEventListener consumer',
    ]);

    expect(
      findNativeApiBoundMismatches(
        "pub const APP_NATIVE_API: u32 = 3;",
        "export const MIN_NATIVE_API = 2;",
      ),
    ).toEqual([]);
    expect(
      findNativeApiBoundMismatches(
        "pub const APP_NATIVE_API: u32 = 2;",
        "export const MIN_NATIVE_API = 3;",
      ),
    ).toEqual([
      "src-tauri/src/navigation.rs APP_NATIVE_API (2) must be >= src/lib/platform/bundleManifest.ts MIN_NATIVE_API (3)",
    ]);
  });

  it("catches architecture and code-hygiene contract violations", () => {
    const fxFiles = new Map([
      [
        "src/components/feature/A.tsx",
        'import { createEffect as fx } from "solid-js";\nfx(() => {});',
      ],
      [
        "src/components/ui/Btn.tsx",
        'import { createEffect } from "solid-js";\ncreateEffect(() => {});',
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
      "src/lib/clean.ts": 'import type { Foo } from "../components/Foo";\nexport type T = Foo;',
    };
    const libBad = findLibComponentRuntimeImports(
      Object.keys(libCode),
      (f) => collectModuleSpecifiers(f, libCode[f] ?? "").runtimeImports,
      (from, spec) =>
        path.posix.normalize(path.posix.join(path.posix.dirname(from), `${spec}.tsx`)),
    );
    expect(libBad).toEqual(["src/lib/bad.ts -> src/components/Foo.tsx"]);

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
      findJsonParseCasts(
        new Map([
          ["src/bad.ts", "const x = JSON.parse(s) as Foo;"],
          ["src/ok.ts", "const x: unknown = JSON.parse(s);"],
        ]),
      ),
    ).toEqual(["src/bad.ts:1"]);
    expect(
      findDoubleCasts(
        new Map([
          ["src/bad.ts", "const x = y as unknown as Foo;"],
          ["src/ok.ts", "const x = y as Foo;"],
        ]),
      ),
    ).toEqual(["src/bad.ts:1"]);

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
