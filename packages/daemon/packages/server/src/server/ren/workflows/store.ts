import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  WorkflowHistoryEntrySchema,
  WorkflowRunSchema,
  type WorkflowHistory,
  type WorkflowHistoryEntry,
  type WorkflowRun,
} from "@ren/protocol/ren/workflows";
import { finish } from "./view.js";
import { WorkflowError } from "./scripts.js";

const ProgramSchema = z.object({
  script: z.string(),
  hash: z.string(),
  args: z.unknown(),
  workspaceId: z.string().optional(),
});
export type Program = z.output<typeof ProgramSchema>;

export type CallEntry = Extract<WorkflowHistoryEntry, { kind: "call" }>;

export class WorkflowStore {
  private db: DatabaseSync;
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(join(directory, "runs.sqlite"));
    this.db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL, program TEXT NOT NULL,
        snapshot TEXT NOT NULL, wake INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS by_origin ON runs(origin);
      CREATE TABLE IF NOT EXISTS history (
        seq INTEGER PRIMARY KEY, run TEXT REFERENCES runs(id) ON DELETE CASCADE,
        idx INTEGER, cacheKey TEXT, entry TEXT NOT NULL, UNIQUE(run,idx)
      );
    `);
    for (const run of this.list(undefined, "json_extract(snapshot,'$.status')='running'")) {
      finish(run, "interrupted", `Daemon restarted during ${run.phase ?? run.name}`);
      this.save(run);
    }
  }

  create(run: WorkflowRun, program: Program) {
    this.db
      .prepare("INSERT INTO runs (id,origin,program,snapshot) VALUES (?,?,?,?)")
      .run(run.id, run.originAgentId, JSON.stringify(program), JSON.stringify(run));
  }

  list(agentId?: string, filter = "1"): WorkflowRun[] {
    return this.db
      .prepare(
        `SELECT snapshot FROM runs WHERE ${filter} AND (? IS NULL OR origin=?) ORDER BY rowid DESC`,
      )
      .all(agentId ?? null, agentId ?? null)
      .map((row) => WorkflowRunSchema.parse(JSON.parse(String(row.snapshot))));
  }

  get(id: string, agentId?: string): WorkflowRun {
    const row = this.db
      .prepare("SELECT snapshot FROM runs WHERE id=? AND (? IS NULL OR origin=?)")
      .get(id, agentId ?? null, agentId ?? null);
    if (!row) throw new WorkflowError("UNKNOWN_RUN", id);
    return WorkflowRunSchema.parse(JSON.parse(String(row.snapshot)));
  }

  program(id: string): Program {
    return ProgramSchema.parse(
      JSON.parse(String(this.db.prepare("SELECT program FROM runs WHERE id=?").get(id)?.program)),
    );
  }

  save(run: WorkflowRun, entry?: WorkflowHistoryEntry, key?: string) {
    this.db.exec("BEGIN");
    try {
      if (entry) {
        this.db
          .prepare(`INSERT INTO history (run,idx,cacheKey,entry) VALUES (?,?,?,?)
          ON CONFLICT(run,idx) DO UPDATE SET entry=excluded.entry`)
          .run(
            run.id,
            entry.kind === "call" ? entry.callIndex : null,
            key ?? null,
            JSON.stringify(entry),
          );
      }
      this.db
        .prepare("UPDATE runs SET snapshot=?, wake=? WHERE id=?")
        .run(JSON.stringify(run), Number(run.status !== "running"), run.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  cached(id: string, index: number, key: string): CallEntry | undefined {
    const row = this.db
      .prepare("SELECT entry FROM history WHERE run=? AND idx=? AND cacheKey=?")
      .get(id, index, key);
    if (!row) return undefined;
    const entry = WorkflowHistoryEntrySchema.parse(JSON.parse(String(row.entry)));
    return entry.kind === "call" && entry.status === "succeeded" ? entry : undefined;
  }

  history(run: WorkflowRun, cursor = 0, limit = 10, includePrompts = false): WorkflowHistory {
    const rows = this.db
      .prepare("SELECT seq,entry FROM history WHERE run=? AND seq>? ORDER BY seq LIMIT ?")
      .all(run.id, cursor, limit + 1);
    const entries = rows.slice(0, limit).map((row) => {
      const entry = WorkflowHistoryEntrySchema.parse(JSON.parse(String(row.entry)));
      if (entry.kind !== "call") return entry;
      const merged = { ...entry, ...run.calls.find((c) => c.callIndex === entry.callIndex) };
      if (!includePrompts) {
        delete merged.prompt;
        delete merged.options;
      }
      return merged;
    });
    return { entries, nextCursor: rows.length > limit ? Number(rows.at(limit - 1)?.seq) : null };
  }

  delivered(id: string) {
    this.db.prepare("UPDATE runs SET wake=0 WHERE id=?").run(id);
  }

  delete(agentId: string) {
    this.db.prepare("DELETE FROM runs WHERE origin=?").run(agentId);
  }

  close() {
    this.db.close();
  }
}
