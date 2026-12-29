import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import pino, { type Logger } from "pino";

import type { SessionOutboundMessage } from "./messages.js";
import {
  createRenWorktreeWorkflow,
  runWorktreeSetupInBackground,
  readWorkspaceSetupSnapshot,
  handleWorkspaceSetupRunRequest,
} from "./worktree-session.js";
import {
  createWorktree as createWorktreePrimitive,
  type CreateWorktreeOptions,
  type WorktreeConfig,
} from "../utils/worktree.js";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import type { TerminalSession } from "../terminal/terminal.js";
import {
  createPersistedProjectRecord,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
  type ProjectRegistry,
  type WorkspaceRegistry,
} from "./workspace-registry.js";
import type { ForgeService } from "../services/forge-service.js";
import { areEquivalentPaths } from "../utils/path.js";
import {
  createRenWorktree as createRenWorktreeService,
  type CreateRenWorktreeFn,
} from "./ren-worktree-service.js";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";
import { isPlatform } from "../test-utils/platform.js";
import { createWorkspaceProvisioningService } from "./session/workspace-provisioning/workspace-provisioning-service.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { deleteRenWorktree } from "../utils/worktree.js";
import {
  assertWorkspaceAutomationAllowedForWorkspace,
  WorkspaceAutomationBlockedError,
} from "./workspace-automation-gate.js";

import { withUntrustedPullRefHead } from "./test-utils/untrusted-pull-ref-forge.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { workspaceReadsFromListAll } from "./test-utils/workspace-reads.js";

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

function createLogger(): Logger {
  const logger = pino({ level: "silent" });
  vi.spyOn(logger, "info").mockImplementation(() => undefined);
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(logger, "error").mockImplementation(() => undefined);
  return logger;
}

function createGitHubServiceStub(): ForgeService {
  return {
    listPullRequests: async () => [],
    listIssues: async () => [],
    searchIssuesAndPrs: async () => ({
      items: [],
      featuresEnabled: true,
      githubFeaturesEnabled: true,
    }),
    getPullRequest: async ({ number }) => ({
      number,
      title: `PR ${number}`,
      url: `https://github.com/acme/repo/pull/${number}`,
      state: "OPEN",
      body: null,
      baseRefName: "main",
      headRefName: `pr-${number}`,
      labels: [],
    }),
    getPullRequestHeadRef: async ({ number }) => `pr-${number}`,
    defaultCheckoutRefs: ({ changeRequestNumber }) => [
      { remoteName: "origin", remoteRef: `refs/pull/${changeRequestNumber}/head` },
    ],
    buildPrLocalBranchName: ({ headRef, checkoutTarget }) => {
      const normalized = checkoutTarget.headOwnerLogin?.trim().toLowerCase() ?? "";
      const owner =
        checkoutTarget.isCrossRepository && /^[a-z0-9-]+$/.test(normalized) ? normalized : null;
      return owner ? `${owner}/${headRef}` : headRef;
    },
    supportsCrossRepoCheckoutWithoutRefs: true,
    getPullRequestCheckoutTarget: async ({ number }) => ({
      number,
      baseRefName: "main",
      headRefName: `pr-${number}`,
      headOwnerLogin: null,
      headRepositorySshUrl: null,
      headRepositoryUrl: null,
      isCrossRepository: false,
      headTrust: { trusted: true },
    }),
    invalidate: () => {},
  };
}

function createTerminalManagerStub(options?: {
  createTerminal?: (input: {
    cwd: string;
    name?: string;
    env?: Record<string, string>;
  }) => Promise<TerminalSession>;
}) {
  const terminals: Array<{
    id: string;
    cwd: string;
    name: string | undefined;
    env: Record<string, string> | undefined;
    sent: string[];
  }> = [];

  return {
    terminals,
    manager: {
      registerCwdEnv: vi.fn(),
      createTerminal: vi.fn(
        async (input: { cwd: string; name?: string; env?: Record<string, string> }) => {
          if (options?.createTerminal) {
            return options.createTerminal(input);
          }
          const sent: string[] = [];
          const terminal = {
            id: `terminal-${terminals.length + 1}`,
            name: input.name ?? "Terminal",
            cwd: input.cwd,
            hasOutput: () => true,
            subscribe: () => () => {},
            onExit: () => () => {},
            onCommandFinished: () => () => {},
            onTitleChange: () => () => {},
            send: (message: { type: string; data: string }) => {
              if (message.type === "input") {
                sent.push(message.data);
              }
            },
            kill: () => {},
            killAndWait: async () => {},
            getSize: () => ({ rows: 1, cols: 1 }),
            getTitle: () => undefined,
            getReplayPreamble: () => "",
            getExitInfo: () => null,
          } satisfies TerminalSession;
          terminals.push({
            id: terminal.id,
            cwd: input.cwd,
            name: input.name,
            env: input.env,
            sent,
          });
          return terminal;
        },
      ),
      getTerminals: vi.fn(async () => []),
      getTerminal: vi.fn(() => undefined),
      killTerminal: vi.fn(),
      killTerminalAndWait: vi.fn(async () => {}),
      setTerminalTitle: vi.fn(),
      replayTerminal: vi.fn(async () => null),
      captureTerminal: vi.fn(async () => ({ lines: [], totalLines: 0 })),
      listDirectories: vi.fn(() => []),
      killAll: vi.fn(),
      subscribeTerminalsChanged: vi.fn(() => () => {}),
    } satisfies TerminalManager,
  };
}

// The session workflow over an in-memory workspace registry, capturing what it emits and starts.
function createWorktreeWorkflowForTest(options: { renHome: string; github: ForgeService }) {
  const { renHome, github } = options;
  const workspaces = new Map<string, PersistedWorkspaceRecord>();
  const workspaceRegistry = { get: async (id: string) => workspaces.get(id) ?? null };
  const assertAutomationAllowed = (workspaceId: string) =>
    assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId);
  const createRenWorktree = createRenWorktreeForTest({ renHome, github, workspaces });
  const emitted: SessionOutboundMessage[] = [];
  const setupPromises: Promise<void>[] = [];
  const terminals = createTerminalManagerStub();

  const runWorkflow = (input: Parameters<typeof createRenWorktreeWorkflow>[1]) =>
    createRenWorktreeWorkflow(
      {
        renHome,
        createRenWorktree,
        warmWorkspaceGitData: async () => {},
        autoNameWorkspaceBranchForFirstAgent: () => {},
        assertWorkspaceAutomationAllowed: assertAutomationAllowed,
        startWorkspaceSetup: (_workspaceId, operation) => {
          setupPromises.push(operation(new AbortController().signal));
        },
        emitWorkspaceUpdateForWorkspaceId: async () => {},
        cacheWorkspaceSetupSnapshot: () => {},
        emit: (message) => emitted.push(message),
        sessionLogger: createLogger(),
        terminalManager: terminals.manager,
        projectConfigStore: createTestProjectConfigStore(),
        lifecycle: null,
      },
      input,
    );

  return {
    runWorkflow,
    workspaceRegistry,
    assertAutomationAllowed,
    emitted,
    setupPromises,
    terminals,
  };
}

function createRenWorktreeForTest(options: {
  renHome: string;
  events?: string[];
  github?: ForgeService;
  workspaces?: Map<string, PersistedWorkspaceRecord>;
}): CreateRenWorktreeFn {
  const projects = new Map<string, PersistedProjectRecord>();
  const workspaces = options.workspaces ?? new Map<string, PersistedWorkspaceRecord>();
  const github = options.github ?? createGitHubServiceStub();
  const workspaceGitService = new WorkspaceGitServiceImpl({
    logger: createLogger(),
    renHome: options.renHome,
    deps: {
      forgeOverrides: { github },
    },
  });
  const projectRegistry: ProjectRegistry = {
    initialize: async () => {},
    list: async () => Array.from(projects.values()),
    get: async (projectId) => projects.get(projectId) ?? null,
    getOrCreateActiveByRoot: async (allocation) => {
      const existing = Array.from(projects.values()).find(
        (project) =>
          areEquivalentPaths(project.rootPath, allocation.rootPath) && !project.archivedAt,
      );
      if (existing) return existing;
      const project = createPersistedProjectRecord({
        projectId: `prj_test_${projects.size + 1}`,
        rootPath: allocation.rootPath,
        kind: allocation.kind,
        displayName: allocation.displayName,
        createdAt: allocation.timestamp,
        updatedAt: allocation.timestamp,
      });
      projects.set(project.projectId, project);
      return project;
    },
    upsert: async (record) => {
      options.events?.push(`project:${record.projectId}`);
      projects.set(record.projectId, record);
    },
    archive: async (projectId, archivedAt) => {
      const project = projects.get(projectId);
      if (project) projects.set(projectId, { ...project, archivedAt });
    },
    remove: async (projectId) => {
      projects.delete(projectId);
    },
  };
  const workspaceRegistry: WorkspaceRegistry = {
    initialize: async () => {},
    hasPersistedState: async () => true,
    ...workspaceReadsFromListAll,
    listAll: async () => Array.from(workspaces.values()),
    listActive: async () => Array.from(workspaces.values()).filter((w) => !w.archivedAt),
    get: async (workspaceId) => workspaces.get(workspaceId) ?? null,
    update: async (workspaceId, updater) => {
      const workspace = workspaces.get(workspaceId);
      if (!workspace) return null;
      const updated = updater(workspace);
      workspaces.set(workspaceId, updated);
      return updated;
    },
    upsert: async (record) => {
      options.events?.push(`workspace:${record.workspaceId}`);
      workspaces.set(record.workspaceId, record);
    },
    archive: async (workspaceId, archivedAt) => {
      const workspace = workspaces.get(workspaceId);
      if (workspace) workspaces.set(workspaceId, { ...workspace, archivedAt });
    },
    remove: async (workspaceId) => {
      workspaces.delete(workspaceId);
    },
  };
  const workspaceProvisioning = createWorkspaceProvisioningService({
    unarchiveWorkspaceAgents: async () => {},
    projectRegistry,
    workspaceRegistry,
    workspaceGitService,
    isDirectory: async () => true,
    logger: createLogger(),
  });

  return (input) => {
    return createRenWorktreeService(input, {
      github,
      workspaceGitService,
      workspaceProvisioning,
    });
  };
}

describe("create-agent worktree setup boundary", () => {
  test("blocked worktrees keep their workspace but skip setup and automatic terminals", async () => {
    const { tempDir, repoDir } = createGitRepo();
    const renHome = path.join(tempDir, ".ren-daemon");
    const setupMarker = path.join(tempDir, "setup-ran");
    const emitted: SessionOutboundMessage[] = [];
    writeFileSync(
      path.join(repoDir, "ren.json"),
      JSON.stringify({
        worktree: {
          setup: [`node -e "require('fs').writeFileSync('${setupMarker}', 'ran')"`],
          terminals: [{ command: "unsafe-terminal" }],
        },
      }),
    );

    try {
      await createRenWorktreeWorkflow(
        {
          renHome,
          createRenWorktree: createRenWorktreeForTest({ renHome }),
          warmWorkspaceGitData: async () => {},
          autoNameWorkspaceBranchForFirstAgent: () => {},
          assertWorkspaceAutomationAllowed: async () => {
            throw new WorkspaceAutomationBlockedError({
              kind: "change_request",
              forge: "github",
              number: 42,
              headRepository: "contributor/ren",
            });
          },
          emitWorkspaceUpdateForWorkspaceId: async () => {},
          cacheWorkspaceSetupSnapshot: () => {},
          emit: (message) => emitted.push(message),
          sessionLogger: createLogger(),
          terminalManager: createTerminalManagerStub().manager,
          projectConfigStore: createTestProjectConfigStore(),
        },
        { cwd: repoDir, worktreeSlug: "blocked-fork", renHome },
      );

      expect(existsSync(setupMarker)).toBe(false);
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "workspace_setup_progress",
          payload: expect.objectContaining({ status: "blocked" }),
        }),
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("runs no setup and blocks automation for an untrusted pull-ref head of the base repository", async () => {
    const setupMarker = "setup-ran";
    const teardownMarker = "teardown-ran";
    const writeMarker = (name: string) =>
      `node -e "require('fs').writeFileSync(require('path').join(process.env.REN_DAEMON_SOURCE_CHECKOUT_PATH, '${name}'), 'ran')"`;
    const { tempDir, repoDir } = createGitRepo({
      renConfig: {
        worktree: { setup: [writeMarker(setupMarker)], teardown: [writeMarker(teardownMarker)] },
      },
    });
    const renHome = path.join(tempDir, ".ren-daemon");
    addOriginServingPullRef({ tempDir, repoDir, revision: "main" });
    const github = withUntrustedPullRefHead(createGitHubServiceStub());
    const { runWorkflow, assertAutomationAllowed, emitted, setupPromises } =
      createWorktreeWorkflowForTest({ renHome, github });

    try {
      const checkout = await runWorkflow({
        cwd: repoDir,
        action: "checkout",
        githubPrNumber: 123,
        renHome,
      });
      const expectedSource = {
        kind: "change_request" as const,
        forge: "github",
        number: 123,
        headRepository: "owner/repo",
      };
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "workspace_setup_progress",
          payload: expect.objectContaining({
            status: "blocked",
            blockedSource: expectedSource,
          }),
        }),
      );
      expect(checkout.workspace.untrustedSource).toEqual(expectedSource);
      expect(setupPromises).toHaveLength(0);
      expect(existsSync(path.join(repoDir, setupMarker))).toBe(false);

      await expect(
        assertAutomationAllowed(checkout.workspace.workspaceId),
      ).rejects.toBeInstanceOf(WorkspaceAutomationBlockedError);

      await deleteRenWorktree({
        cwd: repoDir,
        worktreePath: checkout.worktree.worktreePath,
        teardownCwds: [],
        renHome,
        untrusted: true,
        projectConfigStore: createTestProjectConfigStore(),
      });
      expect(existsSync(checkout.worktree.worktreePath)).toBe(false);
      expect(existsSync(path.join(repoDir, teardownMarker))).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("blocks automatic setup when checking out or branching off a retained fork PR branch", async () => {
    const { tempDir, repoDir } = createGitRepo();
    const renHome = path.join(tempDir, ".ren-daemon");
    const setupMarker = path.join(tempDir, "setup-ran.txt");
    const setupScript = `node -e "require('fs').appendFileSync('${setupMarker.replace(/\\/g, "\\\\")}', process.cwd() + '\\n')"`;
    writeFileSync(
      path.join(repoDir, "ren.json"),
      JSON.stringify({
        worktree: {
          setup: [setupScript],
        },
      }),
    );
    execFileSync("git", ["add", "ren.json"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "add ren.json"], {
      cwd: repoDir,
      stdio: "pipe",
    });

    const forkRemoteDir = path.join(tempDir, "fork.git");
    const forkCommitTree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
      cwd: repoDir,
      stdio: "pipe",
    })
      .toString()
      .trim();
    const forkHead = execFileSync(
      "git",
      ["commit-tree", forkCommitTree, "-p", "HEAD", "-m", "fork commit"],
      { cwd: repoDir, stdio: "pipe" },
    )
      .toString()
      .trim();
    execFileSync("git", ["clone", "--bare", repoDir, forkRemoteDir], { stdio: "pipe" });
    execFileSync("git", ["push", forkRemoteDir, `${forkHead}:refs/heads/fork-pr`], {
      cwd: repoDir,
      stdio: "pipe",
    });

    const originRemoteDir = path.join(tempDir, "origin.git");
    execFileSync("git", ["clone", "--bare", repoDir, originRemoteDir], { stdio: "pipe" });
    execFileSync("git", ["push", originRemoteDir, `${forkHead}:refs/pull/526/head`], {
      cwd: repoDir,
      stdio: "pipe",
    });
    execFileSync("git", ["remote", "add", "origin", originRemoteDir], {
      cwd: repoDir,
      stdio: "pipe",
    });
    execFileSync("git", ["fetch", "origin"], { cwd: repoDir, stdio: "pipe" });

    const github: ForgeService = {
      ...createGitHubServiceStub(),
      getPullRequestCheckoutTarget: async () => ({
        number: 526,
        baseRefName: "main",
        headRefName: "fork-pr",
        headOwnerLogin: "contributor",
        headRepositorySshUrl: forkRemoteDir,
        headRepositoryUrl: forkRemoteDir,
        isCrossRepository: true,
        headTrust: { trusted: false, headRepository: "contributor/fork" },
        checkoutRefs: [{ remoteName: "origin", remoteRef: "refs/pull/526/head" }],
      }),
    };
    const { runWorkflow, emitted, setupPromises } = createWorktreeWorkflowForTest({
      renHome,
      github,
    });

    try {
      const prCheckout = await runWorkflow({
        cwd: repoDir,
        action: "checkout",
        githubPrNumber: 526,
        renHome,
      });
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "workspace_setup_progress",
          payload: expect.objectContaining({
            workspaceId: prCheckout.workspace.workspaceId,
            status: "blocked",
          }),
        }),
      );
      expect(setupPromises).toHaveLength(0);
      expect(existsSync(setupMarker)).toBe(false);

      // Remove PR worktree, retaining contributor/fork-pr local branch.
      await deleteRenWorktree({
        cwd: repoDir,
        worktreePath: prCheckout.worktree.worktreePath,
        renHome,
        untrusted: true,
        projectConfigStore: createTestProjectConfigStore(),
      });

      const rechecked = await runWorkflow({
        cwd: repoDir,
        action: "checkout",
        refName: "contributor/fork-pr",
        worktreeSlug: "rechecked-fork-pr",
        renHome,
      });
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "workspace_setup_progress",
          payload: expect.objectContaining({
            workspaceId: rechecked.workspace.workspaceId,
            status: "blocked",
          }),
        }),
      );
      expect(setupPromises).toHaveLength(0);
      expect(existsSync(setupMarker)).toBe(false);
      expect(rechecked.workspace.untrustedSource).toBeDefined();

      const branchedOff = await runWorkflow({
        cwd: repoDir,
        action: "branch-off",
        refName: "contributor/fork-pr",
        branchName: "fork-followup",
        worktreeSlug: "fork-followup",
        renHome,
      });
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "workspace_setup_progress",
          payload: expect.objectContaining({
            workspaceId: branchedOff.workspace.workspaceId,
            status: "blocked",
          }),
        }),
      );
      expect(setupPromises).toHaveLength(0);
      expect(existsSync(setupMarker)).toBe(false);
      expect(branchedOff.workspace.untrustedSource).toBeDefined();

      // Ordinary non-fork local branch runs worktree.setup normally.
      execFileSync("git", ["branch", "trusted-branch", "main"], { cwd: repoDir, stdio: "pipe" });
      const trusted = await runWorkflow({
        cwd: repoDir,
        action: "checkout",
        refName: "trusted-branch",
        worktreeSlug: "trusted-branch",
        renHome,
      });
      await expect.poll(() => existsSync(setupMarker), { timeout: 5000 }).toBe(true);
      await Promise.all(setupPromises.splice(0));
      expect(trusted.workspace.untrustedSource).toBeUndefined();
      expect(readFileSync(setupMarker, "utf8")).toContain("trusted-branch");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

function createGitRepo(options?: { renConfig?: Record<string, unknown> }) {
  const tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "worktree-session-test-")));
  const repoDir = path.join(tempDir, "repo");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "pipe" });
  writeFileSync(path.join(repoDir, "README.md"), "hello\n");
  if (options?.renConfig) {
    writeFileSync(path.join(repoDir, "ren.json"), JSON.stringify(options.renConfig, null, 2));
  }
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "pipe" });
  execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
    cwd: repoDir,
    stdio: "pipe",
  });
  return { tempDir, repoDir };
}

function addOriginServingPullRef(options: { tempDir: string; repoDir: string; revision: string }) {
  const { tempDir, repoDir, revision } = options;
  const remoteDir = path.join(tempDir, "origin.git");
  execFileSync("git", ["clone", "--bare", repoDir, remoteDir], { stdio: "pipe" });
  execFileSync("git", [`--git-dir=${remoteDir}`, "update-ref", "refs/pull/123/head", revision], {
    stdio: "pipe",
  });
  execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: repoDir, stdio: "pipe" });
}

describe("runWorktreeSetupInBackground", () => {
  const cleanupPaths: string[] = [];
  let stopSetup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await stopSetup?.();
    stopSetup = undefined;
    for (const target of cleanupPaths.splice(0)) {
      rmSync(target, { recursive: true, force: true });
    }
  });

  function startSubdirectorySetup(command: string) {
    const tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "worktree-setup-test-")));
    cleanupPaths.push(tempDir);
    const repoDir = path.join(tempDir, "source");
    const sourceWorkspaceCwd = path.join(repoDir, "packages", "app");
    const worktree: WorktreeConfig = {
      branchName: "feature-subdirectory-setup",
      worktreePath: path.join(tempDir, "worktree"),
    };
    const workspaceCwd = path.join(worktree.worktreePath, "packages", "app");
    // Setup consumes an existing workspace. Git creation is covered by the workflow tests.
    mkdirSync(sourceWorkspaceCwd, { recursive: true });
    mkdirSync(workspaceCwd, { recursive: true });
    execFileSync("git", ["init", "-b", worktree.branchName], {
      cwd: worktree.worktreePath,
      stdio: "pipe",
    });
    writeFileSync(
      path.join(workspaceCwd, "ren.json"),
      JSON.stringify({
        worktree: {
          setup: [command],
        },
      }),
    );
    const renHome = path.join(tempDir, ".ren-daemon");

    const controller = new AbortController();
    const completion = runWorktreeSetupInBackground(
      {
        renHome,
        emitWorkspaceUpdateForWorkspaceId: async () => {},
        cacheWorkspaceSetupSnapshot: () => {},
        emit: () => {},
        sessionLogger: createLogger(),
        terminalManager: null,
        projectConfigStore: createTestProjectConfigStore(),
      },
      {
        requestCwd: sourceWorkspaceCwd,
        repoRoot: repoDir,
        workspaceId: "ws-subdirectory-setup",
        worktree,
        shouldBootstrap: true,
        slug: "feature-subdirectory-setup",
        worktreePath: worktree.worktreePath,
        workspaceCwd,
      },
      controller.signal,
    );
    const stop = async () => {
      controller.abort();
      await completion;
    };
    stopSetup = stop;
    return { tempDir, workspaceCwd, worktreePath: worktree.worktreePath, completion, stop };
  }

  test("runs setup from an exact workspace subdirectory", async () => {
    const setup = startSubdirectorySetup("pwd > setup-cwd.txt");
    await setup.completion;

    expect(existsSync(path.join(setup.workspaceCwd, "setup-cwd.txt"))).toBe(true);
    expect(existsSync(path.join(setup.worktreePath, "setup-cwd.txt"))).toBe(false);
  });

  test("teardown stops unfinished setup before removing its workspace", async ({
    onTestFinished,
  }) => {
    const setup = startSubdirectorySetup(
      `node -e "require('fs').writeFileSync('setup-pid.txt', String(process.pid)); setInterval(()=>{},1000)"`,
    );
    let pid = 0;
    const probeChild = () => process.kill(pid, 0);
    onTestFinished(async () => {
      try {
        expect(pid).toBeGreaterThan(0);
        expect(existsSync(setup.tempDir)).toBe(false);
        expect(probeChild).toThrow(expect.objectContaining({ code: "ESRCH" }));
      } finally {
        // Keep a failing cleanup regression from leaking its deliberately live child.
        await setup.stop();
      }
    });
    await expect
      .poll(
        () => {
          try {
            pid = Number(readFileSync(path.join(setup.workspaceCwd, "setup-pid.txt"), "utf8"));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            pid = 0;
          }
          return pid;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
  });

  test("emits running then completed snapshots for no-setup workspaces", async () => {
    const { tempDir, repoDir } = createGitRepo();
    cleanupPaths.push(tempDir);

    const renHome = path.join(tempDir, ".ren-daemon");
    const createdWorktree = await createLegacyWorktreeForTest({
      branchName: "feature-no-setup",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "feature-no-setup",

      renHome,
    });
    const worktreePath = createdWorktree.worktreePath;
    const emitted: SessionOutboundMessage[] = [];
    const snapshots = new Map<string, unknown>();
    const logger = createLogger();
    const terminalManager = createTerminalManagerStub();
    const emitWorkspaceUpdateForWorkspaceId = vi.fn(async () => {});

    await runWorktreeSetupInBackground(
      {
        renHome,
        emitWorkspaceUpdateForWorkspaceId,
        cacheWorkspaceSetupSnapshot: (workspaceId, snapshot) =>
          snapshots.set(workspaceId, snapshot),
        emit: (message) => emitted.push(message),
        sessionLogger: logger,
        terminalManager: terminalManager.manager,
        projectConfigStore: createTestProjectConfigStore(),
      },
      {
        requestCwd: repoDir,
        repoRoot: repoDir,
        workspaceId: "42",
        worktree: {
          branchName: "feature-no-setup",
          worktreePath,
        },
        shouldBootstrap: true,
        slug: "feature-no-setup",
        worktreePath,
      },
    );

    const progressMessages = emitted.filter(
      (message): message is Extract<SessionOutboundMessage, { type: "workspace_setup_progress" }> =>
        message.type === "workspace_setup_progress",
    );
    expect(progressMessages).toHaveLength(2);
    expect(progressMessages[0]?.payload).toMatchObject({
      workspaceId: "42",
      status: "running",
      error: null,
      detail: {
        type: "worktree_setup",
        worktreePath,
        branchName: "feature-no-setup",
        log: "",
        commands: [],
      },
    });
    expect(progressMessages[1]?.payload).toMatchObject({
      workspaceId: "42",
      status: "completed",
      error: null,
      detail: {
        type: "worktree_setup",
        worktreePath,
        branchName: "feature-no-setup",
        log: "",
        commands: [],
      },
    });
    expect(snapshots.get("42")).toMatchObject({
      status: "completed",
      error: null,
      detail: {
        type: "worktree_setup",
        worktreePath,
        branchName: "feature-no-setup",
        log: "",
        commands: [],
      },
    });

    expect(terminalManager.terminals).toHaveLength(0);
    expect(emitWorkspaceUpdateForWorkspaceId).toHaveBeenCalledWith("42");
  });

  test("keeps the workspace available and emits a failed snapshot when setup cannot start", async () => {
    const { tempDir, repoDir } = createGitRepo();
    cleanupPaths.push(tempDir);

    writeFileSync(path.join(repoDir, "ren.json"), "{ invalid json\n");
    execFileSync("git", ["add", "ren.json"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "broken config"], {
      cwd: repoDir,
      stdio: "pipe",
    });

    const renHome = path.join(tempDir, ".ren-daemon");
    const createdWorktree = await createLegacyWorktreeForTest({
      branchName: "broken-feature",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "broken-feature",

      renHome,
    });
    const worktreePath = createdWorktree.worktreePath;
    const emitted: SessionOutboundMessage[] = [];
    const snapshots = new Map<string, unknown>();
    const logger = createLogger();
    const emitWorkspaceUpdateForWorkspaceId = vi.fn(async () => {});
    const workspaceId = "ws-broken-feature";

    await runWorktreeSetupInBackground(
      {
        renHome,
        emitWorkspaceUpdateForWorkspaceId,
        cacheWorkspaceSetupSnapshot: (snapshotWorkspaceId, snapshot) =>
          snapshots.set(snapshotWorkspaceId, snapshot),
        emit: (message) => emitted.push(message),
        sessionLogger: logger,
        terminalManager: null,
        projectConfigStore: createTestProjectConfigStore(),
      },
      {
        requestCwd: repoDir,
        repoRoot: repoDir,
        workspaceId,
        worktree: {
          branchName: "broken-feature",
          worktreePath,
        },
        shouldBootstrap: true,
        slug: "broken-feature",
        worktreePath,
      },
    );

    const progressMessages = emitted.filter(
      (message): message is Extract<SessionOutboundMessage, { type: "workspace_setup_progress" }> =>
        message.type === "workspace_setup_progress",
    );
    expect(progressMessages).toHaveLength(2);
    expect(progressMessages[0]?.payload.status).toBe("running");
    expect(progressMessages[0]?.payload.error).toBeNull();
    expect(progressMessages[1]?.payload.status).toBe("failed");
    expect(progressMessages[1]?.payload.error).toMatch(
      /Failed to parse ren\.json at .*ren\.json/,
    );
    expect(progressMessages[1]?.payload.detail.commands).toEqual([]);
    expect(snapshots.get(workspaceId)).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/Failed to parse ren\.json at .*ren\.json/),
    });
    expect(existsSync(worktreePath)).toBe(true);
    expect(existsSync(path.join(worktreePath, "ren.json"))).toBe(true);
    expect(emitWorkspaceUpdateForWorkspaceId).toHaveBeenCalledWith(workspaceId);
  });

  // POSIX-only: setup command is hardcoded to sh, printf, and sleep.
  test.skipIf(isPlatform("win32"))(
    "emits running setup snapshots before completed for real setup commands",
    async () => {
      const { tempDir, repoDir } = createGitRepo({
        renConfig: {
          worktree: {
            setup: ["sh -c \"printf 'phase-one\\\\n'; sleep 0.1; printf 'phase-two\\\\n'\""],
          },
        },
      });
      cleanupPaths.push(tempDir);

      const renHome = path.join(tempDir, ".ren-daemon");
      const createdWorktree = await createLegacyWorktreeForTest({
        branchName: "feature-running-setup",
        cwd: repoDir,
        baseBranch: "main",
        worktreeSlug: "feature-running-setup",

        renHome,
      });
      const worktreePath = createdWorktree.worktreePath;
      const emitted: SessionOutboundMessage[] = [];
      const snapshots = new Map<string, unknown>();
      const logger = createLogger();
      const emitWorkspaceUpdateForWorkspaceId = vi.fn(async () => {});

      await runWorktreeSetupInBackground(
        {
          renHome,
          emitWorkspaceUpdateForWorkspaceId,
          cacheWorkspaceSetupSnapshot: (workspaceId, snapshot) =>
            snapshots.set(workspaceId, snapshot),
          emit: (message) => emitted.push(message),
          sessionLogger: logger,
          terminalManager: null,
          projectConfigStore: createTestProjectConfigStore(),
        },
        {
          requestCwd: repoDir,
          repoRoot: repoDir,
          workspaceId: "43",
          worktree: {
            branchName: "feature-running-setup",
            worktreePath,
          },
          shouldBootstrap: true,
          slug: "feature-running-setup",
          worktreePath,
        },
      );

      const progressMessages = emitted.filter(
        (
          message,
        ): message is Extract<SessionOutboundMessage, { type: "workspace_setup_progress" }> =>
          message.type === "workspace_setup_progress",
      );
      expect(progressMessages.length).toBeGreaterThan(1);
      expect(progressMessages[0]?.payload).toMatchObject({
        workspaceId: "43",
        status: "running",
        error: null,
        detail: {
          type: "worktree_setup",
          worktreePath,
          branchName: "feature-running-setup",
          log: "",
          commands: [],
        },
      });
      expect(progressMessages.at(-1)?.payload.status).toBe("completed");

      const runningMessages = progressMessages.filter(
        (message) => message.payload.status === "running",
      );
      expect(runningMessages.length).toBeGreaterThan(0);
      expect(
        progressMessages.findIndex((message) => message.payload.status === "running"),
      ).toBeLessThan(
        progressMessages.findIndex((message) => message.payload.status === "completed"),
      );

      const setupOutputMessage = runningMessages.find((message) =>
        message.payload.detail.commands[0]?.log.includes("phase-one"),
      );
      expect(setupOutputMessage?.payload.detail.log).toBe("");
      expect(setupOutputMessage?.payload.detail.commands[0]).toMatchObject({
        index: 1,
        command: "sh -c \"printf 'phase-one\\\\n'; sleep 0.1; printf 'phase-two\\\\n'\"",
        log: expect.stringContaining("phase-one"),
        status: "running",
      });

      expect(progressMessages.at(-1)?.payload).toMatchObject({
        workspaceId: "43",
        status: "completed",
        error: null,
        detail: {
          type: "worktree_setup",
          worktreePath,
          branchName: "feature-running-setup",
        },
      });
      expect(progressMessages.at(-1)?.payload.detail.log).toBe("");
      expect(progressMessages.at(-1)?.payload.detail.commands[0]).toMatchObject({
        index: 1,
        command: "sh -c \"printf 'phase-one\\\\n'; sleep 0.1; printf 'phase-two\\\\n'\"",
        log: expect.stringContaining("phase-two"),
        status: "completed",
        exitCode: 0,
      });
      expect(snapshots.get("43")).toMatchObject({
        status: "completed",
        error: null,
      });
    },
  );

  test("emits completed when reusing an existing worktree without bootstrapping", async () => {
    const { tempDir, repoDir } = createGitRepo({
      renConfig: {
        worktree: {
          setup: ["printf 'ran' > setup-ran.txt"],
        },
      },
    });
    cleanupPaths.push(tempDir);

    const renHome = path.join(tempDir, ".ren-daemon");
    const existingWorktree = await createLegacyWorktreeForTest({
      branchName: "reused-worktree",
      cwd: repoDir,
      baseBranch: "main",
      worktreeSlug: "reused-worktree",

      renHome,
    });

    const emitted: SessionOutboundMessage[] = [];
    const snapshots = new Map<string, unknown>();
    const logger = createLogger();
    const terminalManager = createTerminalManagerStub();
    const emitWorkspaceUpdateForWorkspaceId = vi.fn(async () => {});

    await runWorktreeSetupInBackground(
      {
        renHome,
        emitWorkspaceUpdateForWorkspaceId,
        cacheWorkspaceSetupSnapshot: (workspaceId, snapshot) =>
          snapshots.set(workspaceId, snapshot),
        emit: (message) => emitted.push(message),
        sessionLogger: logger,
        terminalManager: terminalManager.manager,
        projectConfigStore: createTestProjectConfigStore(),
      },
      {
        requestCwd: repoDir,
        repoRoot: repoDir,
        workspaceId: "44",
        worktree: {
          branchName: "reused-worktree",
          worktreePath: existingWorktree.worktreePath,
        },
        shouldBootstrap: false,
        slug: "reused-worktree",
        worktreePath: existingWorktree.worktreePath,
      },
    );

    const progressMessages = emitted.filter(
      (message): message is Extract<SessionOutboundMessage, { type: "workspace_setup_progress" }> =>
        message.type === "workspace_setup_progress",
    );
    expect(progressMessages).toHaveLength(2);
    expect(progressMessages[0]?.payload).toMatchObject({
      workspaceId: "44",
      status: "running",
      error: null,
    });
    expect(progressMessages[1]?.payload).toMatchObject({
      workspaceId: "44",
      status: "completed",
      error: null,
      detail: {
        type: "worktree_setup",
        worktreePath: existingWorktree.worktreePath,
        branchName: "reused-worktree",
        log: "",
        commands: [],
      },
    });
    expect(terminalManager.terminals).toHaveLength(0);
    expect(readFileSync(path.join(existingWorktree.worktreePath, "README.md"), "utf8")).toContain(
      "hello",
    );
    expect(() =>
      readFileSync(path.join(existingWorktree.worktreePath, "setup-ran.txt"), "utf8"),
    ).toThrow();
    expect(snapshots.get("44")).toMatchObject({
      status: "completed",
      error: null,
    });
    expect(emitWorkspaceUpdateForWorkspaceId).toHaveBeenCalledWith("44");
  });

  test("returns the cached workspace setup snapshot", async () => {
    const snapshots = new Map([
      [
        "ws-feature-a",
        {
          status: "completed",
          detail: {
            type: "worktree_setup",
            worktreePath: "/repo/.ren-daemon/worktrees/feature-a",
            branchName: "feature-a",
            log: "done",
            commands: [],
          },
          error: null,
        },
      ],
    ]);

    const snapshot = await readWorkspaceSetupSnapshot(
      {
        workspaceSetupSnapshots: snapshots,
        getWorkspace: async () => null,
      },
      "ws-feature-a",
    );

    expect(snapshot).toEqual({
      status: "completed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/repo/.ren-daemon/worktrees/feature-a",
        branchName: "feature-a",
        log: "done",
        commands: [],
      },
      error: null,
    });
  });

  test("returns null when no cached workspace setup snapshot exists", async () => {
    const snapshot = await readWorkspaceSetupSnapshot(
      {
        workspaceSetupSnapshots: new Map(),
        getWorkspace: async () => null,
      },
      "ws-missing",
    );

    expect(snapshot).toBeNull();
  });

  test("reports persisted fork provenance as blocked after restart", async () => {
    const snapshot = await readWorkspaceSetupSnapshot(
      {
        workspaceSetupSnapshots: new Map(),
        getWorkspace: async () =>
          ({
            workspaceId: "ws-fork",
            cwd: "/repo/fork",
            worktreeRoot: "/repo/fork",
            branch: "fork-branch",
            untrustedSource: {
              kind: "change_request",
              forge: "github",
              number: 42,
              headRepository: "contributor/ren",
            },
          }) as PersistedWorkspaceRecord,
      },
      "ws-fork",
    );

    expect(snapshot).toMatchObject({
      status: "blocked",
      blockedSource: { number: 42, headRepository: "contributor/ren" },
    });
  });

  test("run setup clears the block and starts the existing setup runtime once", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "workspace-setup-run-"));
    cleanupPaths.push(tempDir);
    execFileSync("git", ["init", "-b", "fork-branch"], { cwd: tempDir, stdio: "ignore" });
    const setupMarker = path.join(tempDir, "setup-ran");
    writeFileSync(
      path.join(tempDir, "ren.json"),
      JSON.stringify({
        worktree: {
          setup: [`node -e "require('fs').writeFileSync('setup-ran', 'ran')"`],
          terminals: [{ command: "start-preview" }],
        },
      }),
    );
    const emitted: SessionOutboundMessage[] = [];
    let blocked = true;
    const operations: Array<(signal: AbortSignal) => Promise<void>> = [];
    const workspace = {
      workspaceId: "ws-fork",
      cwd: tempDir,
      worktreeRoot: tempDir,
      branch: "fork-branch",
      mainRepoRoot: tempDir,
      archivedAt: null,
    } as PersistedWorkspaceRecord;
    const terminalManager = createTerminalManagerStub();
    const dependencies = {
      getWorkspace: async () => workspace,
      clearAutomationBlock: async () => {
        if (!blocked) return false;
        blocked = false;
        return true;
      },
      startWorkspaceSetup: (
        _workspaceId: string,
        operation: (signal: AbortSignal) => Promise<void>,
      ) => operations.push(operation),
      emitWorkspaceUpdateForWorkspaceId: vi.fn(async () => {}),
      cacheWorkspaceSetupSnapshot: vi.fn(),
      emit: (message: SessionOutboundMessage) => emitted.push(message),
      sessionLogger: createLogger(),
      terminalManager: terminalManager.manager,
      projectConfigStore: createTestProjectConfigStore(),
    };

    await handleWorkspaceSetupRunRequest(dependencies, {
      type: "workspace.setup.run.request",
      workspaceId: "ws-fork",
      requestId: "req-run-1",
    });
    await handleWorkspaceSetupRunRequest(dependencies, {
      type: "workspace.setup.run.request",
      workspaceId: "ws-fork",
      requestId: "req-run-2",
    });

    expect(operations).toHaveLength(1);
    await operations[0]!(new AbortController().signal);
    expect(readFileSync(setupMarker, "utf8")).toBe("ran");
    expect(terminalManager.terminals[0]?.sent).toEqual(["start-preview\r"]);
    expect(emitted.filter((message) => message.type === "workspace.setup.run.response")).toEqual([
      {
        type: "workspace.setup.run.response",
        payload: { requestId: "req-run-1", workspaceId: "ws-fork", started: true, error: null },
      },
      {
        type: "workspace.setup.run.response",
        payload: { requestId: "req-run-2", workspaceId: "ws-fork", started: false, error: null },
      },
    ]);
  });
});
