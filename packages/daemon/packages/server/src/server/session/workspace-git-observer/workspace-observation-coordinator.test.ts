import { resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceDescriptorPayload } from "../../messages.js";
import type {
  WorkspaceObservationStatusSnapshot,
} from "../../workspace-directory.js";
import type { WorkspaceGitRuntimeSnapshot } from "../../workspace-git-service.js";
import { createWorkspaceRuntimeStore } from "../../workspace-runtime-store/index.js";
import { createWorkspaceGitObserverService } from "./workspace-git-observer-service.js";
import {
  createWorkspaceObservationCoordinator,
  type WorkspaceTargetRef,
} from "./workspace-observation-coordinator.js";

const NOW_MS = Date.parse("2026-12-07T12:00:00.000Z");
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}

function makeDescriptor(
  id: string,
  cwd: string,
  overrides: Partial<WorkspaceDescriptorPayload> = {},
): WorkspaceDescriptorPayload {
  return {
    id,
    projectId: "proj-1",
    projectDisplayName: "repo",
    projectRootPath: cwd,
    workspaceDirectory: cwd,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: id,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    createdAt: isoAt(NOW_MS - 30 * DAY_MS),
    updatedAt: isoAt(NOW_MS - 30 * DAY_MS),
    lastUserMessageAt: null,
    pinnedAt: null,
    background: false,
    archivingAt: null,
    diffStat: null,
    ...overrides,
  } as WorkspaceDescriptorPayload;
}

interface TestSnapshotOverrides {
  git?: Partial<WorkspaceGitRuntimeSnapshot["git"]>;
}

function makeSnapshot(cwd: string, overrides?: TestSnapshotOverrides): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: null,
      worktreeRelativeCwd: null,
      currentBranch: "feature",
      remoteUrl: "https://github.com/acme/repo.git",
      isRenOwnedWorktree: true,
      isDirty: false,
      baseRef: "main",
      defaultBaseRef: "main",
      baseRefBranch: null,
      aheadBehind: { ahead: 1, behind: 0 },
      upstreamRef: null,
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
      upstreamState: "none",
      hasRemote: true,
      pullRemote: "origin",
      pushRemote: "origin",
      firstPushRemote: "origin",
      diffStat: null,
      ...overrides?.git,
    },
  };
}

function createDeferred<T>() {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

interface CoordinatorHarnessOptions {
  descriptors?: WorkspaceDescriptorPayload[];

  statusByWorkspaceId?: Map<string, WorkspaceObservationStatusSnapshot>;
  timelineAgentIds?: string[];
  resolveLiveAgentTarget?: (agentId: string) => WorkspaceTargetRef | null;
  resolveStoredAgentTarget?: (agentId: string) => Promise<WorkspaceTargetRef | null>;
  hasWorkspaceSubscriptions?: boolean;
  oneShotRefreshConcurrency?: number;
  transientRetryDelaysMs?: readonly number[];
  runtimeStore?: ReturnType<typeof createWorkspaceRuntimeStore>;
  autoStoreRefreshSnapshot?: boolean;
  refreshWorkspaceSnapshot?: (
    cwd: string,
    options?: { force?: boolean },
  ) => Promise<WorkspaceGitRuntimeSnapshot>;
}

interface RefreshCallRecord {
  cwd: string;
  force: boolean;
}

function createOrderedSteps<T>(steps: Array<() => Promise<T>>): () => Promise<T> {
  let index = 0;
  return () => {
    const step = steps[Math.min(index, steps.length - 1)]!;
    index += 1;
    return step();
  };
}

function createHarness(options?: CoordinatorHarnessOptions) {
  const registered: string[] = [];
  const unsubscribed: string[] = [];
  const liveListeners = new Map<string, (snapshot: WorkspaceGitRuntimeSnapshot) => void>();
  const refreshedCwds: string[] = [];
  const refreshCalls: RefreshCallRecord[] = [];
  const emittedOneShotCwds: string[] = [];
  const warnings: unknown[][] = [];
  const runtimeStore = options?.runtimeStore ?? createWorkspaceRuntimeStore();
  let statusCalls = 0;

  let coordinator!: ReturnType<typeof createWorkspaceObservationCoordinator>;

  const observer = createWorkspaceGitObserverService({
    workspaceGitService: {
      registerWorkspace: ({ cwd }, listener) => {
        registered.push(cwd);
        liveListeners.set(cwd, listener);
        return {
          unsubscribe: () => {
            unsubscribed.push(cwd);
            if (liveListeners.get(cwd) === listener) {
              liveListeners.delete(cwd);
            }
          },
        };
      },
    },
    emitWorkspaceUpdateForCwd: async () => {},
    onSnapshot: (cwd) => {
      coordinator.onLiveSnapshot(cwd);
    },
    logger: { warn: (...args: unknown[]) => warnings.push(args) } as never,
  });

  let descriptors = options?.descriptors ?? [];
  let timelineAgentIds = options?.timelineAgentIds ?? [];
  const statusByWorkspaceId = options?.statusByWorkspaceId ?? new Map();

  coordinator = createWorkspaceObservationCoordinator({
    observer,
    logger: { warn: (...args: unknown[]) => warnings.push(args) },
    hasWorkspaceSubscriptions: () => options?.hasWorkspaceSubscriptions ?? true,
    listSubscriptionDescriptors: () => descriptors,
    listObservationStatusByWorkspaceId: async () => {
      statusCalls += 1;
      return statusByWorkspaceId;
    },
    listSubscribedTimelineAgentIds: () => timelineAgentIds,
    resolveLiveAgentTarget: options?.resolveLiveAgentTarget ?? (() => null),
    resolveStoredAgentTarget: options?.resolveStoredAgentTarget ?? (async () => null),
    getRuntimeSnapshot: (cwd) => runtimeStore.get(cwd),
    isRuntimeSnapshotStale: (cwd) => runtimeStore.isStale(cwd),
    refreshWorkspaceSnapshot: async (cwd, refreshOptions) => {
      refreshedCwds.push(cwd);
      refreshCalls.push({ cwd, force: refreshOptions?.force === true });
      const snapshot = options?.refreshWorkspaceSnapshot
        ? await options.refreshWorkspaceSnapshot(cwd, refreshOptions)
        : makeSnapshot(cwd);
      if (options?.autoStoreRefreshSnapshot !== false) {
        runtimeStore.set(snapshot);
      }
      return snapshot;
    },
    onOneShotSnapshot: async (cwd) => {
      emittedOneShotCwds.push(cwd);
    },
    oneShotRefreshConcurrency: options?.oneShotRefreshConcurrency,
    transientRetryDelaysMs: options?.transientRetryDelaysMs,
  });

  return {
    coordinator,
    runtimeStore,
    registered,
    unsubscribed,
    liveListeners,
    refreshedCwds,
    refreshCalls,
    emittedOneShotCwds,
    warnings,
    statusByWorkspaceId,
    getStatusCalls: () => statusCalls,
    setDescriptors: (next: WorkspaceDescriptorPayload[]) => {
      descriptors = next;
    },
    setTimelineAgentIds: (next: string[]) => {
      timelineAgentIds = next;
    },
    emitLiveSnapshot: (cwd: string, snapshot: WorkspaceGitRuntimeSnapshot) => {
      runtimeStore.set(snapshot);
      liveListeners.get(resolve(cwd))?.(snapshot);
    },
  };
}

/** A coordinator whose passes all wait on reading one focused agent until the test resolves it. */
function createHeldPassHarness() {
  const agentRead = createDeferred<WorkspaceTargetRef | null>();
  const readStarted = createDeferred<void>();
  let agentReads = 0;
  const h = createHarness({
    descriptors: [makeDescriptor("ws-held", resolve("/repo/held-pass"))],
    timelineAgentIds: ["agent-stored"],
    resolveStoredAgentTarget: () => {
      agentReads += 1;
      readStarted.resolve();
      return agentRead.promise;
    },
  });
  h.coordinator.touchWorkspace("ws-held");
  return { ...h, agentRead, readStarted: readStarted.promise, agentReads: () => agentReads };
}

describe("createWorkspaceObservationCoordinator", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("skips redundant reconciles on steady-state streaming agent_state events and reconciles on status bucket change", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const cwd = resolve("/repo/stream-ws");
    const h = createHarness({
      descriptors: [makeDescriptor("ws-1", cwd)],
    });

    try {
      h.coordinator.onAgentState({
        id: "agent-1",
        workspaceId: "ws-1",
        lifecycle: "running",
        pendingPermissionCount: 0,
        requiresAttention: false,
        attentionReason: null,
      });
      await vi.advanceTimersByTimeAsync(200);
      expect(h.getStatusCalls()).toBe(1);

      // Repeated streaming state updates with the same (workspaceId, bucket) trigger zero reconciles.
      for (let i = 0; i < 10; i += 1) {
        h.coordinator.onAgentState({
          id: "agent-1",
          workspaceId: "ws-1",
          lifecycle: "running",
          pendingPermissionCount: 0,
          requiresAttention: false,
          attentionReason: null,
        });
      }
      await vi.advanceTimersByTimeAsync(200);
      expect(h.getStatusCalls()).toBe(1);

      // Transitioning to needs_input schedules a fresh reconcile.
      h.coordinator.onAgentState({
        id: "agent-1",
        workspaceId: "ws-1",
        lifecycle: "running",
        pendingPermissionCount: 1,
        requiresAttention: true,
        attentionReason: "permission",
      });
      await vi.advanceTimersByTimeAsync(200);
      expect(h.getStatusCalls()).toBe(2);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("logs stored-agent resolution failures instead of swallowing them silently", async () => {
    const cwd = resolve("/repo/error-ws");
    const h = createHarness({
      descriptors: [makeDescriptor("ws-1", cwd)],
      timelineAgentIds: ["agent-missing"],
      resolveStoredAgentTarget: async () => {
        throw new Error("disk read failed");
      },
    });

    try {
      await h.coordinator.reconcileNow();
      expect(h.warnings).toHaveLength(1);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("forgetWorkspace clears both demand lease and active observer in one call", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const cwd = resolve("/repo/forget-ws");
    const h = createHarness({
      descriptors: [makeDescriptor("ws-forget", cwd)],
    });

    try {
      h.coordinator.touchWorkspace("ws-forget");
      await h.coordinator.reconcileNow();
      expect(h.registered).toEqual([cwd]);
      expect(h.coordinator.isObservingGitCwd(cwd)).toBe(true);

      h.coordinator.forgetWorkspace("ws-forget");
      expect(h.unsubscribed).toEqual([cwd]);
      expect(h.coordinator.isObservingGitCwd(cwd)).toBe(false);

      // Even if descriptor is still listed, the cleared lease does not re-watch the idle workspace.
      await vi.advanceTimersByTimeAsync(200);
      expect(h.registered).toEqual([cwd]);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("reports directory-kind demanded workspaces as observed via isObservingCwd without registering git watchers or queueing git refresh", async () => {
    const dirCwd = resolve("/repo/plain-dir");
    const h = createHarness({
      descriptors: [
        makeDescriptor("ws-dir", dirCwd, {
          projectKind: "directory",
          workspaceKind: "directory",
        }),
      ],
    });

    try {
      await h.coordinator.reconcileNow();
      expect(h.registered).toEqual([]);
      expect(h.refreshedCwds).toEqual([]);
      expect(h.coordinator.isObservingCwd(dirCwd)).toBe(false);

      h.coordinator.touchWorkspace("ws-dir");
      await h.coordinator.reconcileNow();
      expect(h.registered).toEqual([]);
      expect(h.refreshedCwds).toEqual([]);
      expect(h.coordinator.isObservingGitCwd(dirCwd)).toBe(false);
      expect(h.coordinator.isObservingCwd(dirCwd)).toBe(true);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("focusing a workspace at the back of the one-shot queue removes it immediately and promotes it to live watch", async () => {
    const cwdA = resolve("/repo/a");
    const cwdB = resolve("/repo/b");
    const cwdC = resolve("/repo/c");
    const deferredByCwd = new Map<
      string,
      ReturnType<typeof createDeferred<WorkspaceGitRuntimeSnapshot>>
    >();

    const h = createHarness({
      oneShotRefreshConcurrency: 1,
      descriptors: [
        makeDescriptor("ws-a", cwdA, { updatedAt: isoAt(NOW_MS - HOUR_MS) }),
        makeDescriptor("ws-b", cwdB, { updatedAt: isoAt(NOW_MS - 2 * HOUR_MS) }),
        makeDescriptor("ws-c", cwdC, { updatedAt: isoAt(NOW_MS - 3 * HOUR_MS) }),
      ],
      resolveLiveAgentTarget: (agentId) =>
        agentId === "agent-c" ? { workspaceId: "ws-c", cwd: cwdC } : null,
      refreshWorkspaceSnapshot: (cwd) => {
        const deferred = createDeferred<WorkspaceGitRuntimeSnapshot>();
        deferredByCwd.set(cwd, deferred);
        return deferred.promise;
      },
    });

    try {
      await h.coordinator.reconcileNow();
      expect(h.refreshedCwds).toEqual([cwdA]);
      expect(h.coordinator.getMetrics().oneShotRefresh).toEqual({
        activeCount: 1,
        pendingCount: 2,
      });

      // Focus ws-c (at the back of the queue): immediately promoted to live watch and dropped from queue.
      h.setTimelineAgentIds(["agent-c"]);
      await h.coordinator.reconcileNow();

      expect(h.registered).toEqual([cwdC]);
      expect(h.coordinator.isObservingGitCwd(cwdC)).toBe(true);
      expect(h.coordinator.getMetrics().oneShotRefresh).toEqual({
        activeCount: 1,
        pendingCount: 1,
      });

      // Finish A and B: C never runs through the low-priority one-shot queue.
      deferredByCwd.get(cwdA)!.resolve(makeSnapshot(cwdA));
      await vi.waitFor(() => expect(h.refreshedCwds).toEqual([cwdA, cwdB]));
      deferredByCwd.get(cwdB)!.resolve(makeSnapshot(cwdB));
      await vi.waitFor(() =>
        expect(h.coordinator.getMetrics().oneShotRefresh).toEqual({
          activeCount: 0,
          pendingCount: 0,
        }),
      );
      expect(h.refreshedCwds).toEqual([cwdA, cwdB]);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("running -> attention releases live watchers and runs one forced flush per workspace", async () => {
    const firstCwd = resolve("/repo/run-to-attention-a");
    const secondCwd = resolve("/repo/run-to-attention-b");

    const firstSnapshotAfterExit = makeSnapshot(firstCwd);
    const secondSnapshotAfterExit = makeSnapshot(secondCwd);

    const h = createHarness({
      descriptors: [makeDescriptor("ws-first", firstCwd), makeDescriptor("ws-second", secondCwd)],
      statusByWorkspaceId: new Map<string, WorkspaceObservationStatusSnapshot>([
        [
          "ws-first",
          {
            status: "running",
            hasRunningActivity: true,
            activityAt: isoAt(NOW_MS),
            updatedAt: isoAt(NOW_MS),
            lastUserMessageAt: isoAt(NOW_MS),
          },
        ],
        [
          "ws-second",
          {
            status: "running",
            hasRunningActivity: true,
            activityAt: isoAt(NOW_MS),
            updatedAt: isoAt(NOW_MS),
            lastUserMessageAt: isoAt(NOW_MS),
          },
        ],
      ]),
      refreshWorkspaceSnapshot: async (cwd) =>
        new Map<string, WorkspaceGitRuntimeSnapshot>([
          [firstCwd, firstSnapshotAfterExit],
          [secondCwd, secondSnapshotAfterExit],
        ]).get(cwd) ?? makeSnapshot(cwd),
    });

    try {
      await h.coordinator.reconcileNow();
      expect(h.registered.toSorted()).toEqual([secondCwd, firstCwd].toSorted());

      h.emitLiveSnapshot(firstCwd, makeSnapshot(firstCwd));
      h.emitLiveSnapshot(secondCwd, secondSnapshotAfterExit);

      // Both agents finish their turns (running -> attention).
      h.statusByWorkspaceId.set("ws-first", {
        status: "attention",
        hasRunningActivity: false,
        activityAt: isoAt(NOW_MS),
        updatedAt: isoAt(NOW_MS),
        lastUserMessageAt: isoAt(NOW_MS),
      });
      h.statusByWorkspaceId.set("ws-second", {
        status: "attention",
        hasRunningActivity: false,
        activityAt: isoAt(NOW_MS),
        updatedAt: isoAt(NOW_MS),
        lastUserMessageAt: isoAt(NOW_MS),
      });

      await h.coordinator.reconcileNow();

      // Both release Mode 1 full file watchers immediately.
      expect(h.unsubscribed.toSorted()).toEqual([secondCwd, firstCwd].toSorted());
      expect(h.coordinator.isObservingGitCwd(firstCwd)).toBe(false);
      expect(h.coordinator.isObservingGitCwd(secondCwd)).toBe(false);

      // Both receive one forced background read.
      await vi.waitFor(() => expect(h.emittedOneShotCwds).toHaveLength(2));
      expect(h.refreshCalls.every((call) => call.force)).toBe(true);
      expect(h.emittedOneShotCwds.toSorted()).toEqual([secondCwd, firstCwd].toSorted());
      expect(h.coordinator.isObservingGitCwd(firstCwd)).toBe(false);
      expect(h.coordinator.isObservingGitCwd(secondCwd)).toBe(false);

      // Idempotent on subsequent reconciles: no extra forced refreshes fire.
      await h.coordinator.reconcileNow();
      expect(h.refreshCalls).toHaveLength(2);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("reconcileNow is idempotent after hydration or refresh errors and dispose cancels pending work", async () => {
    const okCwd = resolve("/repo/idempotent-ok");
    const failCwd = resolve("/repo/idempotent-fail");
    const slowCwd = resolve("/repo/dispose-slow");
    const pendingSlow = createDeferred<WorkspaceGitRuntimeSnapshot>();
    const refreshHandlerByCwd = new Map<string, () => Promise<WorkspaceGitRuntimeSnapshot>>([
      [okCwd, async () => makeSnapshot(okCwd)],
      [
        failCwd,
        async () => {
          throw new Error("corrupt repo");
        },
      ],
      [slowCwd, () => pendingSlow.promise],
    ]);

    const h = createHarness({
      oneShotRefreshConcurrency: 1,
      descriptors: [
        makeDescriptor("ws-ok", okCwd, { updatedAt: isoAt(NOW_MS - HOUR_MS) }),
        makeDescriptor("ws-fail", failCwd, { updatedAt: isoAt(NOW_MS - 2 * HOUR_MS) }),
      ],
      refreshWorkspaceSnapshot: (cwd) =>
        refreshHandlerByCwd.get(cwd)?.() ?? Promise.resolve(makeSnapshot(cwd)),
    });

    await h.coordinator.reconcileNow();
    await vi.waitFor(() =>
      expect(h.coordinator.getMetrics().oneShotRefresh).toEqual({
        activeCount: 0,
        pendingCount: 0,
      }),
    );
    expect(h.refreshedCwds).toEqual([okCwd, failCwd]);
    expect(h.warnings).toHaveLength(1);

    // Repeated reconcileNow() does not re-queue either the hydrated or failed cwd.
    await h.coordinator.reconcileNow();
    await h.coordinator.reconcileNow();
    expect(h.refreshedCwds).toEqual([okCwd, failCwd]);

    // Adding a slow workspace and disposing cancels pending work with no stale emissions.
    const neverStartedCwd = resolve("/repo/never-started");
    h.setDescriptors([
      makeDescriptor("ws-ok", okCwd, { updatedAt: isoAt(NOW_MS - HOUR_MS) }),
      makeDescriptor("ws-slow", slowCwd, { updatedAt: isoAt(NOW_MS - 3 * HOUR_MS) }),
      makeDescriptor("ws-never", neverStartedCwd, { updatedAt: isoAt(NOW_MS - 4 * HOUR_MS) }),
    ]);
    await h.coordinator.reconcileNow();
    expect(h.coordinator.getMetrics().oneShotRefresh).toEqual({ activeCount: 1, pendingCount: 1 });

    h.coordinator.dispose();
    pendingSlow.resolve(makeSnapshot(slowCwd));
    await vi.waitFor(() =>
      expect(h.coordinator.getMetrics().oneShotRefresh).toEqual({
        activeCount: 0,
        pendingCount: 0,
      }),
    );
    expect(h.refreshedCwds).toEqual([okCwd, failCwd, slowCwd]);
    expect(h.emittedOneShotCwds).toEqual([okCwd]);
  });

  test("immediate reconciles requested during a pass share one follow-up pass", async () => {
    const h = createHeldPassHarness();

    const pass = h.coordinator.reconcileNow();
    await h.readStarted;
    h.coordinator.scheduleReconcile({ immediate: true });
    h.coordinator.scheduleReconcile({ immediate: true });
    h.coordinator.scheduleReconcile({ immediate: true });
    h.agentRead.resolve(null);
    await pass;

    expect(h.agentReads()).toBe(2);
  });

  test("dispose during a pass drops the follow-up pass requested meanwhile", async () => {
    const h = createHeldPassHarness();

    const pass = h.coordinator.reconcileNow();
    await h.readStarted;
    h.coordinator.scheduleReconcile({ immediate: true });
    h.coordinator.dispose();
    h.agentRead.resolve(null);
    await pass;

    expect(h.agentReads()).toBe(1);
    expect(h.registered).toEqual([]);
    expect(h.warnings).toEqual([]);
  });

  test("prunes completed hydration markers when a workspace is removed so a re-added workspace at the same cwd hydrates", async () => {
    const reusedCwd = resolve("/repo/reused-cwd");
    const h = createHarness({
      descriptors: [makeDescriptor("ws-old", reusedCwd)],
    });

    try {
      await h.coordinator.reconcileNow();
      await vi.waitFor(() => expect(h.refreshedCwds).toEqual([reusedCwd]));

      // Remove the workspace and clear the shared runtime store (matching bootstrap.ts).
      h.setDescriptors([]);
      h.runtimeStore.remove(reusedCwd);
      await h.coordinator.reconcileNow();

      // Re-add a new workspace at the same directory -> must hydrate cleanly.
      h.setDescriptors([makeDescriptor("ws-new", reusedCwd)]);
      await h.coordinator.reconcileNow();
      await vi.waitFor(() => expect(h.refreshedCwds).toEqual([reusedCwd, reusedCwd]));
    } finally {
      h.coordinator.dispose();
    }
  });

  test("emits an already-hydrated shared runtime snapshot to a session whose bootstrap descriptor lacked Git data without re-running getSnapshot", async () => {
    const sharedCwd = resolve("/repo/shared-hydrated");
    const h = createHarness({
      descriptors: [makeDescriptor("ws-shared", sharedCwd)],
    });

    // Simulate another session hydrating the shared runtime store before this session reconciles.
    h.runtimeStore.set(makeSnapshot(sharedCwd));

    try {
      await h.coordinator.reconcileNow();
      await vi.waitFor(() => expect(h.emittedOneShotCwds).toEqual([sharedCwd]));
      // Zero duplicate getSnapshot calls because the shared store already had the hydrated snapshot.
      expect(h.refreshedCwds).toEqual([]);

      // Subsequent reconciles do not re-emit the same shared snapshot repeatedly.
      await h.coordinator.reconcileNow();
      expect(h.emittedOneShotCwds).toEqual([sharedCwd]);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("staggered transient retries still fire the second workspace when the earlier retry throws in onError", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const cwdA = resolve("/repo/stagger-a");
    const cwdB = resolve("/repo/stagger-b");
    const okB = makeSnapshot(cwdB);
    const deferredB = createDeferred<WorkspaceGitRuntimeSnapshot>();

    let callsA = 0;
    let callsB = 0;
    const nextA = createOrderedSteps<WorkspaceGitRuntimeSnapshot>([
      async () => {
        throw new Error("git status timeout");
      },
      async () => {
        throw new Error("git directory removed");
      },
    ]);
    const nextB = createOrderedSteps<WorkspaceGitRuntimeSnapshot>([
      () => deferredB.promise,
      async () => okB,
    ]);
    const handlersByCwd = new Map<string, () => Promise<WorkspaceGitRuntimeSnapshot>>([
      [
        cwdA,
        () => {
          callsA += 1;
          return nextA();
        },
      ],
      [
        cwdB,
        () => {
          callsB += 1;
          return nextB();
        },
      ],
    ]);
    const h = createHarness({
      transientRetryDelaysMs: [30_000, 120_000],
      descriptors: [
        makeDescriptor("ws-a", cwdA, { updatedAt: isoAt(NOW_MS - HOUR_MS) }),
        makeDescriptor("ws-b", cwdB, { updatedAt: isoAt(NOW_MS - 2 * HOUR_MS) }),
      ],
      refreshWorkspaceSnapshot: (cwd) =>
        handlersByCwd.get(cwd)?.() ?? Promise.resolve(makeSnapshot(cwd)),
    });

    try {
      await h.coordinator.reconcileNow();
      await vi.advanceTimersByTimeAsync(10);
      // A fails at t=0 (retryAt = t+30s). Resolve B 10s later so B's retryAt = t+40s.
      await vi.advanceTimersByTimeAsync(10_000);
      deferredB.reject(new Error("git status timeout"));
      await vi.advanceTimersByTimeAsync(10);
      expect(callsA).toBe(1);
      expect(callsB).toBe(1);

      // Advance 20s to t+30s: A retries and throws in onError; B's t+40s timer must stay armed!
      await vi.advanceTimersByTimeAsync(20_000);
      await vi.advanceTimersByTimeAsync(10);
      expect(callsA).toBe(2);
      expect(callsB).toBe(1);

      // Advance 10s to t+40s: B retries and recovers cleanly.
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(10);
      expect(callsB).toBe(2);
      expect(h.runtimeStore.get(cwdB)).toBe(okB);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("stale daemon runtimeStore snapshot from disconnected external change forces re-hydration on reconnect", async () => {
    const cwd = resolve("/repo/disconnected-change");
    const sharedStore = createWorkspaceRuntimeStore();
    const initial = makeSnapshot(cwd);
    const changedWhileDisconnected = makeSnapshot(cwd, {
      git: { currentBranch: "changed-while-away" },
    });

    // Session 1 hydrates workspace and then disconnects.
    const session1 = createHarness({
      runtimeStore: sharedStore,
      descriptors: [makeDescriptor("ws-1", cwd)],
      refreshWorkspaceSnapshot: async () => initial,
    });
    try {
      await session1.coordinator.reconcileNow();
      await vi.waitFor(() => expect(session1.refreshedCwds).toEqual([cwd]));
      expect(sharedStore.isStale(cwd)).toBe(false);
    } finally {
      session1.coordinator.dispose();
    }

    // While disconnected, external state invalidates the cwd (preserving displayed snapshot!).
    sharedStore.markStale(cwd);
    expect(sharedStore.get(cwd)?.git.currentBranch).toBe("feature");
    expect(sharedStore.isStale(cwd)).toBe(true);

    // Session 2 reconnects: the one-shot refresh forces re-hydration and clears staleness.
    const session2 = createHarness({
      runtimeStore: sharedStore,
      descriptors: [makeDescriptor("ws-1", cwd)],
      refreshWorkspaceSnapshot: async () => changedWhileDisconnected,
    });
    try {
      await session2.coordinator.reconcileNow();
      await vi.waitFor(() => {
        expect(session2.refreshCalls).toEqual([{ cwd, force: true }]);
        expect(session2.emittedOneShotCwds).toEqual([cwd]);
      });
      expect(sharedStore.isStale(cwd)).toBe(false);
      expect(sharedStore.get(cwd)?.git.currentBranch).toBe("changed-while-away");
    } finally {
      session2.coordinator.dispose();
    }
  });

  test("continues retrying thrown refresh errors at capped backoff after 3rd failure", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const cwd = resolve("/repo/transient-throw");
    let attempts = 0;
    const h = createHarness({
      transientRetryDelaysMs: [30_000, 120_000, 300_000],
      descriptors: [makeDescriptor("ws-thrown", cwd)],
      refreshWorkspaceSnapshot: async () => {
        attempts += 1;
        if (attempts < 5) throw new Error("transient spawn failure");
        return makeSnapshot(cwd);
      },
    });

    try {
      await h.coordinator.reconcileNow();
      await vi.advanceTimersByTimeAsync(10);
      expect(attempts).toBe(1);
      for (const [index, delayMs] of [30_000, 120_000, 300_000, 300_000].entries()) {
        await vi.advanceTimersByTimeAsync(delayMs);
        await vi.advanceTimersByTimeAsync(10);
        expect(attempts).toBe(index + 2);
      }
      await vi.advanceTimersByTimeAsync(300_000);
      expect(attempts).toBe(5);
      expect(h.emittedOneShotCwds).toEqual([cwd]);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("failed forced exit refresh keeps growing backoff across unrelated reconciles and sibling exits", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const cwdA = resolve("/repo/exit-backoff-a");
    const cwdB = resolve("/repo/exit-backoff-b");
    const hydratedA = makeSnapshot(cwdA);
    const hydratedB = makeSnapshot(cwdB);

    let attemptsA = 0;
    const nextA = createOrderedSteps<WorkspaceGitRuntimeSnapshot>([
      async () => {
        throw new Error("git status timeout");
      },
      async () => {
        throw new Error("git status timeout");
      },
      async () => hydratedA,
    ]);
    const handlersByCwd = new Map<string, () => Promise<WorkspaceGitRuntimeSnapshot>>([
      [
        cwdA,
        () => {
          attemptsA += 1;
          return nextA();
        },
      ],
      [cwdB, async () => hydratedB],
    ]);

    const h = createHarness({
      transientRetryDelaysMs: [30_000, 120_000],
      descriptors: [makeDescriptor("ws-a", cwdA), makeDescriptor("ws-b", cwdB)],
      statusByWorkspaceId: new Map<string, WorkspaceObservationStatusSnapshot>([
        [
          "ws-a",
          {
            status: "running",
            hasRunningActivity: true,
            activityAt: isoAt(NOW_MS),
            updatedAt: isoAt(NOW_MS),
            lastUserMessageAt: isoAt(NOW_MS),
          },
        ],
        [
          "ws-b",
          {
            status: "running",
            hasRunningActivity: true,
            activityAt: isoAt(NOW_MS),
            updatedAt: isoAt(NOW_MS),
            lastUserMessageAt: isoAt(NOW_MS),
          },
        ],
      ]),
      refreshWorkspaceSnapshot: (cwd) =>
        handlersByCwd.get(cwd)?.() ?? Promise.resolve(makeSnapshot(cwd)),
    });

    try {
      await h.coordinator.reconcileNow();
      h.emitLiveSnapshot(cwdA, hydratedA);
      h.emitLiveSnapshot(cwdB, hydratedB);

      // Workspace A leaves live watch -> forced exit refresh throws before publishing.
      h.statusByWorkspaceId.set("ws-a", {
        status: "attention",
        hasRunningActivity: false,
        activityAt: isoAt(NOW_MS),
        updatedAt: isoAt(NOW_MS),
        lastUserMessageAt: isoAt(NOW_MS),
      });
      await h.coordinator.reconcileNow();
      await vi.advanceTimersByTimeAsync(10);
      expect(attemptsA).toBe(1);

      // Unrelated reconcile before 30s must NOT clear backoff or retry workspace A early.
      await h.coordinator.reconcileNow();
      await vi.advanceTimersByTimeAsync(10);
      expect(attemptsA).toBe(1);

      // Workspace B leaving live watch before A's 30s deadline must NOT trigger A early.
      h.statusByWorkspaceId.set("ws-b", {
        status: "attention",
        hasRunningActivity: false,
        activityAt: isoAt(NOW_MS),
        updatedAt: isoAt(NOW_MS),
        lastUserMessageAt: isoAt(NOW_MS),
      });
      await h.coordinator.reconcileNow();
      await vi.advanceTimersByTimeAsync(10);
      expect(attemptsA).toBe(1);

      // At +30s, attempt 2 runs (still forced) and throws -> backoff MUST escalate to +120s.
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(10);
      expect(attemptsA).toBe(2);

      // At +30s later (total +60s), attempt 3 must NOT have run yet because backoff escalated to 120s.
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(10);
      expect(attemptsA).toBe(2);

      // After the remaining 90s (full 120s), attempt 3 runs with `{ force: true }` and succeeds.
      await vi.advanceTimersByTimeAsync(90_000);
      await vi.advanceTimersByTimeAsync(10);
      expect(attemptsA).toBe(3);
      expect(h.refreshCalls.filter((call) => call.cwd === cwdA)).toEqual([
        { cwd: cwdA, force: true },
        { cwd: cwdA, force: true },
        { cwd: cwdA, force: true },
      ]);
    } finally {
      h.coordinator.dispose();
    }
  });

  test("mid-flight invalidation during an initial one-shot read immediately queues a fresh forced read after completion", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const cwd = resolve("/repo/mid-flight-stale");
    const firstSnapshot = makeSnapshot(cwd, { git: { currentBranch: "main" } });
    const finalSnapshot = makeSnapshot(cwd, {
      git: { currentBranch: "feature-final" },
    });

    let resolveFirst!: (snapshot: WorkspaceGitRuntimeSnapshot) => void;
    let calls = 0;
    const runtimeStore = createWorkspaceRuntimeStore();
    const nextStep = createOrderedSteps<WorkspaceGitRuntimeSnapshot>([
      () =>
        new Promise<WorkspaceGitRuntimeSnapshot>((res) => {
          resolveFirst = res;
        }),
      async () => {
        runtimeStore.set(finalSnapshot, { clearStale: true });
        return finalSnapshot;
      },
    ]);
    const h = createHarness({
      runtimeStore,
      autoStoreRefreshSnapshot: false,
      descriptors: [makeDescriptor("ws-mid", cwd)],
      refreshWorkspaceSnapshot: () => {
        calls += 1;
        return nextStep();
      },
    });

    try {
      await h.coordinator.reconcileNow();
      expect(calls).toBe(1);

      // While the first one-shot read is in flight, an external invalidation marks the cwd stale.
      runtimeStore.markStale(cwd);
      // Pre-invalidation read finishes without clearing staleness (`clearStale: false`).
      runtimeStore.set(firstSnapshot, { clearStale: false });
      resolveFirst(firstSnapshot);
      await vi.advanceTimersByTimeAsync(10);

      // Coordinator immediately re-runs a forced refresh and picks up the final Git state.
      expect(calls).toBe(2);
      expect(h.refreshCalls).toEqual([
        { cwd, force: false },
        { cwd, force: true },
      ]);
      expect(runtimeStore.get(cwd)?.git.currentBranch).toBe("feature-final");
    } finally {
      h.coordinator.dispose();
    }
  });

  test("stale workspace whose forced refresh throws backs off instead of tight-looping", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const cwd = resolve("/repo/stale-error");
    const cachedSnapshot = makeSnapshot(cwd);
    const recoveredSnapshot = makeSnapshot(cwd);

    const runtimeStore = createWorkspaceRuntimeStore();
    runtimeStore.set(cachedSnapshot);
    runtimeStore.markStale(cwd);

    let calls = 0;
    const nextStep = createOrderedSteps<WorkspaceGitRuntimeSnapshot>([
      async () => {
        throw new Error("git status timeout");
      },
      async () => {
        runtimeStore.set(recoveredSnapshot, { clearStale: true });
        return recoveredSnapshot;
      },
    ]);
    const h = createHarness({
      runtimeStore,
      autoStoreRefreshSnapshot: false,
      transientRetryDelaysMs: [30_000, 120_000],
      descriptors: [makeDescriptor("ws-stale-err", cwd)],
      refreshWorkspaceSnapshot: () => {
        calls += 1;
        return nextStep();
      },
    });

    try {
      await h.coordinator.reconcileNow();
      await vi.advanceTimersByTimeAsync(10);
      expect(calls).toBe(1);
      expect(runtimeStore.isStale(cwd)).toBe(true);

      // Must NOT tight-loop before the 30s retry backoff expires.
      await vi.advanceTimersByTimeAsync(29_000);
      expect(calls).toBe(1);

      // After 30s backoff, retries with `{ force: true }`, and clears staleness.
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(10);
      expect(calls).toBe(2);
      expect(runtimeStore.isStale(cwd)).toBe(false);
    } finally {
      h.coordinator.dispose();
    }
  });
});
