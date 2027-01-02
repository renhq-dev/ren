import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonClient as SharedDaemonClient } from "@ren/client/internal/daemon-client";
import { WebSocket } from "ws";
import { agentStorageSchema } from "./agent/agent-storage.js";
import { openDaemonDatabase } from "./database/index.js";
import { SqliteWorkspaceRegistry, workspaceRegistrySchema } from "./sqlite-workspace-registry.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { createTestRenDaemon, type TestRenDaemon } from "./test-utils/ren-daemon.js";
import { WorkspaceAutoName } from "./workspace-auto-name.js";

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function listWorkspacesFromDb(renHome: string): Array<{
  workspaceId: string;
  background: number;
  archivedAt: string | null;
  kind: string;
}> {
  const db = new DatabaseSync(join(renHome, "ren.db"), { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT workspace_id, background, archived_at, record_json FROM workspaces")
      .all() as Array<{
      workspace_id: string;
      background: number;
      archived_at: string | null;
      record_json: string;
    }>;
    return rows.map((row) => ({
      workspaceId: row.workspace_id,
      background: row.background,
      archivedAt: row.archived_at,
      kind: (JSON.parse(row.record_json) as { kind: string }).kind,
    }));
  } finally {
    db.close();
  }
}

describe("background directory workspaces and auto-name guard", () => {
  it(
    "skips workspaceAutoName.scheduleForDirectory for background agents while scheduling for interactive agents",
    { timeout: 20_000 },
    async () => {
      const cwd = makeTempDir("ren-autoname-cwd-");
      const renHomeRoot = makeTempDir("ren-autoname-home-");
      const scheduleSpy = vi
        .spyOn(WorkspaceAutoName.prototype, "scheduleForDirectory")
        .mockImplementation(() => {});

      let daemon: TestRenDaemon | null = null;
      let client: SharedDaemonClient | null = null;
      try {
        daemon = await createTestRenDaemon({
          renHomeRoot,
          cleanup: false,
          agentClients: createTestAgentClients(),
        });
        client = new SharedDaemonClient({
          url: `ws://127.0.0.1:${daemon.port}/ws`,
          webSocketFactory: (url) => new WebSocket(url) as never,
          reconnect: { enabled: false },
          clientId: "autoname-guard-test",
        });
        await client.connect();

        const bgAgent = await client.createAgent({
          config: { provider: "claude", cwd, title: "title generator" },
          background: true,
          initialPrompt: "Generate a title",
        });
        await client.waitForFinish(bgAgent.id, 10_000);
        expect(scheduleSpy).not.toHaveBeenCalled();

        const fgAgent = await client.createAgent({
          config: { provider: "claude", cwd, title: "interactive" },
          background: false,
          initialPrompt: "Help me refactor",
        });
        await client.waitForFinish(fgAgent.id, 10_000);
        expect(scheduleSpy).toHaveBeenCalledTimes(1);
        expect(scheduleSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceId: fgAgent.workspaceId,
          }),
          expect.anything(),
        );
      } finally {
        await client?.close();
        await daemon?.close();
      }
    },
  );

  it(
    "cleans up background helper workspaces across spawn/delete cycles and removes orphaned rows on startup",
    { timeout: 20_000 },
    async () => {
      const cwd = makeTempDir("ren-bg-cycle-cwd-");
      const renHomeRoot = makeTempDir("ren-bg-cycle-home-");
      let turnStarts = 0;

      let daemon: TestRenDaemon | null = null;
      let client: SharedDaemonClient | null = null;
      try {
        daemon = await createTestRenDaemon({
          renHomeRoot,
          cleanup: false,
          agentClients: createTestAgentClients({
            onStartTurn: () => {
              turnStarts += 1;
            },
          }),
        });
        client = new SharedDaemonClient({
          url: `ws://127.0.0.1:${daemon.port}/ws`,
          webSocketFactory: (url) => new WebSocket(url) as never,
          reconnect: { enabled: false },
          clientId: "bg-cycle-test",
        });
        await client.connect();

        for (let i = 0; i < 3; i += 1) {
          const created = await client.createAgent({
            config: { provider: "claude", cwd, title: "title generator" },
            background: true,
            initialPrompt: `generate title ${i}`,
          });
          await client.waitForFinish(created.id, 10_000);
          await client.deleteAgent(created.id);
        }

        expect(turnStarts).toBe(3);
        const bgAfterCycles = listWorkspacesFromDb(daemon.renHome).filter(
          (workspace) => workspace.background === 1 && workspace.archivedAt === null,
        );
        expect(bgAfterCycles).toEqual([]);

        const renHome = daemon.renHome;
        await client.close();
        client = null;
        await daemon.close();
        daemon = null;

        const seedLogger = pino({ level: "silent" });
        const db = openDaemonDatabase({
          path: join(renHome, "ren.db"),
          modules: [workspaceRegistrySchema, agentStorageSchema],
          logger: seedLogger,
        });
        try {
          const registry = new SqliteWorkspaceRegistry({
            database: db,
            renHome,
            logger: seedLogger,
          });
          await registry.initialize();
          const now = "2027-01-02T00:00:00.000Z";
          await registry.upsert({
            workspaceId: "wks_orphan_startup",
            projectId: null,
            cwd,
            kind: "directory",
            displayName: "orphan",
            title: "reply-prediction",
            branch: null,
            worktreeRoot: null,
            baseBranch: null,
            isRenOwnedWorktree: false,
            isRenOwnedDirectory: false,
            mainRepoRoot: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            pinnedAt: null,
            metadata: {},
            background: true,
          });
          await registry.upsert({
            workspaceId: "wks_user_keep",
            projectId: null,
            cwd,
            kind: "directory",
            displayName: "user",
            title: "keep me",
            branch: null,
            worktreeRoot: null,
            baseBranch: null,
            isRenOwnedWorktree: false,
            isRenOwnedDirectory: false,
            mainRepoRoot: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            pinnedAt: null,
            metadata: {},
            background: false,
          });
        } finally {
          db.close();
        }

        daemon = await createTestRenDaemon({
          renHomeRoot,
          cleanup: false,
          agentClients: createTestAgentClients(),
        });
        const remainingIds = listWorkspacesFromDb(renHome).map(
          (workspace) => workspace.workspaceId,
        );
        expect(remainingIds).not.toContain("wks_orphan_startup");
        expect(remainingIds).toContain("wks_user_keep");
      } finally {
        await client?.close();
        await daemon?.close();
      }
    },
  );
});
