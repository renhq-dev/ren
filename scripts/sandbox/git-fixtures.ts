import { execFileSync } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import type { SeededRepoSpec } from "./types.ts";

function runGit(cwd: string, args: string[], homeDir: string): void {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
    env: {
      ...process.env,
      HOME: homeDir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Alex Rivera",
      GIT_AUTHOR_EMAIL: "alex@example.com",
      GIT_COMMITTER_NAME: "Alex Rivera",
      GIT_COMMITTER_EMAIL: "alex@example.com",
    },
  });
}

async function setupHorizonRepo(reposDir: string, homeDir: string): Promise<string> {
  const repoDir = path.join(reposDir, "horizon");
  const wtDir = path.join(reposDir, "horizon-stream");
  await fsp.mkdir(path.join(repoDir, "src/stream"), { recursive: true });
  await fsp.mkdir(path.join(repoDir, "src/cache"), { recursive: true });
  await fsp.mkdir(path.join(repoDir, "src/http"), { recursive: true });

  await fsp.writeFile(
    path.join(repoDir, "src/stream/coalescer.ts"),
    [
      "export interface Chunk {",
      "  id: string;",
      "  text: string;",
      "  ts: number;",
      "}",
      "",
      "export function coalesceChunks(chunks: readonly Chunk[]): Chunk[] {",
      "  const out: Chunk[] = [];",
      "  for (const chunk of chunks) {",
      "    const prev = out[out.length - 1];",
      "    if (prev && prev.id === chunk.id) {",
      "      out[out.length - 1] = { ...prev, text: prev.text + chunk.text };",
      "    } else {",
      "      out.push(chunk);",
      "    }",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  await fsp.writeFile(
    path.join(repoDir, "src/cache/lru.ts"),
    [
      "export class LruCache<K, V> {",
      "  private readonly map = new Map<K, V>();",
      "  constructor(private readonly maxEntries: number) {}",
      "  get(key: K): V | undefined {",
      "    const value = this.map.get(key);",
      "    if (value === undefined) return undefined;",
      "    this.map.delete(key);",
      "    this.map.set(key, value);",
      "    return value;",
      "  }",
      "  set(key: K, value: V): void {",
      "    this.map.set(key, value);",
      "    if (this.map.size > this.maxEntries) {",
      "      const oldest = this.map.keys().next().value;",
      "      if (oldest !== undefined) this.map.delete(oldest);",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  await fsp.writeFile(
    path.join(repoDir, "src/http/etag.ts"),
    'export function weakEtag(size: number, mtimeMs: number): string {\n  return `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;\n}\n',
    "utf8",
  );

  runGit(repoDir, ["init", "-b", "main"], homeDir);
  runGit(repoDir, ["remote", "add", "origin", "https://github.com/acme/horizon.git"], homeDir);
  runGit(repoDir, ["add", "."], homeDir);
  runGit(repoDir, ["commit", "-m", "Initial stream cache baseline"], homeDir);
  runGit(repoDir, ["worktree", "add", "-b", "feat/stream-cache", wtDir], homeDir);

  await fsp.writeFile(
    path.join(wtDir, "src/stream/coalescer.ts"),
    [
      "export interface Chunk {",
      "  id: string;",
      "  text: string;",
      "  ts: number;",
      "  final?: boolean;",
      "}",
      "",
      "export class StreamCoalescer {",
      "  private readonly pending = new Map<string, string[]>();",
      "  private readonly order: string[] = [];",
      "",
      "  push(chunk: Chunk): void {",
      "    const bucket = this.pending.get(chunk.id);",
      "    if (bucket) {",
      "      bucket.push(chunk.text);",
      "      return;",
      "    }",
      "    this.order.push(chunk.id);",
      "    this.pending.set(chunk.id, [chunk.text]);",
      "  }",
      "",
      "  flush(ts: number): Chunk[] {",
      "    const out: Chunk[] = [];",
      "    for (const id of this.order) {",
      "      const parts = this.pending.get(id);",
      '      if (parts) out.push({ id, text: parts.join(""), ts, final: true });',
      "    }",
      "    this.pending.clear();",
      "    this.order.length = 0;",
      "    return out;",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  await fsp.writeFile(
    path.join(wtDir, "src/cache/lru.ts"),
    [
      "export class LruCache<K, V> {",
      "  private readonly map = new Map<K, V>();",
      "  private hits = 0;",
      "  private misses = 0;",
      "  constructor(private readonly maxEntries: number) {}",
      "  get(key: K): V | undefined {",
      "    const value = this.map.get(key);",
      "    if (value === undefined) {",
      "      this.misses += 1;",
      "      return undefined;",
      "    }",
      "    this.hits += 1;",
      "    this.map.delete(key);",
      "    this.map.set(key, value);",
      "    return value;",
      "  }",
      "  stats(): { size: number; hits: number; misses: number } {",
      "    return { size: this.map.size, hits: this.hits, misses: this.misses };",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  await fsp.writeFile(
    path.join(wtDir, "src/stream/metrics.ts"),
    "export interface FrameBudgetMetrics {\n  p50Ms: number;\n  p95Ms: number;\n  p99Ms: number;\n  droppedFrames: number;\n}\n",
    "utf8",
  );

  return wtDir;
}

async function setupAtlasRepo(reposDir: string, homeDir: string): Promise<string> {
  const repoDir = path.join(reposDir, "atlas");
  await fsp.mkdir(path.join(repoDir, "src/lib"), { recursive: true });
  await fsp.writeFile(
    path.join(repoDir, "src/lib/spring.ts"),
    "export const dampingRatio = 1.0;\nexport const stiffness = 420;\n",
    "utf8",
  );
  runGit(repoDir, ["init", "-b", "main"], homeDir);
  runGit(repoDir, ["remote", "add", "origin", "https://github.com/acme/atlas.git"], homeDir);
  runGit(repoDir, ["add", "."], homeDir);
  runGit(repoDir, ["commit", "-m", "Initial atlas setup"], homeDir);
  return repoDir;
}

export function generateLargeFixtureFile(lineCount: number, variant: "before" | "after"): string {
  const lines: string[] = [
    "export interface TelemetryRecord {",
    "  id: number;",
    "  label: string;",
    "  latencyMs: number;",
    "  tag: string;",
    "}",
    "",
    "export const TELEMETRY_TABLE: readonly TelemetryRecord[] = [",
  ];
  for (let i = 1; i <= lineCount; i += 1) {
    const latency = variant === "before" ? (12 + (i % 45)).toFixed(1) : (4 + (i % 12)).toFixed(1);
    const suffix = variant === "after" && i % 25 === 0 ? "-optimized" : "";
    lines.push(
      `  { id: ${i}, label: "frame_bucket_${String(i).padStart(4, "0")}${suffix}", latencyMs: ${latency}, tag: "webkit-120hz" },`,
    );
  }
  lines.push("];", "");
  return lines.join("\n");
}

async function setupStressRepo(reposDir: string, homeDir: string): Promise<string> {
  const repoDir = path.join(reposDir, "monorepo-stress-workspace");
  const deepDir = path.join(
    repoDir,
    "packages/subsystems/rendering/timeline/virtualization/scroll-anchoring/long-segment-name",
  );
  await fsp.mkdir(deepDir, { recursive: true });
  await fsp.writeFile(
    path.join(
      deepDir,
      "telemetry-table-with-an-unusually-long-unbroken-filename-for-overflow-checks.ts",
    ),
    generateLargeFixtureFile(1400, "before"),
    "utf8",
  );
  runGit(repoDir, ["init", "-b", "main"], homeDir);
  runGit(
    repoDir,
    ["remote", "add", "origin", "https://github.com/acme/monorepo-stress.git"],
    homeDir,
  );
  runGit(repoDir, ["add", "."], homeDir);
  runGit(repoDir, ["commit", "-m", "Add 1400-line telemetry baseline"], homeDir);
  runGit(
    repoDir,
    [
      "checkout",
      "-b",
      "feat/very-long-branch-name-for-truncation-and-horizontal-overflow-testing-on-360px",
    ],
    homeDir,
  );
  await fsp.writeFile(
    path.join(
      deepDir,
      "telemetry-table-with-an-unusually-long-unbroken-filename-for-overflow-checks.ts",
    ),
    generateLargeFixtureFile(1400, "after"),
    "utf8",
  );
  return repoDir;
}

async function setupWorkerRepo(reposDir: string, homeDir: string): Promise<string> {
  const repoDir = path.join(reposDir, "worker-service");
  await fsp.mkdir(path.join(repoDir, "src/queue"), { recursive: true });
  await fsp.writeFile(
    path.join(repoDir, "src/queue/dispatcher.ts"),
    "export function nextDelayMs(attempt: number): number {\n  return Math.min(30_000, 250 * 2 ** attempt);\n}\n",
    "utf8",
  );
  runGit(repoDir, ["init", "-b", "main"], homeDir);
  runGit(
    repoDir,
    ["remote", "add", "origin", "https://github.com/acme/worker-service.git"],
    homeDir,
  );
  runGit(repoDir, ["add", "."], homeDir);
  runGit(repoDir, ["commit", "-m", "Initial worker dispatcher"], homeDir);
  await fsp.writeFile(
    path.join(repoDir, "src/queue/dispatcher.ts"),
    "export function nextDelayMs(attempt: number, jitterRatio = 0.15): number {\n  const base = Math.min(30_000, 250 * 2 ** attempt);\n  return Math.round(base * (1 + jitterRatio));\n}\n",
    "utf8",
  );
  return repoDir;
}

export async function setupSandboxRepos(
  reposDir: string,
  homeDir: string,
  specs: readonly SeededRepoSpec[],
): Promise<Record<string, string>> {
  await fsp.mkdir(reposDir, { recursive: true });
  const paths: Record<string, string> = {};
  for (const spec of specs) {
    if (spec.kind === "horizon") {
      paths[spec.key] = await setupHorizonRepo(reposDir, homeDir);
    } else if (spec.kind === "atlas") {
      paths[spec.key] = await setupAtlasRepo(reposDir, homeDir);
    } else if (spec.kind === "stress") {
      paths[spec.key] = await setupStressRepo(reposDir, homeDir);
    } else if (spec.kind === "worker") {
      paths[spec.key] = await setupWorkerRepo(reposDir, homeDir);
    }
  }
  return paths;
}
