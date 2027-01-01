import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SINGLETON_KEY_LABEL } from "@ren/protocol/ren/singleton";
import { WorkspaceCreateRequestSchema } from "@ren/protocol/messages";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentManager, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentSession } from "../agent/agent-sdk-types.js";
import { MAX_AGENT_QUERY_LIMIT, type StoredAgentRecord } from "../agent/agent-storage.js";
import { createHostResolver } from "../agent/host-operations/index.js";
import { createRenToolCatalog, type RenToolHostDependencies } from "../agent/tools/ren-tools.js";
import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../test-utils/daemon-test-context.js";
import { asAgentStorage } from "../test-utils/session-stubs.js";
import { TestAgentStorage } from "../test-utils/agent-storage.js";
import { WorkspaceArchiveOperations } from "../workspace-archive-operations.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
  type WorkspaceRegistry,
} from "../workspace-registry.js";
import { createSingletonAgentCoordinator } from "./singleton-agent.js";
import { reuseOrCreateDirectoryWorkspace } from "./workspace-provisioning.js";
import { tempDir } from "./test-utils/testkit.js";

function makeDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeManagedAgent(
  id: string,
  cwd: string,
  overrides: Partial<ManagedAgent> = {},
): ManagedAgent {
  const now = new Date("2027-01-01T00:00:00.000Z");
  return {
    id,
    provider: "codex",
    cwd,
    workspaceId: "wks_local",
    lifecycle: "idle",
    activeForegroundTurnId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    turnCallers: new Map(),
    permissionCallers: new Map(),
    pendingTurnClaim: null,
    currentModeId: "default",
    availableModes: [{ id: "default", label: "Default" }],
    labels: {},
    pendingPermissions: new Map(),
    bufferedPermissionResolutions: new Map(),
    inFlightPermissionResponses: new Set(),
    policyAnsweredPermissions: new Set(),
    foregroundTurnWaiters: new Set(),
    finalizedForegroundTurnIds: new Set(),
    unsubscribeSession: null,
    config: {
      provider: "codex",
      cwd,
      modeId: "default",
      model: "gpt-6.3-astra",
      title: "captain",
    },
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: null,
    lastSettledTurnId: null,
    attention: { requiresAttention: false },
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
      supportsRewindBoth: false,
    },
    session: {} as AgentSession,
    metadata: {},
    persistence: null,
    ...overrides,
  } as ManagedAgent;
}

function makeWorkspace(id: string, cwd: string): PersistedWorkspaceRecord {
  const now = "2027-01-01T00:00:00.000Z";
  return createPersistedWorkspaceRecord({
    workspaceId: id,
    projectId: "prj_ren",
    cwd,
    kind: "local_checkout",
    displayName: "main",
    title: null,
    isRenOwnedDirectory: false,
    background: false,
    metadata: {},
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  });
}

describe("singleton agents and local workspace reuse", () => {
  let ctx: DaemonTestContext | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.cleanup();
      ctx = null;
    }
  });

  it("serializes concurrent local create_agent calls with the same singletonKey", async () => {
    const cwd = await tempDir();
    const agents = new Map<string, ManagedAgent>();
    const callerA = makeManagedAgent("caller-a", cwd);
    const callerB = makeManagedAgent("caller-b", cwd);
    agents.set(callerA.id, callerA);
    agents.set(callerB.id, callerB);

    const createStarted = makeDeferred();
    const allowCreate = makeDeferred();
    let createdCount = 0;
    const dispatchedPrompts: string[] = [];

    const agentManager = {
      getPluginTools: () => [],
      getActiveCaller: () => null,
      listAgents: () => [...agents.values()],
      getAgent: (id: string) => agents.get(id) ?? null,
      hasInFlightRun: () => false,
      tryRunOutOfBand: async () => false,
      reloadStalePluginSession: async () => undefined,
      canSteer: () => true,
      effectiveOptionsFor: () => ({}),
      updateAgentMetadata: async (
        agentId: string,
        updates: { labels?: Record<string, string | null> },
      ) => {
        const target = agents.get(agentId);
        if (!target || !updates.labels) return;
        const next = { ...target.labels };
        for (const [k, v] of Object.entries(updates.labels)) {
          if (v === null) delete next[k];
          else next[k] = v;
        }
        target.labels = next;
      },
      createAgent: vi.fn(
        async (
          config: { cwd: string; title?: string },
          _id: string | undefined,
          options?: { labels?: Record<string, string>; workspaceId?: string },
        ) => {
          createdCount += 1;
          createStarted.resolve();
          await allowCreate.promise;
          const created = makeManagedAgent(`cap-${createdCount}`, config.cwd, {
            workspaceId: options?.workspaceId ?? "wks_local",
            labels: options?.labels ?? {},
            lifecycle: "running",
          });
          agents.set(created.id, created);
          return created;
        },
      ),
      streamAgent: (
        _id: string,
        prompt: string,
        _opts: unknown,
        promptStart?: { bind?: (binding: unknown) => void },
      ) => {
        dispatchedPrompts.push(prompt);
        promptStart?.bind?.({
          start: { status: "started", turnId: "turn-1" },
          turnStartedPromise: Promise.resolve(),
          settledPromise: new Promise(() => {}),
        });
        return (async function* () {})();
      },
    } as unknown as AgentManager;

    const agentStorage = asAgentStorage({ get: async () => null });

    const singletonAgents = createSingletonAgentCoordinator({ agentManager, agentStorage });
    const makeCatalog = (callerAgentId: string) =>
      createRenToolCatalog({
        callerAgentId,
        logger: createTestLogger(),
        agentManager,
        agentStorage,
        singletonAgents,
        listActiveWorkspaces: async () => [makeWorkspace("wks_local", cwd)],
        providerSnapshotManager: {
          hasProvider: () => true,
          resolveCreateConfig: async (input: { cwd: string; provider: string }) => ({
            provider: input.provider,
            cwd: input.cwd,
            modeId: "default",
          }),
        },
        agentSubscriptions: () => ({
          subscribe: async () => {},
          unsubscribe: async () => {},
          isSubscribed: () => false,
        }),
      } as unknown as RenToolHostDependencies);

    const catalogA = makeCatalog("caller-a");
    const catalogB = makeCatalog("caller-b");

    const firstPromise = catalogA.executeTool("create_agent", {
      title: "captain",
      provider: "codex/gpt-6.3-astra",
      workspaceId: "wks_local",
      detached: true,
      singletonKey: "captain:ren",
      initialPrompt: "bootstrap-a",
    });
    await createStarted.promise;

    const secondPromise = catalogB.executeTool("create_agent", {
      title: "captain",
      provider: "codex/gpt-6.3-astra",
      workspaceId: "wks_local",
      detached: true,
      singletonKey: "captain:ren",
      initialPrompt: "bootstrap-b",
    });
    allowCreate.resolve();

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(createdCount).toBe(1);
    expect(dispatchedPrompts).toHaveLength(1);
    expect(dispatchedPrompts[0]).toContain("bootstrap-a");
    expect(first.structuredContent).toMatchObject({ agentId: "cap-1", reused: false });
    expect(second.structuredContent).toMatchObject({ agentId: "cap-1", reused: true });
    expect(agents.get("cap-1")?.labels[SINGLETON_KEY_LABEL]).toBe("captain:ren");
  });

  it("reuses stored idle singletons, replaces non-live ones, and hands off keys on self-rotation", async () => {
    const cwd = await tempDir();
    const agents = new Map<string, ManagedAgent>();
    const stored = new Map<string, StoredAgentRecord>();

    const storedIdle: StoredAgentRecord = {
      id: "stored-cap",
      provider: "codex",
      cwd,
      workspaceId: "wks_local",
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      title: "captain",
      labels: { [SINGLETON_KEY_LABEL]: "captain:ren" },
      metadata: {},
      lastStatus: "idle",
      lastModeId: "default",
      lastAvailableModes: [{ id: "default", label: "Default" }],
      lastSettledTurnId: "turn-old",
      archivedAt: null,
    };
    stored.set(storedIdle.id, storedIdle);

    const updatedLabels: Array<{ id: string; labels: Record<string, string | null> }> = [];
    const coordinator = createSingletonAgentCoordinator({
      agentManager: {
        listAgents: () => [...agents.values()],
        updateAgentMetadata: async (id, updates) => {
          if (updates.labels) {
            updatedLabels.push({ id, labels: updates.labels });
            const live = agents.get(id);
            if (live) {
              const next = { ...live.labels };
              for (const [k, v] of Object.entries(updates.labels)) {
                if (v === null) delete next[k];
                else next[k] = v;
              }
              live.labels = next;
            }
          }
        },
      },
      agentStorage: asAgentStorage({
        get: async (id: string) => stored.get(id) ?? null,
        records: () => [...stored.values()],
      }),
    });

    const reusedStored = await coordinator.acquireOrCreate({
      key: "captain:ren",
      callerAgentId: "caller-1",
      reuse: async (match) => match.id,
      create: async () => "unexpected",
    });
    expect(reusedStored).toEqual({ reused: true, value: "stored-cap" });

    storedIdle.lastStatus = "closed";
    const freshAfterClosed = await coordinator.acquireOrCreate({
      key: "captain:ren",
      callerAgentId: "caller-1",
      reuse: async (match) => match.id,
      create: async (labels, onRegistered) => {
        const cap = makeManagedAgent("cap-live-1", cwd, { labels, lifecycle: "running" });
        agents.set(cap.id, cap);
        onRegistered(cap.id);
        return cap.id;
      },
    });
    expect(freshAfterClosed).toEqual({ reused: false, value: "cap-live-1" });
    expect(updatedLabels).toContainEqual({
      id: "stored-cap",
      labels: { [SINGLETON_KEY_LABEL]: null },
    });
    delete storedIdle.labels[SINGLETON_KEY_LABEL];

    await expect(
      coordinator.acquireOrCreate({
        key: "captain:ren",
        callerAgentId: "cap-live-1",
        reuse: async (match) => match.id,
        create: async () => {
          throw new Error("spawn failed before registration");
        },
      }),
    ).rejects.toThrow("spawn failed before registration");
    expect(agents.get("cap-live-1")?.labels[SINGLETON_KEY_LABEL]).toBe("captain:ren");

    await expect(
      coordinator.acquireOrCreate({
        key: "captain:ren",
        callerAgentId: "cap-live-1",
        reuse: async (match) => match.id,
        create: async (labels, onRegistered) => {
          const halfStarted = makeManagedAgent("cap-half", cwd, { labels, lifecycle: "running" });
          agents.set(halfStarted.id, halfStarted);
          onRegistered(halfStarted.id);
          throw new Error("prompt start timeout");
        },
      }),
    ).rejects.toThrow("prompt start timeout");
    expect(agents.get("cap-live-1")?.labels[SINGLETON_KEY_LABEL]).toBeUndefined();
    expect(agents.get("cap-half")?.labels[SINGLETON_KEY_LABEL]).toBe("captain:ren");

    const rotated = await coordinator.acquireOrCreate({
      key: "captain:ren",
      callerAgentId: "cap-half",
      reuse: async (match) => match.id,
      create: async (labels, onRegistered) => {
        const nextCap = makeManagedAgent("cap-live-2", cwd, { labels, lifecycle: "running" });
        agents.set(nextCap.id, nextCap);
        onRegistered(nextCap.id);
        return nextCap.id;
      },
    });
    expect(rotated).toEqual({ reused: false, value: "cap-live-2" });
    expect(agents.get("cap-half")?.labels[SINGLETON_KEY_LABEL]).toBeUndefined();

    stored.set("cap-live-2", {
      ...storedIdle,
      id: "cap-live-2",
      labels: { [SINGLETON_KEY_LABEL]: "captain:ren" },
      lastStatus: "idle",
      archivedAt: "2027-01-01T00:05:00.000Z",
    });
    const replacedArchivedLive = await coordinator.acquireOrCreate({
      key: "captain:ren",
      callerAgentId: "caller-2",
      reuse: async (match) => match.id,
      create: async (labels, onRegistered) => {
        const cap3 = makeManagedAgent("cap-live-3", cwd, { labels, lifecycle: "running" });
        agents.set(cap3.id, cap3);
        onRegistered(cap3.id);
        return cap3.id;
      },
    });
    expect(replacedArchivedLive).toEqual({ reused: false, value: "cap-live-3" });
    expect(agents.get("cap-live-2")?.labels[SINGLETON_KEY_LABEL]).toBeUndefined();

    const afterRotation = await coordinator.acquireOrCreate({
      key: "captain:ren",
      callerAgentId: "caller-2",
      reuse: async (match) => match.id,
      create: async () => "unexpected",
    });
    expect(afterRotation).toEqual({ reused: true, value: "cap-live-3" });
  });

  it("retires every archived owner across pages and leaves other keys and the winner alone", async () => {
    const cwd = await tempDir();
    const agentStorage = new TestAgentStorage(cwd, createTestLogger());
    const retired = new Set<string>();
    const coordinator = createSingletonAgentCoordinator({
      agentStorage,
      agentManager: {
        listAgents: () => [],
        updateAgentMetadata: async (id) => {
          retired.add(id);
        },
      },
    });
    const archivedAt = "2027-01-01T00:00:00.000Z";
    const owners = Array.from({ length: MAX_AGENT_QUERY_LIMIT + 1 }, (_, i) => `old-${i}`);
    for (const id of [...owners, "other", "winner"]) {
      await agentStorage.upsert({
        id,
        provider: "codex",
        cwd,
        workspaceId: "wks_local",
        createdAt: archivedAt,
        updatedAt: archivedAt,
        lastStatus: "closed",
        archivedAt: id === "winner" ? null : archivedAt,
        labels: { [SINGLETON_KEY_LABEL]: id === "other" ? "unrelated" : "captain" },
        metadata: {},
      });
    }
    await coordinator.acquireOrCreate({
      key: "captain",
      reuse: async (match) => match.id,
      create: async (_, register) => register("winner"),
    });
    expect(retired).toEqual(new Set(owners));
  });

  it("defers implicit top-level workspace creation and preserves parent subscription bindings on reuse", async () => {
    const cwd = await tempDir();
    const existing = makeManagedAgent("cap-existing", cwd, {
      labels: { [SINGLETON_KEY_LABEL]: "captain:ren" },
      lifecycle: "running",
    });
    const caller = makeManagedAgent("parent-1", cwd);
    const agents = new Map<string, ManagedAgent>([
      [existing.id, existing],
      [caller.id, caller],
    ]);
    const ensureWorkspaceForCreate = vi.fn(async () => "wks_orphan");
    const subscribeCalls: Array<Record<string, unknown>> = [];

    const sharedDeps = {
      logger: createTestLogger(),
      agentManager: {
        getPluginTools: () => [],
        getActiveCaller: () => null,
        listAgents: () => [...agents.values()],
        getAgent: (id: string) => agents.get(id) ?? null,
        hasInFlightRun: () => false,
        canSteer: () => true,
        effectiveOptionsFor: () => ({}),
        updateAgentMetadata: async () => {},
        getAgentWaitingOn: () => 0,
      },
      agentStorage: asAgentStorage({ get: async () => null }),
      listActiveWorkspaces: async () => [makeWorkspace("wks_local", cwd)],
      providerSnapshotManager: {
        hasProvider: () => true,
        resolveCreateConfig: async (input: { cwd: string; provider: string }) => ({
          provider: input.provider,
          cwd: input.cwd,
          modeId: "default",
        }),
      },
      ensureWorkspaceForCreate,
      agentSubscriptions: () => ({
        subscribe: async (entry: Record<string, unknown>) => {
          subscribeCalls.push(entry);
        },
        unsubscribe: async () => {},
        isSubscribed: () => false,
      }),
    } as unknown as RenToolHostDependencies;

    const topLevelCatalog = createRenToolCatalog(sharedDeps);
    const topRes = await topLevelCatalog.executeTool("create_agent", {
      title: "captain",
      provider: "codex/gpt-6.3-astra",
      singletonKey: "captain:ren",
      initialPrompt: "skip",
    });
    expect(topRes.structuredContent).toMatchObject({ agentId: "cap-existing", reused: true });
    expect(ensureWorkspaceForCreate).not.toHaveBeenCalled();

    const parentCatalog = createRenToolCatalog({ ...sharedDeps, callerAgentId: caller.id });
    const parentRes = await parentCatalog.executeTool("create_agent", {
      title: "captain",
      provider: "codex/gpt-6.3-astra",
      workspaceId: "wks_local",
      detached: false,
      subscribe: true,
      singletonKey: "captain:ren",
      initialPrompt: "skip",
    });
    expect(parentRes.structuredContent).toMatchObject({
      agentId: "cap-existing",
      reused: true,
      subscribed: true,
    });
    expect(subscribeCalls).toHaveLength(1);
    expect(Object.hasOwn(subscribeCalls[0] ?? {}, "boundToParent")).toBe(false);

    await expect(
      parentCatalog.executeTool("create_agent", {
        title: "captain",
        provider: "codex/gpt-6.3-astra",
        workspaceId: "wks_local",
        singletonKey: "captain:ren",
        files: [join(cwd, "spec.md")],
        initialPrompt: "skip",
      }),
    ).rejects.toThrow("singletonKey cannot be combined with files");
  });

  it("serializes concurrent local create_workspace reuseExisting calls and rejects invalid combinations", async () => {
    const cwd = await tempDir();
    const workspaces: PersistedWorkspaceRecord[] = [];
    const createStarted = makeDeferred();
    const allowCreate = makeDeferred();
    let createCalls = 0;

    const workspaceRegistry = {
      listActive: async () => [...workspaces],
      listNearDirectories: async () => [...workspaces],
    } as unknown as WorkspaceRegistry;

    const workspaceArchiveOperations = new WorkspaceArchiveOperations();
    const workspaceProvisioning = {
      findActiveWorkspaceForDirectory: async (dir: string) =>
        workspaces.find((w) => w.cwd === dir && !w.archivedAt && !w.background) ?? null,
      createWorkspaceForDirectory: async (dir: string) => {
        createCalls += 1;
        createStarted.resolve();
        await allowCreate.promise;
        const created = makeWorkspace(`wks_${createCalls}`, dir);
        workspaces.push(created);
        return created;
      },
    };

    const reuseDirectoryWorkspace = (input: { cwd: string; projectId?: string }) =>
      reuseOrCreateDirectoryWorkspace(
        {
          workspaceRegistry,
          workspaceGitService: {
            getCheckout: async () => ({ isGit: false, worktreeRoot: null }) as never,
          },
          workspaceArchiveOperations,
          workspaceProvisioning,
        },
        input,
      );

    const catalog = createRenToolCatalog({
      logger: createTestLogger(),
      agentManager: {
        getPluginTools: () => [],
        getActiveCaller: () => null,
        listAgents: () => [],
        getAgent: () => null,
      },
      agentStorage: asAgentStorage({ get: async () => null }),
      providerSnapshotManager: { hasProvider: () => true },
      reuseDirectoryWorkspace,
      createDirectoryWorkspace: async (dir: string) => makeWorkspace("wks_fresh", dir),
    } as unknown as RenToolHostDependencies);

    const firstPromise = catalog.executeTool("create_workspace", {
      isolation: "local",
      path: cwd,
      reuseExisting: true,
    });
    await createStarted.promise;

    const secondPromise = catalog.executeTool("create_workspace", {
      isolation: "local",
      path: cwd,
      reuseExisting: true,
    });
    allowCreate.resolve();

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(createCalls).toBe(1);
    expect(first.structuredContent).toMatchObject({ workspaceId: "wks_1", reused: false });
    expect(second.structuredContent).toMatchObject({ workspaceId: "wks_1", reused: true });

    await expect(
      catalog.executeTool("create_workspace", {
        isolation: "worktree",
        path: cwd,
        reuseExisting: true,
      }),
    ).rejects.toThrow("reuseExisting requires isolation local");
    await expect(
      catalog.executeTool("create_workspace", {
        isolation: "local",
        path: cwd,
        title: "custom",
        reuseExisting: true,
      }),
    ).rejects.toThrow("reuseExisting cannot be combined");
    const bgWorkspace = createPersistedWorkspaceRecord({
      workspaceId: "wks_bg_caller",
      projectId: "prj_ren",
      cwd,
      kind: "local_checkout",
      displayName: "bg",
      title: null,
      isRenOwnedDirectory: false,
      background: true,
      metadata: {},
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      archivedAt: null,
    });
    const bgCaller = makeManagedAgent("bg-ws-caller", cwd, {
      workspaceId: bgWorkspace.workspaceId,
      background: false,
    });
    const bgCatalog = createRenToolCatalog({
      callerAgentId: bgCaller.id,
      logger: createTestLogger(),
      agentManager: {
        getPluginTools: () => [],
        getActiveCaller: () => null,
        listAgents: () => [bgCaller],
        getAgent: (id: string) => (id === bgCaller.id ? bgCaller : null),
      },
      agentStorage: asAgentStorage({ get: async () => null }),
      workspaceRegistry: {
        get: async (id: string) => (id === bgWorkspace.workspaceId ? bgWorkspace : null),
        listActive: async () => [...workspaces, bgWorkspace],
      },
      providerSnapshotManager: { hasProvider: () => true },
      reuseDirectoryWorkspace,
      createDirectoryWorkspace: async (dir: string) => makeWorkspace("wks_fresh", dir),
    } as unknown as RenToolHostDependencies);
    await expect(
      bgCatalog.executeTool("create_workspace", {
        isolation: "local",
        path: cwd,
        reuseExisting: true,
      }),
    ).rejects.toThrow("reuseExisting cannot be combined");
  });

  it("enforces singletonKey and reuseExisting end to end over WebSocket and remote host operations", async () => {
    ctx = await createDaemonTestContext();
    const repoDir = join(await tempDir(), "ren-repo");
    await mkdir(repoDir, { recursive: true });

    const [wsA, wsB] = await Promise.all([
      ctx.client.createWorkspace({
        source: { kind: "directory", path: repoDir, reuseExisting: true },
      }),
      ctx.client.createWorkspace({
        source: { kind: "directory", path: repoDir, reuseExisting: true },
      }),
    ]);
    expect(wsA.workspace?.id).toBeTruthy();
    expect(wsB.workspace?.id).toBe(wsA.workspace?.id);
    expect([wsA.reused, wsB.reused].toSorted((a, b) => Number(a) - Number(b))).toEqual([
      false,
      true,
    ]);

    const workspaceId = wsA.workspace!.id;
    const [agA, agB] = await Promise.all([
      ctx.client.createAgentResult({
        provider: "codex",
        cwd: repoDir,
        workspaceId,
        title: "captain",
        singletonKey: "captain:ren-repo",
      }),
      ctx.client.createAgentResult({
        provider: "codex",
        cwd: repoDir,
        workspaceId,
        title: "captain",
        singletonKey: "captain:ren-repo",
      }),
    ]);
    expect(agA.agent.id).toBe(agB.agent.id);
    expect([agA.reused, agB.reused].toSorted((a, b) => Number(a) - Number(b))).toEqual([
      false,
      true,
    ]);
    expect(agA.agent.labels[SINGLETON_KEY_LABEL]).toBe("captain:ren-repo");

    const resolver = createHostResolver({
      serverId: "origin",
      local: {} as never,
      caller: () => null,
      callerPolicy: { assertMutableLabels: () => {} },
      hosts: () => ({
        directory: async () => ({
          self: { serverId: "origin", label: "Origin", hostname: "origin", customLabel: null },
          hosts: [],
        }),
        use: async (_serverId, action) => action(ctx!.client),
      }),
    });

    const remoteWs = await resolver.use("peer", (host) =>
      host.createWorkspace({ isolation: "local", path: repoDir, reuseExisting: true }, {}),
    );
    expect(remoteWs.structuredContent).toMatchObject({ workspaceId, reused: true });

    const remoteReuse = await resolver.use("peer", (host) =>
      host.createAgent(
        {
          provider: "codex/gpt-5.4",
          title: "captain",
          workspaceId,
          detached: true,
          singletonKey: "captain:ren-repo",
          initialPrompt: "should not spawn duplicate",
        },
        {},
      ),
    );
    expect(remoteReuse.structuredContent).toMatchObject({ agentId: agA.agent.id, reused: true });

    const replayReuse = await ctx.client.createAgentResult({
      provider: "codex",
      cwd: repoDir,
      workspaceId,
      title: "captain",
      idempotencyKey: "reuse-receipt-key",
      singletonKey: "captain:ren-repo",
    });
    expect(replayReuse).toMatchObject({ agent: { id: agA.agent.id }, reused: true });

    const wsReplayKey = "ws-reuse-receipt-key";
    const wsReceiptFirst = await ctx.client.createWorkspace({
      idempotencyKey: wsReplayKey,
      source: { kind: "directory", path: repoDir, reuseExisting: true },
    });
    expect(wsReceiptFirst).toMatchObject({ workspace: { id: workspaceId }, reused: true });
    const wsReceiptReplay = await ctx.client.createWorkspace({
      idempotencyKey: wsReplayKey,
      source: { kind: "directory", path: repoDir, reuseExisting: true },
    });
    expect(wsReceiptReplay).toMatchObject({ workspace: { id: workspaceId }, reused: true });

    await ctx.client.archiveAgent(agA.agent.id);

    const replayedAfterArchive = await ctx.client.createAgentResult({
      provider: "codex",
      cwd: repoDir,
      workspaceId,
      title: "captain",
      idempotencyKey: "reuse-receipt-key",
      singletonKey: "captain:ren-repo",
    });
    expect(replayedAfterArchive).toMatchObject({ agent: { id: agA.agent.id }, reused: true });

    await expect(
      ctx.client.createAgentResult({
        provider: "codex",
        cwd: repoDir,
        workspaceId,
        title: "different-title",
        idempotencyKey: "reuse-receipt-key",
        singletonKey: "captain:ren-repo",
      }),
    ).rejects.toThrow("agent_request_key_conflict");

    const invalidNested = WorkspaceCreateRequestSchema.safeParse({
      type: "workspace.create.request",
      requestId: "req-1",
      source: { kind: "directory", path: repoDir, reuseExisting: true },
      agent: {
        config: { provider: "codex", cwd: repoDir },
        singletonKey: "captain:ren-repo",
      },
    });
    expect(invalidNested.success).toBe(false);

    const replacement = await resolver.use("peer", (host) =>
      host.createAgent(
        {
          provider: "codex/gpt-5.4",
          title: "captain",
          workspaceId,
          detached: true,
          singletonKey: "captain:ren-repo",
          initialPrompt: "boot replacement",
        },
        {},
      ),
    );
    expect(replacement.structuredContent).toMatchObject({ reused: false });
    expect((replacement.structuredContent as { agentId: string }).agentId).not.toBe(agA.agent.id);

    const lastInfo = ctx.client.getLastServerInfoMessage();
    expect(lastInfo?.features?.renSingletonAgents).toBe(true);
    expect(lastInfo?.features?.renDirectoryWorkspaceReuse).toBe(true);

    const rejectedWsId = "wks_1234567890abcdef";
    const rejectedKey = "ws-reuse-explicit-id";
    const invalidExplicit = await ctx.client.createWorkspace({
      idempotencyKey: rejectedKey,
      workspaceId: rejectedWsId,
      source: { kind: "directory", path: repoDir, reuseExisting: true },
    });
    expect(invalidExplicit.error).toContain("reuseExisting cannot be combined");
    const validAfterRejected = await ctx.client.createWorkspace({
      workspaceId: rejectedWsId,
      source: { kind: "directory", path: repoDir, reuseExisting: false },
    });
    expect(validAfterRejected.error).toBeNull();
    expect(validAfterRejected.workspace?.id).toBe(rejectedWsId);

    const unusedAgentId = "33333333-3333-4333-8333-333333333333";
    await expect(
      ctx.client.createAgentResult({
        agentId: unusedAgentId,
        provider: "codex",
        cwd: repoDir,
        workspaceId,
        singletonKey: "captain:ren-repo",
      }),
    ).rejects.toThrow("singletonKey cannot be combined with agentId");
    const createdWithExplicitId = await ctx.client.createAgent({
      agentId: unusedAgentId,
      provider: "codex",
      cwd: repoDir,
      workspaceId,
    });
    expect(createdWithExplicitId.id).toBe(unusedAgentId);

    const bgResolver = createHostResolver({
      serverId: "origin",
      local: {} as never,
      caller: () => ({ background: false, provider: "codex", currentModeId: null }),
      isCallerWorkspaceBackground: async () => true,
      callerPolicy: { assertMutableLabels: () => {} },
      hosts: () => ({
        directory: async () => ({
          self: { serverId: "origin", label: "Origin", hostname: "origin", customLabel: null },
          hosts: [],
        }),
        use: async (_serverId, action) => action(ctx!.client),
      }),
    });
    await expect(
      bgResolver.use("peer", (host) =>
        host.createWorkspace({ isolation: "local", path: repoDir, reuseExisting: true }, {}),
      ),
    ).rejects.toThrow("reuseExisting cannot be combined");
  });
});
