import { describe, test, expect, beforeEach, afterEach, onTestFinished } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from "fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "os";
import path from "path";
import { execFileSync } from "node:child_process";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";

function tmpCwd(): string {
  return mkdtempSync(path.join(tmpdir(), "daemon-e2e-"));
}

// Use gpt-5.4-mini with low thinking preset for faster test execution
const CODEX_TEST_MODEL = "gpt-5.4-mini";
const CODEX_TEST_THINKING_OPTION_ID = "low";

let ctx: DaemonTestContext;

beforeEach(async () => {
  ctx = await createDaemonTestContext();
});

afterEach(async () => {
  await ctx.cleanup();
}, 60000);

describe("file explorer", () => {
  test("blanket-bans daemon secrets for owners while keeping settings, logs, and worktrees readable", async () => {
    const home = ctx.daemon.renHome;
    writeFileSync(path.join(home, "hosts.json"), '{"hosts":[]}');
    writeFileSync(path.join(home, "config.json"), '{"daemon":{}}');
    writeFileSync(path.join(home, "daemon.log"), "daemon started\n");
    const worktree = path.join(home, "worktrees", "proj", "feature");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(path.join(worktree, "README.md"), "worktree file");
    const denied = "Access to ren daemon state is not allowed";

    // Blanket-banned secrets are refused even for an owner client
    await expect(ctx.client.readFile(home, "hosts.json")).rejects.toThrow(denied);
    await expect(
      ctx.client.readFile(path.dirname(home), `${path.basename(home)}/hosts.json`),
    ).rejects.toThrow(denied);
    // Owner can read settings/logs and list $REN_DAEMON_HOME with secrets hidden
    const configFile = await ctx.client.readFile(home, "config.json");
    expect(new TextDecoder().decode(configFile.bytes)).toBe('{"daemon":{}}');
    const logFile = await ctx.client.readFile(home, "daemon.log");
    expect(new TextDecoder().decode(logFile.bytes)).toBe("daemon started\n");
    const listing = await ctx.client.listDirectory(home, ".");
    const listedNames: string[] = [];
    for (const entry of listing.entries) listedNames.push(entry.name);
    expect(listedNames).toContain("config.json");
    expect(listedNames).toContain("daemon.log");
    expect(listedNames).not.toContain("hosts.json");

    const worktreeFile = await ctx.client.readFile(worktree, "README.md");
    expect(new TextDecoder().decode(worktreeFile.bytes)).toBe("worktree file");
  });

  test.each(["..", "..."])("lists and reads names starting with %s", async (prefix) => {
    const cwd = tmpCwd();
    const fileName = `${prefix}notes.txt`;
    const directoryName = `${prefix}drafts`;
    try {
      writeFileSync(path.join(cwd, fileName), "notes payload\n");
      writeFileSync(path.join(cwd, ".notes.txt"), "dotfile control\n");
      writeFileSync(path.join(cwd, "notes.txt"), "ordinary control\n");
      mkdirSync(path.join(cwd, directoryName));
      writeFileSync(path.join(cwd, directoryName, "inside.txt"), "nested payload\n");

      const directory = await ctx.client.listDirectory(cwd, ".");
      expect(
        Object.fromEntries(directory.entries.map((entry) => [entry.path, entry.kind])),
      ).toEqual({
        [directoryName]: "directory",
        [fileName]: "file",
        ".notes.txt": "file",
        "notes.txt": "file",
      });
      const children = await ctx.client.listDirectory(cwd, directoryName);
      expect(children.entries.map((entry) => entry.path)).toEqual([`${directoryName}/inside.txt`]);
      const file = await ctx.client.readFile(cwd, fileName);
      expect(file.path).toBe(fileName);
      expect(new TextDecoder().decode(file.bytes)).toBe("notes payload\n");
      const nestedFile = await ctx.client.readFile(cwd, `${directoryName}/inside.txt`);
      expect(nestedFile.path).toBe(`${directoryName}/inside.txt`);
      expect(new TextDecoder().decode(nestedFile.bytes)).toBe("nested payload\n");

      const dotfile = await ctx.client.readFile(cwd, ".notes.txt");
      expect(new TextDecoder().decode(dotfile.bytes)).toBe("dotfile control\n");
      const ordinaryFile = await ctx.client.readFile(cwd, "notes.txt");
      expect(new TextDecoder().decode(ordinaryFile.bytes)).toBe("ordinary control\n");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32")(
    "keeps whitespace in existing file names distinct",
    async () => {
      const cwd = tmpCwd();
      onTestFinished(() => rm(cwd, { recursive: true, force: true }));
      writeFileSync(path.join(cwd, "notes.txt"), "original");
      writeFileSync(path.join(cwd, " notes.txt"), "draft");
      writeFileSync(path.join(cwd, "notes.txt "), "copy");

      const { entries } = await ctx.client.listDirectory(cwd, ".");
      expect(Object.fromEntries(entries.map((entry) => [entry.path, entry.size]))).toEqual({
        "notes.txt": 8,
        " notes.txt": 5,
        "notes.txt ": 4,
      });
      const draft = await ctx.client.readFile(cwd, " notes.txt");
      expect(new TextDecoder().decode(draft.bytes)).toBe("draft");
    },
  );

  test("rejects parent traversal and absolute paths to a sibling workspace", async () => {
    const directory = tmpCwd();
    const cwd = path.join(directory, "workspace");
    const outside = path.join(directory, "workspace-sibling");
    try {
      mkdirSync(cwd);
      mkdirSync(outside);
      writeFileSync(path.join(outside, "secret.txt"), "outside payload\n");
      for (const requestedPath of ["..", "../workspace-sibling", outside]) {
        await expect(ctx.client.listDirectory(cwd, requestedPath)).rejects.toThrow(
          "Access outside of workspace is not allowed",
        );
      }
      for (const requestedPath of [
        "../workspace-sibling/secret.txt",
        path.join(outside, "secret.txt"),
      ]) {
        await expect(ctx.client.readFile(cwd, requestedPath)).rejects.toThrow(
          "Access outside of workspace is not allowed",
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("accepts symlinks to double-dot names inside the workspace and rejects outside targets", async () => {
    const directory = tmpCwd();
    const cwd = path.join(directory, "workspace");
    const outside = path.join(directory, "workspace-sibling");
    try {
      mkdirSync(path.join(cwd, "..drafts"), { recursive: true });
      mkdirSync(outside);
      writeFileSync(path.join(cwd, "..drafts", "notes.txt"), "inside payload\n");
      writeFileSync(path.join(outside, "secret.txt"), "outside payload\n");
      // Junctions also work on Windows without requiring symlink privileges.
      symlinkSync(path.join(cwd, "..drafts"), path.join(cwd, "inside-link"), "junction");
      symlinkSync(outside, path.join(cwd, "outside-link"), "junction");

      const listing = await ctx.client.listDirectory(cwd, ".");
      expect(listing.entries.map((entry) => entry.path).sort()).toEqual([
        "..drafts",
        "inside-link",
      ]);
      const file = await ctx.client.readFile(cwd, "inside-link/notes.txt");
      expect(file.path).toBe("inside-link/notes.txt");
      expect(new TextDecoder().decode(file.bytes)).toBe("inside payload\n");
      await expect(ctx.client.readFile(cwd, "outside-link/secret.txt")).rejects.toThrow(
        "Access outside of workspace is not allowed",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("lists directory contents", async () => {
    const cwd = tmpCwd();

    // Create test files and directories
    writeFileSync(path.join(cwd, "test.txt"), "hello world\n");
    writeFileSync(path.join(cwd, "data.json"), '{"key": "value"}\n');
    mkdirSync(path.join(cwd, "subdir"));
    writeFileSync(path.join(cwd, "subdir", "nested.txt"), "nested content\n");

    // Create agent in the directory
    const agent = await ctx.client.createAgent({
      provider: "codex",
      model: CODEX_TEST_MODEL,
      thinkingOptionId: CODEX_TEST_THINKING_OPTION_ID,
      cwd,
      title: "File Explorer Test",
    });

    expect(agent.id).toBeTruthy();
    expect(agent.status).toBe("idle");

    // List directory contents
    const directory = await ctx.client.listDirectory(cwd, ".");

    // Verify listing returned without error
    expect(directory.entries).toBeTruthy();

    // Find expected entries
    const entries = directory.entries;
    const testTxt = entries.find((e) => e.name === "test.txt");
    const dataJson = entries.find((e) => e.name === "data.json");
    const subdir = entries.find((e) => e.name === "subdir");

    expect(testTxt).toBeTruthy();
    expect(testTxt!.kind).toBe("file");
    expect(testTxt!.size).toBeGreaterThan(0);

    expect(dataJson).toBeTruthy();
    expect(dataJson!.kind).toBe("file");

    expect(subdir).toBeTruthy();
    expect(subdir!.kind).toBe("directory");

    // Cleanup
    await ctx.client.deleteAgent(agent.id);
    rmSync(cwd, { recursive: true, force: true });
  }, 60000); // 1 minute timeout

  test("reads file contents", async () => {
    const cwd = tmpCwd();
    const testContent = "This is test file content.\nLine 2.";
    const testFile = path.join(cwd, "readme.txt");
    writeFileSync(testFile, testContent);

    // Create agent in the directory
    const agent = await ctx.client.createAgent({
      provider: "codex",
      model: CODEX_TEST_MODEL,
      thinkingOptionId: CODEX_TEST_THINKING_OPTION_ID,
      cwd,
      title: "File Read Test",
    });

    expect(agent.id).toBeTruthy();

    // Read file contents
    const result = await ctx.client.readFile(cwd, "readme.txt");

    // Verify file read
    // Server may return basename or full path
    expect(result.path).toContain("readme.txt");
    expect(result.kind).toBe("text");
    expect(new TextDecoder().decode(result.bytes)).toBe(testContent);
    expect(result.size).toBe(testContent.length);

    // Cleanup
    await ctx.client.deleteAgent(agent.id);
    rmSync(cwd, { recursive: true, force: true });
  }, 60000); // 1 minute timeout

  test("returns error for non-existent path", async () => {
    const cwd = tmpCwd();

    // Create agent
    const agent = await ctx.client.createAgent({
      provider: "codex",
      model: CODEX_TEST_MODEL,
      thinkingOptionId: CODEX_TEST_THINKING_OPTION_ID,
      cwd,
      title: "File Explorer Error Test",
    });

    expect(agent.id).toBeTruthy();

    // Try to list non-existent path
    await expect(ctx.client.listDirectory(cwd, "does-not-exist")).rejects.toThrow();

    // Cleanup
    await ctx.client.deleteAgent(agent.id);
    rmSync(cwd, { recursive: true, force: true });
  }, 60000); // 1 minute timeout
});

describe("commit file diffs", () => {
  test.each([".", "apps/web"])("opens committed files from %s workspaces", async (relativePath) => {
    const cwd = tmpCwd();
    onTestFinished(() =>
      rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    );
    const workspace = path.join(cwd, relativePath);
    const filePath = "apps/web/notes.txt";
    function git(args: string[]): string {
      return execFileSync("git", args, { cwd, encoding: "utf8" });
    }
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "core.autocrlf", "false"]);
    git(["config", "diff.relative", "true"]);
    mkdirSync(path.join(cwd, "apps", "web"), { recursive: true });
    writeFileSync(path.join(cwd, filePath), "before\n");
    writeFileSync(path.join(cwd, "apps/web/untouched.txt"), "unchanged\n");
    git(["add", "."]);
    git(["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
    git(["checkout", "-b", "feature"]);
    writeFileSync(path.join(cwd, filePath), "after\n");
    git(["add", "."]);
    git(["-c", "commit.gpgsign=false", "commit", "-m", "edit"]);
    const sha = git(["rev-parse", "HEAD"]).trim();

    const history = await ctx.client.listCheckoutCommits(workspace);
    const commit = history.commits.find((entry) => entry.sha === sha);
    expect(commit?.files).toEqual([
      { path: filePath, additions: 1, deletions: 1, status: "modified" },
    ]);
    const result = await ctx.client.getCommitFileDiff(workspace, sha, filePath);
    expect(result).toEqual({
      file: {
        path: filePath,
        status: "ok",
        isNew: false,
        isDeleted: false,
        additions: 1,
        deletions: 1,
        hunks: [
          {
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 1,
            lines: [
              { type: "header", content: "@@ -1 +1 @@" },
              { type: "remove", content: "before" },
              { type: "add", content: "after" },
            ],
          },
        ],
      },
    });
    expect(await ctx.client.getCommitFileDiff(workspace, sha, "apps/web/untouched.txt")).toEqual({
      file: null,
    });
  });
});
