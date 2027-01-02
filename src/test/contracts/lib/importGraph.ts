import { isNode, parseTsModule, staticStringValue, walk } from "../../ast";
import { isExistingFile, resolveLiteralRelative } from "./sources";

const NODE_EXT = /\.(?:ts|mjs|js|json)$/;

export function collectModuleSpecifiers(file: string, code: string) {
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
  for (const item of mod.staticExports) {
    for (const entry of item.entries) {
      if (!entry.moduleRequest) continue;
      allImports.push(entry.moduleRequest.value);
      if (!entry.isType) {
        staticRuntimeImports.push(entry.moduleRequest.value);
        runtimeImports.push(entry.moduleRequest.value);
      }
    }
  }
  return { staticRuntimeImports, runtimeImports, allImports };
}

export function findFolderCycles(graph: Readonly<Record<string, readonly string[]>>): string[][] {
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

export function areaOf(file: string): string {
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

export function resolveViteOrWorkspace(
  from: string,
  spec: string,
  exists: (relPath: string) => boolean = isExistingFile,
): string | null {
  const clean = spec.split("?")[0] ?? "";
  if (clean.startsWith(".")) {
    const base = resolveLiteralRelative(from, clean)!;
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
  const client = "packages/daemon/packages/client/src";
  if (clean === "@ren/client") {
    const candidate = `${client}/index.ts`;
    return exists(candidate) ? candidate : null;
  }
  if (clean === "@ren/client/api") {
    const candidate = `${client}/api.ts`;
    return exists(candidate) ? candidate : null;
  }
  if (clean === "@ren/client/node") {
    const candidate = `${client}/node/index.ts`;
    return exists(candidate) ? candidate : null;
  }
  for (const [prefix, dir] of [
    ["@ren/client/internal/", client],
    ["@ren/protocol/", "packages/daemon/packages/protocol/src"],
  ] as const) {
    if (!clean.startsWith(prefix)) continue;
    const base = `${dir}/${clean.slice(prefix.length)}`;
    return [`${base}.ts`, `${base}/index.ts`].find(exists) ?? null;
  }
  return null;
}

export function findPlatformRuntimeImports(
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

export function findBlockedEntryImports(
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

export function findServerMissingExtensions(
  entries: readonly string[],
  getRuntimeImports: (file: string) => readonly string[],
  exists: (file: string) => boolean = isExistingFile,
): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  const problems: string[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of getRuntimeImports(file)) {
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
