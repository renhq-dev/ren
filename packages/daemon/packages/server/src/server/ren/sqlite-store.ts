import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import type { RunOwner } from "./run-host.js";

export const RUN_OWNER_FILTER =
  "(? IS NULL OR (origin=? AND json_extract(snapshot,'$.originServerId') IS ?))";

export function ownerParams(owner?: RunOwner) {
  const id = typeof owner === "string" ? owner : (owner?.originAgentId ?? null);
  return [id, id, typeof owner === "object" ? owner.originServerId : null] as const;
}

const RUN_DB_BUSY_TIMEOUT_MS = 5000;
const STATEMENT_CACHE_MAX_ENTRIES = 64;
const STATEMENT_CACHE_MAX_PARAM_BYTES = 64 * 1024;

export function openRunDb(directory: string, schema: string) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "runs.sqlite"), {
    timeout: RUN_DB_BUSY_TIMEOUT_MS,
  });
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA foreign_keys=ON;
    PRAGMA temp_store=MEMORY;
    PRAGMA busy_timeout=${RUN_DB_BUSY_TIMEOUT_MS};
    ${schema}
    CREATE INDEX IF NOT EXISTS by_origin ON runs(origin);
  `);
  return db;
}

function exceedsParamBudget(params: readonly SQLInputValue[]): boolean {
  let maxPossibleBytes = 0;
  for (const param of params) {
    if (typeof param === "string") {
      if (param.length > STATEMENT_CACHE_MAX_PARAM_BYTES) return true;
      maxPossibleBytes += param.length * 3;
    } else if (ArrayBuffer.isView(param)) {
      if (param.byteLength > STATEMENT_CACHE_MAX_PARAM_BYTES) return true;
      maxPossibleBytes += param.byteLength;
    }
  }
  if (maxPossibleBytes <= STATEMENT_CACHE_MAX_PARAM_BYTES) return false;
  let exactBytes = 0;
  for (const param of params) {
    if (typeof param === "string") {
      exactBytes += Buffer.byteLength(param, "utf8");
    } else if (ArrayBuffer.isView(param)) {
      exactBytes += param.byteLength;
    }
    if (exactBytes > STATEMENT_CACHE_MAX_PARAM_BYTES) return true;
  }
  return false;
}

export class RunStatementCache {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(sql: string, ...params: SQLInputValue[]) {
    return this.execute(sql, params, (stmt) => stmt.get(...params));
  }

  all(sql: string, ...params: SQLInputValue[]) {
    return this.execute(sql, params, (stmt) => stmt.all(...params));
  }

  run(sql: string, ...params: SQLInputValue[]) {
    return this.execute(sql, params, (stmt) => stmt.run(...params));
  }

  clear(): void {
    this.statements.clear();
  }

  private execute<T>(
    sql: string,
    params: readonly SQLInputValue[],
    invoke: (stmt: StatementSync) => T,
  ): T {
    if (exceedsParamBudget(params)) {
      return invoke(this.db.prepare(sql));
    }
    let stmt = this.statements.get(sql);
    if (stmt) {
      this.statements.delete(sql);
    } else {
      stmt = this.db.prepare(sql);
      if (this.statements.size >= STATEMENT_CACHE_MAX_ENTRIES) {
        const oldest = this.statements.keys().next();
        if (!oldest.done) this.statements.delete(oldest.value);
      }
    }
    this.statements.set(sql, stmt);
    try {
      return invoke(stmt);
    } catch (error) {
      if (this.statements.get(sql) === stmt) this.statements.delete(sql);
      throw error;
    }
  }
}

export function inTransaction(db: DatabaseSync, write: () => void) {
  db.exec("BEGIN");
  try {
    write();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export interface RunDbCheckpointResult {
  busy: number;
  log: number;
  checkpointed: number;
}

export function checkpointRunDb(db: DatabaseSync): RunDbCheckpointResult {
  const row = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() as
    | { busy?: number; log?: number; checkpointed?: number }
    | undefined;
  return {
    busy: row?.busy ?? 0,
    log: row?.log ?? 0,
    checkpointed: row?.checkpointed ?? 0,
  };
}
