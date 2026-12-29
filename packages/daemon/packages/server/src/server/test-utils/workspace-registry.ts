import path from "node:path";
import type { Logger } from "pino";

import { DatabaseSync } from "node:sqlite";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { SqliteWorkspaceRegistry, workspaceRegistrySchema } from "../sqlite-workspace-registry.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import { queryPlan, type RecordedQuery } from "./database.js";

/** In memory unless `databasePath` is given. A file database must be closed by the test. */
export function openTestWorkspaceDatabase(databasePath = ":memory:"): DaemonDatabase {
  return openDaemonDatabase({
    path: databasePath,
    modules: [workspaceRegistrySchema],
    logger: createTestLogger(),
  });
}

/** Two registries given one `database` behave like one home before and after a restart. */
export function createTestWorkspaceRegistry(options: {
  renHome: string;
  logger?: Logger;
  database?: DaemonDatabase;
}): SqliteWorkspaceRegistry {
  return new SqliteWorkspaceRegistry({
    renHome: options.renHome,
    logger: options.logger ?? createTestLogger(),
    database: options.database ?? openTestWorkspaceDatabase(),
  });
}

/** The steps of a recorded query's plan that walk the whole workspaces table, and all its steps. */
export function explainQuery(
  database: DaemonDatabase,
  query: RecordedQuery,
): { steps: string[]; tableScans: string[] } {
  const steps = queryPlan(database, query);
  return { steps, tableScans: steps.filter((step) => /^SCAN workspaces(?! USING)/.test(step)) };
}

/** The workspaces a daemon has stored in `renHome`, read without disturbing it. */
export function readStoredWorkspaces(renHome: string): PersistedWorkspaceRecord[] {
  const databasePath = path.join(renHome, "ren.db");
  const database = new DatabaseSync(databasePath, { readOnly: true, timeout: 5000 });
  try {
    return database
      .prepare("SELECT record_json FROM workspaces ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.record_json)));
  } finally {
    database.close();
  }
}
