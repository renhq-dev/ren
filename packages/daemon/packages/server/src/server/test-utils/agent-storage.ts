import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Logger } from "pino";
import { afterAll, onTestFinished } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  AgentStorage,
  agentStorageSchema,
  parseStoredAgentRecord,
  type AgentStorageOptions,
  type StoredAgentRecord,
} from "../agent/agent-storage.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";

/** Test-only helper: reads every row from `agents` in `database` (active, archived, internal). */
export function readAllDatabaseAgentRecords(database: DaemonDatabase): StoredAgentRecord[] {
  const rows = database.read((sql) =>
    sql.all<{ id: string; record_json: string }>("SELECT id, record_json FROM agents"),
  );
  return rows.map((row) => parseStoredAgentRecord(JSON.parse(row.record_json)));
}

/** Test-only helper: opens `renHome`, ensures storage is initialized, and reads every agent record. */
export async function readAllHomeAgentRecords(renHome: string): Promise<StoredAgentRecord[]> {
  return withHomeAgentStorage(renHome, (storage) => readAllTestAgentRecords(storage));
}

/** Test-only helper: flushes pending writes on a `TestAgentStorage` and reads every stored record. */
export async function readAllTestAgentRecords(
  storage: TestAgentStorage,
): Promise<StoredAgentRecord[]> {
  await storage.flush();
  return readAllDatabaseAgentRecords(storage.testDatabase);
}

/** Reads or seeds the agents a daemon keeps in `renHome`, over a connection of its own. */
export async function withHomeAgentStorage<T>(
  renHome: string,
  run: (storage: TestAgentStorage) => Promise<T>,
): Promise<T> {
  mkdirSync(renHome, { recursive: true });
  const logger = createTestLogger();
  const database = openDaemonDatabase({
    path: path.join(renHome, "ren.db"),
    modules: [agentStorageSchema],
    logger,
  });
  try {
    return await run(new TestAgentStorage(path.join(renHome, "agents"), logger, { database }));
  } finally {
    database.close();
  }
}

// Instances made for one directory share a database, like a daemon before and after a restart.
const databases = new Map<string, DaemonDatabase>();
// Opened outside a test, as in `beforeAll`, so no test owns them.
const fileDatabases: DaemonDatabase[] = [];

afterAll(() => {
  for (const database of fileDatabases.splice(0)) database.close();
});

function closeWithOwner(key: string, database: DaemonDatabase): void {
  try {
    // Runs after `afterEach`, newest callback first: cleanups the test registers later can still write.
    onTestFinished(() => {
      databases.delete(key);
      database.close();
    });
  } catch {
    fileDatabases.push(database);
  }
}

function testDatabaseFor(baseDir: string): DaemonDatabase {
  const key = path.resolve(baseDir);
  const shared = databases.get(key);
  if (shared) return shared;
  const database = openDaemonDatabase({
    path: ":memory:",
    modules: [agentStorageSchema],
    logger: createTestLogger(),
  });
  databases.set(key, database);
  closeWithOwner(key, database);
  return database;
}

/** `AgentStorage` for one test, over an in-memory database that is closed when the test finishes. */
export class TestAgentStorage extends AgentStorage {
  readonly testDatabase: DaemonDatabase;

  constructor(baseDir: string, logger: Logger, options?: AgentStorageOptions) {
    const database = options?.database ?? testDatabaseFor(baseDir);
    super(baseDir, logger, { database });
    this.testDatabase = database;
  }
}
