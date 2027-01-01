import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { inTransaction } from "./sqlite-store.js";
import { SwarmStore } from "./swarm/store.js";
import { WorkflowStore } from "./workflows/store.js";

it.each([SwarmStore, WorkflowStore])(
  "reopens %s databases with WAL and an origin index",
  (Store) => {
    const directory = mkdtempSync(join(tmpdir(), "run-store-"));
    try {
      new Store(directory).close();
      const file = join(directory, "runs.sqlite");
      const previous = new DatabaseSync(file);
      previous.exec("DROP INDEX IF EXISTS by_origin; PRAGMA journal_mode=DELETE;");
      previous.close();
      new Store(directory).close();
      const db = new DatabaseSync(file);
      try {
        expect(db.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
        expect(db.prepare("PRAGMA index_info(by_origin)").all()).toMatchObject([
          { name: "origin" },
        ]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("rolls back a failed write and accepts the next transaction", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE runs (id TEXT PRIMARY KEY)");
    const write = () => db.exec("INSERT INTO runs VALUES ('run')");
    expect(() =>
      inTransaction(db, () => {
        write();
        write();
      }),
    ).toThrow(/UNIQUE/);
    inTransaction(db, write);
    expect(db.prepare("SELECT id FROM runs").all()).toEqual([{ id: "run" }]);
  } finally {
    db.close();
  }
});
