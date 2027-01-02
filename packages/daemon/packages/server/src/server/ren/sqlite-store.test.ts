import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { inTransaction, openRunDb, RunStatementCache } from "./sqlite-store.js";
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

it("configures WAL, synchronous NORMAL, foreign keys, memory temp store, and 5s busy timeout", () => {
  const directory = mkdtempSync(join(tmpdir(), "run-db-pragmas-"));
  try {
    const db = openRunDb(
      directory,
      "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, origin TEXT NOT NULL);",
    );
    try {
      expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(db.prepare("PRAGMA temp_store").get()).toEqual({ temp_store: 2 });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    } finally {
      db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("caches prepared statements, evicts on error, bypasses oversized params, and clears", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    const cache = new RunStatementCache(db);
    cache.run("INSERT INTO items (id, body) VALUES (?, ?)", 1, "small");
    expect(() => cache.run("INSERT INTO items (id, body) VALUES (?, ?)", 1, "dup")).toThrow(
      /UNIQUE/,
    );
    cache.run("INSERT INTO items (id, body) VALUES (?, ?)", 2, "after-error");
    const large = "x".repeat(70_000);
    cache.run("INSERT INTO items (id, body) VALUES (?, ?)", 3, large);
    expect(cache.get("SELECT body FROM items WHERE id = ?", 3)).toEqual({ body: large });
    for (let i = 0; i < 80; i++) {
      expect(cache.get(`SELECT ${i} AS n`)).toEqual({ n: i });
    }
    cache.clear();
    expect(cache.all("SELECT id FROM items ORDER BY id")).toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ]);
  } finally {
    db.close();
  }
});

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
