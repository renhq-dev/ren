import { lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { join, sep } from "node:path";
import {
  checkpointRunDb,
  inTransaction,
  openRunDb,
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
  origin: string;
  peerAgentIds: readonly string[];
}

export interface SwarmPruneResult {
  prunedRuns: number;
  removedPaths: number;
  scannedRuns: number;
  nextAfterRowId: number;
  done: boolean;
  checkpoint: RunDbCheckpointResult;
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
      this.db
        .prepare("INSERT INTO runs (id,origin,snapshot) VALUES (?,?,?)")
        .run(run.id, run.originAgentId, serializeSnapshot(run));
      this.db.prepare("INSERT INTO goals (run,goal) VALUES (?,?)").run(run.id, goal);
    });
  }

  list(agentId?: string, filter: "all" | "active" | "pending" = "all") {
    const condition =
      filter === "all"
        ? "1"
        : filter === "pending"
          ? "wake=1"
          : "json_extract(snapshot,'$.status')='active'";
    return this.db
      .prepare(`SELECT snapshot FROM runs WHERE ${condition} AND
      (? IS NULL OR origin=? OR EXISTS (SELECT 1 FROM json_each(snapshot,'$.peers') WHERE json_extract(value,'$.agentId')=?))
      ORDER BY rowid DESC`)
      .all(agentId ?? null, agentId ?? null, agentId ?? null)
      .map((row) => SwarmRunSchema.parse(JSON.parse(String(row.snapshot))));
  }

  listByWorkspace(workspaceId: string) {
    return this.db
      .prepare(
        "SELECT snapshot FROM runs WHERE json_extract(snapshot,'$.workspaceId')=? ORDER BY rowid DESC",
      )
      .all(workspaceId)
      .map((row) => SwarmRunSchema.parse(JSON.parse(String(row.snapshot))));
  }

  get(id: string, origin?: string) {
    const row = this.db
      .prepare("SELECT snapshot FROM runs WHERE id=? AND (? IS NULL OR origin=?)")
      .get(id, origin ?? null, origin ?? null);
    if (!row) throw new Error("Unknown swarm");
    return SwarmRunSchema.parse(JSON.parse(String(row.snapshot)));
  }

  getGoal(id: string, origin?: string) {
    const row = this.db
      .prepare(
        `SELECT COALESCE(g.goal, json_extract(r.snapshot, '$.goal'), '') AS goal
        FROM runs r
        LEFT JOIN goals g ON g.run = r.id
        WHERE r.id=? AND (? IS NULL OR r.origin=?)`,
      )
      .get(id, origin ?? null, origin ?? null);
    if (!row) throw new Error("Unknown swarm");
    return String(row.goal);
  }

  save(run: SwarmRun, message?: SwarmMessage) {
    inTransaction(this.db, () => {
      if (message)
        this.db
          .prepare("INSERT INTO messages VALUES (?,?,?,?)")
          .run(run.id, message.id, message.sender, JSON.stringify(message));
      this.db
        .prepare("UPDATE runs SET snapshot=?,wake=? WHERE id=?")
        .run(serializeSnapshot(run), Number(run.status !== "active"), run.id);
    });
  }

  messages(runId: string, cursor = 0, limit = 50, exclude?: string): SwarmMessages {
    const rows = this.db
      .prepare(
        "SELECT entry FROM messages WHERE run=? AND id>? AND (? IS NULL OR sender!=?) ORDER BY id LIMIT ?",
      )
      .all(runId, cursor, exclude ?? null, exclude ?? null, limit + 1);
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
    const placeholders = kinds.map(() => "?").join(",");
    const row = this.db
      .prepare(
        `SELECT 1 FROM messages WHERE run=? AND id>? AND sender!=? AND json_extract(entry,'$.kind') IN (${placeholders}) LIMIT 1`,
      )
      .get(runId, cursor, exclude, ...kinds);
    return row !== undefined;
  }

  delivered(id: string) {
    this.db.prepare("UPDATE runs SET wake=0 WHERE id=?").run(id);
  }

  delete(origin: string) {
    const rows = this.db.prepare("DELETE FROM runs WHERE origin=? RETURNING id").all(origin);
    const ids = rows.map((row) => String(row.id));
    for (const id of ids) rmSync(join(this.directory, id), { recursive: true, force: true });
    return ids;
  }

  pruneArtifacts(
    canPruneRun: (run: SwarmPruneCandidate) => boolean,
    options?: { limit?: number; scanLimit?: number; afterRowId?: number },
  ): SwarmPruneResult {
    const limit = Math.max(0, Math.floor(options?.limit ?? 100));
    const scanLimit = Math.max(0, Math.floor(options?.scanLimit ?? Math.max(limit * 4, 200)));
    const afterRowId = Math.max(0, Math.floor(options?.afterRowId ?? 0));
    let prunedRuns = 0;
    let removedPaths = 0;
    let scannedRuns = 0;
    let nextAfterRowId = afterRowId;
    let done = true;
    let baseReal: string | null = null;
    try {
      const stat = lstatSync(this.directory);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        baseReal = realpathSync(this.directory);
      }
    } catch {
      baseReal = null;
    }
    if (baseReal && limit > 0 && scanLimit > 0) {
      const rows = this.db
        .prepare(
          "SELECT rowid AS row_id, id, origin, snapshot FROM runs " +
            "WHERE rowid > ? AND json_extract(snapshot,'$.status')!='active' " +
            "ORDER BY rowid ASC LIMIT ?",
        )
        .all(afterRowId, scanLimit);
      let stoppedEarly = false;
      for (const row of rows) {
        if (prunedRuns >= limit) {
          stoppedEarly = true;
          break;
        }
        scannedRuns += 1;
        nextAfterRowId = Number(row.row_id);
        const id = String(row.id);
        const origin = String(row.origin);
        const peerAgentIds = extractPeerAgentIds(String(row.snapshot));
        if (!canPruneRun({ id, origin, peerAgentIds })) continue;
        const runDir = join(this.directory, id);
        if (!isContainedDir(baseReal, runDir)) continue;
        let removedForRun = 0;
        for (const sub of ["scratch", "attachments"]) {
          const target = join(runDir, sub);
          if (lstatSync(target, { throwIfNoEntry: false }) === undefined) continue;
          rmSync(target, { recursive: true, force: true });
          removedForRun += 1;
        }
        if (removedForRun > 0) {
          prunedRuns += 1;
          removedPaths += removedForRun;
        }
        try {
          if (readdirSync(runDir).length === 0) rmdirSync(runDir);
        } catch {
          continue;
        }
      }
      done = !stoppedEarly && rows.length < scanLimit;
    }
    const checkpoint = checkpointRunDb(this.db);
    return { prunedRuns, removedPaths, scannedRuns, nextAfterRowId, done, checkpoint };
  }

  close() {
    this.db.close();
  }
}
