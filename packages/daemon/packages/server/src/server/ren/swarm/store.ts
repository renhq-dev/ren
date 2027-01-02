import {
  lstatSync,
  mkdirSync,
  opendirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  type Dir,
} from "node:fs";
import { join, sep } from "node:path";
import type { RunOwner } from "../run-host.js";
import {
  checkpointRunDb,
  inTransaction,
  openRunDb,
  ownerParams,
  RUN_OWNER_FILTER,
  RunStatementCache,
  type RunDbCheckpointResult,
} from "../sqlite-store.js";
import { isRecord } from "@ren/protocol/ren/records";
import {
  SwarmMessageSchema,
  SwarmRunSchema,
  type SwarmMessage,
  type SwarmRun,
  type SwarmMessages,
} from "@ren/protocol/ren/swarm";

function serializeSnapshot(run: SwarmRun) {
  const { worktreeAvailable: _worktreeAvailable, ...persisted } = run;
  return JSON.stringify(persisted);
}

export interface SwarmPruneCandidate {
  id: string;
  owner: { kind: "local"; agentId: string } | { kind: "remote"; finishedAt: string };
  peerAgentIds: readonly string[];
}

export interface SwarmPruneOptions {
  limit?: number;
  scanLimit?: number;
  entryLimit?: number;
  afterRowId?: number;
}

export interface SwarmPruneResult {
  prunedRuns: number;
  removedPaths: number;
  removedEntries: number;
  scannedRuns: number;
  nextAfterRowId: number;
  done: boolean;
  checkpoint: RunDbCheckpointResult;
}

const DEFAULT_SWARM_ENTRY_LIMIT = 500;

interface SwarmSubtreeResume {
  runId: string;
  sub: "scratch" | "attachments";
  relDirs: string[];
  hadRemoval: boolean;
  hadFailure: boolean;
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function closeDirQuietly(dir: Dir): void {
  try {
    dir.closeSync();
  } catch {
    return;
  }
}

function tryRemoveEmptyDir(dirPath: string): "removed" | "missing" | "failed" {
  try {
    rmdirSync(dirPath);
    return "removed";
  } catch (error) {
    return isNotFoundError(error) ? "missing" : "failed";
  }
}

function tryUnlinkEntry(targetPath: string): "removed" | "missing" | "failed" {
  try {
    unlinkSync(targetPath);
    return "removed";
  } catch (error) {
    return isNotFoundError(error) ? "missing" : "failed";
  }
}

function stepDirectoryPrune(
  currentDir: string,
  relDirs: string[],
  budget: { remaining: number },
): {
  removedEntries: number;
  descended: boolean;
  reachedEnd: boolean;
  hadUnremovable: boolean;
} {
  let dir: Dir;
  try {
    dir = opendirSync(currentDir);
  } catch (error) {
    budget.remaining -= 1;
    return {
      removedEntries: 0,
      descended: false,
      reachedEnd: true,
      hadUnremovable: !isNotFoundError(error),
    };
  }

  let removedEntries = 0;
  let descended = false;
  let reachedEnd = false;
  let hadUnremovable = false;

  try {
    while (budget.remaining > 0) {
      const dirent = dir.readSync();
      if (dirent === null) {
        reachedEnd = true;
        break;
      }
      const childPath = join(currentDir, dirent.name);
      const childStat = lstatSync(childPath, { throwIfNoEntry: false });
      budget.remaining -= 1;
      if (!childStat) continue;
      if (childStat.isSymbolicLink() || !childStat.isDirectory()) {
        const outcome = tryUnlinkEntry(childPath);
        if (outcome === "removed") removedEntries += 1;
        else if (outcome === "failed") {
          hadUnremovable = true;
          break;
        }
      } else {
        relDirs.push(dirent.name);
        descended = true;
        break;
      }
    }
  } catch (error) {
    if (!isNotFoundError(error)) hadUnremovable = true;
    reachedEnd = true;
  } finally {
    closeDirQuietly(dir);
  }

  return { removedEntries, descended, reachedEnd, hadUnremovable };
}

function pruneSubtreeBounded(
  baseReal: string,
  subRoot: string,
  relDirs: string[],
  budget: { remaining: number },
): { removedEntries: number; complete: boolean; existed: boolean; failed: boolean } {
  let rootStat;
  try {
    rootStat = lstatSync(subRoot, { throwIfNoEntry: false });
  } catch {
    budget.remaining -= 1;
    relDirs.length = 0;
    return { removedEntries: 0, complete: true, existed: false, failed: true };
  }
  if (!rootStat) {
    relDirs.length = 0;
    return { removedEntries: 0, complete: true, existed: false, failed: false };
  }
  if (budget.remaining <= 0) {
    return { removedEntries: 0, complete: false, existed: true, failed: false };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    budget.remaining -= 1;
    relDirs.length = 0;
    const outcome = tryUnlinkEntry(subRoot);
    return {
      removedEntries: outcome === "removed" ? 1 : 0,
      complete: true,
      existed: outcome === "removed",
      failed: outcome === "failed",
    };
  }
  if (!isContainedDir(baseReal, subRoot)) {
    relDirs.length = 0;
    return { removedEntries: 0, complete: true, existed: false, failed: false };
  }

  let removedEntries = 0;

  while (budget.remaining > 0) {
    const currentDir = relDirs.length > 0 ? join(subRoot, ...relDirs) : subRoot;
    if (relDirs.length > 0 && !isContainedDir(baseReal, currentDir)) {
      budget.remaining -= 1;
      relDirs.pop();
      continue;
    }

    const step = stepDirectoryPrune(currentDir, relDirs, budget);
    removedEntries += step.removedEntries;

    if (step.hadUnremovable) {
      relDirs.length = 0;
      return { removedEntries, complete: true, existed: false, failed: true };
    }
    if (step.descended) continue;
    if (!step.reachedEnd) {
      return { removedEntries, complete: false, existed: true, failed: false };
    }

    budget.remaining -= 1;
    const dirOutcome = tryRemoveEmptyDir(currentDir);
    if (dirOutcome !== "failed") {
      if (dirOutcome === "removed") removedEntries += 1;
      if (relDirs.length === 0) {
        return {
          removedEntries,
          complete: true,
          existed: dirOutcome === "removed" || removedEntries > 0,
          failed: false,
        };
      }
      relDirs.pop();
    } else {
      relDirs.length = 0;
      return { removedEntries, complete: true, existed: false, failed: true };
    }
  }

  return { removedEntries, complete: false, existed: true, failed: false };
}

function resolveSwarmsBaseReal(directory: string): string | null {
  try {
    const stat = lstatSync(directory);
    return stat.isDirectory() && !stat.isSymbolicLink() ? realpathSync(directory) : null;
  } catch {
    return null;
  }
}

function pruneRunSubtrees(
  baseReal: string,
  runDir: string,
  runId: string,
  resuming: SwarmSubtreeResume | null,
  budget: { remaining: number },
): {
  removedPaths: number;
  removedEntries: number;
  hadRemoval: boolean;
  hadFailure: boolean;
  nextResume: SwarmSubtreeResume | null;
} {
  const subs: readonly ("scratch" | "attachments")[] =
    resuming?.sub === "attachments" ? ["attachments"] : ["scratch", "attachments"];
  let removedPaths = 0;
  let removedEntries = 0;
  let hadRemoval = resuming?.hadRemoval ?? false;
  let hadFailure = resuming?.hadFailure ?? false;

  for (const sub of subs) {
    const target = join(runDir, sub);
    const relDirs = resuming?.sub === sub ? resuming.relDirs : [];
    const outcome = pruneSubtreeBounded(baseReal, target, relDirs, budget);
    removedEntries += outcome.removedEntries;
    if (outcome.removedEntries > 0) hadRemoval = true;
    if (outcome.failed) {
      hadFailure = true;
      continue;
    }
    if (outcome.complete && outcome.existed) {
      removedPaths += 1;
      hadRemoval = true;
    }
    if (!outcome.complete) {
      return {
        removedPaths,
        removedEntries,
        hadRemoval,
        hadFailure,
        nextResume: { runId, sub, relDirs, hadRemoval, hadFailure },
      };
    }
  }

  return { removedPaths, removedEntries, hadRemoval, hadFailure, nextResume: null };
}

function extractPeerAgentIds(snapshotJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(snapshotJson);
    if (!isRecord(parsed) || !Array.isArray(parsed.peers)) return [];
    const ids: string[] = [];
    for (const peer of parsed.peers) {
      if (isRecord(peer) && typeof peer.agentId === "string") {
        ids.push(peer.agentId);
      }
    }
    return ids;
  } catch {
    return [];
  }
}

function isContainedDir(baseReal: string, target: string): boolean {
  try {
    const stat = lstatSync(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    const real = realpathSync(target);
    const prefix = baseReal.endsWith(sep) ? baseReal : `${baseReal}${sep}`;
    return real.startsWith(prefix);
  } catch {
    return false;
  }
}

export class SwarmStore {
  readonly directory: string;
  private readonly db;
  private readonly sql: RunStatementCache;
  private pruneResume: SwarmSubtreeResume | null = null;
  constructor(directory: string) {
    this.directory = directory;
    this.db = openRunDb(
      directory,
      `
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL, snapshot TEXT NOT NULL, wake INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS goals (
        run TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        goal TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        run TEXT REFERENCES runs(id) ON DELETE CASCADE, id INTEGER NOT NULL,
        sender TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY(run,id)
      );
    `,
    );
    this.sql = new RunStatementCache(this.db);
    inTransaction(this.db, () => {
      this.db.exec(`
        INSERT OR IGNORE INTO goals (run, goal)
        SELECT id, json_extract(snapshot, '$.goal')
        FROM runs
        WHERE typeof(json_extract(snapshot, '$.goal')) = 'text';
        UPDATE runs
        SET snapshot = json_remove(snapshot, '$.goal')
        WHERE json_extract(snapshot, '$.goal') IS NOT NULL;
      `);
    });
  }

  create(run: SwarmRun, goal: string) {
    for (const name of ["attachments", "scratch"])
      mkdirSync(join(this.directory, run.id, name), { recursive: true });
    inTransaction(this.db, () => {
      this.sql.run(
        "INSERT INTO runs (id,origin,snapshot) VALUES (?,?,?)",
        run.id,
        run.originAgentId,
        serializeSnapshot(run),
      );
      this.sql.run("INSERT INTO goals (run,goal) VALUES (?,?)", run.id, goal);
    });
  }

  list(agentId?: string, filter: "all" | "active" | "pending" = "all", serverId?: string) {
    const condition =
      filter === "all"
        ? "1"
        : filter === "pending"
          ? "wake=1"
          : "json_extract(snapshot,'$.status')='active'";
    return this.sql
      .all(
        `SELECT snapshot FROM runs WHERE ${condition} AND
      (${RUN_OWNER_FILTER} OR EXISTS (SELECT 1 FROM json_each(snapshot,'$.peers') WHERE json_extract(value,'$.agentId')=?))
      ORDER BY rowid DESC`,
        agentId ?? null,
        agentId ?? null,
        serverId ?? null,
        serverId ? null : (agentId ?? null),
      )
      .map((row) => SwarmRunSchema.parse(JSON.parse(String(row.snapshot))));
  }

  listByWorkspace(workspaceId: string) {
    return this.sql
      .all(
        "SELECT snapshot FROM runs WHERE json_extract(snapshot,'$.workspaceId')=? ORDER BY rowid DESC",
        workspaceId,
      )
      .map((row) => SwarmRunSchema.parse(JSON.parse(String(row.snapshot))));
  }

  get(id: string, owner?: RunOwner) {
    const row = this.sql.get(
      `SELECT snapshot FROM runs WHERE id=? AND ${RUN_OWNER_FILTER}`,
      id,
      ...ownerParams(owner),
    );
    if (!row) throw new Error("Unknown swarm");
    return SwarmRunSchema.parse(JSON.parse(String(row.snapshot)));
  }

  getGoal(id: string, origin?: string) {
    const row = this.sql.get(
      `SELECT COALESCE(g.goal, json_extract(r.snapshot, '$.goal'), '') AS goal
        FROM runs r
        LEFT JOIN goals g ON g.run = r.id
        WHERE r.id=? AND (? IS NULL OR r.origin=?)`,
      id,
      origin ?? null,
      origin ?? null,
    );
    if (!row) throw new Error("Unknown swarm");
    return String(row.goal);
  }

  save(run: SwarmRun, message?: SwarmMessage) {
    inTransaction(this.db, () => {
      if (message)
        this.sql.run(
          "INSERT INTO messages VALUES (?,?,?,?)",
          run.id,
          message.id,
          message.sender,
          JSON.stringify(message),
        );
      this.sql.run(
        "UPDATE runs SET snapshot=?,wake=? WHERE id=?",
        serializeSnapshot(run),
        Number(!run.originServerId && run.status !== "active"),
        run.id,
      );
    });
  }

  messages(runId: string, cursor = 0, limit = 50, exclude?: string): SwarmMessages {
    const rows = this.sql.all(
      "SELECT entry FROM messages WHERE run=? AND id>? AND (? IS NULL OR sender!=?) ORDER BY id LIMIT ?",
      runId,
      cursor,
      exclude ?? null,
      exclude ?? null,
      limit + 1,
    );
    const messages = rows
      .slice(0, limit)
      .map((row) => SwarmMessageSchema.parse(JSON.parse(String(row.entry))));
    return { messages, nextCursor: rows.length > limit ? (messages.at(-1)?.id ?? null) : null };
  }

  hasUnreadKind(
    runId: string,
    cursor: number,
    exclude: string,
    kinds: readonly SwarmMessage["kind"][],
  ) {
    if (!kinds.length) return false;
    const row = this.sql.get(
      "SELECT 1 FROM messages WHERE run=? AND id>? AND sender!=? AND json_extract(entry,'$.kind') IN (SELECT value FROM json_each(?)) LIMIT 1",
      runId,
      cursor,
      exclude,
      JSON.stringify(kinds),
    );
    return row !== undefined;
  }

  delivered(id: string) {
    this.sql.run("UPDATE runs SET wake=0 WHERE id=?", id);
  }

  delete(origin: string) {
    const rows = this.sql.all(
      "DELETE FROM runs WHERE origin=? AND json_extract(snapshot,'$.originServerId') IS NULL RETURNING id",
      origin,
    );
    const ids = rows.map((row) => String(row.id));
    for (const id of ids) rmSync(join(this.directory, id), { recursive: true, force: true });
    return ids;
  }

  pruneArtifacts(
    canPruneRun: (run: SwarmPruneCandidate) => boolean,
    options?: SwarmPruneOptions,
  ): SwarmPruneResult {
    const limit = Math.max(0, Math.floor(options?.limit ?? 100));
    const scanLimit = Math.max(0, Math.floor(options?.scanLimit ?? Math.max(limit * 4, 200)));
    const entryLimit = Math.max(0, Math.floor(options?.entryLimit ?? DEFAULT_SWARM_ENTRY_LIMIT));
    const afterRowId = Math.max(0, Math.floor(options?.afterRowId ?? 0));
    let prunedRuns = 0;
    let removedPaths = 0;
    let removedEntries = 0;
    let scannedRuns = 0;
    let nextAfterRowId = afterRowId;
    let done = true;
    const baseReal = resolveSwarmsBaseReal(this.directory);
    if (baseReal && limit > 0 && scanLimit > 0 && entryLimit > 0) {
      const rows = this.sql.all(
        "SELECT rowid AS row_id, id, origin, snapshot, json_extract(snapshot,'$.status') AS status, " +
          "json_extract(snapshot,'$.originServerId') AS server_id, json_extract(snapshot,'$.finishedAt') AS finished_at " +
          "FROM runs WHERE rowid > ? ORDER BY rowid ASC LIMIT ?",
        afterRowId,
        scanLimit,
      );
      const budget = { remaining: entryLimit };
      let stoppedEarly = false;
      for (const row of rows) {
        if (prunedRuns >= limit || budget.remaining <= 0) {
          stoppedEarly = true;
          break;
        }
        scannedRuns += 1;
        const rowId = Number(row.row_id);
        const id = String(row.id);
        if (row.status !== "finished" && row.status !== "stopped") {
          if (this.pruneResume?.runId === id) this.pruneResume = null;
          nextAfterRowId = rowId;
          continue;
        }
        const owner: SwarmPruneCandidate["owner"] =
          row.server_id === null
            ? { kind: "local", agentId: String(row.origin) }
            : { kind: "remote", finishedAt: String(row.finished_at) };
        const peerAgentIds = extractPeerAgentIds(String(row.snapshot));
        const runDir = join(this.directory, id);
        if (!canPruneRun({ id, owner, peerAgentIds }) || !isContainedDir(baseReal, runDir)) {
          if (this.pruneResume?.runId === id) this.pruneResume = null;
          nextAfterRowId = rowId;
          continue;
        }

        const resuming = this.pruneResume?.runId === id ? this.pruneResume : null;
        this.pruneResume = null;
        const runResult = pruneRunSubtrees(baseReal, runDir, id, resuming, budget);
        removedPaths += runResult.removedPaths;
        removedEntries += runResult.removedEntries;
        if (runResult.nextResume) {
          this.pruneResume = runResult.nextResume;
          stoppedEarly = true;
          break;
        }

        if (!runResult.hadFailure && runResult.hadRemoval) prunedRuns += 1;
        tryRemoveEmptyDir(runDir);
        nextAfterRowId = rowId;
      }
      done = !stoppedEarly && rows.length < scanLimit;
    }
    const checkpoint = checkpointRunDb(this.db);
    return {
      prunedRuns,
      removedPaths,
      removedEntries,
      scannedRuns,
      nextAfterRowId,
      done,
      checkpoint,
    };
  }

  close() {
    this.sql.clear();
    this.db.close();
  }
}
