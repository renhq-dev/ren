import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import pLimit from "p-limit";
import { parseConfigText } from "../server/daemon-config-layout.js";
import { withTimeout } from "./promise-timeout.js";
import { randomUUID } from "node:crypto";
import {
  RenConfigRawSchema,
  RenConfigSchema,
  type RenConfig,
  type RenConfigRaw,
  type RenConfigRevision,
  type ProjectConfigRpcError,
} from "@ren/protocol/ren-config-schema";
export {
  RenConfigRevisionSchema,
  ProjectConfigRpcErrorSchema,
  type RenConfigRevision,
  type ProjectConfigRpcError,
} from "@ren/protocol/ren-config-schema";

export const REN_CONFIG_FILE_NAME = "ren.json";
// Configuration is deliberately small. Bound both IO and main-thread JSON/schema work.
export const MAX_REN_CONFIG_BYTES = 256 * 1024;

export type ReadRenConfigForEditResult =
  | { ok: true; config: RenConfigRaw | null; revision: RenConfigRevision | null }
  | { ok: false; error: ProjectConfigRpcError };
export type ReadRenConfigResult =
  | { ok: true; config: RenConfig | null }
  | { ok: false; configPath: string; error: unknown };
export type WriteRenConfigForEditResult =
  | { ok: true; config: RenConfigRaw; revision: RenConfigRevision }
  | { ok: false; error: ProjectConfigRpcError };
export interface WriteRenConfigForEditInput {
  repoRoot: string;
  config: RenConfigRaw;
  expectedRevision: RenConfigRevision | null;
}

export function resolveRenConfigPath(repoRoot: string): string {
  return join(repoRoot, REN_CONFIG_FILE_NAME);
}

function revision(stats: Stats): RenConfigRevision {
  return { mtimeMs: stats.mtimeMs, size: stats.size };
}

interface InspectedConfigPath {
  stats: Stats | null;
  isSymlink: boolean;
}

async function inspect(repoRoot: string): Promise<InspectedConfigPath> {
  const configPath = resolveRenConfigPath(repoRoot);
  let linkStats: Stats;
  try {
    linkStats = await lstat(configPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { stats: null, isSymlink: false };
    }
    throw error;
  }
  if (!linkStats.isSymbolicLink()) {
    return { stats: linkStats, isSymlink: false };
  }
  try {
    return { stats: await stat(configPath), isSymlink: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { stats: null, isSymlink: true };
    }
    throw error;
  }
}

export async function statRenConfigPath(repoRoot: string): Promise<RenConfigRevision | null> {
  const { stats } = await inspect(repoRoot);
  return stats ? revision(stats) : null;
}

function isAdmissible(stats: Stats): boolean {
  return stats.isFile() && stats.size <= MAX_REN_CONFIG_BYTES;
}

function createAdmissionError(): Error {
  return new Error(`ren.json must be a regular file of at most ${MAX_REN_CONFIG_BYTES} bytes`);
}

function admit(stats: Stats): void {
  if (!isAdmissible(stats)) {
    throw createAdmissionError();
  }
}

class RetryableConfigReadError extends Error {}

function fingerprint(options: { stats: Stats | null; isSymlink?: boolean }): string {
  const { stats, isSymlink = false } = options;
  const base = stats
    ? `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`
    : "missing";
  return isSymlink ? `symlink:${base}` : base;
}

interface Snapshot {
  fingerprint: string;
  edit: ReadRenConfigForEditResult;
  runtime: ReadRenConfigResult;
}

// How long a caller waits for the filesystem, including time queued behind other roots.
const READ_BUDGET_MS = 5_000;
// Above the roots a busy daemon lists: a listing that visits more roots than this evicts the next one it needs.
const MAX_SNAPSHOTS = 1_024;
const UNAVAILABLE = Symbol("project config unavailable");

/**
 * Daemon-scoped owner of `ren.json` admission, cached snapshots, and serialized
 * read/modify/write ordering for every consumer.
 */
export class ProjectConfigStore {
  // A stalled mount retains its slot until the OS returns; never consume the whole fs pool.
  private readonly filesystemOperations = pLimit(2);
  private readonly pendingAliases = new Map<string, Promise<string>>();
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly pending = new Map<
    string,
    { kind: "read" | "write"; promise: Promise<unknown> }
  >();

  async read(repoRoot: string): Promise<ReadRenConfigResult> {
    try {
      return (await this.readFresh(repoRoot)).runtime;
    } catch (error) {
      return { ok: false, configPath: resolveRenConfigPath(repoRoot), error };
    }
  }

  async readForEdit(repoRoot: string): Promise<ReadRenConfigForEditResult> {
    try {
      return (await this.readFresh(repoRoot)).edit;
    } catch {
      return { ok: false, error: { code: "invalid_project_config" } };
    }
  }

  async resolveRoot(repoRoot: string, activeRoots: Set<string>): Promise<string | null> {
    const root = resolve(repoRoot);
    if (activeRoots.has(root)) return root;
    let pending = this.pendingAliases.get(root);
    if (!pending) {
      pending = this.filesystemOperations(() => realpath(root)).finally(() =>
        this.pendingAliases.delete(root),
      );
      this.pendingAliases.set(root, pending);
    }
    try {
      const alias = await withTimeout(pending, 5_000, "Project root unavailable");
      return activeRoots.has(alias) ? alias : null;
    } catch {
      return null;
    }
  }

  private async serialized<T>(options: {
    root: string;
    kind: "read" | "write";
    operation: () => Promise<T>;
  }): Promise<T> {
    const { root, kind, operation } = options;
    const previous = this.pending.get(root);
    if (kind === "read" && previous?.kind === "read") return previous.promise as Promise<T>;
    const next = (async () => {
      await previous?.promise.catch(() => undefined);
      return this.filesystemOperations(operation);
    })();
    this.pending.set(root, { kind, promise: next });
    try {
      return await next;
    } finally {
      if (this.pending.get(root)?.promise === next) this.pending.delete(root);
    }
  }

  private remember(options: { root: string; snapshot: Snapshot }): Snapshot {
    const { root, snapshot } = options;
    this.snapshots.delete(root);
    this.snapshots.set(root, snapshot);
    // Worktrees come and go; retain only a bounded set of reusable snapshots.
    if (this.snapshots.size > MAX_SNAPSHOTS) {
      for (const candidate of this.snapshots.keys()) {
        if (this.snapshots.size <= MAX_SNAPSHOTS) break;
        if (candidate === root) continue;
        this.snapshots.delete(candidate);
      }
    }
    return snapshot;
  }

  private async readFresh(repoRoot: string): Promise<Snapshot> {
    const checked = await this.check(resolve(repoRoot));
    if (checked === UNAVAILABLE) throw new Error("Project config unavailable");
    return checked;
  }

  private async check(root: string): Promise<Snapshot | typeof UNAVAILABLE> {
    let budget: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.serialized({ root, kind: "read", operation: () => this.load(root) }),
        new Promise<typeof UNAVAILABLE>((settle) => {
          budget = setTimeout(settle, READ_BUDGET_MS, UNAVAILABLE);
        }),
      ]);
    } finally {
      clearTimeout(budget);
    }
  }

  private async readConfigJson(options: {
    configPath: string;
    expectedKey: string;
    isSymlink: boolean;
  }): Promise<{ ok: true; json: unknown } | { ok: false; error: unknown }> {
    const { configPath, expectedKey, isSymlink } = options;
    // O_NONBLOCK prevents a regular-file -> FIFO replacement between stat and open
    // from waiting for a writer. Check the opened descriptor again before any read.
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(configPath, constants.O_RDONLY | constants.O_NONBLOCK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new RetryableConfigReadError("ren.json was removed while reading; retry");
      }
      throw error;
    }
    try {
      const openedStats = await handle.stat();
      if (!isAdmissible(openedStats)) {
        if (fingerprint({ stats: openedStats, isSymlink }) !== expectedKey) {
          throw new RetryableConfigReadError(
            "ren.json was replaced while reading; retry the operation",
          );
        }
        return { ok: false, error: createAdmissionError() };
      }
      const bytes = Buffer.alloc(MAX_REN_CONFIG_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > MAX_REN_CONFIG_BYTES) {
        throw new RetryableConfigReadError("ren.json exceeds byte limit");
      }
      // Never publish bytes under a revision that did not describe the opened file.
      if (fingerprint({ stats: await handle.stat() }) !== fingerprint({ stats: openedStats })) {
        throw new RetryableConfigReadError("ren.json changed while reading; retry the operation");
      }
      if (fingerprint({ stats: openedStats, isSymlink }) !== expectedKey) {
        throw new RetryableConfigReadError(
          "ren.json was replaced while reading; retry the operation",
        );
      }
      try {
        return { ok: true, json: parseConfigText(bytes.toString("utf8", 0, length)) };
      } catch (error) {
        return { ok: false, error };
      }
    } finally {
      await handle.close();
    }
  }

  private async load(root: string): Promise<Snapshot> {
    const configPath = resolveRenConfigPath(root);
    const { stats, isSymlink } = await inspect(root);
    const key = fingerprint({ stats, isSymlink });
    const cached = this.snapshots.get(root);
    if (cached?.fingerprint === key) {
      return this.remember({ root, snapshot: cached });
    }
    if (stats && !isAdmissible(stats)) {
      return this.remember({
        root,
        snapshot: {
          fingerprint: key,
          edit: { ok: false, error: { code: "invalid_project_config" } },
          runtime: { ok: false, configPath, error: createAdmissionError() },
        },
      });
    }
    let json: unknown = null;
    if (stats) {
      const parsedFile = await this.readConfigJson({
        configPath,
        expectedKey: key,
        isSymlink,
      });
      if (!parsedFile.ok) {
        return this.remember({
          root,
          snapshot: {
            fingerprint: key,
            edit: { ok: false, error: { code: "invalid_project_config" } },
            runtime: { ok: false, configPath, error: parsedFile.error },
          },
        });
      }
      json = parsedFile.json;
    }
    const parsed = json === null ? null : RenConfigRawSchema.safeParse(json);
    let edit: ReadRenConfigForEditResult = { ok: true, config: null, revision: null };
    if (parsed !== null) {
      edit = parsed.success
        ? { ok: true, config: parsed.data, revision: stats ? revision(stats) : null }
        : { ok: false, error: { code: "invalid_project_config" } };
    }
    return this.remember({
      root,
      snapshot: {
        fingerprint: key,
        edit,
        runtime: { ok: true, config: json === null ? null : RenConfigSchema.parse(json) },
      },
    });
  }

  async write(input: WriteRenConfigForEditInput): Promise<WriteRenConfigForEditResult> {
    const root = resolve(input.repoRoot);
    return this.serialized({
      root,
      kind: "write",
      operation: async () => {
        const parsed = RenConfigRawSchema.safeParse(input.config);
        if (!parsed.success) return { ok: false, error: { code: "invalid_project_config" } };
        const content = `${JSON.stringify(parsed.data, null, 2)}\n`;
        if (Buffer.byteLength(content) > MAX_REN_CONFIG_BYTES) {
          return { ok: false, error: { code: "invalid_project_config" } };
        }
        const tempPath = join(
          root,
          `.${REN_CONFIG_FILE_NAME}.${process.pid}.${randomUUID()}.tmp`,
        );
        try {
          await writeFile(tempPath, content, { flag: "wx" });
          const savedStats = await stat(tempPath);
          const savedRevision = revision(savedStats);
          const { stats: currentStats } = await inspect(root);
          if (currentStats) admit(currentStats);
          const currentRevision = currentStats ? revision(currentStats) : null;
          if (!renConfigRevisionsEqual(currentRevision, input.expectedRevision)) {
            return { ok: false, error: { code: "stale_project_config", currentRevision } };
          }
          // Serialized against daemon edits. External writers still have the existing
          // optimistic stat/rename race; revision tokens remain mtime + size.
          await rename(tempPath, resolveRenConfigPath(root));
          // Remember what was saved without another read, so a late check right after the save
          // still has a config to show. A rename that changes ctime only costs the next check a reload.
          this.remember({
            root,
            snapshot: {
              fingerprint: fingerprint({ stats: savedStats }),
              edit: { ok: true, config: parsed.data, revision: savedRevision },
              runtime: { ok: true, config: RenConfigSchema.parse(input.config) },
            },
          });
          return { ok: true, config: parsed.data, revision: savedRevision };
        } catch {
          return { ok: false, error: { code: "write_failed" } };
        } finally {
          await rm(tempPath, { force: true }).catch(() => undefined);
        }
      },
    });
  }
}

function renConfigRevisionsEqual(
  left: RenConfigRevision | null,
  right: RenConfigRevision | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}
