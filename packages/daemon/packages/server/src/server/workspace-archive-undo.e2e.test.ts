import { DaemonClient } from "./test-utils/daemon-client.js";
import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getFullAccessConfig } from "./daemon-e2e/agent-configs.js";
import { createDaemonTestContext, type DaemonTestContext } from "./test-utils/index.js";

// Undo of a workspace archive, end to end through a real daemon. The archive is parked inside a
// worktree teardown command that waits on a file, so the undo lands at a known point.

let ctx: DaemonTestContext;
const tempRoots: string[] = [];

beforeEach(async () => {
  ctx = await createDaemonTestContext();
});

afterEach(async () => {
  await ctx.cleanup();
  for (const tempRoot of tempRoots.splice(0)) {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

interface GatedRepo {
  repoDir: string;
  teardownStartedPath: string;
  releaseTeardown: () => void;
}

function git(repoDir: string, args: string[]): void {
  execFileSync("git", args, { cwd: repoDir, stdio: "pipe" });
}

/** A repo whose worktree teardown parks until released. */
function createRepoWithGatedTeardown(): GatedRepo {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "workspace-archive-undo-"));
  tempRoots.push(tempRoot);
  const repoDir = path.join(tempRoot, "repo");
  const teardownStartedPath = path.join(tempRoot, "teardown-started");
  const releasePath = path.join(tempRoot, "release-teardown");
  execFileSync("git", ["init", "-b", "main", repoDir], { stdio: "pipe" });
  git(repoDir, ["config", "user.email", "test@ren.local"]);
  git(repoDir, ["config", "user.name", "ren Test"]);
  const teardown = `node -e "const fs=require('fs');fs.writeFileSync('${teardownStartedPath}','started');const timer=setInterval(()=>{if(fs.existsSync('${releasePath}'))clearInterval(timer)},20)"`;
  writeFileSync(
    path.join(repoDir, "ren.json"),
    JSON.stringify({ worktree: { teardown: [teardown] } }),
  );
  git(repoDir, ["add", "ren.json"]);
  git(repoDir, ["-c", "commit.gpgsign=false", "commit", "-m", "gated teardown"]);
  return {
    repoDir,
    teardownStartedPath,
    releaseTeardown: () => writeFileSync(releasePath, "release\n"),
  };
}

async function createWorktreeWorkspaceWithAgent(repoDir: string, slug: string) {
  const result = await ctx.client.createWorkspace({
    source: { kind: "worktree", cwd: repoDir, worktreeSlug: slug, baseBranch: "main" },
  });
  const workspace = result.workspace;
  if (!workspace?.workspaceDirectory) {
    throw new Error(result.error ?? "Failed to create worktree workspace");
  }
  const agent = await ctx.client.createAgent({
    ...getFullAccessConfig("codex"),
    cwd: workspace.workspaceDirectory,
    workspaceId: workspace.id,
    title: "Undo agent",
  });
  return { workspaceId: workspace.id, directory: workspace.workspaceDirectory, agentId: agent.id };
}

async function isWorkspaceActive(workspaceId: string): Promise<boolean> {
  const workspaces = await ctx.client.fetchWorkspaces();
  return workspaces.entries.some((entry) => entry.id === workspaceId);
}

async function isAgentArchived(agentId: string): Promise<boolean> {
  const agents = await ctx.client.fetchAgents({ filter: { includeArchived: true } });
  const entry = agents.entries.find((candidate) => candidate.agent.id === agentId);
  if (!entry) throw new Error(`Agent ${agentId} is missing`);
  return entry.agent.archivedAt !== null && entry.agent.archivedAt !== undefined;
}

test.skipIf(process.platform === "win32").each(["resume", "import"] as const)(
  "%s reopens an archived thread under its own id in its recreated worktree",
  async (method) => {
    const repo = createRepoWithGatedTeardown();
    repo.releaseTeardown();
    const { workspaceId, directory, agentId } = await createWorktreeWorkspaceWithAgent(
      repo.repoDir,
      `${method}-archived-thread`,
    );
    const handle = (await ctx.client.fetchAgent({ agentId }))?.agent.persistence;
    if (!handle) throw new Error("Expected a persistence handle");
    await ctx.client.archiveWorkspace(workspaceId);
    expect(existsSync(directory)).toBe(false);

    const reopened =
      method === "resume"
        ? await ctx.client.resumeAgent(handle, undefined, { agentId })
        : await ctx.client.importAgent({
            providerId: handle.provider,
            providerHandleId: handle.sessionId,
            cwd: directory,
          });

    expect({
      id: reopened.id,
      workspaceId: reopened.workspaceId,
      workspaceActive: await isWorkspaceActive(workspaceId),
      directoryExists: existsSync(directory),
      agentArchived: await isAgentArchived(agentId),
    }).toEqual({
      id: agentId,
      workspaceId,
      workspaceActive: true,
      directoryExists: true,
      agentArchived: false,
    });

    if (method === "resume") {
      const retried = await ctx.client.resumeAgent(handle, undefined, { agentId });
      const { entries } = await ctx.client.fetchAgents({ filter: { includeArchived: true } });
      expect([retried.id, ...entries.map((entry) => entry.agent.id)]).toEqual([agentId, agentId]);
    }
  },
  60000,
);

test.skipIf(process.platform === "win32")(
  "resume refuses a thread id that does not own the session",
  async () => {
    const repo = createRepoWithGatedTeardown();
    const { agentId } = await createWorktreeWorkspaceWithAgent(repo.repoDir, "resume-wrong-id");
    const handle = (await ctx.client.fetchAgent({ agentId }))?.agent.persistence;
    if (!handle) throw new Error("Expected a persistence handle");
    await expect(
      ctx.client.resumeAgent(handle, undefined, { agentId: "someone-else" }),
    ).rejects.toThrow("Agent not found: someone-else");
    repo.releaseTeardown();
  },
  60000,
);

test.skipIf(process.platform === "win32").each([
  "branch",
  "detached",
] as const)(
  "%s checkout survives archive and restore",
  async (checkout) => {
    const repo = createRepoWithGatedTeardown();
    repo.releaseTeardown();
    const { workspaceId, directory } = await createWorktreeWorkspaceWithAgent(
      repo.repoDir,
      `keep-${checkout}`,
    );
    if (checkout === "detached") git(directory, ["switch", "--detach"]);
    writeFileSync(path.join(directory, "change.txt"), `${checkout}\n`);
    git(directory, ["add", "change.txt"]);
    git(directory, ["-c", "commit.gpgsign=false", "commit", "-m", "workspace commit"]);
    const readHead = (args: string[]) =>
      execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
    const commit = readHead(["rev-parse", "HEAD"]);
    const branch = readHead(["rev-parse", "--abbrev-ref", "HEAD"]);
    expect((await ctx.client.archiveWorkspace(workspaceId)).error).toBeNull();
    expect(existsSync(directory)).toBe(false);
    git(repo.repoDir, ["reflog", "expire", "--expire=now", "--all"]);
    git(repo.repoDir, ["gc", "--prune=now"]);
    await ctx.client.restoreWorkspace(workspaceId);
    expect(readHead(["rev-parse", "HEAD"])).toBe(commit);
    expect(readHead(["rev-parse", "--abbrev-ref", "HEAD"])).toBe(branch);
  },
  60000,
);

test.each(["restore", "reopen"] as const)(
  "%s after a daemon restart returns the archive's agents and leaves earlier closed agents archived",
  async (route) => {
    const artifacts = path.resolve(import.meta.dirname, "../../../../.artifacts");
    mkdirSync(artifacts, { recursive: true });
    const tempRoot = mkdtempSync(path.join(artifacts, "archive-restart-"));
    tempRoots.push(tempRoot);
    const repoDir = path.join(tempRoot, "repo");
    git(tempRoot, ["init", "-b", "main", repoDir]);
    git(repoDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    ]);
    await ctx.cleanup();
    ctx = await createDaemonTestContext({
      renHomeRoot: path.join(tempRoot, "home"),
      cleanup: false,
    });
    const created = await ctx.client.createWorkspace({
      source: { kind: "directory", path: repoDir },
    });
    const workspaceId = created.workspace!.id;
    const agents = [];
    for (const title of ["A", "B", "C"]) {
      agents.push(
        await ctx.client.createAgent({
          ...getFullAccessConfig("codex"),
          cwd: repoDir,
          workspaceId,
          title,
        }),
      );
    }
    const [a, b, c] = agents;
    if (!a || !b || !c) throw new Error("Expected three agents");
    await ctx.daemon.daemon.agentManager.archiveAgent(c.id, "2020-01-01T00:00:00.000Z");
    await ctx.client.archiveWorkspace(workspaceId);
    await ctx.cleanup();
    ctx = await createDaemonTestContext({
      renHomeRoot: path.join(tempRoot, "home"),
      cleanup: false,
    });
    expect(await isAgentArchived(a.id)).toBe(true);
    if (route === "restore") await ctx.client.restoreWorkspace(workspaceId);
    if (route === "reopen") await ctx.client.openProject(repoDir);
    expect(await isWorkspaceActive(workspaceId)).toBe(true);
    expect(await isAgentArchived(a.id)).toBe(false);
    expect(await isAgentArchived(b.id)).toBe(false);
    expect(await isAgentArchived(c.id)).toBe(true);
  },
  60000,
);

test.skipIf(process.platform === "win32")(
  "a failed worktree restore leaves every agent archived until retry succeeds",
  async () => {
    const repo = createRepoWithGatedTeardown();
    repo.releaseTeardown();
    const { workspaceId, agentId } = await createWorktreeWorkspaceWithAgent(
      repo.repoDir,
      "restore-retry",
    );
    await ctx.client.archiveWorkspace(workspaceId);
    const displaced = repo.repoDir + "-unavailable";
    renameSync(repo.repoDir, displaced);
    try {
      await expect(ctx.client.restoreWorkspace(workspaceId)).rejects.toThrow("source repository");
      expect(await isWorkspaceActive(workspaceId)).toBe(false);
      expect(await isAgentArchived(agentId)).toBe(true);
    } finally {
      renameSync(displaced, repo.repoDir);
    }
    await ctx.client.restoreWorkspace(workspaceId);
    expect(await isWorkspaceActive(workspaceId)).toBe(true);
    expect(await isAgentArchived(agentId)).toBe(false);
  },
  60000,
);

test("restoring an archived workspace and project delivers all agent upserts before workspace upsert without removals", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "ren-atomic-restore-"));
  const repoDir = path.join(tempRoot, "multi-agent-atomic-restore");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    ],
    { cwd: repoDir },
  );
  const created = await ctx.client.createWorkspace({
    source: { kind: "directory", path: repoDir },
  });
  const workspaceId = created.workspace!.id;
  const a = await ctx.client.createAgent({
    ...getFullAccessConfig("codex"),
    cwd: repoDir,
    workspaceId,
    title: "Agent A",
  });
  const b = await ctx.client.createAgent({
    ...getFullAccessConfig("codex"),
    cwd: repoDir,
    workspaceId,
    title: "Agent B",
  });
  const c = await ctx.client.createAgent({
    ...getFullAccessConfig("codex"),
    cwd: repoDir,
    workspaceId,
    title: "Agent C (pre-archived)",
  });
  await ctx.daemon.daemon.agentManager.archiveAgent(c.id, "2020-01-01T00:00:00.000Z");
  await ctx.client.archiveWorkspace(workspaceId);

  // Subscribe a fresh observer client (simulating reload/second client) to both directories.
  const observer = new DaemonClient({
    url: `ws://127.0.0.1:${ctx.daemon.port}/ws`,
  });
  await observer.connect();
  const events: string[] = [];
  const unsubAgent = observer.on("agent_update", (msg) => {
    if (msg.type !== "agent_update") return;
    const p = msg.payload;
    if (p.kind === "remove") {
      events.push(`agent:remove:${p.agentId}`);
    } else {
      events.push(`agent:upsert:${p.agent.id}:${p.agent.archivedAt ?? "null"}`);
    }
  });
  const unsubWorkspace = observer.on("workspace_update", (msg) => {
    if (msg.type !== "workspace_update") return;
    const p = msg.payload;
    if (p.kind === "upsert" && p.workspace.id === workspaceId) {
      events.push(`workspace:upsert:${p.workspace.id}`);
    }
  });
  try {
    await observer.fetchAgents({ subscribe: {} });
    await observer.fetchWorkspaces({ subscribe: {} });
    events.length = 0;

    await ctx.client.restoreWorkspace(workspaceId);
    // Wait for observer to receive the workspace upsert.
    await vi.waitFor(() => {
      expect(events).toContain(`workspace:upsert:${workspaceId}`);
    });

    const aIdx = events.indexOf(`agent:upsert:${a.id}:null`);
    const bIdx = events.indexOf(`agent:upsert:${b.id}:null`);
    const wsIdx = events.indexOf(`workspace:upsert:${workspaceId}`);
    expect(aIdx).toBeGreaterThanOrEqual(0);
    expect(bIdx).toBeGreaterThanOrEqual(0);
    expect(wsIdx).toBeGreaterThan(aIdx);
    expect(wsIdx).toBeGreaterThan(bIdx);
    expect(events.filter((e) => e.startsWith("agent:remove:"))).toEqual([]);
    expect(await isAgentArchived(c.id)).toBe(true);
  } finally {
    unsubAgent();
    unsubWorkspace();
    await observer.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
}, 60000);

test("archiving a projectless managed workspace removes its empty directory and restoring recreates it", async () => {
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${ctx.daemon.port}/ws`,
    capabilities: { [CLIENT_CAPS.projectlessWorkspaces]: true },
  });
  await client.connect();
  try {
    const created = await client.createWorkspace({
      source: { kind: "managed_directory" },
      title: "Standalone restore",
    });
    const workspace = created.workspace!;
    expect(workspace.projectId).toBeNull();
    expect(existsSync(workspace.workspaceDirectory)).toBe(true);

    const agent = await client.createAgent({
      ...getFullAccessConfig("codex"),
      cwd: workspace.workspaceDirectory,
      workspaceId: workspace.id,
      title: "Standalone agent",
    });

    await client.archiveWorkspace(workspace.id);
    expect(
      (await client.fetchWorkspaces()).entries.some((entry) => entry.id === workspace.id),
    ).toBe(false);
    expect(
      (await client.fetchAgents({ filter: { includeArchived: true } })).entries.find(
        (entry) => entry.agent.id === agent.id,
      )?.agent.archivedAt,
    ).toEqual(expect.any(String));
    // Legacy client without projectlessWorkspaces capability still omits it.
    expect(await isWorkspaceActive(workspace.id)).toBe(false);
    // Nothing was written into the folder, so archiving removed it.
    expect(existsSync(workspace.workspaceDirectory)).toBe(false);

    await client.restoreWorkspace(workspace.id);
    expect(
      (await client.fetchWorkspaces()).entries.some((entry) => entry.id === workspace.id),
    ).toBe(true);
    expect(
      (await client.fetchAgents({ filter: { includeArchived: true } })).entries.find(
        (entry) => entry.agent.id === agent.id,
      )?.agent.archivedAt,
    ).toBeNull();
    expect(existsSync(workspace.workspaceDirectory)).toBe(true);
  } finally {
    await client.close();
  }
}, 60000);
