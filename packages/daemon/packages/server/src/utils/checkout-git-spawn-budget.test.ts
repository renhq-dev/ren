import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitFixture } from "../test-utils/git-fixture.js";
import { createTempDirSync, removeTempDir, removeTempDirSync } from "../test-utils/temp-dir.js";
import { createFileObserver } from "../server/file-observer/index.js";
import { createTestRegistries } from "../server/test-fixtures/reconciliation-registries.js";
import { WorkspaceGitServiceImpl } from "../server/workspace-git-service.js";
import { WorkspaceReconciliationService } from "../server/workspace-reconciliation-service.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "../server/workspace-registry.js";
import { createGitMetadataReader } from "../git-metadata/index.js";
import {
  type KnownMergeBase,
  getCheckoutIdentity,
  getCheckoutShortstat,
  getCheckoutSnapshotFacts,
  getCheckoutStatus,
  getCheckoutWorktreeState,
  listBranchSuggestions,
  NotGitRepoError,
} from "./checkout-git.js";
import { isGitVersionAtLeast, readGitVersion } from "./git-version.js";
import { withManagedGitDiscoveryCeiling } from "./managed-workspace.js";
import { isolateTestGitEnv } from "./git-test-env.js";

const SUPPORTS_FETCH_PORCELAIN = isGitVersionAtLeast(await readGitVersion(), [2, 41]);
import {
  runGitCommand,
  startGitCommandMetrics,
  stopGitCommandMetrics,
  waitForGitCommandMetricsIdle,
} from "./run-git-command.js";
import { createWorktree, isRenOwnedWorktreeCwd } from "./worktree.js";
import { writeRenWorktreeMetadata } from "./worktree-metadata.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function initTrackedRepo(): Promise<{ repoDir: string; remoteDir: string }> {
  const fixture = await createGitFixture({ withRemote: true });
  return { repoDir: fixture.dir, remoteDir: fixture.remoteDir! };
}

function registerAndAwaitGitSnapshot(
  service: WorkspaceGitServiceImpl,
  cwd: string,
  cleanups: Array<() => Promise<void> | void>,
): Promise<void> {
  return new Promise<void>((resolveSnapshot) => {
    const subscription = service.registerWorkspace({ cwd }, (snapshot) => {
      if (snapshot.git.isGit) {
        resolveSnapshot();
      }
    });
    cleanups.push(() => subscription.unsubscribe());
  });
}

async function waitForObservationReady(
  service: WorkspaceGitServiceImpl,
  expectedWatchTargetCount: number,
): Promise<void> {
  await vi.waitFor(
    () => {
      const metrics = service.getMetrics();
      expect(metrics.workingTreeWatchTargetCount).toBeGreaterThanOrEqual(expectedWatchTargetCount);
      expect(metrics.workspaceObservationSetupInFlightCount).toBe(0);
      expect(metrics.workingTreeWatchSetupInFlightCount).toBe(0);
      expect(metrics.workspaceRefreshInFlightCount).toBe(0);
      expect(metrics.workspaceRefreshQueuedCount).toBe(0);
      expect(metrics.fetchInFlightCount).toBe(0);
    },
    { timeout: 10_000, interval: 10 },
  );
}

describe("withManagedGitDiscoveryCeiling", () => {
  it("avoids double-wrapping for the same renHome", () => {
    const tempDir = createTempDirSync("ren-ceiling-wrap-", { cleanup: "manual" });
    try {
      const wrappedOnce = withManagedGitDiscoveryCeiling(runGitCommand, tempDir);
      const wrappedTwice = withManagedGitDiscoveryCeiling(wrappedOnce, tempDir);
      expect(wrappedTwice).toBe(wrappedOnce);
    } finally {
      removeTempDirSync(tempDir);
    }
  });
});

describe("Checkout Git spawn budgets", () => {
  let tempDir: string;
  let renHome: string;
  let restoreAmbientGitEnv: (() => void) | null = null;
  const cleanups: Array<() => Promise<void> | void> = [];

  beforeEach(() => {
    tempDir = createTempDirSync("ren-git-spawn-metrics-", { cleanup: "manual" });
    restoreAmbientGitEnv = isolateTestGitEnv();
    renHome = join(tempDir, "ren-home");
    mkdirSync(renHome, { recursive: true });
  });

  afterEach(async () => {
    stopGitCommandMetrics();
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
    restoreAmbientGitEnv?.();
    restoreAmbientGitEnv = null;
    await removeTempDir(tempDir);
  });

  it("stays within budget on full ren worktree refresh (<= 7 clean, <= 8 with untracked files)", async () => {
    const { repoDir } = await initTrackedRepo();
    const created = await createWorktree({
      cwd: repoDir,
      worktreeSlug: "feature-spawn-count",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/spawn-count" },
      renHome,
    });
    writeFileSync(join(created.worktreePath, "feature.txt"), "line1\nline2\n");
    git(created.worktreePath, "add", "feature.txt");
    git(created.worktreePath, "commit", "-m", "add feature");
    git(created.worktreePath, "push", "-u", "origin", "feature/spawn-count");

    const context = { renHome };

    startGitCommandMetrics();
    const facts = await getCheckoutSnapshotFacts(created.worktreePath, context);
    const status = await getCheckoutStatus(created.worktreePath, { ...context, facts });
    const shortstat = await getCheckoutShortstat(
      created.worktreePath,
      { ...context, facts },
      {
        force: true,
        hasUntracked: facts.isGit ? facts.worktreeStatus?.hasUntracked : undefined,
      },
    );
    const cleanMetrics = stopGitCommandMetrics();

    expect(status).toMatchObject({
      isGit: true,
      isRenOwnedWorktree: true,
      currentBranch: "feature/spawn-count",
      isDirty: false,
      comparisonBaseRef: "refs/remotes/origin/main",
      aheadBehind: { ahead: 1, behind: 0 },
      upstreamState: "tracked",
    });
    expect(shortstat).toEqual({ additions: 2, deletions: 0 });

    expect(cleanMetrics.commands.length).toBeLessThanOrEqual(7);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(1);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "config")).toHaveLength(1);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "for-each-ref")).toHaveLength(1);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "status")).toHaveLength(1);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "worktree")).toHaveLength(0);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(0);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "show-ref")).toHaveLength(0);
    expect(cleanMetrics.commands.filter((c) => c.args[0] === "remote")).toHaveLength(0);

    // With an untracked file: adds 1 ls-files (<= 8 total) and counts untracked additions.
    writeFileSync(join(created.worktreePath, "untracked.txt"), "u1\nu2\nu3\n");
    startGitCommandMetrics();
    const dirtyFacts = await getCheckoutSnapshotFacts(created.worktreePath, context);
    const dirtyStatus = await getCheckoutStatus(created.worktreePath, {
      ...context,
      facts: dirtyFacts,
    });
    const dirtyShortstat = await getCheckoutShortstat(
      created.worktreePath,
      { ...context, facts: dirtyFacts },
      {
        force: true,
        hasUntracked: dirtyFacts.isGit ? dirtyFacts.worktreeStatus?.hasUntracked : undefined,
      },
    );
    const dirtyMetrics = stopGitCommandMetrics();

    expect(dirtyStatus).toMatchObject({ isGit: true, isDirty: true });
    expect(dirtyShortstat).toEqual({ additions: 5, deletions: 0 });
    expect(dirtyMetrics.commands.length).toBeLessThanOrEqual(8);
    expect(dirtyMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(1);
    expect(dirtyMetrics.commands.filter((c) => c.args[0] === "worktree")).toHaveLength(0);
    expect(dirtyMetrics.commands.filter((c) => c.args[0] === "show-ref")).toHaveLength(0);
    expect(dirtyMetrics.commands.filter((c) => c.args[0] === "remote")).toHaveLength(0);
  });

  it("skips git status when preservedWorktreeDirty is supplied (structure-only refresh, <= 5 spawns)", async () => {
    const { repoDir } = await initTrackedRepo();
    git(repoDir, "checkout", "-b", "feature/structure-only");
    writeFileSync(join(repoDir, "file.txt"), "a\n");
    git(repoDir, "add", "file.txt");
    git(repoDir, "commit", "-m", "commit");
    git(repoDir, "push", "-u", "origin", "feature/structure-only");

    startGitCommandMetrics();
    const facts = await getCheckoutSnapshotFacts(repoDir, {
      renHome,
      preservedWorktreeDirty: true,
    });
    const status = await getCheckoutStatus(repoDir, {
      renHome,
      preservedWorktreeDirty: true,
      facts,
    });
    const metrics = stopGitCommandMetrics();

    expect(status).toMatchObject({
      isGit: true,
      isDirty: true,
      currentBranch: "feature/structure-only",
      upstreamState: "tracked",
      upstreamRef: "refs/remotes/origin/feature/structure-only",
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
      aheadBehind: { ahead: 1, behind: 0 },
    });
    expect(metrics.commands.filter((c) => c.args[0] === "status")).toHaveLength(0);
    expect(metrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(1);
    expect(metrics.commands.filter((c) => c.args[0] === "config")).toHaveLength(1);
    expect(metrics.commands.filter((c) => c.args[0] === "for-each-ref")).toHaveLength(1);
    expect(metrics.commands.length).toBeLessThanOrEqual(5);
  });

  it("skips ls-files in getCheckoutWorktreeState when no untracked files exist", async () => {
    const { repoDir } = await initTrackedRepo();
    git(repoDir, "checkout", "-b", "feature/wt-edit");
    writeFileSync(join(repoDir, "README.md"), "modified\n");
    const facts = await getCheckoutSnapshotFacts(repoDir, { renHome });

    startGitCommandMetrics();
    const trackedOnly = await getCheckoutWorktreeState(repoDir, { renHome, facts });
    const trackedMetrics = stopGitCommandMetrics();
    expect(trackedOnly).toEqual({ isDirty: true, diffStat: { additions: 1, deletions: 1 } });
    expect(trackedMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(0);
    expect(trackedMetrics.commands.length).toBeLessThanOrEqual(3);

    writeFileSync(join(repoDir, "new-untracked.txt"), "hello\nworld\n");
    startGitCommandMetrics();
    const withUntracked = await getCheckoutWorktreeState(repoDir, { renHome, facts });
    const untrackedMetrics = stopGitCommandMetrics();
    expect(withUntracked).toEqual({ isDirty: true, diffStat: { additions: 3, deletions: 1 } });
    expect(untrackedMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(1);
    expect(untrackedMetrics.commands.length).toBeLessThanOrEqual(4);
  });

  it("routes a cold resolveRepoRoot to getCheckoutIdentity (<= 3 spawns cold, 0 warm)", async () => {
    const { repoDir } = await initTrackedRepo();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ enabled: false }),
      renHome,
    });
    cleanups.push(() => service.dispose());

    startGitCommandMetrics();
    const repoRoot = await service.resolveRepoRoot(repoDir);
    const coldMetrics = stopGitCommandMetrics();

    expect(realpathSync.native(repoRoot)).toBe(repoDir);
    // One cached getCheckoutIdentity call: <= 3 spawns (topology rev-parse, branch rev-parse, remote config).
    expect(coldMetrics.commands.length).toBeLessThanOrEqual(3);
    expect(
      coldMetrics.commands.filter((c) =>
        ["status", "for-each-ref", "diff", "ls-files", "rev-list"].includes(c.args[0] ?? ""),
      ),
    ).toHaveLength(0);

    // Warm snapshot serves subsequent identity reads with 0 git spawns.
    await service.getSnapshot(repoDir);
    startGitCommandMetrics();
    expect(realpathSync.native(await service.resolveRepoRoot(repoDir))).toBe(repoDir);
    const warmMetrics = stopGitCommandMetrics();
    expect(warmMetrics.commands).toHaveLength(0);
  });

  it("avoids double structural refresh and redundant rev-parse on cold registerWorkspace (<= 9 spawns)", async () => {
    const fixture = await createGitFixture();
    const repoDir = fixture.dir;
    await fixture.git(["checkout", "-b", "feature/cold-open"]);
    writeFileSync(join(repoDir, "work.txt"), "line\n");
    await fixture.git(["add", "work.txt"]);
    await fixture.git(["commit", "-m", "work"]);

    const observer = createFileObserver();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ enabled: false }),
      renHome,
      fileObserver: observer,
    });

    startGitCommandMetrics();
    const sub = service.registerWorkspace({ cwd: repoDir }, () => {});
    cleanups.push(async () => {
      sub.unsubscribe();
      await service.dispose();
      await observer.close();
    });

    await waitForGitCommandMetricsIdle({ quietMs: 500, timeoutMs: 10_000 });
    const metrics = stopGitCommandMetrics();

    // Expect only ONE structural refresh:
    // 7 initial refresh spawns (rev-parse, config, status, for-each-ref, rev-list, merge-base, diff)
    // + 1 ls-files for ignored dirs + 1 status --porcelain=v2 coverage probe <= 9 spawns total.
    expect(metrics.commands.filter((c) => c.args[0] === "for-each-ref")).toHaveLength(1);
    expect(metrics.commands.filter((c) => c.args[0] === "config")).toHaveLength(1);
    expect(metrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(1);
    expect(metrics.commands.filter((c) => c.args[0] === "status").length).toBeLessThanOrEqual(2);
    expect(metrics.commands.length).toBeLessThanOrEqual(9);
  });

  it("handles unborn, detached/mid-rebase, ambiguous branch+tag, local/gone upstream, and legacy bare baseRef", async () => {
    // 1. Unborn repository
    const unbornDir = join(tempDir, "unborn");
    mkdirSync(unbornDir, { recursive: true });
    git(unbornDir, "init", "-b", "main");
    const unbornStatus = await getCheckoutStatus(unbornDir, { renHome });
    expect(unbornStatus).toMatchObject({
      isGit: true,
      currentBranch: null,
      isDirty: false,
      upstreamState: "none",
    });

    // 2. Ambiguous branch + tag (`release` branch ahead of `release` tag)
    const { repoDir } = await initTrackedRepo();
    git(repoDir, "checkout", "-b", "release");
    writeFileSync(join(repoDir, "r1.txt"), "r1\n");
    git(repoDir, "add", "r1.txt");
    git(repoDir, "commit", "-m", "r1");
    git(repoDir, "tag", "release");
    writeFileSync(join(repoDir, "r2.txt"), "r2\n");
    git(repoDir, "add", "r2.txt");
    git(repoDir, "commit", "-m", "r2");

    startGitCommandMetrics();
    const ambiguousStatus = await getCheckoutStatus(repoDir, { renHome });
    const ambiguousMetrics = stopGitCommandMetrics();
    expect(ambiguousStatus).toMatchObject({
      isGit: true,
      currentBranch: "release",
      aheadBehind: { ahead: 2, behind: 0 },
    });
    expect(ambiguousMetrics.commands.filter((c) => c.args[0] === "symbolic-ref")).toHaveLength(0);

    // 2b. Branch literally named `refs/heads/main` must compare `refs/heads/refs/heads/main`, not `refs/heads/main`
    git(repoDir, "checkout", "-b", "refs/heads/main", "main");
    writeFileSync(join(repoDir, "literal-prefix.txt"), "lp1\n");
    git(repoDir, "add", "literal-prefix.txt");
    git(repoDir, "commit", "-m", "literal prefix branch commit");
    const literalPrefixStatus = await getCheckoutStatus(repoDir, { renHome });
    expect(literalPrefixStatus).toMatchObject({
      isGit: true,
      currentBranch: "refs/heads/main",
      aheadBehind: { ahead: 1, behind: 0 },
    });
    git(repoDir, "checkout", "main");
    git(repoDir, "branch", "-D", "refs/heads/main");

    // 3. Local upstream (`remote = .`), including when `status.aheadBehind=false` is configured
    git(repoDir, "checkout", "-b", "local-tracked", "--track", "refs/heads/main");
    git(repoDir, "config", "status.aheadBehind", "false");
    writeFileSync(join(repoDir, "lt.txt"), "lt\n");
    git(repoDir, "add", "lt.txt");
    git(repoDir, "commit", "-m", "lt");
    const localUpstreamStatus = await getCheckoutStatus(repoDir, { renHome });
    expect(localUpstreamStatus).toMatchObject({
      isGit: true,
      currentBranch: "local-tracked",
      upstreamState: "tracked",
      upstreamRef: "refs/heads/main",
      aheadOfOrigin: 1,
      behindOfOrigin: 0,
    });
    git(repoDir, "config", "--unset", "status.aheadBehind");

    // 4. Detached HEAD + mid-rebase (`rebase-merge/head-name` read without `rev-parse --git-path`)
    git(repoDir, "checkout", "--detach", "HEAD");
    const rebaseMergeDir = join(repoDir, ".git", "rebase-merge");
    mkdirSync(rebaseMergeDir, { recursive: true });
    writeFileSync(join(rebaseMergeDir, "head-name"), "refs/heads/local-tracked\n");

    startGitCommandMetrics();
    const rebaseStatus = await getCheckoutStatus(repoDir, { renHome });
    const rebaseMetrics = stopGitCommandMetrics();
    expect(rebaseStatus).toMatchObject({
      isGit: true,
      currentBranch: "local-tracked",
      upstreamState: "tracked",
      upstreamRef: "refs/heads/main",
    });
    expect(
      rebaseMetrics.commands.filter(
        (c) => c.args[0] === "rev-parse" && c.args.includes("--git-path"),
      ),
    ).toHaveLength(0);
    removeTempDirSync(rebaseMergeDir);

    // 5. Legacy bare `baseRef` ("main") resolves with 0 show-ref spawns
    const legacyWt = await createWorktree({
      cwd: repoDir,
      worktreeSlug: "legacy-bare",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/legacy-bare" },
      renHome,
    });
    await writeRenWorktreeMetadata(legacyWt.worktreePath, { baseRefName: "main" });

    startGitCommandMetrics();
    const legacyStatus = await getCheckoutStatus(legacyWt.worktreePath, { renHome });
    const legacyMetrics = stopGitCommandMetrics();
    expect(legacyStatus).toMatchObject({
      isGit: true,
      isRenOwnedWorktree: true,
      baseRef: "main",
      comparisonBaseRef: "refs/remotes/origin/main",
    });
    expect(legacyMetrics.commands.filter((c) => c.args[0] === "show-ref")).toHaveLength(0);
    expect(legacyMetrics.commands.filter((c) => c.args[0] === "for-each-ref")).toHaveLength(1);
  });

  it("recognizes default-layout worktrees without git worktree list while resolving nested plugin worktrees to their own root", async () => {
    const { repoDir } = await initTrackedRepo();
    const defaultWt = await createWorktree({
      cwd: repoDir,
      worktreeSlug: "default-layout",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/default-layout" },
      renHome,
    });

    // Default `<worktreesRoot>/<hash>/<slug>` resolves by path shape with 0 `git worktree list` spawns.
    startGitCommandMetrics();
    const ownedDefault = await isRenOwnedWorktreeCwd(defaultWt.worktreePath, { renHome });
    const defaultMetrics = stopGitCommandMetrics();
    expect(ownedDefault).toMatchObject({
      allowed: true,
      worktreePath: defaultWt.worktreePath,
    });
    expect(defaultMetrics.commands.filter((c) => c.args[0] === "worktree")).toHaveLength(0);

    // A registered plugin worktree nested deeper beneath `<worktreesRoot>/<hash>/<slug>/...`
    // must still be recognized as owned without collapsing onto the outer path-shape directory.
    const nestedDir = join(renHome, "worktrees", "plugin-vendor", "nested", "topic");
    mkdirSync(join(renHome, "worktrees", "plugin-vendor", "nested"), { recursive: true });
    git(repoDir, "worktree", "add", "-b", "feature/nested-plugin", nestedDir, "main");
    await writeRenWorktreeMetadata(nestedDir, { baseRefName: "refs/remotes/origin/main" });
    mkdirSync(join(nestedDir, "sub"), { recursive: true });

    expect(await isRenOwnedWorktreeCwd(nestedDir, { renHome })).toMatchObject({
      allowed: true,
      worktreePath: nestedDir,
    });
    expect(await isRenOwnedWorktreeCwd(join(nestedDir, "sub"), { renHome })).toMatchObject({
      allowed: true,
      worktreePath: nestedDir,
    });
  });

  it("attributes every Git spawn during registerWorkspace, getCheckout, and loadIgnoredDirs with 0 unattributed commands", async () => {
    const { repoDir } = await initTrackedRepo();
    const { repoDir: identityRepoDir } = await initTrackedRepo();
    writeFileSync(join(repoDir, ".gitignore"), "ignored-dir/\n");
    mkdirSync(join(repoDir, "ignored-dir"), { recursive: true });
    writeFileSync(join(repoDir, "ignored-dir", "junk.txt"), "x\n");
    git(repoDir, "add", ".gitignore");
    git(repoDir, "commit", "-m", "add gitignore");

    const service = new WorkspaceGitServiceImpl({
      renHome,
      logger: pino({ level: "silent" }),
    });
    cleanups.push(() => service.dispose());

    startGitCommandMetrics();

    const checkout = await service.getCheckout(repoDir);
    expect(checkout.isGit).toBe(true);
    const repoRoot = await service.resolveRepoRoot(identityRepoDir);
    expect(realpathSync.native(repoRoot)).toBe(identityRepoDir);

    await registerAndAwaitGitSnapshot(service, repoDir, cleanups);
    await waitForObservationReady(service, 1);
    await service.dispose();

    const metrics = stopGitCommandMetrics();

    expect(metrics.submitted).toBeGreaterThan(0);
    expect(metrics.submissions.filter((cmd) => cmd.provenance === "unattributed")).toEqual([]);
    expect(metrics.submissions.some((cmd) => cmd.provenance === "workspace-refresh:initial")).toBe(
      true,
    );
    expect(
      metrics.submissions.some((cmd) => cmd.provenance === "workspace-observation:ignored-dirs"),
    ).toBe(true);
    expect(metrics.submissions.some((cmd) => cmd.provenance === "checkout-read")).toBe(true);
    expect(metrics.submissions.some((cmd) => cmd.provenance === "checkout-identity")).toBe(true);
  });

  it("keeps initial refresh as the sole facts owner across saturated concurrent registerWorkspace calls", async () => {
    const repoDirs = await Promise.all(
      Array.from({ length: 6 }, async () => (await initTrackedRepo()).repoDir),
    );
    const service = new WorkspaceGitServiceImpl({
      renHome,
      logger: pino({ level: "silent" }),
    });
    cleanups.push(() => service.dispose());

    startGitCommandMetrics();
    await Promise.all(repoDirs.map((dir) => registerAndAwaitGitSnapshot(service, dir, cleanups)));
    await waitForObservationReady(service, repoDirs.length);
    await service.dispose();

    const metrics = stopGitCommandMetrics();

    expect(metrics.submissions.filter((cmd) => cmd.provenance === "unattributed")).toEqual([]);
    expect(
      metrics.submissions.filter((cmd) => cmd.provenance === "workspace-observation:facts"),
    ).toEqual([]);
    expect(
      metrics.submissions.filter(
        (cmd) => cmd.args[0] === "for-each-ref" && cmd.provenance === "workspace-refresh:initial",
      ),
    ).toHaveLength(repoDirs.length);
  });

  it("cuts cold getCheckoutIdentity to 1 rev-parse and warm getCheckoutIdentity + getCheckoutSnapshotFacts to 0 rev-parse spawns", async () => {
    const { repoDir, remoteDir } = await initTrackedRepo();
    const metadataReader = createGitMetadataReader({ renHome });

    // Cold getCheckoutIdentity: 1 rev-parse (topology), 0 rev-parse --abbrev-ref HEAD.
    startGitCommandMetrics();
    const coldIdentity = await getCheckoutIdentity(repoDir, { renHome, metadataReader });
    const coldMetrics = stopGitCommandMetrics();

    expect(coldIdentity).toMatchObject({
      isGit: true,
      currentBranch: "main",
      remoteUrl: remoteDir,
    });
    expect(coldMetrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(1);
    expect(coldMetrics.commands.filter((c) => c.args.includes("--abbrev-ref"))).toHaveLength(0);
    expect(coldMetrics.commands.length).toBeLessThanOrEqual(2);

    // Warm getCheckoutIdentity after a branch switch: 0 rev-parse spawns, fresh branch read from .git/HEAD.
    git(repoDir, "checkout", "-b", "feature/zero-rev-parse");
    startGitCommandMetrics();
    const warmIdentity = await getCheckoutIdentity(repoDir, { renHome, metadataReader });
    const warmIdentityMetrics = stopGitCommandMetrics();

    expect(warmIdentity).toMatchObject({
      isGit: true,
      currentBranch: "feature/zero-rev-parse",
    });
    expect(warmIdentityMetrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(0);

    // Warm getCheckoutSnapshotFacts reuses cached topology: 0 rev-parse spawns (and 0 symbolic-ref on structure-only).
    startGitCommandMetrics();
    const warmFacts = await getCheckoutSnapshotFacts(repoDir, {
      renHome,
      metadataReader,
      preservedWorktreeDirty: false,
    });
    const warmFactsMetrics = stopGitCommandMetrics();

    expect(warmFacts).toMatchObject({
      isGit: true,
      currentBranch: "feature/zero-rev-parse",
    });
    expect(warmFactsMetrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(0);
    expect(warmFactsMetrics.commands.filter((c) => c.args[0] === "symbolic-ref")).toHaveLength(0);

    // End-to-end WorkspaceGitService: getCheckout warms topology, so subsequent getSnapshot runs 0 rev-parse spawns.
    const service = new WorkspaceGitServiceImpl({
      renHome,
      logger: pino({ level: "silent" }),
    });
    cleanups.push(() => service.dispose());

    startGitCommandMetrics();
    const checkout = await service.getCheckout(repoDir);
    const checkoutMetrics = stopGitCommandMetrics();
    expect(checkout).toMatchObject({ isGit: true, currentBranch: "feature/zero-rev-parse" });
    expect(checkoutMetrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(1);

    startGitCommandMetrics();
    const snapshot = await service.getSnapshot(repoDir, {
      force: true,
      reason: "test-warm-topology",
    });
    const snapshotMetrics = stopGitCommandMetrics();
    expect(snapshot.git).toMatchObject({ isGit: true, currentBranch: "feature/zero-rev-parse" });
    expect(snapshotMetrics.commands.filter((c) => c.args[0] === "rev-parse")).toHaveLength(0);
    expect(snapshotMetrics.submissions.filter((c) => c.provenance === "unattributed")).toEqual([]);
  });

  it("shares config and refs across 5 linked worktrees on cold start (config <= 1, for-each-ref <= 1, remote === 0, unattributed === 0)", async () => {
    const { repoDir } = await initTrackedRepo();
    const worktreePaths: string[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const created = await createWorktree({
        cwd: repoDir,
        worktreeSlug: `wt-${index}`,
        source: { kind: "branch-off", baseBranch: "main", branchName: `feature/p3-${index}` },
        renHome,
      });
      writeFileSync(join(created.worktreePath, `wt-${index}.txt`), `change ${index}\n`);
      git(created.worktreePath, "add", `wt-${index}.txt`);
      git(created.worktreePath, "commit", "-m", `commit ${index}`);
      worktreePaths.push(created.worktreePath);
    }
    // Remove ren/worktree.json from worktree 1 to exercise the legacy-worktree default-branch path
    // in getCheckoutIdentity and verify 0 `git remote` spawns.
    const legacyGitDir = git(worktreePaths[0]!, "rev-parse", "--absolute-git-dir").trim();
    unlinkSync(join(legacyGitDir, "ren", "worktree.json"));

    const service = new WorkspaceGitServiceImpl({
      renHome,
      logger: pino({ level: "silent" }),
    });
    cleanups.push(() => service.dispose());

    startGitCommandMetrics();
    // Simulate cold reconciliation identities followed by concurrent snapshot hydration across all 5 worktrees.
    const checkouts = await Promise.all(worktreePaths.map((wt) => service.getCheckout(wt)));
    const snapshots = await Promise.all(
      worktreePaths.map((wt) =>
        service.getSnapshot(wt, {
          force: true,
          reason: "test-5wt-cold-start",
        }),
      ),
    );
    const coldMetrics = stopGitCommandMetrics();

    for (let index = 0; index < worktreePaths.length; index += 1) {
      expect(checkouts[index]).toMatchObject({
        isGit: true,
        isRenOwnedWorktree: true,
        currentBranch: `feature/p3-${index + 1}`,
      });
      expect(snapshots[index]?.git).toMatchObject({
        isGit: true,
        isRenOwnedWorktree: true,
        currentBranch: `feature/p3-${index + 1}`,
        aheadBehind: { ahead: 1, behind: 0 },
      });
    }

    expect(coldMetrics.commands.filter((c) => c.args[0] === "config").length).toBeLessThanOrEqual(
      1,
    );
    expect(
      coldMetrics.commands.filter((c) => c.args[0] === "for-each-ref").length,
    ).toBeLessThanOrEqual(1);
    expect(coldMetrics.commands.filter((c) => c.args[0] === "remote")).toHaveLength(0);
    expect(coldMetrics.submissions.filter((c) => c.provenance === "unattributed")).toEqual([]);
  });

  it("runs warm 5-worktree WorkspaceReconciliationService pass with 0 git spawns", async () => {
    const { repoDir } = await initTrackedRepo();
    const worktreePaths: string[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const created = await createWorktree({
        cwd: repoDir,
        worktreeSlug: `rec-${index}`,
        source: { kind: "branch-off", baseBranch: "main", branchName: `feature/rec-${index}` },
        renHome,
      });
      worktreePaths.push(created.worktreePath);
    }
    // Include one legacy worktree without ren/worktree.json so reconciliation exercises refs lookup too.
    const legacyRecGitDir = git(worktreePaths[0]!, "rev-parse", "--absolute-git-dir").trim();
    unlinkSync(join(legacyRecGitDir, "ren", "worktree.json"));

    const service = new WorkspaceGitServiceImpl({
      renHome,
      logger: pino({ level: "silent" }),
    });
    cleanups.push(() => service.dispose());

    const { projectRegistry, workspaceRegistry } = createTestRegistries();
    const nowIso = "2026-01-01T00:00:00.000Z";
    const project = createPersistedProjectRecord({
      projectId: "prj_reconcile",
      rootPath: repoDir,
      kind: "git",
      displayName: "phase3-reconcile",
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await projectRegistry.upsert(project);
    for (let index = 0; index < worktreePaths.length; index += 1) {
      await workspaceRegistry.upsert(
        createPersistedWorkspaceRecord({
          workspaceId: `wks_rec_${index + 1}`,
          projectId: project.projectId,
          cwd: worktreePaths[index]!,
          kind: "worktree",
          displayName: `rec-${index + 1}`,
          branch: `feature/rec-${index + 1}`,
          worktreeRoot: worktreePaths[index]!,
          mainRepoRoot: repoDir,
          isRenOwnedWorktree: true,
          baseBranch: "main",
          createdAt: nowIso,
          updatedAt: nowIso,
        }),
      );
    }

    const reconciliation = new WorkspaceReconciliationService({
      renHome,
      projectRegistry,
      workspaceRegistry,
      workspaceGitService: service,
      logger: pino({ level: "silent" }),
    });
    cleanups.push(() => reconciliation.dispose());

    // First (cold) pass populates topology, config, and refs caches.
    await reconciliation.reconcileNow();

    // Second (warm) pass across all 5 worktrees + project root must spawn 0 git subprocesses.
    startGitCommandMetrics();
    await reconciliation.reconcileNow();
    const warmMetrics = stopGitCommandMetrics();
    expect(warmMetrics.commands).toEqual([]);
  });

  it("short-circuits rev-list, merge-base, and diff --shortstat on a clean checkout at base (headOid === comparisonBaseOid)", async () => {
    const { repoDir } = await initTrackedRepo();
    const created = await createWorktree({
      cwd: repoDir,
      worktreeSlug: "clean-at-base",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/clean-at-base" },
      renHome,
    });
    const metadataReader = createGitMetadataReader({ renHome });

    // Warm topology/config/refs via primary checkout first so sibling worktree starts warm.
    await getCheckoutSnapshotFacts(repoDir, { renHome, metadataReader });

    startGitCommandMetrics();
    const facts = await getCheckoutSnapshotFacts(created.worktreePath, {
      renHome,
      metadataReader,
    });
    const status = await getCheckoutStatus(created.worktreePath, {
      renHome,
      metadataReader,
      facts,
    });
    const shortstat = await getCheckoutShortstat(
      created.worktreePath,
      { renHome, metadataReader, facts },
      {
        force: true,
        isDirty: status.isGit ? status.isDirty : undefined,
        hasUntracked: facts.isGit ? facts.worktreeStatus?.hasUntracked : undefined,
      },
    );
    const cleanAtBaseMetrics = stopGitCommandMetrics();

    expect(status).toMatchObject({
      isGit: true,
      currentBranch: "feature/clean-at-base",
      isDirty: false,
      aheadBehind: { ahead: 0, behind: 0 },
    });
    expect(shortstat).toBeNull();
    expect(cleanAtBaseMetrics.commands.filter((c) => c.args[0] === "rev-list")).toHaveLength(0);
    expect(cleanAtBaseMetrics.commands.filter((c) => c.args[0] === "merge-base")).toHaveLength(0);
    expect(cleanAtBaseMetrics.commands.filter((c) => c.args[0] === "diff")).toHaveLength(0);
    expect(cleanAtBaseMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(0);

    // Editing a tracked file on the same-OID branch must still run diff --shortstat and report exact additions/deletions.
    writeFileSync(join(created.worktreePath, "README.md"), "edited\nline2\n");
    startGitCommandMetrics();
    const dirtyWorktree = await getCheckoutWorktreeState(created.worktreePath, {
      renHome,
      metadataReader,
      facts,
    });
    const dirtyMetrics = stopGitCommandMetrics();
    expect(dirtyWorktree).toEqual({ isDirty: true, diffStat: { additions: 2, deletions: 1 } });
    expect(dirtyMetrics.commands.filter((c) => c.args[0] === "merge-base")).toHaveLength(0);
    expect(dirtyMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(0);
    expect(dirtyMetrics.commands.length).toBeLessThanOrEqual(2);
  });

  it("reuses mergeBaseOid on warm working-tree edits (<= 2 spawns tracked-only, <= 3 with untracked)", async () => {
    const { repoDir } = await initTrackedRepo();
    git(repoDir, "checkout", "-b", "feature/diverged-edit");
    writeFileSync(join(repoDir, "committed.txt"), "c1\nc2\n");
    git(repoDir, "add", "committed.txt");
    git(repoDir, "commit", "-m", "committed feature");

    const metadataReader = createGitMetadataReader({ renHome });
    const facts = await getCheckoutSnapshotFacts(repoDir, { renHome, metadataReader });
    let resolvedMergeBase: KnownMergeBase | null = null;
    await getCheckoutShortstat(
      repoDir,
      {
        renHome,
        metadataReader,
        facts,
        onMergeBaseResolved: (resolved) => {
          resolvedMergeBase = resolved;
        },
      },
      {
        force: true,
        isDirty: false,
        hasUntracked: false,
      },
    );
    expect(resolvedMergeBase).not.toBeNull();

    // Warm tracked-only edit: metadataReader serves cached merge-base in 0 spawns,
    // 0 ls-files, <= 2 spawns (`status` + `diff`).
    writeFileSync(join(repoDir, "committed.txt"), "c1\nc2\nc3\n");
    startGitCommandMetrics();
    const trackedEdit = await getCheckoutWorktreeState(repoDir, {
      renHome,
      metadataReader,
      facts,
    });
    const trackedMetrics = stopGitCommandMetrics();
    expect(trackedEdit).toEqual({ isDirty: true, diffStat: { additions: 3, deletions: 0 } });
    expect(trackedMetrics.commands.filter((c) => c.args[0] === "merge-base")).toHaveLength(0);
    expect(trackedMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(0);
    expect(trackedMetrics.commands.length).toBeLessThanOrEqual(2);

    // Warm edit with untracked file: 0 merge-base, <= 3 spawns (`status` + `diff` + `ls-files`).
    writeFileSync(join(repoDir, "untracked.txt"), "u1\nu2\n");
    startGitCommandMetrics();
    const untrackedEdit = await getCheckoutWorktreeState(repoDir, {
      renHome,
      metadataReader,
      facts,
    });
    const untrackedMetrics = stopGitCommandMetrics();
    expect(untrackedEdit).toEqual({ isDirty: true, diffStat: { additions: 5, deletions: 0 } });
    expect(untrackedMetrics.commands.filter((c) => c.args[0] === "merge-base")).toHaveLength(0);
    expect(untrackedMetrics.commands.filter((c) => c.args[0] === "ls-files")).toHaveLength(1);
    expect(untrackedMetrics.commands.length).toBeLessThanOrEqual(3);

    // Cold metadataReader recomputes merge-base once (proving the 0-spawn fast path comes from
    // metadataReader.readMergeBase with its commit-graph immutability guards).
    const coldReader = createGitMetadataReader({ renHome });
    startGitCommandMetrics();
    const coldEdit = await getCheckoutWorktreeState(repoDir, {
      renHome,
      metadataReader: coldReader,
      facts,
    });
    const coldMetrics = stopGitCommandMetrics();
    expect(coldEdit).toEqual({ isDirty: true, diffStat: { additions: 5, deletions: 0 } });
    expect(coldMetrics.commands.filter((c) => c.args[0] === "merge-base")).toHaveLength(1);
  });

  it("does not skip diff --shortstat in getCheckoutWorktreeState when HEAD commits race ahead of stale facts", async () => {
    const { repoDir } = await initTrackedRepo();
    const metadataReader = createGitMetadataReader({ renHome });

    // Clean checkout at base: HEAD === origin/main.
    const staleFacts = await getCheckoutSnapshotFacts(repoDir, { renHome, metadataReader });
    expect(staleFacts.isGit).toBe(true);
    if (!staleFacts.isGit) {
      throw new Error("expected git facts");
    }

    // Commit a new file locally before staleFacts has been refreshed by the ref watcher.
    writeFileSync(join(repoDir, "raced-commit.txt"), "r1\nr2\nr3\n");
    git(repoDir, "add", "raced-commit.txt");
    git(repoDir, "commit", "-m", "raced commit");

    // Working tree is clean now, but `# branch.oid` differs from `staleFacts.headSha`,
    // so getCheckoutWorktreeState must still run `diff --shortstat` and count the commit.
    const state = await getCheckoutWorktreeState(repoDir, {
      renHome,
      metadataReader,
      facts: staleFacts,
    });
    expect(state).toEqual({
      isDirty: false,
      diffStat: { additions: 3, deletions: 0 },
    });
  });

  it.skipIf(!SUPPORTS_FETCH_PORCELAIN)(
    "cuts warm no-op background fetch to 1 spawn and origin/main FF narrow refresh to <= 2 spawns per worktree in WorkspaceGitService",
    async () => {
      const { repoDir, remoteDir } = await initTrackedRepo();
      // Real cloned repos already have `refs/remotes/origin/HEAD`; set it before starting observation
      // so the initial cold fetch warms `knownRefs` without creating `origin/HEAD` mid-test.
      git(repoDir, "remote", "set-head", "origin", "main");
      const wt = await createWorktree({
        cwd: repoDir,
        worktreeSlug: "ff-feature",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/ff-feature" },
        renHome,
      });
      writeFileSync(join(wt.worktreePath, "feat.txt"), "f1\nf2\n");
      git(wt.worktreePath, "add", "feat.txt");
      git(wt.worktreePath, "commit", "-m", "feature work");

      let scheduledFetchCallback: (() => void) | null = null;
      const observer = createFileObserver();
      const service = new WorkspaceGitServiceImpl({
        renHome,
        logger: pino({ level: "silent" }),
        fileObserver: observer,
        deps: {
          scheduleRepoFetch: (callback) => {
            scheduledFetchCallback = callback;
            return setTimeout(() => {}, 60 * 60 * 1000);
          },
        },
      });
      cleanups.push(async () => {
        await service.dispose();
        await observer.close();
      });

      const triggerScheduledFetch = async (): Promise<void> => {
        await vi.waitFor(
          () => {
            expect(scheduledFetchCallback).not.toBeNull();
            expect(service.getMetrics().fetchInFlightCount).toBe(0);
          },
          { timeout: 10_000, interval: 10 },
        );
        const runFetch = scheduledFetchCallback!;
        scheduledFetchCallback = null;
        runFetch();
        await vi.waitFor(
          () => {
            expect(scheduledFetchCallback).not.toBeNull();
            expect(service.getMetrics().fetchInFlightCount).toBe(0);
            expect(service.getMetrics().workspaceRefreshInFlightCount).toBe(0);
            expect(service.getMetrics().workspaceRefreshQueuedCount).toBe(0);
          },
          { timeout: 10_000, interval: 10 },
        );
      };

      let latestEmittedGit: {
        isGit: boolean;
        currentBranch?: string | null;
        aheadBehind?: { ahead: number; behind: number } | null;
        diffStat?: { additions: number; deletions: number } | null;
      } | null = null;
      const subscription = service.registerWorkspace({ cwd: wt.worktreePath }, (snapshot) => {
        if (snapshot.git.isGit) {
          latestEmittedGit = snapshot.git;
        }
      });
      cleanups.push(() => subscription.unsubscribe());
      await vi.waitFor(() => expect(latestEmittedGit?.isGit).toBe(true), {
        timeout: 10_000,
        interval: 10,
      });
      await waitForObservationReady(service, 1);
      await vi.waitFor(() => expect(scheduledFetchCallback).not.toBeNull(), {
        timeout: 10_000,
        interval: 10,
      });

      // 1. Warm no-op background fetch: exactly 1 git spawn (`fetch --dry-run --porcelain`).
      startGitCommandMetrics();
      await triggerScheduledFetch();
      await waitForGitCommandMetricsIdle({ quietMs: 300, timeoutMs: 10_000 });
      const noOpMetrics = stopGitCommandMetrics();

      expect(noOpMetrics.submissions).toHaveLength(1);
      expect(noOpMetrics.submissions[0]?.args).toContain("fetch");
      expect(noOpMetrics.submissions.filter((c) => c.args[0] === "for-each-ref")).toHaveLength(0);
      expect(noOpMetrics.submissions.filter((c) => c.args[0] === "rev-parse")).toHaveLength(0);

      // 2. Push a new commit to remote `main`, then run background fetch:
      //    `origin/main` fast-forwards -> narrow refresh executes <= 2 worktree spawns (no `diff`, no `ls-files`)
      //    and accurately updates aheadBehind while preserving diffStat.
      const remoteClone = join(tempDir, "phase4-remote-pusher");
      git(tempDir, "clone", remoteDir, remoteClone);
      git(remoteClone, "config", "user.email", "test@test.com");
      git(remoteClone, "config", "user.name", "Test");
      writeFileSync(join(remoteClone, "upstream.txt"), "u1\n");
      git(remoteClone, "add", "upstream.txt");
      git(remoteClone, "commit", "-m", "upstream advance");
      git(remoteClone, "push", "origin", "main");

      startGitCommandMetrics();
      await triggerScheduledFetch();
      await vi.waitFor(
        () => {
          expect(latestEmittedGit).toMatchObject({
            isGit: true,
            currentBranch: "feature/ff-feature",
            aheadBehind: { ahead: 1, behind: 1 },
            diffStat: { additions: 2, deletions: 0 },
          });
        },
        { timeout: 10_000, interval: 20 },
      );
      await waitForGitCommandMetricsIdle({ quietMs: 300, timeoutMs: 10_000 });
      const ffMetrics = stopGitCommandMetrics();

      // Narrow worktree refresh commands (everything outside `background-fetch`): <= 2 (`rev-list` + `merge-base`), 0 `diff`, 0 `ls-files`.
      const worktreeRefreshSpawns = ffMetrics.submissions.filter(
        (c) => c.provenance !== "background-fetch",
      );
      expect(worktreeRefreshSpawns.filter((c) => c.args[0] === "diff")).toHaveLength(0);
      expect(worktreeRefreshSpawns.filter((c) => c.args[0] === "ls-files")).toHaveLength(0);
      expect(worktreeRefreshSpawns.length).toBeLessThanOrEqual(2);
      expect(ffMetrics.submissions.filter((c) => c.args[0] === "rev-parse")).toHaveLength(0);

      // 3. Force-push the feature commit onto remote `main` so `mergeBaseOid` DOES change -> diffStat resets to null!
      git(wt.worktreePath, "push", "--force", "origin", "HEAD:main");
      await triggerScheduledFetch();
      await vi.waitFor(
        () => {
          expect(latestEmittedGit).toMatchObject({
            isGit: true,
            aheadBehind: { ahead: 0, behind: 0 },
            diffStat: null,
          });
        },
        { timeout: 10_000, interval: 20 },
      );
    },
  );

  it("lists tracked diverged branch suggestions in 1 git spawn without rev-parse or rev-list", async () => {
    const { repoDir } = await initTrackedRepo();

    for (const branch of ["feature/div-a", "feature/div-b", "feature/div-c"]) {
      git(repoDir, "checkout", "main");
      git(repoDir, "checkout", "-b", branch);
      writeFileSync(join(repoDir, `${branch.replace("/", "-")}-base.txt`), "base\n");
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-m", `${branch} base`);
      git(repoDir, "push", "-u", "origin", branch);
      writeFileSync(join(repoDir, `${branch.replace("/", "-")}-local.txt`), "local\n");
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-m", `${branch} local`);
    }

    startGitCommandMetrics();
    const branches = await listBranchSuggestions(repoDir, { limit: 50 });
    const metrics = stopGitCommandMetrics();

    expect(metrics.submissions).toHaveLength(1);
    expect(metrics.submissions[0]?.args[0]).toBe("for-each-ref");
    expect(branches.find((b) => b.name === "feature/div-a")).toMatchObject({
      hasLocal: true,
      hasRemote: true,
      localAhead: 1,
      localBehind: 0,
    });

    startGitCommandMetrics();
    const exact = await listBranchSuggestions(repoDir, { refMode: "exact", limit: 50 });
    const exactMetrics = stopGitCommandMetrics();

    expect(exactMetrics.submissions).toHaveLength(1);
    expect(exactMetrics.submissions[0]?.args[0]).toBe("for-each-ref");
    expect(exact.some((b) => b.name === "refs/heads/feature/div-a")).toBe(true);

    git(repoDir, "checkout", "main");
    git(repoDir, "checkout", "-b", "feature/untracked-div");
    writeFileSync(join(repoDir, "untracked-base.txt"), "base\n");
    git(repoDir, "add", ".");
    git(repoDir, "commit", "-m", "untracked base");
    git(repoDir, "push", "origin", "feature/untracked-div");
    writeFileSync(join(repoDir, "untracked-local.txt"), "local\n");
    git(repoDir, "add", ".");
    git(repoDir, "commit", "-m", "untracked local");

    startGitCommandMetrics();
    const withFallback = await listBranchSuggestions(repoDir, { limit: 50 });
    const fallbackMetrics = stopGitCommandMetrics();

    expect(fallbackMetrics.submissions).toHaveLength(2);
    expect(fallbackMetrics.submissions.filter((c) => c.args[0] === "for-each-ref")).toHaveLength(1);
    expect(fallbackMetrics.submissions.filter((c) => c.args[0] === "rev-list")).toHaveLength(1);
    expect(withFallback.find((b) => b.name === "feature/untracked-div")).toMatchObject({
      hasLocal: true,
      hasRemote: true,
      localAhead: 1,
      localBehind: 0,
    });

    const nonGitDir = join(tempDir, "not-git-suggestions");
    mkdirSync(nonGitDir, { recursive: true });
    startGitCommandMetrics();
    await expect(listBranchSuggestions(nonGitDir)).rejects.toBeInstanceOf(NotGitRepoError);
    const nonGitMetrics = stopGitCommandMetrics();
    expect(nonGitMetrics.submissions).toHaveLength(1);
    expect(nonGitMetrics.submissions[0]?.args[0]).toBe("for-each-ref");
  });
});
