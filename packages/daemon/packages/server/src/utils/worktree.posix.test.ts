// POSIX-only: git worktree and teardown shell fixtures
/* eslint-disable max-nested-callbacks */
import { validateWorktreePath } from "./worktree-path.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createWorktree as createWorktreePrimitive,
  deriveWorktreeProjectHash,
  deleteRenWorktree as deleteRenWorktreePrimitive,
  BranchAlreadyCheckedOutError,
  InvalidGitBranchNameError,
  getWorktreeSetupCommands as getWorktreeSetupCommandsPrimitive,
  getWorktreeTerminalSpecs as getWorktreeTerminalSpecsPrimitive,
  getWorktreeTeardownCommands as getWorktreeTeardownCommandsPrimitive,
  isRenOwnedWorktreeCwd,
  resolveWorktreeRuntimeEnv,
  type WorktreeSetupCommandProgressEvent,
  runWorktreeSetupCommands as runWorktreeSetupCommandsPrimitive,
  type CreateWorktreeOptions,
  type DeleteRenWorktreeOptions,
  type WorktreeConfig,
} from "./worktree";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import {
  getRenWorktreeMetadataPath,
  readRenWorktreeMetadata,
  writeRenWorktreeMetadata,
  writeRenWorktreeRuntimeMetadata,
  writeRenWorktreeFirstAgentBranchAutoNameMetadata,
} from "./worktree-metadata.js";
import { getCheckoutStatus, listCheckoutCommits } from "./checkout-git.js";
import { getCheckoutDiff } from "../server/test-utils/read-diff.js";
import { execFileSync } from "child_process";
import { isPlatform } from "../test-utils/platform.js";
import { mkdtempSync, mkdirSync, rmSync, existsSync, realpathSync, writeFileSync, readFileSync, chmodSync, lstatSync, readlinkSync, symlinkSync, watch } from "fs";
import { delimiter, dirname, join } from "path";
import { tmpdir } from "os";
import net from "node:net";
import { listLinkedWorktrees } from "../server/test-utils/list-worktrees.js";

function getWorktreeSetupCommands(repoRoot: string) {
  return getWorktreeSetupCommandsPrimitive({
    repoRoot,
    projectConfigStore: createTestProjectConfigStore(),
  });
}

function getWorktreeTeardownCommands(repoRoot: string) {
  return getWorktreeTeardownCommandsPrimitive({
    repoRoot,
    projectConfigStore: createTestProjectConfigStore(),
  });
}

function getWorktreeTerminalSpecs(repoRoot: string) {
  return getWorktreeTerminalSpecsPrimitive({
    repoRoot,
    projectConfigStore: createTestProjectConfigStore(),
  });
}

function runWorktreeSetupCommands(
  options: Omit<Parameters<typeof runWorktreeSetupCommandsPrimitive>[0], "projectConfigStore">,
) {
  return runWorktreeSetupCommandsPrimitive({
    ...options,
    projectConfigStore: createTestProjectConfigStore(),
  });
}

function deleteRenWorktree(
  options: Omit<DeleteRenWorktreeOptions, "projectConfigStore"> & {
    projectConfigStore?: DeleteRenWorktreeOptions["projectConfigStore"];
  },
) {
  return deleteRenWorktreePrimitive({
    ...options,
    projectConfigStore: options.projectConfigStore ?? createTestProjectConfigStore(),
  });
}

interface LegacyCreateWorktreeTestOptions {
  branchName: string;
  cwd: string;
  baseBranch: string;
  worktreeSlug: string;

  renHome?: string;
  worktreesRoot?: string;
}

function createLegacyWorktreeForTest(
  options: CreateWorktreeOptions | LegacyCreateWorktreeTestOptions,
): Promise<WorktreeConfig> {
  if ("source" in options) {
    return createWorktreePrimitive(options);
  }

  return createWorktreePrimitive({
    cwd: options.cwd,
    worktreeSlug: options.worktreeSlug,
    source: {
      kind: "branch-off",
      baseBranch: options.baseBranch,
      branchName: options.branchName,
    },

    renHome: options.renHome,
    worktreesRoot: options.worktreesRoot,
  });
}

describe.skipIf(isPlatform("win32"))("worktree POSIX-only", () => {
  describe("createWorktree", () => {
    let tempDir: string;
    let repoDir: string;
    let renHome: string;

    beforeEach(() => {
      // Use realpathSync to resolve symlinks (e.g., /var -> /private/var on macOS)
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "worktree-test-")));
      repoDir = join(tempDir, "test-repo");
      renHome = join(tempDir, "ren-home");

      // Create a git repo with an initial commit
      mkdirSync(repoDir, { recursive: true });
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
      writeFileSync(join(repoDir, "file.txt"), "hello\n");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
        cwd: repoDir,
      });
    });

    afterEach(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    it("branches from the fresh remote tip for a bare base name", async () => {
      const remote = join(tempDir, "remote.git");
      execFileSync("git", ["clone", "--bare", repoDir, remote]);
      execFileSync("git", ["remote", "add", "origin", remote], { cwd: repoDir });
      execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
      const writer = join(tempDir, "writer");
      execFileSync("git", ["clone", remote, writer]);
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: writer });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: writer });
      writeFileSync(join(writer, "new.txt"), "fresh\n");
      execFileSync("git", ["add", "new.txt"], { cwd: writer });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "remote tip"], {
        cwd: writer,
      });
      execFileSync("git", ["push", "origin", "main"], { cwd: writer });

      const result = await createLegacyWorktreeForTest({
        branchName: "fresh-base",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "fresh-base",
        renHome,
      });
      expect(existsSync(join(result.worktreePath, "new.txt"))).toBe(true);
      expect(await readRenWorktreeMetadata(result.worktreePath)).toMatchObject({
        baseRef: "refs/remotes/origin/main",
      });
    });

    it.each(["tag", "commit"])("creates and compares a worktree from a %s base", async (kind) => {
      execFileSync("git", ["tag", "-a", "v1", "-m", "version one"], { cwd: repoDir });
      const commit = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repoDir,
        encoding: "utf8",
      }).trim();
      const requested = kind === "tag" ? "v1" : commit.slice(0, 12);
      const expected = kind === "tag" ? "refs/tags/v1" : commit;
      const result = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "ref-base",
        renHome,
        source: { kind: "branch-off", baseBranch: requested, branchName: "feature/ref-base" },
      });
      expect(await readRenWorktreeMetadata(result.worktreePath)).toMatchObject({
        baseRef: expected,
      });
      writeFileSync(join(result.worktreePath, "change.txt"), "feature work\n");
      execFileSync("git", ["add", "change.txt"], { cwd: result.worktreePath });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature"], {
        cwd: result.worktreePath,
      });
      const diff = await getCheckoutDiff(result.worktreePath, { mode: "base" }, { renHome });
      expect(diff.diff).toContain("+feature work");
    });

    it("creates a worktree for the current branch (main)", async () => {
      const projectHash = await deriveWorktreeProjectHash(repoDir);
      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "hello-world",
        renHome,
      });

      expect(result.worktreePath).toBe(join(renHome, "worktrees", projectHash, "hello-world"));
      expect(existsSync(result.worktreePath)).toBe(true);
      expect(existsSync(join(result.worktreePath, "file.txt"))).toBe(true);
      const metadataPath = await getRenWorktreeMetadataPath(result.worktreePath);
      expect(existsSync(metadataPath)).toBe(true);
      const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
      expect(metadata).toMatchObject({
        version: 1,
        baseRefName: "main",
        changeRequestLookupTarget: { headRef: "hello-world", localBranchName: "hello-world" },
      });
    });

    it("creates and owns worktrees under a configured root", async () => {
      const worktreesRoot = join(tempDir, "custom-worktrees");
      const projectHash = await deriveWorktreeProjectHash(repoDir);
      const result = await createLegacyWorktreeForTest({
        branchName: "custom-root",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "custom-root",
        renHome,
        worktreesRoot,
      });

      expect(result.worktreePath).toBe(join(worktreesRoot, projectHash, "custom-root"));
      await expect(
        isRenOwnedWorktreeCwd(result.worktreePath, { renHome, worktreesRoot }),
      ).resolves.toMatchObject({ allowed: true, worktreeRoot: join(worktreesRoot, projectHash) });
      await expect(
        isRenOwnedWorktreeCwd(result.worktreePath, { renHome }),
      ).resolves.toMatchObject({ allowed: true, worktreePath: result.worktreePath });

      await deleteRenWorktree({
        cwd: repoDir,
        worktreePath: result.worktreePath,
        renHome,
        worktreesBaseRoot: worktreesRoot,
      });
      expect(existsSync(result.worktreePath)).toBe(false);
    });

    it.skip("detects ren-owned worktrees across realpath differences (macOS /var vs /private/var)", async () => {
      // Intentionally create repo using the non-realpath tmpdir() variant (often /var/... on macOS).
      const varTempDir = mkdtempSync(join(tmpdir(), "worktree-realpath-test-"));
      const privateTempDir = realpathSync(varTempDir);
      const varRepoDir = join(varTempDir, "test-repo");
      const varRenHome = join(varTempDir, "ren-home");
      mkdirSync(varRepoDir, { recursive: true });
      execFileSync("git", ["init", "-b", "main"], { cwd: varRepoDir });
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: varRepoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: varRepoDir });
      writeFileSync(join(varRepoDir, "file.txt"), "hello\n");
      execFileSync("git", ["add", "."], { cwd: varRepoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
        cwd: varRepoDir,
      });

      await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: varRepoDir,
        baseBranch: "main",
        worktreeSlug: "realpath-test",
        renHome: varRenHome,
      });

      const projectHash = await deriveWorktreeProjectHash(varRepoDir);
      const privateWorktreePath = join(
        privateTempDir,
        "ren-home",
        "worktrees",
        projectHash,
        "realpath-test",
      );
      expect(existsSync(privateWorktreePath)).toBe(true);

      const ownership = await isRenOwnedWorktreeCwd(privateWorktreePath, {
        renHome: varRenHome,
      });
      expect(ownership.allowed).toBe(true);

      rmSync(varTempDir, { recursive: true, force: true });
    });

    it("reports repoRoot as the repository root for ren-owned worktrees", async () => {
      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "repo-root-check",
        renHome,
      });

      const ownership = await isRenOwnedWorktreeCwd(result.worktreePath, { renHome });
      expect(ownership.allowed).toBe(true);
      expect(ownership.repoRoot).toBe(repoDir);
    });

    it("treats non-git directories as non-worktrees without throwing", async () => {
      const nonGitDir = join(tempDir, "not-a-repo");
      mkdirSync(nonGitDir, { recursive: true });

      const ownership = await isRenOwnedWorktreeCwd(nonGitDir, { renHome });

      expect(ownership.allowed).toBe(false);
      expect(ownership.worktreePath).toBe(realpathSync(nonGitDir));
    });

    it("creates a worktree with a new branch", async () => {
      const projectHash = await deriveWorktreeProjectHash(repoDir);
      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "my-feature",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/x" },

        renHome,
      });

      expect(result.worktreePath).toBe(join(renHome, "worktrees", projectHash, "my-feature"));
      expect(existsSync(result.worktreePath)).toBe(true);

      const currentBranch = execFileSync("git", ["branch", "--show-current"], {
        cwd: result.worktreePath,
      })
        .toString()
        .trim();
      expect(currentBranch).toBe("feature/x");
      execFileSync("git", ["merge-base", "--is-ancestor", "main", "HEAD"], {
        cwd: result.worktreePath,
      });

      const metadataPath = await getRenWorktreeMetadataPath(result.worktreePath);
      const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
      expect(metadata).toMatchObject({
        version: 1,
        baseRefName: "main",
        changeRequestLookupTarget: { headRef: "feature/x", localBranchName: "feature/x" },
      });
    });

    it("shows committed changes for an existing branch", async () => {
      execFileSync("git", ["checkout", "-b", "feature/existing"], { cwd: repoDir });
      writeFileSync(join(repoDir, "file.txt"), "feature change\n");
      execFileSync("git", ["add", "file.txt"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature change"], {
        cwd: repoDir,
      });
      execFileSync("git", ["checkout", "main"], { cwd: repoDir });

      const result = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "existing-feature",
        source: { kind: "checkout-branch", branchName: "feature/existing" },

        renHome,
      });
      const status = await getCheckoutStatus(result.worktreePath, { renHome });
      const diff = await getCheckoutDiff(result.worktreePath, { mode: "base" }, { renHome });
      expect(diff.diff).toContain("+feature change");
      expect(status).toMatchObject({
        isGit: true,
        baseRef: "main",
        aheadBehind: { ahead: 1, behind: 0 },
      });
      expect(result.comparisonBaseRef).toBe("refs/heads/main");
    });

    it("checks out an existing local branch that is not checked out elsewhere", async () => {
      execFileSync("git", ["branch", "dev"], { cwd: repoDir });

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "dev-worktree",
        source: { kind: "checkout-branch", branchName: "dev" },

        renHome,
      });

      expect(existsSync(result.worktreePath)).toBe(true);
      const currentBranch = execFileSync("git", ["branch", "--show-current"], {
        cwd: result.worktreePath,
      })
        .toString()
        .trim();
      expect(currentBranch).toBe("dev");

      // baseRefName must be the repo's default branch, not the checked-out branch
      // itself — otherwise the diff panel compares the branch against itself and
      // always shows no changes.
      const metadataPath = await getRenWorktreeMetadataPath(result.worktreePath);
      const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
      expect(metadata).toMatchObject({
        version: 1,
        baseRefName: "main",
        changeRequestLookupTarget: { headRef: "dev", localBranchName: "dev" },
      });
    });

    it("shows committed changes when origin HEAD points to a deleted default branch", async () => {
      execFileSync("git", ["branch", "-m", "main", "master"], { cwd: repoDir });
      execFileSync(
        "git",
        ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"],
        { cwd: repoDir },
      );
      execFileSync("git", ["checkout", "-b", "feature/stale-default"], { cwd: repoDir });
      writeFileSync(join(repoDir, "file.txt"), "feature change\n");
      execFileSync("git", ["add", "file.txt"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature change"], {
        cwd: repoDir,
      });
      execFileSync("git", ["checkout", "master"], { cwd: repoDir });
      const created = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "stale-default",
        source: { kind: "checkout-branch", branchName: "feature/stale-default" },

        renHome,
      });
      const diff = await getCheckoutDiff(created.worktreePath, { mode: "base" }, { renHome });
      expect(diff.diff).toContain("+feature change");
      expect(created.comparisonBaseRef).toBe("refs/heads/master");
    });

    it("falls back to the currently checked out branch when no default branch can be resolved", async () => {
      // No origin remote and no local main/master — resolveRepositoryDefaultBranch
      // can't find a default branch, so the fix must fall back to whatever is
      // currently checked out in the main repo (here: "develop").
      execFileSync("git", ["branch", "-m", "main", "develop"], { cwd: repoDir });
      execFileSync("git", ["branch", "feature-x"], { cwd: repoDir });

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "feature-x-worktree",
        source: { kind: "checkout-branch", branchName: "feature-x" },

        renHome,
      });

      expect(existsSync(result.worktreePath)).toBe(true);
      const metadataPath = await getRenWorktreeMetadataPath(result.worktreePath);
      const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
      expect(metadata).toMatchObject({ version: 1, baseRefName: "develop" });
    });

    it("checks out an existing local branch whose name contains uppercase letters and dots", async () => {
      execFileSync("git", ["branch", "release/1.1.15"], { cwd: repoDir });

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "release-worktree",
        source: { kind: "checkout-branch", branchName: "release/1.1.15" },

        renHome,
      });

      expect(existsSync(result.worktreePath)).toBe(true);
      const currentBranch = execFileSync("git", ["branch", "--show-current"], {
        cwd: result.worktreePath,
      })
        .toString()
        .trim();
      expect(currentBranch).toBe("release/1.1.15");
    });

    it("rejects a branch that is already checked out and says where", async () => {
      const refused = createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "dev-worktree",
        source: { kind: "checkout-branch", branchName: "main" },

        renHome,
      });

      await expect(refused).rejects.toBeInstanceOf(BranchAlreadyCheckedOutError);
      await expect(refused).rejects.toMatchObject({ branchName: "main", checkoutPath: repoDir });
      expect(
        execFileSync("git", ["branch", "--format=%(refname:short)"], { cwd: repoDir })
          .toString()
          .trim(),
      ).toBe("main");
    });

    it("fetches a GitHub PR branch and writes metadata without executing setup", async () => {
      const remoteDir = join(tempDir, "remote.git");
      const remoteCloneDir = join(tempDir, "remote-clone");
      execFileSync("git", ["clone", "--bare", repoDir, remoteDir]);
      execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });

      execFileSync("git", ["clone", remoteDir, remoteCloneDir]);
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: remoteCloneDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: remoteCloneDir });
      execFileSync("git", ["checkout", "-b", "contributor/feature"], { cwd: remoteCloneDir });
      writeFileSync(join(remoteCloneDir, "file.txt"), "from-pr\n");
      writeFileSync(
        join(remoteCloneDir, "ren.json"),
        JSON.stringify({ worktree: { setup: ['echo "setup ran" > setup.log'] } }),
      );
      execFileSync("git", ["add", "."], { cwd: remoteCloneDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "pr branch"], {
        cwd: remoteCloneDir,
      });
      const prHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: remoteCloneDir })
        .toString()
        .trim();
      execFileSync("git", ["push", "origin", "contributor/feature"], { cwd: remoteCloneDir });
      execFileSync("git", [`--git-dir=${remoteDir}`, "update-ref", "refs/pull/42/head", prHead]);

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "pr-42",
        source: {
          kind: "checkout-github-pr",
          githubPrNumber: 42,
          headRef: "user/feature",
          baseRefName: "main",
        },

        renHome,
      });

      expect(readFileSync(join(result.worktreePath, "file.txt"), "utf8")).toBe("from-pr\n");
      expect(existsSync(join(result.worktreePath, "setup.log"))).toBe(false);
      const currentBranch = execFileSync("git", ["branch", "--show-current"], {
        cwd: result.worktreePath,
      })
        .toString()
        .trim();
      expect(currentBranch).toBe("user/feature");

      const metadataPath = await getRenWorktreeMetadataPath(result.worktreePath);
      const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
      expect(metadata).toMatchObject({ baseRefName: "main" });
    });

    it("fetches a GitHub PR branch when the head ref contains uppercase letters and dots", async () => {
      const remoteDir = join(tempDir, "remote.git");
      const remoteCloneDir = join(tempDir, "remote-clone");
      execFileSync("git", ["clone", "--bare", repoDir, remoteDir]);
      execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });

      execFileSync("git", ["clone", remoteDir, remoteCloneDir]);
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: remoteCloneDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: remoteCloneDir });
      execFileSync("git", ["checkout", "-b", "Feature.X"], { cwd: remoteCloneDir });
      writeFileSync(join(remoteCloneDir, "file.txt"), "from-uppercase-pr\n");
      execFileSync("git", ["add", "file.txt"], { cwd: remoteCloneDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "uppercase pr branch"], {
        cwd: remoteCloneDir,
      });
      const prHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: remoteCloneDir })
        .toString()
        .trim();
      execFileSync("git", ["push", "origin", "Feature.X"], { cwd: remoteCloneDir });
      execFileSync("git", [`--git-dir=${remoteDir}`, "update-ref", "refs/pull/43/head", prHead]);

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "pr-43",
        source: {
          kind: "checkout-github-pr",
          githubPrNumber: 43,
          headRef: "Feature.X",
          baseRefName: "main",
        },

        renHome,
      });

      expect(readFileSync(join(result.worktreePath, "file.txt"), "utf8")).toBe(
        "from-uppercase-pr\n",
      );
      const currentBranch = execFileSync("git", ["branch", "--show-current"], {
        cwd: result.worktreePath,
      })
        .toString()
        .trim();
      expect(currentBranch).toBe("Feature.X");
    });

    it("uses the selected local or origin ref when both exist", async () => {
      const remoteDir = join(tempDir, "remote.git");
      const remoteCloneDir = join(tempDir, "remote-clone");
      execFileSync("git", ["init", "--bare", remoteDir]);
      execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
      execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });

      execFileSync("git", ["clone", remoteDir, remoteCloneDir]);
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: remoteCloneDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: remoteCloneDir });
      execFileSync("git", ["checkout", "-B", "main", "origin/main"], { cwd: remoteCloneDir });
      writeFileSync(join(remoteCloneDir, "file.txt"), "from-origin\n");
      execFileSync("git", ["add", "file.txt"], { cwd: remoteCloneDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "advance origin main"], {
        cwd: remoteCloneDir,
      });
      execFileSync("git", ["push", "origin", "main"], { cwd: remoteCloneDir });

      writeFileSync(join(repoDir, "file.txt"), "from-local\n");
      execFileSync("git", ["add", "file.txt"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "advance local main"], {
        cwd: repoDir,
      });

      execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

      const localResult = await createLegacyWorktreeForTest({
        branchName: "prefer-local-feature",
        cwd: repoDir,
        baseBranch: "refs/heads/main",
        worktreeSlug: "prefer-local-feature",

        renHome,
      });
      const originResult = await createLegacyWorktreeForTest({
        branchName: "prefer-origin-feature",
        cwd: repoDir,
        baseBranch: "refs/remotes/origin/main",
        worktreeSlug: "prefer-origin-feature",

        renHome,
      });

      expect(readFileSync(join(localResult.worktreePath, "file.txt"), "utf8")).toBe("from-local\n");
      const localStatus = await getCheckoutStatus(localResult.worktreePath, { renHome });
      expect(localStatus.isGit).toBe(true);
      if (!localStatus.isGit) {
        return;
      }
      expect(localStatus.aheadBehind).toEqual({ ahead: 0, behind: 0 });
      await expect(
        getCheckoutDiff(localResult.worktreePath, { mode: "base", baseRef: "main" }, { renHome }),
      ).resolves.toMatchObject({ diff: "" });
      expect(readFileSync(join(originResult.worktreePath, "file.txt"), "utf8")).toBe(
        "from-origin\n",
      );
      expect(
        JSON.parse(
          readFileSync(await getRenWorktreeMetadataPath(originResult.worktreePath), "utf8"),
        ),
      ).toMatchObject({ baseRefName: "main" });
    });

    it("records the branch name when the base is on a remote other than origin", async () => {
      const forkDir = join(tempDir, "fork.git");
      const forkCloneDir = join(tempDir, "fork-clone");
      execFileSync("git", ["init", "--bare", forkDir]);
      execFileSync("git", ["remote", "add", "upstream", forkDir], { cwd: repoDir });
      execFileSync("git", ["push", "-u", "upstream", "main"], { cwd: repoDir });

      execFileSync("git", ["clone", "--branch", "main", forkDir, forkCloneDir]);
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: forkCloneDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: forkCloneDir });
      writeFileSync(join(forkCloneDir, "file.txt"), "from-upstream\n");
      execFileSync("git", ["add", "file.txt"], { cwd: forkCloneDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "advance upstream main"], {
        cwd: forkCloneDir,
      });
      execFileSync("git", ["push", "origin", "main"], { cwd: forkCloneDir });
      execFileSync("git", ["fetch", "upstream"], { cwd: repoDir });
      const localMainHead = execFileSync("git", ["rev-parse", "refs/heads/main"], {
        cwd: repoDir,
      })
        .toString()
        .trim();

      const result = await createLegacyWorktreeForTest({
        branchName: "fork-base-feature",
        cwd: repoDir,
        baseBranch: "refs/remotes/upstream/main",
        worktreeSlug: "fork-base-feature",

        renHome,
      });

      expect(readFileSync(join(result.worktreePath, "file.txt"), "utf8")).toBe("from-upstream\n");
      // The display name and the exact ref are both recorded. Only the ref can resolve back
      // to the commit the worktree was cut from: "main" resolves local-first, which here is
      // a different commit than the fork's upstream.
      expect(
        JSON.parse(readFileSync(await getRenWorktreeMetadataPath(result.worktreePath), "utf8")),
      ).toMatchObject({ baseRefName: "main", baseRef: "refs/remotes/upstream/main" });

      // An untouched child must report no work of its own. Comparing against the wrong base
      // shows the upstream-only commit as if the workspace had written it.
      const status = await getCheckoutStatus(result.worktreePath, { renHome });
      expect(status.isGit).toBe(true);
      if (!status.isGit) {
        return;
      }
      // The wire keeps the display name; the exact ref above is what the comparison used,
      // which is why an untouched child reports no work of its own.
      expect(status.baseRef).toBe("main");
      expect(status.aheadBehind).toEqual({ ahead: 0, behind: 0 });
      expect(
        await getCheckoutDiff(
          result.worktreePath,
          { mode: "base" },
          { renHome },
        ),
      ).toMatchObject({ diff: "" });
      const history = await listCheckoutCommits({
        cwd: result.worktreePath,
        context: { renHome },
      });
      expect(history.commits.every((commit) => commit.isOnBase)).toBe(true);
      expect(
        execFileSync("git", ["rev-parse", "refs/heads/main"], { cwd: repoDir }).toString().trim(),
      ).toBe(localMainHead);

      execFileSync("git", ["update-ref", "-d", "refs/remotes/upstream/main"], {
        cwd: result.worktreePath,
      });
      await expect(
        listCheckoutCommits({ cwd: result.worktreePath, context: { renHome } }),
      ).rejects.toThrow("Base ref not found: refs/remotes/upstream/main");
    });

    it("records Git-valid characters in a remote base branch", async () => {
      const upstreamDir = join(tempDir, "upstream.git");
      execFileSync("git", ["init", "--bare", upstreamDir]);
      execFileSync("git", ["remote", "add", "upstream", upstreamDir], { cwd: repoDir });
      execFileSync("git", ["push", "upstream", "refs/heads/main:refs/heads/release+hotfix"], {
        cwd: repoDir,
      });
      execFileSync("git", ["fetch", "upstream"], { cwd: repoDir });

      const result = await createLegacyWorktreeForTest({
        branchName: "release-hotfix-feature",
        cwd: repoDir,
        baseBranch: "refs/remotes/upstream/release+hotfix",
        worktreeSlug: "release-hotfix-feature",

        renHome,
      });

      expect(
        JSON.parse(readFileSync(await getRenWorktreeMetadataPath(result.worktreePath), "utf8")),
      ).toMatchObject({
        baseRefName: "release+hotfix",
        baseRef: "refs/remotes/upstream/release+hotfix",
      });
    });

    it("uses a local branch when origin/{branch} does not exist", async () => {
      writeFileSync(join(repoDir, "file.txt"), "from-local-only\n");
      execFileSync("git", ["add", "file.txt"], { cwd: repoDir });
      execFileSync(
        "git",
        ["-c", "commit.gpgsign=false", "commit", "-m", "advance local main only"],
        {
          cwd: repoDir,
        },
      );

      const result = await createLegacyWorktreeForTest({
        branchName: "prefer-local-fallback-feature",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "prefer-local-fallback-feature",

        renHome,
      });

      expect(readFileSync(join(result.worktreePath, "file.txt"), "utf8")).toBe("from-local-only\n");
    });

    it("throws when neither origin/{branch} nor local {branch} exists", async () => {
      await expect(
        createLegacyWorktreeForTest({
          branchName: "missing-base-feature",
          cwd: repoDir,
          baseBranch: "does-not-exist",
          worktreeSlug: "missing-base-feature",

          renHome,
        }),
      ).rejects.toThrow("Base branch not found: does-not-exist");
    });

    it("fails with a Git-invalid branch name", async () => {
      await expect(
        createLegacyWorktreeForTest({
          branchName: "bad..name",
          cwd: repoDir,
          baseBranch: "main",
          worktreeSlug: "test",
        }),
      ).rejects.toThrow("Git rejected ref name 'bad..name'");
    });

    it("throws a typed error when checking out an invalid existing branch name", async () => {
      let caughtError: unknown;
      try {
        await createLegacyWorktreeForTest({
          cwd: repoDir,
          worktreeSlug: "invalid-existing-branch",
          source: { kind: "checkout-branch", branchName: "bad..name" },

          renHome,
        });
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toBeInstanceOf(InvalidGitBranchNameError);
      expect((caughtError as InvalidGitBranchNameError).branchName).toBe("bad..name");
    });

    it("throws a typed error when checking out a ref that is valid but not a branch name", async () => {
      let caughtError: unknown;
      try {
        await createLegacyWorktreeForTest({
          cwd: repoDir,
          worktreeSlug: "invalid-option-like-branch",
          source: { kind: "checkout-branch", branchName: "-bad" },

          renHome,
        });
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toBeInstanceOf(InvalidGitBranchNameError);
      expect((caughtError as InvalidGitBranchNameError).branchName).toBe("-bad");
    });

    it("handles branch name collision by adding suffix", async () => {
      const projectHash = await deriveWorktreeProjectHash(repoDir);
      // Create a branch named "hello" first
      execFileSync("git", ["branch", "hello"], { cwd: repoDir });

      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "hello",
        renHome,
      });

      // Should create branch "hello-1" since "hello" exists
      expect(result.worktreePath).toBe(join(renHome, "worktrees", projectHash, "hello"));
      expect(existsSync(result.worktreePath)).toBe(true);

      const branches = execFileSync("git", ["branch"], { cwd: repoDir }).toString();
      expect(branches).toContain("hello-1");
    });

    it("handles multiple collisions", async () => {
      // Create branches "hello" and "hello-1"
      execFileSync("git", ["branch", "hello"], { cwd: repoDir });
      execFileSync("git", ["branch", "hello-1"], { cwd: repoDir });

      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "hello",
        renHome,
      });

      expect(existsSync(result.worktreePath)).toBe(true);

      const branches = execFileSync("git", ["branch"], { cwd: repoDir }).toString();
      expect(branches).toContain("hello-2");
    });

    it("runs setup commands from ren.json", async () => {
      // Create ren.json with setup commands
      const renConfig = {
        worktree: {
          setup: [
            'echo "source=$REN_DAEMON_SOURCE_CHECKOUT_PATH" > setup.log',
            'echo "root_alias=$REN_DAEMON_ROOT_PATH" >> setup.log',
            'echo "worktree=$REN_DAEMON_WORKTREE_PATH" >> setup.log',
            'echo "branch=$REN_DAEMON_BRANCH_NAME" >> setup.log',
            'echo "port=$REN_DAEMON_WORKTREE_PORT" >> setup.log',
          ],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add ren.json"], {
        cwd: repoDir,
      });

      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "setup-test",
        renHome,
      });

      expect(existsSync(result.worktreePath)).toBe(true);

      await runWorktreeSetupCommands({
        worktreePath: result.worktreePath,
        branchName: result.branchName,
      });
      // Verify setup ran and env vars were available
      const setupLog = readFileSync(join(result.worktreePath, "setup.log"), "utf8");
      expect(setupLog).toContain(`source=${repoDir}`);
      expect(setupLog).toContain(`root_alias=${repoDir}`);
      expect(setupLog).toContain(`worktree=${result.worktreePath}`);
      expect(setupLog).toContain("branch=setup-test");
      const portLine = setupLog.split("\n").find((line) => line.startsWith("port="));
      expect(portLine).toBeDefined();
      const portValue = Number(portLine?.slice("port=".length));
      expect(Number.isInteger(portValue)).toBe(true);
      expect(portValue).toBeGreaterThan(0);
    });

    it("runs each setup command behind a plugin's wrap and stops at a refused one", async () => {
      // The launcher records the argv it was given, marks the environment, then runs the rest.
      const launcher = join(repoDir, "launcher.sh");
      writeFileSync(
        launcher,
        '#!/bin/sh\nprintf "%s\\n" "$@" > "$(dirname "$0")/launch-argv.log"\nshift 2\nexport INSIDE=wrapped\nexec "$@"\n',
        { mode: 0o755 },
      );
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({
          worktree: {
            setup: [
              'echo "$HOOK_MARK" > first.log && echo "$INSIDE" > second-part.log',
              "echo refused > refused.log",
            ],
          },
        }),
      );
      const seen: string[] = [];
      const setup = runWorktreeSetupCommands({
        worktreePath: repoDir,
        branchName: "main",
        runtimeEnv: {
          REN_DAEMON_SOURCE_CHECKOUT_PATH: repoDir,
          REN_DAEMON_ROOT_PATH: repoDir,
          REN_DAEMON_WORKTREE_PATH: repoDir,
          REN_DAEMON_BRANCH_NAME: "main",
          REN_DAEMON_WORKTREE_PORT: "12345",
        },
        prepareCommand: async ({ command, env }) => {
          seen.push(`${command} ${env.REN_DAEMON_BRANCH_NAME}`);
          if (command.startsWith("echo refused")) throw new Error("not in this workspace");
          return { env: { ...env, HOOK_MARK: "prepared" }, wrap: [launcher, "--profile", "a b"] };
        },
      });

      await expect(setup).rejects.toMatchObject({
        name: "WorktreeSetupError",
        message:
          "Worktree setup command refused: echo refused > refused.log\nnot in this workspace",
        results: [expect.objectContaining({ exitCode: 0 })],
      });
      expect(seen).toEqual([
        'echo "$HOOK_MARK" > first.log && echo "$INSIDE" > second-part.log main',
        "echo refused > refused.log main",
      ]);
      expect(readFileSync(join(repoDir, "launch-argv.log"), "utf8").trim().split("\n")).toEqual([
        "--profile",
        "a b",
        "bash",
        "-c",
        'echo "$HOOK_MARK" > first.log && echo "$INSIDE" > second-part.log',
      ]);
      expect(readFileSync(join(repoDir, "first.log"), "utf8").trim()).toBe("prepared");
      // The part after `&&` ran inside the launcher too.
      expect(readFileSync(join(repoDir, "second-part.log"), "utf8").trim()).toBe("wrapped");
      expect(existsSync(join(repoDir, "refused.log"))).toBe(false);
    });

    it("reports a streamed setup command that cannot start as a failed command", async () => {
      // Node refuses a null byte in an argument before it starts the process, as the SDK refuses a
      // line break for a Windows cmd.exe launch.
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({ worktree: { setup: "echo a\0b" } }),
      );
      const events: string[] = [];
      const setup = runWorktreeSetupCommands({
        worktreePath: repoDir,
        branchName: "main",
        runtimeEnv: {
          REN_DAEMON_SOURCE_CHECKOUT_PATH: repoDir,
          REN_DAEMON_ROOT_PATH: repoDir,
          REN_DAEMON_WORKTREE_PATH: repoDir,
          REN_DAEMON_BRANCH_NAME: "main",
          REN_DAEMON_WORKTREE_PORT: "12345",
        },
        signal: new AbortController().signal,
        onEvent: (event) => events.push(event.type),
      });

      await expect(setup).rejects.toMatchObject({
        name: "WorktreeSetupError",
        results: [
          expect.objectContaining({
            exitCode: null,
            stderr: expect.stringContaining("null bytes"),
          }),
        ],
      });
      expect(events).toEqual(["command_started", "output", "command_completed"]);
    });

    it("runs string setup scripts from ren.json as a single shell command", async () => {
      const renConfig = {
        worktree: {
          setup: 'greeting="hello from string setup"\necho "$greeting" > setup.log',
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add string setup"], {
        cwd: repoDir,
      });

      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "string-setup-test",
        renHome,
      });

      await runWorktreeSetupCommands({
        worktreePath: result.worktreePath,
        branchName: result.branchName,
      });
      expect(await getWorktreeSetupCommands(result.worktreePath)).toEqual([
        'greeting="hello from string setup"\necho "$greeting" > setup.log',
      ]);
      expect(readFileSync(join(result.worktreePath, "setup.log"), "utf8").trim()).toBe(
        "hello from string setup",
      );
    });

    it("runs setup commands with the daemon PATH instead of login profile PATH", async () => {
      const home = join(tempDir, "host-home");
      const binDir = join(tempDir, "daemon-bin");
      mkdirSync(home);
      mkdirSync(binDir);

      const shimPath = join(binDir, "ren-shim");
      writeFileSync(shimPath, "#!/bin/sh\nprintf 'shim:%s\\n' \"$1\"\n");
      chmodSync(shimPath, 0o755);
      writeFileSync(join(home, ".bash_profile"), "export PATH=/usr/bin:/bin\n");
      const bashEnvPath = join(home, "bash-env");
      writeFileSync(bashEnvPath, "export PATH=/usr/bin:/bin\n");
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({
          worktree: {
            setup: "command -v ren-shim >/dev/null && ren-shim ok > setup-path.log",
          },
        }),
      );

      const originalHome = process.env.HOME;
      const originalPath = process.env.PATH;
      const originalBashEnv = process.env.BASH_ENV;
      process.env.HOME = home;
      process.env.PATH = `${binDir}${delimiter}${originalPath ?? "/usr/bin:/bin"}`;
      process.env.BASH_ENV = bashEnvPath;

      try {
        await runWorktreeSetupCommands({
          worktreePath: repoDir,
          branchName: "main",
          runtimeEnv: {
            REN_DAEMON_SOURCE_CHECKOUT_PATH: repoDir,
            REN_DAEMON_ROOT_PATH: repoDir,
            REN_DAEMON_WORKTREE_PATH: repoDir,
            REN_DAEMON_BRANCH_NAME: "main",
            REN_DAEMON_WORKTREE_PORT: "12345",
          },
        });
      } finally {
        if (originalHome === undefined) {
          delete process.env.HOME;
        } else {
          process.env.HOME = originalHome;
        }
        if (originalPath === undefined) {
          delete process.env.PATH;
        } else {
          process.env.PATH = originalPath;
        }
        if (originalBashEnv === undefined) {
          delete process.env.BASH_ENV;
        } else {
          process.env.BASH_ENV = originalBashEnv;
        }
      }

      expect(readFileSync(join(repoDir, "setup-path.log"), "utf8").trim()).toBe("shim:ok");
    });

    it("treats blank lifecycle strings as empty", async () => {
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({
          worktree: {
            setup: " \n\t ",
            teardown: " \n ",
          },
        }),
      );

      expect(await getWorktreeSetupCommands(repoDir)).toEqual([]);
      expect(await getWorktreeTeardownCommands(repoDir)).toEqual([]);
    });

    it("filters non-string and blank entries from lifecycle arrays", async () => {
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({
          worktree: {
            setup: [
              'echo "first" > setup-array.log',
              null,
              "   ",
              'echo "second" >> setup-array.log',
            ],
            teardown: [
              'echo "first" > "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown-array.log"',
              null,
              "",
              'echo "second" >> "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown-array.log"',
            ],
          },
        }),
      );

      expect(await getWorktreeSetupCommands(repoDir)).toEqual([
        'echo "first" > setup-array.log',
        'echo "second" >> setup-array.log',
      ]);
      expect(await getWorktreeTeardownCommands(repoDir)).toEqual([
        'echo "first" > "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown-array.log"',
        'echo "second" >> "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown-array.log"',
      ]);
    });

    it("only provisions the worktree without executing setup", async () => {
      const renConfig = {
        worktree: {
          setup: ['echo "setup ran" > setup.log'],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add ren.json"], {
        cwd: repoDir,
      });

      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "no-setup-test",

        renHome,
      });

      expect(existsSync(result.worktreePath)).toBe(true);
      expect(existsSync(join(result.worktreePath, "setup.log"))).toBe(false);
    });

    it("streams setup command progress events while commands are executing", async () => {
      const renConfig = {
        worktree: {
          setup: ['echo "first line"; echo "second line" 1>&2'],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add streaming setup"], {
        cwd: repoDir,
      });

      const progressEvents: WorktreeSetupCommandProgressEvent[] = [];
      const results = await runWorktreeSetupCommands({
        worktreePath: repoDir,
        branchName: "main",
        onEvent: (event) => {
          progressEvents.push(event);
        },
      });

      expect(results).toHaveLength(1);
      expect(progressEvents.some((event) => event.type === "command_started")).toBe(true);
      expect(progressEvents.some((event) => event.type === "output")).toBe(true);
      expect(progressEvents.some((event) => event.type === "command_completed")).toBe(true);
    });

    it("reuses persisted worktree runtime port across resolutions", async () => {
      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "runtime-env-port-reuse",

        renHome,
      });

      const first = await resolveWorktreeRuntimeEnv({
        worktreePath: result.worktreePath,
        branchName: result.branchName,
      });
      const second = await resolveWorktreeRuntimeEnv({
        worktreePath: result.worktreePath,
        branchName: result.branchName,
      });

      expect(second.REN_DAEMON_WORKTREE_PORT).toBe(first.REN_DAEMON_WORKTREE_PORT);
    });

    it("fails runtime env resolution when persisted port is in use", async () => {
      const result = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "runtime-env-port-conflict",

        renHome,
      });

      const env = await resolveWorktreeRuntimeEnv({
        worktreePath: result.worktreePath,
        branchName: result.branchName,
      });
      const port = Number(env.REN_DAEMON_WORKTREE_PORT);

      const server = net.createServer();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, () => resolve());
      });

      await expect(
        resolveWorktreeRuntimeEnv({
          worktreePath: result.worktreePath,
          branchName: result.branchName,
        }),
      ).rejects.toThrow(`Persisted worktree port ${port} is already in use`);

      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    });

    it("reads worktree terminal specs from ren.json with optional name", async () => {
      const renConfig = {
        worktree: {
          terminals: [
            { name: "Dev Server", command: "npm run dev" },
            { command: "cd packages/app && npm run dev" },
          ],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));

      expect(await getWorktreeTerminalSpecs(repoDir)).toEqual([
        { name: "Dev Server", command: "npm run dev" },
        { command: "cd packages/app && npm run dev" },
      ]);
    });

    it("filters invalid worktree terminal specs", async () => {
      const renConfig = {
        worktree: {
          terminals: [
            null,
            {},
            { name: "   ", command: "   " },
            { name: " Watch ", command: "npm run watch", cwd: "packages/app" },
            { name: 123, command: "npm run test" },
          ],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));

      expect(await getWorktreeTerminalSpecs(repoDir)).toEqual([
        { name: "Watch", command: "npm run watch" },
        { command: "npm run test" },
      ]);
    });

    it("seeds an uncommitted ren.json from the main repo into a new worktree", async () => {
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({ scripts: { dev: { command: "echo hi" } } }),
      );

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "seed-uncommitted",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/seed" },

        renHome,
      });

      const worktreeConfigPath = join(result.worktreePath, "ren.json");
      expect(existsSync(worktreeConfigPath)).toBe(true);
      expect(JSON.parse(readFileSync(worktreeConfigPath, "utf8"))).toEqual({
        scripts: { dev: { command: "echo hi" } },
      });
    });

    it("keeps a new worktree clean when its upstream ref has a newer ren.json", async () => {
      const remoteDir = join(tempDir, "remote.git");
      const updaterDir = join(tempDir, "updater");
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({ worktree: { setup: "echo old" } }),
      );
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add ren.json"], {
        cwd: repoDir,
      });
      execFileSync("git", ["clone", "--bare", repoDir, remoteDir]);
      execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
      execFileSync("git", ["clone", remoteDir, updaterDir]);
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: updaterDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: updaterDir });
      writeFileSync(
        join(updaterDir, "ren.json"),
        JSON.stringify({ worktree: { setup: "echo new" } }),
      );
      execFileSync("git", ["add", "ren.json"], { cwd: updaterDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "update ren.json"], {
        cwd: updaterDir,
      });
      execFileSync("git", ["push", "origin", "main"], { cwd: updaterDir });
      execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "upstream-config",
        source: {
          kind: "branch-off",
          baseBranch: "origin/main",
          branchName: "feature/upstream-config",
        },

        renHome,
      });

      const worktreeConfigPath = join(result.worktreePath, "ren.json");
      expect(JSON.parse(readFileSync(worktreeConfigPath, "utf8"))).toEqual({
        worktree: { setup: "echo new" },
      });
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: result.worktreePath,
          encoding: "utf8",
        }),
      ).toBe("");
    });

    it("preserves a dangling ren.json symlink from the selected ref", async () => {
      const externalConfigPath = join(tempDir, "outside-ren.json");
      execFileSync("git", ["checkout", "-b", "symlink-config"], { cwd: repoDir });
      symlinkSync(externalConfigPath, join(repoDir, "ren.json"));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync(
        "git",
        ["-c", "commit.gpgsign=false", "commit", "-m", "add ren.json symlink"],
        { cwd: repoDir },
      );
      execFileSync("git", ["checkout", "main"], { cwd: repoDir });
      writeFileSync(
        join(repoDir, "ren.json"),
        JSON.stringify({ worktree: { setup: "echo source" } }),
      );

      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "symlink-config",
        source: {
          kind: "branch-off",
          baseBranch: "symlink-config",
          branchName: "feature/symlink-config",
        },

        renHome,
      });

      const worktreeConfigPath = join(result.worktreePath, "ren.json");
      expect(lstatSync(worktreeConfigPath).isSymbolicLink()).toBe(true);
      expect(readlinkSync(worktreeConfigPath)).toBe(externalConfigPath);
      expect(existsSync(externalConfigPath)).toBe(false);
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: result.worktreePath,
          encoding: "utf8",
        }),
      ).toBe("");
    });

    it("creates a worktree without error when no ren.json exists in the main repo", async () => {
      const result = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "no-config",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/no-config" },

        renHome,
      });

      expect(existsSync(join(result.worktreePath, "ren.json"))).toBe(false);
    });
  });

  describe("worktrees at explicit paths", () => {
    let tempDir: string;
    let repoDir: string;
    let renHome: string;

    beforeEach(() => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "worktree-explicit-test-")));
      repoDir = join(tempDir, "test-repo");
      renHome = join(tempDir, "ren-home");

      mkdirSync(repoDir, { recursive: true });
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
      writeFileSync(join(repoDir, "file.txt"), "hello\n");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
        cwd: repoDir,
      });
    });

    afterEach(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    it("keeps an otherwise unreachable detached commit after deleting the worktree", async () => {
      const result = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "keep-commit",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/keep-commit" },
        renHome,
      });
      execFileSync("git", ["checkout", "--detach"], { cwd: result.worktreePath });
      writeFileSync(join(result.worktreePath, "file.txt"), "detached change\n");
      execFileSync("git", ["add", "file.txt"], { cwd: result.worktreePath });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "detached"], {
        cwd: result.worktreePath,
      });
      const commit = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: result.worktreePath,
        encoding: "utf8",
      }).trim();

      await deleteRenWorktree({ cwd: repoDir, worktreePath: result.worktreePath, renHome });
      execFileSync("git", ["reflog", "expire", "--expire=now", "--all"], { cwd: repoDir });
      execFileSync("git", ["gc", "--prune=now"], { cwd: repoDir });
      expect(
        execFileSync("git", ["cat-file", "-t", commit], { cwd: repoDir, encoding: "utf8" }).trim(),
      ).toBe("commit");
    });

    it("places, owns, and deletes a worktree outside the legacy root", async () => {
      // Sibling layout: <repo-parent>/wt-<slug>

      const result = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "sibling-one",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/sibling" },
        renHome,
        worktreePath: join(tempDir, "wt-sibling-one"),
      });

      expect(result.worktreePath).toBe(join(tempDir, "wt-sibling-one"));
      expect(existsSync(join(result.worktreePath, "file.txt"))).toBe(true);
      expect(existsSync(await getRenWorktreeMetadataPath(result.worktreePath))).toBe(true);

      const ownership = await isRenOwnedWorktreeCwd(result.worktreePath, { renHome });
      expect(ownership.allowed).toBe(true);
      expect(ownership.worktreePath).toBe(result.worktreePath);
      // A subdirectory of the worktree resolves to the worktree root.
      mkdirSync(join(result.worktreePath, "sub"), { recursive: true });
      const nested = await isRenOwnedWorktreeCwd(join(result.worktreePath, "sub"), {
        renHome,
      });
      expect(nested.worktreePath).toBe(result.worktreePath);

      await deleteRenWorktree({ cwd: repoDir, worktreePath: result.worktreePath, renHome });
      expect(existsSync(result.worktreePath)).toBe(false);
    });

    it("removes branches fetched by the source plan when git worktree add fails", async () => {
      // A branch that exists only on the remote: resolving a
      // checkout-branch plan fetches it into a local branch. A script
      // failure must not leave that branch behind, or the next attempt
      // would uniquify to a different branch name.
      const remoteDir = join(tempDir, "remote.git");
      execFileSync("git", ["clone", "--bare", repoDir, remoteDir], { cwd: tempDir });
      execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
      execFileSync("git", ["push", "origin", "main"], { cwd: repoDir });
      execFileSync("git", ["branch", "feature/remote-check"], { cwd: repoDir });
      execFileSync("git", ["push", "origin", "feature/remote-check"], { cwd: repoDir });
      execFileSync("git", ["branch", "-D", "feature/remote-check"], { cwd: repoDir });
      execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

      mkdirSync(join(tempDir, "occupied"));
      writeFileSync(join(tempDir, "occupied", "keep"), "keep");
      await expect(
        createWorktreePrimitive({
          cwd: repoDir,
          worktreeSlug: "remote-check",
          source: { kind: "checkout-branch", branchName: "feature/remote-check" },
          renHome,
          worktreePath: join(tempDir, "occupied"),
        }),
      ).rejects.toThrow();

      const localBranches = execFileSync("git", ["branch", "--list", "feature/remote-check"], {
        cwd: repoDir,
        encoding: "utf8",
      });
      expect(localBranches.trim()).toBe("");
    });

    it.skipIf(process.getuid?.() === 0)(
      "finishes removing a clean worktree when Git leaves its empty directory behind",
      async () => {
        const slug = "partial-remove";
        const { worktreePath } = await createLegacyWorktreeForTest({
          branchName: slug,
          cwd: repoDir,
          baseBranch: "main",
          worktreeSlug: slug,
          renHome,
        });
        const parent = dirname(worktreePath);
        const registrations = join(repoDir, ".git", "worktrees");
        const registration = join(registrations, slug);

        // Git removes the checkout contents and the registration even when it cannot
        // remove the checkout directory. Release the restriction after that attempt.
        chmodSync(parent, 0o555);
        const watcher = watch(registrations, () => {
          if (!existsSync(registration)) chmodSync(parent, 0o755);
        });
        try {
          await deleteRenWorktree({
            cwd: repoDir,
            worktreePath,
            renHome,
            force: false,
          });
          expect(existsSync(registration)).toBe(false);
          expect(existsSync(worktreePath)).toBe(false);
        } finally {
          watcher.close();
          chmodSync(parent, 0o755);
        }
      },
    );

    it("deletes only the registered destination nested beneath the legacy root", async () => {
      const parent = join(renHome, "worktrees", "acme", "widgets");
      const worktreePath = join(parent, "topic");
      const siblingPath = join(parent, "sibling");
      await createWorktreePrimitive({
        cwd: repoDir,
        renHome,
        worktreeSlug: "topic",
        worktreePath,
        source: { kind: "branch-off", branchName: "topic", baseBranch: "main" },
      });
      await createWorktreePrimitive({
        cwd: repoDir,
        renHome,
        worktreeSlug: "sibling",
        worktreePath: siblingPath,
        source: { kind: "branch-off", branchName: "sibling", baseBranch: "main" },
      });
      mkdirSync(join(worktreePath, "nested"));
      expect(
        await isRenOwnedWorktreeCwd(join(worktreePath, "nested"), { renHome }),
      ).toMatchObject({ allowed: true, worktreePath });
      await deleteRenWorktree({ cwd: repoDir, renHome, worktreePath, registryProven: true });
      expect(existsSync(worktreePath)).toBe(false);
      expect(readFileSync(join(siblingPath, "file.txt"), "utf8")).toBe("hello\n");
    });

    it("rejects a destination under a symlink into .git", async () => {
      const alias = join(tempDir, "git-alias");
      symlinkSync(join(repoDir, ".git"), alias, "dir");
      await expect(
        validateWorktreePath({ candidate: join(alias, "new", "worktree"), repoPath: repoDir }),
      ).rejects.toThrow("inside a .git directory");
      expect(existsSync(join(repoDir, ".git", "new"))).toBe(false);
    });

    it("uses an explicit worktreePath verbatim", async () => {
      const explicitPath = join(tempDir, "explicit-wt");

      const result = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "explicit-one",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/explicit" },
        renHome,
        worktreePath: explicitPath,
      });

      expect(result.worktreePath).toBe(explicitPath);
      expect(existsSync(join(explicitPath, "file.txt"))).toBe(true);
    });

    it("restore recreates at the recorded path", async () => {
      const created = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "restorable",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/restorable" },
        renHome,
        worktreePath: join(tempDir, "wt-sibling-one"),
      });
      await deleteRenWorktree({ cwd: repoDir, worktreePath: created.worktreePath, renHome });
      expect(existsSync(created.worktreePath)).toBe(false);

      const restored = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "restorable",
        source: { kind: "restore", branchName: "feature/restorable", baseRef: "main" },
        renHome,
        worktreePath: created.worktreePath,
      });

      expect(restored.worktreePath).toBe(created.worktreePath);
      expect(existsSync(join(restored.worktreePath, "file.txt"))).toBe(true);
    });

    it("does not treat a copied marker in a non-worktree directory as ownership", async () => {
      const created = await createWorktreePrimitive({
        cwd: repoDir,
        worktreeSlug: "marker-source",
        source: { kind: "branch-off", baseBranch: "main", branchName: "feature/marker" },
        renHome,
        worktreePath: join(tempDir, "wt-sibling-one"),
      });
      const metadata = await readRenWorktreeMetadata(created.worktreePath);
      expect(metadata).not.toBeNull();

      // A plain directory with a .git file pointing at a copied admin dir
      // that holds a ren/worktree.json. Git does not list it as a
      // worktree, so the copied marker must not prove ownership.
      const fakeDir = join(tempDir, "fake-worktree");
      const fakeAdmin = join(tempDir, "fake-admin");
      mkdirSync(join(fakeAdmin, "ren"), { recursive: true });
      mkdirSync(fakeDir, { recursive: true });
      writeFileSync(join(fakeAdmin, "ren", "worktree.json"), JSON.stringify(metadata));
      writeFileSync(join(fakeDir, ".git"), `gitdir: ${fakeAdmin}\n`);

      const ownership = await isRenOwnedWorktreeCwd(fakeDir, { renHome });
      expect(ownership.allowed).toBe(false);
      await expect(
        deleteRenWorktree({ cwd: repoDir, worktreePath: fakeDir, renHome }),
      ).rejects.toThrow("Refusing to delete non-ren worktree");
      expect(existsSync(fakeDir)).toBe(true);
    });
  });

  describe("ren-daemon worktree manager", () => {
    let tempDir: string;
    let repoDir: string;
    let renHome: string;

    beforeEach(() => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "worktree-manager-test-")));
      repoDir = join(tempDir, "test-repo");
      renHome = join(tempDir, "ren-home");

      mkdirSync(repoDir, { recursive: true });
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
      writeFileSync(join(repoDir, "file.txt"), "hello\n");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
        cwd: repoDir,
      });
    });

    afterEach(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    it("isolates worktree roots for repositories that share the same directory name", async () => {
      const repoA = join(tempDir, "team-a", "test-repo");
      const repoB = join(tempDir, "team-b", "test-repo");

      for (const repo of [repoA, repoB]) {
        mkdirSync(repo, { recursive: true });
        execFileSync("git", ["init", "-b", "main"], { cwd: repo });
        execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repo });
        execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
        writeFileSync(join(repo, "file.txt"), "hello\n");
        execFileSync("git", ["add", "."], { cwd: repo });
        execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
          cwd: repo,
        });
      }

      const fromRepoA = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoA,
        baseBranch: "main",
        worktreeSlug: "alpha",
        renHome,
      });
      const fromRepoB = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoB,
        baseBranch: "main",
        worktreeSlug: "alpha",
        renHome,
      });

      expect(dirname(fromRepoA.worktreePath)).not.toBe(dirname(fromRepoB.worktreePath));
      expect(fromRepoA.worktreePath.endsWith("alpha-1")).toBe(false);
      expect(fromRepoB.worktreePath.endsWith("alpha-1")).toBe(false);

      expect(listLinkedWorktrees(repoA)).toEqual([fromRepoA.worktreePath]);
      expect(listLinkedWorktrees(repoB)).toEqual([fromRepoB.worktreePath]);
    });

    it("creates and deletes ren worktrees under ~/.ren-daemon/worktrees/{hash}", async () => {
      const first = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "alpha",
        renHome,
      });
      const second = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "beta",
        renHome,
      });

      expect(listLinkedWorktrees(repoDir).sort()).toEqual([first.worktreePath, second.worktreePath].sort());

      await deleteRenWorktree({ cwd: repoDir, worktreePath: first.worktreePath, renHome });
      expect(existsSync(first.worktreePath)).toBe(false);

      expect(listLinkedWorktrees(repoDir)).toEqual([second.worktreePath]);
    });

    it("deletes a ren-daemon worktree even when given a subdirectory path", async () => {
      const created = await createLegacyWorktreeForTest({
        branchName: "main",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "alpha",
        renHome,
      });

      const nestedDir = join(created.worktreePath, "nested", "dir");
      mkdirSync(nestedDir, { recursive: true });

      await deleteRenWorktree({ cwd: repoDir, worktreePath: nestedDir, renHome });
      expect(existsSync(created.worktreePath)).toBe(false);
      expect(listLinkedWorktrees(repoDir)).toEqual([]);
    });

    it("runs teardown commands from ren.json before deleting a worktree", async () => {
      const renConfig = {
        worktree: {
          teardown: [
            'echo "source=$REN_DAEMON_SOURCE_CHECKOUT_PATH" > "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown.log"',
            'echo "root_alias=$REN_DAEMON_ROOT_PATH" >> "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown.log"',
            'echo "worktree=$REN_DAEMON_WORKTREE_PATH" >> "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown.log"',
            'echo "branch=$REN_DAEMON_BRANCH_NAME" >> "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown.log"',
            'echo "port=$REN_DAEMON_WORKTREE_PORT" >> "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown.log"',
          ],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add teardown commands"], {
        cwd: repoDir,
      });

      const created = await createLegacyWorktreeForTest({
        branchName: "teardown-branch",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "teardown-test",
        renHome,
      });
      const runtimeEnv = await resolveWorktreeRuntimeEnv({
        worktreePath: created.worktreePath,
        branchName: created.branchName,
      });

      await deleteRenWorktree({ cwd: repoDir, worktreePath: created.worktreePath, renHome });
      expect(existsSync(created.worktreePath)).toBe(false);

      const teardownLog = readFileSync(join(repoDir, "teardown.log"), "utf8");
      expect(teardownLog).toContain(`source=${repoDir}`);
      expect(teardownLog).toContain(`root_alias=${repoDir}`);
      expect(teardownLog).toContain(`worktree=${created.worktreePath}`);
      expect(teardownLog).toContain("branch=teardown-branch");
      expect(teardownLog).toContain(`port=${runtimeEnv.REN_DAEMON_WORKTREE_PORT}`);
    });

    it("runs string teardown scripts from ren.json as a single shell command", async () => {
      const renConfig = {
        worktree: {
          teardown:
            'cleanup_message="teardown string"\necho "$cleanup_message" > "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown.log"',
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add string teardown"], {
        cwd: repoDir,
      });

      const created = await createLegacyWorktreeForTest({
        branchName: "teardown-string-branch",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "teardown-string-test",
        renHome,
      });

      await deleteRenWorktree({ cwd: repoDir, worktreePath: created.worktreePath, renHome });

      expect(await getWorktreeTeardownCommands(repoDir)).toEqual([
        'cleanup_message="teardown string"\necho "$cleanup_message" > "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown.log"',
      ]);
      expect(readFileSync(join(repoDir, "teardown.log"), "utf8").trim()).toBe("teardown string");
    });

    it("omits REN_DAEMON_WORKTREE_PORT from teardown env when runtime metadata is missing", async () => {
      const renConfig = {
        worktree: {
          teardown: [
            'echo "port=${REN_DAEMON_WORKTREE_PORT-unset}" > "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown-port.log"',
          ],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync(
        "git",
        ["-c", "commit.gpgsign=false", "commit", "-m", "add teardown port logging"],
        { cwd: repoDir },
      );

      const created = await createLegacyWorktreeForTest({
        branchName: "teardown-port-missing-branch",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "teardown-port-missing-test",
        renHome,
      });

      await deleteRenWorktree({ cwd: repoDir, worktreePath: created.worktreePath, renHome });

      expect(readFileSync(join(repoDir, "teardown-port.log"), "utf8").trim()).toBe("port=unset");
      expect(existsSync(created.worktreePath)).toBe(false);
    });

    it("does not remove worktree when a teardown command fails", async () => {
      const renConfig = {
        worktree: {
          teardown: [
            'echo "started" > "$REN_DAEMON_SOURCE_CHECKOUT_PATH/teardown-start.log"',
            "echo boom 1>&2; exit 9",
          ],
        },
      };
      writeFileSync(join(repoDir, "ren.json"), JSON.stringify(renConfig));
      execFileSync("git", ["add", "ren.json"], { cwd: repoDir });
      execFileSync(
        "git",
        ["-c", "commit.gpgsign=false", "commit", "-m", "add failing teardown commands"],
        { cwd: repoDir },
      );

      const created = await createLegacyWorktreeForTest({
        branchName: "teardown-failure-branch",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "teardown-failure-test",
        renHome,
      });

      await expect(
        deleteRenWorktree({ cwd: repoDir, worktreePath: created.worktreePath, renHome }),
      ).rejects.toThrow("Worktree teardown command failed");

      expect(existsSync(created.worktreePath)).toBe(true);
      expect(existsSync(join(repoDir, "teardown-start.log"))).toBe(true);
    });
  });
});

describe.skipIf(isPlatform("win32"))("async worktree metadata", () => {
  it("serializes metadata mutations per worktree while another worktree progresses", async () => {
    const root = mkdtempSync(join(tmpdir(), "worktree-metadata-order-"));
    const first = join(root, "first");
    const second = join(root, "second");
    mkdirSync(join(first, ".git"), { recursive: true });
    mkdirSync(join(second, ".git"), { recursive: true });
    try {
      await writeRenWorktreeMetadata(first, { baseRefName: "main" });
      await writeRenWorktreeMetadata(second, { baseRefName: "release" });
      const order: string[] = [];
      const runtime = writeRenWorktreeRuntimeMetadata(first, { worktreePort: 4101 }).then(() =>
        order.push("first-runtime"),
      );
      const unrelated = writeRenWorktreeRuntimeMetadata(second, { worktreePort: 4102 }).then(() =>
        order.push("second-runtime"),
      );
      const naming = writeRenWorktreeFirstAgentBranchAutoNameMetadata(first, {
        placeholderBranchName: "topic",
      }).then(() => order.push("first-naming"));
      // A read issued while writes are pending observes their completed snapshot.
      const snapshot = readRenWorktreeMetadata(first);
      await Promise.all([runtime, unrelated, naming]);
      expect(order.indexOf("first-runtime")).toBeLessThan(order.indexOf("first-naming"));
      expect(await snapshot).toMatchObject({
        baseRefName: "main",
        runtime: { worktreePort: 4101 },
        firstAgentBranchAutoName: { status: "pending", placeholderBranchName: "topic" },
      });
      expect(await readRenWorktreeMetadata(second)).toMatchObject({
        baseRefName: "release",
        runtime: { worktreePort: 4102 },
      });
      const alias = join(root, "first-alias");
      symlinkSync(first, alias, "dir");
      await Promise.all([
        writeRenWorktreeRuntimeMetadata(first, { worktreePort: 4103 }),
        writeRenWorktreeFirstAgentBranchAutoNameMetadata(alias, {
          placeholderBranchName: "renamed",
        }),
      ]);
      expect(await readRenWorktreeMetadata(first)).toMatchObject({
        runtime: { worktreePort: 4103 },
        firstAgentBranchAutoName: { placeholderBranchName: "renamed" },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a queued metadata mutation cannot recreate an archived Git directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "worktree-metadata-archive-"));
    mkdirSync(join(root, ".git"));
    try {
      await writeRenWorktreeMetadata(root, { baseRefName: "main" });
      const pending = writeRenWorktreeRuntimeMetadata(root, { worktreePort: 4101 });
      // The mutation is queued in a microtask, so archive wins this ordering.
      rmSync(join(root, ".git"), { recursive: true });
      await expect(pending).rejects.toThrow("Not a git repository");
      expect(existsSync(join(root, ".git"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("recognizes a removed worktree under a symlinked ownership root", async () => {
    const root = mkdtempSync(join(tmpdir(), "worktree-ownership-alias-"));
    const actual = join(root, "actual");
    const alias = join(root, "worktrees");
    mkdirSync(actual);
    symlinkSync(actual, alias, "dir");
    try {
      const cwd = join(alias, "project", "removed");
      expect(
        await isRenOwnedWorktreeCwd(cwd, { worktreesRoot: alias, knownGitCommonDir: null }),
      ).toMatchObject({ allowed: true, worktreePath: cwd });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects oversized metadata and named pipes without reading them whole", async () => {
    const root = mkdtempSync(join(tmpdir(), "worktree-metadata-admission-"));
    mkdirSync(join(root, ".git", "ren"), { recursive: true });
    try {
      const path = await getRenWorktreeMetadataPath(root);
      writeFileSync(path, JSON.stringify({ version: 1, baseRefName: "x".repeat(64 * 1024) }));
      await expect(readRenWorktreeMetadata(root)).rejects.toThrow(
        "Invalid ren worktree metadata file",
      );
      rmSync(path);
      execFileSync("mkfifo", [path]);
      await expect(readRenWorktreeMetadata(root)).rejects.toThrow(
        "Invalid ren worktree metadata file",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
