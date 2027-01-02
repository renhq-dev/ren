import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SINGLETON_KEY_LABEL } from "@ren/protocol/ren/singleton";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentManagerEvent } from "../agent/agent-manager.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { createHostResolver } from "../agent/host-operations/index.js";
import type { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import { createRenToolCatalog, type RenToolHostDependencies } from "../agent/tools/ren-tools.js";
import { RenToolInputError } from "../agent/tools/types.js";
import { createManagedAgent } from "../agent/test-utils/managed-agent.js";
import { TestAgentStorage } from "../test-utils/agent-storage.js";
import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../test-utils/daemon-test-context.js";
import type { WorkspaceRegistry } from "../workspace-registry.js";

function makeToolCatalog(
  ctx: DaemonTestContext,
  options: {
    callerAgentId?: string;
    logger?: RenToolHostDependencies["logger"];
  } = {},
) {
  const { agentManager, agentStorage } = ctx.daemon.daemon;
  const workspaceRegistry = {
    list: async () => [],
    listActive: async () => [],
    get: async () => null,
    getMany: async () => new Map(),
    listWorkspaceIdsByFilter: async () => [],
    listMetadataByIds: async () => new Map(),
    upsert: async () => undefined,
    update: async () => undefined,
  } as unknown as WorkspaceRegistry;
  const providerSnapshotManager = {
    listRegisteredProviderIds: () => ["codex"],
    classifyMode: () => ({ tier: "default", isUnattended: false }),
  } as unknown as ProviderSnapshotManager;
  return createRenToolCatalog({
    agentManager,
    agentStorage,
    workspaceRegistry,
    providerSnapshotManager,
    projectConfigStore: { read: async () => ({ ok: true as const, config: null }) },
    ...(options.callerAgentId !== undefined ? { callerAgentId: options.callerAgentId } : {}),
    logger: options.logger ?? createTestLogger(),
  });
}

const contexts: DaemonTestContext[] = [];
const tempDirs: string[] = [];

async function openContext(): Promise<DaemonTestContext> {
  const ctx = await createDaemonTestContext();
  contexts.push(ctx);
  return ctx;
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const ctx = contexts.pop();
    if (ctx) await ctx.cleanup();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("daemon tools and archive hygiene", () => {
  it("rejects quoted and whitespace label keys across create_agent, list_agents, update_agent, and remote host ops", async () => {
    const ctx = await openContext();
    const cwd = await makeTempDir("ren-label-tools-");
    const { agentManager } = ctx.daemon.daemon;
    const agent = await agentManager.createAgent(
      { provider: "codex", cwd, title: "target" },
      undefined,
      { workspaceId: undefined },
    );
    const catalog = makeToolCatalog(ctx);

    const badLabels = { '"hh.role"': "captain" };
    await expect(
      catalog.executeTool("create_agent", {
        provider: "codex/gpt-5.4",
        title: "captain",
        initialPrompt: "run",
        labels: badLabels,
      }),
    ).rejects.toThrow(/quotes or whitespace[\s\S]*underscores or hyphens/i);

    await expect(
      catalog.executeTool("list_agents", {
        labels: badLabels,
      }),
    ).rejects.toThrow(/quotes or whitespace[\s\S]*underscores or hyphens/i);

    await expect(
      catalog.executeTool("update_agent", {
        agentId: agent.id,
        labels: { "hh role": "captain" },
      }),
    ).rejects.toThrow(/quotes or whitespace[\s\S]*underscores or hyphens/i);

    await expect(
      catalog.executeTool("update_agent", {
        agentId: agent.id,
        labels: { hh_role: "captain", "hh-repo": "ren" },
      }),
    ).resolves.toMatchObject({ structuredContent: { success: true } });

    const listed = await catalog.executeTool("list_agents", {
      labels: { hh_role: "captain", "hh-repo": "ren" },
    });
    expect(listed.structuredContent).toMatchObject({
      totalCount: 1,
      agents: [expect.objectContaining({ agentId: agent.id })],
    });

    const remoteCreateSpy = vi.spyOn(ctx.client, "createAgent");
    const remoteFetchSpy = vi.spyOn(ctx.client, "fetchAgents");
    const resolver = createHostResolver({
      serverId: "srv_local",
      caller: () => null,
      callerPolicy: { assertMutableLabels: () => undefined },
      hosts: () => ({
        directory: async () => ({
          self: { serverId: "srv_local", label: "Local", hostname: "local", customLabel: null },
          hosts: [],
        }),
        use: async (_serverId, fn) => fn(ctx.client),
      }),
      local: {} as never,
    });

    await expect(
      resolver.use("srv_remote", (host) =>
        host.createAgent(
          {
            provider: "codex/gpt-5.4",
            title: "remote captain",
            initialPrompt: "run",
            workspaceId: "wks_remote",
            labels: badLabels,
          },
          {},
        ),
      ),
    ).rejects.toThrow(/quotes or whitespace/i);
    await expect(
      resolver.use("srv_remote", (host) => host.listAgents({ labels: badLabels }, {})),
    ).rejects.toThrow(/quotes or whitespace/i);
    expect(remoteCreateSpy).not.toHaveBeenCalled();
    expect(remoteFetchSpy).not.toHaveBeenCalled();
  });

  it("defers live local self-archive until after archive_agent returns success while keeping peer archive synchronous", async () => {
    const ctx = await openContext();
    const cwd = await makeTempDir("ren-self-archive-");
    const { agentManager, agentStorage } = ctx.daemon.daemon;
    const caller = await agentManager.createAgent(
      { provider: "codex", cwd, title: "self" },
      undefined,
      { workspaceId: undefined },
    );
    const other = await agentManager.createAgent(
      { provider: "codex", cwd, title: "other" },
      undefined,
      { workspaceId: undefined },
    );
    const catalog = makeToolCatalog(ctx, { callerAgentId: caller.id });

    const otherResult = await catalog.executeTool("archive_agent", { agentId: other.id });
    expect(otherResult.structuredContent).toEqual({ success: true });
    expect(agentManager.getAgent(other.id)).toBeNull();
    expect((await agentStorage.get(other.id))?.archivedAt).toBeTruthy();

    await expect(catalog.executeTool("archive_agent", { agentId: "   " })).rejects.toThrow(
      RenToolInputError,
    );

    const archiveSpy = vi.spyOn(agentManager, "archiveAgentForClient");
    const selfResult = await catalog.executeTool("archive_agent", {
      agentId: caller.id.slice(0, 8),
    });
    expect(selfResult.structuredContent).toEqual({ success: true });
    expect(archiveSpy).not.toHaveBeenCalled();
    expect(agentManager.getAgent(caller.id)).not.toBeNull();

    await vi.waitFor(async () => {
      expect(agentManager.getAgent(caller.id)).toBeNull();
      expect((await agentStorage.get(caller.id))?.archivedAt).toBeTruthy();
    });
    expect(archiveSpy).toHaveBeenCalledTimes(1);
    expect(archiveSpy).toHaveBeenCalledWith(
      caller.id,
      expect.objectContaining({ actorAgentId: caller.id }),
    );
  });

  it("logs deferred self-archive failures without failing the returned tool result", async () => {
    const ctx = await openContext();
    const cwd = await makeTempDir("ren-self-archive-err-");
    const { agentManager } = ctx.daemon.daemon;
    const caller = await agentManager.createAgent(
      { provider: "codex", cwd, title: "self-err" },
      undefined,
      { workspaceId: undefined },
    );
    const loggedLines: string[] = [];
    const logger = pino(
      { level: "error" },
      {
        write(chunk: string) {
          loggedLines.push(chunk);
        },
      },
    );

    vi.spyOn(agentManager, "archiveAgentForClient").mockRejectedValueOnce(
      new Error("archive boom"),
    );

    const catalog = makeToolCatalog(ctx, { callerAgentId: caller.id, logger });

    const result = await catalog.executeTool("archive_agent", { agentId: caller.id });
    expect(result.structuredContent).toEqual({ success: true });

    await vi.waitFor(() => {
      expect(
        loggedLines.some(
          (line) => line.includes("Deferred self-archive failed") && line.includes(caller.id),
        ),
      ).toBe(true);
    });
  });

  it("clears requiresAttention on live archive and prevents mergeStoredAgentSnapshot from re-dirtying archived rows", async () => {
    const ctx = await openContext();
    const cwd = await makeTempDir("ren-archive-attention-");
    const { agentManager, agentStorage } = ctx.daemon.daemon;
    const agent = await agentManager.createAgent(
      { provider: "codex", cwd, title: "attention-test" },
      undefined,
      { workspaceId: undefined },
    );

    await agentManager.runAgent(agent.id, "finish this turn");
    expect(agentManager.getAgent(agent.id)?.attention).toMatchObject({
      requiresAttention: true,
      attentionReason: "finished",
    });

    const statesDuringArchive: boolean[] = [];
    const unsubscribe = agentManager.subscribe(
      (event: AgentManagerEvent) => {
        if (event.type === "agent_state" && event.agent.id === agent.id) {
          statesDuringArchive.push(event.agent.attention.requiresAttention);
        }
      },
      { agentId: agent.id, replayState: false },
    );

    try {
      const { archivedAt } = await agentManager.archiveAgent(agent.id);
      const stored = await agentStorage.get(agent.id);
      expect(stored).toMatchObject({
        id: agent.id,
        archivedAt,
        requiresAttention: false,
        attentionReason: null,
        attentionTimestamp: null,
      });
      expect(statesDuringArchive.length).toBeGreaterThan(0);
      expect(statesDuringArchive.every((flag) => !flag)).toBe(true);
    } finally {
      unsubscribe();
    }

    const storageDir = await makeTempDir("ren-storage-attention-");
    const storage = new TestAgentStorage(join(storageDir, "agents"), createTestLogger());
    const archivedAt = "2027-01-02T01:00:00.000Z";
    await storage.upsert({
      id: "ag-archived",
      provider: "codex",
      cwd: storageDir,
      createdAt: "2027-01-02T00:00:00.000Z",
      updatedAt: archivedAt,
      labels: {},
      metadata: {},
      lastStatus: "closed",
      archivedAt,
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
    });

    const staleLive = createManagedAgent({
      id: "ag-archived",
      provider: "codex",
      cwd: storageDir,
      lifecycle: "closed",
      attention: {
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: new Date("2027-01-02T01:00:01.000Z"),
      },
    });
    await storage.applySnapshot(staleLive);
    expect(await storage.get("ag-archived")).toMatchObject({
      archivedAt,
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
    });
  });

  it("ignores setMetadata on archived threads and preserves updatedAt on archived stored label updates", async () => {
    const ctx = await openContext();
    const cwd = await makeTempDir("ren-archived-meta-");
    const { agentManager, agentStorage } = ctx.daemon.daemon;
    const agent = await agentManager.createAgent(
      { provider: "codex", cwd, title: "captain" },
      undefined,
      {
        workspaceId: undefined,
        labels: { [SINGLETON_KEY_LABEL]: "captain:ren" },
        metadata: { existing: "keep" },
      },
    );
    await agentManager.archiveAgent(agent.id);
    const archivedBefore = await agentStorage.get(agent.id);
    expect(archivedBefore?.archivedAt).toBeTruthy();

    const emittedEvents: AgentManagerEvent[] = [];
    const unsubscribe = agentManager.subscribe(
      (event: AgentManagerEvent) => {
        if (
          (event.type === "stored_agent_updated" && event.record.id === agent.id) ||
          (event.type === "agent_state" && event.agent.id === agent.id)
        ) {
          emittedEvents.push(event);
        }
      },
      { agentId: agent.id, replayState: false },
    );

    try {
      const returnedMeta = await agentManager.setMetadata(agent.id, {
        "ren-thread-titles.done": "not-first-turn",
      });
      expect(returnedMeta).toEqual({ existing: "keep" });
      expect(emittedEvents).toEqual([]);
      expect(await agentStorage.get(agent.id)).toEqual(archivedBefore);

      await agentManager.updateAgentMetadata(agent.id, {
        labels: { [SINGLETON_KEY_LABEL]: null },
      });
      const afterLabelClear = await agentStorage.get(agent.id);
      expect(afterLabelClear?.labels[SINGLETON_KEY_LABEL]).toBeUndefined();
      expect(afterLabelClear?.updatedAt).toBe(archivedBefore?.updatedAt);

      await ensureAgentLoaded(agent.id, {
        agentManager,
        agentStorage,
        logger: createTestLogger(),
        purpose: "history",
      });
      expect(agentManager.getAgent(agent.id)).not.toBeNull();
      const loadedStoredBefore = await agentStorage.get(agent.id);
      const loadedUpdatedAtBefore = agentManager.getAgent(agent.id)?.updatedAt;
      emittedEvents.length = 0;

      const returnedLoadedMeta = await agentManager.setMetadata(agent.id, {
        "ren-thread-titles.done": "not-first-turn",
      });
      expect(returnedLoadedMeta).toEqual({ existing: "keep" });
      expect(emittedEvents).toEqual([]);
      expect(await agentStorage.get(agent.id)).toEqual(loadedStoredBefore);
      expect(agentManager.getAgent(agent.id)?.metadata).toEqual({ existing: "keep" });
      expect(agentManager.getAgent(agent.id)?.updatedAt).toEqual(loadedUpdatedAtBefore);
    } finally {
      unsubscribe();
    }
  });
});
