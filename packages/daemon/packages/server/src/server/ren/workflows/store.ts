import {
  checkpointRunDb,
  inTransaction,
  openRunDb,
  ownerParams,
  RUN_OWNER_FILTER,
  RunStatementCache,
  type RunDbCheckpointResult,
} from "../sqlite-store.js";
import { z } from "zod";
import {
  WorkflowHistoryEntrySchema,
  WorkflowRunSchema,
  type WorkflowHistory,
  type WorkflowHistoryEntry,
  type WorkflowRun,
} from "@ren/protocol/ren/workflows";
import { finish } from "./view.js";
import { RunError, type RunOwner } from "../run-host.js";

const StoredProgramSchema = z.object({
  script: z.string().optional(),
  hash: z.string(),
  args: z.unknown(),
  workspaceId: z.string().optional(),
});
export type Program = Omit<z.output<typeof StoredProgramSchema>, "script"> & {
  script: string;
};

export type CallEntry = Extract<WorkflowHistoryEntry, { kind: "call" }>;

const MIN_PREFIX_LENGTH = 8;

export type ArchivedOriginLookup = (originAgentIds: readonly string[]) => ReadonlySet<string>;

export interface WorkflowPruneOptions {
  limit?: number;
  scanLimit?: number;
  afterRowId?: number;
  remoteCutoffMs?: number;
}

const LIVE_RUN =
  "json_extract(snapshot,'$.status') IN ('running','interrupted','failed','stopped') AND json_extract(program,'$.expired') IS NULL";
const REMOTE_WITH_FILES =
  LIVE_RUN +
  " AND json_extract(snapshot,'$.originServerId') IS NOT NULL AND json_array_length(snapshot,'$.files') > 0";

export interface WorkflowHistoryPruneResult {
  prunedRuns: number;
  removedHistoryRows: number;
  scannedRuns: number;
  nextAfterRowId: number;
  done: boolean;
  checkpoint: RunDbCheckpointResult;
}

export class WorkflowStore {
  private readonly db;
  private readonly sql: RunStatementCache;
  constructor(directory: string) {
    this.db = openRunDb(
      directory,
      `
      CREATE TABLE IF NOT EXISTS scripts (
        hash TEXT PRIMARY KEY, script TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL, program TEXT NOT NULL,
        snapshot TEXT NOT NULL, wake INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS workflow_files ON runs(json_extract(program,'$.expired')) WHERE ${REMOTE_WITH_FILES};
      CREATE INDEX IF NOT EXISTS workflow_live_origin ON runs(origin) WHERE ${LIVE_RUN};
      CREATE INDEX IF NOT EXISTS workflow_running_resume ON runs(json_extract(snapshot,'$.resumeRunId'))
        WHERE json_extract(snapshot,'$.status')='running';
      CREATE TABLE IF NOT EXISTS history (
        seq INTEGER PRIMARY KEY, run TEXT REFERENCES runs(id) ON DELETE CASCADE,
        idx INTEGER, cacheKey TEXT, entry TEXT NOT NULL, UNIQUE(run,idx)
      );
    `,
    );
    this.sql = new RunStatementCache(this.db);
    for (const run of this.list(undefined, "json_extract(snapshot,'$.status')='running'")) {
      finish(run, "interrupted", `Daemon restarted during ${run.phase ?? run.name}`);
      this.save(run);
    }
  }

  create(run: WorkflowRun, program: Program) {
    const { script, ...meta } = program;
    inTransaction(this.db, () => {
      if (run.resumeRunId) this.requireProgram(run.resumeRunId);
      this.sql.run(
        "INSERT OR IGNORE INTO scripts (hash,script) VALUES (?,?)",
        program.hash,
        script,
      );
      this.sql.run(
        "INSERT INTO runs (id,origin,program,snapshot) VALUES (?,?,?,?)",
        run.id,
        run.originAgentId,
        JSON.stringify(meta),
        JSON.stringify(run),
      );
    });
  }

  list(agentId?: string, filter = "1", serverId?: string): WorkflowRun[] {
    return this.sql
      .all(
        `SELECT snapshot FROM runs WHERE ${filter} AND ${RUN_OWNER_FILTER} ORDER BY rowid DESC`,
        agentId ?? null,
        agentId ?? null,
        serverId ?? null,
      )
      .map((row) => WorkflowRunSchema.parse(JSON.parse(String(row.snapshot))));
  }

  get(id: string, owner?: RunOwner): WorkflowRun {
    const exact = this.sql.get(
      `SELECT snapshot FROM runs WHERE id=? AND ${RUN_OWNER_FILTER}`,
      id,
      ...ownerParams(owner),
    );
    if (exact) return WorkflowRunSchema.parse(JSON.parse(String(exact.snapshot)));
    if (id.length >= MIN_PREFIX_LENGTH) {
      const matches = this.sql.all(
        `SELECT snapshot FROM runs WHERE substr(id,1,length(?))=? AND ${RUN_OWNER_FILTER} LIMIT 2`,
        id,
        id,
        ...ownerParams(owner),
      );
      if (matches.length === 1) {
        const match = matches.at(0);
        if (match) return WorkflowRunSchema.parse(JSON.parse(String(match.snapshot)));
      }
      if (matches.length > 1) {
        throw new RunError(
          "AMBIGUOUS_RUN",
          `${id} matches multiple runs. Call list_workflows to see full runIds.`,
        );
      }
    }
    throw new RunError("UNKNOWN_RUN", `${id}. Call list_workflows to see valid runIds.`);
  }

  private requireProgram(id: string) {
    const row = this.sql.get(
      "SELECT program FROM runs WHERE id=? AND json_extract(program,'$.expired') IS NULL",
      id,
    );
    if (!row) throw new RunError("NOT_RESUMABLE", "Workflow replay expired");
    return String(row.program);
  }

  program(id: string): Program {
    const stored = StoredProgramSchema.parse(JSON.parse(this.requireProgram(id)));
    if (stored.script !== undefined) return { ...stored, script: stored.script };
    const scriptRow = this.sql.get("SELECT script FROM scripts WHERE hash=?", stored.hash);
    if (!scriptRow || typeof scriptRow.script !== "string") {
      throw new Error(`Missing workflow script for hash ${stored.hash}`);
    }
    return { ...stored, script: scriptRow.script };
  }

  save(run: WorkflowRun, entry?: WorkflowHistoryEntry, key?: string) {
    inTransaction(this.db, () => {
      if (entry) {
        this.sql.run(
          `INSERT INTO history (run,idx,cacheKey,entry) VALUES (?,?,?,?)
          ON CONFLICT(run,idx) DO UPDATE SET entry=excluded.entry`,
          run.id,
          entry.kind === "call" ? entry.callIndex : null,
          key ?? null,
          JSON.stringify(entry),
        );
      }
      this.sql.run(
        "UPDATE runs SET snapshot=?, wake=? WHERE id=?",
        JSON.stringify(run),
        Number(!run.originServerId && run.status !== "running"),
        run.id,
      );
    });
  }

  cached(id: string, index: number, key: string): CallEntry | undefined {
    const row = this.sql.get(
      "SELECT entry FROM history WHERE run=? AND idx=? AND cacheKey=?",
      id,
      index,
      key,
    );
    if (!row) return undefined;
    const entry = WorkflowHistoryEntrySchema.parse(JSON.parse(String(row.entry)));
    return entry.kind === "call" && entry.status === "succeeded" ? entry : undefined;
  }

  history(run: WorkflowRun, cursor = 0, limit = 10, includePrompts = false): WorkflowHistory {
    const rows = this.sql.all(
      "SELECT seq,entry FROM history WHERE run=? AND seq>? ORDER BY seq LIMIT ?",
      run.id,
      cursor,
      limit + 1,
    );
    if (rows.length === 0) return { entries: [], nextCursor: null };
    const callsByIndex = new Map<number, WorkflowRun["calls"][number]>();
    for (const call of run.calls) {
      if (!callsByIndex.has(call.callIndex)) callsByIndex.set(call.callIndex, call);
    }
    const entries = rows.slice(0, limit).map((row) => {
      const entry = WorkflowHistoryEntrySchema.parse(JSON.parse(String(row.entry)));
      if (entry.kind !== "call") return entry;
      const merged = { ...entry, ...callsByIndex.get(entry.callIndex) };
      if (!includePrompts) {
        delete merged.prompt;
        delete merged.options;
      }
      return merged;
    });
    return { entries, nextCursor: rows.length > limit ? Number(rows.at(limit - 1)?.seq) : null };
  }

  delivered(id: string) {
    this.sql.run("UPDATE runs SET wake=0 WHERE id=?", id);
  }

  delete(agentId: string) {
    inTransaction(this.db, () => {
      this.sql.run(
        "DELETE FROM runs WHERE origin=? AND json_extract(snapshot,'$.originServerId') IS NULL",
        agentId,
      );
      this.sql.run(
        "DELETE FROM scripts WHERE NOT EXISTS (SELECT 1 FROM runs WHERE json_extract(runs.program,'$.hash')=scripts.hash)",
      );
    });
  }

  fileReferences(afterRowId: number, limit: number) {
    return this.sql
      .all(
        `SELECT rowid AS row_id, json_extract(snapshot,'$.files') AS files FROM runs
         WHERE ${REMOTE_WITH_FILES} AND rowid > ? ORDER BY rowid LIMIT ?`,
        afterRowId,
        limit,
      )
      .map((row) => ({ rowId: Number(row.row_id), files: String(row.files) }));
  }

  pruneHistory(
    findArchivedOrigins: ArchivedOriginLookup,
    options?: WorkflowPruneOptions,
    archiveWorkers?: (ids: string[]) => void,
  ): WorkflowHistoryPruneResult {
    const limit = Math.max(0, Math.floor(options?.limit ?? 200));
    const scanLimit = Math.max(0, Math.floor(options?.scanLimit ?? Math.max(limit * 4, 400)));
    const afterRowId = Math.max(0, Math.floor(options?.afterRowId ?? 0));
    const ids: string[] = [];
    const expired: string[] = [];
    let scannedRuns = 0;
    let nextAfterRowId = afterRowId;
    let done = true;
    if (limit > 0 && scanLimit > 0) {
      const rows = this.sql.all(
        `SELECT r.rowid AS row_id, r.id, r.origin,
          json_extract(r.snapshot,'$.status') AS status,
          json_extract(r.snapshot,'$.originServerId') AS server_id,
          json_extract(r.snapshot,'$.finishedAt') AS finished_at,
          json_extract(r.program,'$.expired') AS expired,
          EXISTS (SELECT 1 FROM history h WHERE h.run = r.id) AS has_history,
          r.id IN (SELECT json_extract(snapshot,'$.resumeRunId') FROM runs
            WHERE json_extract(snapshot,'$.status')='running') AS replaying
          FROM runs r WHERE r.rowid > ? ORDER BY r.rowid ASC LIMIT ?`,
        afterRowId,
        scanLimit,
      );
      const candidateOrigins = new Set<string>();
      for (const row of rows) {
        if (row.server_id !== null || row.status === "running" || !row.has_history) continue;
        candidateOrigins.add(String(row.origin));
      }
      const archivedOrigins =
        candidateOrigins.size > 0 ? findArchivedOrigins([...candidateOrigins]) : new Set<string>();
      let stoppedEarly = false;
      for (const row of rows) {
        if (ids.length >= limit) {
          stoppedEarly = true;
          break;
        }
        scannedRuns += 1;
        nextAfterRowId = Number(row.row_id);
        if (row.status === "running" || row.replaying) continue;
        if (row.server_id === null) {
          if (row.has_history && archivedOrigins.has(String(row.origin))) ids.push(String(row.id));
        } else if (
          options?.remoteCutoffMs !== undefined &&
          !row.expired &&
          Date.parse(String(row.finished_at)) <= options.remoteCutoffMs
        ) {
          if (row.status === "failed" || row.status === "interrupted" || row.status === "stopped") {
            expired.push(String(row.id));
          } else if (row.status !== "succeeded" || !row.has_history) continue;
          ids.push(String(row.id));
        }
      }
      done = !stoppedEarly && rows.length < scanLimit;
    }
    let removedHistoryRows = 0;
    if (ids.length > 0) {
      inTransaction(this.db, () => {
        if (expired.length) {
          this.sql.run(
            "UPDATE runs SET program=json_set(program,'$.expired',1) WHERE id IN (SELECT value FROM json_each(?))",
            JSON.stringify(expired),
          );
        }
        removedHistoryRows = Number(
          this.sql.run(
            "DELETE FROM history WHERE run IN (SELECT value FROM json_each(?))",
            JSON.stringify(ids),
          ).changes,
        );
      });
    }
    if (expired.length && archiveWorkers) {
      const workers = this.sql.all(
        `WITH expired_runs AS (SELECT origin, snapshot FROM runs WHERE id IN (SELECT value FROM json_each(?)))
         SELECT json_extract(c.value,'$.childThreadId') AS worker FROM expired_runs, json_each(snapshot,'$.calls') c
         EXCEPT
         SELECT json_extract(c.value,'$.childThreadId') FROM runs, json_each(snapshot,'$.calls') c
         WHERE origin IN (SELECT origin FROM expired_runs) AND ${LIVE_RUN}`,
        JSON.stringify(expired),
      );
      archiveWorkers(workers.flatMap(({ worker }) => (typeof worker === "string" ? [worker] : [])));
    }
    const checkpoint = checkpointRunDb(this.db);
    return {
      prunedRuns: ids.length,
      removedHistoryRows,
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
