import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createAgentMessageDeliveryStub } from "./test-utils/session-stubs.js";
import {
  asLiveHeartbeats,
  createMessageReceiptsStub,
  createTestCreationService,
  createTestProjectConfigResources,
} from "./test-utils/session-stubs.js";
import { describe, expect, test, vi } from "vitest";
import path from "node:path";
import type pino from "pino";
import { Session, type SessionOptions } from "./session.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { asInternals, createStub } from "./test-utils/class-mocks.js";
import { createProviderSnapshotManagerStub } from "./test-utils/session-stubs.js";
import type {
  WorkspaceGitListener,
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitService,
} from "./workspace-git-service.js";
import type { SessionOutboundMessage } from "./messages.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { createNoopWorkspaceGitService } from "./test-utils/workspace-git-service-stub.js";
import { ACTIVE_WORKSPACE_POLICY_DEFAULTS } from "./session/workspace-git-observer/active-workspace-policy.js";
import type { AgentSnapshotPayload } from "./messages.js";
import { workspaceReadsFromListAll } from "./test-utils/workspace-reads.js";

interface SessionInternals {
  buildWorkspaceDescriptorMap: () => Promise<Map<string, unknown>>;
  listAgentPayloads: () => Promise<unknown[]>;
}

type WorkspaceUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace_update" }
>["payload"];

interface EmittedSessionMessage {
  type: string;
  payload: unknown;
}

function getWorkspaceUpdates(
  emitted: EmittedSessionMessage[],
): Array<{ type: "workspace_update"; payload: WorkspaceUpdatePayload }> {
  return emitted.filter((message) => message.type === "workspace_update") as Array<{
    type: "workspace_update";
    payload: WorkspaceUpdatePayload;
  }>;
}

function findLatestWorkspaceUpsert(
  emitted: EmittedSessionMessage[],
  workspaceId: string,
): Extract<WorkspaceUpdatePayload, { kind: "upsert" }>["workspace"] | undefined {
  const updates = getWorkspaceUpdates(emitted);
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const update = updates[index];
    if (update?.payload.kind === "upsert" && update.payload.workspace.id === workspaceId) {
      return update.payload.workspace;
    }
  }
  return undefined;
}

const REPO_CWD = path.resolve("/tmp/repo");

function createWorkspaceRuntimeSnapshot(
  cwd: string,
  overrides?: {
    git?: Partial<WorkspaceGitRuntimeSnapshot["git"]>;
  },
): WorkspaceGitRuntimeSnapshot {
  const base: WorkspaceGitRuntimeSnapshot = {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: null,
      currentBranch: "main",
      remoteUrl: "https://github.com/acme/repo.git",
      isRenOwnedWorktree: false,
      isDirty: false,
      baseRef: "main",
      aheadBehind: { ahead: 0, behind: 0 },
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
      hasRemote: true,
      diffStat: { additions: 1, deletions: 0 },
    },
  };

  return {
    cwd,
    git: {
      ...base.git,
      ...overrides?.git,
    },
  };
}

interface WorkspaceSubscription {
  params: { cwd: string };
  listener: WorkspaceGitListener;
  unsubscribe: ReturnType<typeof vi.fn>;
}

function createSessionForWorkspaceGitWatchTests(options?: {
  onBranchChanged?: (
    workspaceId: string,
    oldBranch: string | null,
    newBranch: string | null,
  ) => void;
  liveAgents?: Map<
    string,
    {
      id: string;
      cwd: string;
      workspaceId?: string;
      lifecycle: AgentSnapshotPayload["status"];
      pendingPermissions?: Map<string, unknown>;
      attention?: { requiresAttention: boolean; reason: string | null };
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      internal?: boolean;
      background?: boolean;
    }
  >;
  storedAgents?: Map<
    string,
    {
      id: string;
      cwd: string;
      workspaceId?: string;
      archivedAt?: string | null;
    }
  >;
}): {
  session: Session;
  emitted: EmittedSessionMessage[];
  projects: Map<string, ReturnType<typeof createPersistedProjectRecord>>;
  workspaces: Map<string, ReturnType<typeof createPersistedWorkspaceRecord>>;
  workspaceGitService: WorkspaceGitService & {
    registerWorkspace: ReturnType<typeof vi.fn>;
    getSnapshot: ReturnType<typeof vi.fn>;
    refresh: ReturnType<typeof vi.fn>;
    requestWorkingTreeWatch: ReturnType<typeof vi.fn>;
    scheduleRefreshForCwd: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  };
  subscriptions: WorkspaceSubscription[];
} {
  const emitted: EmittedSessionMessage[] = [];
  const projects = new Map<string, ReturnType<typeof createPersistedProjectRecord>>();
  const workspaces = new Map<string, ReturnType<typeof createPersistedWorkspaceRecord>>();
  const subscriptions: WorkspaceSubscription[] = [];
  const logger = {
    child: () => logger,
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const workspaceRuntimeStore = createWorkspaceRuntimeStore();
  const workspaceGitService = {
    ...createNoopWorkspaceGitService(),
    registerWorkspace: vi.fn((params: { cwd: string }, listener: WorkspaceGitListener) => {
      const unsubscribe = vi.fn();
      subscriptions.push({
        params,
        listener,
        unsubscribe,
      });
      return {
        unsubscribe,
      };
    }),
    getSnapshot: vi.fn(async (cwd: string) => {
      const snapshot = createWorkspaceRuntimeSnapshot(cwd);
      workspaceRuntimeStore.set(snapshot);
      return snapshot;
    }),
    refresh: vi.fn(async () => {}),
    requestWorkingTreeWatch: vi.fn(async (cwd: string) => ({
      repoRoot: cwd,
      unsubscribe: vi.fn(),
    })),
    scheduleRefreshForCwd: vi.fn(),
    dispose: vi.fn(),
  };

  const session = new Session({
    workspaceRuntimeStore,
    messageReceipts: createMessageReceiptsStub(),
    agentMessages: createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    ...createTestProjectConfigResources(),
    clientId: "test-client",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => emitted.push(message as { type: string; payload: unknown }),
    logger: createStub<pino.Logger>(logger),
    liveHeartbeats: asLiveHeartbeats(),
    renHome: "/tmp/ren-test",
    agentManager: createStub<SessionOptions["agentManager"]>({
      subscribe: () => () => {},
      listAgents: () => Array.from(options?.liveAgents?.values() ?? []),
      listProviderSubagentActivity: () => [],
      getAgent: (agentId: string) => options?.liveAgents?.get(agentId) ?? null,
    }),
    agentStorage: createStub<SessionOptions["agentStorage"]>({
      onRecordChange: () => () => {},
      listAll: async () => [],
      listActive: async () => [],
      listByWorkspaces: async () => [],
      lastUserMessageAtByWorkspace: async () => new Map<string, string>(),
      get: async (agentId: string) => options?.storedAgents?.get(agentId) ?? null,
    }),
    projectRegistry: createStub<SessionOptions["projectRegistry"]>({
      subscribeToMutations: () => () => {},
      initialize: async () => {},
      list: async () => Array.from(projects.values()),
      get: async (projectId: string) => projects.get(projectId) ?? null,
      upsert: async (record: ReturnType<typeof createPersistedProjectRecord>) => {
        projects.set(record.projectId, record);
      },
      archive: async (projectId: string, archivedAt: string) => {
        const existing = projects.get(projectId);
        if (!existing) return;
        projects.set(projectId, { ...existing, archivedAt, updatedAt: archivedAt });
      },
      remove: async (projectId: string) => {
        projects.delete(projectId);
      },
    }),
    workspaceRegistry: createStub<SessionOptions["workspaceRegistry"]>({
      subscribeToMutations: () => () => {},
      subscribeBeforePublish: () => () => {},
      isPublicationDeferred: () => false,
      isBroadcastDeferred: () => false,
      waitForDeferredPublication: async () => false,
      initialize: async () => {},
      hasPersistedState: async () => true,
      ...workspaceReadsFromListAll,
      listAll: async () => Array.from(workspaces.values()),
      listActive: async () =>
        Array.from(workspaces.values()).filter((record) => !record.archivedAt),
      get: async (workspaceId: string) => workspaces.get(workspaceId) ?? null,
      upsert: async (record: ReturnType<typeof createPersistedWorkspaceRecord>) => {
        workspaces.set(record.workspaceId, record);
      },
      archive: async (workspaceId: string, archivedAt: string) => {
        const existing = workspaces.get(workspaceId);
        if (!existing) return;
        workspaces.set(workspaceId, { ...existing, archivedAt, updatedAt: archivedAt });
      },
      remove: async (workspaceId: string) => {
        workspaces.delete(workspaceId);
      },
    }),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({
      onWorkspaceStateMayHaveChanged: () => {},
      invalidateForge: () => {},
      getMetrics: () => ({
        checkoutDiffTargetCount: 0,
        checkoutDiffSubscriptionCount: 0,
        checkoutDiffWatcherCount: 0,
        checkoutDiffFallbackRefreshTargetCount: 0,
      }),
      dispose: () => {},
    }),
    workspaceGitService,
    mcpBaseUrl: null,
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    terminalManager: null,
    onBranchChanged: options?.onBranchChanged,
  });

  asInternals<SessionInternals>(session).listAgentPayloads = async (): Promise<
    AgentSnapshotPayload[]
  > =>
    Array.from(options?.liveAgents?.values() ?? []).map((agent) => {
      const timestamp = (agent.updatedAt ?? new Date()).toISOString();
      const attentionReason =
        agent.attention?.reason === "finished" ||
        agent.attention?.reason === "error" ||
        agent.attention?.reason === "permission"
          ? agent.attention.reason
          : null;
      return {
        id: agent.id,
        provider: "claude",
        cwd: agent.cwd,
        workspaceId: agent.workspaceId,
        model: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        lastUserMessageAt: agent.lastUserMessageAt?.toISOString() ?? null,
        status: agent.lifecycle,
        capabilities: {
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: false,
          supportsMcpServers: false,
          supportsReasoningStream: false,
          supportsToolInvocations: true,
        },
        currentModeId: null,
        availableModes: [],
        pendingPermissions: [],
        persistence: null,
        title: null,
        labels: {},
        requiresAttention: agent.attention?.requiresAttention === true,
        attentionReason,
        archivedAt: null,
        background: agent.background === true,
      };
    });

  return {
    session,
    emitted,
    projects,
    workspaces,
    workspaceRuntimeStore,
    workspaceGitService,
    subscriptions,
  };
}

function seedGitWorkspace(input: {
  projects: Map<string, ReturnType<typeof createPersistedProjectRecord>>;
  workspaces: Map<string, ReturnType<typeof createPersistedWorkspaceRecord>>;
  projectId: string;
  workspaceId: string;
  cwd: string;
  name: string;
  updatedAt?: string;
}) {
  const timestamp = input.updatedAt ?? new Date().toISOString();
  input.projects.set(
    input.projectId,
    createPersistedProjectRecord({
      projectId: input.projectId,
      rootPath: input.cwd,
      displayName: "repo",
      kind: "git",
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
  );
  input.workspaces.set(
    input.workspaceId,
    createPersistedWorkspaceRecord({
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      cwd: input.cwd,
      displayName: input.name,
      kind: "local_checkout",
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
  );
}

function createRunningLiveAgent(workspaceId: string, cwd: string, id = `agent-${workspaceId}`) {
  return [
    id,
    {
      id,
      cwd,
      workspaceId,
      lifecycle: "running",
    },
  ] as const;
}

describe("workspace git watch targets", () => {
  test("emits one workspace_update when the workspace git service emits a changed snapshot", async () => {
    const { session, emitted, projects, workspaces, workspaceGitService, subscriptions } =
      createSessionForWorkspaceGitWatchTests({
        liveAgents: new Map([createRunningLiveAgent("ws-10", REPO_CWD)]),
      });
    const sessionAny = asInternals<SessionInternals>(session);
    seedGitWorkspace({
      projects,
      workspaces,
      projectId: "proj-1",
      workspaceId: "ws-10",
      cwd: REPO_CWD,
      name: "main",
    });
    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspace-demand",
      subscribe: {},
    });

    let descriptor = {
      id: "ws-10",
      projectId: "proj-1",
      projectDisplayName: "repo",
      projectRootPath: REPO_CWD,
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "done",
      activityAt: null,
      diffStat: { additions: 1, deletions: 0 },
      workspaceDirectory: REPO_CWD,
    };

    sessionAny.buildWorkspaceDescriptorMap = async () => new Map([[descriptor.id, descriptor]]);

    expect(workspaceGitService.registerWorkspace).toHaveBeenCalledWith(
      { cwd: REPO_CWD },
      expect.any(Function),
    );

    descriptor = {
      ...descriptor,
      name: "renamed-branch",
    };

    subscriptions[0]?.listener(
      createWorkspaceRuntimeSnapshot(REPO_CWD, {
        git: {
          currentBranch: "renamed-branch",
        },
      }),
    );

    await vi.waitFor(() => expect(getWorkspaceUpdates(emitted)).toHaveLength(1));

    const workspaceUpdates = getWorkspaceUpdates(emitted);
    expect(workspaceUpdates).toHaveLength(1);
    expect(workspaceUpdates[0]?.payload).toMatchObject({
      kind: "upsert",
      workspace: {
        id: "ws-10",
        name: "renamed-branch",
        diffStat: { additions: 1, deletions: 0 },
      },
    });

    await session.cleanup();
  });

  test("archiving a workspace releases its git watch subscription for the directory", async () => {
    const { session, projects, workspaces, subscriptions } = createSessionForWorkspaceGitWatchTests(
      {
        liveAgents: new Map([createRunningLiveAgent("ws-10", REPO_CWD)]),
      },
    );
    const sessionAny = asInternals<
      SessionInternals & { archiveWorkspaceRecord: (workspaceId: string) => Promise<void> }
    >(session);
    seedGitWorkspace({
      projects,
      workspaces,
      projectId: "proj-1",
      workspaceId: "ws-10",
      cwd: REPO_CWD,
      name: "main",
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspace-demand",
      subscribe: {},
    });
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]?.unsubscribe).not.toHaveBeenCalled();

    await sessionAny.archiveWorkspaceRecord("ws-10");

    expect(subscriptions[0]?.unsubscribe).toHaveBeenCalledTimes(1);

    await session.cleanup();
  });
});

describe("active workspace observation rule", () => {
  test("connect with 100 idle workspaces and 1 running workspace live-watches only the 1 running workspace while hydrating idle ones via one-shot refresh", async () => {
    const activeCwd = path.resolve("/tmp/scale-repo/active-one");
    const { session, projects, workspaces, workspaceGitService } =
      createSessionForWorkspaceGitWatchTests({
        liveAgents: new Map([createRunningLiveAgent("ws-active", activeCwd)]),
      });
    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60_000;
    const oldIso = new Date(nowMs - 14 * dayMs).toISOString();
    const recentIso = new Date(nowMs - 5 * 60_000).toISOString();

    projects.set(
      "proj-scale",
      createPersistedProjectRecord({
        projectId: "proj-scale",
        rootPath: path.resolve("/tmp/scale-repo"),
        displayName: "scale-repo",
        kind: "git",
        createdAt: oldIso,
        updatedAt: oldIso,
      }),
    );

    for (let index = 0; index < 100; index += 1) {
      const workspaceId = `ws-idle-${index}`;
      workspaces.set(
        workspaceId,
        createPersistedWorkspaceRecord({
          workspaceId,
          projectId: "proj-scale",
          cwd: path.resolve(`/tmp/scale-repo/idle-${index}`),
          displayName: `idle-${index}`,
          kind: "worktree",
          createdAt: oldIso,
          updatedAt: oldIso,
        }),
      );
    }

    workspaces.set(
      "ws-active",
      createPersistedWorkspaceRecord({
        workspaceId: "ws-active",
        projectId: "proj-scale",
        cwd: activeCwd,
        displayName: "active-one",
        kind: "worktree",
        createdAt: oldIso,
        updatedAt: recentIso,
      }),
    );

    try {
      await session.handleMessage({
        type: "fetch_workspaces_request",
        requestId: "req-scale",
        subscribe: {},
      });

      expect(workspaceGitService.registerWorkspace).toHaveBeenCalledTimes(1);
      expect(workspaceGitService.registerWorkspace).toHaveBeenCalledWith(
        { cwd: activeCwd },
        expect.any(Function),
      );
      await vi.waitFor(() =>
        expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith(
          expect.stringContaining("idle-"),
          {
            priority: "background",
            reason: "ambient-hydration",
          },
        ),
      );
    } finally {
      await session.cleanup();
    }
  });

  test("hydrates an idle foreground workspace via one-shot refresh and emits workspace_update without installing a live watcher", async () => {
    const idleCwd = path.resolve("/tmp/oneshot-repo");
    const { session, emitted, projects, workspaces, workspaceRuntimeStore, workspaceGitService } =
      createSessionForWorkspaceGitWatchTests();

    const oldIso = new Date(Date.now() - 10 * 24 * 60 * 60_000).toISOString();
    seedGitWorkspace({
      projects,
      workspaces,
      projectId: "proj-oneshot",
      workspaceId: "ws-oneshot",
      cwd: idleCwd,
      name: "feature-idle",
      updatedAt: oldIso,
    });

    const idleSnapshot = createWorkspaceRuntimeSnapshot(idleCwd, {
      git: {
        currentBranch: "feature-idle",
        diffStat: { additions: 12, deletions: 4 },
      },
    });
    workspaceGitService.getSnapshot.mockImplementationOnce(async () => {
      workspaceRuntimeStore.set(idleSnapshot);
      return idleSnapshot;
    });

    try {
      await session.handleMessage({
        type: "fetch_workspaces_request",
        requestId: "req-oneshot",
        subscribe: {},
      });

      await vi.waitFor(() => {
        const upserted = findLatestWorkspaceUpsert(emitted, "ws-oneshot");
        expect(upserted?.gitRuntime?.currentBranch).toBe("feature-idle");
        expect(upserted?.diffStat).toEqual({ additions: 12, deletions: 4 });
      });

      expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith(idleCwd, {
        priority: "background",
        reason: "ambient-hydration",
      });
      expect(workspaceGitService.registerWorkspace).not.toHaveBeenCalled();
    } finally {
      await session.cleanup();
    }
  });

  test("reopening an idle workspace via checkout_status_request promotes it to live watch, catches up external edits, and expires after the lease", async () => {
    vi.useFakeTimers();
    const startMs = Date.parse("2026-12-07T12:00:00.000Z");
    vi.setSystemTime(startMs);

    const { session, emitted, projects, workspaces, workspaceGitService, subscriptions } =
      createSessionForWorkspaceGitWatchTests();
    const oldIso = new Date(startMs - 10 * 24 * 60 * 60_000).toISOString();
    const idleCwd = path.resolve("/tmp/reopen-idle-repo");

    projects.set(
      "proj-reopen",
      createPersistedProjectRecord({
        projectId: "proj-reopen",
        rootPath: idleCwd,
        displayName: "reopen-repo",
        kind: "git",
        createdAt: oldIso,
        updatedAt: oldIso,
      }),
    );
    workspaces.set(
      "ws-idle",
      createPersistedWorkspaceRecord({
        workspaceId: "ws-idle",
        projectId: "proj-reopen",
        cwd: idleCwd,
        displayName: "idle-branch",
        kind: "local_checkout",
        createdAt: oldIso,
        updatedAt: oldIso,
      }),
    );

    try {
      await session.handleMessage({
        type: "fetch_workspaces_request",
        requestId: "req-sub-reopen",
        subscribe: {},
      });

      // Idle (> 24h, unpinned, done) workspace starts unwatched.
      expect(workspaceGitService.registerWorkspace).not.toHaveBeenCalled();

      // External edit happens while idle; reopening sends checkout_status_request.
      workspaceGitService.getSnapshot.mockResolvedValueOnce(
        createWorkspaceRuntimeSnapshot(idleCwd, {
          git: { currentBranch: "edited-on-disk", isDirty: true },
        }),
      );

      await session.handleMessage({
        type: "checkout_status_request",
        cwd: idleCwd,
        requestId: "req-reopen-status",
      });

      // Immediately promoted to live watch and forced fresh catch-up read.
      expect(workspaceGitService.registerWorkspace).toHaveBeenCalledTimes(1);
      expect(workspaceGitService.registerWorkspace).toHaveBeenCalledWith(
        { cwd: idleCwd },
        expect.any(Function),
      );
      expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith(idleCwd, {
        force: true,
        reason: "checkout-status-catchup",
      });
      expect(
        emitted.find(
          (message) =>
            message.type === "checkout_status_response" &&
            (message.payload as { requestId?: string }).requestId === "req-reopen-status",
        )?.payload,
      ).toMatchObject({
        cwd: idleCwd,
        currentBranch: "edited-on-disk",
        isDirty: true,
      });

      // Subsequent status read while already live-observed uses cached snapshot without forcing refresh.
      workspaceGitService.getSnapshot.mockClear();
      await session.handleMessage({
        type: "checkout_status_request",
        cwd: idleCwd,
        requestId: "req-warm-status",
      });
      expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith(idleCwd);

      // Once the 5-minute demand lease expires (plus reconcile debounce), the idle workspace unsubscribes.
      expect(subscriptions[0]?.unsubscribe).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(ACTIVE_WORKSPACE_POLICY_DEFAULTS.demandLeaseMs + 200);
      expect(subscriptions[0]?.unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      await session.cleanup();
      vi.useRealTimers();
    }
  });
});
