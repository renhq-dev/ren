import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import folderImportsJson from "./folderImports.json";
import {
  areaOf,
  collectModuleSpecifiers,
  findBlockedEntryImports,
  findFolderCycles,
  findPlatformRuntimeImports,
  findServerMissingExtensions,
  resolveViteOrWorkspace,
} from "./lib/importGraph";
import {
  filesUnder,
  isFixture,
  isShipped,
  isTest,
  read,
  resolveRelative,
  ROOT,
} from "./lib/sources";

const SRC = path.join(ROOT, "src");
const DAEMON_PACKAGES = path.join(ROOT, "packages/daemon/packages");
const MAIN_ENTRY_FILE = "src/index.tsx";
const BLOCKED_MAIN_ENTRY_PACKAGES = [
  "@xterm/*",
  "@tauri-apps/api",
  "zod",
  "highlight.js",
  "@noble/*",
] as const;

const FOLDER_IMPORTS_EXCLUDED = new Set<string>(folderImportsJson.excluded);
const FOLDER_IMPORTS: Readonly<Record<string, readonly string[]>> = folderImportsJson.allowed;

function listDaemonRenTs(): string[] {
  if (!existsSync(DAEMON_PACKAGES)) return [];
  const files: string[] = [];
  for (const pkg of readdirSync(DAEMON_PACKAGES, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const srcDir = path.join(DAEMON_PACKAGES, pkg.name, "src");
    if (!existsSync(srcDir)) continue;
    for (const file of filesUnder(`packages/daemon/packages/${pkg.name}/src`)) {
      if (!/(?:^|\/)ren\//.test(file)) continue;
      if (isTest(file) || isFixture(file) || /(?:^|\/)testkit\.ts$/.test(file)) continue;
      files.push(file);
    }
  }
  return files.sort();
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

function findMissingFolderBoundaries(
  folders: readonly string[],
  boundaries: Readonly<Record<string, readonly string[]>>,
): string[] {
  return folders.filter((area) => !Object.hasOwn(boundaries, area));
}

function findTsTsxStemCollisions(files: readonly string[]): string[] {
  const byStem = new Map<string, string[]>();
  for (const file of files) {
    if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
    const stem = file.endsWith(".tsx") ? file.slice(0, -4) : file.slice(0, -3);
    const group = byStem.get(stem);
    if (group) group.push(file);
    else byStem.set(stem, [file]);
  }
  return [...byStem.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([stem, group]) => `${stem}: ${group.sort().join(", ")}`)
    .sort();
}

describe("module graph", () => {
  const srcFiles = filesUnder("src");
  const serverFiles = filesUnder("server");
  const shippedSrc = srcFiles.filter(isShipped);
  const shippedServer = serverFiles.filter(isShipped);
  const shippedDaemonRen = listDaemonRenTs();
  const specs = new Map(
    [...shippedSrc, ...shippedServer].map((file) => [
      file,
      collectModuleSpecifiers(file, read(file)),
    ]),
  );
  const importsFor = (file: string) => specs.get(file) ?? collectModuleSpecifiers(file, read(file));
  const runtimeImports = (file: string) => importsFor(file).runtimeImports;

  const allSrcFolders = listAllSrcFolders();
  const folderSet = new Set(allSrcFolders);
  const productFolders = allSrcFolders.filter((area) => !FOLDER_IMPORTS_EXCLUDED.has(area));
  const folderImports = srcFiles.flatMap((file) => {
    const area = areaOf(file);
    if (!folderSet.has(area)) return [];
    const { allImports } = importsFor(file);
    return allImports.flatMap((spec) => {
      if (area === "components/ui" && spec.startsWith("@ren/"))
        return [{ file, area, target: spec, targetArea: spec }];
      const target = resolveRelative(file, spec);
      return target ? [{ file, area, target, targetArea: areaOf(target) }] : [];
    });
  });

  it("scans non-empty file sets across src/, server/, daemon ren/, and folder registries", () => {
    expect(srcFiles.length).toBeGreaterThan(0);
    expect(serverFiles.length).toBeGreaterThan(0);
    expect(srcFiles.filter(isTest).length).toBeGreaterThan(0);
    expect(shippedSrc.length).toBeGreaterThan(0);
    expect(shippedServer.length).toBeGreaterThan(0);
    expect(shippedDaemonRen.length).toBeGreaterThan(0);
    expect(specs.size).toBe(shippedSrc.length + shippedServer.length);
    expect(new Set(shippedDaemonRen).size).toBe(shippedDaemonRen.length);
    expect(shippedSrc.some((file) => file.startsWith("src/lib/"))).toBe(true);
    expect(productFolders.length).toBeGreaterThan(0);
    expect(allSrcFolders.length).toBeGreaterThan(0);
    expect(folderImports.length).toBeGreaterThan(0);
    expect(specs.has(MAIN_ENTRY_FILE)).toBe(true);
    expect(specs.get(MAIN_ENTRY_FILE)?.staticRuntimeImports.length ?? 0).toBeGreaterThan(0);
  });

  it("keeps SDK imports, including types, inside the daemon adapter", () => {
    const outside = srcFiles.filter(
      (file) =>
        !file.startsWith("src/lib/daemon/") &&
        importsFor(file).allImports.some(
          (spec) => spec === "@ren/client" || spec.startsWith("@ren/client/"),
        ),
    );
    expect(outside).toEqual([]);
  });

  it("declares a FOLDER_IMPORTS entry for every non-design src/components/* and src/lib/* folder", () => {
    const productFolderSet = new Set(productFolders);
    const missing = findMissingFolderBoundaries(productFolders, FOLDER_IMPORTS);
    expect(
      missing,
      "Declare every new src/components/* (except components/design) and src/lib/* folder in src/test/contracts/folderImports.json with its allowed cross-folder imports",
    ).toEqual([]);
    const stale = Object.keys(FOLDER_IMPORTS).filter((area) => !productFolderSet.has(area));
    expect(
      stale,
      "Remove deleted or excluded folders from src/test/contracts/folderImports.json",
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
      const sameTree = target.startsWith(`src/${area.split("/")[0]}/`);
      const primitiveDependency =
        area === "components/ui" && (targetArea.startsWith("lib/") || target.startsWith("@ren/"));
      if (!allowed || (!sameTree && !primitiveDependency)) continue;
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
            : ["src/lib/*.ts"];
        const effectiveAllowed = [...implicit, ...allowed];
        const allowedLabel = effectiveAllowed.length > 0 ? effectiveAllowed.join(", ") : "none";
        offenders.push(`${file} -> ${target} (allowed for ${area}: ${allowedLabel})`);
      }
    }
    expect(
      offenders,
      "Move cross-area dependency into an allowed folder or update src/test/contracts/folderImports.json intentionally",
    ).toEqual([]);
    const listed = Object.entries(FOLDER_IMPORTS).flatMap(([area, targets]) =>
      targets.map((target) => `${area} -> ${target}`),
    );
    expect(
      listed.filter((edge) => !used.has(edge)),
      "Remove unused edges from src/test/contracts/folderImports.json to keep folder boundaries tight",
    ).toEqual([]);
    expect(
      Object.keys(FOLDER_IMPORTS).filter((area) => !existsSync(path.join(SRC, area))),
      "Remove deleted folders from src/test/contracts/folderImports.json",
    ).toEqual([]);
    expect(
      collectModuleSpecifiers(
        "planted.ts",
        'const a = () => import("../thread/ThreadActions");\nconst b = () => import(`../daemon/hostRef`);',
      ).allImports,
      "Module specifier collector must detect quoted and static template-literal dynamic imports",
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
    const offenders = findPlatformRuntimeImports(platformEntries, runtimeImports, resolveRelative);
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
      "Platform runtime-leaf check must catch direct, dynamic, and transitive runtime imports while allowing type-only and clean top-level helper imports",
    ).toEqual([
      "src/lib/platform/direct.ts -> src/lib/shell/layout.ts",
      "src/lib/platform/dynamic.ts -> src/lib/motion/gestures.ts",
      "src/lib/platform/transitive.ts -> src/lib/shared.ts -> src/lib/composer/composerKeys.ts",
    ]);
  });

  it("keeps @xterm/*, @tauri-apps/api, zod, highlight.js and @noble/* out of the static main-entry graph", () => {
    const getStaticRuntimeImports = (file: string) => importsFor(file).staticRuntimeImports;
    const offenders = [MAIN_ENTRY_FILE, "src/components/AppShell.tsx"].flatMap((entry) =>
      findBlockedEntryImports(
        entry,
        BLOCKED_MAIN_ENTRY_PACKAGES,
        getStaticRuntimeImports,
        resolveViteOrWorkspace,
      ),
    );
    expect(
      offenders,
      "Keep @xterm/* behind loadTerminalRenderer. Load @tauri-apps/api, zod, highlight.js and @noble/* dynamically or use type-only imports (see docs/ARCHITECTURE.md#bundle).",
    ).toEqual([]);

    expect(resolveViteOrWorkspace("src/lib/daemon/daemon.ts", "@ren/client/api")).toBe(
      "packages/daemon/packages/client/src/api.ts",
    );

    const planted: Record<string, string> = {
      "src/index.tsx": [
        'import { boot } from "./App";',
        'import type { Terminal } from "@xterm/xterm";',
        'import type { z } from "zod";',
        'import type { RenApi } from "@ren/client";',
        "export type MainTypes = [Terminal, z.ZodType, RenApi];",
        'export const lazyPanel = () => import("./lazyPanel");',
        "boot();",
      ].join("\n"),
      "src/App.tsx": [
        'import { openShell } from "./shell";',
        'import { parseMsg } from "@ren/protocol/messages";',
        'import { createRenApi } from "@ren/client/api";',
        'export const boot = () => [openShell, parseMsg, createRenApi, () => import("@xterm/xterm")];',
      ].join("\n"),
      "src/shell.ts": [
        'import { invoke } from "@tauri-apps/api/core";',
        'export { FitAddon } from "@xterm/addon-fit";',
        'import "highlight.js/lib/core";',
        "export const openShell = () => invoke;",
      ].join("\n"),
      "src/lazyPanel.ts": [
        'import { Terminal } from "@xterm/xterm";',
        'import { invoke } from "@tauri-apps/api/core";',
        'import { z } from "zod";',
        'import { signDeviceAuthChallenge } from "@ren/client";',
        "export const panel = [Terminal, invoke, z, signDeviceAuthChallenge];",
      ].join("\n"),
      "packages/daemon/packages/protocol/src/messages.ts": [
        'import { z } from "zod";',
        "export const parseMsg = () => z;",
      ].join("\n"),
      "packages/daemon/packages/client/src/api.ts": [
        'import { ed25519 } from "@noble/curves/ed25519";',
        "export const createRenApi = () => ed25519;",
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
      "Catch direct imports, re-exports and transitive workspace dependencies (including @ren/client/api -> @noble/*) while ignoring dynamic and type-only imports",
    ).toEqual([
      "@noble/*: src/index.tsx -> src/App.tsx -> packages/daemon/packages/client/src/api.ts -> @noble/curves/ed25519",
      "@tauri-apps/api: src/index.tsx -> src/App.tsx -> src/shell.ts -> @tauri-apps/api/core",
      "@xterm/*: src/index.tsx -> src/App.tsx -> src/shell.ts -> @xterm/addon-fit",
      "highlight.js: src/index.tsx -> src/App.tsx -> src/shell.ts -> highlight.js/lib/core",
      "zod: src/index.tsx -> src/App.tsx -> packages/daemon/packages/protocol/src/messages.ts -> zod",
    ]);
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

  it("requires explicit, existing file paths on every transitive runtime import from server/", () => {
    const offenders = findServerMissingExtensions(shippedServer, runtimeImports);
    expect(
      offenders,
      "Add an explicit existing .ts/.mjs/.js/.json file extension on relative runtime imports reachable from server/ for Node ESM compatibility",
    ).toEqual([]);
  });

  it("reports both missing extensions and missing files in server imports", () => {
    const srv: Record<string, string> = {
      "server/a.ts": 'import "./b";\nimport "./missing.ts";\nimport "./ok.ts";',
      "server/b.ts": 'import "./nested"; export const b = 1;',
      "server/nested.ts": "export const nested = true;",
      "server/ok.ts": "export const ok = 1;",
    };
    expect(
      findServerMissingExtensions(
        ["server/a.ts"],
        (f) => collectModuleSpecifiers(f, srv[f] ?? "").runtimeImports,
        (f) => Object.hasOwn(srv, f),
      ),
    ).toEqual([
      'server/a.ts: Node requires an explicit file extension on "./b"',
      'server/a.ts: literal Node import "./missing.ts" does not exist at server/missing.ts',
      'server/b.ts: Node requires an explicit file extension on "./nested"',
    ]);
  });

  it("prevents sibling .ts/.tsx stem collisions that cause tsc to silently drop the .tsx file", () => {
    const allTsFiles = [...srcFiles, ...serverFiles, ...filesUnder("scripts"), ...shippedDaemonRen];
    expect(
      findTsTsxStemCollisions(allTsFiles),
      "Rename one file in each colliding .ts/.tsx pair so TypeScript compiles both files",
    ).toEqual([]);
    expect(
      findTsTsxStemCollisions(["src/foo.test.ts", "src/foo.test.tsx", "src/bar.ts"]),
      "Stem-collision detector must catch sibling .ts/.tsx pairs",
    ).toEqual(["src/foo.test: src/foo.test.ts, src/foo.test.tsx"]);
  });
});
