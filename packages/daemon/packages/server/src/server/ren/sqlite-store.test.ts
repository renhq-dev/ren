import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  SQLITE_BUSY_TIMEOUT_MS,
  SQLITE_CACHE_SIZE_KIB,
  SQLITE_JOURNAL_SIZE_LIMIT_BYTES,
  SQLITE_MMAP_SIZE_BYTES,
  SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES,
  exceedsStatementCacheParamBudget,
} from "./sqlite-primitives.js";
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

it("enforces unified production PRAGMAs on both openDaemonDatabase and openRunDb", () => {
  const directory = mkdtempSync(join(tmpdir(), "run-db-pragmas-"));
  try {
    const runDb = openRunDb(
      directory,
      "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, origin TEXT NOT NULL);",
    );
    const daemonDb = openDaemonDatabase({
      path: join(directory, "ren.db"),
      modules: [],
      logger: createTestLogger(),
    });
    try {
      const runPragmas = {
        journalMode: runDb.prepare("PRAGMA journal_mode").get()?.journal_mode,
        synchronous: runDb.prepare("PRAGMA synchronous").get()?.synchronous,
        foreignKeys: runDb.prepare("PRAGMA foreign_keys").get()?.foreign_keys,
        tempStore: runDb.prepare("PRAGMA temp_store").get()?.temp_store,
        busyTimeout: runDb.prepare("PRAGMA busy_timeout").get()?.timeout,
        checkpointFullfsync: runDb.prepare("PRAGMA checkpoint_fullfsync").get()
          ?.checkpoint_fullfsync,
        journalSizeLimit: runDb.prepare("PRAGMA journal_size_limit").get()?.journal_size_limit,
        cacheSize: runDb.prepare("PRAGMA cache_size").get()?.cache_size,
        mmapSize: runDb.prepare("PRAGMA mmap_size").get()?.mmap_size,
        autoVacuum: runDb.prepare("PRAGMA auto_vacuum").get()?.auto_vacuum,
      };
      const daemonPragmas = daemonDb.read((sql) => ({
        journalMode: sql.get<{ journal_mode: string }>("PRAGMA journal_mode")?.journal_mode,
        synchronous: sql.get<{ synchronous: number }>("PRAGMA synchronous")?.synchronous,
        foreignKeys: sql.get<{ foreign_keys: number }>("PRAGMA foreign_keys")?.foreign_keys,
        tempStore: sql.get<{ temp_store: number }>("PRAGMA temp_store")?.temp_store,
        busyTimeout: sql.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout,
        checkpointFullfsync: sql.get<{ checkpoint_fullfsync: number }>(
          "PRAGMA checkpoint_fullfsync",
        )?.checkpoint_fullfsync,
        journalSizeLimit: sql.get<{ journal_size_limit: number }>("PRAGMA journal_size_limit")
          ?.journal_size_limit,
        cacheSize: sql.get<{ cache_size: number }>("PRAGMA cache_size")?.cache_size,
        mmapSize: sql.get<{ mmap_size: number }>("PRAGMA mmap_size")?.mmap_size,
        autoVacuum: sql.get<{ auto_vacuum: number }>("PRAGMA auto_vacuum")?.auto_vacuum,
      }));
      const expected = {
        journalMode: "wal",
        synchronous: 1,
        foreignKeys: 1,
        tempStore: 2,
        busyTimeout: SQLITE_BUSY_TIMEOUT_MS,
        checkpointFullfsync: 1,
        journalSizeLimit: SQLITE_JOURNAL_SIZE_LIMIT_BYTES,
        cacheSize: SQLITE_CACHE_SIZE_KIB,
        mmapSize: SQLITE_MMAP_SIZE_BYTES,
        autoVacuum: 2,
      };
      expect(runPragmas).toEqual(expected);
      expect(daemonPragmas).toEqual(expected);
      expect(Number(runPragmas.busyTimeout)).toBeGreaterThanOrEqual(5000);
      expect(Number(runPragmas.cacheSize)).toBeLessThan(0);
      expect(Number(runPragmas.mmapSize)).toBeGreaterThan(0);
    } finally {
      daemonDb.close();
      runDb.close();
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

it("rolls back a failed write and preserves errors when SQLite auto-rolls back", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE runs (id TEXT PRIMARY KEY UNIQUE ON CONFLICT ROLLBACK)");
    const write = () => db.exec("INSERT INTO runs VALUES ('run')");
    expect(() =>
      inTransaction(db, () => {
        write();
        write();
      }),
    ).toThrow(/UNIQUE/);
    expect(db.isTransaction).toBe(false);
    inTransaction(db, write);
    expect(db.prepare("SELECT id FROM runs").all()).toEqual([{ id: "run" }]);
  } finally {
    db.close();
  }
});

it("matches swarm unread kinds via json_each, merges workflow history calls by index, and checks param budgets", () => {
  expect(
    exceedsStatementCacheParamBudget(["a".repeat(SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES)]),
  ).toBe(false);
  expect(
    exceedsStatementCacheParamBudget(["a".repeat(SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES + 1)]),
  ).toBe(true);
  expect(exceedsStatementCacheParamBudget(["€".repeat(25_000)])).toBe(true);
  expect(
    exceedsStatementCacheParamBudget([new Uint8Array(SQLITE_STATEMENT_CACHE_MAX_PARAM_BYTES + 1)]),
  ).toBe(true);

  const directory = mkdtempSync(join(tmpdir(), "run-store-queries-"));
  try {
    const swarm = new SwarmStore(join(directory, "swarm"));
    const workflows = new WorkflowStore(join(directory, "workflows"));
    try {
      const swarmRun = {
        id: "sw-1",
        name: "sw",
        originAgentId: "origin-1",
        workspaceId: "wks-1",
        worktree: directory,
        branch: "main",
        baseCommit: "0".repeat(40),
        startedAt: "2026-12-01T00:00:00.000Z",
        status: "active" as const,
        claims: [],
        signedOffCount: 0,
        messageCount: 0,
        commitCount: 0,
        recentCommits: [],
        peers: [],
      };
      swarm.create(swarmRun, "goal");
      swarm.save(swarmRun, {
        id: 1,
        kind: "chat",
        sender: "peer-a",
        createdAt: "2026-12-01T00:01:00.000Z",
        body: "stuck",
        attachments: [],
      });
      swarm.save(swarmRun, {
        id: 2,
        kind: "done",
        sender: "peer-b",
        createdAt: "2026-12-01T00:02:00.000Z",
        body: "finished",
      });
      expect(swarm.hasUnreadKind("sw-1", 0, "peer-b", [])).toBe(false);
      expect(swarm.hasUnreadKind("sw-1", 0, "peer-b", ["chat"])).toBe(true);
      expect(swarm.hasUnreadKind("sw-1", 0, "peer-a", ["chat"])).toBe(false);
      expect(swarm.hasUnreadKind("sw-1", 0, "peer-c", ["claim", "done"])).toBe(true);
      expect(swarm.hasUnreadKind("sw-1", 1, "peer-c", ["chat"])).toBe(false);

      const wfRun = {
        id: "wf-1",
        originAgentId: "origin-1",
        name: "build",
        description: "desc",
        status: "succeeded" as const,
        startedAt: "2026-12-01T00:00:00.000Z",
        finishedAt: "2026-12-01T00:05:00.000Z",
        phases: [{ title: "Run", status: "succeeded" as const }],
        completedCalls: 2,
        totalCalls: 2,
        cachedCallCount: 0,
        calls: [
          {
            id: "call-0",
            callIndex: 0,
            label: "builder",
            provider: "antigravity",
            status: "succeeded" as const,
            startedAt: "2026-12-01T00:00:01.000Z",
            finishedAt: "2026-12-01T00:01:00.000Z",
            summaryBadge: { label: "built" },
          },
          {
            id: "call-1",
            callIndex: 1,
            label: "reviewer",
            provider: "codex",
            status: "succeeded" as const,
            startedAt: "2026-12-01T00:01:01.000Z",
            finishedAt: "2026-12-01T00:02:00.000Z",
            summaryBadge: { label: "reviewed" },
          },
        ],
      };
      workflows.create(wfRun, { script: "export const meta = {};", hash: "h1", args: {} });
      workflows.save(wfRun, {
        kind: "call",
        id: "call-0",
        callIndex: 0,
        label: "builder",
        provider: "antigravity",
        status: "running",
        startedAt: "2026-12-01T00:00:01.000Z",
        prompt: "secret prompt 0",
      });
      workflows.save(wfRun, {
        kind: "call",
        id: "call-1",
        callIndex: 1,
        label: "reviewer",
        provider: "codex",
        status: "running",
        startedAt: "2026-12-01T00:01:01.000Z",
        prompt: "secret prompt 1",
      });
      const withoutPrompts = workflows.history(wfRun, 0, 10, false);
      expect(withoutPrompts.entries).toMatchObject([
        { kind: "call", callIndex: 0, status: "succeeded", summaryBadge: { label: "built" } },
        { kind: "call", callIndex: 1, status: "succeeded", summaryBadge: { label: "reviewed" } },
      ]);
      expect(
        withoutPrompts.entries.every(
          (entry) => entry.kind === "call" && entry.prompt === undefined,
        ),
      ).toBe(true);
      const withPrompts = workflows.history(wfRun, 0, 10, true);
      expect(withPrompts.entries).toMatchObject([
        {
          kind: "call",
          callIndex: 0,
          prompt: "secret prompt 0",
          summaryBadge: { label: "built" },
        },
        {
          kind: "call",
          callIndex: 1,
          prompt: "secret prompt 1",
          summaryBadge: { label: "reviewed" },
        },
      ]);
    } finally {
      swarm.close();
      workflows.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
