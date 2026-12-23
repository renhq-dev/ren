import { resolve } from "node:path";
import type pino from "pino";
import type { WorkspaceDescriptorPayload } from "../../messages.js";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitService,
} from "../../workspace-git-service.js";

interface WorkspaceCwdTarget {
  workspaceIds: Set<string>;
  gitWorkspaceIds: Set<string>;
  unsubscribeGit: (() => void) | null;
}

interface WorkspaceWatchState {
  cwd: string;
  isGit: boolean;
  lastBranchName: string | null;
}

export interface WorkspaceGitObserverMetrics {
  watchedDirectoryCount: number;
  workspaceRecordCount: number;
  subscriptionCount: number;
}

export type ObservedWorkspaceInput = Pick<
  WorkspaceDescriptorPayload,
  "id" | "workspaceDirectory" | "workspaceKind"
>;

/**
 * Observes a workspace's git state on disk (via WorkspaceGitService), driving live update fan-out: branch-change notifications,
 * workspace-card refreshes, and checkout status updates. Filesystem subscriptions are keyed by
 * cwd while descriptor and branch state remain keyed by workspace id, so same-directory
 * workspace records share one watch without sharing identity or teardown lifetime.
 *
 * Branch changes reach `onBranchChanged` from two paths that share `lastBranchName`: the
 * on-disk snapshot listener (handleBranchSnapshot) and the workspace-emit loop's Git runtime
 * projection (recordDescriptorState). Both stay inside this module so the shared state is coherent.
 */
export interface WorkspaceGitObserverService {
  syncObservers(workspaces: Iterable<WorkspaceDescriptorPayload>): void;
  reconcileObservers(workspaces: Iterable<ObservedWorkspaceInput>): void;
  recordDescriptorState(workspaceId: string, workspace: WorkspaceDescriptorPayload | null): void;
  handleBranchSnapshot(cwd: string, branchName: string | null): void;
  isObservingCwd(cwd: string): boolean;
  isObservingGitCwd(cwd: string): boolean;
  getMetrics(): WorkspaceGitObserverMetrics;
  removeForWorkspaceId(workspaceId: string): void;
  dispose(): void;
}

export function createWorkspaceGitObserverService(deps: {
  workspaceGitService: Pick<WorkspaceGitService, "registerWorkspace">;
  emitWorkspaceUpdateForCwd: (cwd: string) => Promise<void>;
  onSnapshot?: (cwd: string, snapshot: WorkspaceGitRuntimeSnapshot) => void;
  onBranchChanged?: (
    workspaceId: string,
    oldBranch: string | null,
    newBranch: string | null,
  ) => void;
  logger: pino.Logger;
}): WorkspaceGitObserverService {
  const {
    workspaceGitService,
    emitWorkspaceUpdateForCwd,
    onSnapshot,
    onBranchChanged,
    logger,
  } = deps;

  const cwdTargets = new Map<string, WorkspaceCwdTarget>();
  const workspaces = new Map<string, WorkspaceWatchState>();

  function rememberDescriptorState(
    workspaceId: string,
    workspace: WorkspaceDescriptorPayload | null,
  ): void {
    const state = workspaces.get(workspaceId);
    if (!state?.isGit) {
      return;
    }
    const currentBranch = workspace?.gitRuntime?.currentBranch;
    if (currentBranch !== undefined) {
      state.lastBranchName = currentBranch;
    }
  }

  function removeGitMembership(workspaceId: string, state: WorkspaceWatchState): void {
    if (!state.isGit) {
      return;
    }
    state.isGit = false;
    state.lastBranchName = null;
    const target = cwdTargets.get(state.cwd);
    if (!target) {
      return;
    }
    target.gitWorkspaceIds.delete(workspaceId);
    if (target.gitWorkspaceIds.size === 0 && target.unsubscribeGit) {
      const unsubscribe = target.unsubscribeGit;
      target.unsubscribeGit = null;
      unsubscribe();
    }
  }

  function removeForWorkspaceId(workspaceId: string): void {
    const state = workspaces.get(workspaceId);
    if (!state) {
      return;
    }
    removeGitMembership(workspaceId, state);
    workspaces.delete(workspaceId);
    const target = cwdTargets.get(state.cwd);
    if (!target) {
      return;
    }
    target.workspaceIds.delete(workspaceId);
    if (target.workspaceIds.size === 0) {
      cwdTargets.delete(state.cwd);
    }
  }

  function handleBranchSnapshot(cwd: string, branchName: string | null): void {
    const target = cwdTargets.get(resolve(cwd));
    if (!target) {
      return;
    }

    for (const workspaceId of target.gitWorkspaceIds) {
      const state = workspaces.get(workspaceId);
      if (!state?.isGit) {
        continue;
      }
      const previousBranchName = state.lastBranchName;
      if (branchName === previousBranchName) {
        continue;
      }
      state.lastBranchName = branchName;
      onBranchChanged?.(workspaceId, previousBranchName, branchName);
    }
  }

  function syncObserver(cwd: string, options: { isGit: boolean; workspaceId: string }): void {
    const normalizedCwd = resolve(cwd);
    const existingState = workspaces.get(options.workspaceId);
    if (existingState && existingState.cwd !== normalizedCwd) {
      removeForWorkspaceId(options.workspaceId);
    }

    let target = cwdTargets.get(normalizedCwd);
    if (!target) {
      target = {
        workspaceIds: new Set<string>(),
        gitWorkspaceIds: new Set<string>(),
        unsubscribeGit: null,
      };
      cwdTargets.set(normalizedCwd, target);
    }
    target.workspaceIds.add(options.workspaceId);

    let state = workspaces.get(options.workspaceId);
    if (!state) {
      state = {
        cwd: normalizedCwd,
        isGit: false,
        lastBranchName: null,
      };
      workspaces.set(options.workspaceId, state);
    }

    if (!options.isGit) {
      removeGitMembership(options.workspaceId, state);
      return;
    }

    state.isGit = true;
    target.gitWorkspaceIds.add(options.workspaceId);
    if (target.unsubscribeGit) {
      return;
    }

    let subscription: ReturnType<WorkspaceGitService["registerWorkspace"]>;
    try {
      subscription = workspaceGitService.registerWorkspace({ cwd: normalizedCwd }, (snapshot) => {
        handleBranchSnapshot(normalizedCwd, snapshot.git.currentBranch ?? null);
        onSnapshot?.(normalizedCwd, snapshot);
        void emitWorkspaceUpdateForCwd(normalizedCwd).catch((error) => {
          logger.warn(
            { err: error, cwd: normalizedCwd },
            "Failed to emit workspace update after git branch snapshot",
          );
        });
      });
    } catch (error) {
      removeGitMembership(options.workspaceId, state);
      throw error;
    }
    target.unsubscribeGit = subscription.unsubscribe;
  }

  function syncObservers(descriptors: Iterable<WorkspaceDescriptorPayload>): void {
    for (const workspace of descriptors) {
      syncObserver(workspace.workspaceDirectory, {
        isGit: workspace.workspaceKind !== "directory",
        workspaceId: workspace.id,
      });
      rememberDescriptorState(workspace.id, workspace);
    }
  }

  function isObservingGitCwd(cwd: string): boolean {
    const target = cwdTargets.get(resolve(cwd));
    return Boolean(target?.unsubscribeGit);
  }

  return {
    reconcileObservers(nextWorkspaces) {
      const retainedLive = new Map<string, ObservedWorkspaceInput>();
      for (const workspace of nextWorkspaces) {
        retainedLive.set(workspace.id, workspace);
      }
      for (const workspace of retainedLive.values()) {
        syncObserver(workspace.workspaceDirectory, {
          isGit: workspace.workspaceKind !== "directory",
          workspaceId: workspace.id,
        });
      }
      for (const workspaceId of Array.from(workspaces.keys())) {
        if (!retainedLive.has(workspaceId)) {
          removeForWorkspaceId(workspaceId);
        }
      }
    },
    syncObservers,
    recordDescriptorState(workspaceId, nextWorkspace) {
      const state = workspaces.get(workspaceId);
      const newBranchName = nextWorkspace?.gitRuntime?.currentBranch;
      if (state?.isGit && onBranchChanged && newBranchName !== undefined) {
        if (newBranchName !== state.lastBranchName) {
          onBranchChanged(workspaceId, state.lastBranchName, newBranchName);
        }
      }
      rememberDescriptorState(workspaceId, nextWorkspace);
    },

    handleBranchSnapshot,

    isObservingCwd(cwd: string): boolean {
      return cwdTargets.has(resolve(cwd));
    },

    isObservingGitCwd,

    getMetrics() {
      let watchedDirectoryCount = 0;
      let subscriptionCount = 0;
      for (const target of cwdTargets.values()) {
        if (target.gitWorkspaceIds.size > 0) watchedDirectoryCount += 1;
        if (target.unsubscribeGit) subscriptionCount += 1;
      }
      let workspaceRecordCount = 0;
      for (const state of workspaces.values()) {
        if (state.isGit) workspaceRecordCount += 1;
      }
      return {
        watchedDirectoryCount,
        workspaceRecordCount,
        subscriptionCount,
      };
    },

    removeForWorkspaceId,

    dispose() {
      for (const target of cwdTargets.values()) {
        target.unsubscribeGit?.();
      }
      cwdTargets.clear();
      workspaces.clear();
    },
  };
}
