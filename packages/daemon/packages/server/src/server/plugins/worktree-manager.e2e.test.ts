import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createGitFixture } from "../../test-utils/git-fixture.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestRenDaemon } from "../test-utils/ren-daemon.js";
import { readRenWorktreeMetadata } from "../../utils/worktree-metadata.js";
import {
  createTestWorkspaceRegistry,
  openTestWorkspaceDatabase,
} from "../test-utils/workspace-registry.js";

function git(cwd: string, args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: "pipe" },
  ).trim();
}

async function createRepo(dir: string): Promise<string> {
  await createGitFixture({ dir });
  return realpath(dir);
}

test("worktree manager supports decline fallback, rollback delegation, and disabled-plugin fallback on archive and restore", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-manager-fallback-"));
  const repository = await createRepo(path.join(root, "repo"));
  const eventsFile = path.join(root, "events.jsonl");

  const pluginDir = path.join(root, "custom-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "custom-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  const removeManager = server.registerWorktreeManager({
    async create(request) {
      if (request.branch === "decline-me") return;
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify({ op: "create", branch: request.branch, target }) + "\\n");
      return { type: "created", path: target };
    },
    async restore(request) {
      execFileSync("git", ["worktree", "add", "-b", "wrong-restore", request.path, "main"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "restored", path: request.path };
    },
    async remove(request) {
      appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify({ op: "remove", reason: request.reason, path: request.path }) + "\\n");
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
  const removeAfter = server.addHook("worktree.create.after", async ({ worktree }) => {
    if (worktree.branch === "abort-after") {
      throw new Error("rejected after creation");
    }
  });
  return () => {
    removeAfter();
    removeManager();
  };
}
`,
  );

  const daemon = await createTestRenDaemon({
    renHomeRoot: path.join(root, "state"),
    cleanup: false,
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    // 1. Declining falls back cleanly to ren's built-in git worktree creation.
    const declined = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "decline-me" },
    });
    expect(declined.error).toBeNull();
    const declinedMeta = await readRenWorktreeMetadata(declined.workspace!.workspaceDirectory);
    expect(declinedMeta?.worktreeManagerPluginId).toBeUndefined();

    // 2. Failure in worktree.create.after rolls back through the manager's remove(reason: "rollback").
    const aborted = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "abort-after" },
    });
    expect(aborted.workspace).toBeNull();
    expect(aborted.error).toContain("rejected after creation");
    await expect(
      stat(path.join(path.dirname(repository), "managed-abort-after")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });

    // 3. Create a managed worktree, then disable the plugin: archive & restore fall back to Git.
    const managed = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "survive-disable" },
    });
    expect(managed.error).toBeNull();
    const managedPath = managed.workspace!.workspaceDirectory;
    await client.disablePlugin("custom-manager");

    const archived = await client.archiveWorkspace(managed.workspace!.id);
    expect(archived.error).toBeNull();
    await expect(stat(managedPath)).rejects.toMatchObject({ code: "ENOENT" });

    await client.enablePlugin("custom-manager");
    await expect(client.restoreWorkspace(managed.workspace!.id)).rejects.toThrow(
      "expected branch survive-disable",
    );
    await expect(stat(managedPath)).rejects.toMatchObject({ code: "ENOENT" });
    await client.disablePlugin("custom-manager");

    await client.restoreWorkspace(managed.workspace!.id);
    expect(git(managedPath, ["branch", "--show-current"])).toBe("survive-disable");
    // Re-enabling the plugin must not route removal of a Git-restored worktree back to the plugin.
    await client.enablePlugin("custom-manager");
    await client.archiveWorkspace(managed.workspace!.id);
    await expect(stat(managedPath)).rejects.toMatchObject({ code: "ENOENT" });

    const events = (await readFile(eventsFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events).toEqual([
      expect.objectContaining({ op: "create", branch: "abort-after" }),
      expect.objectContaining({ op: "remove", reason: "rollback" }),
      expect.objectContaining({ op: "create", branch: "survive-disable" }),
      expect.objectContaining({ op: "remove", reason: "rollback" }),
    ]);
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("worktree manager rejects pre-existing worktrees, detached HEAD, wrong repos, and non-worktree paths without modifying them", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-manager-guards-"));
  const repository = await createRepo(path.join(root, "repo"));
  const otherRepo = await createRepo(path.join(root, "other-repo"));

  // Pre-existing manual worktree the user created outside ren.
  const existingManual = path.join(root, "manual-existing");
  git(repository, ["worktree", "add", "-b", "manual-branch", existingManual, "main"]);

  const plainDir = path.join(root, "not-a-worktree");
  await mkdir(plainDir);

  const pluginDir = path.join(root, "bad-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "bad-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      if (request.branch === "existing") {
        return { type: "created", path: ${JSON.stringify(existingManual)} };
      }
      if (request.branch === "plain-dir") {
        return { type: "created", path: ${JSON.stringify(plainDir)} };
      }
      if (request.branch === "other-repo") {
        const target = path.join(${JSON.stringify(root)}, "other-wt");
        execFileSync("git", ["worktree", "add", "-b", "other-wt", target, "main"], {
          cwd: ${JSON.stringify(otherRepo)},
          stdio: "pipe",
        });
        return { type: "created", path: target };
      }
      if (request.branch === "detached") {
        const target = path.join(${JSON.stringify(root)}, "detached-wt");
        execFileSync("git", ["worktree", "add", "--detach", target, "main"], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        return { type: "created", path: target };
      }
      if (request.branch === "concurrent") {
        const root = path.dirname(request.repoRoot);
        const { writeFileSync, existsSync } = await import("node:fs");
        writeFileSync(path.join(root, "manager-started"), "");
        const deadline = Date.now() + 10_000;
        while (!existsSync(path.join(root, "reject-manager"))) {
          if (Date.now() > deadline) throw new Error("test did not release manager");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error("manager rejected checkout");
      }
      if (request.branch === "relative") {
        return { type: "created", path: "relative/path" };
      }
      if (request.branch === "ancestor") {
        return { type: "created", path: path.dirname(request.repoRoot) };
      }
      return;
    },
  });
}
`,
  );

  const daemon = await createTestRenDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const cases: Array<[string, string]> = [
      ["existing", "already-existing worktree"],
      ["plain-dir", "did not create a Git worktree"],
      ["other-repo", "outside the repository"],
      ["detached", "detached HEAD"],
      ["relative", "Plugin bad-manager worktree.create failed: The returned path is relative"],
      [
        "ancestor",
        "Plugin bad-manager worktree.create failed: The returned path is an ancestor of the repository",
      ],
    ];
    for (const [branchName, expectedError] of cases) {
      const created = await client.createWorkspace({
        source: { kind: "worktree", cwd: repository, branchName },
      });
      expect(created.workspace).toBeNull();
      expect(created.error).toContain(expectedError);
    }

    // The pre-existing manual worktree must stay untouched and un-owned by ren.
    expect(await readRenWorktreeMetadata(existingManual)).toBeNull();
    expect((await stat(existingManual)).isDirectory()).toBe(true);
    // The newly created detached worktree failed adoption and must be rolled back cleanly.
    await expect(stat(path.join(root, "detached-wt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(git(repository, ["worktree", "list", "--porcelain"])).not.toContain("detached-wt");
    const pending = client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "concurrent" },
    });
    const managerStarted = expect
      .poll(
        () =>
          stat(path.join(root, "manager-started")).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    await Promise.race([
      managerStarted,
      pending.then(({ error }) => {
        throw new Error(`Worktree creation finished before the manager was released: ${error}`);
      }),
    ]);
    const concurrent = path.join(root, "concurrent-manual");
    git(repository, ["worktree", "add", "-b", "concurrent", concurrent, "main"]);
    await writeFile(path.join(concurrent, "local.txt"), "uncommitted work");
    await writeFile(path.join(root, "reject-manager"), "");
    const rejected = await pending;
    expect(rejected.workspace).toBeNull();
    expect(rejected.error).toContain("manager rejected checkout");
    expect(await readFile(path.join(concurrent, "local.txt"), "utf8")).toBe("uncommitted work");
    expect(git(concurrent, ["branch", "--show-current"])).toBe("concurrent");
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("worktree manager rejects duplicate registration and fails removal when the directory remains on disk", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-manager-edge-"));
  const repository = await createRepo(path.join(root, "repo"));

  const dupPluginDir = path.join(root, "dup-manager");
  await mkdir(dupPluginDir);
  await writeFile(
    path.join(dupPluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "dup-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(dupPluginDir, "index.server.ts"),
    `export default function contribute(server) {
  server.registerWorktreeManager({ async create() {} });
  server.registerWorktreeManager({ async create() {} });
  return () => {};
}
`,
  );

  const leakyRemoveDir = path.join(root, "leaky-remove");
  await mkdir(leakyRemoveDir);
  await writeFile(
    path.join(leakyRemoveDir, "ren-plugin.json"),
    JSON.stringify({ id: "leaky-remove", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(leakyRemoveDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "leaky-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove({ branch }) {
      if (branch === "remove-throws") throw new Error("Remove failed before touching the checkout");
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestRenDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });

    await expect(client.installDirectoryPlugin(dupPluginDir)).rejects.toThrow(
      "Plugin already registered a worktree manager",
    );

    expect((await client.installDirectoryPlugin(leakyRemoveDir)).status).toBe("running");
    for (const branchName of ["still-here", "remove-throws"]) {
      const created = await client.createWorkspace({
        source: { kind: "worktree", cwd: repository, branchName },
      });
      expect(created.error).toBeNull();
      const worktreePath = created.workspace!.workspaceDirectory;

      const archived = await client.archiveWorkspace(created.workspace!.id);
      expect(archived.error).toBeNull();
      expect((await stat(worktreePath)).isDirectory()).toBe(true);
    }
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("concurrent restores across two daemon clients wait for the in-flight manager restore and share its failure", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-restore-race-"));
  const repository = await createRepo(path.join(root, "repo"));
  const dirCreatedMarker = path.join(root, "restore-dir-created");
  const releaseMarker = path.join(root, "release-restore");
  const allowSucceedMarker = path.join(root, "allow-restore-succeed");

  const pluginDir = path.join(root, "slow-restore-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "slow-restore-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
    async restore(request) {
      if (request.target.type !== "branch") return;
      execFileSync("git", ["worktree", "add", request.path, request.target.branch], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      if (!existsSync(${JSON.stringify(allowSucceedMarker)})) {
        writeFileSync(${JSON.stringify(dirCreatedMarker)}, "ready");
        const deadline = Date.now() + 15_000;
        while (!existsSync(${JSON.stringify(releaseMarker)})) {
          if (Date.now() > deadline) throw new Error("test did not release restore");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        execFileSync("git", ["worktree", "remove", request.path, "--force"], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        throw new Error("restore setup failed");
      }
      return { type: "restored", path: request.path };
    },
  });
}
`,
  );

  const daemon = await createTestRenDaemon();
  const client1 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  const client2 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await Promise.all([client1.connect(), client2.connect()]);
    await client1.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client1.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const created = await client1.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "race-branch" },
    });
    expect(created.error).toBeNull();
    const workspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;

    const archived = await client1.archiveWorkspace(workspaceId);
    expect(archived.error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    // Start first restore and wait until the worktree directory exists on disk while setup is still paused.
    const firstRestore = client1.restoreWorkspace(workspaceId);
    await expect
      .poll(
        () =>
          stat(dirCreatedMarker).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect((await stat(worktreePath)).isDirectory()).toBe(true);

    // Second client restores while the first is still running: must wait instead of prematurely unarchiving.
    let secondSettled = false;
    const secondRestore = client2.restoreWorkspace(workspaceId);
    void secondRestore.then(
      () => {
        secondSettled = true;
        return undefined;
      },
      () => {
        secondSettled = true;
        return undefined;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(secondSettled).toBe(false);

    // Release the first restore to fail and roll back its partial directory: both callers must reject.
    await writeFile(releaseMarker, "go");
    await expect(firstRestore).rejects.toThrow("restore setup failed");
    await expect(secondRestore).rejects.toThrow("restore setup failed");
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    // Workspace remains archived and can be restored cleanly on retry.
    const recovery = await client1.inspectWorkspaceRecovery(workspaceId);
    expect(recovery.kind).toBe("recoverable");
    await writeFile(allowSucceedMarker, "ok");
    await client1.restoreWorkspace(workspaceId);
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("race-branch");
  } finally {
    await client1.close();
    await client2.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

interface PausedCliArchiveFixture {
  client: DaemonClient;
  workspaceId: string;
  worktreePath: string;
  releaseRemoval: () => Promise<void>;
}

async function withPausedCliArchive(check: (fixture: PausedCliArchiveFixture) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-cli-archive-race-"));
  const repository = await createRepo(path.join(root, "repo"));
  const removeStartedMarker = path.join(root, "remove-started");
  const releaseRemoveMarker = path.join(root, "release-remove");

  const pluginDir = path.join(root, "slow-remove-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "slow-remove-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      writeFileSync(${JSON.stringify(removeStartedMarker)}, "paused");
      const deadline = Date.now() + 15_000;
      while (!existsSync(${JSON.stringify(releaseRemoveMarker)})) {
        if (Date.now() > deadline) throw new Error("test did not release remove");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
    async restore(request) {
      if (request.target.type !== "branch") return;
      execFileSync("git", ["worktree", "add", request.path, request.target.branch], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "restored", path: request.path };
    },
  });
}
`,
  );

  const daemon = await createTestRenDaemon();
  const client1 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  const client2 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await Promise.all([client1.connect(), client2.connect()]);
    await client1.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client1.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const created = await client1.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "cli-race-branch" },
    });
    expect(created.error).toBeNull();
    const workspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;

    // Client 1 starts an archive; pause inside manager.remove after the record is archived.
    const cliArchive = client1.archiveWorkspace(workspaceId);
    await expect
      .poll(
        () =>
          stat(removeStartedMarker).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);

    async function releaseRemoval() {
      await writeFile(releaseRemoveMarker, "go");
      expect((await cliArchive).error).toBeNull();
    }
    await check({ client: client2, workspaceId, worktreePath, releaseRemoval });
  } finally {
    await client1.close();
    await client2.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// Open and restore can reach the checkout lock in either order. A restore that wins
// would recreate the directory before open can observe its removal.
test("open reports the missing directory after CLI worktree removal", async () => {
  await withPausedCliArchive(async ({ client, worktreePath, releaseRemoval }) => {
    const open = client.openProject(worktreePath);
    await releaseRemoval();
    expect(await open).toMatchObject({ workspace: null, errorCode: "directory_not_found" });
  });
}, 60_000);

test("restore recreates the branch after CLI worktree removal", async () => {
  await withPausedCliArchive(async ({ client, workspaceId, worktreePath, releaseRemoval }) => {
    const restore = client.restoreWorkspace(workspaceId);
    await releaseRemoval();
    await restore;
    expect((await stat(worktreePath)).isDirectory()).toBe(true);
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("cli-race-branch");
  });
}, 60_000);

test("git fallback restore clears manager ownership across sibling workspaces sharing a checkout", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-sibling-owner-"));
  const repository = await createRepo(path.join(root, "repo"));
  await mkdir(path.join(repository, "packages", "sub"), { recursive: true });
  await writeFile(path.join(repository, "packages", "sub", "README.md"), "sub");
  git(repository, ["add", "."]);
  git(repository, ["commit", "-m", "add subpackage"]);
  const removeCallsFile = path.join(root, "remove-calls.log");

  const pluginDir = path.join(root, "owner-tracking-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "owner-tracking-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      appendFileSync(${JSON.stringify(removeCallsFile)}, request.path + "\\n");
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestRenDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const created = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "shared-checkout" },
    });
    expect(created.error).toBeNull();
    const firstWorkspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;

    // Create a second workspace on a subdirectory of the same managed checkout, sharing ownership.
    const secondCreated = await client.createWorkspace({
      source: { kind: "directory", path: path.join(worktreePath, "packages", "sub") },
    });
    expect(secondCreated.error).toBeNull();
    const secondWorkspaceId = secondCreated.workspace!.id;

    // Persist the same manager owner on both records, disable the plugin, archive both, and restore via Git fallback.
    await client.disablePlugin("owner-tracking-manager");
    expect((await client.archiveWorkspace(secondWorkspaceId)).error).toBeNull();
    expect((await client.archiveWorkspace(firstWorkspaceId)).error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    // First restore recreates via Git fallback; second restore joins the existing checkout.
    await client.restoreWorkspace(firstWorkspaceId);
    await client.restoreWorkspace(secondWorkspaceId);
    expect((await stat(worktreePath)).isDirectory()).toBe(true);

    // Re-enable the plugin and archive both workspaces: neither should invoke the former manager's remove.
    await client.enablePlugin("owner-tracking-manager");
    expect((await client.archiveWorkspace(firstWorkspaceId)).error).toBeNull();
    expect((await client.archiveWorkspace(secondWorkspaceId)).error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("worktree manager rejects nested and enclosing secondary worktrees without deleting existing work", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-nested-reject-"));
  const repository = await createRepo(path.join(root, "repo"));
  const worktreesBase = path.join(root, "wt-layout");

  const pluginDir = path.join(root, "nested-layout-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "nested-layout-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      let target;
      if (request.branch === "team") {
        target = path.join(${JSON.stringify(worktreesBase)}, "team");
      } else if (request.branch === "topic") {
        target = path.join(${JSON.stringify(worktreesBase)}, "team", "topic");
      } else if (request.branch === "inner") {
        target = path.join(${JSON.stringify(worktreesBase)}, "outer", "inner");
      } else if (request.branch === "outer") {
        target = path.join(${JSON.stringify(worktreesBase)}, "outer");
        const staged = path.join(${JSON.stringify(worktreesBase)}, "outer-staged");
        execFileSync("git", ["worktree", "add", "-b", request.branch, staged, request.baseRef], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        fs.cpSync(staged, target, { recursive: true, force: true });
        fs.rmSync(staged, { recursive: true, force: true });
        execFileSync("git", ["worktree", "repair", target], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        return { type: "created", path: target };
      } else {
        return;
      }
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestRenDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    // 1. Reject creating a secondary worktree nested inside an existing secondary worktree.
    const team = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "team" },
    });
    expect(team.error).toBeNull();
    const teamPath = team.workspace!.workspaceDirectory;
    await writeFile(path.join(teamPath, "team-dirty.txt"), "team-work");

    const nested = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "topic" },
    });
    expect(nested.error).toContain("nested inside an existing worktree");
    await expect(stat(path.join(teamPath, "topic"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(teamPath, "team-dirty.txt"), "utf8")).toBe("team-work");

    // 2. Reject creating a worktree enclosing an existing worktree without deleting the inner worktree.
    const inner = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "inner" },
    });
    expect(inner.error).toBeNull();
    const innerPath = inner.workspace!.workspaceDirectory;
    await writeFile(path.join(innerPath, "inner-dirty.txt"), "inner-work");

    const outer = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "outer" },
    });
    expect(outer.error).toContain("enclosing an existing worktree");
    expect(await readFile(path.join(innerPath, "inner-dirty.txt"), "utf8")).toBe("inner-work");
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

async function addNestedGitContent(checkout: string, dependency: string, middle: string) {
  await writeFile(path.join(checkout, ".gitignore"), ".build/\n");
  const checkouts = path.join(checkout, ".build", "checkouts");
  await mkdir(checkouts, { recursive: true });
  git(checkout, ["clone", dependency, path.join(checkouts, "dependency")]);
  git(checkout, ["-c", "protocol.file.allow=always", "submodule", "add", middle, "middle"]);
  git(checkout, [
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "update",
    "--init",
    "--recursive",
  ]);
  expect((await stat(path.join(checkout, "middle", "leaf", "README.md"))).isFile()).toBe(true);
}

test("built-in archive removes the worktree with dependency clones and recursive submodules", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-built-in-archive-"));
  const daemon = await createTestRenDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    const repository = await createRepo(path.join(root, "repo"));
    const leaf = await createRepo(path.join(root, "leaf"));
    const middle = await createRepo(path.join(root, "middle"));
    git(middle, ["-c", "protocol.file.allow=always", "submodule", "add", leaf, "leaf"]);
    git(middle, ["commit", "-am", "Add leaf submodule"]);

    await client.connect();
    const created = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "built-in" },
    });
    expect(created.error).toBeNull();
    const checkout = created.workspace!.workspaceDirectory;
    await addNestedGitContent(checkout, leaf, middle);

    const archived = await client.archiveWorkspace(created.workspace!.id, undefined, {
      force: true,
    });
    expect(archived.error).toBeNull();
    await expect(stat(checkout)).rejects.toMatchObject({ code: "ENOENT" });
    expect(git(repository, ["worktree", "list", "--porcelain"])).not.toContain(
      "refs/heads/built-in",
    );
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("archive and rollback refuse to delete a worktree containing a live nested Git worktree", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ren-worktree-nested-delete-guard-"));
  const repository = await createRepo(path.join(root, "repo"));
  const detachedCreatedMarker = path.join(root, "detached-created");
  const releaseDetachedMarker = path.join(root, "release-detached");
  const removeCallsFile = path.join(root, "remove-calls.log");

  const pluginDir = path.join(root, "nested-delete-guard-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "ren-plugin.json"),
    JSON.stringify({ id: "nested-delete-guard-manager", requirements: { ren: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      if (request.branch === "detached-outer") {
        execFileSync("git", ["worktree", "add", "--detach", target, request.baseRef], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        writeFileSync(${JSON.stringify(detachedCreatedMarker)}, target);
        const deadline = Date.now() + 15_000;
        while (!existsSync(${JSON.stringify(releaseDetachedMarker)})) {
          if (Date.now() > deadline) throw new Error("test did not release detached create");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return { type: "created", path: target };
      }
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      appendFileSync(${JSON.stringify(removeCallsFile)}, request.path + "\\n");
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestRenDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    // 1. Archive of outer worktree must preserve a live nested Git worktree that ren does not track.
    const created = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "outer-archive" },
    });
    expect(created.error).toBeNull();
    const outerPath = created.workspace!.workspaceDirectory;
    const nestedArchivePath = path.join(outerPath, "untracked-nested");
    git(repository, ["worktree", "add", "-b", "untracked-nested", nestedArchivePath]);
    const nestedArchiveFile = path.join(nestedArchivePath, "uncommitted.txt");
    await writeFile(nestedArchiveFile, "keep-archive-nested");

    const archived = await client.archiveWorkspace(created.workspace!.id, undefined, {
      force: true,
    });
    expect(archived.error).toBeNull();
    expect(await readFile(nestedArchiveFile, "utf8")).toBe("keep-archive-nested");
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    // 2. Rollback of a failed create must preserve a nested Git worktree added while create paused.
    const detachedCreate = client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "detached-outer" },
    });
    await expect
      .poll(
        () =>
          stat(detachedCreatedMarker).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    const detachedOuterPath = await readFile(detachedCreatedMarker, "utf8");
    const nestedRollbackPath = path.join(detachedOuterPath, "nested-during-create");
    git(repository, ["worktree", "add", "-b", "nested-during-create", nestedRollbackPath]);
    const nestedRollbackFile = path.join(nestedRollbackPath, "uncommitted.txt");
    await writeFile(nestedRollbackFile, "keep-rollback-nested");

    await writeFile(releaseDetachedMarker, "go");
    const detachedResult = await detachedCreate;
    expect(detachedResult.error).toContain("detached HEAD");
    expect(detachedResult.error).toContain("contains nested Git worktree");
    expect(await readFile(nestedRollbackFile, "utf8")).toBe("keep-rollback-nested");
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    // 3. Archive of repo A's worktree must preserve a nested linked worktree belonging to another repo B.
    const otherRepo = await createRepo(path.join(root, "repo-b"));
    const crossRepoOuter = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "cross-repo-outer" },
    });
    expect(crossRepoOuter.error).toBeNull();
    const crossRepoOuterPath = crossRepoOuter.workspace!.workspaceDirectory;
    const otherRepoNestedPath = path.join(crossRepoOuterPath, "repo-b-nested");
    git(otherRepo, ["worktree", "add", "-b", "other-nested", otherRepoNestedPath]);
    const otherRepoDirtyFile = path.join(otherRepoNestedPath, "uncommitted.txt");
    await writeFile(otherRepoDirtyFile, "keep-repo-b");

    const crossRepoArchived = await client.archiveWorkspace(crossRepoOuter.workspace!.id, undefined, {
      force: true,
    });
    expect(crossRepoArchived.error).toBeNull();
    expect(await readFile(otherRepoDirtyFile, "utf8")).toBe("keep-repo-b");
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    const middle = await createRepo(path.join(root, "middle"));
    git(middle, ["-c", "protocol.file.allow=always", "submodule", "add", otherRepo, "leaf"]);
    git(middle, ["commit", "-am", "Add leaf submodule"]);
    const managed = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "nested-content" },
    });
    expect(managed.error).toBeNull();
    const checkout = managed.workspace!.workspaceDirectory;
    await addNestedGitContent(checkout, otherRepo, middle);

    const archivedWithContent = await client.archiveWorkspace(managed.workspace!.id, undefined, {
      force: true,
    });
    expect(archivedWithContent.error).toBeNull();
    expect(path.normalize((await readFile(removeCallsFile, "utf8")).trim())).toBe(
      path.normalize(checkout),
    );
    await expect(stat(checkout)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);
