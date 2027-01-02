import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { RunOwner } from "./run-host.js";
import {
  SqliteStatementCache,
  checkpointSqliteWal,
  closeSqliteQuietly,
  configureSqliteRwPragmas,
  inSqliteTransaction,
  isSqliteFilePath,
  openSqliteConnection,
  type SqliteWalCheckpointResult,
} from "./sqlite-primitives.js";

export const RUN_OWNER_FILTER =
  "(? IS NULL OR (origin=? AND json_extract(snapshot,'$.originServerId') IS ?))";

export function ownerParams(owner?: RunOwner) {
  const id = typeof owner === "string" ? owner : (owner?.originAgentId ?? null);
  return [id, id, typeof owner === "object" ? owner.originServerId : null] as const;
}

const STATEMENT_CACHE_MAX_ENTRIES = 64;

export function openRunDb(directory: string, schema: string) {
  mkdirSync(directory, { recursive: true });
  const dbPath = join(directory, "runs.sqlite");
  const db = openSqliteConnection(dbPath);
  try {
    configureSqliteRwPragmas(db, { isFile: isSqliteFilePath(dbPath) });
    db.exec(`
      ${schema}
      CREATE INDEX IF NOT EXISTS by_origin ON runs(origin);
    `);
    return db;
  } catch (error) {
    closeSqliteQuietly(db);
    throw error;
  }
}

export class RunStatementCache extends SqliteStatementCache {
  constructor(db: DatabaseSync) {
    super(db, STATEMENT_CACHE_MAX_ENTRIES);
  }
}

export function inTransaction(db: DatabaseSync, write: () => void) {
  inSqliteTransaction(db, write);
}

export type RunDbCheckpointResult = SqliteWalCheckpointResult;

export function checkpointRunDb(db: DatabaseSync): RunDbCheckpointResult {
  return checkpointSqliteWal(db) ?? { busy: 0, log: 0, checkpointed: 0 };
}
