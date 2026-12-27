import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import { execFileSync, execSync } from "child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  mkdirSync,
  statSync,
} from "fs";
import { join } from "path";
import { win32 } from "node:path";
import { tmpdir } from "os";
import pino from "pino";
import {
  __resetCheckoutShortstatCacheForTests,
  getCheckoutSnapshotFacts,
  getCurrentBranch,
  getCheckoutShortstat,
  getCheckoutStatus,
  getCheckoutWorktreeState,
  listBranchSuggestions,
  listCheckoutCommits,
  setCheckoutBaseBranch,
  parseWorktreeList,
  renameCurrentBranch,
  isRenWorktreePath,
  isDescendantPath,
} from "./checkout-git.js";
import { getCheckoutDiff } from "../server/test-utils/read-diff.js";
import { startGitCommandMetrics, stopGitCommandMetrics } from "./run-git-command.js";
import { resolveRepositoryDefaultBranch } from "./worktree-base-ref.js";
import {
  createWorktree as createWorktreePrimitive,
  type CreateWorktreeOptions,
  type WorktreeConfig,
} from "./worktree.js";

interface LegacyCreateWorktreeTestOptions {
  branchName: string;
  cwd: string;
  baseBranch: string;
  worktreeSlug: string;

  renHome?: string;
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
  });
}
import { getRenWorktreeMetadataPath, readRenWorktreeMetadata } from "./worktree-metadata.js";

let templateRepoRoot: string | null = null;
let templateRepoDir: string | null = null;
let templateRemoteDir: string | null = null;
let templateInitialHeadSha: string | null = null;

function getTemplateRepoDir(): string {
  if (templateRepoDir) return templateRepoDir;
  templateRepoRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "checkout-git-template-")));
  templateRepoDir = join(templateRepoRoot, "repo");
  mkdirSync(templateRepoDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: templateRepoDir });
  execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: templateRepoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: templateRepoDir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: templateRepoDir });
  execFileSync("git", ["config", "gc.auto", "0"], { cwd: templateRepoDir });
  execFileSync("git", ["config", "maintenance.auto", "false"], { cwd: templateRepoDir });
  writeFileSync(join(templateRepoDir, "file.txt"), "hello\n");
  execFileSync("git", ["add", "."], { cwd: templateRepoDir });
  execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
    cwd: templateRepoDir,
  });
  templateInitialHeadSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: templateRepoDir })
    .toString()
    .trim();
  return templateRepoDir;
}

function getTemplateRemoteDir(): string {
  if (templateRemoteDir) return templateRemoteDir;
  const repo = getTemplateRepoDir();
  templateRemoteDir = join(templateRepoRoot!, "remote.git");
  execFileSync("git", ["init", "--bare", "-b", "main", templateRemoteDir]);
  // Disable auto-maintenance before pushing so git receive-pack does not detach
  // and unlink objects/maintenance.lock concurrently with cpSync().
  execFileSync("git", ["--git-dir", templateRemoteDir, "config", "gc.auto", "0"]);
  execFileSync("git", ["--git-dir", templateRemoteDir, "config", "maintenance.auto", "false"]);
  execFileSync("git", ["push", templateRemoteDir, "refs/heads/main:refs/heads/main"], {
    cwd: repo,
  });
  return templateRemoteDir;
}

afterAll(() => {
  if (templateRepoRoot) {
    rmSync(templateRepoRoot, { recursive: true, force: true });
    templateRepoRoot = null;
    templateRepoDir = null;
    templateRemoteDir = null;
    templateInitialHeadSha = null;
  }
});

function initRepo(): { tempDir: string; repoDir: string } {
  const tempDir = realpathSync.native(mkdtempSync(join(tmpdir(), "checkout-git-test-")));
  const repoDir = join(tempDir, "repo");
  cpSync(getTemplateRepoDir(), repoDir, { recursive: true });
  return { tempDir, repoDir };
}

function setupRemoteTrackingMain(
  repoDir: string,
  tempDir: string,
  remoteName = "origin",
): { remoteDir: string; cloneUpstream: () => string } {
  const remoteDir = join(tempDir, "remote.git");
  const mainRefPath = join(repoDir, ".git", "refs", "heads", "main");
  const configPath = join(repoDir, ".git", "config");
  const currentMainSha = existsSync(mainRefPath) ? readFileSync(mainRefPath, "utf8").trim() : null;
  const currentConfig = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const canUseTemplate =
    currentMainSha !== null &&
    currentMainSha === templateInitialHeadSha &&
    !currentConfig.includes(`[remote "${remoteName}"]`) &&
    !currentConfig.includes('[branch "main"]');

  if (canUseTemplate) {
    cpSync(getTemplateRemoteDir(), remoteDir, { recursive: true });
    const remoteRefDir = join(repoDir, ".git", "refs", "remotes", remoteName);
    mkdirSync(remoteRefDir, { recursive: true });
    writeFileSync(join(remoteRefDir, "main"), `${currentMainSha}\n`);
    const escapedUrl = remoteDir.replaceAll("\\", "/");
    writeFileSync(
      configPath,
      `${currentConfig.trimEnd()}\n[remote "${remoteName}"]\n\turl = ${escapedUrl}\n\tfetch = +refs/heads/*:refs/remotes/${remoteName}/*\n[branch "main"]\n\tremote = ${remoteName}\n\tmerge = refs/heads/main\n`,
    );
  } else {
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", remoteName, remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", remoteName, "main"], { cwd: repoDir });
  }

  return {
    remoteDir,
    cloneUpstream() {
      const cloneDir = join(tempDir, "upstream-clone");
      execFileSync("git", ["clone", remoteDir, cloneDir]);
      execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: cloneDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: cloneDir });
      return cloneDir;
    },
  };
}

function commitFile(cwd: string, path: string, content: string, message: string): void {
  writeFileSync(join(cwd, path), content);
  execFileSync("git", ["add", path], { cwd });
  execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", message], { cwd });
}

describe("checkout git utilities", () => {
  let tempDir: string;
  let repoDir: string;
  let renHome: string;

  beforeEach(() => {
    const setup = initRepo();
    tempDir = setup.tempDir;
    repoDir = setup.repoDir;
    renHome = join(tempDir, "ren-home");
    __resetCheckoutShortstatCacheForTests();
  });

  afterEach(() => {
    __resetCheckoutShortstatCacheForTests();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("rejects changing the base of a local checkout without creating metadata", async () => {
    await expect(setCheckoutBaseBranch({ cwd: repoDir, baseRef: "main" })).rejects.toThrow();
    expect(existsSync(await getRenWorktreeMetadataPath(repoDir))).toBe(false);
  });

  it("changing a managed worktree base preserves its runtime and PR identity", async () => {
    const worktree = await createLegacyWorktreeForTest({
      cwd: repoDir,
      branchName: "feature/base",
      baseBranch: "main",
      worktreeSlug: "base",
      renHome,
      runSetup: false,
    });
    const original = await readRenWorktreeMetadata(worktree.worktreePath);
    execFileSync("git", ["branch", "release"], { cwd: repoDir });
    await setCheckoutBaseBranch({
      cwd: worktree.worktreePath,
      baseRef: "release",
      context: { renHome },
    });
    expect(await readRenWorktreeMetadata(worktree.worktreePath)).toEqual({
      ...original,
      baseRefName: "release",
      baseRef: "refs/heads/release",
    });
    expect(await getCheckoutSnapshotFacts(worktree.worktreePath, { renHome })).toMatchObject({
      storedBaseRef: "refs/heads/release",
    });
  });

  it("resolves bare base changes to the remote and preserves explicit local choices", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    const worktree = await createLegacyWorktreeForTest({
      cwd: repoDir,
      branchName: "feature/change-base",
      baseBranch: "refs/heads/main",
      worktreeSlug: "change-base",
      renHome,
      runSetup: false,
    });
    const context = { renHome };
    await expect(
      setCheckoutBaseBranch({ cwd: worktree.worktreePath, baseRef: "main", context }),
    ).resolves.toBe("refs/remotes/origin/main");
    expect(await readRenWorktreeMetadata(worktree.worktreePath)).toMatchObject({
      baseRef: "refs/remotes/origin/main",
    });
    await expect(
      setCheckoutBaseBranch({ cwd: worktree.worktreePath, baseRef: "refs/heads/main", context }),
    ).resolves.toBe("refs/heads/main");
    expect(await readRenWorktreeMetadata(worktree.worktreePath)).toMatchObject({
      baseRef: "refs/heads/main",
    });
  });

  it("lists exact local and all remote refs separately for the base picker", async () => {
    execFileSync("git", ["branch", "release"], { cwd: repoDir });
    execFileSync("git", ["update-ref", "refs/remotes/origin/release", "HEAD"], { cwd: repoDir });
    execFileSync("git", ["update-ref", "refs/remotes/upstream/release", "HEAD"], { cwd: repoDir });
    const suggestions = await listBranchSuggestions(repoDir, {
      refMode: "exact",
      query: "release",
    });
    expect(suggestions.map((entry) => entry.name).sort()).toEqual([
      "refs/heads/release",
      "refs/remotes/origin/release",
      "refs/remotes/upstream/release",
    ]);
    expect(suggestions.find((entry) => entry.name === "refs/heads/release")).toMatchObject({
      hasLocal: true,
      hasRemote: false,
    });
  });

  it("reports an ordinary directory as non-git without warning", async () => {
    const nonGitDir = join(tempDir, "not-git-status");
    mkdirSync(nonGitDir, { recursive: true });
    const records: unknown[] = [];
    const logger = pino(
      { level: "warn" },
      {
        write(line: string) {
          records.push(JSON.parse(line));
        },
      },
    );

    await expect(getCheckoutStatus(nonGitDir, { logger })).resolves.toEqual({ isGit: false });
    expect(records).toEqual([]);
  });

  it.runIf(
    process.platform !== "win32" &&
      existsSync("/dev/shm") &&
      statSync("/dev").dev !== statSync("/dev/shm").dev,
  )("does not warn for a non-git directory at a filesystem boundary", async () => {
    const nonGitDir = realpathSync.native(mkdtempSync("/dev/shm/checkout-git-boundary-test-"));
    const records: unknown[] = [];
    const logger = pino(
      { level: "warn" },
      {
        write(line: string) {
          records.push(JSON.parse(line));
        },
      },
    );
    try {
      await expect(getCheckoutStatus(nonGitDir, { logger })).resolves.toEqual({ isGit: false });
      expect(records).toEqual([]);
    } finally {
      rmSync(nonGitDir, { recursive: true, force: true });
    }
  });

  it("warns when git discovery fails unexpectedly", async () => {
    const missingDir = join(tempDir, "missing-git-cwd");
    const records: unknown[] = [];
    const logger = pino(
      { level: "warn" },
      {
        write(line: string) {
          records.push(JSON.parse(line));
        },
      },
    );

    await expect(getCheckoutStatus(missingDir, { logger })).resolves.toEqual({ isGit: false });
    expect(records).toEqual([
      expect.objectContaining({
        level: 40,
        cwd: missingDir,
        msg: "Git worktree discovery failed; treating directory as non-Git",
      }),
    ]);
  });

  it("returns null for getCurrentBranch in a repo with no commits", async () => {
    const emptyRepo = join(tempDir, "empty-repo");
    mkdirSync(emptyRepo, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: emptyRepo });

    const branch = await getCurrentBranch(emptyRepo);
    expect(branch).toBeNull();
  });

  it("returns untracked files in an uncommitted diff before the first commit", async () => {
    const unbornRepo = join(tempDir, "unborn-repo");
    mkdirSync(unbornRepo, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: unbornRepo });
    writeFileSync(join(unbornRepo, "greeting.txt"), "hello\n");

    const diff = await getCheckoutDiff(unbornRepo, {
      mode: "uncommitted",
    });

    expect(diff.structured).toEqual([
      {
        path: "greeting.txt",
        isNew: true,
        isDeleted: false,
        additions: 1,
        deletions: 0,
        hunks: [
          {
            oldStart: 0,
            oldCount: 0,
            newStart: 1,
            newCount: 1,
            lines: [
              { type: "header", content: "@@ -0,0 +1 @@" },
              { type: "add", content: "hello" },
            ],
          },
        ],
        status: "ok",
      },
    ]);
  });

  it("returns the branch being rebased when HEAD is detached during a rebase", async () => {
    execFileSync("git", ["checkout", "-b", "feature/rebase-test"], { cwd: repoDir });
    writeFileSync(join(repoDir, "file.txt"), "feature\n");
    execFileSync("git", ["add", "file.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature change"], {
      cwd: repoDir,
    });

    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    writeFileSync(join(repoDir, "file.txt"), "main\n");
    execFileSync("git", ["add", "file.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "main change"], {
      cwd: repoDir,
    });

    execFileSync("git", ["checkout", "feature/rebase-test"], { cwd: repoDir });
    expect(() =>
      execFileSync("git", ["rebase", "main"], { cwd: repoDir, stdio: "pipe" }),
    ).toThrow();

    const branch = await getCurrentBranch(repoDir);
    expect(branch).toBe("feature/rebase-test");
  });

  it("renames the checked out branch and returns concrete branch names", async () => {
    execSync("git checkout -b feature/old-name", { cwd: repoDir });

    const result = await renameCurrentBranch(repoDir, "feature/new-name");

    const currentBranch = execSync("git branch --show-current", { cwd: repoDir }).toString().trim();
    expect(currentBranch).toBe("feature/new-name");
    expect(result).toEqual({
      previousBranch: "feature/old-name",
      currentBranch: "feature/new-name",
    });
    expect(() =>
      execSync("git show-ref --verify refs/heads/feature/old-name", { cwd: repoDir }),
    ).toThrow();
    expect(
      execSync("git show-ref --verify refs/heads/feature/new-name", { cwd: repoDir })
        .toString()
        .trim(),
    ).toContain("refs/heads/feature/new-name");
  });

  it("fails when renaming the checked out branch to an existing branch", async () => {
    execSync("git branch feature/new-name", { cwd: repoDir });
    execSync("git checkout -b feature/old-name", { cwd: repoDir });

    await expect(renameCurrentBranch(repoDir, "feature/new-name")).rejects.toThrow();

    expect(execSync("git branch --show-current", { cwd: repoDir }).toString().trim()).toBe(
      "feature/old-name",
    );
    expect(
      execSync("git show-ref --verify refs/heads/feature/old-name", { cwd: repoDir })
        .toString()
        .trim(),
    ).toContain("refs/heads/feature/old-name");
    expect(
      execSync("git show-ref --verify refs/heads/feature/new-name", { cwd: repoDir })
        .toString()
        .trim(),
    ).toContain("refs/heads/feature/new-name");
  });

  it("handles status/diff/commit in a normal repo", async () => {
    writeFileSync(join(repoDir, "file.txt"), "updated\n");

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    expect(status.currentBranch).toBe("main");
    expect(status.isDirty).toBe(true);
    expect(status.hasRemote).toBe(false);

    const diff = await getCheckoutDiff(repoDir, { mode: "uncommitted" });
    expect(diff.diff).toContain("-hello");
    expect(diff.diff).toContain("+updated");

    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-am", "update file"], {
      cwd: repoDir,
    });

    const cleanStatus = await getCheckoutStatus(repoDir);
    expect(cleanStatus.isDirty).toBe(false);
    const message = execFileSync("git", ["log", "-1", "--pretty=%B"], { cwd: repoDir })
      .toString()
      .trim();
    expect(message).toBe("update file");
  });

  it("counts untracked files as dirty when the repository hides them from status", async () => {
    execFileSync("git", ["config", "status.showUntrackedFiles", "no"], { cwd: repoDir });
    writeFileSync(join(repoDir, "new-file.txt"), "not yet added\n");
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: repoDir }).toString()).toBe("");

    expect((await getCheckoutStatus(repoDir)).isDirty).toBe(true);
    expect((await getCheckoutWorktreeState(repoDir, {})).isDirty).toBe(true);
  });

  it("includes both paths for a staged rename in structured diffs", async () => {
    execFileSync("git", ["mv", "file.txt", "renamed.txt"], { cwd: repoDir });

    const diff = await getCheckoutDiff(repoDir, {
      mode: "uncommitted",
    });

    expect(diff.structured).toContainEqual(
      expect.objectContaining({
        path: "renamed.txt",
        oldPath: "file.txt",
        additions: 0,
        deletions: 0,
        hunks: [],
      }),
    );
  });

  it.each([
    { mode: "uncommitted", oldPath: "to-rename.txt", path: "renamed.txt" },
    { mode: "base", oldPath: "to-rename.txt", path: "renamed.txt" },
    { mode: "uncommitted", oldPath: "old [file].txt", path: "new [file].txt" },
  ] as const)(
    "shows only the edited line of a rename ($mode, $path)",
    async ({ mode, oldPath, path }) => {
      const original = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
      commitFile(repoDir, oldPath, original.join("\n") + "\n", "file to rename");
      if (mode === "base") {
        execFileSync("git", ["checkout", "-b", "feature/rename"], { cwd: repoDir });
      }
      execFileSync("git", ["mv", oldPath, path], { cwd: repoDir });
      const edited = [...original];
      edited[5] = "edited line 6";
      writeFileSync(join(repoDir, path), edited.join("\n") + "\n");
      execFileSync("git", ["add", path], { cwd: repoDir });

      expect(
        execFileSync("git", ["diff", "--name-status", "HEAD"], { cwd: repoDir }).toString(),
      ).toMatch(/R\d+\t/);
      if (mode === "base") {
        execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "rename and edit"], {
          cwd: repoDir,
        });
      }

      const diff = await getCheckoutDiff(repoDir, {
        mode,
        ...(mode === "base" ? { baseRef: "main" } : {}),
      });

      expect(diff.structured).toEqual([
        expect.objectContaining({
          path,
          oldPath,
          isNew: false,
          isDeleted: false,
          additions: 1,
          deletions: 1,
          status: "ok",
        }),
      ]);
      expect(diff.structured).toMatchObject([{ path, oldPath }]);
      expect(diff.diff).toContain("-line 6\n+edited line 6");
      expect(diff.diff).not.toContain("new file mode");
    },
  );

  it("reads Git config once via config --list --show-origin -z when collecting facts for an origin-tracking branch", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);

    startGitCommandMetrics();
    const facts = await getCheckoutSnapshotFacts(repoDir, { renHome });
    const metrics = stopGitCommandMetrics();
    const configCommands = metrics.commands.filter((command) => command.args[0] === "config");

    expect(facts.isGit).toBe(true);
    expect(configCommands.map((command) => command.args)).toEqual([
      ["config", "--list", "--show-origin", "-z"],
    ]);
  });

  it("reads a non-origin branch remote without replacing it with the origin URL in one config listing", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["remote", "set-url", "origin", "git@github.com:upstream/repo.git"], {
      cwd: repoDir,
    });
    execFileSync("git", ["remote", "add", "fork", "git@github.com:contributor/repo.git"], {
      cwd: repoDir,
    });
    execFileSync("git", ["config", "branch.main.remote", "fork"], { cwd: repoDir });
    execFileSync("git", ["config", "branch.main.merge", "refs/heads/main"], { cwd: repoDir });

    startGitCommandMetrics();
    const facts = await getCheckoutSnapshotFacts(repoDir, { renHome });
    const metrics = stopGitCommandMetrics();
    const configCommands = metrics.commands.filter((command) => command.args[0] === "config");

    expect(facts.isGit).toBe(true);
    if (!facts.isGit) return;
    expect(facts.remoteUrl).toBe("git@github.com:upstream/repo.git");
    expect(facts.branchRemoteName).toBe("fork");
    expect(configCommands.map((command) => command.args)).toEqual([
      ["config", "--list", "--show-origin", "-z"],
    ]);
  });

  it("reuses checkout snapshot facts across status and shortstat reads", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature/facts"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature");
    writeFileSync(join(repoDir, "feature.txt"), "feature\nchanged\n");

    const facts = await getCheckoutSnapshotFacts(repoDir, { renHome });
    const status = await getCheckoutStatus(repoDir, { renHome, facts });
    const shortstat = await getCheckoutShortstat(repoDir, { renHome, facts }, { force: true });

    __resetCheckoutShortstatCacheForTests();
    startGitCommandMetrics();
    const statusWithFacts = await getCheckoutStatus(repoDir, { renHome, facts });
    const shortstatWithFacts = await getCheckoutShortstat(
      repoDir,
      { renHome, facts },
      { force: true },
    );
    const metrics = stopGitCommandMetrics();
    const commands = metrics.commands.map((command) => command.args.join(" "));

    expect(statusWithFacts).toEqual(status);
    expect(shortstatWithFacts).toEqual(shortstat);
    expect(commands).not.toContain("rev-parse --show-toplevel");
    expect(commands).not.toContain("rev-parse --abbrev-ref HEAD");
  });

  it("hides whitespace-only changes when requested", async () => {
    writeFileSync(join(repoDir, "file.txt"), "hello  \n");

    const visibleDiff = await getCheckoutDiff(repoDir, { mode: "uncommitted" });
    expect(visibleDiff.diff).toContain("file.txt");

    const hiddenDiff = await getCheckoutDiff(repoDir, {
      mode: "uncommitted",
      ignoreWhitespace: true,
    });
    expect(hiddenDiff.structured).toMatchObject([
      { path: "file.txt", additions: 0, deletions: 0, hunks: [] },
    ]);
  });

  it("preserves no-prefix structured paths that start with a or b", async () => {
    mkdirSync(join(repoDir, "a"));
    mkdirSync(join(repoDir, "b"));
    commitFile(repoDir, "a/example.ts", "const value = 1;\n", "add a-prefixed path");
    commitFile(repoDir, "b/other.ts", "const value = 1;\n", "add b-prefixed path");
    commitFile(repoDir, "file with space.ts", "const value = 1;\n", "add path with space");
    execFileSync("git", ["config", "diff.noprefix", "true"], { cwd: repoDir });

    writeFileSync(join(repoDir, "a/example.ts"), "const value = 2;\n");
    writeFileSync(join(repoDir, "b/other.ts"), "const value = 2;\n");
    writeFileSync(join(repoDir, "file with space.ts"), "const value = 2;\n");

    const diff = await getCheckoutDiff(repoDir, { mode: "uncommitted" });

    expect(diff.structured?.map((file) => [file.path, file.hunks.length])).toEqual([
      ["a/example.ts", 1],
      ["b/other.ts", 1],
      ["file with space.ts", 1],
    ]);
  });

  it("returns checkout root metadata for normal repos", async () => {
    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.currentBranch).toBe("main");
    expect(realpathSync.native(status.repoRoot)).toBe(realpathSync.native(repoDir));
    expect(status.isRenOwnedWorktree).toBe(false);
    expect(status.mainRepoRoot ?? null).toBeNull();
  });

  it("exposes hasRemote when origin is configured", async () => {
    const withoutRemote = await getCheckoutStatus(repoDir);
    expect(withoutRemote).toMatchObject({
      isGit: true,
      hasRemote: false,
      upstreamState: "none",
    });

    const remoteDir = join(tempDir, "remote.git");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);
    expect(status).toMatchObject({
      isGit: true,
      hasRemote: true,
      upstreamState: "none",
    });
  });

  it("reports ahead/behind relative to origin on the base branch", async () => {
    const remoteDir = join(tempDir, "remote.git");
    const cloneDir = join(tempDir, "clone");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });

    execFileSync("git", ["clone", remoteDir, cloneDir]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: cloneDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: cloneDir });
    writeFileSync(join(cloneDir, "file.txt"), "remote\n");
    execFileSync("git", ["add", "file.txt"], { cwd: cloneDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "remote update"], {
      cwd: cloneDir,
    });
    execFileSync("git", ["push"], { cwd: cloneDir });

    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
    const behindStatus = await getCheckoutStatus(repoDir);
    expect(behindStatus.isGit).toBe(true);
    if (!behindStatus.isGit) {
      return;
    }
    expect(behindStatus.aheadOfOrigin).toBe(0);
    expect(behindStatus.behindOfOrigin).toBe(1);

    commitFile(repoDir, "local-1.txt", "local 1\n", "local update 1");
    commitFile(repoDir, "local-2.txt", "local 2\n", "local update 2");
    commitFile(repoDir, "local-3.txt", "local 3\n", "local update 3");
    commitFile(cloneDir, "remote-2.txt", "remote 2\n", "remote update 2");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    startGitCommandMetrics();
    const facts = await getCheckoutSnapshotFacts(repoDir);
    const divergedStatus = await getCheckoutStatus(repoDir, { facts });
    const metrics = stopGitCommandMetrics();
    const upstreamCountCommands = metrics.commands.filter(
      (command) =>
        command.args[0] === "for-each-ref" && command.args.join(" ").includes("%(upstream:track"),
    );

    expect(divergedStatus.isGit).toBe(true);
    if (!divergedStatus.isGit) {
      return;
    }
    expect(divergedStatus.upstreamRef).toBe("refs/remotes/origin/main");
    expect(divergedStatus.aheadOfOrigin).toBe(3);
    expect(divergedStatus.behindOfOrigin).toBe(2);
    expect(upstreamCountCommands).toHaveLength(1);
    expect(metrics.commands.filter((command) => command.args[0] === "for-each-ref")).toHaveLength(
      1,
    );
  });

  it("reports the fork remote, not origin, when the branch tracks a second remote", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    const forkDir = join(tempDir, "fork.git");
    execFileSync("git", ["init", "--bare", "-b", "main", forkDir]);
    execFileSync("git", ["remote", "add", "upstream", forkDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "upstream", "main"], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.upstreamRef).toBe("refs/remotes/upstream/main");
    expect(status.upstreamState).toBe("tracked");
  });

  it("reports the upstream branch name when it differs from the local branch name", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature commit");
    execFileSync("git", ["push", "-u", "origin", "HEAD:other-name"], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.upstreamRef).toBe("refs/remotes/origin/other-name");
    expect(status).toMatchObject({ pullRemote: "origin", pushRemote: "origin" });
  });

  it("reports the upstream when the repo's only remote is not origin", async () => {
    const forkDir = join(tempDir, "fork.git");
    execFileSync("git", ["init", "--bare", "-b", "main", forkDir]);
    execFileSync("git", ["remote", "add", "upstream", forkDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "upstream", "main"], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.upstreamRef).toBe("refs/remotes/upstream/main");
    expect(status.aheadOfOrigin).toBe(0);
    expect(status.hasRemote).toBe(false);
    expect(status.upstreamState).toBe("tracked");
  });

  it("reports origin as the first push remote for a never-pushed branch", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature commit");

    const status = await getCheckoutStatus(repoDir);

    expect(status).toMatchObject({
      upstreamState: "none",
      pullRemote: null,
      pushRemote: "origin",
      firstPushRemote: "origin",
    });
  });

  // Apps that predate pushRemote offer a regular checkout's first push from firstPushRemote.
  it("reports origin as the first push remote when a push refspec names the branch on origin", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    execFileSync("git", ["config", "branch.feature.pushRemote", "origin"], { cwd: repoDir });
    execFileSync("git", ["config", "remote.origin.push", "HEAD:refs/heads/published"], {
      cwd: repoDir,
    });
    commitFile(repoDir, "feature.txt", "feature\n", "feature commit");

    const status = await getCheckoutStatus(repoDir);

    expect(status).toMatchObject({
      upstreamState: "none",
      pushRemote: "origin",
      firstPushRemote: "origin",
    });
  });

  // With a tag of the same name, git spells the current branch "heads/release". Its settings and
  // its ref are still stored under "release".
  describe("a branch that shares its name with a tag", () => {
    it("does not report a branch whose remote copy was deleted as never pushed", async () => {
      setupRemoteTrackingMain(repoDir, tempDir);
      execFileSync("git", ["checkout", "-b", "release"], { cwd: repoDir });
      commitFile(repoDir, "release.txt", "release\n", "release commit");
      execFileSync("git", ["push", "-u", "origin", "release"], { cwd: repoDir });
      execFileSync("git", ["tag", "release"], { cwd: repoDir });
      execFileSync("git", ["push", "origin", "--delete", "refs/heads/release"], { cwd: repoDir });
      execFileSync("git", ["fetch", "--prune", "origin"], { cwd: repoDir });

      const status = await getCheckoutStatus(repoDir);

      expect(status).toMatchObject({ upstreamState: "gone", aheadOfOrigin: null });
    });
  });

  // Push's first push targets origin, so without origin a never-pushed branch has nowhere to go.
  it("reports a never-pushed branch when origin is missing", async () => {
    const forkDir = join(tempDir, "fork.git");
    execFileSync("git", ["init", "--bare", "-b", "main", forkDir]);
    execFileSync("git", ["remote", "add", "upstream", forkDir], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "local-only"], { cwd: repoDir });
    commitFile(repoDir, "local-only.txt", "local\n", "local commit");

    const status = await getCheckoutStatus(repoDir);

    expect(status).toMatchObject({
      isGit: true,
      upstreamState: "none",
      hasRemote: false,
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
    });
  });

  // A checkout does not need a remote named origin. Pull and Push follow the branch's upstream.
  describe("a checkout whose only remote is not origin", () => {
    it("compares a feature branch against the remote default when no local default exists", async () => {
      setupRemoteTrackingMain(repoDir, tempDir, "doras-mono");
      execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
      execFileSync("git", ["branch", "-D", "main"], { cwd: repoDir });
      commitFile(repoDir, "feature.txt", "feature\n", "feature");

      expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
        baseRef: "main",
        aheadBehind: { ahead: 1, behind: 0 },
      });
      expect((await getCheckoutDiff(repoDir, { mode: "base" })).diff).toContain("feature.txt");
    });
  });

  // A legal local branch named "origin/main" shadows the short form "origin/main" in git's
  // ref resolution. The counts and the reported ref have to describe the same commit.
  it("is not fooled by a local branch named like the remote-tracking ref", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    commitFile(repoDir, "shadow.txt", "shadow\n", "shadow commit");
    // Pointed at HEAD, so comparing against the shadow reports 0 ahead while the real
    // remote-tracking ref reports 1.
    execFileSync("git", ["branch", "origin/main", "main"], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.upstreamRef).toBe("refs/remotes/origin/main");
    expect(status.aheadOfOrigin).toBe(1);
    expect(status.behindOfOrigin).toBe(0);
  });

  it("reports no upstream ref for a branch that was never pushed", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "local-only"], { cwd: repoDir });
    commitFile(repoDir, "local-only.txt", "local\n", "local commit");

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.upstreamRef).toBeNull();
    expect(status.aheadOfOrigin).toBeNull();
    expect(status.upstreamState).toBe("none");
    expect(status.aheadBehind).toEqual({ ahead: 1, behind: 0 });
  });

  it("reports a PR worktree as not ahead when its branch is pushed to the configured PR remote", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    const prRemoteDir = join(tempDir, "pr-remote.git");
    execFileSync("git", ["init", "--bare", "-b", "main", prRemoteDir]);
    execFileSync("git", ["checkout", "-b", "aaronzhongg/open-button-targets-active-file"], {
      cwd: repoDir,
    });
    commitFile(repoDir, "feature.txt", "feature\n", "feature commit");
    execFileSync("git", ["remote", "add", "ren-pr-1285", prRemoteDir], { cwd: repoDir });
    execFileSync(
      "git",
      ["push", "ren-pr-1285", "HEAD:refs/heads/open-button-targets-active-file"],
      { cwd: repoDir },
    );
    execFileSync(
      "git",
      ["config", "branch.aaronzhongg/open-button-targets-active-file.remote", "ren-pr-1285"],
      {
        cwd: repoDir,
      },
    );
    execFileSync(
      "git",
      [
        "config",
        "branch.aaronzhongg/open-button-targets-active-file.merge",
        "refs/heads/open-button-targets-active-file",
      ],
      { cwd: repoDir },
    );

    const status = await getCheckoutStatus(repoDir);

    expect(status).toMatchObject({
      isGit: true,
      currentBranch: "aaronzhongg/open-button-targets-active-file",
      aheadOfOrigin: 0,
    });
  });

  it("reports a PR worktree as behind when its configured PR remote has newer commits", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    const prRemoteDir = join(tempDir, "pr-remote.git");
    const prCloneDir = join(tempDir, "pr-clone");
    execFileSync("git", ["init", "--bare", "-b", "main", prRemoteDir]);
    execFileSync("git", ["checkout", "-b", "aaronzhongg/open-button-targets-active-file"], {
      cwd: repoDir,
    });
    commitFile(repoDir, "feature.txt", "feature\n", "feature commit");
    execFileSync("git", ["remote", "add", "ren-pr-1285", prRemoteDir], { cwd: repoDir });
    execFileSync(
      "git",
      ["push", "ren-pr-1285", "HEAD:refs/heads/open-button-targets-active-file"],
      { cwd: repoDir },
    );
    execFileSync(
      "git",
      ["config", "branch.aaronzhongg/open-button-targets-active-file.remote", "ren-pr-1285"],
      { cwd: repoDir },
    );
    execFileSync(
      "git",
      [
        "config",
        "branch.aaronzhongg/open-button-targets-active-file.merge",
        "refs/heads/open-button-targets-active-file",
      ],
      { cwd: repoDir },
    );
    execFileSync("git", ["clone", prRemoteDir, prCloneDir]);
    execFileSync("git", ["checkout", "open-button-targets-active-file"], { cwd: prCloneDir });
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: prCloneDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: prCloneDir });
    commitFile(prCloneDir, "remote.txt", "remote\n", "remote update");
    execFileSync("git", ["push"], { cwd: prCloneDir });
    execFileSync("git", ["fetch", "ren-pr-1285"], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);

    expect(status).toMatchObject({
      isGit: true,
      currentBranch: "aaronzhongg/open-button-targets-active-file",
      behindOfOrigin: 1,
    });
  });

  it("does not report the full branch history as ahead when the current branch remote is gone", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature commit");
    execFileSync("git", ["push", "-u", "origin", "feature"], { cwd: repoDir });
    execFileSync("git", ["push", "origin", "--delete", "feature"], { cwd: repoDir });
    execFileSync("git", ["fetch", "--prune", "origin"], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.aheadOfOrigin).toBeNull();
    expect(status.behindOfOrigin).toBeNull();
    expect(status.upstreamRef).toBeNull();
    expect(status.upstreamState).toBe("gone");
  });

  it("does not report a published branch as never pushed when the clone fetches only main", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    // What `git clone --single-branch` and `--depth` leave behind: no tracking ref for other branches.
    execFileSync(
      "git",
      ["config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main"],
      { cwd: repoDir },
    );
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature commit");
    execFileSync("git", ["push", "-u", "origin", "feature"], { cwd: repoDir });
    execFileSync("git", ["push", "origin", "--delete", "feature"], { cwd: repoDir });
    execFileSync("git", ["fetch", "--prune", "origin"], { cwd: repoDir });

    const status = await getCheckoutStatus(repoDir);

    expect(status).toMatchObject({
      isGit: true,
      aheadBehind: { ahead: 1, behind: 0 },
      upstreamRef: null,
      aheadOfOrigin: null,
      upstreamState: "unknown",
    });
  });

  it("does not report full history as unpushed for fresh no-track ren worktrees", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    commitFile(repoDir, "second.txt", "second\n", "second commit");
    execFileSync("git", ["push"], { cwd: repoDir });

    const worktree = await createLegacyWorktreeForTest({
      branchName: "fresh-feature",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "fresh-feature",
      renHome,
    });

    const status = await getCheckoutStatus(worktree.worktreePath, { renHome });
    expect(status).toMatchObject({
      isGit: true,
      isRenOwnedWorktree: true,
      baseRef: "main",
      aheadBehind: { ahead: 0, behind: 0 },
      aheadOfOrigin: null,
    });
  });

  it("does not report local-only no-track worktree commits as ahead of origin", async () => {
    // This case needs a remote base ref, not a second clone or extra base history.
    execFileSync("git", ["remote", "add", "origin", repoDir], { cwd: repoDir });
    execFileSync("git", ["fetch", "origin", "main:refs/remotes/origin/main"], { cwd: repoDir });

    const worktree = await createLegacyWorktreeForTest({
      branchName: "fresh-feature",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "fresh-feature",
      renHome,
    });
    commitFile(worktree.worktreePath, "feature.txt", "feature\n", "feature commit");

    const status = await getCheckoutStatus(worktree.worktreePath, { renHome });
    expect(status).toMatchObject({
      isGit: true,
      hasRemote: true,
      isRenOwnedWorktree: true,
      baseRef: "main",
      aheadBehind: { ahead: 1, behind: 0 },
      aheadOfOrigin: null,
    });
  });

  it("does not report incoming additions when the base branch is behind its remote", async () => {
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    commitFile(cloneDir, "file.txt", "remote one\nremote two\n", "remote update");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toBeNull();
  });

  it("does not report incoming deletions when the base branch is behind its remote", async () => {
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    commitFile(cloneDir, "file.txt", "", "remote deletion");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toBeNull();
  });

  it("reports outgoing changes when the base branch is ahead of its remote", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    commitFile(repoDir, "file.txt", "local one\nlocal two\n", "local update");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 2, deletions: 1 });
  });

  it("uses the merge-base for shortstat when the base branch diverged from its remote", async () => {
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    commitFile(cloneDir, "file.txt", "remote one\nremote two\n", "remote update");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
    commitFile(repoDir, "local.txt", "local\n", "local update");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("keeps base branch divergence pointed at local work when the remote has more commits", async () => {
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    commitFile(cloneDir, "remote-one.txt", "remote one\n", "remote update one");
    commitFile(cloneDir, "remote-two.txt", "remote two\n", "remote update two");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
    commitFile(repoDir, "local.txt", "local\n", "local update");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("reports only working tree changes when the base branch is behind", async () => {
    commitFile(repoDir, "tracked.txt", "tracked base\n", "add tracked file");
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    commitFile(cloneDir, "incoming.txt", "incoming\n", "remote incoming");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
    writeFileSync(join(repoDir, "tracked.txt"), "local one\nlocal two\n");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 2, deletions: 1 });
  });

  it("keeps feature shortstat scoped to feature changes when the base remote is ahead", async () => {
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature update");
    execFileSync("git", ["checkout", "main"], { cwd: cloneDir });
    commitFile(cloneDir, "base.txt", "base\n", "base update");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("does not report incoming base changes when a feature branch has no local work beyond merge-base", async () => {
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: cloneDir });
    commitFile(cloneDir, "incoming.txt", "incoming\n", "remote incoming");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toBeNull();
  });

  it("reports feature shortstat ahead of the comparison merge-base", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature update");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("includes untracked file lines in shortstat additions", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "committed.txt", "one\n", "add committed");
    writeFileSync(join(repoDir, "untracked.txt"), "line1\nline2\nline3\n");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 4, deletions: 0 });
  });

  it("reports untracked-only additions when no tracked changes exist", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    writeFileSync(join(repoDir, "newfile.txt"), "a\nb\n");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 2, deletions: 0 });
  });

  it("counts empty untracked files as 0 additions", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "committed.txt", "one\n", "add committed");
    writeFileSync(join(repoDir, "empty.txt"), "");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("uses the merge-base for shortstat when a feature branch diverged from its tracked remote", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "feature"], { cwd: repoDir });
    const featureCloneDir = join(tempDir, "feature-clone");
    execFileSync("git", ["clone", join(tempDir, "remote.git"), featureCloneDir]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: featureCloneDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: featureCloneDir });
    execFileSync("git", ["checkout", "feature"], { cwd: featureCloneDir });
    commitFile(featureCloneDir, "remote-feature.txt", "remote feature\n", "remote feature update");
    execFileSync("git", ["push"], { cwd: featureCloneDir });
    commitFile(repoDir, "local-feature.txt", "local feature\n", "local feature update");
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("uses the remote-only base branch as the feature shortstat comparison", async () => {
    const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir);
    const cloneDir = cloneUpstream();
    execFileSync("git", ["remote", "set-head", "origin", "main"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature update");
    execFileSync("git", ["branch", "-D", "main"], { cwd: repoDir });
    commitFile(cloneDir, "base.txt", "base\n", "base update");
    execFileSync("git", ["push"], { cwd: cloneDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("returns no shortstat for a clean base branch that is up to date with its remote", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toBeNull();
  });

  it("reports working tree changes when the base branch has no ahead commits", async () => {
    setupRemoteTrackingMain(repoDir, tempDir);
    writeFileSync(join(repoDir, "file.txt"), "local one\nlocal two\n");

    const shortstat = await getCheckoutShortstat(repoDir);

    expect(shortstat).toEqual({ additions: 2, deletions: 1 });
  });

  it("uses the freshest comparison base for status and shortstat when local main is stale", async () => {
    const remoteDir = join(tempDir, "remote.git");
    const cloneDir = join(tempDir, "clone");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });

    execFileSync("git", ["clone", remoteDir, cloneDir]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: cloneDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: cloneDir });
    writeFileSync(join(cloneDir, "upstream.txt"), "upstream 1\nupstream 2\n");
    execFileSync("git", ["add", "upstream.txt"], { cwd: cloneDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "remote update"], {
      cwd: cloneDir,
    });
    execFileSync("git", ["push"], { cwd: cloneDir });

    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feature", "origin/main"], { cwd: repoDir });
    writeFileSync(join(repoDir, "feature.txt"), "feature\n");
    execFileSync("git", ["add", "feature.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature update"], {
      cwd: repoDir,
    });

    const status = await getCheckoutStatus(repoDir);
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(status.baseRef).toBe("main");
    expect(status.aheadBehind).toEqual({ ahead: 1, behind: 0 });

    const shortstat = await getCheckoutShortstat(repoDir);
    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("does not count origin base commits as feature changes when local main is stale", async () => {
    const remoteDir = join(tempDir, "remote.git");
    const otherClone = join(tempDir, "other-clone");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });

    execFileSync("git", ["clone", remoteDir, otherClone]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: otherClone });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: otherClone });
    writeFileSync(join(otherClone, "already-on-origin.txt"), "origin\n");
    execFileSync("git", ["add", "already-on-origin.txt"], { cwd: otherClone });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "origin base commit"], {
      cwd: otherClone,
    });
    execFileSync("git", ["push"], { cwd: otherClone });

    writeFileSync(join(repoDir, "local-only-base.txt"), "local\n");
    execFileSync("git", ["add", "local-only-base.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "local base drift"], {
      cwd: repoDir,
    });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feature", "origin/main"], { cwd: repoDir });

    const shortstat = await getCheckoutShortstat(repoDir);
    expect(shortstat).toBeNull();

    const diff = await getCheckoutDiff(repoDir, { mode: "base" });
    expect(diff.structured).toEqual([]);
  });

  it.each([
    { contents: "hello\n", expectedFiles: [], patch: "" },
    {
      contents: "restored\n",
      expectedFiles: [
        { path: "file.txt", isNew: false, isDeleted: false, additions: 1, deletions: 1 },
      ],
      patch: "-hello\n+restored\n",
    },
  ])(
    "compares restored untracked base files against disk: $contents",
    async ({ contents, expectedFiles, patch }) => {
      execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
      execFileSync("git", ["rm", "file.txt"], { cwd: repoDir });
      execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "delete"], {
        cwd: repoDir,
      });
      writeFileSync(join(repoDir, "file.txt"), contents);
      const indexPath = execFileSync("git", ["rev-parse", "--git-path", "index"], {
        cwd: repoDir,
        encoding: "utf8",
      }).trim();
      const beforeIndex = readFileSync(join(repoDir, indexPath));
      const beforeStatus = execFileSync("git", ["status", "--porcelain=v1", "-z"], {
        cwd: repoDir,
      });
      const result = await getCheckoutDiff(repoDir, {
        mode: "all",
        baseRef: "main",
      });
      expect(
        result.structured?.map(({ path, isNew, isDeleted, additions, deletions }) => ({
          path,
          isNew,
          isDeleted,
          additions,
          deletions,
        })),
      ).toEqual(expectedFiles);
      expect(result.diff).toContain(patch);
      expect(result.diff.length === 0).toBe(expectedFiles.length === 0);
      expect(readFileSync(join(repoDir, indexPath))).toEqual(beforeIndex);
      expect(execFileSync("git", ["status", "--porcelain=v1", "-z"], { cwd: repoDir })).toEqual(
        beforeStatus,
      );
      expect(readFileSync(join(repoDir, "file.txt"), "utf8")).toBe(contents);
      expect(
        (await getCheckoutDiff(repoDir, { mode: "base", baseRef: "main" })).structured,
      ).toMatchObject([{ path: "file.txt", isDeleted: true }]);
      expect((await getCheckoutDiff(repoDir, { mode: "uncommitted" })).structured).toMatchObject([
        { path: "file.txt", isNew: true },
      ]);
    },
  );

  it("compares all changes as one net patch including untracked files", async () => {
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    writeFileSync(join(repoDir, "file.txt"), "committed\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature"], {
      cwd: repoDir,
    });
    writeFileSync(join(repoDir, "file.txt"), "working\n");
    writeFileSync(join(repoDir, "new.txt"), "untracked\n");
    const compare = { mode: "all", baseRef: "main" } as const;
    const before = await getCheckoutDiff(repoDir, compare);
    expect(before.structured?.map((file) => file.path)).toEqual(["file.txt", "new.txt"]);
    expect(before.diff).toContain("-hello\n+working\n");
    expect(before.diff).not.toContain("committed");
    expect(before.diff).toContain("+untracked");
    const committed = await getCheckoutDiff(repoDir, { ...compare, mode: "base" });
    expect(committed.diff).toContain("-hello\n+committed\n");
    const uncommitted = await getCheckoutDiff(repoDir, { ...compare, mode: "uncommitted" });
    expect(uncommitted.diff).toContain("-committed\n+working\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "working"], {
      cwd: repoDir,
    });
    expect((await getCheckoutDiff(repoDir, compare)).diff).toBe(before.diff);
    writeFileSync(join(repoDir, "file.txt"), "hello\n");
    expect((await getCheckoutDiff(repoDir, compare)).structured?.map((file) => file.path)).toEqual([
      "new.txt",
    ]);
  });

  it("falls back to the local base branch when origin is absent", async () => {
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    writeFileSync(join(repoDir, "local-feature.txt"), "feature\n");
    execFileSync("git", ["add", "local-feature.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "local feature"], {
      cwd: repoDir,
    });

    const shortstat = await getCheckoutShortstat(repoDir);
    expect(shortstat).toEqual({ additions: 1, deletions: 0 });

    const diff = await getCheckoutDiff(repoDir, { mode: "base", baseRef: "main" });
    expect(diff.diff).toContain("local-feature.txt");
  });

  it("keeps an explicit origin base ref instead of stripping it to a stale local branch", async () => {
    const remoteDir = join(tempDir, "remote.git");
    const otherClone = join(tempDir, "other-clone");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });

    execFileSync("git", ["clone", remoteDir, otherClone]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: otherClone });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: otherClone });
    writeFileSync(join(otherClone, "origin-base.txt"), "origin\n");
    execFileSync("git", ["add", "origin-base.txt"], { cwd: otherClone });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "origin base"], {
      cwd: otherClone,
    });
    execFileSync("git", ["push"], { cwd: otherClone });

    writeFileSync(join(repoDir, "local-drift.txt"), "local\n");
    execFileSync("git", ["add", "local-drift.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "local drift"], {
      cwd: repoDir,
    });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feature", "origin/main"], { cwd: repoDir });

    const diff = await getCheckoutDiff(repoDir, { mode: "base", baseRef: "origin/main" });
    expect(diff.diff).toBe("");
  });

  it("shows feature commits when the local and origin base branches are up to date", async () => {
    const remoteDir = join(tempDir, "remote.git");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    writeFileSync(join(repoDir, "feature.txt"), "feature\n");
    execFileSync("git", ["add", "feature.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature commit"], {
      cwd: repoDir,
    });

    const shortstat = await getCheckoutShortstat(repoDir);
    expect(shortstat).toEqual({ additions: 1, deletions: 0 });

    const diff = await getCheckoutDiff(repoDir, { mode: "base", baseRef: "main" });
    expect(diff.diff).toContain("feature.txt");
  });

  it("does not include dirty working tree changes in base mode", async () => {
    writeFileSync(join(repoDir, "file.txt"), "dirty\n");
    writeFileSync(join(repoDir, "untracked.txt"), "untracked\n");

    const diff = await getCheckoutDiff(repoDir, {
      mode: "base",
      baseRef: "main",
    });

    expect(diff.diff).toBe("");
    expect(diff.structured).toEqual([]);
  });

  it("shows committed branch changes without dirty working tree changes in base mode", async () => {
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    writeFileSync(join(repoDir, "feature.txt"), "feature\n");
    execFileSync("git", ["add", "feature.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature commit"], {
      cwd: repoDir,
    });

    writeFileSync(join(repoDir, "file.txt"), "dirty\n");
    writeFileSync(join(repoDir, "untracked.txt"), "untracked\n");

    const diff = await getCheckoutDiff(repoDir, {
      mode: "base",
      baseRef: "main",
    });

    expect(diff.diff).toContain("feature.txt");
    expect(diff.diff).not.toContain("file.txt");
    expect(diff.diff).not.toContain("untracked.txt");
    expect(diff.structured?.map((file) => file.path)).toEqual(["feature.txt"]);
  });

  it("diffs base mode against merge-base (no base-only deletions)", async () => {
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });

    // Advance base branch after feature splits off.
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    writeFileSync(join(repoDir, "base-only.txt"), "base\n");
    execFileSync("git", ["add", "base-only.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "base only"], {
      cwd: repoDir,
    });

    // Make a feature change.
    execFileSync("git", ["checkout", "feature"], { cwd: repoDir });
    writeFileSync(join(repoDir, "feature.txt"), "feature\n");
    execFileSync("git", ["add", "feature.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature commit"], {
      cwd: repoDir,
    });

    const diff = await getCheckoutDiff(repoDir, { mode: "base", baseRef: "main" });
    expect(diff.diff).toContain("feature.txt");
    expect(diff.diff).not.toContain("base-only.txt");
  });

  it("does not throw on large diffs (marks file as too_large)", async () => {
    const large = Array.from({ length: 200_000 }, (_, i) => `line ${i}`).join("\n") + "\n";
    writeFileSync(join(repoDir, "file.txt"), large);

    const diff = await getCheckoutDiff(repoDir, { mode: "uncommitted" });
    expect(diff.structured?.some((f) => f.path === "file.txt" && f.status === "too_large")).toBe(
      true,
    );
  });

  it("marks tracked generated one-line diffs as too_large by content size", async () => {
    writeFileSync(join(repoDir, "generated.js"), `const data = "old";\n`);
    execFileSync("git", ["add", "generated.js"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add generated"], {
      cwd: repoDir,
    });

    writeFileSync(join(repoDir, "generated.js"), `const data = "${"x".repeat(1_100_000)}";\n`);

    const diff = await getCheckoutDiff(repoDir, { mode: "uncommitted" });
    const entry = diff.structured?.find((file) => file.path === "generated.js");

    expect(entry).toBeTruthy();
    expect(entry?.status).toBe("too_large");
    expect(entry?.additions).toBe(1);
    expect(entry?.deletions).toBe(1);
    expect(entry?.hunks).toEqual([]);
    expect(diff.diff).not.toContain("x".repeat(10_000));
  });

  it("keeps small tracked files displayable when another tracked file has a massive diff", async () => {
    writeFileSync(join(repoDir, "generated.js"), `const data = "old";\n`);
    writeFileSync(join(repoDir, "small.ts"), `export const value = "old";\n`);
    execFileSync("git", ["add", "generated.js", "small.ts"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add tracked files"], {
      cwd: repoDir,
    });

    writeFileSync(join(repoDir, "generated.js"), `const data = "${"x".repeat(2_100_000)}";\n`);
    writeFileSync(join(repoDir, "small.ts"), `export const value = "new";\n`);

    startGitCommandMetrics();
    const diff = await getCheckoutDiff(repoDir, { mode: "uncommitted" });
    const metrics = stopGitCommandMetrics();
    const diffs = metrics.commands.filter(({ args }) => args.includes("diff"));

    expect(
      diff.structured?.map((file) => ({
        path: file.path,
        status: file.status,
        hunks: file.hunks.length,
      })),
    ).toEqual([
      { path: "generated.js", status: "too_large", hunks: 0 },
      { path: "small.ts", status: "ok", hunks: 1 },
    ]);
    expect(diff.diff).toContain(`-export const value = "old";`);
    expect(diff.diff).toContain(`+export const value = "new";`);
    expect(diffs.filter(({ args }) => args.includes("--numstat"))).toHaveLength(1);
    expect(
      diffs
        .filter(({ args }) => args.includes("--"))
        .map(({ args }) => args.slice(args.indexOf("--") + 1)),
    ).toEqual([[":(literal)generated.js", ":(literal)small.ts"]]);
    expect(metrics.maxConcurrent).toBeLessThanOrEqual(8);
  });

  it("short-circuits tracked binary files", async () => {
    const trackedBinaryPath = join(repoDir, "tracked-blob.bin");
    writeFileSync(trackedBinaryPath, Buffer.from([0x00, 0xff, 0x10, 0x80, 0x00]));
    execFileSync("git", ["add", "tracked-blob.bin"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add tracked binary"], {
      cwd: repoDir,
    });

    writeFileSync(trackedBinaryPath, Buffer.from([0x00, 0xff, 0x11, 0x81, 0x00]));

    const diff = await getCheckoutDiff(repoDir, {
      mode: "uncommitted",
    });

    const entry = diff.structured?.find((file) => file.path === "tracked-blob.bin");
    expect(entry).toBeTruthy();
    expect(entry?.status).toBe("binary");
  });

  it("short-circuits untracked binary files", async () => {
    const binaryPath = join(repoDir, "blob.bin");
    writeFileSync(binaryPath, Buffer.from([0x00, 0xff, 0x10, 0x80, 0x00, 0x7f, 0x00]));

    const diff = await getCheckoutDiff(repoDir, {
      mode: "uncommitted",
    });

    const entry = diff.structured?.find((file) => file.path === "blob.bin");
    expect(entry).toBeTruthy();
    expect(entry?.status).toBe("binary");
  });

  it("marks untracked oversized files as too_large", async () => {
    const large = Array.from({ length: 240_000 }, (_, i) => `line ${i}`).join("\n") + "\n";
    writeFileSync(join(repoDir, "untracked-large.txt"), large);

    const diff = await getCheckoutDiff(repoDir, {
      mode: "uncommitted",
    });

    const entry = diff.structured?.find((file) => file.path === "untracked-large.txt");
    expect(entry).toBeTruthy();
    expect(entry?.status).toBe("too_large");
  });

  it("resolves the Git common directory once when reading ren worktree facts", async () => {
    const result = await createLegacyWorktreeForTest({
      branchName: "main",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "common-dir",
      renHome,
    });

    startGitCommandMetrics();
    const facts = await getCheckoutSnapshotFacts(result.worktreePath, { renHome });
    const metrics = stopGitCommandMetrics();
    const topologyCommands = metrics.commands.filter(
      (command) =>
        command.args.join(" ") === "rev-parse --show-toplevel --absolute-git-dir --git-common-dir",
    );
    const separateCommonDirCommands = metrics.commands.filter(
      (command) => command.args.join(" ") === "rev-parse --git-common-dir",
    );

    expect(facts.isGit).toBe(true);
    expect(topologyCommands).toHaveLength(1);
    expect(separateCommonDirCommands).toHaveLength(0);
  });

  it("handles status/diff/commit in a .ren-daemon worktree", async () => {
    const result = await createLegacyWorktreeForTest({
      branchName: "main",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "alpha",
      renHome,
    });

    writeFileSync(join(result.worktreePath, "file.txt"), "worktree change\n");

    const status = await getCheckoutStatus(result.worktreePath, { renHome });
    expect(status.isGit).toBe(true);
    expect(realpathSync.native(status.repoRoot)).toBe(realpathSync.native(result.worktreePath));
    expect(status.isDirty).toBe(true);
    expect(status.isRenOwnedWorktree).toBe(true);
    expect(realpathSync.native(status.mainRepoRoot ?? "")).toBe(realpathSync.native(repoDir));

    const diff = await getCheckoutDiff(result.worktreePath, { mode: "uncommitted" }, { renHome });
    expect(diff.diff).toContain("-hello");
    expect(diff.diff).toContain("+worktree change");

    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-am", "worktree update"], {
      cwd: result.worktreePath,
    });

    const cleanStatus = await getCheckoutStatus(result.worktreePath, { renHome });
    expect(cleanStatus.isDirty).toBe(false);
    const message = execFileSync("git", ["log", "-1", "--pretty=%B"], {
      cwd: result.worktreePath,
    })
      .toString()
      .trim();
    expect(message).toBe("worktree update");
  });

  it("returns checkout root metadata for .ren-daemon worktrees", async () => {
    const result = await createLegacyWorktreeForTest({
      branchName: "main",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "lite-alpha",
      renHome,
    });

    const status = await getCheckoutStatus(result.worktreePath, { renHome });
    expect(status.isGit).toBe(true);
    if (!status.isGit) {
      return;
    }
    expect(realpathSync.native(status.repoRoot)).toBe(realpathSync.native(result.worktreePath));
    expect(status.isRenOwnedWorktree).toBe(true);
    expect(realpathSync.native(status.mainRepoRoot ?? "")).toBe(realpathSync.native(repoDir));
  });

  it("returns mainRepoRoot pointing to first non-bare worktree for bare repos", async () => {
    const bareRepoDir = join(tempDir, "bare-repo");
    execFileSync("git", ["clone", "--bare", repoDir, bareRepoDir]);

    const mainCheckoutDir = join(tempDir, "main-checkout");
    execFileSync("git", ["-C", bareRepoDir, "worktree", "add", mainCheckoutDir, "main"]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: mainCheckoutDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: mainCheckoutDir });

    const worktree = await createLegacyWorktreeForTest({
      branchName: "feature",
      cwd: mainCheckoutDir,
      baseBranch: "main",
      worktreeSlug: "feature-worktree",
      renHome,
    });

    const status = await getCheckoutStatus(worktree.worktreePath, { renHome });
    expect(status.isGit).toBe(true);
    expect(status.isRenOwnedWorktree).toBe(true);
    expect(realpathSync.native(status.mainRepoRoot ?? "")).toBe(
      realpathSync.native(mainCheckoutDir),
    );
  });

  it("detects plain git worktrees from git alone", async () => {
    const worktreeDir = join(tempDir, "plain-git-worktree");
    execFileSync("git", ["worktree", "add", "-b", "feature/plain", worktreeDir, "main"], {
      cwd: repoDir,
    });

    const status = await getCheckoutStatus(worktreeDir, { renHome });
    expect(status.isGit).toBe(true);
    expect(realpathSync.native(status.repoRoot)).toBe(realpathSync.native(worktreeDir));
    expect(status.isRenOwnedWorktree).toBe(false);
    expect(realpathSync.native(status.mainRepoRoot ?? "")).toBe(realpathSync.native(repoDir));
    expect(status.currentBranch).toBe("feature/plain");
  });

  it.each([
    ["main", "refs/heads/main"],
    ["origin/main", "refs/remotes/origin/main"],
  ])("lists history from %s despite a same-named tag", async (name, ref) => {
    setupRemoteTrackingMain(repoDir, tempDir);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: "pipe" }).trim();
    git("remote", "set-head", "origin", "main");
    git("tag", name);
    git("switch", "--detach");
    commitFile(repoDir, "update.txt", "new base\n", "advance base");
    const tip = git("rev-parse", "HEAD");
    git("update-ref", ref, tip);
    git("switch", "-c", "feature", tip);

    const history = await listCheckoutCommits({ cwd: repoDir });
    expect(history.baseRef).toBe(name);
    expect(history.commits[0]).toMatchObject({ sha: tip, isOnBase: true });
  });

  it("lists merged local and remote branch suggestions with provenance", async () => {
    const remoteDir = join(tempDir, "remote.git");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });

    execFileSync("git", ["checkout", "-b", "feature/local-only"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feature/shared"], { cwd: repoDir });
    writeFileSync(join(repoDir, "shared.txt"), "shared\n");
    execFileSync("git", ["add", "shared.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "shared branch"], {
      cwd: repoDir,
    });
    execFileSync("git", ["push", "-u", "origin", "feature/shared"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });

    const otherClone = join(tempDir, "other-clone");
    execFileSync("git", ["clone", remoteDir, otherClone]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: otherClone });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: otherClone });
    execFileSync("git", ["checkout", "-b", "feature/remote-only"], { cwd: otherClone });
    writeFileSync(join(otherClone, "remote-only.txt"), "remote-only\n");
    execFileSync("git", ["add", "remote-only.txt"], { cwd: otherClone });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "remote only branch"], {
      cwd: otherClone,
    });
    execFileSync("git", ["push", "-u", "origin", "feature/remote-only"], { cwd: otherClone });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const branches = await listBranchSuggestions(repoDir, { limit: 50 });
    const branchNames = branches.map((branch) => branch.name);
    expect(branchNames).toContain("main");
    expect(branchNames).toContain("feature/local-only");
    expect(branchNames).toContain("feature/remote-only");
    expect(branchNames).toContain("feature/shared");
    expect(branchNames.filter((name) => name === "main")).toHaveLength(1);
    expect(branchNames).not.toContain("HEAD");
    expect(branchNames.some((name) => name.startsWith("origin/"))).toBe(false);
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "main",
          committerDate: expect.any(Number),
        }),
      ]),
    );
    expect(branches.find((branch) => branch.name === "feature/local-only")).toMatchObject({
      hasLocal: true,
      hasRemote: false,
    });
    expect(branches.find((branch) => branch.name === "feature/remote-only")).toMatchObject({
      hasLocal: false,
      hasRemote: true,
    });
    expect(branches.find((branch) => branch.name === "feature/shared")).toMatchObject({
      hasLocal: true,
      hasRemote: true,
      localAhead: 0,
      localBehind: 0,
    });
    await expect(listBranchSuggestions(repoDir, { query: "origin/main" })).resolves.toEqual([
      expect.objectContaining({ name: "main", hasLocal: true, hasRemote: true }),
    ]);
  });

  it("reports local and origin divergence for branch suggestions", async () => {
    const remoteDir = join(tempDir, "remote.git");
    execFileSync("git", ["init", "--bare", "-b", "main", remoteDir]);
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoDir });

    writeFileSync(join(repoDir, "local.txt"), "local\n");
    execFileSync("git", ["add", "local.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "local commit"], {
      cwd: repoDir,
    });

    const otherClone = join(tempDir, "diverged-clone");
    execFileSync("git", ["clone", remoteDir, otherClone]);
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: otherClone });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: otherClone });
    writeFileSync(join(otherClone, "remote.txt"), "remote\n");
    execFileSync("git", ["add", "remote.txt"], { cwd: otherClone });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "remote commit"], {
      cwd: otherClone,
    });
    execFileSync("git", ["push", "origin", "main"], { cwd: otherClone });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir });

    const branches = await listBranchSuggestions(repoDir, { limit: 50 });

    expect(branches.find((branch) => branch.name === "main")).toMatchObject({
      hasLocal: true,
      hasRemote: true,
      localAhead: 1,
      localBehind: 1,
    });
  });

  it("filters branch suggestions by query and enforces result limit", async () => {
    execFileSync("git", ["checkout", "-b", "feature/alpha"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feature/beta"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "chore/docs"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });

    const branches = await listBranchSuggestions(repoDir, {
      query: "FEATURE/",
      limit: 1,
    });
    expect(branches).toHaveLength(1);
    expect(branches[0]?.name.toLowerCase()).toContain("feature/");
    expect(branches[0]?.committerDate).toEqual(expect.any(Number));
  });

  it("uses stored baseRefName for ren worktrees (no heuristics)", async () => {
    // Create a non-default base branch with a unique commit.
    execFileSync("git", ["checkout", "-b", "develop"], { cwd: repoDir });
    writeFileSync(join(repoDir, "file.txt"), "develop\n");
    execFileSync("git", ["add", "file.txt"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "develop change"], {
      cwd: repoDir,
    });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });

    // Create a worktree/branch based on develop, but keep main as the repo default.
    const worktree = await createLegacyWorktreeForTest({
      branchName: "feature",
      cwd: repoDir,
      baseBranch: "develop",
      worktreeSlug: "feature",
      renHome,
    });

    writeFileSync(join(worktree.worktreePath, "feature.txt"), "feature\n");
    execFileSync("git", ["add", "feature.txt"], { cwd: worktree.worktreePath });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature commit"], {
      cwd: worktree.worktreePath,
    });

    const status = await getCheckoutStatus(worktree.worktreePath, { renHome });
    expect(status.isGit).toBe(true);
    expect(status.baseRef).toBe("develop");
    expect(status.aheadBehind?.ahead).toBe(1);

    const baseDiff = await getCheckoutDiff(worktree.worktreePath, { mode: "base" }, { renHome });
    expect(baseDiff.diff).toContain("feature.txt");
    expect(baseDiff.diff).not.toContain("file.txt");
  });

  it("excludes dirty working tree changes from ren worktree base diffs", async () => {
    const worktree = await createLegacyWorktreeForTest({
      branchName: "feature",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "dirty-feature",
      renHome,
    });

    writeFileSync(join(worktree.worktreePath, "feature.txt"), "feature\n");
    execFileSync("git", ["add", "feature.txt"], { cwd: worktree.worktreePath });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature commit"], {
      cwd: worktree.worktreePath,
    });

    writeFileSync(join(worktree.worktreePath, "file.txt"), "dirty\n");
    writeFileSync(join(worktree.worktreePath, "untracked.txt"), "untracked\n");

    const baseDiff = await getCheckoutDiff(
      worktree.worktreePath,
      { mode: "base" },
      { renHome },
    );

    expect(baseDiff.diff).toContain("feature.txt");
    expect(baseDiff.diff).not.toContain("file.txt");
    expect(baseDiff.diff).not.toContain("untracked.txt");
    expect(baseDiff.structured?.map((file) => file.path)).toEqual(["feature.txt"]);
  });

  it("resolves the repository default branch from origin HEAD", async () => {
    execFileSync("git", ["checkout", "-b", "develop"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/repo.git"], {
      cwd: repoDir,
    });
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", "refs/heads/main"], {
      cwd: repoDir,
    });
    execFileSync("git", ["update-ref", "refs/remotes/origin/develop", "refs/heads/develop"], {
      cwd: repoDir,
    });
    execFileSync("git", ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], {
      cwd: repoDir,
    });

    await expect(resolveRepositoryDefaultBranch(repoDir)).resolves.toBe("main");
  });

  it("compares a local checkout against the default branch new worktrees start from", async () => {
    execFileSync("git", ["branch", "-m", "main", "trunk"], { cwd: repoDir });
    execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
    commitFile(repoDir, "feature.txt", "feature\n", "feature");

    expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
      baseRef: "trunk",
      aheadBehind: { ahead: 1, behind: 0 },
    });

    execFileSync("git", ["checkout", "trunk"], { cwd: repoDir });
    __resetCheckoutShortstatCacheForTests();
    expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
      baseRef: "trunk",
      aheadBehind: null,
    });
  });

  // New Workspace preselects the default the daemon reports, and Git actions read whether the
  // checkout is on its base from the daemon instead of parsing refs.
  describe("the base a checkout reports", () => {
    it("reports the repository default while the checkout sits on a feature branch", async () => {
      setupRemoteTrackingMain(repoDir, tempDir);
      execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });

      expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
        currentBranch: "feature",
        defaultBaseRef: "refs/remotes/origin/main",
        baseRefBranch: { branch: "main", remote: null, isCurrent: false },
      });

      execFileSync("git", ["checkout", "main"], { cwd: repoDir });
      expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
        defaultBaseRef: "refs/remotes/origin/main",
        baseRefBranch: { branch: "main", remote: null, isCurrent: true },
      });
    });

    it("recognizes a worktree checked out on the default branch as on its base", async () => {
      setupRemoteTrackingMain(repoDir, tempDir);
      execFileSync("git", ["checkout", "-b", "unrelated"], { cwd: repoDir });
      const onMain = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "on-main",
        source: { kind: "checkout-branch", branchName: "main" },
        renHome,
      });
      const feature = await createLegacyWorktreeForTest({
        cwd: repoDir,
        branchName: "feature",
        baseBranch: "main",
        worktreeSlug: "feature",
        renHome,
      });

      expect(await getCheckoutStatus(onMain.worktreePath, { renHome })).toMatchObject({
        currentBranch: "main",
        baseRefExact: "refs/remotes/origin/main",
        defaultBaseRef: "refs/remotes/origin/main",
        baseRefBranch: { branch: "main", remote: "origin", isCurrent: true },
      });
      expect(await getCheckoutStatus(feature.worktreePath, { renHome })).toMatchObject({
        currentBranch: "feature",
        baseRefExact: "refs/remotes/origin/main",
        baseRefBranch: { branch: "main", remote: "origin", isCurrent: false },
      });
    });

    it("reports a branch that only shares its name with a remote base as off base", async () => {
      setupRemoteTrackingMain(repoDir, tempDir);
      execFileSync("git", ["checkout", "-b", "unrelated"], { cwd: repoDir });
      execFileSync("git", ["branch", "--unset-upstream", "main"], { cwd: repoDir });
      const onMain = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "untracked-main",
        source: { kind: "checkout-branch", branchName: "main" },
        renHome,
      });

      expect(await getCheckoutStatus(onMain.worktreePath, { renHome })).toMatchObject({
        currentBranch: "main",
        baseRefExact: "refs/remotes/origin/main",
        baseRefBranch: { branch: "main", remote: "origin", isCurrent: false },
      });
    });

    // A fork whose local main tracks upstream/main. Origin holds main as it was when the fork
    // was made, and upstream has moved on. The checkout sits on a feature branch off old main.
    function setupForkOnFeatureBranch(): void {
      const { cloneUpstream } = setupRemoteTrackingMain(repoDir, tempDir, "upstream");
      const cloneDir = cloneUpstream();
      execFileSync("git", ["remote", "add", "origin", join(tempDir, "fork.git")], {
        cwd: repoDir,
      });
      execFileSync("git", ["update-ref", "refs/remotes/origin/main", "refs/heads/main"], {
        cwd: repoDir,
      });
      commitFile(cloneDir, "upstream.txt", "upstream\n", "upstream moved on");
      execFileSync("git", ["push"], { cwd: cloneDir });
      execFileSync("git", ["fetch", "upstream"], { cwd: repoDir });
      execFileSync("git", ["checkout", "-b", "feature"], { cwd: repoDir });
      commitFile(repoDir, "feature.txt", "feature\n", "feature");
    }

    it("compares a fork's checkout against the upstream its default branch tracks", async () => {
      setupForkOnFeatureBranch();

      expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
        defaultBaseRef: "refs/remotes/upstream/main",
        comparisonBaseRef: "refs/remotes/upstream/main",
        aheadBehind: { ahead: 1, behind: 1 },
        baseRefBranch: { branch: "main", remote: null, isCurrent: false },
      });

      const onMain = await createLegacyWorktreeForTest({
        cwd: repoDir,
        worktreeSlug: "fork-main",
        source: { kind: "checkout-branch", branchName: "main" },
        renHome,
      });
      expect(await getCheckoutStatus(onMain.worktreePath, { renHome })).toMatchObject({
        baseRefExact: "refs/remotes/upstream/main",
        baseRefBranch: { branch: "main", remote: "upstream", isCurrent: true },
      });
    });

    it("compares against the default it selected when main tracks another remote", async () => {
      setupForkOnFeatureBranch();
      // Only upstream advertises a default branch, while local main tracks origin.
      execFileSync("git", ["remote", "set-head", "upstream", "main"], { cwd: repoDir });
      execFileSync("git", ["branch", "--set-upstream-to=origin/main", "main"], { cwd: repoDir });

      expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
        baseRef: "main",
        defaultBaseRef: "refs/remotes/upstream/main",
        comparisonBaseRef: "refs/remotes/upstream/main",
        aheadBehind: { ahead: 1, behind: 1 },
      });

      const diff = await getCheckoutDiff(repoDir, { mode: "base" });
      expect(diff.diff).not.toContain("upstream.txt");
      expect(diff.diff).toContain("feature.txt");
    });

    it("compares the default branch and a detached checkout against the default it selected", async () => {
      setupForkOnFeatureBranch();
      execFileSync("git", ["remote", "set-head", "upstream", "main"], { cwd: repoDir });
      execFileSync("git", ["branch", "--set-upstream-to=origin/main", "main"], { cwd: repoDir });
      execFileSync("git", ["checkout", "main"], { cwd: repoDir });
      execFileSync("git", ["merge", "--ff-only", "upstream/main"], { cwd: repoDir });

      expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
        defaultBaseRef: "refs/remotes/upstream/main",
        comparisonBaseRef: "refs/remotes/upstream/main",
      });
      expect((await getCheckoutDiff(repoDir, { mode: "base" })).diff).not.toContain("upstream.txt");
      const facts = await getCheckoutSnapshotFacts(repoDir, { renHome });
      expect(await getCheckoutShortstat(repoDir, { renHome, facts }, { force: true })).toBeNull();

      execFileSync("git", ["checkout", "--detach"], { cwd: repoDir });

      expect(await getCheckoutStatus(repoDir, { renHome })).toMatchObject({
        defaultBaseRef: "refs/remotes/upstream/main",
        comparisonBaseRef: "refs/remotes/upstream/main",
      });
      expect((await getCheckoutDiff(repoDir, { mode: "base" })).diff).not.toContain("upstream.txt");
    });

    it("keeps origin when a fork's diff names origin/main", async () => {
      setupForkOnFeatureBranch();
      execFileSync("git", ["merge", "--no-edit", "upstream/main"], { cwd: repoDir });

      const againstOrigin = await getCheckoutDiff(repoDir, {
        mode: "base",
        baseRef: "origin/main",
      });
      const againstMain = await getCheckoutDiff(repoDir, { mode: "base" });

      expect(againstOrigin.diff).toContain("upstream.txt");
      expect(againstMain.diff).not.toContain("upstream.txt");
      expect(againstMain.diff).toContain("feature.txt");
    });
  });

  it("falls back to the repository default branch for base-dependent operations when metadata is missing", async () => {
    const worktree = await createLegacyWorktreeForTest({
      branchName: "feature-default-base",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "missing-metadata",
      renHome,
    });

    writeFileSync(join(worktree.worktreePath, "feature.txt"), "feature\n");
    execFileSync("git", ["add", "feature.txt"], { cwd: worktree.worktreePath });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "feature commit"], {
      cwd: worktree.worktreePath,
    });

    const metadataPath = await getRenWorktreeMetadataPath(worktree.worktreePath);
    rmSync(metadataPath, { force: true });

    const baseDiff = await getCheckoutDiff(worktree.worktreePath, { mode: "base" }, { renHome });
    expect(baseDiff.diff).toContain("feature.txt");

    const shortstat = await getCheckoutShortstat(worktree.worktreePath, { renHome });
    expect(shortstat).toEqual({ additions: 1, deletions: 0 });
  });

  it("falls back to plain git checkout status when ren worktree metadata is missing", async () => {
    const worktree = await createLegacyWorktreeForTest({
      branchName: "feature",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "missing-metadata-status-fallback",
      renHome,
    });

    const metadataPath = await getRenWorktreeMetadataPath(worktree.worktreePath);
    rmSync(metadataPath, { force: true });

    const status = await getCheckoutStatus(worktree.worktreePath, { renHome });
    expect(status.isGit).toBe(true);
    expect(status.currentBranch).toBe("feature");
    expect(realpathSync.native(status.repoRoot)).toBe(realpathSync.native(worktree.worktreePath));
    expect(status.isRenOwnedWorktree).toBe(true);
    expect(realpathSync.native(status.mainRepoRoot ?? "")).toBe(realpathSync.native(repoDir));
    expect(status.baseRef).toBe("main");
  });

  describe("parseWorktreeList", () => {
    it("parses porcelain worktree output", () => {
      const output = [
        "worktree /home/user/repo",
        "branch refs/heads/main",
        "",
        "worktree /home/user/.ren-daemon/worktrees/feature",
        "branch refs/heads/feature",
        "",
      ].join("\n");

      const entries = parseWorktreeList(output);
      expect(entries).toHaveLength(2);
      expect(entries[0]).toEqual({ path: "/home/user/repo", branchRef: "refs/heads/main" });
      expect(entries[1]).toEqual({
        path: "/home/user/.ren-daemon/worktrees/feature",
        branchRef: "refs/heads/feature",
      });
    });

    it("detects bare repos", () => {
      const output = ["worktree /home/user/repo.git", "bare", ""].join("\n");
      const entries = parseWorktreeList(output);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.isBare).toBe(true);
    });
  });

  describe("isRenWorktreePath", () => {
    it("matches Unix .ren-daemon/worktrees/ paths", () => {
      expect(isRenWorktreePath("/home/user/.ren-daemon/worktrees/feature")).toBe(true);
    });

    it("matches Windows .ren-daemon\\worktrees\\ paths", () => {
      expect(isRenWorktreePath("C:\\Users\\dev\\.ren-daemon\\worktrees\\feature")).toBe(true);
    });

    it("matches worktrees under a custom REN_DAEMON_HOME", () => {
      const customRenHome = process.platform === "win32" ? "C:\\ren" : "/var/lib/ren";
      const worktreePath =
        process.platform === "win32"
          ? win32.join(customRenHome, "worktrees", "project", "feature")
          : `${customRenHome}/worktrees/project/feature`;

      expect(
        isRenWorktreePath(worktreePath, {
          renHome: customRenHome,
        }),
      ).toBe(true);
    });

    it("rejects paths without .ren-daemon/worktrees segment", () => {
      expect(isRenWorktreePath("/home/user/repo")).toBe(false);
      expect(isRenWorktreePath("C:\\Users\\dev\\repo")).toBe(false);
    });
  });

  describe("isDescendantPath", () => {
    it("detects children with Unix separators", () => {
      expect(isDescendantPath("/home/user/repo/child", "/home/user/repo")).toBe(true);
    });

    it("detects children with Windows separators", () => {
      expect(isDescendantPath("C:\\repos\\child", "C:\\repos")).toBe(true);
    });

    it("rejects the parent itself", () => {
      expect(isDescendantPath("/home/user/repo", "/home/user/repo")).toBe(false);
    });

    it("rejects siblings that share a prefix", () => {
      expect(isDescendantPath("/home/user/repo-extra", "/home/user/repo")).toBe(false);
    });

    it("handles mixed separators", () => {
      expect(isDescendantPath("C:/repo/child", "C:\\repo")).toBe(true);
    });

    it("is case insensitive on Windows paths", () => {
      expect(isDescendantPath("c:\\repo\\child", "C:\\repo")).toBe(true);
    });
  });
});
