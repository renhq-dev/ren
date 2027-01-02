import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import type { Logger } from "pino";
import { createPrivateFileIfMissing, ensurePrivateFile } from "../../private-files.js";
import {
  SQLITE_BUSY_TIMEOUT_MS,
  SqliteStatementCache,
  checkpointSqliteWal,
  configureSqliteRwPragmas,
  inSqliteTransaction,
  isSqliteFilePath,
  openSqliteConnection,
} from "../../ren/sqlite-primitives.js";
import { WalCheckpointer } from "./wal-checkpointer.js";

export type SqlValue = SQLInputValue;

/** Queries available inside `DaemonDatabase.read`. A handle is valid only inside its callback. */
export interface ReadSql {
  get<T>(sql: string, ...params: SqlValue[]): T | undefined;
  all<T>(sql: string, ...params: SqlValue[]): T[];
  /** Lazy rows. An unfinished iteration is closed when the callback returns. */
  iterate<T>(sql: string, ...params: SqlValue[]): Iterable<T>;
}

/** Queries available inside `DaemonDatabase.write`. */
export interface WriteSql extends ReadSql {
  run(sql: string, ...params: SqlValue[]): { changes: number };
  /** Runs one or more statements without caching them, for schema changes. */
  exec(sql: string): void;
}

export interface Migration {
  up(sql: WriteSql): void;
  /**
   * The change leaves the schema unreadable for a daemon that knows only the earlier migrations,
   * for example a dropped or renamed column. Additive changes leave this unset.
   */
  breaking?: boolean;
}

/** A store's schema: its tables, named with the store's prefix, and their migrations in order. */
export interface SchemaModule {
  name: string;
  /** Append-only. The module's version is the number of migrations applied. */
  migrations: readonly Migration[];
}

/**
 * The daemon's SQLite database. Calls are synchronous and run on the caller's thread, so
 * transactions never interleave. A callback must not be asynchronous: a transaction never spans
 * an `await`.
 */
export interface WalCheckpointResult {
  busy: number;
  log: number;
  checkpointed: number;
}

export interface DaemonDatabase {
  write<T>(fn: (sql: WriteSql) => T): T;
  read<T>(fn: (sql: ReadSql) => T): T;
  incrementalVacuum?(pages: number): void;
  checkpointWal?(): WalCheckpointResult | null;
  close(): void;
}

export class DatabaseClosedError extends Error {
  constructor() {
    super("The daemon database is closed");
    this.name = "DatabaseClosedError";
  }
}

/** The database cannot be used: `node:sqlite` is missing, or the file cannot be opened or migrated. */
export class DatabaseOpenError extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`Cannot open the ren database at ${path}: ${describeError(cause)}`, { cause });
    this.name = "DatabaseOpenError";
  }
}

/** A newer daemon changed a store's schema in a way this daemon cannot read. */
export class DatabaseSchemaTooNewError extends Error {
  constructor(
    readonly path: string,
    readonly module: string,
    readonly minReaderVersion: number,
    readonly knownVersion: number,
  ) {
    super(
      `The ren database at ${path} was changed by a newer ren: store '${module}' needs ` +
        `schema version ${minReaderVersion}, this daemon knows version ${knownVersion}. ` +
        "Update ren to use it.",
    );
    this.name = "DatabaseSchemaTooNewError";
  }
}

const SQLITE_DEFAULT_AUTOCHECKPOINT_PAGES = 1000;
const OFF_THREAD_AUTOCHECKPOINT_BACKSTOP_PAGES = 10_000;
const STATEMENT_CACHE_MAX_ENTRIES = 256;

/**
 * Opens the database at `path`, creating the file when absent in a directory that must exist, and
 * brings every module's schema up to date in one transaction. Throws `DatabaseOpenError` or `DatabaseSchemaTooNewError`.
 */
export function openDaemonDatabase(input: {
  path: string;
  modules: readonly SchemaModule[];
  logger: Logger;
}): DaemonDatabase {
  let connection: DatabaseSync | undefined;
  try {
    const isFile = isSqliteFilePath(input.path);
    if (isFile) createPrivateFileIfMissing(input.path);
    connection = openSqliteConnection(input.path);
    // SQLite's built-in LOWER() folds ASCII only; Windows cwd queries need JS Unicode lowercasing.
    connection.function("unicode_lower", { deterministic: true }, (value) =>
      typeof value === "string" ? value.toLowerCase() : value,
    );
    assertCompatibleSchema({ connection, path: input.path, modules: input.modules });
    // The file holds every prompt and reply. Tighten existing files before WAL mode creates
    // sidecars that inherit the database file's mode, and again after migration creates them.
    if (isFile) ensurePrivateDatabaseFiles(input.path);
    const { journalMode } = configureSqliteRwPragmas(connection, { isFile });
    const database = new SqliteDaemonDatabase(connection, input.logger);
    migrate({ database, file: input.path, modules: input.modules });
    if (isFile) ensurePrivateDatabaseFiles(input.path);
    if (isFile) {
      if (journalMode === "wal") {
        database.checkpointOffThread(input.path);
      } else {
        input.logger.warn(
          { journalMode },
          "Database did not enter WAL mode; checkpointing on the daemon thread",
        );
      }
    }
    return database;
  } catch (error) {
    closeAfterFailedOpen({ connection, logger: input.logger });
    if (error instanceof DatabaseSchemaTooNewError) throw error;
    throw new DatabaseOpenError(input.path, error);
  }
}

/** The open already failed; a failing close must not replace that error. */
function closeAfterFailedOpen(input: { connection: DatabaseSync | undefined; logger: Logger }) {
  try {
    input.connection?.close();
  } catch (error) {
    input.logger.warn({ err: error }, "Database connection did not close after a failed open");
  }
}

function ensurePrivateDatabaseFiles(filePath: string): void {
  for (const file of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    ensurePrivateFile(file);
  }
}

/**
 * Checks `schema_versions` using read-only queries before running mutating PRAGMAs so an older
 * daemon never alters page 1 or creates WAL sidecars on a newer database.
 */
function assertCompatibleSchema(input: {
  connection: DatabaseSync;
  path: string;
  modules: readonly SchemaModule[];
}): void {
  const hasVersionsTable = input.connection
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_versions'")
    .get();
  if (!hasVersionsTable) return;
  const statement = input.connection.prepare(
    "SELECT version, min_reader_version FROM schema_versions WHERE module = ?",
  );
  for (const module of input.modules) {
    const stored = statement.get(module.name) as StoredVersion | undefined;
    if (stored && stored.min_reader_version > module.migrations.length) {
      throw new DatabaseSchemaTooNewError(
        input.path,
        module.name,
        stored.min_reader_version,
        module.migrations.length,
      );
    }
  }
}

function migrate(input: {
  database: DaemonDatabase;
  file: string;
  modules: readonly SchemaModule[];
}): void {
  input.database.write((sql) => {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS schema_versions (" +
        "module TEXT PRIMARY KEY, version INTEGER NOT NULL, min_reader_version INTEGER NOT NULL)",
    );
    const names = new Set<string>();
    for (const module of input.modules) {
      if (names.has(module.name)) throw new Error(`Schema module '${module.name}' is listed twice`);
      names.add(module.name);
      migrateModule({ sql, file: input.file, module });
    }
  });
}

interface StoredVersion {
  version: number;
  min_reader_version: number;
}

function migrateModule(input: { sql: WriteSql; file: string; module: SchemaModule }): void {
  const { sql, file, module } = input;
  const known = module.migrations.length;
  const stored = sql.get<StoredVersion>(
    "SELECT version, min_reader_version FROM schema_versions WHERE module = ?",
    module.name,
  );
  if (stored && stored.min_reader_version > known) {
    throw new DatabaseSchemaTooNewError(file, module.name, stored.min_reader_version, known);
  }
  const from = stored?.version ?? 0;
  if (from >= known) return;
  // The first migration creates the store, so no daemon that predates it can read the store.
  let minReaderVersion = Math.max(stored?.min_reader_version ?? 0, 1);
  for (let index = from; index < known; index++) {
    const migration = module.migrations[index];
    migration.up(sql);
    if (migration.breaking) minReaderVersion = index + 1;
  }
  sql.run(
    "INSERT INTO schema_versions (module, version, min_reader_version) VALUES (?, ?, ?) " +
      "ON CONFLICT (module) DO UPDATE SET version = excluded.version, " +
      "min_reader_version = excluded.min_reader_version",
    module.name,
    known,
    minReaderVersion,
  );
}

type TransactionState = "none" | "read" | "write";

/** Who checkpoints the WAL: SQLite on each commit, a worker not yet started, or the worker. */
type CheckpointerState =
  | { kind: "on_thread" }
  | { kind: "pending"; path: string }
  | { kind: "worker"; worker: WalCheckpointer };

interface OpenIteration {
  close(): void;
}

interface IterateInput {
  sql: string;
  prepared: StatementSync;
  cached: boolean;
  params: SqlValue[];
  iterations: Set<OpenIteration>;
  assertValid: () => void;
}

export class SqliteDaemonDatabase implements DaemonDatabase {
  private state: TransactionState = "none";
  private savepoints = 0;
  private closed = false;
  private readonly statementCache: SqliteStatementCache;
  private checkpointer: CheckpointerState = { kind: "on_thread" };

  constructor(
    private readonly connection: DatabaseSync,
    private readonly logger: Logger,
  ) {
    this.statementCache = new SqliteStatementCache(connection, STATEMENT_CACHE_MAX_ENTRIES);
  }

  write<T>(fn: (sql: WriteSql) => T): T {
    this.assertOpen();
    if (this.state === "read") throw new Error("Cannot write inside a read transaction");
    if (this.state === "write") return this.savepoint(fn);
    this.state = "write";
    try {
      const result = inSqliteTransaction(this.connection, () => this.scoped(fn));
      this.startPendingCheckpointer();
      return result;
    } finally {
      this.state = "none";
    }
  }

  read<T>(fn: (sql: ReadSql) => T): T {
    this.assertOpen();
    if (this.state !== "none") return this.scoped(fn);
    return this.readTransaction(fn);
  }

  incrementalVacuum(pages: number): void {
    this.assertOpen();
    if (this.state !== "none") {
      throw new Error("Cannot run incremental_vacuum inside a transaction");
    }
    const count = Math.floor(pages);
    if (!Number.isFinite(count) || count <= 0) return;
    this.connection.exec(`PRAGMA incremental_vacuum(${count})`);
  }

  checkpointWal(): WalCheckpointResult | null {
    this.assertOpen();
    if (this.state !== "none") {
      throw new Error("Cannot checkpoint WAL inside a transaction");
    }
    return checkpointSqliteWal(this.connection);
  }

  /**
   * Moves WAL checkpoints to a worker thread, started by the first committed write, so a
   * read-only open starts no thread. Keeps a writer auto-checkpoint backstop so a stalled or
   * outpaced worker cannot grow the WAL unboundedly.
   */
  checkpointOffThread(file: string): void {
    this.connection.exec(`PRAGMA wal_autocheckpoint = ${OFF_THREAD_AUTOCHECKPOINT_BACKSTOP_PAGES}`);
    this.checkpointer = { kind: "pending", path: file };
  }

  close(): void {
    if (this.closed) return;
    if (this.state !== "none") throw new Error("Cannot close the database inside a transaction");
    this.closed = true;
    if (this.checkpointer.kind === "worker" && !this.checkpointer.worker.stop()) {
      this.logger.warn("Database WAL checkpointer did not stop before close");
    }
    try {
      const result = this.connection.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
        | { busy: number }
        | undefined;
      if (result?.busy) this.logger.warn("Database WAL checkpoint was blocked by another reader");
    } catch (error) {
      this.logger.warn({ err: error }, "Database WAL checkpoint failed before close");
    }
    this.statementCache.clear();
    this.connection.close();
  }

  private readTransaction<T>(fn: (sql: ReadSql) => T): T {
    this.connection.exec("BEGIN");
    this.state = "read";
    try {
      const result = this.scoped(fn);
      this.connection.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.connection.isTransaction) this.connection.exec("ROLLBACK");
      throw error;
    } finally {
      this.state = "none";
    }
  }

  private savepoint<T>(fn: (sql: WriteSql) => T): T {
    const name = `ren_${++this.savepoints}`;
    this.connection.exec(`SAVEPOINT ${name}`);
    try {
      const result = this.scoped(fn);
      this.connection.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      if (this.connection.isTransaction) {
        this.connection.exec(`ROLLBACK TO ${name}`);
        this.connection.exec(`RELEASE ${name}`);
      }
      throw error;
    } finally {
      this.savepoints--;
    }
  }

  /** Runs `fn` with a handle that stops working, and closes its iterations, when `fn` returns. */
  private scoped<T>(fn: (sql: WriteSql) => T): T {
    let valid = true;
    const state: { iterations: Set<OpenIteration> | null } = { iterations: null };
    const assertValid = () => {
      if (!valid) throw new Error("A database handle was used after its transaction ended");
    };
    const execute = <R>(
      sql: string,
      params: readonly SqlValue[],
      run: (prepared: StatementSync) => R,
    ): R => {
      assertValid();
      return this.statementCache.execute(sql, params, run);
    };
    const handle: WriteSql = {
      get: <R>(sql: string, ...params: SqlValue[]) =>
        execute(sql, params, (prepared) => prepared.get(...params) as R | undefined),
      all: <R>(sql: string, ...params: SqlValue[]) =>
        execute(sql, params, (prepared) => prepared.all(...params) as R[]),
      iterate: <R>(sql: string, ...params: SqlValue[]) => {
        assertValid();
        const { statement, cached } = this.statementCache.prepare(sql, params);
        const iterations = (state.iterations ??= new Set<OpenIteration>());
        return this.iterate<R>({
          sql,
          prepared: statement,
          cached,
          params,
          iterations,
          assertValid,
        });
      },
      run: (sql: string, ...params: SqlValue[]) =>
        execute(sql, params, (prepared) => ({ changes: Number(prepared.run(...params).changes) })),
      exec: (sql: string) => {
        assertValid();
        this.connection.exec(sql);
      },
    };
    try {
      const result = fn(handle);
      if (isThenable(result)) {
        throw new Error("A database transaction callback must be synchronous");
      }
      return result;
    } finally {
      valid = false;
      if (state.iterations) {
        for (const iteration of state.iterations) iteration.close();
      }
    }
  }

  private iterate<R>(input: IterateInput): Iterable<R> {
    const { sql, prepared, cached, params, iterations, assertValid } = input;
    let rows: ReturnType<StatementSync["iterate"]>;
    try {
      rows = prepared.iterate(...params);
    } catch (error) {
      if (cached) this.statementCache.evict(sql, prepared);
      throw error;
    }
    let done = false;
    const iteration: OpenIteration = {
      close: () => {
        if (done) return;
        done = true;
        this.statementCache.unmarkIterating(prepared);
        iterations.delete(iteration);
        rows.return?.();
      },
    };
    this.statementCache.markIterating(prepared);
    iterations.add(iteration);
    const iterator: Iterator<R> = {
      next: () => {
        assertValid();
        if (done) return { done: true, value: undefined };
        try {
          const next = rows.next();
          if (next.done) iteration.close();
          return next.done
            ? { done: true, value: undefined }
            : { done: false, value: next.value as R };
        } catch (error) {
          if (cached) this.statementCache.evict(sql, prepared);
          try {
            iteration.close();
          } catch {
            // Preserve the execution error from rows.next().
          }
          throw error;
        }
      },
      return: () => {
        iteration.close();
        return { done: true, value: undefined };
      },
    };
    return { [Symbol.iterator]: () => iterator };
  }

  /** Runs after a write commits, so it never throws: the write has already happened. */
  private startPendingCheckpointer(): void {
    if (this.checkpointer.kind !== "pending") return;
    try {
      const worker = new WalCheckpointer({
        path: this.checkpointer.path,
        logger: this.logger,
        onExit: () => this.checkpointOnThread(),
        busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS,
      });
      this.checkpointer = { kind: "worker", worker };
    } catch (error) {
      this.logger.warn({ err: error }, "Database WAL checkpointer did not start");
      this.checkpointOnThread();
    }
  }

  /**
   * The worker ended on its own: let SQLite checkpoint again, so the WAL stays bounded. Runs from
   * the worker's exit event, where a throw would be an uncaught exception that ends the daemon.
   */
  private checkpointOnThread(): void {
    if (this.closed) return;
    this.logger.warn("Database WAL checkpointer exited; checkpointing on the daemon thread");
    this.checkpointer = { kind: "on_thread" };
    try {
      this.connection.exec(`PRAGMA wal_autocheckpoint = ${SQLITE_DEFAULT_AUTOCHECKPOINT_PAGES}`);
    } catch (error) {
      this.logger.warn({ err: error }, "Database could not resume its own WAL checkpoints");
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new DatabaseClosedError();
  }
}

function isThenable(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
