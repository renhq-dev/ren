import {
  connectWorkspaceGitToRuntimeStore,
  createWorkspaceRuntimeStore,
} from "./workspace-runtime-store/index.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createForgeResolver, type ForgeResolver } from "../services/forge-resolver.js";
import type { ForgeService } from "../services/forge-service.js";
import {
  getCheckoutIdentity as getCheckoutIdentityUncached,
  getCheckoutSnapshotFacts as getCheckoutSnapshotFactsUncached,
  getCheckoutStatus as getCheckoutStatusUncached,
  resolveAbsoluteGitDir as resolveAbsoluteGitDirReal,
  type CheckoutIdentity,
  type CheckoutSnapshotFacts,
  type CheckoutStatusGit,
} from "../utils/checkout-git.js";
import {
  runGitCommand as runGitCommandReal,
  startGitCommandMetrics,
  stopGitCommandMetrics,
} from "../utils/run-git-command.js";
import {
  getWorkspaceGitObservationReensurePhaseMs,
  WorkspaceGitServiceImpl,
  type WorkspaceGitRuntimeSnapshot,
} from "./workspace-git-service.js";

const REPO_CWD = resolvePath("/tmp/repo");

function createLogger() {
  const logger = {
    child: () => logger,
    debug: vi.fn(),
    warn: vi.fn(),
  };
  return logger;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createAsyncSubscription() {
  return {
    updateIgnore: vi.fn(() => Promise.resolve()),
    unsubscribe: vi.fn(() => Promise.resolve()),
  };
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

function createCheckoutFacts(
  cwd: string,
  overrides?: Partial<Extract<CheckoutSnapshotFacts, { isGit: true }>>,
): CheckoutSnapshotFacts {
  return {
    isGit: true,
    worktreeRoot: cwd,
    currentBranch: "main",
    remoteUrl: "https://github.com/acme/repo.git",
    absoluteGitDir: join(cwd, ".git"),
    gitCommonDir: join(cwd, ".git"),
    renWorktree: { isRenOwnedWorktree: false },
    storedBaseRef: null,
    resolvedBaseRef: "main",
    mainRepoRoot: null,
    comparisonBaseRef: null,
    branchRemoteName: null,
    branchMergeRef: null,
    fetchRemotes: [],
    upstreamStatus: { state: "none" },
    pushTarget: null,
    ...overrides,
  };
}

function createCheckoutStatus(
  cwd: string,
  overrides?: Partial<CheckoutStatusGit>,
): CheckoutStatusGit {
  return {
    isGit: true,
    repoRoot: cwd,
    mainRepoRoot: null,
    currentBranch: "main",
    isDirty: false,
    baseRef: "main",
    aheadBehind: { ahead: 0, behind: 0 },
    aheadOfOrigin: 0,
    behindOfOrigin: 0,
    hasRemote: true,
    remoteUrl: "https://github.com/acme/repo.git",
    isRenOwnedWorktree: false,
    ...overrides,
  };
}

interface SnapshotOverrides {
  git?: Partial<WorkspaceGitRuntimeSnapshot["git"]>;
}

function createBaseSnapshot(cwd: string): WorkspaceGitRuntimeSnapshot {
  return {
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
}

function createSnapshot(cwd: string, overrides?: SnapshotOverrides): WorkspaceGitRuntimeSnapshot {
  const base = createBaseSnapshot(cwd);

  return {
    cwd,
    git: {
      ...base.git,
      ...overrides?.git,
    },
  };
}

function createGitHubServiceStub(): ForgeService {
  return {
    listPullRequests: vi.fn(async () => []),
    listIssues: vi.fn(async () => []),
    searchIssuesAndPrs: vi.fn(async () => ({
      items: [],
      featuresEnabled: true,
      githubFeaturesEnabled: true,
    })),
    getPullRequest: vi.fn(async () => ({
      number: 1,
      title: "PR",
      url: "https://github.com/acme/repo/pull/1",
      state: "OPEN",
      body: null,
      baseRefName: "main",
      headRefName: "feature",
      labels: [],
    })),
    getPullRequestHeadRef: vi.fn(async () => "feature"),
    getPullRequestCheckoutTarget: vi.fn(async ({ number }) => ({
      number,
      baseRefName: "main",
      headRefName: "feature",
      headOwnerLogin: null,
      headRepositorySshUrl: null,
      headRepositoryUrl: null,
      isCrossRepository: false,
      headTrust: { trusted: true },
    })),
    invalidate: vi.fn(),
  };
}

interface CreateServiceOptions {
  getCheckoutIdentity?: typeof getCheckoutIdentityUncached;
  subscribe?: ReturnType<typeof vi.fn>;
  getCheckoutSnapshotFacts?: ReturnType<typeof vi.fn>;
  getCheckoutStatus?: ReturnType<typeof vi.fn>;
  getCheckoutShortstat?: ReturnType<typeof vi.fn>;
  getCheckoutWorktreeState?: ReturnType<typeof vi.fn>;
  getCheckoutDiff?: ReturnType<typeof vi.fn>;
  resolveBranchCheckout?: ReturnType<typeof vi.fn>;
  listBranchSuggestions?: ReturnType<typeof vi.fn>;
  github?: ForgeService;
  forgeResolver?: ForgeResolver;
  resolveAbsoluteGitDir?: ReturnType<typeof vi.fn>;
  hasOriginRemote?: ReturnType<typeof vi.fn>;
  runGitFetch?: ReturnType<typeof vi.fn>;
  runGitCommand?: ReturnType<typeof vi.fn>;
  now?: () => Date;
  getWorkspaceGitSelfHealPhaseMs?: (cwd: string) => number;
}

function buildDefaultServiceDeps() {
  return {
    subscribe: vi.fn(async () => ({
      updateIgnore: vi.fn(async () => {}),
      unsubscribe: vi.fn(async () => {}),
    })),
    getCheckoutSnapshotFacts: vi.fn(async (cwd: string) => createCheckoutFacts(cwd)),
    getCheckoutRefDerivedState: vi.fn(async (_cwd, facts, current) => ({
      ...current,
      upstreamStatus: facts.upstreamStatus,
    })),
    getCheckoutStatus: vi.fn(async (cwd: string) => createCheckoutStatus(cwd)),
    getCheckoutIdentity: vi.fn(
      async (cwd: string): Promise<CheckoutIdentity> => ({
        isGit: true as const,
        gitCommonDir: null,
        repoRoot: cwd,
        mainRepoRoot: null,
        currentBranch: "main",
        remoteUrl: "https://github.com/acme/repo.git",
        isRenOwnedWorktree: false,
      }),
    ),
    readCheckoutCoverageState: vi.fn(async () => ({
      headOid: null,
      branchHead: "main",
      isDetached: false,
      isUnborn: false,
      upstreamName: null,
      upstreamGone: false,
      upstreamAheadBehind: null,
      isDirty: false,
      hasUntracked: false,
    })),
    getCheckoutShortstat: vi.fn(async () => ({
      additions: 1,
      deletions: 0,
    })),
    getCheckoutWorktreeState: vi.fn(),
    getCheckoutDiff: vi.fn(async () => ({ diff: "", structured: [] })),
    resolveBranchCheckout: vi.fn(async () => ({ kind: "not-found" })),
    listBranchSuggestions: vi.fn(async () => []),
    forgeOverrides: { github: createGitHubServiceStub() },
    resolveAbsoluteGitDir: vi.fn(async () => join(REPO_CWD, ".git")),
    hasOriginRemote: vi.fn(async () => false),
    runGitFetch: vi.fn(async () => {
      await createDeferred<void>().promise;
      return { changes: [], failures: [] };
    }),
    runGitCommand: vi.fn(async () => ({
      stdout: `${REPO_CWD}\n`,
      stderr: "",
      truncated: false,
      exitCode: 0,
      signal: null,
    })),
    getWorkspaceGitSelfHealPhaseMs: vi.fn(() => 30_000),
    createWatcherLivenessCanary: vi.fn(() => ({
      path: "",
      filterEvents: (events) => events,
      verify: vi.fn(async () => {}),
    })),
    now: () => new Date("2026-04-12T00:00:00.000Z"),
  };
}

function buildServiceDeps(options?: CreateServiceOptions) {
  const { github, ...rest } = options ?? {};
  const defaults = buildDefaultServiceDeps();
  const deps = {
    ...defaults,
    ...rest,
    forgeOverrides: github ? { github } : defaults.forgeOverrides,
  };
  deps.getCheckoutWorktreeState =
    options?.getCheckoutWorktreeState ??
    vi.fn(async (cwd: string) => {
      const status = await deps.getCheckoutStatus(cwd);
      if (!status.isGit) {
        throw new Error("Expected a git checkout");
      }
      return {
        isDirty: status.isDirty,
        diffStat: await deps.getCheckoutShortstat(),
      };
    });
  return deps;
}

function createService(options?: CreateServiceOptions) {
  return new WorkspaceGitServiceImpl({
    logger: createLogger() as never,
    renHome: "/tmp/ren-test",
    deps: buildServiceDeps(options),
  });
}

describe("WorkspaceGitServiceImpl primitive refresh entrypoint", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("getCheckout surfaces an unexpected Git read failure", async () => {
    const service = createService({
      getCheckoutIdentity: vi.fn(async (): Promise<CheckoutIdentity> => {
        throw new Error("Git read failed");
      }),
    });

    await expect(service.getCheckout(REPO_CWD)).rejects.toThrow("Git read failed");

    service.dispose();
  });

  test("getCheckout starts no Git command once its signal aborts", async () => {
    const controller = new AbortController();
    const reason = new Error("caller is gone");
    let commandOutcome: unknown;
    const service = createService({
      getCheckoutIdentity: async (_cwd, context): Promise<CheckoutIdentity> => {
        // Aborts mid-read, so the command is what has to notice. Its directory exists, so only the
        // signal can keep it from running.
        controller.abort(reason);
        commandOutcome = await context
          ?.runGitCommand?.(["version"], { cwd: process.cwd() })
          .catch((error: unknown) => error);
        return { isGit: false };
      },
    });

    await expect(service.getCheckout(REPO_CWD, { signal: controller.signal })).rejects.toBe(reason);

    expect(commandOutcome).toBe(reason);
    service.dispose();
  });

  test("getCheckout rejects an answer that outlived its signal instead of refreshing", async () => {
    const controller = new AbortController();
    const reason = new Error("caller is gone");
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) => createCheckoutFacts(cwd));
    const service = createService({
      getCheckoutSnapshotFacts,
      getCheckoutIdentity: async (): Promise<CheckoutIdentity> => {
        controller.abort(reason);
        return { isGit: false };
      },
    });
    await service.getSnapshot(REPO_CWD, { includeForge: false });
    const readsBefore = getCheckoutSnapshotFacts.mock.calls.length;

    await expect(service.getCheckout(REPO_CWD, { signal: controller.signal })).rejects.toBe(reason);

    expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(readsBefore);

    service.dispose();
  });

  test("getSnapshot returns the current snapshot without shelling out", async () => {
    let nowMs = Date.parse("2026-04-12T00:00:00.000Z");
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });

    await expect(service.getSnapshot(REPO_CWD, {})).resolves.toEqual(createSnapshot(REPO_CWD));
    nowMs += 1_000;
    await expect(service.getSnapshot(REPO_CWD, {})).resolves.toEqual(createSnapshot(REPO_CWD));

    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test("attributes Git commands submitted by a workspace refresh", async () => {
    const tempDir = realpathSync(mkdtempSync(join(tmpdir(), "workspace-git-provenance-")));
    const repoDir = join(tempDir, "repo");
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
    writeFileSync(join(repoDir, "tracked.txt"), "tracked\n");
    execFileSync("git", ["add", "tracked.txt"], { cwd: repoDir, stdio: "pipe" });
    execFileSync(
      "git",
      [
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=ren Test",
        "-c",
        "user.email=ren@example.test",
        "commit",
        "-m",
        "initial",
      ],
      { cwd: repoDir, stdio: "pipe" },
    );
    startGitCommandMetrics();
    const service = createService({
      getCheckoutSnapshotFacts: getCheckoutSnapshotFactsUncached as never,
      getCheckoutStatus: getCheckoutStatusUncached as never,
    });

    try {
      await service.getSnapshot(repoDir, {
        force: true,
        reason: "provenance-test",
      });

      const metrics = stopGitCommandMetrics();
      expect(metrics.submitted).toBeGreaterThan(0);
      expect(metrics.submissions.every((s) => s.provenance === "workspace-refresh:provenance-test")).toBe(
        true,
      );
    } finally {
      try {
        stopGitCommandMetrics();
      } catch {
      }
      service.dispose();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("getSnapshot cold-loads when no snapshot exists yet with one shell burst", async () => {
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const getCheckoutShortstat = vi.fn(async () => ({ additions: 1, deletions: 0 }));
    const service = createService({
      getCheckoutStatus,
      getCheckoutShortstat,
    });

    await expect(service.getSnapshot(REPO_CWD, {})).resolves.toEqual(createSnapshot(REPO_CWD));

    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    expect(getCheckoutShortstat).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test("getSnapshot reports an unresolved self-hosted remote as neutral unauthenticated", async () => {
    vi.useRealTimers();
    const previousPath = process.env.PATH;
    const emptyPathDir = mkdtempSync(join(tmpdir(), "workspace-git-no-forge-cli-"));
    process.env.PATH = emptyPathDir;
    const remoteUrl = "https://git.internal/acme/repo.git";
    const service = createService({
      getCheckoutSnapshotFacts: vi.fn(async (cwd: string) =>
        createCheckoutFacts(cwd, {
          remoteUrl,
        }),
      ),
      getCheckoutStatus: vi.fn(async (cwd: string) =>
        createCheckoutStatus(cwd, {
          remoteUrl,
        }),
      ),
    });

    try {
      await expect(service.getSnapshot(REPO_CWD, {})).resolves.toMatchObject({});
    } finally {
      service.dispose();
      if (previousPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = previousPath;
      }
      rmSync(emptyPathDir, { recursive: true, force: true });
    }
  });

  test("registerWorkspace returns a subscription without waiting for a cold snapshot", async () => {
    const checkoutStatusDeferred = createDeferred<CheckoutStatusGit>();
    const getCheckoutStatus = vi.fn(async () => checkoutStatusDeferred.promise);
    const service = createService({ getCheckoutStatus });
    const listener = vi.fn();

    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    expect(subscription).toEqual({ unsubscribe: expect.any(Function) });
    expect(getCheckoutStatus).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(listener.mock.lastCall?.[0] ?? null).toBeNull();

    await vi.waitFor(() => {
      expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    });
    await flushPromises();
    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    expect(listener.mock.lastCall?.[0] ?? null).toBeNull();

    checkoutStatusDeferred.resolve(createCheckoutStatus(REPO_CWD));

    await expect(service.getSnapshot(REPO_CWD, {})).resolves.toEqual(createSnapshot(REPO_CWD));
    expect(listener.mock.lastCall?.[0] ?? null).toEqual(createSnapshot(REPO_CWD));

    subscription.unsubscribe();
    service.dispose();
  });

  test("forced getSnapshot bypasses the internal min-gap and re-shells", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });

    await service.getSnapshot(REPO_CWD, {});
    nowMs = 1;
    await service.getSnapshot(REPO_CWD, { force: true, reason: "test" });

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("forced getSnapshot emits even when the fingerprint matches", async () => {
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({ getCheckoutStatus });
    await service.getSnapshot(REPO_CWD, {});

    const listener = vi.fn();
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    await service.getSnapshot(REPO_CWD, { force: true, reason: "test" });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(createSnapshot(REPO_CWD));

    subscription.unsubscribe();
    service.dispose();
  });

  test("non-forced refresh with a matching fingerprint does not emit", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) =>
      createCheckoutStatus(cwd, { remoteUrl: null }),
    );
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    await service.getSnapshot(REPO_CWD, {});

    const listener = vi.fn();
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, listener);

    nowMs = 3_000;
    await service.refresh(REPO_CWD);

    expect(listener).not.toHaveBeenCalled();

    subscription.unsubscribe();
    service.dispose();
  });

  test("two concurrent getSnapshot calls produce one shell burst and share the result", async () => {
    const checkoutStatusDeferred = createDeferred<CheckoutStatusGit>();
    const getCheckoutStatus = vi.fn(async () => checkoutStatusDeferred.promise);
    const service = createService({ getCheckoutStatus });

    const first = service.getSnapshot(REPO_CWD, {});
    const second = service.getSnapshot(join(REPO_CWD, "."), {});
    await vi.waitFor(() => {
      expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    });
    await flushPromises();
    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    checkoutStatusDeferred.resolve(createCheckoutStatus(REPO_CWD));

    await expect(Promise.all([first, second])).resolves.toEqual([
      createSnapshot(REPO_CWD),
      createSnapshot(REPO_CWD),
    ]);
    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test("non-forced getSnapshot returns the current snapshot during an in-flight refresh", async () => {
    let nowMs = Date.parse("2026-04-12T00:00:00.000Z");
    const refreshStatus = createDeferred<CheckoutStatusGit>();
    const getCheckoutStatus = vi
      .fn<(cwd: string) => Promise<CheckoutStatusGit>>()
      .mockImplementationOnce(async (cwd: string) => createCheckoutStatus(cwd))
      .mockImplementationOnce(async () => {
        const status = await refreshStatus.promise;
        return { ...status, currentBranch: "feature" };
      });
    const getCheckoutShortstat = vi.fn(async () => ({ additions: 4, deletions: 2 }));
    const service = createService({
      getCheckoutStatus,
      getCheckoutShortstat,
      now: () => new Date(nowMs),
    });

    await expect(service.getSnapshot(REPO_CWD, {})).resolves.toEqual(
      createSnapshot(REPO_CWD, {
        git: { diffStat: { additions: 4, deletions: 2 } },
      }),
    );

    const initialSnapshot = createSnapshot(REPO_CWD, {
      git: { diffStat: { additions: 4, deletions: 2 } },
    });

    nowMs += 3_000;
    const refresh = service.refresh(REPO_CWD);
    await flushPromises();
    const directRead = service.getSnapshot(REPO_CWD, {});

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);
    expect(getCheckoutShortstat).toHaveBeenCalledTimes(1);
    await expect(directRead).resolves.toEqual(initialSnapshot);

    refreshStatus.resolve(createCheckoutStatus(REPO_CWD, { currentBranch: "feature" }));
    await refresh;
    // A branch change resets the PR status but not where the same remote lives on the web.
    expect(await service.getSnapshot(REPO_CWD, {})).toEqual({
      ...createSnapshot(REPO_CWD, {
        git: {
          currentBranch: "feature",
          diffStat: { additions: 4, deletions: 2 },
        },
      }),
    });
    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);
    expect(getCheckoutShortstat).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("five ref-watch-triggered refreshes within debounce produce one shell burst", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    await service.getSnapshot(REPO_CWD, {});

    nowMs = 3_000;
    for (let index = 0; index < 5; index += 1) {
      service.scheduleRefreshForCwd(REPO_CWD);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("a forced call during an in-flight non-forced refresh queues one forced re-run", async () => {
    let nowMs = 0;
    const secondRefresh = createDeferred<CheckoutStatusGit>();
    const getCheckoutStatus = vi
      .fn<() => Promise<CheckoutStatusGit>>()
      .mockImplementationOnce(async () => createCheckoutStatus(REPO_CWD))
      .mockImplementationOnce(async () => secondRefresh.promise)
      .mockImplementation(async () => createCheckoutStatus(REPO_CWD));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    await service.getSnapshot(REPO_CWD, {});

    nowMs = 3_000;
    const refreshPromise = service.refresh(REPO_CWD);
    await flushPromises();
    const forcedPromise = service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test",
    });
    const duplicateForcedPromise = service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test",
    });
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    secondRefresh.resolve(createCheckoutStatus(REPO_CWD));
    await Promise.all([refreshPromise, forcedPromise, duplicateForcedPromise]);

    expect(getCheckoutStatus).toHaveBeenCalledTimes(3);

    service.dispose();
  });

  test("a forced call during an in-flight forced refresh does not queue another re-run", async () => {
    const forcedRefresh = createDeferred<CheckoutStatusGit>();
    const getCheckoutStatus = vi
      .fn<() => Promise<CheckoutStatusGit>>()
      .mockImplementationOnce(async () => createCheckoutStatus(REPO_CWD))
      .mockImplementationOnce(async () => forcedRefresh.promise);
    const service = createService({ getCheckoutStatus });
    await service.getSnapshot(REPO_CWD, {});

    const first = service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test",
    });
    await flushPromises();
    const second = service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test",
    });
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    forcedRefresh.resolve(createCheckoutStatus(REPO_CWD));
    await Promise.all([first, second]);

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("ref-watch firing during an in-flight forced refresh does not produce an extra shell burst", async () => {
    const forcedRefresh = createDeferred<CheckoutStatusGit>();
    const getCheckoutStatus = vi
      .fn<() => Promise<CheckoutStatusGit>>()
      .mockImplementationOnce(async () => createCheckoutStatus(REPO_CWD))
      .mockImplementationOnce(async () => forcedRefresh.promise);
    const service = createService({ getCheckoutStatus });
    await service.getSnapshot(REPO_CWD, {});

    const forcePromise = service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test",
    });
    await flushPromises();
    service.scheduleRefreshForCwd(REPO_CWD);
    await vi.advanceTimersByTimeAsync(1_000);
    await flushPromises();

    forcedRefresh.resolve(createCheckoutStatus(REPO_CWD));
    await forcePromise;

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("internal min-gap throttles back-to-back non-forced refreshes", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    await service.getSnapshot(REPO_CWD, {});

    nowMs = 3_000;
    await service.refresh(REPO_CWD);
    nowMs = 3_001;
    await service.refresh(REPO_CWD);

    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("non-forced getSnapshot keeps returning the current snapshot after time passes", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    await service.getSnapshot(REPO_CWD, {});

    nowMs = 16_000;
    await service.getSnapshot(REPO_CWD, {});

    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    service.dispose();
  });

  test("quiet observed workspaces do not refresh git on the observation re-ensure timer", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    const initialSnapshotReady = createDeferred<void>();
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, () => {
      initialSnapshotReady.resolve();
    });
    await initialSnapshotReady.promise;

    nowMs = 120_000;
    await vi.advanceTimersByTimeAsync(120_000);
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
    service.dispose();
  });

  test("observation re-ensure phase is stable across process restarts", () => {
    expect(getWorkspaceGitObservationReensurePhaseMs("/tmp/repo")).toBe(54_185);
    expect(getWorkspaceGitObservationReensurePhaseMs("/tmp/staggered-repo")).toBe(9_817);
  });

  test("observation re-ensure retries setup even when the git snapshot is still recent", async () => {
    let nowMs = 0;
    const getCheckoutSnapshotFacts = vi
      .fn<(cwd: string) => Promise<CheckoutSnapshotFacts>>()
      .mockRejectedValueOnce(new Error("git facts temporarily unavailable"))
      .mockImplementation(async (cwd: string) => createCheckoutFacts(cwd, { remoteUrl: null }));
    const getCheckoutStatus = vi.fn(async (cwd: string) =>
      createCheckoutStatus(cwd, { remoteUrl: null }),
    );
    const subscribe = vi.fn(async () => createAsyncSubscription());
    const readCheckoutCoverageState = vi.fn(async () => ({
      headOid: null,
      branchHead: "main",
      isDetached: false,
      isUnborn: false,
      upstreamName: null,
      upstreamGone: false,
      upstreamAheadBehind: null,
      isDirty: false,
      hasUntracked: false,
    }));
    const service = createService({
      getCheckoutSnapshotFacts,
      getCheckoutStatus,
      readCheckoutCoverageState,
      subscribe,
      now: () => new Date(nowMs),
    });

    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await vi.waitFor(() => {
      expect(getCheckoutSnapshotFacts).toHaveBeenCalled();
      expect(service.getMetrics().workspaceObservationSetupInFlightCount).toBe(0);
      expect(service.getMetrics().workspaceRefreshInFlightCount).toBe(0);
    });

    expect(getCheckoutSnapshotFacts).toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();

    nowMs = 30_000;
    await service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "recovered-git-read",
    });
    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);
    expect(subscribe).not.toHaveBeenCalled();

    nowMs = 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    await flushPromises();

    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
    // Setup itself does no snapshot read; once the watcher covers the tree, the
    // lightweight coverage probe verifies state without a redundant full checkout read.
    await vi.waitFor(() => expect(readCheckoutCoverageState).toHaveBeenCalledTimes(1));
    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
    service.dispose();
  });

  test("stale workspace watcher callbacks do not refresh after unsubscribe", async () => {
    const watchCallbacks: Array<{
      path: string;
      callback: (error: Error | null, events: Array<{ path: string; type: "update" }>) => void;
    }> = [];
    const subscribe = vi.fn(
      async (watchPath: string, callback: (typeof watchCallbacks)[number]["callback"]) => {
        watchCallbacks.push({ path: watchPath, callback });
        return createAsyncSubscription();
      },
    );
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      resolveAbsoluteGitDir: vi.fn(async () => join(REPO_CWD, ".git")),
      subscribe,
    });

    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    await flushPromises();

    await vi.waitFor(() => {
      expect(watchCallbacks.length).toBeGreaterThan(0);
    });
    const workingTreeCallback = watchCallbacks.find((entry) => entry.path === REPO_CWD)?.callback;
    expect(workingTreeCallback).toBeTypeOf("function");
    const callsBeforeStaleCallback = getCheckoutStatus.mock.calls.length;

    subscription.unsubscribe();
    workingTreeCallback?.(null, [{ path: join(REPO_CWD, "file.ts"), type: "update" }]);
    await vi.advanceTimersByTimeAsync(1_000);
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(callsBeforeStaleCallback);

    service.dispose();
  });

  test("multiple subscribers on the same target do not duplicate periodic git work", async () => {
    let nowMs = 0;
    const getCheckoutSnapshotFacts = vi.fn(async (cwd: string) =>
      createCheckoutFacts(cwd, { remoteUrl: null }),
    );
    const getCheckoutStatus = vi.fn(async (cwd: string) =>
      createCheckoutStatus(cwd, { remoteUrl: null }),
    );
    const service = createService({
      getCheckoutSnapshotFacts,
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    const first = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());
    const second = service.registerWorkspace({ cwd: join(REPO_CWD, ".") }, vi.fn());
    await service.getSnapshot(REPO_CWD, {});

    nowMs = 120_000;
    await vi.advanceTimersByTimeAsync(120_000);
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    first.unsubscribe();
    second.unsubscribe();
    service.dispose();
  });

  test("unsubscribe with no remaining subscribers clears the observation re-ensure timer", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    const subscription = service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());

    subscription.unsubscribe();
    nowMs = 600_000;
    await vi.advanceTimersByTimeAsync(600_000);
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(0);

    service.dispose();
  });

  test("service disposal clears all observation re-ensure timers", async () => {
    let nowMs = 0;
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      now: () => new Date(nowMs),
    });
    service.registerWorkspace({ cwd: REPO_CWD }, vi.fn());

    service.dispose();
    nowMs = 600_000;
    await vi.advanceTimersByTimeAsync(600_000);
    await flushPromises();

    expect(getCheckoutStatus).toHaveBeenCalledTimes(0);
  });
});

describe("WorkspaceGitServiceImpl D2 read methods", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("suggestBranchesForCwd cold-loads, warms, forces, and coalesces per query", async () => {
    let nowMs = 0;
    const suggestions = [{ name: "feature", committerDate: 1, hasLocal: true, hasRemote: false }];
    const suggestionsDeferred = createDeferred<typeof suggestions>();
    const listBranchSuggestions = vi
      .fn()
      .mockImplementationOnce(async () => suggestionsDeferred.promise)
      .mockResolvedValue(suggestions);
    const service = createService({
      listBranchSuggestions,
      now: () => new Date(nowMs),
    });

    const first = service.suggestBranchesForCwd(REPO_CWD, { query: "feat", limit: 5 });
    const second = service.suggestBranchesForCwd(join(REPO_CWD, "."), {
      query: "feat",
      limit: 5,
    });
    await flushPromises();

    expect(listBranchSuggestions).toHaveBeenCalledTimes(1);
    suggestionsDeferred.resolve(suggestions);
    await expect(Promise.all([first, second])).resolves.toEqual([suggestions, suggestions]);

    nowMs = 1_000;
    await service.suggestBranchesForCwd(REPO_CWD, { query: "feat", limit: 5 });
    expect(listBranchSuggestions).toHaveBeenCalledTimes(1);

    await service.suggestBranchesForCwd(
      REPO_CWD,
      { query: "feat", limit: 5 },
      { force: true, reason: "test" },
    );
    expect(listBranchSuggestions).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("resolveRepoRoot cold-loads via getCheckoutIdentity, warms, forces, coalesces, and uses warm snapshot without shelling out", async () => {
    let nowMs = 0;
    const identityDeferred = createDeferred<CheckoutIdentity>();
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const getCheckoutIdentity = vi
      .fn<typeof getCheckoutIdentityUncached>()
      .mockImplementationOnce(async () => identityDeferred.promise)
      .mockResolvedValue({
        isGit: true as const,
        gitCommonDir: null,
        repoRoot: REPO_CWD,
        mainRepoRoot: null,
        currentBranch: "main",
        remoteUrl: "https://github.com/acme/repo.git",
        isRenOwnedWorktree: false,
      });
    const service = createService({
      getCheckoutStatus,
      getCheckoutIdentity,
      now: () => new Date(nowMs),
    });

    const first = service.resolveRepoRoot(REPO_CWD);
    const second = service.resolveRepoRoot(join(REPO_CWD, "."));
    await vi.waitFor(() => {
      expect(getCheckoutIdentity).toHaveBeenCalledTimes(1);
    });
    await flushPromises();
    expect(getCheckoutIdentity).toHaveBeenCalledTimes(1);
    expect(getCheckoutStatus).not.toHaveBeenCalled();
    identityDeferred.resolve({
      isGit: true,
      gitCommonDir: null,
      repoRoot: REPO_CWD,
      mainRepoRoot: null,
      currentBranch: "main",
      remoteUrl: "https://github.com/acme/repo.git",
      isRenOwnedWorktree: false,
    });
    await expect(Promise.all([first, second])).resolves.toEqual([REPO_CWD, REPO_CWD]);

    nowMs = 1_000;
    await service.resolveRepoRoot(REPO_CWD);
    expect(getCheckoutIdentity).toHaveBeenCalledTimes(1);

    await service.resolveRepoRoot(REPO_CWD, { force: true, reason: "test" });
    expect(getCheckoutIdentity).toHaveBeenCalledTimes(2);
    expect(getCheckoutStatus).not.toHaveBeenCalled();

    // Once a warm snapshot exists, resolveRepoRoot reads from latestSnapshot with zero identity calls.
    await service.getSnapshot(REPO_CWD);
    nowMs = 60_000;
    await expect(service.resolveRepoRoot(REPO_CWD)).resolves.toBe(REPO_CWD);
    expect(getCheckoutIdentity).toHaveBeenCalledTimes(2);

    service.dispose();
  });

  test("working tree observation prunes ignored trees but retains trees with tracked files", async () => {
    const tempDir = realpathSync(mkdtempSync(join(tmpdir(), "workspace-git-service-ignored-")));
    const repoDir = join(tempDir, "repo");
    mkdirSync(join(repoDir, "ignored", "deep"), { recursive: true });
    mkdirSync(join(repoDir, "mixed"), { recursive: true });
    mkdirSync(join(repoDir, "kept"), { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
    writeFileSync(join(repoDir, ".gitignore"), "ignored/\nmixed/\n");
    writeFileSync(join(repoDir, "ignored", "log.txt"), "noise\n");
    writeFileSync(join(repoDir, "ignored", "deep", "log.txt"), "noise\n");
    writeFileSync(join(repoDir, "mixed", "tracked.txt"), "tracked\n");
    writeFileSync(join(repoDir, "kept", "file.txt"), "keep\n");
    execFileSync("git", ["add", "-f", "mixed/tracked.txt"], { cwd: repoDir, stdio: "pipe" });

    const subscribe = vi.fn(async () => createAsyncSubscription());

    const service = createService({
      subscribe,
      runGitCommand: runGitCommandReal as never,
      getCheckoutSnapshotFacts: getCheckoutSnapshotFactsUncached as never,
      getCheckoutStatus: getCheckoutStatusUncached as never,
      resolveAbsoluteGitDir: resolveAbsoluteGitDirReal as never,
    });

    try {
      const subscription = await service.requestWorkingTreeWatch(repoDir, vi.fn());

      const ignoredRoot = join(repoDir, "ignored");
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(subscribe).toHaveBeenCalledWith(repoDir, expect.any(Function), {
        ignore: [join(repoDir, ".git"), ignoredRoot],
        precision: "exact",
        signal: expect.any(AbortSignal),
      });

      subscription.unsubscribe();
    } finally {
      service.dispose();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("onWorkspaceStateMayHaveChanged invalidates github cache and schedules a forced refresh", async () => {
    const github = createGitHubServiceStub();
    const getCheckoutStatus = vi.fn(async (cwd: string) => createCheckoutStatus(cwd));
    const service = createService({
      getCheckoutStatus,
      forgeResolver: createForgeResolver({
        resolveRemoteUrl: async () => "https://github.com/acme/repo.git",
        createService: () => github,
      }),
    });

    await service.getSnapshot(REPO_CWD, {});
    expect(getCheckoutStatus).toHaveBeenCalledTimes(1);

    await service.resolveForge(REPO_CWD);
    service.onWorkspaceStateMayHaveChanged(REPO_CWD);

    await vi.advanceTimersByTimeAsync(1_000);
    await flushPromises();

    expect(github.invalidate).toHaveBeenCalledWith({ cwd: REPO_CWD });
    expect(getCheckoutStatus).toHaveBeenCalledTimes(2);

    await service.dispose();
  });

  test("onWorkspaceStateMayHaveChanged is a no-op for unknown cwds", () => {
    const github = createGitHubServiceStub();
    const service = createService({ github });

    service.onWorkspaceStateMayHaveChanged("/unknown/cwd");

    expect(github.invalidate).not.toHaveBeenCalled();
    service.dispose();
  });

  test("background getSnapshot hydrates runtime store without installing file watchers, releases orphan target after grace, and yields to promoted work", async () => {
    const subscribe = vi.fn(async () => ({ unsubscribe: vi.fn() }));
    const service = createService({
      subscribe,
    });
    const runtimeStore = createWorkspaceRuntimeStore();
    service.onSnapshotUpdated((snapshot) => runtimeStore.set(snapshot));

    const snapshot = await service.getSnapshot(REPO_CWD, {
      priority: "background",
      reason: "ambient-hydration",
    });

    expect(runtimeStore.get(REPO_CWD)).toBe(snapshot);
    expect(subscribe).not.toHaveBeenCalled();
    expect(service.getMetrics()).toMatchObject({
      workspaceListenerCount: 0,
      workingTreeWatchTargetCount: 0,
      repositoryTargetCount: 0,
    });

    // After release grace expires, the orphan target is released cleanly while runtimeStore retains the snapshot.
    await vi.advanceTimersByTimeAsync(90_000);
    await flushPromises();
    expect(service.getMetrics().workspaceTargetCount).toBe(0);
    expect(runtimeStore.get(REPO_CWD)).toBe(snapshot);

    await service.dispose();
  });

  test("registerWorkspace immediately promotes an already-queued background getSnapshot ahead of remaining background refreshes", async () => {
    const started: string[] = [];
    const deferredByCwd = new Map<
      string,
      ReturnType<typeof createDeferred<CheckoutSnapshotFacts>>
    >();
    const service = createService({
      getCheckoutSnapshotFacts: vi.fn((cwd: string) => {
        started.push(cwd);
        const deferred = createDeferred<CheckoutSnapshotFacts>();
        deferredByCwd.set(cwd, deferred);
        return deferred.promise;
      }),
    });

    // Saturate all 4 admission slots with background refreshes, then queue 2 more background cwds.
    const slotCwds = Array.from({ length: 4 }, (_, i) => join(REPO_CWD, `slot-${i}`));
    const queuedLow = join(REPO_CWD, "queued-low");
    const queuedPromoted = join(REPO_CWD, "queued-promoted");

    const inflight = [
      ...slotCwds.map((cwd) =>
        service.getSnapshot(cwd, {
          priority: "background",
          reason: "ambient-hydration",
        }),
      ),
      service.getSnapshot(queuedLow, {
        priority: "background",
        reason: "ambient-hydration",
      }),
      service.getSnapshot(queuedPromoted, {
        priority: "background",
        reason: "ambient-hydration",
      }),
    ];
    await flushPromises();
    expect(started).toEqual(slotCwds);

    // Focusing/registering queuedPromoted jumps it ahead of queuedLow in workspaceRefreshLimit.
    const sub = service.registerWorkspace({ cwd: queuedPromoted }, vi.fn());

    // Release one admission slot -> queuedPromoted must start before queuedLow.
    deferredByCwd.get(slotCwds[0]!)!.resolve(createCheckoutFacts(slotCwds[0]!));
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();
    expect(started[4]).toBe(queuedPromoted);

    for (const cwd of [...slotCwds.slice(1), queuedPromoted]) {
      deferredByCwd.get(cwd)!.resolve(createCheckoutFacts(cwd));
    }
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();
    expect(started[5]).toBe(queuedLow);
    deferredByCwd.get(queuedLow)!.resolve(createCheckoutFacts(queuedLow));
    await Promise.all(inflight);

    sub.unsubscribe();
    await service.dispose();
  });

  test("onWorkspaceStateMayHaveChanged and markUnwatchedStateStale invalidate unwatched snapshots and notify runtimeStore without erasing displayed data", async () => {
    const github = createGitHubServiceStub();
    const service = createService({
      forgeResolver: createForgeResolver({
        resolveRemoteUrl: async () => "https://github.com/acme/repo.git",
        createService: () => github,
      }),
    });
    const runtimeStore = createWorkspaceRuntimeStore();
    connectWorkspaceGitToRuntimeStore(service, runtimeStore);

    // Hydrate while connected, then disconnect and let orphan target release.
    await service.getSnapshot(REPO_CWD, {
      priority: "background",
      reason: "ambient-hydration",
    });
    await vi.advanceTimersByTimeAsync(90_000);
    await flushPromises();
    expect(service.getMetrics().workspaceTargetCount).toBe(0);
    expect(runtimeStore.isStale(REPO_CWD)).toBe(false);

    await service.resolveForge(REPO_CWD);
    // While disconnected, agent runs `gh pr create` -> onWorkspaceStateMayHaveChanged fires.
    service.onWorkspaceStateMayHaveChanged(REPO_CWD);
    expect(github.invalidate).toHaveBeenCalledWith({ cwd: REPO_CWD });
    expect(runtimeStore.isStale(REPO_CWD)).toBe(true);
    // Cached snapshot stays readable so sidebar does not flicker blank while re-fetching on reconnect.
    expect(runtimeStore.get(REPO_CWD)?.git.currentBranch).toBe("main");

    // Reconnecting session re-hydrates and clears staleness.
    const refreshed = await service.getSnapshot(REPO_CWD, {
      force: true,
      priority: "background",
      reason: "live-watch-exit-hydration",
    });
    expect(runtimeStore.isStale(REPO_CWD)).toBe(false);
    expect(runtimeStore.get(REPO_CWD)).toBe(refreshed);

    // markUnwatchedStateStale skips live-watched cwds but marks unwatched cwds stale.
    const liveSub = service.registerWorkspace({ cwd: REPO_CWD }, () => {});
    service.markUnwatchedStateStale(REPO_CWD);
    expect(runtimeStore.isStale(REPO_CWD)).toBe(false);

    liveSub.unsubscribe();
    await vi.advanceTimersByTimeAsync(90_000);
    await flushPromises();
    service.markUnwatchedStateStale(REPO_CWD);
    expect(runtimeStore.isStale(REPO_CWD)).toBe(true);

    await service.dispose();
  });

  test("invalidated in-flight refreshes do not clear runtimeStore staleness", async () => {
    const firstGitDeferred = createDeferred<CheckoutSnapshotFacts>();
    const secondGitDeferred = createDeferred<CheckoutSnapshotFacts>();
    const getCheckoutSnapshotFacts = vi
      .fn<(cwd: string) => Promise<CheckoutSnapshotFacts>>()
      .mockResolvedValueOnce(createCheckoutFacts(REPO_CWD, { currentBranch: "feature" }))
      .mockImplementationOnce(() => firstGitDeferred.promise)
      .mockImplementationOnce(() => secondGitDeferred.promise);

    const service = createService({
      getCheckoutSnapshotFacts,
    });
    const runtimeStore = createWorkspaceRuntimeStore();
    connectWorkspaceGitToRuntimeStore(service, runtimeStore);

    await service.getSnapshot(REPO_CWD, { priority: "background" });
    expect(runtimeStore.isStale(REPO_CWD)).toBe(false);

    service.markUnwatchedStateStale(REPO_CWD);
    expect(runtimeStore.isStale(REPO_CWD)).toBe(true);

    // Start a refresh, then invalidate again before it finishes -> stale in-flight read must not clear staleness.
    const staleInFlight = service.getSnapshot(REPO_CWD, {
      force: true,
      reason: "test-force",
    });
    await flushPromises();
    service.markUnwatchedStateStale(REPO_CWD);
    firstGitDeferred.resolve(createCheckoutFacts(REPO_CWD, { currentBranch: "feature" }));
    await staleInFlight;
    expect(runtimeStore.isStale(REPO_CWD)).toBe(true);

    // A fresh post-invalidation refresh clears staleness even when snapshot fields match.
    const freshRefresh = service.getSnapshot(REPO_CWD, { force: true, reason: "test-force" });
    await flushPromises();
    secondGitDeferred.resolve(createCheckoutFacts(REPO_CWD, { currentBranch: "feature" }));
    await freshRefresh;
    expect(runtimeStore.isStale(REPO_CWD)).toBe(false);

    await service.dispose();
  });
});
