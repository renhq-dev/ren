import type * as NodeSqlite from "node:sqlite";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

export const SQLITE_BUSY_TIMEOUT_MS = 5000;
export const SQLITE_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;
export const SQLITE_CACHE_SIZE_KIB = -32_000;
export const SQLITE_MMAP_SIZE_BYTES = 128 * 1024 * 1024;
export const SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES = 64 * 1024;

export interface SqliteWalCheckpointResult {
  busy: number;
  log: number;
  checkpointed: number;
}

export interface PreparedSqliteStatement {
  statement: StatementSync;
  cached: boolean;
}

export function isSqliteFilePath(dbPath: string): boolean {
  return dbPath !== ":memory:" && dbPath !== "";
}

function loadNodeSqlite(): typeof NodeSqlite {
  const sqlite =
    typeof process.getBuiltinModule === "function"
      ? process.getBuiltinModule("node:sqlite")
      : undefined;
  if (!sqlite) {
    throw new Error(`node:sqlite is unavailable in Node ${process.versions.node}; use >= 22.16`);
  }
  return sqlite;
}

function assertSqliteSupported(connection: DatabaseSync): void {
  if (typeof connection.isTransaction !== "boolean") {
    throw new Error(`node:sqlite in Node ${process.versions.node} is too old; use >= 22.16`);
  }
}

export function closeSqliteQuietly(connection: DatabaseSync): void {
  try {
    connection.close();
  } catch {
    return;
  }
}

export function openSqliteConnection(
  dbPath: string,
  options?: { readOnly?: boolean; timeoutMs?: number },
): DatabaseSync {
  const sqlite = loadNodeSqlite();
  const timeout = options?.timeoutMs ?? SQLITE_BUSY_TIMEOUT_MS;
  const connection = new sqlite.DatabaseSync(dbPath, {
    timeout,
    ...(options?.readOnly ? { readOnly: true } : {}),
  });
  try {
    assertSqliteSupported(connection);
  } catch (error) {
    closeSqliteQuietly(connection);
    throw error;
  }
  return connection;
}

export function configureSqliteRwPragmas(
  connection: DatabaseSync,
  options: { isFile: boolean; busyTimeoutMs?: number },
): { journalMode: string } {
  const pageCountRow = connection.prepare("PRAGMA page_count").get();
  if (pageCountRow?.page_count === 0) {
    connection.exec("PRAGMA auto_vacuum = INCREMENTAL");
  }
  const journalRow = connection.prepare("PRAGMA journal_mode = WAL").get();
  const journalMode =
    typeof journalRow?.journal_mode === "string" ? journalRow.journal_mode.toLowerCase() : "";
  const busyTimeoutMs = options.busyTimeoutMs ?? SQLITE_BUSY_TIMEOUT_MS;
  const pragmas = [
    "PRAGMA synchronous = NORMAL",
    "PRAGMA checkpoint_fullfsync = ON",
    "PRAGMA foreign_keys = ON",
    "PRAGMA temp_store = MEMORY",
    `PRAGMA busy_timeout = ${busyTimeoutMs}`,
    `PRAGMA journal_size_limit = ${SQLITE_JOURNAL_SIZE_LIMIT_BYTES}`,
    `PRAGMA cache_size = ${SQLITE_CACHE_SIZE_KIB}`,
    ...(options.isFile ? [`PRAGMA mmap_size = ${SQLITE_MMAP_SIZE_BYTES}`] : []),
  ];
  connection.exec(pragmas.join(";"));
  return { journalMode };
}

export function exceedsStatementCacheParamBudget(params: readonly SQLInputValue[]): boolean {
  let maxPossibleBytes = 0;
  for (const param of params) {
    if (typeof param === "string") {
      if (param.length > SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES) return true;
      maxPossibleBytes += param.length * 3;
    } else if (ArrayBuffer.isView(param)) {
      if (param.byteLength > SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES) return true;
      maxPossibleBytes += param.byteLength;
    }
  }
  if (maxPossibleBytes <= SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES) return false;
  let exactBytes = 0;
  for (const param of params) {
    if (typeof param === "string") {
      exactBytes += Buffer.byteLength(param, "utf8");
    } else if (ArrayBuffer.isView(param)) {
      exactBytes += param.byteLength;
    }
    if (exactBytes > SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES) return true;
  }
  return false;
}

export class SqliteStatementCache {
  private readonly statements = new Map<string, StatementSync>();
  private readonly iterating = new Set<StatementSync>();
  private readonly connection: DatabaseSync;
  private readonly maxEntries: number;

  constructor(connection: DatabaseSync, maxEntries: number) {
    this.connection = connection;
    this.maxEntries = maxEntries;
  }

  prepare(sql: string, params: readonly SQLInputValue[]): PreparedSqliteStatement {
    if (exceedsStatementCacheParamBudget(params)) {
      return { statement: this.connection.prepare(sql), cached: false };
    }
    const existing = this.statements.get(sql);
    if (existing) {
      if (this.iterating.has(existing)) {
        throw new Error(`A statement is already iterating: ${sql}`);
      }
      this.statements.delete(sql);
      this.statements.set(sql, existing);
      return { statement: existing, cached: true };
    }
    const prepared = this.connection.prepare(sql);
    if (this.statements.size >= this.maxEntries && !this.evictLeastRecentlyUsed()) {
      return { statement: prepared, cached: false };
    }
    this.statements.set(sql, prepared);
    return { statement: prepared, cached: true };
  }

  markIterating(statement: StatementSync): void {
    this.iterating.add(statement);
  }

  unmarkIterating(statement: StatementSync): void {
    this.iterating.delete(statement);
  }

  evict(sql: string, statement: StatementSync): void {
    if (this.statements.get(sql) === statement) {
      this.statements.delete(sql);
    }
  }

  execute<T>(
    sql: string,
    params: readonly SQLInputValue[],
    invoke: (statement: StatementSync) => T,
  ): T {
    const { statement, cached } = this.prepare(sql, params);
    try {
      return invoke(statement);
    } catch (error) {
      if (cached) this.evict(sql, statement);
      throw error;
    }
  }

  get(sql: string, ...params: SQLInputValue[]) {
    return this.execute(sql, params, (statement) => statement.get(...params));
  }

  all(sql: string, ...params: SQLInputValue[]) {
    return this.execute(sql, params, (statement) => statement.all(...params));
  }

  run(sql: string, ...params: SQLInputValue[]) {
    return this.execute(sql, params, (statement) => statement.run(...params));
  }

  clear(): void {
    this.statements.clear();
    this.iterating.clear();
  }

  private evictLeastRecentlyUsed(): boolean {
    for (const [oldestSql, oldestStatement] of this.statements) {
      if (this.iterating.has(oldestStatement)) continue;
      this.statements.delete(oldestSql);
      return true;
    }
    return false;
  }
}

export function inSqliteTransaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export function checkpointSqliteWal(db: DatabaseSync): SqliteWalCheckpointResult | null {
  const row = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
  if (!row) return null;
  return {
    busy: Number(row.busy ?? 0),
    log: Number(row.log ?? 0),
    checkpointed: Number(row.checkpointed ?? 0),
  };
}
