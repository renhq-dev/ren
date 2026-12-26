import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import { checkFeatureMap } from "../../../scripts/feature-map.mjs";
import { createLocalRoutes } from "../../../server/localRoutes";
import { EDGE_ROUTES, EDGE_WS_ROUTES } from "../../lib/platform/edgeContract";
import { VOICE_LIVE_PATH } from "../../lib/voice/voiceLiveProtocol";
import { childNodes, isNode, walk, type AstNode } from "../ast";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SRC = path.join(ROOT, "src");
const SERVER = path.join(ROOT, "server");
const DAEMON_PACKAGES = path.join(ROOT, "packages/daemon/packages");
const RAW_QUERY = new RegExp("\\?" + "raw\\b");
const FS_SCAN_CALL = /\b(?:readFileSync|readdirSync)\b/;
const DIRECT_LOCAL_STORAGE = /\blocalStorage\b/;
const REDUCED_MOTION_QUERY = /\(prefers-reduced-motion:\s*reduce\)/;
const IS_RECORD_DEF = /\b(?:function\s+isRecord\b|(?:const|let|var)\s+isRecord\s*=)/;
const ONLINE_LISTENER = /\baddEventListener\s*\(\s*(["'`])online\1\s*,|\bononline\s*=(?!=)/;
const ONLINE_LISTENER_OWNER = "src/lib/platform/wake.ts";
const VISIBILITY_LISTENER_OWNER = "src/lib/platform/wake.ts";
const LOCAL_STORAGE_OWNER = "src/lib/platform/browserStorage.ts";
const MATCH_MEDIA_OWNER = "src/lib/platform/media.ts";
const CLIPBOARD_OWNER = "src/lib/platform/clipboard.ts";
const SET_INTERVAL_OWNER = "src/lib/platform/clock.ts";
const EDGE_CLIENT_OWNER = "src/lib/platform/edgeClient.ts";
const EDGE_CONTRACT_OWNER = "src/lib/platform/edgeContract.ts";
const INVOKE_PLUGIN_RPC_OWNER = "src/lib/daemon/daemonRpc.ts";
const RAW_FETCH_ALLOWLIST = new Set(["src/lib/media/saveMedia.ts"]);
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

const FOLDER_IMPORTS_EXCLUDED = new Set(["components/design"]);

const FOLDER_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  "components/composer": ["components/timeline"],
  "components/firstRun": ["components/settings"],
  "components/git": ["components/timeline"],
  "components/rightSidebar": [],
  "components/settings": [],
  "components/setup": [],
  "components/sidebar": ["components/settings", "components/thread", "components/topBar"],
  "components/terminals": [],
  "components/thread": ["components/composer", "components/timeline"],
  "components/timeline": ["components/rightSidebar"],
  "components/topBar": ["components/rightSidebar", "components/terminals", "components/thread"],
  "components/ui": [],
  "components/whatsNew": [],
  "lib/composer": [
    "lib/daemon",
    "lib/harnesses",
    "lib/i18n",
    "lib/interaction",
    "lib/locations",
    "lib/media",
    "lib/motion",
    "lib/platform",
    "lib/prWatch",
    "lib/sidebar",
    "lib/timeline",
  ],
  "lib/daemon": ["lib/i18n", "lib/platform"],
  "lib/git": ["lib/daemon", "lib/i18n", "lib/locations", "lib/platform"],
  "lib/harnesses": ["lib/daemon", "lib/i18n", "lib/platform"],
  "lib/i18n": ["lib/platform"],
  "lib/interaction": ["lib/i18n", "lib/motion", "lib/platform"],
  "lib/locations": ["lib/daemon", "lib/i18n", "lib/interaction"],
  "lib/media": [
    "lib/daemon",
    "lib/i18n",
    "lib/interaction",
    "lib/motion",
    "lib/platform",
    "lib/timeline",
  ],
  "lib/motion": ["lib/platform"],
  "lib/platform": [],
  "lib/prWatch": ["lib/daemon", "lib/i18n"],
  "lib/settings": [
    "lib/composer",
    "lib/daemon",
    "lib/harnesses",
    "lib/i18n",
    "lib/interaction",
    "lib/locations",
    "lib/platform",
    "lib/sidebar",
    "lib/threads",
    "lib/timeline",
  ],
  "lib/shell": [
    "lib/composer",
    "lib/daemon",
    "lib/harnesses",
    "lib/i18n",
    "lib/interaction",
    "lib/locations",
    "lib/media",
    "lib/motion",
    "lib/platform",
    "lib/settings",
    "lib/sidebar",
    "lib/terminals",
    "lib/threads",
    "lib/timeline",
    "lib/usage",
    "lib/visuals",
  ],
  "lib/sidebar": [
    "lib/daemon",
    "lib/i18n",
    "lib/interaction",
    "lib/motion",
    "lib/platform",
    "lib/usage",
  ],
  "lib/terminals": ["lib/daemon", "lib/i18n", "lib/interaction", "lib/locations", "lib/platform"],
  "lib/threads": [
    "lib/composer",
    "lib/daemon",
    "lib/git",
    "lib/harnesses",
    "lib/i18n",
    "lib/interaction",
    "lib/locations",
    "lib/motion",
    "lib/platform",
    "lib/prWatch",
    "lib/sidebar",
    "lib/terminals",
    "lib/timeline",
  ],
  "lib/timeline": [
    "lib/daemon",
    "lib/git",
    "lib/harnesses",
    "lib/i18n",
    "lib/motion",
    "lib/platform",
    "lib/prWatch",
  ],
  "lib/usage": ["lib/daemon", "lib/harnesses", "lib/i18n", "lib/platform", "lib/timeline"],
  "lib/visuals": ["lib/daemon", "lib/i18n", "lib/platform", "lib/timeline"],
  "lib/voice": ["lib/composer", "lib/daemon", "lib/i18n", "lib/platform"],
};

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

const LIB_COMPONENT_RUNTIME_ALLOWLIST = new Set<string>();

const TOP_LEVEL_LIB_ALLOWLIST = new Set(["src/lib/memoryTrim.ts"]);

const REDUCED_MOTION_ALLOWLIST = new Set(["src/lib/platform/media.ts"]);

const RAW_IS_COMPOSING_OWNER = "src/lib/interaction/ime.ts";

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

const RUNTIME_REEXPORT_ALLOWLIST = new Set<string>();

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
  "src/components/git/GitDialog.tsx": 1,
  "src/components/git/GitView.tsx": 2,
  "src/components/git/gitNav.tsx": 3,
  "src/components/rightSidebar/ActivityRows.tsx": 1,
  "src/components/rightSidebar/PrWatchBackgroundRows.tsx": 1,
  "src/components/rightSidebar/RightSidebar.tsx": 1,
  "src/components/settings/HostSystemActions.tsx": 1,
  "src/components/settings/ModelField.tsx": 2,
  "src/components/settings/ThreadTitlesSection.tsx": 1,
  "src/components/settings/schedules/ScheduleEditor.tsx": 1,
  "src/components/settings/schedules/SchedulesSettings.tsx": 1,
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
  "src/components/thread/ThreadPeekDialog.tsx": 1,
  "src/components/thread/ThreadPeekView.tsx": 1,
  "src/components/timeline/CodeBlock.tsx": 1,
  "src/components/timeline/FilePreviewMarkdown.tsx": 2,
  "src/components/timeline/OutOfQuotaTail.tsx": 1,
  "src/components/timeline/StepsGroup.tsx": 1,
  "src/components/timeline/TimelineSearchBar.tsx": 1,
  "src/components/timeline/VisualDialog.tsx": 1,
  "src/components/timeline/WaitingMenu.tsx": 1,
  "src/components/topBar/ThreadTitleMenu.tsx": 1,
  "src/components/topBar/TopChrome.tsx": 1,
};

const COMPONENT_CREATE_EFFECT_MAX_FILES = 44;
const COMPONENT_CREATE_EFFECT_MAX_CALLS = 56;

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
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);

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
    walk(result.program as unknown as AstNode, (node) => {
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

function parseModule(file: string, code: string) {
  const lang = file.endsWith(".tsx")
    ? "tsx"
    : file.endsWith(".jsx")
      ? "jsx"
      : /\.[cm]?js$/.test(file)
        ? "js"
        : "ts";
  const result = parseSync(file, code, { lang });
  if (result.errors.length > 0) throw new Error(`${file} does not parse`);
  return result.module;
}

function collectModuleSpecifiers(file: string, code: string) {
  const mod = parseModule(file, code);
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
  for (const item of mod.dynamicImports) {
    const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
    const quoteMatch = /^["']([^"']+)["']$/.exec(raw);
    const templateSpec =
      !quoteMatch && raw.startsWith("`") && raw.endsWith("`") && !raw.includes("${")
        ? raw.slice(1, -1)
        : undefined;
    const spec = quoteMatch?.[1] ?? templateSpec;
    if (spec !== undefined) {
      allImports.push(spec);
      runtimeImports.push(spec);
    }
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

function findDirectLocalStorageUsages(
  files: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string> = new Set([LOCAL_STORAGE_OWNER]),
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (allowlist.has(file)) continue;
    if (DIRECT_LOCAL_STORAGE.test(code)) offenders.push(file);
  }
  return offenders.sort();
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
  allowlist: ReadonlySet<string> = LIB_COMPONENT_RUNTIME_ALLOWLIST,
): { offenders: string[]; stale: string[] } {
  const runtimeComponentImporters = new Set<string>();
  const offenders: string[] = [];
  for (const file of files) {
    if (!file.startsWith("src/lib/")) continue;
    for (const spec of getRuntimeImports(file)) {
      const target = resolve(file, spec);
      if (!target?.startsWith("src/components/")) continue;
      runtimeComponentImporters.add(file);
      if (!allowlist.has(file)) offenders.push(`${file} -> ${target}`);
    }
  }
  const stale = [...allowlist].filter((file) => !runtimeComponentImporters.has(file)).sort();
  return { offenders: offenders.sort(), stale };
}

function findDisallowedReExportBarrels(
  files: readonly string[],
  getSpecifiers: (file: string) => ReturnType<typeof collectModuleSpecifiers>,
  allowlist: ReadonlySet<string> = RUNTIME_REEXPORT_ALLOWLIST,
): { wildcards: string[]; offenders: string[]; stale: string[] } {
  const wildcards: string[] = [];
  const offenders: string[] = [];
  const withRuntimeReExports = new Set<string>();
  for (const file of files) {
    if (file === "src/env.d.ts") continue;
    const info = getSpecifiers(file);
    for (const spec of info.wildcardReExports) {
      wildcards.push(`${file}: export * from ${spec}`);
    }
    if (info.runtimeReExports.length > 0) {
      withRuntimeReExports.add(file);
      if (!allowlist.has(file)) {
        for (const spec of new Set([...info.wildcardReExports, ...info.runtimeReExports])) {
          offenders.push(`${file}: re-exports from ${spec}`);
        }
      }
    }
  }
  const stale = [...allowlist].filter((file) => !withRuntimeReExports.has(file)).sort();
  return { wildcards: wildcards.sort(), offenders: offenders.sort(), stale };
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
    if (allowlist.has(file)) continue;
    if (!code.includes("visibilitychange")) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walk(result.program as unknown as AstNode, (node) => {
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

function findRawMatchMediaUsages(
  files: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string> = new Set(),
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (allowlist.has(file)) continue;
    if (!code.includes("matchMedia")) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walkWithAncestors(result.program as unknown as AstNode, (node, ancestors) => {
      if (isInsideTsType(node, ancestors)) return;
      if (node.type === "Identifier" && node.name === "matchMedia") {
        if (!isNonReferenceIdentifier(node, ancestors)) {
          offenders.push(`${file}:${lineAt(code, node.start)}`);
        }
        return;
      }
      if (node.type === "MemberExpression" && memberPropertyName(node) === "matchMedia") {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
        return;
      }
      if (node.type === "ObjectPattern" && Array.isArray(node.properties)) {
        for (const prop of node.properties) {
          if (
            isNode(prop) &&
            (prop.type === "Property" || prop.type === "ObjectProperty") &&
            propertyKeyName(prop) === "matchMedia"
          ) {
            offenders.push(`${file}:${lineAt(code, prop.start)}`);
          }
        }
      }
    });
  }
  return offenders;
}

function isNavigatorExpr(node: AstNode): boolean {
  const expr = unwrapExpr(node);
  if (expr.type === "Identifier" && expr.name === "navigator") return true;
  if (
    expr.type === "MemberExpression" &&
    isNode(expr.object) &&
    isGlobalReceiverExpr(expr.object) &&
    memberPropertyName(expr) === "navigator"
  ) {
    return true;
  }
  return false;
}

function findRawNavigatorClipboardUsages(files: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (!code.includes("clipboard")) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walkWithAncestors(result.program as unknown as AstNode, (node, ancestors) => {
      if (isInsideTsType(node, ancestors)) return;
      if (
        node.type === "MemberExpression" &&
        isNode(node.object) &&
        memberPropertyName(node) === "clipboard" &&
        isNavigatorExpr(node.object)
      ) {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
        return;
      }
      if (node.type === "ObjectPattern" && Array.isArray(node.properties)) {
        const parent = ancestors.at(-1);
        const rhs =
          parent?.type === "VariableDeclarator" && parent.id === node && isNode(parent.init)
            ? parent.init
            : (parent?.type === "AssignmentExpression" || parent?.type === "AssignmentPattern") &&
                parent.left === node &&
                isNode(parent.right)
              ? parent.right
              : null;
        if (!rhs || !isNavigatorExpr(rhs)) return;
        for (const prop of node.properties) {
          if (
            isNode(prop) &&
            (prop.type === "Property" || prop.type === "ObjectProperty") &&
            propertyKeyName(prop) === "clipboard"
          ) {
            offenders.push(`${file}:${lineAt(code, prop.start)}`);
          }
        }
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
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    const starts: number[] = [];
    const discarded: number[] = [];
    let cancels = 0;
    walkWithAncestors(result.program as unknown as AstNode, (node, ancestors) => {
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

const lineAt = (code: string, index: number) => code.slice(0, index).split("\n").length;

function unwrapParen(node: AstNode): AstNode {
  let current = node;
  while (current.type === "ParenthesizedExpression" && isNode(current.expression)) {
    current = current.expression;
  }
  return current;
}

function isGlobalCall(node: AstNode, target: string): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const callee = unwrapParen(node.callee);
  if (callee.type === "Identifier" && callee.name === target) return true;
  if (callee.type !== "MemberExpression" || !isNode(callee.object) || !isNode(callee.property)) {
    return false;
  }
  const obj = unwrapParen(callee.object);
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

function isInsideTsType(node: AstNode, ancestors: readonly AstNode[]): boolean {
  for (let i = 0; i < ancestors.length; i++) {
    const anc = ancestors[i];
    if (!anc?.type.startsWith("TS")) continue;
    const child = ancestors[i + 1] ?? node;
    if (TS_RUNTIME_EXPRESSION_PARENTS.has(anc.type) && anc.expression === child) {
      continue;
    }
    return true;
  }
  return false;
}

function isInsideObjectPattern(ancestors: readonly AstNode[]): boolean {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (!anc) continue;
    if (anc.type === "ObjectPattern") return true;
    if (anc.type !== "Property" && anc.type !== "ObjectProperty") return false;
  }
  return false;
}

function isNonReferenceIdentifier(node: AstNode, ancestors: readonly AstNode[]): boolean {
  const parent = ancestors.at(-1);
  if (!parent) return false;
  if (parent.type === "MemberExpression") {
    return !parent.computed && parent.property === node;
  }
  if (parent.type === "VariableDeclarator") return parent.id === node;
  if (
    parent.type === "FunctionDeclaration" ||
    parent.type === "FunctionExpression" ||
    parent.type === "ArrowFunctionExpression"
  ) {
    return parent.id === node || (Array.isArray(parent.params) && parent.params.includes(node));
  }
  if (parent.type === "AssignmentPattern") return parent.left === node;
  if (parent.type === "RestElement") return parent.argument === node;
  if (
    parent.type === "ImportSpecifier" ||
    parent.type === "ImportDefaultSpecifier" ||
    parent.type === "ImportNamespaceSpecifier"
  ) {
    return true;
  }
  if (parent.type === "Property" || parent.type === "ObjectProperty") {
    if (!parent.computed && parent.key === node) return true;
    if (parent.value === node && isInsideObjectPattern(ancestors)) return true;
  }
  if (parent.type === "PropertyDefinition" || parent.type === "MethodDefinition") {
    return !parent.computed && parent.key === node;
  }
  if (
    parent.type === "LabeledStatement" ||
    parent.type === "BreakStatement" ||
    parent.type === "ContinueStatement"
  ) {
    return parent.label === node;
  }
  if (parent.type === "CatchClause") return parent.param === node;
  if (parent.type === "ClassDeclaration" || parent.type === "ClassExpression") {
    return parent.id === node;
  }
  if (parent.type === "ObjectPattern" || parent.type === "ArrayPattern") return true;
  return false;
}

function isGlobalReceiverExpr(node: AstNode): boolean {
  const expr = unwrapExpr(node);
  return (
    expr.type === "Identifier" && typeof expr.name === "string" && GLOBAL_RECEIVERS.has(expr.name)
  );
}

function staticStringValue(node: AstNode): string | null {
  const expr = unwrapExpr(node);
  if (expr.type === "Literal" && typeof expr.value === "string") return expr.value;
  if (
    expr.type === "TemplateLiteral" &&
    Array.isArray(expr.expressions) &&
    expr.expressions.length === 0 &&
    Array.isArray(expr.quasis) &&
    expr.quasis.length === 1
  ) {
    const quasi = expr.quasis[0];
    if (isNode(quasi) && quasi.value && typeof quasi.value === "object") {
      const val = quasi.value as { cooked?: unknown; raw?: unknown };
      if (typeof val.cooked === "string") return val.cooked;
      if (typeof val.raw === "string") return val.raw;
    }
  }
  return null;
}

function findRawFetchUsages(
  files: ReadonlyMap<string, string>,
  allowlist: ReadonlySet<string> = new Set(),
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (allowlist.has(file)) continue;
    if (!code.includes("fetch")) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walkWithAncestors(result.program as unknown as AstNode, (node, ancestors) => {
      if (isInsideTsType(node, ancestors)) return;
      if (node.type === "Identifier" && node.name === "fetch") {
        if (!isNonReferenceIdentifier(node, ancestors)) {
          offenders.push(`${file}:${lineAt(code, node.start)}`);
        }
        return;
      }
      if (
        node.type === "MemberExpression" &&
        isNode(node.object) &&
        isGlobalReceiverExpr(node.object) &&
        memberPropertyName(node) === "fetch"
      ) {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
        return;
      }
      if (node.type === "ObjectPattern" && Array.isArray(node.properties)) {
        const parent = ancestors.at(-1);
        const rhs =
          parent?.type === "VariableDeclarator" && parent.id === node && isNode(parent.init)
            ? parent.init
            : (parent?.type === "AssignmentExpression" || parent?.type === "AssignmentPattern") &&
                parent.left === node &&
                isNode(parent.right)
              ? parent.right
              : null;
        if (!rhs || !isGlobalReceiverExpr(rhs)) return;
        for (const prop of node.properties) {
          if (
            isNode(prop) &&
            (prop.type === "Property" || prop.type === "ObjectProperty") &&
            propertyKeyName(prop) === "fetch"
          ) {
            offenders.push(`${file}:${lineAt(code, prop.start)}`);
          }
        }
      }
    });
  }
  return offenders;
}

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
    if (allowlist.has(file)) continue;
    if (!/api|local-/i.test(code)) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walkWithAncestors(result.program as unknown as AstNode, (node, ancestors) => {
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

function propertyKeyName(prop: AstNode): string | null {
  if (!isNode(prop.key)) return null;
  if (!prop.computed && prop.key.type === "Identifier" && typeof prop.key.name === "string") {
    return prop.key.name;
  }
  return staticStringValue(prop.key);
}

function findDirectInvokePluginRpc(files: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (!code.includes("invokePluginRpc")) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walkWithAncestors(result.program as unknown as AstNode, (node, ancestors) => {
      if (isInsideTsType(node, ancestors)) return;
      if (node.type === "MemberExpression" && memberPropertyName(node) === "invokePluginRpc") {
        offenders.push(`${file}:${lineAt(code, node.start)}`);
        return;
      }
      if (node.type === "ObjectPattern" && Array.isArray(node.properties)) {
        for (const prop of node.properties) {
          if (
            isNode(prop) &&
            (prop.type === "Property" || prop.type === "ObjectProperty") &&
            propertyKeyName(prop) === "invokePluginRpc"
          ) {
            offenders.push(`${file}:${lineAt(code, prop.start)}`);
          }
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

function findGlobalCalls(
  files: ReadonlyMap<string, string>,
  target: string,
  allowlist: ReadonlySet<string> = new Set(),
): string[] {
  const offenders: string[] = [];
  for (const [file, code] of files) {
    if (allowlist.has(file)) continue;
    if (!code.includes(target)) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walk(result.program as unknown as AstNode, (node) => {
      if (isGlobalCall(node, target)) offenders.push(`${file}:${lineAt(code, node.start)}`);
    });
  }
  return offenders;
}

function memberPropertyName(node: AstNode): string | null {
  if (node.type !== "MemberExpression" || !isNode(node.property)) return null;
  if (
    !node.computed &&
    node.property.type === "Identifier" &&
    typeof node.property.name === "string"
  ) {
    return node.property.name;
  }
  if (node.computed) {
    return staticStringValue(node.property);
  }
  return null;
}

function isJsonObject(node: AstNode): boolean {
  const target = unwrapParen(node);
  if (target.type === "Identifier" && target.name === "JSON") return true;
  if (target.type !== "MemberExpression" || !isNode(target.object)) return false;
  const receiver = unwrapParen(target.object);
  return (
    receiver.type === "Identifier" &&
    typeof receiver.name === "string" &&
    GLOBAL_RECEIVERS.has(receiver.name) &&
    memberPropertyName(target) === "JSON"
  );
}

function isJsonParseCall(node: AstNode): boolean {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return false;
  const callee = unwrapParen(node.callee);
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
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walk(result.program as unknown as AstNode, (node) => {
      if (
        (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") &&
        isNode(node.expression) &&
        isJsonParseCall(unwrapParen(node.expression))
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

function findDoubleCasts(
  files: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, number>> = {},
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const counts = new Map<string, number>();
  for (const [file, code] of files) {
    if (!code.includes("unknown")) continue;
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    let fileCount = 0;
    const limit = allowlist[file] ?? 0;
    walk(result.program as unknown as AstNode, (node) => {
      if (node.type !== "TSAsExpression" || !isNode(node.expression)) return;
      const inner = unwrapParen(node.expression);
      if (
        inner.type === "TSAsExpression" &&
        isNode(inner.typeAnnotation) &&
        unwrapTypeParen(inner.typeAnnotation).type === "TSUnknownKeyword"
      ) {
        fileCount++;
        if (fileCount > limit) offenders.push(`${file}:${lineAt(code, node.start)}`);
      }
    });
    if (fileCount > 0) counts.set(file, fileCount);
  }
  const stale = Object.entries(allowlist)
    .filter(([file, expected]) => (counts.get(file) ?? 0) !== expected)
    .map(([file, expected]) => `${file}: listed ${expected}, found ${counts.get(file) ?? 0}`);
  return { offenders, stale };
}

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
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    const spec = allowlist[file];
    let allowedCount = 0;
    walkWithAncestors(result.program as unknown as AstNode, (node, ancestors) => {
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
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) throw new Error(`${file} does not parse`);
    walk(result.program as unknown as AstNode, (node) => {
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

function findRuntimeReExports(file: string, code: string): string[] {
  const { runtimeReExports, wildcardReExports } = collectModuleSpecifiers(file, code);
  return [...new Set([...wildcardReExports, ...runtimeReExports])].map(
    (spec) => `${file}: re-exports from ${spec}`,
  );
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

function unwrapExpr(node: AstNode): AstNode {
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

function collectDatasetProps(ast: AstNode): {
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
  walk(ast, (node) => {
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
  });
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
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) {
      problems.push(`${file}: failed to parse`);
      continue;
    }
    walk(result.program as unknown as AstNode, (node) => {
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
    const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
    if (result.errors.length > 0) {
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

    walk(result.program as unknown as AstNode, (node) => {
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

  const platformParsed = parseSync("src/lib/platform/platform.ts", files.platformTs, {
    lang: "ts",
  });
  const tsShellGlobals = new Set<string>();
  const tsShellPayloadKeys = new Set<string>();
  const tsPlatforms = new Set<string>();
  const tsPlatformDatasetProps = new Set<string>();
  const tsPlatformShellComparisons = new Set<string>();
  if (platformParsed.errors.length > 0) {
    problems.push("src/lib/platform/platform.ts: failed to parse");
  } else {
    const program = platformParsed.program as unknown as AstNode;
    for (const prop of collectDatasetProps(program).all) tsPlatformDatasetProps.add(prop);
    walk(program, (node) => {
      if (
        node.type === "BinaryExpression" &&
        (node.operator === "===" || node.operator === "!==") &&
        isNode(node.left) &&
        isNode(node.right)
      ) {
        if (datasetPropertyName(node.left) === "shell") {
          const val = staticStringValue(unwrapExpr(node.right));
          if (val) tsPlatformShellComparisons.add(val);
        } else if (datasetPropertyName(node.right) === "shell") {
          const val = staticStringValue(unwrapExpr(node.left));
          if (val) tsPlatformShellComparisons.add(val);
        }
      }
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
  if (!tsPlatformDatasetProps.has("shell")) {
    problems.push("src/lib/platform/platform.ts: missing dataset.shell reader for data-shell");
  } else if (tsPlatformShellComparisons.size === 0) {
    problems.push(
      "src/lib/platform/platform.ts: missing string comparison on dataset.shell for data-shell",
    );
  }
  for (const plat of [...tsPlatformShellComparisons].sort()) {
    if (!rustPlatforms.has(plat)) {
      problems.push(
        `src/lib/platform/platform.ts: dataset.shell comparison "${plat}" is not in src-tauri/src/lib.rs PLATFORM`,
      );
    }
  }

  const cssDataAttrs = extractCssDataAttrs(files.cssFiles);
  const cssShellValues = cssDataAttrs.get("data-shell");
  if (!cssShellValues) {
    problems.push("src/ CSS: no [data-shell] selector consumes data-shell");
  } else {
    for (const val of [...cssShellValues].sort()) {
      if (!rustPlatforms.has(val)) {
        problems.push(
          `src/ CSS: [data-shell="${val}"] does not match any src-tauri/src/lib.rs PLATFORM value`,
        );
      }
    }
  }

  const rustVibrancyValues = new Set([
    ...rustBridge.vibrancyScriptValues,
    ...rustBridge.vibrancySeedValues,
  ]);
  if (rustBridge.vibrancyScriptValues.size === 0) {
    problems.push("src-tauri/src/navigation.rs vibrancy_script: missing dataset.vibrancy writer");
  }
  if (rustBridge.vibrancySeedValues.size === 0) {
    problems.push(
      "src-tauri/src/navigation.rs vibrancy_seed_script: missing dataset.vibrancy writer",
    );
  }
  for (const val of [...rustBridge.vibrancySeedValues].sort()) {
    if (!rustBridge.vibrancyScriptValues.has(val)) {
      problems.push(
        `src-tauri/src/navigation.rs vibrancy_seed_script: dataset.vibrancy="${val}" does not match vibrancy_script`,
      );
    }
  }
  const surfaceParsed = parseSync("src/lib/surface.ts", files.surfaceTs, { lang: "ts" });
  let surfaceReadsVibrancy = false;
  let surfaceObservesVibrancy = false;
  const surfaceVibrancyCompareValues = new Set<string>();
  if (surfaceParsed.errors.length > 0) {
    problems.push("src/lib/surface.ts: failed to parse");
  } else {
    const surfaceAst = surfaceParsed.program as unknown as AstNode;
    const surfaceDataset = collectDatasetProps(surfaceAst);
    surfaceReadsVibrancy = surfaceDataset.all.has("vibrancy");
    for (const val of surfaceDataset.compareValues.get("vibrancy") ?? []) {
      surfaceVibrancyCompareValues.add(val);
    }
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
  if (!surfaceReadsVibrancy) {
    problems.push("src/lib/surface.ts: missing dataset.vibrancy reader for data-vibrancy");
  } else if (surfaceVibrancyCompareValues.size === 0) {
    problems.push(
      "src/lib/surface.ts: missing string comparison on dataset.vibrancy for data-vibrancy",
    );
  }
  for (const val of [...surfaceVibrancyCompareValues].sort()) {
    if (!rustVibrancyValues.has(val)) {
      problems.push(
        `src/lib/surface.ts: dataset.vibrancy comparison "${val}" does not match src-tauri/src/navigation.rs`,
      );
    }
  }
  if (!surfaceObservesVibrancy) {
    problems.push('src/lib/surface.ts: MutationObserver attributeFilter missing "data-vibrancy"');
  }
  const indexHtmlScripts = [...files.indexHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  let indexHtmlReadsVibrancy = false;
  const indexHtmlVibrancyCompareValues = new Set<string>();
  for (const match of indexHtmlScripts) {
    const ast = parseJsAst(match[1] ?? "", "index.html");
    if (!ast) continue;
    const ds = collectDatasetProps(ast);
    if (ds.all.has("vibrancy")) indexHtmlReadsVibrancy = true;
    for (const val of ds.compareValues.get("vibrancy") ?? []) {
      indexHtmlVibrancyCompareValues.add(val);
    }
  }
  if (!indexHtmlReadsVibrancy) {
    problems.push("index.html: boot script missing dataset.vibrancy reader for data-vibrancy");
  } else if (indexHtmlVibrancyCompareValues.size === 0) {
    problems.push(
      "index.html: boot script missing string comparison on dataset.vibrancy for data-vibrancy",
    );
  }
  for (const val of [...indexHtmlVibrancyCompareValues].sort()) {
    if (!rustVibrancyValues.has(val)) {
      problems.push(
        `index.html: boot script dataset.vibrancy comparison "${val}" does not match src-tauri/src/navigation.rs`,
      );
    }
  }
  const cssVibrancyValues = cssDataAttrs.get("data-vibrancy");
  if (!cssVibrancyValues) {
    problems.push("src/ CSS: no [data-vibrancy] selector consumes data-vibrancy");
  } else {
    for (const val of [...cssVibrancyValues].sort()) {
      if (!rustVibrancyValues.has(val)) {
        problems.push(
          `src/ CSS: [data-vibrancy="${val}"] does not match any value written by src-tauri/src/navigation.rs`,
        );
      }
    }
  }

  const keyboardAst = parseJsAst(files.keyboardJs, "src-tauri/src/keyboard.js");
  const rustKeyboardAttrs = new Set<string>();
  const rustNativeKeyboardValues = new Set<string>();
  if (!keyboardAst) {
    problems.push("src-tauri/src/keyboard.js: failed to parse");
  } else {
    const keyboardDataset = collectDatasetProps(keyboardAst);
    for (const prop of keyboardDataset.writes) {
      rustKeyboardAttrs.add(`data-${camelToKebab(prop)}`);
    }
    for (const val of keyboardDataset.writeValues.get("nativeKeyboard") ?? []) {
      rustNativeKeyboardValues.add(val);
    }
  }
  if (rustNativeKeyboardValues.size === 0) {
    problems.push("src-tauri/src/keyboard.js: missing dataset.nativeKeyboard writer");
  }

  const viewportParsed = parseSync("src/lib/platform/viewport.ts", files.viewportTs, {
    lang: "ts",
  });
  const viewportDataset =
    viewportParsed.errors.length === 0
      ? collectDatasetProps(viewportParsed.program as unknown as AstNode)
      : null;
  const viewportKeyboardFlyingValues = new Set<string>();
  if (!viewportDataset) {
    problems.push("src/lib/platform/viewport.ts: failed to parse");
  } else {
    const viewportNativeKeyboardComparisons =
      viewportDataset.compareValues.get("nativeKeyboard") ?? new Set<string>();
    if (!viewportDataset.all.has("nativeKeyboard")) {
      problems.push(
        "src/lib/platform/viewport.ts: missing dataset.nativeKeyboard reader for keyboard.js",
      );
    } else if (viewportNativeKeyboardComparisons.size === 0) {
      problems.push(
        "src/lib/platform/viewport.ts: missing string comparison on dataset.nativeKeyboard for keyboard.js",
      );
    }
    for (const val of [...viewportNativeKeyboardComparisons].sort()) {
      if (!rustNativeKeyboardValues.has(val)) {
        problems.push(
          `src/lib/platform/viewport.ts: dataset.nativeKeyboard comparison "${val}" does not match src-tauri/src/keyboard.js`,
        );
      }
    }
    for (const val of viewportDataset.writeValues.get("keyboardFlying") ?? []) {
      viewportKeyboardFlyingValues.add(val);
    }
    if (!viewportDataset.writes.has("keyboardFlying") || viewportKeyboardFlyingValues.size === 0) {
      problems.push(
        "src/lib/platform/viewport.ts: missing dataset.keyboardFlying writer for data-keyboard-flying",
      );
    }
    if (!viewportDataset.deletes.has("keyboardFlying")) {
      problems.push(
        "src/lib/platform/viewport.ts: missing delete dataset.keyboardFlying cleanup for data-keyboard-flying",
      );
    }
  }
  const cssNativeKeyboardValues = cssDataAttrs.get("data-native-keyboard");
  if (!cssNativeKeyboardValues) {
    problems.push("src/ CSS: no [data-native-keyboard] selector consumes data-native-keyboard");
  } else {
    for (const val of [...cssNativeKeyboardValues].sort()) {
      if (!rustNativeKeyboardValues.has(val)) {
        problems.push(
          `src/ CSS: [data-native-keyboard="${val}"] does not match any value written by src-tauri/src/keyboard.js`,
        );
      }
    }
  }
  const cssKeyboardFlyingValues = cssDataAttrs.get("data-keyboard-flying");
  if (!cssKeyboardFlyingValues) {
    problems.push("src/ CSS: no [data-keyboard-flying] selector consumes data-keyboard-flying");
  } else {
    for (const val of [...cssKeyboardFlyingValues].sort()) {
      if (!viewportKeyboardFlyingValues.has(val)) {
        problems.push(
          `src/ CSS: [data-keyboard-flying="${val}"] does not match any value written by src/lib/platform/viewport.ts`,
        );
      }
    }
  }

  const tsConsumedDataAttrs = new Set<string>();
  if (surfaceReadsVibrancy) tsConsumedDataAttrs.add("data-vibrancy");
  if (viewportDataset) {
    for (const prop of viewportDataset.all) tsConsumedDataAttrs.add(`data-${camelToKebab(prop)}`);
  }
  const windowActiveParsed = parseSync("src/lib/platform/windowActive.ts", files.windowActiveTs, {
    lang: "ts",
  });
  if (windowActiveParsed.errors.length > 0) {
    problems.push("src/lib/platform/windowActive.ts: failed to parse");
  } else {
    const waAst = windowActiveParsed.program as unknown as AstNode;
    for (const prop of collectDatasetProps(waAst).all) {
      tsConsumedDataAttrs.add(`data-${camelToKebab(prop)}`);
    }
    walk(waAst, (node) => {
      const value = staticStringValue(node);
      if (value && /^data-[a-z0-9-]+$/.test(value)) tsConsumedDataAttrs.add(value);
    });
  }

  const allRustDatasetAttrs = new Set([...rustBridge.datasetAttrs, ...rustKeyboardAttrs]);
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
  viewportTs: string;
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
    "src/lib/platform/viewport.ts WIDE_THEME_COLOR",
    "--bg-shell",
    extractTsStringConst(files.viewportTs, "src/lib/platform/viewport.ts", "WIDE_THEME_COLOR"),
  );
  checkHex(
    "src/lib/platform/viewport.ts PHONE_THEME_COLOR",
    "--bg-canvas",
    extractTsStringConst(files.viewportTs, "src/lib/platform/viewport.ts", "PHONE_THEME_COLOR"),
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
    expect(listAllSrcFolders().length).toBeGreaterThan(0);
    expect(sources.has(MAIN_ENTRY_FILE)).toBe(true);
    expect(specs.get(MAIN_ENTRY_FILE)?.staticRuntimeImports.length ?? 0).toBeGreaterThan(0);
  });

  it("bans ?raw imports and references across all src test files", () => {
    const offenders = testFiles.filter((file) => {
      if (file === "src/test/contracts/repoContracts.test.ts") return false;
      const source = readFileSync(path.join(ROOT, file), "utf8");
      return RAW_QUERY.test(source);
    });
    expect(
      offenders,
      "Avoid ?raw source-pinning imports in tests; test behavior through public interfaces instead (see AGENTS.md)",
    ).toEqual([]);
  });

  it("restricts readFileSync and readdirSync in src tests to the explicit allowlist", () => {
    const offenders = testFiles.filter((file) => {
      if (FS_SCAN_ALLOWLIST.has(file)) return false;
      const source = readFileSync(path.join(ROOT, file), "utf8");
      return FS_SCAN_CALL.test(source);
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
    for (const file of srcFiles) {
      const area = areaOf(file);
      if (!Object.hasOwn(FOLDER_IMPORTS, area)) continue;
      const allowed = FOLDER_IMPORTS[area];
      if (!allowed) continue;
      const { allImports } =
        specs.get(file) ??
        collectModuleSpecifiers(file, readFileSync(path.join(ROOT, file), "utf8"));
      for (const spec of allImports) {
        const target = resolveRelative(file, spec);
        if (!target?.startsWith(`src/${area.split("/")[0]}/`)) continue;
        const targetArea = areaOf(target);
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

    const allSrcFolders = listAllSrcFolders();
    const allSrcFolderSet = new Set(allSrcFolders);
    const actualEdges = new Map<string, Set<string>>(
      allSrcFolders.map((folder) => [folder, new Set()]),
    );
    for (const file of srcFiles) {
      const area = areaOf(file);
      if (!allSrcFolderSet.has(area)) continue;
      const { allImports } =
        specs.get(file) ??
        collectModuleSpecifiers(file, readFileSync(path.join(ROOT, file), "utf8"));
      for (const spec of allImports) {
        const target = resolveRelative(file, spec);
        if (!target) continue;
        const targetArea = areaOf(target);
        if (targetArea === area || !allSrcFolderSet.has(targetArea)) continue;
        actualEdges.get(area)?.add(targetArea);
      }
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

  it("keeps src/lib free of runtime imports from src/components outside the allowlist", () => {
    const libFiles = shippedSrc.filter((entry) => entry.startsWith("src/lib/"));
    expect(libFiles.length).toBeGreaterThan(0);
    const { offenders, stale } = findLibComponentRuntimeImports(
      libFiles,
      (file) => specs.get(file)!.runtimeImports,
      resolveRelative,
      LIB_COMPONENT_RUNTIME_ALLOWLIST,
    );
    expect(
      offenders,
      "Keep src/lib independent of src/components at runtime; invert the dependency, use import type, or move UI code into src/components/",
    ).toEqual([]);
    expect(
      stale,
      "Remove files that no longer runtime-import src/components from LIB_COMPONENT_RUNTIME_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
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
      .filter(
        (file) => (areasByTarget.get(file)?.size ?? 0) < 2 && !TOP_LEVEL_LIB_ALLOWLIST.has(file),
      )
      .map(
        (file) => `${file} (areas: ${[...(areasByTarget.get(file) ?? [])].join(", ") || "none"})`,
      );
    expect(
      singleArea,
      "Move single-area modules from top-level src/lib/*.ts into their owning src/lib/<subsystem>/ folder (see AGENTS.md)",
    ).toEqual([]);
    const stale = [...TOP_LEVEL_LIB_ALLOWLIST].filter(
      (file) => (areasByTarget.get(file)?.size ?? 0) >= 2 || !areasByTarget.has(file),
    );
    expect(
      stale,
      "Remove shared or deleted files from TOP_LEVEL_LIB_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
  });

  it("bans wildcard and new runtime re-export barrels in shipped src and server modules", () => {
    const shipped = [...sources.keys()].filter((file) => file !== "src/env.d.ts");
    expect(shipped.length).toBeGreaterThan(0);
    const { wildcards, offenders, stale } = findDisallowedReExportBarrels(
      shipped,
      (file) => specs.get(file)!,
      RUNTIME_REEXPORT_ALLOWLIST,
    );
    expect(
      wildcards,
      "Replace export * wildcard re-exports with direct imports from the owning module",
    ).toEqual([]);
    expect(
      offenders,
      "Import directly from the owning module instead of adding runtime re-export barrels (export type is allowed)",
    ).toEqual([]);
    expect(
      stale,
      "Remove files without runtime re-exports from RUNTIME_REEXPORT_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
    expect(
      findRuntimeReExports(
        "planted.ts",
        'export { a } from "./a";\nexport * from "./b";\nexport type { T } from "./t";',
      ),
      "Runtime re-export detector in repoContracts.test.ts must catch runtime and wildcard re-exports while ignoring export type",
    ).toHaveLength(2);
    expect(
      collectModuleSpecifiers("planted.ts", 'export * from "./b";\nexport type * from "./t";')
        .wildcardReExports,
      "Wildcard re-export detector in repoContracts.test.ts must catch export * and export type *",
    ).toEqual(["./b", "./t"]);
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
    const planted: Record<string, string> = {
      "server/entry.ts": 'import { x } from "../src/lib/shared.ts";\nexport const y = x;\n',
      "src/lib/shared.ts":
        'import { r } from "./records";\nimport { s } from "./records.js";\nexport const x = [r, s];\n',
      "src/lib/records.ts": "export const r = 1;\nexport const s = 2;\n",
    };
    expect(
      findServerMissingExtensions(
        ["server/entry.ts"],
        (file) => planted[file] ?? "",
        (file) => Object.hasOwn(planted, file),
      ),
      "Server extension check in repoContracts.test.ts must catch missing and nonexistent Node relative import paths",
    ).toEqual([
      'src/lib/shared.ts: Node requires an explicit file extension on "./records"',
      'src/lib/shared.ts: literal Node import "./records.js" does not exist at src/lib/records.js',
    ]);
  });

  it("routes localStorage access through src/lib/platform/browserStorage.ts", () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(shippedSources.size).toBeGreaterThan(0);
    expect(
      findDirectLocalStorageUsages(shippedSources),
      "Use src/lib/platform/browserStorage.ts instead of direct localStorage access",
    ).toEqual([]);
    expect(
      findDirectLocalStorageUsages(
        new Map([[LOCAL_STORAGE_OWNER, sources.get(LOCAL_STORAGE_OWNER) ?? ""]]),
        new Set(),
      ),
      `Keep centralized localStorage access in ${LOCAL_STORAGE_OWNER}`,
    ).toEqual([LOCAL_STORAGE_OWNER]);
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

  it('centralizes "online" listeners in src/lib/platform/wake.ts', () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(
      findDirectOnlineListeners(shippedSources),
      'Use onWake from src/lib/platform/wake.ts instead of adding direct "online" listeners',
    ).toEqual([]);
    expect(
      ONLINE_LISTENER.test(sources.get(ONLINE_LISTENER_OWNER) ?? ""),
      `Keep the centralized "online" listener in ${ONLINE_LISTENER_OWNER}, or update ONLINE_LISTENER_OWNER in src/test/contracts/repoContracts.test.ts if it moved`,
    ).toBe(true);
    expect(
      findDirectOnlineListeners(
        new Map([
          [ONLINE_LISTENER_OWNER, 'win?.addEventListener("online", emit);'],
          ["src/lib/other.ts", "window.addEventListener('online', refresh);"],
          ["src/lib/handler.ts", "window.ononline = refresh;"],
          ["src/lib/visibility.ts", 'document.addEventListener("visibilitychange", onVis);'],
        ]),
      ),
      'Direct "online" listener check in repoContracts.test.ts must flag non-owner listeners while allowing wake.ts and visibilitychange',
    ).toEqual(["src/lib/other.ts", "src/lib/handler.ts"]);
  });

  it('bans raw "visibilitychange" listeners in shipped src/ outside src/lib/platform/wake.ts', () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(shippedSources.size).toBeGreaterThan(0);
    expect(
      findDirectVisibilityListeners(shippedSources, new Set([VISIBILITY_LISTENER_OWNER])),
      'Use onWake (for wake recovery) or onVisibilityChange (for hide/presence/gesture cleanup) from src/lib/platform/wake.ts instead of raw "visibilitychange" listeners',
    ).toEqual([]);
    expect(
      findDirectVisibilityListeners(
        new Map([[VISIBILITY_LISTENER_OWNER, sources.get(VISIBILITY_LISTENER_OWNER) ?? ""]]),
      ).length,
      `Keep centralized "visibilitychange" listeners in ${VISIBILITY_LISTENER_OWNER}`,
    ).toBeGreaterThan(0);
    expect(
      findDirectVisibilityListeners(
        new Map([
          [
            "src/lib/badVisibility.ts",
            `
              export function bind(doc: Document, fn: () => void) {
                doc.addEventListener("visibilitychange", fn);
                doc?.addEventListener(\`visibilitychange\`, fn, { passive: true });
                doc.onvisibilitychange = fn;
                doc.addEventListener("focus", fn);
              }
            `,
          ],
        ]),
      ),
      'Direct "visibilitychange" listener check in repoContracts.test.ts must catch addEventListener and onvisibilitychange while ignoring other events',
    ).toEqual([
      "src/lib/badVisibility.ts:3",
      "src/lib/badVisibility.ts:4",
      "src/lib/badVisibility.ts:5",
    ]);
  });

  it("bans raw matchMedia usages in shipped src/ outside src/lib/platform/media.ts", () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(shippedSources.size).toBeGreaterThan(0);
    expect(
      findRawMatchMediaUsages(shippedSources, new Set([MATCH_MEDIA_OWNER])),
      "Route media query reads and subscriptions through src/lib/platform/media.ts instead of calling matchMedia directly",
    ).toEqual([]);
    expect(
      findRawMatchMediaUsages(new Map([[MATCH_MEDIA_OWNER, sources.get(MATCH_MEDIA_OWNER) ?? ""]]))
        .length,
      `Keep centralized matchMedia calls in ${MATCH_MEDIA_OWNER}`,
    ).toBeGreaterThan(0);
    expect(
      findRawMatchMediaUsages(
        new Map([
          [
            "src/lib/badMedia.ts",
            `
              export type Host = Pick<Window, "matchMedia">;
              export function check(host: Host) {
                const a = matchMedia("(pointer: coarse)").matches;
                const b = window.matchMedia("(any-hover: hover)").matches;
                const c = host.matchMedia("(prefers-contrast: more)").matches;
                const { matchMedia: mm } = window;
                return [a, b, c, mm];
              }
            `,
          ],
        ]),
      ),
      "Raw matchMedia detector in repoContracts.test.ts must catch bare calls, window/host member accesses, and destructuring while ignoring TS types",
    ).toEqual([
      "src/lib/badMedia.ts:4",
      "src/lib/badMedia.ts:5",
      "src/lib/badMedia.ts:6",
      "src/lib/badMedia.ts:7",
    ]);
  });

  it("bans raw navigator.clipboard accesses in shipped src/ outside src/lib/platform/clipboard.ts", () => {
    const checkedSources = new Map(
      shippedSrc
        .filter((file) => file !== CLIPBOARD_OWNER)
        .map((file) => [file, sources.get(file)!]),
    );
    expect(
      findRawNavigatorClipboardUsages(checkedSources),
      "Use copyText / copyPendingText / readClipboardText from src/lib/platform/clipboard.ts instead of accessing navigator.clipboard directly",
    ).toEqual([]);
    expect(
      findRawNavigatorClipboardUsages(
        new Map([[CLIPBOARD_OWNER, sources.get(CLIPBOARD_OWNER) ?? ""]]),
      ).length,
      `Keep centralized navigator.clipboard access in ${CLIPBOARD_OWNER}`,
    ).toBeGreaterThan(0);
    expect(
      findRawNavigatorClipboardUsages(
        new Map([
          [
            "src/lib/badClipboard.ts",
            `
              export type Clip = Navigator["clipboard"];
              export function copy(other: { clipboard: string }) {
                void navigator.clipboard.writeText("a");
                void window.navigator?.clipboard?.readText();
                void globalThis.navigator["clipboard"];
                const { clipboard } = navigator;
                return [other.clipboard, clipboard];
              }
            `,
          ],
        ]),
      ),
      "Raw navigator.clipboard detector in repoContracts.test.ts must catch direct, global-receiver, optional-chain, bracket, and destructured accesses while ignoring non-navigator objects and TS types",
    ).toEqual([
      "src/lib/badClipboard.ts:4",
      "src/lib/badClipboard.ts:5",
      "src/lib/badClipboard.ts:6",
      "src/lib/badClipboard.ts:7",
    ]);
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
    expect(
      findUncancelledComponentTimers(
        new Map([
          [
            "src/components/feature/BadRaf.tsx",
            `
              export function Bad() {
                requestAnimationFrame(() => {});
                window.requestAnimationFrame(() => {});
                return null;
              }
            `,
          ],
          [
            "src/components/feature/GoodRaf.tsx",
            `
              export function Good() {
                const id = requestAnimationFrame(() => {});
                cancelAnimationFrame(id);
                return null;
              }
            `,
          ],
          [
            "src/components/feature/MixedRaf.tsx",
            `
              export function Mixed(onWrite: (cb: () => void) => void) {
                const id = requestAnimationFrame(() => {});
                cancelAnimationFrame(id);
                requestAnimationFrame(() => {});
                onWrite(() => requestAnimationFrame(() => {}));
                return null;
              }
            `,
          ],
        ]),
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ),
      "Uncancelled component rAF detector must flag files with no cancelAnimationFrame and any call whose handle is discarded, while allowing paired cancellation",
    ).toEqual([
      "src/components/feature/BadRaf.tsx:3",
      "src/components/feature/BadRaf.tsx:4",
      "src/components/feature/MixedRaf.tsx:5",
      "src/components/feature/MixedRaf.tsx:6",
    ]);
    expect(
      findUncancelledComponentTimers(
        new Map([
          [
            "src/components/feature/BadTimeout.tsx",
            `
              export function Bad() {
                setTimeout(() => {}, 10);
                globalThis.setTimeout(() => {}, 20);
                return null;
              }
            `,
          ],
          [
            "src/components/feature/GoodTimeout.tsx",
            `
              export function Good() {
                const id = window.setTimeout(() => {}, 10);
                window.clearTimeout(id);
                return null;
              }
            `,
          ],
        ]),
        "setTimeout",
        "clearTimeout",
      ),
      "Uncancelled component setTimeout detector must flag files with setTimeout and no clearTimeout while allowing paired cancellation",
    ).toEqual([
      "src/components/feature/BadTimeout.tsx:3",
      "src/components/feature/BadTimeout.tsx:4",
    ]);
  });

  it("bans raw fetch() calls and global fetch references in shipped src/ outside edgeClient.ts and its explicit allowlist", () => {
    const allowedFetchFiles = new Set([EDGE_CLIENT_OWNER, ...RAW_FETCH_ALLOWLIST]);
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    expect(shippedSources.size).toBeGreaterThan(0);
    expect(
      findRawFetchUsages(shippedSources, allowedFetchFiles),
      "Route Edge HTTP calls through src/lib/platform/edgeClient.ts instead of calling or referencing global fetch() directly in shipped src/",
    ).toEqual([]);
    for (const file of allowedFetchFiles) {
      expect(
        findRawFetchUsages(new Map([[file, sources.get(file) ?? ""]])).length,
        `Keep or prune ${file} in RAW_FETCH_ALLOWLIST / EDGE_CLIENT_OWNER in src/test/contracts/repoContracts.test.ts`,
      ).toBeGreaterThan(0);
    }
    expect(
      findRawFetchUsages(
        new Map([
          [
            "src/components/feature/BadFetch.tsx",
            `
              export type FetchFn = typeof fetch;
              export function run(
                client: { fetch: (u: string) => void },
                fallback = fetch,
                { fetch: defaultDestructured } = globalThis,
              ) {
                fetch("/a");
                window.fetch("/b");
                globalThis?.fetch?.("/c");
                self["fetch"]("/d");
                const alias = fetch;
                const bound = window.fetch;
                const obj = { fetch: 1 };
                const shorthand = { fetch };
                void (fetch("/e") as Promise<Response>);
                const { fetch: request } = globalThis;
                const { ["fetch" as const]: winFetch } = window;
                const { fetch: optFetch } = { fetch: client.fetch };
                client.fetch("/ok");
                return <span>fetch("/ok"){String(Boolean(fallback && defaultDestructured && alias && bound && obj && shorthand && request && winFetch && optFetch))}</span>;
              }
            `,
          ],
        ]),
      ),
      "Raw fetch detector in repoContracts.test.ts must catch bare calls, global-receiver calls, default-param references, aliases, shorthand objects, type-asserted calls, and global destructuring (including default params) while ignoring typeof fetch, member methods, local option destructuring, property keys, and JSX text",
    ).toEqual([
      "src/components/feature/BadFetch.tsx:5",
      "src/components/feature/BadFetch.tsx:6",
      "src/components/feature/BadFetch.tsx:8",
      "src/components/feature/BadFetch.tsx:9",
      "src/components/feature/BadFetch.tsx:10",
      "src/components/feature/BadFetch.tsx:11",
      "src/components/feature/BadFetch.tsx:12",
      "src/components/feature/BadFetch.tsx:13",
      "src/components/feature/BadFetch.tsx:15",
      "src/components/feature/BadFetch.tsx:16",
      "src/components/feature/BadFetch.tsx:17",
      "src/components/feature/BadFetch.tsx:18",
    ]);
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

    expect(
      findRawEdgeRouteLiterals(
        new Map([
          [
            "src/lib/feature/badRoutes.ts",
            `
              import { invoke } from "@tauri-apps/api/core";
              export const a = "/api/daemon";
              export const b = "/local-video?path=/a.mp4";
              export const c = (url: string) => \`\${url}/api/restart\`;
              export const d = (p: string) => \`/local-image?path=\${p}\`;
              export const e = "http://127.0.0.1:5173/api/bundle-manifest";
              export const f = /^\\/(?:local-image|local-video)$/;
              export const ok = ["https://example.com/assets/logo.png", invoke];
            `,
          ],
          ["src/lib/feature/badEscapedRegex.ts", `export const re = /^\\/api\\/daemon$/;`],
          ["src/lib/feature/badEscapedString.ts", `export const p = "\\/api\\/daemon";`],
        ]),
      ),
      "Edge route literal detector in repoContracts.test.ts must catch string literals, escaped literals, template literals, full-origin edge URLs, and escaped/unescaped route regexes while ignoring package imports and unrelated URLs",
    ).toEqual([
      'src/lib/feature/badRoutes.ts:3 "/api/daemon"',
      'src/lib/feature/badRoutes.ts:4 "/local-video?path=/a.mp4"',
      'src/lib/feature/badRoutes.ts:5 "/api/restart"',
      'src/lib/feature/badRoutes.ts:6 "/local-image?path="',
      'src/lib/feature/badRoutes.ts:7 "http://127.0.0.1:5173/api/bundle-manifest"',
      "src/lib/feature/badRoutes.ts:8 /^\\/(?:local-image|local-video)$/",
      "src/lib/feature/badEscapedRegex.ts:1 /^\\/api\\/daemon$/",
      'src/lib/feature/badEscapedString.ts:1 "/api/daemon"',
    ]);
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

    expect(
      findEdgeRouteParityProblems(
        [
          { path: "/api/daemon", methods: ["GET"] },
          { path: "/api/extra", methods: ["POST"] },
          { path: "/local-image", methods: ["GET"] },
          { path: "/api/daemon", methods: ["GET"] },
        ],
        [
          { path: "/api/daemon", methods: ["GET"] },
          { path: "/api/missing", methods: ["PUT"] },
          { path: "/local-image", methods: ["GET", "HEAD"] },
        ],
      ),
      "Edge route parity checker in repoContracts.test.ts must report duplicates, unregistered contract routes, missing methods, and undeclared server routes",
    ).toEqual([
      "duplicate in server routes: GET /api/daemon",
      "missing in EDGE_ROUTES (registered on server): POST /api/extra",
      "missing on server (declared in EDGE_ROUTES): HEAD /local-image",
      "missing on server (declared in EDGE_ROUTES): PUT /api/missing",
    ]);
  });

  it("bans direct .invokePluginRpc accesses in shipped src/ outside src/lib/daemon/daemonRpc.ts", () => {
    const checkedSources = new Map(
      shippedSrc
        .filter((file) => file !== INVOKE_PLUGIN_RPC_OWNER)
        .map((file) => [file, sources.get(file)!]),
    );
    expect(
      findDirectInvokePluginRpc(checkedSources),
      "Route native plugin RPC calls through invokeRenRpc / invokeRenAdminRpc in src/lib/daemon/daemonRpc.ts instead of accessing .invokePluginRpc directly",
    ).toEqual([]);
    expect(
      findDirectInvokePluginRpc(
        new Map([[INVOKE_PLUGIN_RPC_OWNER, sources.get(INVOKE_PLUGIN_RPC_OWNER) ?? ""]]),
      ).length,
      `Keep centralized .invokePluginRpc calls in ${INVOKE_PLUGIN_RPC_OWNER}`,
    ).toBeGreaterThan(0);

    expect(
      findDirectInvokePluginRpc(
        new Map([
          [
            "src/lib/feature/badRpc.ts",
            `
              type OkPick = Pick<{ invokePluginRpc: () => void }, "invokePluginRpc">;
              export function run(client: {
                invokePluginRpc: (p: string, m: string, i: unknown) => Promise<unknown>;
                admin?: { invokePluginRpc?: (p: string, m: string, i: unknown) => Promise<unknown> };
              }) {
                void client.invokePluginRpc("a", "b", {});
                void (client.invokePluginRpc("a", "b", {}) as Promise<unknown>);
                void client.admin?.invokePluginRpc?.("a", "b", {});
                void client["invokePluginRpc"]("a", "b", {});
                void client[\`invokePluginRpc\`]("a", "b", {});
                void client["invokePluginRpc" as const]("a", "b", {});
                const ref = client.invokePluginRpc!;
                const { invokePluginRpc } = client;
                const { [\`invokePluginRpc\`]: rpcAlias } = client;
                return [ref, invokePluginRpc, rpcAlias] as unknown as OkPick;
              }
            `,
          ],
        ]),
      ),
      "Direct invokePluginRpc detector in repoContracts.test.ts must catch dot, type-asserted, optional-chain, bracket, template-key, const-asserted, non-null alias, and destructured accesses while ignoring Pick<..., 'invokePluginRpc'> type annotations",
    ).toEqual([
      "src/lib/feature/badRpc.ts:7",
      "src/lib/feature/badRpc.ts:8",
      "src/lib/feature/badRpc.ts:9",
      "src/lib/feature/badRpc.ts:10",
      "src/lib/feature/badRpc.ts:11",
      "src/lib/feature/badRpc.ts:12",
      "src/lib/feature/badRpc.ts:13",
      "src/lib/feature/badRpc.ts:14",
      "src/lib/feature/badRpc.ts:15",
    ]);
  });

  it("bans raw setInterval calls in shipped src/ outside src/lib/platform/clock.ts", () => {
    const intervalSources = new Map(
      shippedSrc
        .filter((file) => !file.startsWith("src/components/design/"))
        .map((file) => [file, sources.get(file)!]),
    );
    expect(intervalSources.size).toBeGreaterThan(0);
    expect(
      findGlobalCalls(intervalSources, "setInterval", new Set([SET_INTERVAL_OWNER])),
      "Use createInterval or createSharedClock from src/lib/platform/clock.ts instead of raw setInterval in shipped src/",
    ).toEqual([]);
    expect(
      findGlobalCalls(
        new Map([[SET_INTERVAL_OWNER, sources.get(SET_INTERVAL_OWNER) ?? ""]]),
        "setInterval",
      ).length,
      `Keep centralized setInterval calls in ${SET_INTERVAL_OWNER}, or update SET_INTERVAL_OWNER in src/test/contracts/repoContracts.test.ts if it moved`,
    ).toBeGreaterThan(0);
    expect(
      findGlobalCalls(
        new Map([
          [
            "src/components/feature/BadInterval.tsx",
            `
              export function run(timer: { setInterval: (fn: () => void, ms: number) => void }) {
                setInterval(() => {}, 1000);
                window.setInterval(() => {}, 1000);
                globalThis?.setInterval?.(() => {}, 1000);
                self["setInterval"](() => {}, 1000);
                timer.setInterval(() => {}, 1000);
                return <span>setInterval</span>;
              }
            `,
          ],
          [
            "src/lib/feature/badInterval.ts",
            `
              export function poll(timer: { setInterval: (fn: () => void, ms: number) => void }) {
                setInterval(() => {}, 1000);
                window.setInterval(() => {}, 1000);
                timer.setInterval(() => {}, 1000);
              }
            `,
          ],
        ]),
        "setInterval",
      ),
      "Raw setInterval detector in repoContracts.test.ts must catch bare and global-receiver calls in components and lib while ignoring member methods and text",
    ).toEqual([
      "src/components/feature/BadInterval.tsx:3",
      "src/components/feature/BadInterval.tsx:4",
      "src/components/feature/BadInterval.tsx:5",
      "src/components/feature/BadInterval.tsx:6",
      "src/lib/feature/badInterval.ts:3",
      "src/lib/feature/badInterval.ts:4",
    ]);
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

    const planted = new Map<string, string>([
      [
        "src/components/feature/NewBad.tsx",
        `
          import { createEffect as runFx } from "solid-js";
          import * as solid from "solid-js";
          export function Bad() {
            createEffect(() => {});
            runFx(() => {});
            solid.createEffect(() => {});
            return <span>createEffect()</span>;
          }
        `,
      ],
      [
        "src/components/feature/OverBudget.tsx",
        `
          import { createEffect } from "solid-js";
          export function Over() {
            createEffect(() => {});
            createEffect(() => {});
            return null;
          }
        `,
      ],
      [
        "src/components/ui/AllowedShell.tsx",
        `
          import { createEffect } from "solid-js";
          export function Shell() {
            createEffect(() => {});
            return null;
          }
        `,
      ],
      [
        "src/components/design/AllowedDesign.tsx",
        `
          import { createEffect } from "solid-js";
          export function Specimen() {
            createEffect(() => {});
            return null;
          }
        `,
      ],
      [
        "src/lib/interaction/allowedPrimitive.ts",
        `
          import { createEffect } from "solid-js";
          export function bindThing() {
            createEffect(() => {});
          }
        `,
      ],
    ]);
    expect(
      findDisallowedComponentEffects(planted, {
        "src/components/feature/OverBudget.tsx": 1,
        "src/components/feature/Stale.tsx": 2,
      }),
      "Component createEffect guardrail must catch bare, aliased, namespace, and over-budget feature-component calls plus stale allowlist entries while permitting src/components/ui/, src/components/design/, and src/lib/",
    ).toEqual({
      offenders: [
        "src/components/feature/NewBad.tsx:5",
        "src/components/feature/NewBad.tsx:6",
        "src/components/feature/NewBad.tsx:7",
        "src/components/feature/OverBudget.tsx:5",
      ],
      stale: [
        "src/components/feature/OverBudget.tsx: listed 1, found 2",
        "src/components/feature/Stale.tsx: listed 2, found 0",
      ],
    });
  });

  it("bans raw .isComposing accesses outside src/lib/interaction/ime.ts and its exact allowlist", () => {
    const shippedSources = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));
    const result = findRawIsComposingAccesses(shippedSources, RAW_IS_COMPOSING_ALLOWLIST);
    expect(
      result.offenders,
      "Use isImeKeyEvent (src/lib/interaction/keyGuards.ts) or isImeComposing (src/lib/interaction/ime.ts) instead of raw .isComposing so IME keyCode === 229 is never missed",
    ).toEqual([]);
    expect(
      result.stale,
      "Update or remove stale entries in RAW_IS_COMPOSING_ALLOWLIST in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);

    const planted = new Map<string, string>([
      [RAW_IS_COMPOSING_OWNER, "export const check = (e: KeyboardEvent) => e.isComposing;"],
      [
        "src/components/composer/ComposerInput.tsx",
        `export const Ok = () => <textarea onBeforeInput={(e) => { if (e.isComposing) return; }} onInput={(e) => { if (e.isComposing) return; }} />;`,
      ],
      [
        "src/components/composer/ComposerKeyRegression.tsx",
        `export const Bad = () => <textarea onBeforeInput={(e) => { if (e.isComposing) return; }} onKeyDown={(e) => { if (e.isComposing) return; }} />;`,
      ],
      [
        "src/lib/interaction/shortcuts.ts",
        `export const ok = (e: { isComposing?: boolean; keyCode?: number }) => isImeKeyEvent({ isComposing: Boolean(e.isComposing), keyCode: e.keyCode });`,
      ],
      [
        "src/components/feature/BadKey.tsx",
        'export const k = (e: KeyboardEvent) => e.isComposing || e["isComposing"];',
      ],
      [
        "src/components/feature/GoodKey.tsx",
        "import { isImeKeyEvent } from '../../lib/interaction/keyGuards'; export const ok = (e: KeyboardEvent) => isImeKeyEvent(e);",
      ],
    ]);
    expect(
      findRawIsComposingAccesses(planted, {
        "src/components/composer/ComposerInput.tsx": { kind: "input-handler", count: 2 },
        "src/components/composer/ComposerKeyRegression.tsx": { kind: "input-handler", count: 2 },
        "src/lib/interaction/shortcuts.ts": { kind: "ime-adapter", count: 1 },
        "src/components/feature/Stale.tsx": { kind: "input-handler", count: 1 },
      }),
    ).toEqual({
      offenders: [
        "src/components/composer/ComposerKeyRegression.tsx:1",
        "src/components/feature/BadKey.tsx:1",
        "src/components/feature/BadKey.tsx:1",
      ],
      stale: [
        "src/components/composer/ComposerKeyRegression.tsx: listed 2, found 1",
        "src/components/feature/Stale.tsx: listed 1, found 0",
      ],
    });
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

    expect(
      findDuplicateFocusabilityOffenders(
        new Map([
          [
            "src/components/feature/DupFocus.tsx",
            `
              const MY_FOCUSABLE = 'button:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
              function canTakeFocus(el: HTMLElement) { return Boolean(el); }
              const isFocusableControl = (el: HTMLElement) => Boolean(el);
              const focusableCandidate = (el: HTMLElement) => Boolean(el);
              export { MY_FOCUSABLE, canTakeFocus, isFocusableControl, focusableCandidate };
            `,
          ],
          [
            "src/lib/interaction/focusHandoff.ts",
            `
              const COPY_SELECTOR = 'button:not(:disabled), textarea:not(:disabled), [tabindex]';
              export function isFocusableTarget(el: HTMLElement) { return Boolean(el) && Boolean(COPY_SELECTOR); }
            `,
          ],
          [
            "src/lib/interaction/overlay.ts",
            `
              const FOCUSABLE = 'button, textarea, [tabindex]';
              export function canTakeFocus(el: HTMLElement) { return Boolean(el) && Boolean(FOCUSABLE); }
            `,
          ],
        ]),
      ),
    ).toEqual([
      "src/components/feature/DupFocus.tsx:2 selector MY_FOCUSABLE",
      "src/components/feature/DupFocus.tsx:3 function canTakeFocus",
      "src/components/feature/DupFocus.tsx:4 const isFocusableControl",
      "src/components/feature/DupFocus.tsx:5 const focusableCandidate",
      "src/lib/interaction/focusHandoff.ts:2 selector COPY_SELECTOR",
    ]);
  });

  it("bans unchecked JSON.parse(...) as casts in shipped src/, server/, and daemon ren/ files", () => {
    const shippedAll = new Map([...sources, ...daemonRenSources]);
    expect(shippedAll.size).toBeGreaterThan(0);
    expect(daemonRenSources.size).toBeGreaterThan(0);
    expect(
      findJsonParseCasts(shippedAll),
      "Assign JSON.parse(...) to `unknown` (e.g. `const parsed: unknown = JSON.parse(...)`) and narrow with `isRecord` / `readRecord` or type guards instead of casting `JSON.parse(...) as T`",
    ).toEqual([]);
    expect(
      findJsonParseCasts(
        new Map([
          [
            "src/lib/badParse.ts",
            `
              export const a = JSON.parse("{}") as { id: string };
              export const b = (globalThis.JSON.parse("{}") as { id?: unknown }).id;
              export const c = JSON["parse"]("{}") as unknown;
              const ok: unknown = JSON.parse("{}");
              export { ok };
            `,
          ],
        ]),
      ),
      "JSON.parse cast detector in repoContracts.test.ts must catch `JSON.parse(...) as` casts while allowing `const parsed: unknown = JSON.parse(...)`",
    ).toEqual(["src/lib/badParse.ts:2", "src/lib/badParse.ts:3", "src/lib/badParse.ts:4"]);
  });

  it("bans `as unknown as` double casts in shipped non-fixture src/, server/, and daemon ren/ files", () => {
    const runtimeFiles = new Map(
      [...sources, ...daemonRenSources].filter(
        ([file]) => !isFixture(file) && !file.startsWith("src/components/design/"),
      ),
    );
    expect(runtimeFiles.size).toBeGreaterThan(0);
    const result = findDoubleCasts(runtimeFiles);
    expect(
      result.offenders,
      "Replace `as unknown as` double casts in shipped runtime code with proper typing, `readRecord`/`isRecord`, or a runtime type guard",
    ).toEqual([]);
    expect(
      result.stale,
      "Prune stale allowlist entries from the double-cast contract in src/test/contracts/repoContracts.test.ts",
    ).toEqual([]);
    expect(
      findDoubleCasts(
        new Map([
          [
            "src/lib/badCast.ts",
            `
              export const a = (1 as unknown) as string;
              export const b = 2 as unknown as number;
              export const ok = 3 as number;
            `,
          ],
          [
            "src/lib/allowedCast.ts",
            `
              export const a = 1 as unknown as string;
              export const b = 2 as unknown as string;
            `,
          ],
        ]),
        { "src/lib/allowedCast.ts": 1, "src/lib/staleCast.ts": 1 },
      ),
      "Double-cast detector in repoContracts.test.ts must catch `as unknown as` casts, enforce exact allowlist counts, and flag stale entries",
    ).toEqual({
      offenders: ["src/lib/badCast.ts:2", "src/lib/badCast.ts:3", "src/lib/allowedCast.ts:3"],
      stale: [
        "src/lib/allowedCast.ts: listed 1, found 2",
        "src/lib/staleCast.ts: listed 1, found 0",
      ],
    });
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
      findVersionMismatches("9.9.9", {
        ...files,
        cargoToml: '[package]\nname = "ren"\nversion = "9.9.9"\n',
      }),
      "Release version sync check in repoContracts.test.ts must detect mismatches across all six non-Cargo.toml fields",
    ).toHaveLength(6);
  });

  it("keeps TypeScript native commands in src/lib/platform/platform.ts synced with Rust SHELL_COMMANDS", () => {
    const platformSource = readFileSync(path.join(ROOT, "src/lib/platform/platform.ts"), "utf8");
    const rustNativeSource = readFileSync(path.join(ROOT, "src-tauri/src/native.rs"), "utf8");
    expect(
      findNativeCommandMismatches(platformSource, rustNativeSource),
      "Keep NATIVE_COMMAND_MAP in src/lib/platform/platform.ts in sync with desktop + mobile SHELL_COMMANDS in src-tauri/src/native.rs (and update src-tauri/AGENTS.md ACL lists when adding commands)",
    ).toEqual([]);

    expect(
      findNativeCommandMismatches(
        platformSource.replace("haptic_tap:", "extra_ts_cmd:"),
        rustNativeSource,
      ),
      "TS↔Rust SHELL_COMMANDS parity check must report both commands missing from TS and extra TS commands missing from Rust",
    ).toEqual([
      "missing in src/lib/platform/platform.ts NATIVE_COMMAND_MAP (present in src-tauri/src/native.rs SHELL_COMMANDS): haptic_tap",
      "missing in src-tauri/src/native.rs SHELL_COMMANDS (present in src/lib/platform/platform.ts NATIVE_COMMAND_MAP): extra_ts_cmd",
    ]);

    expect(
      findNativeCommandMismatches(
        platformSource,
        rustNativeSource.replace('"relaunch_app",', '"relaunch_app", "rust_only_cmd",'),
      ),
      "TS↔Rust SHELL_COMMANDS parity check must report Rust commands absent from NATIVE_COMMAND_MAP",
    ).toEqual([
      "missing in src/lib/platform/platform.ts NATIVE_COMMAND_MAP (present in src-tauri/src/native.rs SHELL_COMMANDS): rust_only_cmd",
    ]);

    expect(
      findNativeCommandMismatches(
        platformSource.replace(
          "const NATIVE_COMMAND_MAP = {",
          "const NATIVE_COMMAND_MAP = {\n  ...extraCommands,\n  [dynamicKey]: nativeCommandSpec(() => undefined),",
        ),
        rustNativeSource,
      ),
      "TS↔Rust SHELL_COMMANDS parity check must reject object spreads and computed keys in NATIVE_COMMAND_MAP",
    ).toEqual([
      "src/lib/platform/platform.ts NATIVE_COMMAND_MAP: unsupported SpreadElement entry (declare static literal command keys directly)",
      "src/lib/platform/platform.ts NATIVE_COMMAND_MAP: unsupported computed or non-string property key (declare static literal command keys directly)",
    ]);
  });

  it("keeps Rust-emitted ren-native-* events synced with TS listeners in src/lib/platform/", () => {
    const rustFileNames = listDirMatching(
      path.join(ROOT, "src-tauri/src"),
      "src-tauri/src",
      /\.(?:rs|js)$/,
    );
    const rustFiles = new Map(
      rustFileNames.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
    );
    const shippedSrcMap = new Map(shippedSrc.map((file) => [file, sources.get(file)!]));

    expect(
      findNativeBridgeEventMismatches(rustFiles, shippedSrcMap),
      "Keep Rust-emitted ren-native-* events in src-tauri/src/ in exact set parity with listened ren-native-* constants in src/lib/platform/",
    ).toEqual([]);

    const rustWithExtra = new Map(rustFiles);
    rustWithExtra.set(
      "src-tauri/src/navigation.rs",
      `${rustFiles.get("src-tauri/src/navigation.rs")}\npub fn extra() -> &'static str { "window.dispatchEvent(new Event('ren-native-synthetic-fixture:colon'))" }\npub fn extra_underscore() -> &'static str { "window.dispatchEvent(new Event('ren-native-synthetic-fixture_underscore'))" }`,
    );
    expect(
      findNativeBridgeEventMismatches(rustWithExtra, shippedSrcMap),
      "Bridge event parity check must fail when Rust emits unlisted ren-native-* events including colon or underscore suffixes",
    ).toEqual([
      "missing in src/lib/platform/ (emitted by src-tauri/src/): ren-native-synthetic-fixture:colon",
      "missing in src/lib/platform/ (emitted by src-tauri/src/): ren-native-synthetic-fixture_underscore",
    ]);

    const rustWithTestOnly = new Map(rustFiles);
    rustWithTestOnly.set(
      "src-tauri/src/navigation.rs",
      `${rustFiles.get("src-tauri/src/navigation.rs")}\n#[cfg(test)]\nmod extra_tests { const IGNORED: &str = "ren-native-ignored-in-tests"; }\npub fn tmp_name() -> &'static str { "ren-native-test-dir" }`,
    );
    expect(
      findNativeBridgeEventMismatches(rustWithTestOnly, shippedSrcMap),
      "Bridge event parity check must ignore #[cfg(test)] blocks and ren-native-test-* prefixes",
    ).toEqual([]);

    const tsDrifted = new Map(shippedSrcMap);
    tsDrifted.set(
      "src/lib/platform/wake.ts",
      shippedSrcMap
        .get("src/lib/platform/wake.ts")!
        .replace("ren-native-wake", "ren-native-resume"),
    );
    expect(
      findNativeBridgeEventMismatches(rustFiles, tsDrifted),
      "Bridge event parity check must catch renamed ren-native-* constants on the TS side",
    ).toEqual([
      "missing in src-tauri/src/ (listened by src/lib/platform/): ren-native-resume",
      "missing in src/lib/platform/ (emitted by src-tauri/src/): ren-native-wake",
    ]);

    const tsUnlistened = new Map(shippedSrcMap);
    tsUnlistened.set(
      "src/lib/platform/wake.ts",
      `${shippedSrcMap.get("src/lib/platform/wake.ts")}\nexport const NATIVE_ORPHAN_EVENT = "ren-native-orphan";\n`,
    );
    expect(
      findNativeBridgeEventMismatches(rustFiles, tsUnlistened),
      "Bridge event parity check must flag ren-native-* constants in src/lib/platform/ that have no addEventListener consumer",
    ).toEqual([
      'src/lib/platform/wake.ts: NATIVE_ORPHAN_EVENT ("ren-native-orphan") has no shipped addEventListener consumer',
    ]);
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

    const currentAppApi = Number.parseInt(
      (
        /\bpub\s+const\s+APP_NATIVE_API\s*:\s*u32\s*=\s*([0-9][0-9_]*)\s*;/.exec(
          stripRustCommentsAndTestBlocks(navigationRs),
        )?.[1] ?? "0"
      ).replace(/_/g, ""),
      10,
    );
    expect(currentAppApi).toBeGreaterThanOrEqual(1);

    expect(
      findNativeApiBoundMismatches(
        navigationRs.replace(
          /\bpub\s+const\s+APP_NATIVE_API\s*:\s*u32\s*=\s*[0-9][0-9_]*\s*;/,
          `pub const APP_NATIVE_API: u32 = ${currentAppApi + 1};`,
        ),
        bundleManifestTs,
      ),
      "Native API compatibility check must allow APP_NATIVE_API > MIN_NATIVE_API",
    ).toEqual([]);

    expect(
      findNativeApiBoundMismatches(
        navigationRs,
        bundleManifestTs.replace(
          /\bconst\s+MIN_NATIVE_API\s*=\s*[0-9]+\s*;/,
          `const MIN_NATIVE_API = ${currentAppApi + 1};`,
        ),
      ),
      "Native API compatibility check must fail when APP_NATIVE_API < MIN_NATIVE_API",
    ).toEqual([
      `src-tauri/src/navigation.rs APP_NATIVE_API (${currentAppApi}) must be >= src/lib/platform/bundleManifest.ts MIN_NATIVE_API (${currentAppApi + 1})`,
    ]);
  });

  it("keeps __REN_SHELL__, data-shell, data-vibrancy, data-keyboard-flying, and native dataset bridge tokens synced", () => {
    const cssFileNames = listDirMatching(SRC, "src", /\.css$/);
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

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        navigationRs: bridgeFiles.navigationRs.replace("__REN_SHELL__", "__REN_SHELL_V2__"),
      }),
      "Shell bridge token check must fail when __REN_SHELL__ drifts between Rust and TS",
    ).toEqual([
      "src/lib/platform/platform.ts nativeShell(): does not read window.__REN_SHELL_V2__ defined in src-tauri/src/navigation.rs",
    ]);

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        navigationRs: bridgeFiles.navigationRs.replace("appVersion:{},", ""),
      }),
      "Shell bridge token check must fail when a __REN_SHELL__ payload key drifts",
    ).toEqual([
      'src-tauri/src/navigation.rs shell_script: missing __REN_SHELL__ field "appVersion" read by src/lib/platform/platform.ts',
    ]);

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        surfaceTs: bridgeFiles.surfaceTs.replace(
          'attributeFilter: ["data-vibrancy"]',
          'attributeFilter: ["data-vibrant"]',
        ),
      }),
      "Shell bridge token check must fail when data-vibrancy drifts in surface.ts",
    ).toEqual(['src/lib/surface.ts: MutationObserver attributeFilter missing "data-vibrancy"']);

    const driftedShellCss = new Map(cssFiles);
    driftedShellCss.set(
      "src/styles/tokens.css",
      `${cssFiles.get("src/styles/tokens.css")}\n:root[data-shell="linux"] { color: red; }\n`,
    );
    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        cssFiles: driftedShellCss,
      }),
      "Shell bridge token check must fail when CSS [data-shell] uses an unknown platform value",
    ).toEqual([
      'src/ CSS: [data-shell="linux"] does not match any src-tauri/src/lib.rs PLATFORM value',
    ]);

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        libRs: 'const PLATFORM: &str = if cfg!(target_os = "ios") { "macos" } else { "macos" };',
      }),
      'Shell bridge token check must not count cfg!(target_os = "ios") as an emitted PLATFORM branch value',
    ).toEqual([
      'src-tauri/src/lib.rs PLATFORM: missing platform "ios" accepted by src/lib/platform/platform.ts isPlatform()',
    ]);

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        indexHtml: bridgeFiles.indexHtml.replace(
          'root.dataset.vibrancy === "true"',
          "root.dataset.vibrancy === true",
        ),
      }),
      "Shell bridge token check must fail when dataset.vibrancy comparison becomes non-string",
    ).toEqual([
      "index.html: boot script missing string comparison on dataset.vibrancy for data-vibrancy",
    ]);

    const driftedKeyboardCss = new Map(
      [...cssFiles].map(([file, code]) => [
        file,
        code.replaceAll("data-keyboard-flying", "data-kb-gliding"),
      ]),
    );
    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        cssFiles: driftedKeyboardCss,
      }),
      "Shell bridge token check must fail when data-keyboard-flying drifts in CSS",
    ).toEqual(["src/ CSS: no [data-keyboard-flying] selector consumes data-keyboard-flying"]);

    const driftedKeyboardValueCss = new Map(
      [...cssFiles].map(([file, code]) => [
        file,
        code.replaceAll('[data-keyboard-flying="true"]', '[data-keyboard-flying="1"]'),
      ]),
    );
    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        cssFiles: driftedKeyboardValueCss,
      }),
      "Shell bridge token check must fail when CSS [data-keyboard-flying] value drifts from viewport.ts",
    ).toEqual([
      'src/ CSS: [data-keyboard-flying="1"] does not match any value written by src/lib/platform/viewport.ts',
    ]);

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        viewportTs: bridgeFiles.viewportTs.replace(
          'appRoot.dataset.keyboardFlying = "true"',
          'appRoot.dataset.keyboardFlying = "1"',
        ),
      }),
      "Shell bridge token check must fail when viewport.ts writes a keyboardFlying value that CSS does not match",
    ).toEqual([
      'src/ CSS: [data-keyboard-flying="true"] does not match any value written by src/lib/platform/viewport.ts',
    ]);

    expect(
      findShellBridgeTokenMismatches({
        ...bridgeFiles,
        navigationRs: bridgeFiles.navigationRs.replace(
          "dataset.fullscreen=",
          "dataset.fullScreenMode=",
        ),
      }),
      "Shell bridge token check must fail when any Rust-emitted dataset.* attribute lacks a TS/CSS consumer",
    ).toEqual([
      'Rust bridge attribute "data-full-screen-mode" emitted by src-tauri/src/ has no shipped TS or CSS consumer in src/',
    ]);
  });

  it("keeps runtime Slate chrome/surface colors and unified #000000 boot splash surfaces synced", () => {
    const files: BootColorFiles = {
      tokensCss: readFileSync(path.join(ROOT, "src/styles/tokens.css"), "utf8"),
      indexHtml: readFileSync(path.join(ROOT, "index.html"), "utf8"),
      manifest: readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8"),
      viewportTs: readFileSync(path.join(ROOT, "src/lib/platform/viewport.ts"), "utf8"),
      tauriConf: readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8"),
      tauriLibRs: readFileSync(path.join(ROOT, "src-tauri/src/lib.rs"), "utf8"),
      launchStoryboard: readFileSync(
        path.join(ROOT, "src-tauri/gen/apple/LaunchScreen.storyboard"),
        "utf8",
      ),
    };
    expect(
      findBootColorMismatches(files),
      "Sync runtime Slate --bg-shell/--bg-canvas (index.html, viewport.ts, SHELL_BG_RGB) and unified #000000 boot/splash surfaces (#ren-boot-splash, manifest.webmanifest, tauri.conf.json, LAUNCH_BG_RGB, LaunchScreen.storyboard) — see docs/DESIGN_SYSTEM.md#color-and-signals",
    ).toEqual([]);

    const canonical = parseCanonicalBootColors(files.tokensCss)!;
    const altShell = canonical.shell === "#010203" ? "#fefdfc" : "#010203";
    const altCanvas = canonical.canvas === "#040506" ? "#fcfdfe" : "#040506";
    const driftedTokens = files.tokensCss.replace(
      /(^|\r?\n)(:root\s*\{[\s\S]*?\r?\n\})/,
      (_full, lead: string, block: string) =>
        `${lead}${block
          .replace(/--bg-shell\s*:\s*#[0-9a-fA-F]{3,6}\s*;/, `--bg-shell: ${altShell};`)
          .replace(/--bg-canvas\s*:\s*#[0-9a-fA-F]{3,6}\s*;/, `--bg-canvas: ${altCanvas};`)}`,
    );
    expect(
      findBootColorMismatches({ ...files, tokensCss: driftedTokens }),
      "Boot-color sync check must flag all 7 runtime Slate slots when canonical tokens change",
    ).toHaveLength(7);

    const [shellR, shellG, shellB] = hexToRgbBytes(canonical.shell);
    const driftedShellR = shellR < 255 ? shellR + 1 : shellR - 1;
    const driftedShellHex = rgbBytesToHex(driftedShellR, shellG, shellB);
    const driftedShellLibRs = files.tauriLibRs.replace(
      /(const\s+SHELL_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*\(\s*)([^,()]+)(\s*,)/,
      `$1${driftedShellR}.0 / 255.0$3`,
    );
    const expectedShellSrgbSuffix = formatSrgbChannels([
      driftedShellR / 255,
      shellG / 255,
      shellB / 255,
    ]);
    expect(
      findBootColorMismatches({ ...files, tauriLibRs: driftedShellLibRs }),
      "Boot-color sync check must catch 1-step sRGB drift in SHELL_BG_RGB",
    ).toEqual([
      `src-tauri/src/lib.rs SHELL_BG_RGB: expected ${canonical.shell} (--bg-shell), found ${expectedShellSrgbSuffix}`,
    ]);
    expect(driftedShellHex).not.toBe(canonical.shell);

    const roundedStoryboard = files.launchStoryboard.replace(
      /(<color\b[^>]*key=["']backgroundColor["'][^>]*\bred=["'])[^"']+(["'])/i,
      "$10.000000$2",
    );
    expect(
      findBootColorMismatches({ ...files, launchStoryboard: roundedStoryboard }),
      "Boot-color sync check must tolerate rounded sRGB float decimals representing the same byte channel",
    ).toEqual([]);

    const driftedStoryboard = files.launchStoryboard.replace(
      /(<color\b[^>]*key=["']backgroundColor["'][^>]*\bred=["'])[^"']+(["'])/i,
      `$1${1 / 255}$2`,
    );
    const driftedLaunchLibRs = files.tauriLibRs.replace(
      /(const\s+LAUNCH_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*\(\s*)([^,()]+)(\s*,)/,
      "$11.0 / 255.0$3",
    );
    const expectedBlackSrgbSuffix = formatSrgbChannels([1 / 255, 0, 0]);
    expect(
      findBootColorMismatches({
        ...files,
        launchStoryboard: driftedStoryboard,
        tauriLibRs: driftedLaunchLibRs,
      }),
      "Boot-color sync check must catch 1-step sRGB drift in LaunchScreen.storyboard and LAUNCH_BG_RGB",
    ).toEqual([
      `src-tauri/src/lib.rs LAUNCH_BG_RGB: expected ${UNIFIED_BOOT_SPLASH_HEX} (unified boot splash), found ${expectedBlackSrgbSuffix}`,
      `src-tauri/gen/apple/LaunchScreen.storyboard backgroundColor: expected ${UNIFIED_BOOT_SPLASH_HEX} (unified boot splash), found ${expectedBlackSrgbSuffix}`,
    ]);

    const driftedSplashFiles: BootColorFiles = {
      ...files,
      indexHtml: files.indexHtml.replace(
        /(#ren-boot-splash\s*\{[^}]*\bbackground\s*:\s*)#[0-9a-fA-F]{3,6}/,
        `$1${canonical.canvas}`,
      ),
      manifest: files.manifest
        .replace(/"background_color"\s*:\s*"[^"]+"/, `"background_color": "${canonical.shell}"`)
        .replace(/"theme_color"\s*:\s*"[^"]+"/, `"theme_color": "${canonical.shell}"`),
      tauriConf: files.tauriConf.replace(
        /"backgroundColor"\s*:\s*"[^"]+"/,
        `"backgroundColor": "${canonical.canvas}"`,
      ),
      tauriLibRs: driftedLaunchLibRs,
      launchStoryboard: driftedStoryboard,
    };
    expect(
      findBootColorMismatches(driftedSplashFiles),
      "Boot-color sync check must flag all 6 unified #000000 boot/splash slots when any drifts",
    ).toHaveLength(6);

    expect(
      findBootColorMismatches({
        ...files,
        viewportTs: files.viewportTs
          .replace(
            /const PHONE_SHEET_THEME_COLOR = "[^"]+";/,
            'const PHONE_SHEET_THEME_COLOR = "#0a0c0f";',
          )
          .replace(/const BLACK_THEME_COLOR = "[^"]+";/, 'const BLACK_THEME_COLOR = "#000000";'),
      }),
      "Boot-color sync check must leave Black #000000 and dynamically blended phone sheet chrome as intentional variants",
    ).toEqual([]);
  });

  it("keeps public/manifest.webmanifest structure and dedicated maskable icon geometry valid", () => {
    interface DecodedPng {
      width: number;
      height: number;
      rgba: Uint8Array;
    }

    const paethPredictor = (a: number, b: number, c: number): number => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      if (pa <= pb && pa <= pc) return a;
      return pb <= pc ? b : c;
    };

    const decodePng = (bytes: Buffer): DecodedPng => {
      const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      for (let i = 0; i < signature.length; i++) {
        if (bytes[i] !== signature[i]) throw new Error("Invalid PNG signature");
      }
      let offset = 8;
      let width = 0;
      let height = 0;
      let bitDepth = 0;
      let colorType = 0;
      let interlace = 0;
      const idatChunks: Buffer[] = [];
      while (offset + 8 <= bytes.length) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.toString("ascii", offset + 4, offset + 8);
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (type === "IHDR") {
          width = bytes.readUInt32BE(dataStart);
          height = bytes.readUInt32BE(dataStart + 4);
          bitDepth = bytes[dataStart + 8] ?? 0;
          colorType = bytes[dataStart + 9] ?? 0;
          interlace = bytes[dataStart + 12] ?? 0;
        } else if (type === "IDAT") {
          idatChunks.push(bytes.subarray(dataStart, dataEnd));
        } else if (type === "IEND") {
          break;
        }
        offset = dataEnd + 4;
      }
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
        throw new Error(
          `Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`,
        );
      }
      const channels = colorType === 6 ? 4 : 3;
      const stride = width * channels;
      const inflated = inflateSync(Buffer.concat(idatChunks));
      const raw = new Uint8Array(height * stride);
      for (let y = 0; y < height; y++) {
        const filterType = inflated[y * (stride + 1)] ?? 0;
        const srcRow = y * (stride + 1) + 1;
        const dstRow = y * stride;
        const prevRow = (y - 1) * stride;
        for (let i = 0; i < stride; i++) {
          const x = inflated[srcRow + i] ?? 0;
          const a = i >= channels ? (raw[dstRow + i - channels] ?? 0) : 0;
          const b = y > 0 ? (raw[prevRow + i] ?? 0) : 0;
          const c = y > 0 && i >= channels ? (raw[prevRow + i - channels] ?? 0) : 0;
          let recon = x;
          if (filterType === 1) recon = (x + a) & 0xff;
          else if (filterType === 2) recon = (x + b) & 0xff;
          else if (filterType === 3) recon = (x + ((a + b) >> 1)) & 0xff;
          else if (filterType === 4) recon = (x + paethPredictor(a, b, c)) & 0xff;
          else if (filterType !== 0) throw new Error(`Unsupported PNG filter ${filterType}`);
          raw[dstRow + i] = recon;
        }
      }
      const rgba = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const srcIdx = y * stride + x * channels;
          const dstIdx = (y * width + x) * 4;
          rgba[dstIdx] = raw[srcIdx] ?? 0;
          rgba[dstIdx + 1] = raw[srcIdx + 1] ?? 0;
          rgba[dstIdx + 2] = raw[srcIdx + 2] ?? 0;
          rgba[dstIdx + 3] = channels === 4 ? (raw[srcIdx + 3] ?? 0) : 255;
        }
      }
      return { width, height, rgba };
    };

    const inspectMaskableIcon = (png: DecodedPng, expectedSize: number): string[] => {
      const issues: string[] = [];
      if (png.width !== expectedSize || png.height !== expectedSize) {
        issues.push(`expected ${expectedSize}x${expectedSize}, got ${png.width}x${png.height}`);
        return issues;
      }
      const center = expectedSize / 2;
      const safeRadius = 0.78 * center;
      let transparentPixels = 0;
      let outsideBrightPixels = 0;
      let outsideAsymmetricPixels = 0;
      let minX = expectedSize;
      let maxX = -1;
      let minY = expectedSize;
      let maxY = -1;
      for (let y = 0; y < expectedSize; y++) {
        for (let x = 0; x < expectedSize; x++) {
          const idx = (y * expectedSize + x) * 4;
          const r = png.rgba[idx] ?? 0;
          const g = png.rgba[idx + 1] ?? 0;
          const b = png.rgba[idx + 2] ?? 0;
          const a = png.rgba[idx + 3] ?? 0;
          if (a !== 255) transparentPixels++;
          const dist = Math.hypot(x + 0.5 - center, y + 0.5 - center);
          if (dist > safeRadius) {
            if (Math.max(r, g, b) > 75) outsideBrightPixels++;
            const mirrorIdx = (y * expectedSize + (expectedSize - 1 - x)) * 4;
            const mirrorDiff = Math.max(
              Math.abs(r - (png.rgba[mirrorIdx] ?? 0)),
              Math.abs(g - (png.rgba[mirrorIdx + 1] ?? 0)),
              Math.abs(b - (png.rgba[mirrorIdx + 2] ?? 0)),
            );
            if (mirrorDiff > 2) outsideAsymmetricPixels++;
          } else if (Math.min(r, g, b) >= 205) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (transparentPixels > 0) issues.push(`found ${transparentPixels} non-opaque pixels`);
      if (outsideBrightPixels > 0) {
        issues.push(`found ${outsideBrightPixels} bright pixels outside 78% safe circle`);
      }
      if (outsideAsymmetricPixels > 0) {
        issues.push(`found ${outsideAsymmetricPixels} asymmetric pixels outside 78% safe circle`);
      }
      if (maxX < minX || maxY < minY) {
        issues.push("missing bright mark inside safe circle");
      } else {
        const cx = (minX + maxX + 1) / 2;
        const cy = (minY + maxY + 1) / 2;
        if (Math.abs(cx - center) > expectedSize * 0.045) {
          issues.push(`mark horizontally off-center (${cx.toFixed(1)} vs ${center})`);
        }
        if (Math.abs(cy - center) > expectedSize * 0.015) {
          issues.push(`mark vertically off-center (${cy.toFixed(1)} vs ${center})`);
        }
      }
      return issues;
    };

    const manifestRaw = readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8");
    const manifest = JSON.parse(manifestRaw) as {
      id?: unknown;
      scope?: unknown;
      start_url?: unknown;
      icons?: { src?: unknown; sizes?: unknown; type?: unknown; purpose?: unknown }[];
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

    for (const [file, size] of [
      ["public/icon-192-maskable.png", 192],
      ["public/icon-512-maskable.png", 512],
    ] as const) {
      const png = decodePng(readFileSync(path.join(ROOT, file)));
      expect(inspectMaskableIcon(png, size), `${file} maskable safe-zone check`).toEqual([]);
    }

    const unpadded = decodePng(readFileSync(path.join(ROOT, "public/icon-512.png")));
    expect(
      inspectMaskableIcon(unpadded, 512).length,
      "unpadded icon-512.png must fail the maskable safe-zone check",
    ).toBeGreaterThan(0);
  });

  it("enforces strict daemon ren/ TypeScript and non-null assertion contracts", () => {
    const tsconfig = JSON.parse(
      readFileSync(path.join(ROOT, "packages/daemon/tsconfig.ren.json"), "utf8"),
    ) as {
      compilerOptions?: {
        strict?: boolean;
        exactOptionalPropertyTypes?: boolean;
        noUncheckedIndexedAccess?: boolean;
        noEmit?: boolean;
      };
      include?: string[];
      exclude?: string[];
    };
    expect(tsconfig.compilerOptions).toMatchObject({
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      noEmit: true,
    });
    expect(tsconfig.include).toContain("packages/*/src/**/ren/**/*.ts");
    expect(tsconfig.exclude ?? []).not.toContain("**/*.test.ts");

    const oxlint = JSON.parse(readFileSync(path.join(ROOT, ".oxlintrc.json"), "utf8")) as {
      overrides?: Array<{ files?: string[]; rules?: Record<string, unknown> }>;
    };
    const nonNullEnforced = (oxlint.overrides ?? []).some(
      (override) =>
        override.files?.includes("packages/daemon/packages/*/src/**/ren/**/*.ts") &&
        override.rules?.["typescript/no-non-null-assertion"] === "error",
    );
    expect(
      nonNullEnforced,
      "Keep typescript/no-non-null-assertion enabled for shipped daemon ren/ files in .oxlintrc.json",
    ).toBe(true);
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

    const drifted = checkFeatureMap(ROOT, `${fresh.expected.trimEnd()}\n  "stale": true\n`);
    expect(
      drifted.ok,
      "Feature map freshness check must fail when docs/FEATURE_MAP.json drifts",
    ).toBe(false);
    expect(
      checkFeatureMap(ROOT, null).ok,
      "Feature map freshness check must fail when docs/FEATURE_MAP.json is missing",
    ).toBe(false);
  });
});

describe("repoContracts detector non-vacuity", () => {
  it("rejects 2-folder and 3-folder cycles in Tarjan SCC detector and passes a DAG", () => {
    expect(
      findFolderCycles({
        "lib/alpha": ["lib/beta"],
        "lib/beta": ["lib/alpha"],
      }),
    ).toEqual([["lib/alpha", "lib/beta"]]);
    expect(
      findFolderCycles({
        "lib/a": ["lib/b"],
        "lib/b": ["lib/c"],
        "lib/c": ["lib/a"],
      }),
    ).toEqual([["lib/a", "lib/b", "lib/c"]]);
    expect(
      findFolderCycles({
        "lib/platform": [],
        "lib/daemon": ["lib/platform"],
        "lib/shell": ["lib/daemon", "lib/platform"],
      }),
    ).toEqual([]);
  });

  it("rejects unchecked JSON.parse and double casts while allowing valid typed narrowing", () => {
    expect(
      findJsonParseCasts(
        new Map([
          [
            "src/lib/badParse.ts",
            'type Foo = { id: string };\nexport const v = JSON.parse("{}") as Foo;\nexport const w = <Foo>JSON.parse("{}");',
          ],
        ]),
      ),
    ).toEqual(["src/lib/badParse.ts:2", "src/lib/badParse.ts:3"]);
    expect(
      findJsonParseCasts(
        new Map([
          [
            "src/lib/cleanParse.ts",
            'export function parseId(raw: string): string | null {\n  const parsed: unknown = JSON.parse(raw);\n  return typeof parsed === "object" && parsed !== null && "id" in parsed && typeof parsed.id === "string" ? parsed.id : null;\n}',
          ],
        ]),
      ),
    ).toEqual([]);

    expect(
      findDoubleCasts(
        new Map([
          [
            "src/lib/badCast.ts",
            "type Bar = { ok: boolean };\nexport const b = (1 as unknown as Bar);",
          ],
        ]),
      ),
    ).toEqual({ offenders: ["src/lib/badCast.ts:2"], stale: [] });
    expect(
      findDoubleCasts(
        new Map([
          [
            "src/lib/cleanCast.ts",
            'export function narrow(x: unknown): string {\n  return typeof x === "string" ? x : "";\n}',
          ],
        ]),
      ),
    ).toEqual({ offenders: [], stale: [] });
  });

  it("rejects unallowlisted raw fetch() and edge route strings while allowing owners and clean code", () => {
    const fetchAllowlist = new Set([EDGE_CLIENT_OWNER]);
    expect(
      findRawFetchUsages(
        new Map([
          [EDGE_CLIENT_OWNER, "export const call = (u: string) => fetch(u);"],
          ["src/lib/feature/badFetch.ts", 'export const call = () => fetch("/api/daemon");'],
          [
            "src/lib/feature/cleanFetch.ts",
            'export const call = (client: { fetch: (u: string) => void }) => client.fetch("/ok");',
          ],
        ]),
        fetchAllowlist,
      ),
    ).toEqual(["src/lib/feature/badFetch.ts:1"]);
    expect(
      findRawFetchUsages(
        new Map([
          [EDGE_CLIENT_OWNER, "export const call = (u: string) => fetch(u);"],
          [
            "src/lib/feature/cleanFetch.ts",
            'export const call = (client: { fetch: (u: string) => void }) => client.fetch("/ok");',
          ],
        ]),
        fetchAllowlist,
      ),
    ).toEqual([]);

    const routeAllowlist = new Set([EDGE_CONTRACT_OWNER]);
    expect(
      findRawEdgeRouteLiterals(
        new Map([
          [EDGE_CONTRACT_OWNER, 'export const DAEMON = "/api/daemon";'],
          [
            "src/lib/feature/badRoute.ts",
            'export const p = "/api/daemon";\nexport const m = "/local-image?path=a.png";',
          ],
          ["src/lib/feature/cleanRoute.ts", 'export const docs = "https://renhq.dev/guide";'],
        ]),
        routeAllowlist,
      ),
    ).toEqual([
      'src/lib/feature/badRoute.ts:1 "/api/daemon"',
      'src/lib/feature/badRoute.ts:2 "/local-image?path=a.png"',
    ]);
    expect(
      findRawEdgeRouteLiterals(
        new Map([
          [EDGE_CONTRACT_OWNER, 'export const DAEMON = "/api/daemon";'],
          ["src/lib/feature/cleanRoute.ts", 'export const docs = "https://renhq.dev/guide";'],
        ]),
        routeAllowlist,
      ),
    ).toEqual([]);
  });

  it("rejects raw lifecycle and browser primitives outside owners while allowing clean counterparts", () => {
    expect(
      findDirectOnlineListeners(
        new Map([
          [ONLINE_LISTENER_OWNER, 'window.addEventListener("online", () => {});'],
          ["src/lib/badOnline.ts", 'window.addEventListener("online", () => {});'],
        ]),
      ),
    ).toEqual(["src/lib/badOnline.ts"]);
    expect(
      findDirectOnlineListeners(
        new Map([
          [ONLINE_LISTENER_OWNER, 'window.addEventListener("online", () => {});'],
          [
            "src/lib/cleanOnline.ts",
            "export const wire = (onWake: (fn: () => void) => void) => onWake(() => {});",
          ],
        ]),
      ),
    ).toEqual([]);

    const visAllowlist = new Set([VISIBILITY_LISTENER_OWNER]);
    expect(
      findDirectVisibilityListeners(
        new Map([
          [VISIBILITY_LISTENER_OWNER, 'document.addEventListener("visibilitychange", () => {});'],
          ["src/lib/badVis.ts", 'document.addEventListener("visibilitychange", () => {});'],
        ]),
        visAllowlist,
      ),
    ).toEqual(["src/lib/badVis.ts:1"]);
    expect(
      findDirectVisibilityListeners(
        new Map([
          [VISIBILITY_LISTENER_OWNER, 'document.addEventListener("visibilitychange", () => {});'],
          ["src/lib/cleanVis.ts", 'document.addEventListener("focus", () => {});'],
        ]),
        visAllowlist,
      ),
    ).toEqual([]);

    expect(
      findDirectLocalStorageUsages(
        new Map([
          [LOCAL_STORAGE_OWNER, "export const get = (k: string) => localStorage.getItem(k);"],
          ["src/lib/badStorage.ts", 'export const v = localStorage.getItem("theme");'],
        ]),
      ),
    ).toEqual(["src/lib/badStorage.ts"]);
    expect(
      findDirectLocalStorageUsages(
        new Map([
          [LOCAL_STORAGE_OWNER, "export const get = (k: string) => localStorage.getItem(k);"],
          [
            "src/lib/cleanStorage.ts",
            'export const read = (store: { get: (k: string) => string | null }) => store.get("theme");',
          ],
        ]),
      ),
    ).toEqual([]);

    const mediaAllowlist = new Set([MATCH_MEDIA_OWNER]);
    expect(
      findDisallowedReducedMotionQueries(
        new Map([
          [MATCH_MEDIA_OWNER, 'export const q = "(prefers-reduced-motion: reduce)";'],
          [
            "src/lib/badMotion.ts",
            'export const m = matchMedia("(prefers-reduced-motion: reduce)");',
          ],
        ]),
        new Set([MATCH_MEDIA_OWNER, "src/lib/staleMotion.ts"]),
      ),
    ).toEqual({
      offenders: ["src/lib/badMotion.ts"],
      stale: ["src/lib/staleMotion.ts"],
    });
    expect(
      findDisallowedReducedMotionQueries(
        new Map([
          [MATCH_MEDIA_OWNER, 'export const q = "(prefers-reduced-motion: reduce)";'],
          ["src/lib/cleanMotion.ts", "export const m = () => false;"],
        ]),
        mediaAllowlist,
      ),
    ).toEqual({ offenders: [], stale: [] });
    expect(
      findRawMatchMediaUsages(
        new Map([
          [
            MATCH_MEDIA_OWNER,
            'export const q = () => matchMedia("(prefers-reduced-motion: reduce)");',
          ],
          [
            "src/lib/badMotion.ts",
            'export const m = matchMedia("(prefers-reduced-motion: reduce)");',
          ],
        ]),
        mediaAllowlist,
      ),
    ).toEqual(["src/lib/badMotion.ts:1"]);
    expect(
      findRawMatchMediaUsages(
        new Map([
          [
            MATCH_MEDIA_OWNER,
            'export const q = () => matchMedia("(prefers-reduced-motion: reduce)");',
          ],
          [
            "src/lib/cleanMotion.ts",
            "export const m = (prefersReducedMotion: () => boolean) => prefersReducedMotion();",
          ],
        ]),
        mediaAllowlist,
      ),
    ).toEqual([]);

    const clockAllowlist = new Set([SET_INTERVAL_OWNER]);
    expect(
      findGlobalCalls(
        new Map([
          [SET_INTERVAL_OWNER, "export const tick = () => setInterval(() => {}, 1000);"],
          ["src/lib/badClock.ts", "export const poll = () => setInterval(() => {}, 1000);"],
        ]),
        "setInterval",
        clockAllowlist,
      ),
    ).toEqual(["src/lib/badClock.ts:1"]);
    expect(
      findGlobalCalls(
        new Map([
          [SET_INTERVAL_OWNER, "export const tick = () => setInterval(() => {}, 1000);"],
          [
            "src/lib/cleanClock.ts",
            "export const poll = (createInterval: (fn: () => void, ms: number) => void) => createInterval(() => {}, 1000);",
          ],
        ]),
        "setInterval",
        clockAllowlist,
      ),
    ).toEqual([]);
  });

  it("rejects src/lib -> src/components runtime imports and runtime re-export barrels while allowing type-only forms", () => {
    const layerFiles: Record<string, string> = {
      "src/lib/foo.ts": 'import { Bar } from "../components/Bar";\nexport const x = Bar;\n',
      "src/lib/dyn.ts": 'export const load = () => import("../components/Bar");\n',
      "src/lib/clean.ts":
        'import type { Bar } from "../components/Bar";\nimport { helper } from "./helper";\nexport type B = Bar;\nexport const ok = helper;\n',
      "src/lib/helper.ts": "export const helper = 1;\n",
      "src/components/Bar.tsx": "export function Bar() { return null; }\n",
    };
    const resolveLayer = (from: string, spec: string) =>
      resolveViteOrWorkspace(from, spec, (rel) => Object.hasOwn(layerFiles, rel));

    expect(
      findLibComponentRuntimeImports(
        ["src/lib/foo.ts", "src/lib/dyn.ts", "src/lib/clean.ts"],
        (file) => collectModuleSpecifiers(file, layerFiles[file] ?? "").runtimeImports,
        resolveLayer,
        new Set(["src/lib/stale.ts"]),
      ),
    ).toEqual({
      offenders: [
        "src/lib/dyn.ts -> src/components/Bar.tsx",
        "src/lib/foo.ts -> src/components/Bar.tsx",
      ],
      stale: ["src/lib/stale.ts"],
    });
    expect(
      findLibComponentRuntimeImports(
        ["src/lib/clean.ts", "src/lib/helper.ts"],
        (file) => collectModuleSpecifiers(file, layerFiles[file] ?? "").runtimeImports,
        resolveLayer,
        new Set(),
      ),
    ).toEqual({ offenders: [], stale: [] });

    const barrelFiles: Record<string, string> = {
      "src/lib/starBarrel.ts": 'export * from "./x";\n',
      "src/lib/namedBarrel.ts": 'export { a } from "./x";\n',
      "src/lib/typeBarrel.ts": 'export type { T } from "./x";\n',
    };
    expect(
      findDisallowedReExportBarrels(
        Object.keys(barrelFiles),
        (file) => collectModuleSpecifiers(file, barrelFiles[file] ?? ""),
        new Set(["src/lib/staleBarrel.ts"]),
      ),
    ).toEqual({
      wildcards: ["src/lib/starBarrel.ts: export * from ./x"],
      offenders: [
        "src/lib/namedBarrel.ts: re-exports from ./x",
        "src/lib/starBarrel.ts: re-exports from ./x",
      ],
      stale: ["src/lib/staleBarrel.ts"],
    });
    expect(
      findDisallowedReExportBarrels(
        ["src/lib/typeBarrel.ts"],
        (file) => collectModuleSpecifiers(file, barrelFiles[file] ?? ""),
        new Set(),
      ),
    ).toEqual({ wildcards: [], offenders: [], stale: [] });
  });

  it("rejects unallowlisted feature-component createEffect calls and stale allowlist entries while allowing clean components", () => {
    expect(
      findDisallowedComponentEffects(
        new Map([
          [
            "src/components/feature/Bad.tsx",
            'import { createEffect } from "solid-js";\nexport function Bad() { createEffect(() => {}); return null; }',
          ],
          ["src/components/feature/Clean.tsx", "export function Clean() { return null; }"],
        ]),
        { "src/components/feature/Stale.tsx": 1 },
      ),
    ).toEqual({
      offenders: ["src/components/feature/Bad.tsx:2"],
      stale: ["src/components/feature/Stale.tsx: listed 1, found 0"],
    });
    expect(
      findDisallowedComponentEffects(
        new Map([
          [
            "src/components/feature/Allowed.tsx",
            'import { createEffect } from "solid-js";\nexport function Allowed() { createEffect(() => {}); return null; }',
          ],
          ["src/components/feature/Clean.tsx", "export function Clean() { return null; }"],
        ]),
        { "src/components/feature/Allowed.tsx": 1 },
      ),
    ).toEqual({ offenders: [], stale: [] });
  });

  it("rejects static main-entry reachability to blocked packages while ignoring import type and dynamic import()", () => {
    const badGraph: Record<string, string> = {
      "src/index.tsx": 'import { boot } from "./boot";\nboot();',
      "src/boot.ts":
        'import { Terminal } from "@xterm/xterm";\nexport const boot = () => Terminal;',
    };
    const resolveBad = (from: string, spec: string) =>
      resolveViteOrWorkspace(from, spec, (rel) => Object.hasOwn(badGraph, rel));
    expect(
      findBlockedEntryImports(
        MAIN_ENTRY_FILE,
        BLOCKED_MAIN_ENTRY_PACKAGES,
        (file) => collectModuleSpecifiers(file, badGraph[file] ?? "").staticRuntimeImports,
        resolveBad,
      ),
    ).toEqual(["@xterm/*: src/index.tsx -> src/boot.ts -> @xterm/xterm"]);

    const cleanGraph: Record<string, string> = {
      "src/index.tsx": [
        'import type { Terminal } from "@xterm/xterm";',
        'import type { z } from "zod";',
        'import { boot } from "./boot";',
        "export type Refs = [Terminal, z.ZodType];",
        'export const loadLazy = () => import("./lazy");',
        "boot();",
      ].join("\n"),
      "src/boot.ts": 'export const boot = () => () => import("@tauri-apps/api/core");',
      "src/lazy.ts":
        'import { Terminal } from "@xterm/xterm";\nimport { z } from "zod";\nexport const lazy = [Terminal, z];',
    };
    const resolveClean = (from: string, spec: string) =>
      resolveViteOrWorkspace(from, spec, (rel) => Object.hasOwn(cleanGraph, rel));
    expect(
      findBlockedEntryImports(
        MAIN_ENTRY_FILE,
        BLOCKED_MAIN_ENTRY_PACKAGES,
        (file) => collectModuleSpecifiers(file, cleanGraph[file] ?? "").staticRuntimeImports,
        resolveClean,
      ),
    ).toEqual([]);
  });
});
