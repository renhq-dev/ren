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
