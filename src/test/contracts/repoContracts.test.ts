import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SRC = path.join(ROOT, "src");
const SERVER = path.join(ROOT, "server");
const RAW_QUERY = new RegExp("\\?" + "raw\\b");
const FS_SCAN_CALL = /\b(?:readFileSync|readdirSync)\b/;
const DIRECT_LOCAL_STORAGE = /\blocalStorage\b/;
const REDUCED_MOTION_QUERY = /\(prefers-reduced-motion:\s*reduce\)/;
const IS_RECORD_DEF = /\b(?:function\s+isRecord\b|(?:const|let|var)\s+isRecord\s*=)/;
const NODE_EXT = /\.(?:ts|mjs|js|json)$/;

const FOLDER_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  "components/ui": [],
  "components/git": ["components/timeline"],
  "components/rightSidebar": [],
  "components/terminals": [],
  "components/thread": ["components/composer", "components/timeline"],
  "components/topBar": ["components/rightSidebar", "components/terminals", "components/thread"],
  "lib/git": ["lib/daemon", "lib/locations", "lib/platform", "lib/threads"],
  "lib/shell": ["lib/interaction", "lib/motion", "lib/platform"],
};

const FS_SCAN_ALLOWLIST = new Set([
  "src/styles/cssInvariants.test.ts",
  "src/components/settings/settingsBoundary.test.ts",
  "src/components/ui/TooltipHost.test.ts",
  "src/components/timeline/VisualDialog.test.ts",
  "src/test/contracts/docsBudget.test.ts",
  "src/test/contracts/repoContracts.test.ts",
  "src/test/contracts/designSystem.test.ts",
  "src/test/contracts/copy.test.ts",
  "src/test/contracts/terminology.test.ts",
  "src/lib/platform/viewport.test.ts",
]);

const LIB_COMPONENT_RUNTIME_ALLOWLIST = new Set([
  "src/lib/motion/hoverGlide.ts",
  "src/lib/terminals/terminalViewActions.ts",
]);

const TOP_LEVEL_LIB_ALLOWLIST = new Set(["src/lib/memoryTrim.ts"]);

const REDUCED_MOTION_ALLOWLIST = new Set([
  "src/lib/motion/spring.ts",
  "src/lib/motion/glassSheen.ts",
  "src/lib/motion/hoverGlide.ts",
]);

const RUNTIME_REEXPORT_ALLOWLIST = new Set([
  "src/lib/git/locationGitStore.ts",
  "src/lib/motion/gestures.ts",
  "src/lib/sidebar/sidebar.ts",
  "src/lib/timeline/turns.ts",
  "src/lib/voice/dictation.ts",
]);

function listDirTs(dir: string, prefix: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => /\.tsx?$/.test(entry))
    .map((entry) => `${prefix}/${entry}`)
    .slice()
    .sort();
}

const isTest = (file: string) => /\.test\.tsx?$/.test(file);

function parseModule(file: string, code: string) {
  const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
  if (result.errors.length > 0) throw new Error(`${file} does not parse`);
  return result.module;
}

function collectModuleSpecifiers(file: string, code: string) {
  const mod = parseModule(file, code);
  const runtimeImports: string[] = [];
  const allImports: string[] = [];
  for (const item of mod.staticImports) {
    const spec = item.moduleRequest.value;
    allImports.push(spec);
    if (item.entries.length === 0 || item.entries.some((entry) => !entry.isType)) {
      runtimeImports.push(spec);
    }
  }
  for (const item of mod.dynamicImports) {
    const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
    const match = /^["']([^"']+)["']$/.exec(raw);
    if (match) {
      allImports.push(match[1]);
      runtimeImports.push(match[1]);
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
        runtimeImports.push(entry.moduleRequest.value);
        runtimeReExports.push(entry.moduleRequest.value);
      }
    }
  }
  return { runtimeImports, allImports, runtimeReExports, wildcardReExports };
}

function resolveRelative(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const clean = spec.split("?")[0];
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
  return path.posix.normalize(path.posix.join(path.posix.dirname(from), spec.split("?")[0]));
}

function isExistingFile(relPath: string): boolean {
  const full = path.join(ROOT, relPath);
  return existsSync(full) && statSync(full).isFile();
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

describe("repoContracts", () => {
  const srcFiles = listDirTs(SRC, "src");
  const serverFiles = listDirTs(SERVER, "server");
  const testFiles = srcFiles.filter(isTest);
  const shippedSrc = srcFiles.filter((file) => !isTest(file) && !file.startsWith("src/test/"));
  const shippedServer = serverFiles.filter((file) => !isTest(file));
  const sources = new Map(
    [...shippedSrc, ...shippedServer].map((file) => [
      file,
      readFileSync(path.join(ROOT, file), "utf8"),
    ]),
  );
  const specs = new Map(
    [...sources].map(([file, code]) => [file, collectModuleSpecifiers(file, code)]),
  );

  it("bans ?raw imports and references across all src test files", () => {
    const offenders = testFiles.filter((file) => {
      if (file === "src/test/contracts/repoContracts.test.ts") return false;
      const source = readFileSync(path.join(ROOT, file), "utf8");
      return RAW_QUERY.test(source);
    });
    expect(offenders).toEqual([]);
  });

  it("restricts readFileSync and readdirSync in src tests to the explicit allowlist", () => {
    const offenders = testFiles.filter((file) => {
      if (FS_SCAN_ALLOWLIST.has(file)) return false;
      const source = readFileSync(path.join(ROOT, file), "utf8");
      return FS_SCAN_CALL.test(source);
    });
    expect(offenders).toEqual([]);
  });

  it("keeps the allowlist pruned to existing files", () => {
    const existing = new Set(testFiles);
    const stale = [...FS_SCAN_ALLOWLIST].filter((file) => !existing.has(file));
    expect(stale).toEqual([]);
  });

  it("does not re-enable css raw imports in vitest.config.ts", () => {
    const config = readFileSync(path.join(ROOT, "vitest.config.ts"), "utf8");
    expect(RAW_QUERY.test(config)).toBe(false);
  });

  it("keeps folders with a listed boundary to the folders they may import, in tests and dynamic imports too", () => {
    const used = new Set<string>();
    const offenders: string[] = [];
    for (const file of srcFiles) {
      const area = areaOf(file);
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
        if (!allowed.includes(targetArea)) offenders.push(`${file} -> ${target}`);
      }
    }
    expect(offenders).toEqual([]);
    const listed = Object.entries(FOLDER_IMPORTS).flatMap(([area, targets]) =>
      targets.map((target) => `${area} -> ${target}`),
    );
    expect(listed.filter((edge) => !used.has(edge))).toEqual([]);
    expect(Object.keys(FOLDER_IMPORTS).filter((area) => !existsSync(path.join(SRC, area)))).toEqual(
      [],
    );
    expect(
      collectModuleSpecifiers("planted.ts", 'const load = () => import("../thread/ThreadActions");')
        .allImports,
    ).toEqual(["../thread/ThreadActions"]);
  });

  it("keeps src/lib free of runtime imports from src/components outside the allowlist", () => {
    const runtimeComponentImporters = new Set<string>();
    const offenders: string[] = [];
    for (const file of shippedSrc.filter((entry) => entry.startsWith("src/lib/"))) {
      for (const spec of specs.get(file)!.runtimeImports) {
        const target = resolveRelative(file, spec);
        if (!target || !target.startsWith("src/components/")) continue;
        runtimeComponentImporters.add(file);
        if (!LIB_COMPONENT_RUNTIME_ALLOWLIST.has(file)) offenders.push(`${file} -> ${target}`);
      }
    }
    expect(offenders).toEqual([]);
    const stale = [...LIB_COMPONENT_RUNTIME_ALLOWLIST].filter(
      (file) => !runtimeComponentImporters.has(file),
    );
    expect(stale).toEqual([]);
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
    expect(singleArea).toEqual([]);
    const stale = [...TOP_LEVEL_LIB_ALLOWLIST].filter(
      (file) => (areasByTarget.get(file)?.size ?? 0) >= 2 || !areasByTarget.has(file),
    );
    expect(stale).toEqual([]);
  });

  it("bans wildcard and new runtime re-export barrels in shipped src and server modules", () => {
    const shipped = [...sources.keys()].filter((file) => file !== "src/env.d.ts");
    const wildcards = shipped.flatMap((file) =>
      specs.get(file)!.wildcardReExports.map((spec) => `${file}: export * from ${spec}`),
    );
    expect(wildcards).toEqual([]);
    const withRuntimeReExports = new Set(
      shipped.filter((file) => specs.get(file)!.runtimeReExports.length > 0),
    );
    const offenders = [...withRuntimeReExports]
      .filter((file) => !RUNTIME_REEXPORT_ALLOWLIST.has(file))
      .flatMap((file) => findRuntimeReExports(file, sources.get(file)!));
    expect(offenders).toEqual([]);
    const stale = [...RUNTIME_REEXPORT_ALLOWLIST].filter((file) => !withRuntimeReExports.has(file));
    expect(stale).toEqual([]);
    expect(
      findRuntimeReExports(
        "planted.ts",
        'export { a } from "./a";\nexport * from "./b";\nexport type { T } from "./t";',
      ),
    ).toHaveLength(2);
    expect(
      collectModuleSpecifiers("planted.ts", 'export * from "./b";\nexport type * from "./t";')
        .wildcardReExports,
    ).toEqual(["./b", "./t"]);
  });

  it("requires explicit, existing file paths on every transitive runtime import from server/", () => {
    const offenders = findServerMissingExtensions(
      shippedServer,
      (file) => sources.get(file) ?? readFileSync(path.join(ROOT, file), "utf8"),
    );
    expect(offenders).toEqual([]);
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
    ).toEqual([
      'src/lib/shared.ts: Node requires an explicit file extension on "./records"',
      'src/lib/shared.ts: literal Node import "./records.js" does not exist at src/lib/records.js',
    ]);
  });

  it("routes localStorage access through src/lib/platform/browserStorage.ts", () => {
    const offenders = shippedSrc.filter(
      (file) =>
        file !== "src/lib/platform/browserStorage.ts" &&
        DIRECT_LOCAL_STORAGE.test(sources.get(file)!),
    );
    expect(offenders).toEqual([]);
  });

  it("centralizes prefers-reduced-motion checks in src/lib/motion", () => {
    const matched = shippedSrc.filter((file) => REDUCED_MOTION_QUERY.test(sources.get(file)!));
    expect(matched.filter((file) => !REDUCED_MOTION_ALLOWLIST.has(file))).toEqual([]);
    expect([...REDUCED_MOTION_ALLOWLIST].filter((file) => !matched.includes(file))).toEqual([]);
  });

  it("keeps isRecord defined only in src/lib/records.ts", () => {
    const offenders = [...sources.keys()].filter(
      (file) => file !== "src/lib/records.ts" && IS_RECORD_DEF.test(sources.get(file)!),
    );
    expect(offenders).toEqual([]);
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
    expect(problems).toEqual([]);
  });

  it("keeps solid/reactivity overrides split between shipped and test files and within budget", () => {
    const config = JSON.parse(readFileSync(path.join(ROOT, ".oxlintrc.json"), "utf8")) as {
      overrides?: { files?: string[]; rules?: Record<string, unknown> }[];
    };
    const reactivityOverrides = (config.overrides ?? []).filter(
      (override) => override.rules?.["solid/reactivity"] === "off",
    );
    const isTestPath = (entry: string) => /\.test\.tsx?$/.test(entry);
    const shipped: string[] = [];
    const tests: string[] = [];
    const seen = new Set<string>();
    const problems: string[] = [];

    for (const [index, override] of reactivityOverrides.entries()) {
      const files = override.files ?? [];
      const hasShipped = files.some((entry) => !isTestPath(entry));
      const hasTests = files.some(isTestPath);
      if (hasShipped && hasTests) {
        problems.push(`solid/reactivity override[${index}] mixes shipped and test files`);
      }
      for (const entry of files) {
        if (seen.has(entry)) {
          problems.push(`duplicate solid/reactivity override entry: ${entry}`);
        }
        seen.add(entry);
        if (isTestPath(entry)) tests.push(entry);
        else shipped.push(entry);
      }
    }

    expect(problems).toEqual([]);
    expect(shipped.length).toBeLessThanOrEqual(5);
    expect(tests.length).toBeLessThanOrEqual(21);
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
    expect(findVersionMismatches(pkg.version, files)).toEqual([]);
    expect(
      findVersionMismatches("9.9.9", {
        ...files,
        cargoToml: '[package]\nname = "ren"\nversion = "9.9.9"\n',
      }),
    ).toHaveLength(6);
  });
});
