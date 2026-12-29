import { commandRunHook } from "./command-run-hook.js";
import type { DaemonCaller } from "./authorization/index.js";
import type { ProjectConfigStore } from "../utils/ren-config-file.js";
import type { PluginLifecycle } from "./plugins/lifecycle/index.js";
import type { Logger } from "pino";
import { basename } from "node:path";
import {
  type FirstAgentContext,
  type SessionInboundMessage,
  type SessionOutboundMessage,
  type WorkspaceSetupSnapshot,
} from "./messages.js";
import type { PersistedWorkspaceRecord } from "./workspace-registry.js";
import {
  runWorktreeAutoTerminals,
  applyWorktreeSetupProgressEvent,
  buildWorktreeSetupDetail,
  createWorktreeSetupProgressAccumulator,
  getWorktreeSetupProgressResults,
} from "./worktree-bootstrap.js";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import {
  getWorktreeSetupCommands,
  resolveWorktreeRuntimeEnv,
  runWorktreeSetupCommands,
  type WorktreeConfig,
  type WorktreeSetupCommandResult,
  WorktreeSetupError,
} from "../utils/worktree.js";
import type {
  CreateRenWorktreeInput,
  CreateRenWorktreeResult,
  FirstAgentSelection,
} from "./ren-worktree-service.js";
import type { WorkspaceSetupOperation } from "./workspace-setup-runtime.js";
import { WorkspaceAutomationBlockedError } from "./workspace-automation-gate.js";

const SAFE_GIT_REF_PATTERN = /^[A-Za-z0-9._/-]+$/;

type EmitSessionMessage = (message: SessionOutboundMessage) => void;

interface CreateRenWorktreeInBackgroundDependencies {
  renHome?: string;
  worktreesRoot?: string;
  emitWorkspaceUpdateForWorkspaceId: (workspaceId: string) => Promise<void>;
  cacheWorkspaceSetupSnapshot: (workspaceId: string, snapshot: WorkspaceSetupSnapshot) => void;
  emit: EmitSessionMessage;
  sessionLogger: Logger;
  terminalManager: TerminalManager | null;
  projectConfigStore: Pick<ProjectConfigStore, "read">;
  /** Plugins' lifecycle, for `command.run.before` on setup commands. */
  lifecycle: Pick<PluginLifecycle, "before"> | null;
}

interface CreateRenWorktreeWorkflowDependencies extends CreateRenWorktreeInBackgroundDependencies {
  createRenWorktree: (input: CreateRenWorktreeInput) => Promise<CreateRenWorktreeResult>;
  warmWorkspaceGitData: (workspace: PersistedWorkspaceRecord) => Promise<void>;
  autoNameWorkspaceBranchForFirstAgent: (input: {
    workspace: PersistedWorkspaceRecord;
    firstAgentContext: FirstAgentContext;
    firstAgentSelection?: FirstAgentSelection;
  }) => void;
  startWorkspaceSetup?: (workspaceId: string, operation: WorkspaceSetupOperation) => void;
  assertWorkspaceAutomationAllowed?: (workspaceId: string) => Promise<void>;
}

export type CreateRenWorktreeWorkflowResult = CreateRenWorktreeResult;

export type CreateRenWorktreeWorkflowFn = (
  input: CreateRenWorktreeInput,
) => Promise<CreateRenWorktreeWorkflowResult>;

interface ReadWorkspaceSetupSnapshotDependencies {
  workspaceSetupSnapshots: Pick<ReadonlyMap<string, WorkspaceSetupSnapshot>, "get">;
  getWorkspace: (workspaceId: string) => Promise<PersistedWorkspaceRecord | null>;
}

interface HandleWorkspaceSetupRunRequestDependencies extends CreateRenWorktreeInBackgroundDependencies {
  getWorkspace: (workspaceId: string) => Promise<PersistedWorkspaceRecord | null>;
  clearAutomationBlock: (workspaceId: string) => Promise<boolean>;
  startWorkspaceSetup: (workspaceId: string, operation: WorkspaceSetupOperation) => void;
}

export function assertSafeGitRef(ref: string, label: string): void {
  if (!SAFE_GIT_REF_PATTERN.test(ref) || ref.includes("..") || ref.includes("@{")) {
    throw new Error(`Invalid ${label}: ${ref}`);
  }
}

export async function createRenWorktreeWorkflow(
  dependencies: CreateRenWorktreeWorkflowDependencies,
  input: CreateRenWorktreeInput,
): Promise<CreateRenWorktreeWorkflowResult> {
  const createdWorktree = await dependencies.createRenWorktree({
    ...input,

    renHome: input.renHome ?? dependencies.renHome,
    worktreesRoot: input.worktreesRoot ?? dependencies.worktreesRoot,
  });
  const slug = basename(createdWorktree.worktree.worktreePath);
  const workspace = createdWorktree.workspace;

  try {
    await dependencies.assertWorkspaceAutomationAllowed?.(workspace.workspaceId);
  } catch (error) {
    if (!(error instanceof WorkspaceAutomationBlockedError)) throw error;
    const snapshot: WorkspaceSetupSnapshot = {
      status: "blocked",
      detail: buildWorktreeSetupDetail({ worktree: createdWorktree.worktree, results: [] }),
      error: null,
      blockedSource: error.source,
    };
    dependencies.cacheWorkspaceSetupSnapshot(workspace.workspaceId, snapshot);
    dependencies.emit({
      type: "workspace_setup_progress",
      payload: { workspaceId: workspace.workspaceId, ...snapshot },
    });
    return createdWorktree;
  }

  setTimeout(() => {
    if (input.firstAgentContext) {
      dependencies.autoNameWorkspaceBranchForFirstAgent({
        workspace,
        firstAgentContext: input.firstAgentContext,
        firstAgentSelection: input.firstAgentSelection,
      });
    }
    void dependencies.warmWorkspaceGitData(workspace).catch((error) => {
      dependencies.sessionLogger.warn(
        { err: error, workspaceId: workspace.workspaceId },
        "Failed to warm workspace git data after creating worktree",
      );
    });
    const runSetup = (signal: AbortSignal) =>
      runWorktreeSetupInBackground(
        dependencies,
        {
          requestCwd: input.cwd,
          repoRoot: createdWorktree.repoRoot,
          workspaceId: workspace.workspaceId,
          worktree: createdWorktree.worktree,
          shouldBootstrap: createdWorktree.created,
          slug,
          worktreePath: createdWorktree.worktree.worktreePath,
          workspaceCwd: workspace.cwd,
          caller: input.caller,
        },
        signal,
      );
    if (dependencies.startWorkspaceSetup) {
      dependencies.startWorkspaceSetup(workspace.workspaceId, runSetup);
    } else {
      void runSetup(new AbortController().signal);
    }
  }, 0);

  return createdWorktree;
}

export async function readWorkspaceSetupSnapshot(
  dependencies: ReadWorkspaceSetupSnapshotDependencies,
  workspaceId: string,
): Promise<WorkspaceSetupSnapshot | null> {
  const snapshot = dependencies.workspaceSetupSnapshots.get(workspaceId) ?? null;
  if (snapshot) return snapshot;
  const workspace = await dependencies.getWorkspace(workspaceId);
  if (!workspace?.untrustedSource) return null;
  return {
    status: "blocked",
    detail: buildWorktreeSetupDetail({
      worktree: {
        worktreePath: workspace.worktreeRoot ?? workspace.cwd,
        branchName: workspace.branch ?? "",
      },
      results: [],
    }),
    error: null,
    blockedSource: workspace.untrustedSource,
  };
}

export async function handleWorkspaceSetupRunRequest(
  dependencies: HandleWorkspaceSetupRunRequestDependencies,
  request: Extract<SessionInboundMessage, { type: "workspace.setup.run.request" }>,
): Promise<void> {
  try {
    const workspace = await dependencies.getWorkspace(request.workspaceId);
    if (!workspace || workspace.archivedAt) {
      throw new Error(`Workspace not found: ${request.workspaceId}`);
    }
    const started = await dependencies.clearAutomationBlock(request.workspaceId);
    if (started) {
      const worktree: WorktreeConfig = {
        worktreePath: workspace.worktreeRoot ?? workspace.cwd,
        branchName: workspace.branch ?? "",
      };
      dependencies.startWorkspaceSetup(request.workspaceId, (signal) =>
        runWorktreeSetupInBackground(
          dependencies,
          {
            requestCwd: workspace.cwd,
            repoRoot: workspace.mainRepoRoot ?? workspace.cwd,
            workspaceId: workspace.workspaceId,
            worktree,
            shouldBootstrap: true,
            slug: basename(worktree.worktreePath),
            worktreePath: worktree.worktreePath,
            workspaceCwd: workspace.cwd,
          },
          signal,
        ),
      );
      await dependencies.emitWorkspaceUpdateForWorkspaceId(request.workspaceId);
    }
    dependencies.emit({
      type: "workspace.setup.run.response",
      payload: {
        requestId: request.requestId,
        workspaceId: request.workspaceId,
        started,
        error: null,
      },
    });
  } catch (error) {
    dependencies.emit({
      type: "workspace.setup.run.response",
      payload: {
        requestId: request.requestId,
        workspaceId: request.workspaceId,
        started: false,
        error: error instanceof Error ? error.message : "Failed to run workspace setup",
      },
    });
  }
}

export async function runWorktreeSetupInBackground(
  dependencies: CreateRenWorktreeInBackgroundDependencies,
  options: {
    requestCwd: string;
    repoRoot: string;
    workspaceId: string;
    worktree: WorktreeConfig;
    shouldBootstrap: boolean;
    slug: string;
    worktreePath: string;
    workspaceCwd?: string;
    caller?: DaemonCaller;
  },
  signal?: AbortSignal,
): Promise<void> {
  let worktree: WorktreeConfig = options.worktree;
  let setupResults: WorktreeSetupCommandResult[] = [];
  const progressAccumulator = createWorktreeSetupProgressAccumulator();
  const workspaceId = options.workspaceId;

  const emitSetupProgress = (status: "running" | "completed" | "failed", error: string | null) => {
    const snapshot: WorkspaceSetupSnapshot = {
      status,
      detail: buildWorktreeSetupDetail({
        worktree,
        results:
          status === "running"
            ? getWorktreeSetupProgressResults(progressAccumulator)
            : setupResults,
        outputAccumulatorsByIndex: progressAccumulator.outputAccumulatorsByIndex,
      }),
      error,
    };
    dependencies.cacheWorkspaceSetupSnapshot(workspaceId, snapshot);
    dependencies.emit({
      type: "workspace_setup_progress",
      payload: {
        workspaceId,
        ...snapshot,
      },
    });
  };

  try {
    try {
      emitSetupProgress("running", null);

      if (!options.shouldBootstrap) {
        emitSetupProgress("completed", null);
      } else {
        const workspaceCwd = options.workspaceCwd ?? worktree.worktreePath;
        const setupCommands = await getWorktreeSetupCommands({
          repoRoot: workspaceCwd,
          projectConfigStore: dependencies.projectConfigStore,
        });
        const runtimeEnv = await resolveWorktreeRuntimeEnv({
          worktreePath: worktree.worktreePath,
          branchName: worktree.branchName,
          repoRootPath: options.repoRoot,
        });
        dependencies.terminalManager?.registerCwdEnv({
          cwd: workspaceCwd,
          env: runtimeEnv,
        });
        if (setupCommands.length === 0) {
          emitSetupProgress("completed", null);
        } else {
          setupResults = await runWorktreeSetupCommands({
            worktreePath: workspaceCwd,
            branchName: worktree.branchName,
            projectConfigStore: dependencies.projectConfigStore,
            repoRootPath: options.repoRoot,
            runtimeEnv,
            signal,
            onEvent: (event) => {
              applyWorktreeSetupProgressEvent(progressAccumulator, event);
              emitSetupProgress("running", null);
            },
            prepareCommand: commandRunHook(dependencies.lifecycle, {
              workspaceId,
              cwd: workspaceCwd,
              purpose: "setup",
              caller: options.caller,
            }),
          });
          emitSetupProgress("completed", null);
        }
        await runWorktreeAutoTerminals({
          workspaceId,
          worktree,
          workspaceCwd,
          runtimeEnv,
          terminalManager: dependencies.terminalManager,
          projectConfigStore: dependencies.projectConfigStore,
          logger: dependencies.sessionLogger,
        });
      }
    } catch (error) {
      if (error instanceof WorktreeSetupError) {
        setupResults = error.results;
      }
      const message = error instanceof Error ? error.message : String(error);
      emitSetupProgress("failed", message);

      dependencies.sessionLogger.error(
        {
          err: error,
          cwd: options.requestCwd,
          repoRoot: options.repoRoot,
          worktreeSlug: worktree.branchName,
          worktreePath: worktree.worktreePath,
        },
        "Background worktree setup failed",
      );
      return;
    }
  } finally {
    await dependencies.emitWorkspaceUpdateForWorkspaceId(options.workspaceId);
  }
}
