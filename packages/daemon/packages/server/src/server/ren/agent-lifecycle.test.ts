import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentManager } from "../agent/agent-manager.js";
import {
  AgentStorage,
  agentStorageSchema,
  type StoredAgentRecord,
} from "../agent/agent-storage.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { SqliteWorkspaceRegistry, workspaceRegistrySchema } from "../sqlite-workspace-registry.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import {
  cleanupOrphanedBackgroundWorkspaces,
  deleteAgentCommand,
  removeEmptyBackgroundDirectoryWorkspace,
} from "./agent-lifecycle.js";

const tempDirs: string[] = [];
const openDbs: DaemonDatabase[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createStorageFixture() {
  const renHome = mkdtempSync(join(tmpdir(), "ren-agent-lifecycle-"));
  tempDirs.push(renHome);
  const logger = pino({ level: "silent" });
  const database = openDaemonDatabase({
    path: join(renHome, "ren.db"),
    modules: [workspaceRegistrySchema, agentStorageSchema],
    logger,
  });
  openDbs.push(database);
  const workspaceRegistry = new SqliteWorkspaceRegistry({ database, renHome, logger });
  const agentStorage = new AgentStorage(renHome, logger, { database });
  await Promise.all([workspaceRegistry.initialize(), agentStorage.initialize()]);
  return { renHome, logger, workspaceRegistry, agentStorage };
}

function makeWorkspace(
  overrides: Partial<PersistedWorkspaceRecord> & { workspaceId: string },
): PersistedWorkspaceRecord {
  const now = "2027-01-02T00:00:00.000Z";
  return {
    projectId: null,
    cwd: "/tmp/helper-cwd",
    kind: "directory",
    displayName: "helper",
    title: null,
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
    ...overrides,
  };
}

function makeStoredAgent(
  overrides: Partial<StoredAgentRecord> & { id: string; workspaceId: string },
): StoredAgentRecord {
  const now = "2027-01-02T00:00:00.000Z";
  return {
    provider: "codex",
    cwd: "/tmp/helper-cwd",
    createdAt: now,
    updatedAt: now,
    title: "title generator",
    labels: {},
    metadata: {},
    lastStatus: "idle",
    config: {},
    background: true,
    ...overrides,
  };
}

function makeFakeAgentManager(liveAgents: Array<{ id: string; workspaceId?: string }> = []) {
  const live = new Map(liveAgents.map((agent) => [agent.id, agent]));
  return {
    getAgent: vi.fn((agentId: string) => {
      const found = live.get(agentId);
      if (!found) return null;
      return {
        id: found.id,
        workspaceId: found.workspaceId,
        internal: false,
        lifecycle: "idle",
        config: { title: "title generator" },
      };
    }),
    capturePreClosureActiveState: vi.fn(() => undefined),
    beginAgentArchive: vi.fn(() => () => undefined),
    closeAgent: vi.fn(async (agentId: string) => {
      live.delete(agentId);
    }),
    flush: vi.fn(async () => undefined),
    deleteAgentState: vi.fn(async () => undefined),
    notifyAgentRemoved: vi.fn(async () => undefined),
    listAgents: vi.fn(() => Array.from(live.values())),
  } as unknown as AgentManager;
}

describe("background directory workspace cleanup", () => {
  it("removes an empty background directory workspace when deleteAgentCommand deletes its last agent", async () => {
    const { logger, workspaceRegistry, agentStorage } = await createStorageFixture();
    await workspaceRegistry.upsert(makeWorkspace({ workspaceId: "wks_bg_empty" }));
    await agentStorage.upsert(makeStoredAgent({ id: "agent-1", workspaceId: "wks_bg_empty" }));
    const agentManager = makeFakeAgentManager([{ id: "agent-1", workspaceId: "wks_bg_empty" }]);

    await deleteAgentCommand({ agentManager, agentStorage, workspaceRegistry, logger }, "agent-1");

    expect(await agentStorage.get("agent-1")).toBeNull();
    expect(await workspaceRegistry.get("wks_bg_empty")).toBeNull();
  });

  it("preserves non-background, worktree, archived, and occupied background workspaces on delete", async () => {
    const { logger, workspaceRegistry, agentStorage } = await createStorageFixture();
    await workspaceRegistry.upsert(
      makeWorkspace({ workspaceId: "wks_user", background: false, kind: "directory" }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({
        workspaceId: "wks_worktree",
        background: true,
        kind: "worktree",
        branch: "feature",
        worktreeRoot: "/tmp/wt",
      }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({ workspaceId: "wks_bg_shared", background: true, kind: "directory" }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({
        workspaceId: "wks_bg_archived",
        background: true,
        kind: "directory",
        archivedAt: "2027-01-02T01:00:00.000Z",
      }),
    );

    await agentStorage.upsert(makeStoredAgent({ id: "a-user", workspaceId: "wks_user" }));
    await agentStorage.upsert(makeStoredAgent({ id: "a-wt", workspaceId: "wks_worktree" }));
    await agentStorage.upsert(makeStoredAgent({ id: "a-shared-1", workspaceId: "wks_bg_shared" }));
    await agentStorage.upsert(makeStoredAgent({ id: "a-shared-2", workspaceId: "wks_bg_shared" }));

    const agentManager = makeFakeAgentManager([
      { id: "a-user", workspaceId: "wks_user" },
      { id: "a-wt", workspaceId: "wks_worktree" },
      { id: "a-shared-1", workspaceId: "wks_bg_shared" },
      { id: "a-shared-2", workspaceId: "wks_bg_shared" },
    ]);

    await deleteAgentCommand({ agentManager, agentStorage, workspaceRegistry, logger }, "a-user");
    await deleteAgentCommand({ agentManager, agentStorage, workspaceRegistry, logger }, "a-wt");
    await deleteAgentCommand(
      { agentManager, agentStorage, workspaceRegistry, logger },
      "a-shared-1",
    );

    expect(await workspaceRegistry.get("wks_user")).not.toBeNull();
    expect(await workspaceRegistry.get("wks_worktree")).not.toBeNull();
    expect(await workspaceRegistry.get("wks_bg_shared")).not.toBeNull();
    expect(
      await removeEmptyBackgroundDirectoryWorkspace({
        workspaceId: "wks_bg_archived",
        agentManager,
        agentStorage,
        workspaceRegistry,
      }),
    ).toBe(false);
    expect(await workspaceRegistry.get("wks_bg_archived")).not.toBeNull();

    await deleteAgentCommand(
      { agentManager, agentStorage, workspaceRegistry, logger },
      "a-shared-2",
    );
    expect(await workspaceRegistry.get("wks_bg_shared")).toBeNull();
  });

  it("startup cleanup removes only unarchived empty background directory workspaces and is idempotent", async () => {
    const { logger, workspaceRegistry, agentStorage } = await createStorageFixture();
    await workspaceRegistry.upsert(
      makeWorkspace({ workspaceId: "wks_orphan_1", background: true, kind: "directory" }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({ workspaceId: "wks_orphan_2", background: true, kind: "directory" }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({ workspaceId: "wks_bg_live_agent", background: true, kind: "directory" }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({ workspaceId: "wks_bg_archived_agent", background: true, kind: "directory" }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({
        workspaceId: "wks_bg_already_archived",
        background: true,
        kind: "directory",
        archivedAt: "2027-01-01T12:00:00.000Z",
      }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({ workspaceId: "wks_non_bg_empty", background: false, kind: "directory" }),
    );
    await workspaceRegistry.upsert(
      makeWorkspace({
        workspaceId: "wks_bg_worktree_empty",
        background: true,
        kind: "worktree",
        branch: "bg-wt",
        worktreeRoot: "/tmp/bg-wt",
      }),
    );

    await agentStorage.upsert(
      makeStoredAgent({ id: "agent-live", workspaceId: "wks_bg_live_agent" }),
    );
    await agentStorage.upsert(
      makeStoredAgent({
        id: "agent-archived",
        workspaceId: "wks_bg_archived_agent",
        archivedAt: "2027-01-01T10:00:00.000Z",
      }),
    );

    const firstPass = await cleanupOrphanedBackgroundWorkspaces({
      workspaceRegistry,
      agentStorage,
      logger,
    });
    expect(firstPass.sort()).toEqual(["wks_orphan_1", "wks_orphan_2"]);

    expect(await workspaceRegistry.get("wks_orphan_1")).toBeNull();
    expect(await workspaceRegistry.get("wks_orphan_2")).toBeNull();
    expect(await workspaceRegistry.get("wks_bg_live_agent")).not.toBeNull();
    expect(await workspaceRegistry.get("wks_bg_archived_agent")).not.toBeNull();
    expect(await workspaceRegistry.get("wks_bg_already_archived")).not.toBeNull();
    expect(await workspaceRegistry.get("wks_non_bg_empty")).not.toBeNull();
    expect(await workspaceRegistry.get("wks_bg_worktree_empty")).not.toBeNull();

    const secondPass = await cleanupOrphanedBackgroundWorkspaces({
      workspaceRegistry,
      agentStorage,
      logger,
    });
    expect(secondPass).toEqual([]);
  });
});
