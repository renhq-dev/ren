import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openRunDb(directory: string, schema: string) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "runs.sqlite"));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    ${schema}
    CREATE INDEX IF NOT EXISTS by_origin ON runs(origin);
  `);
  return db;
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
