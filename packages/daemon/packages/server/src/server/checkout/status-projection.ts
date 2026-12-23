import type { CheckoutStatusResponse } from "@ren/protocol/messages";
import type { WorkspaceGitRuntimeSnapshot } from "../workspace-git-service.js";

// A bare "main" can resolve to a local branch that is behind the remote, so a base that is a remote
// branch is named by its tracking ref.
function wireBaseRef(
  git: Pick<WorkspaceGitRuntimeSnapshot["git"], "baseRef" | "comparisonBaseRef">,
): string | null {
  return git.comparisonBaseRef?.startsWith("refs/remotes/")
    ? git.comparisonBaseRef
    : (git.baseRef ?? null);
}

export function buildCheckoutStatusPayloadFromSnapshot({
  cwd,
  requestId,
  snapshot,
}: {
  cwd: string;
  requestId: string;
  snapshot: WorkspaceGitRuntimeSnapshot;
}): CheckoutStatusResponse["payload"] {
  if (!snapshot.git.isGit) {
    return {
      cwd,
      isGit: false,
      repoRoot: null,
      worktreeRelativeCwd: null,
      currentBranch: null,
      isDirty: null,
      baseRef: null,
      aheadBehind: null,
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      hasRemote: false,
      remoteUrl: null,
      isRenOwnedWorktree: false,
      error: null,
      requestId,
    };
  }

  if (snapshot.git.repoRoot === null || snapshot.git.isDirty === null) {
    throw new Error("Workspace git snapshot is missing required checkout status fields");
  }

  if (snapshot.git.isRenOwnedWorktree) {
    if (snapshot.git.mainRepoRoot === null || snapshot.git.baseRef === null) {
      throw new Error("Workspace git snapshot is missing required worktree status fields");
    }

    return {
      cwd,
      isGit: true,
      repoRoot: snapshot.git.repoRoot,
      mainRepoRoot: snapshot.git.mainRepoRoot,
      worktreeRelativeCwd: snapshot.git.worktreeRelativeCwd,
      currentBranch: snapshot.git.currentBranch ?? null,
      isDirty: snapshot.git.isDirty,
      baseRef: wireBaseRef(snapshot.git) ?? snapshot.git.baseRef,
      baseRefExact: snapshot.git.baseRefExact,
      comparisonBaseRef: snapshot.git.comparisonBaseRef,
      defaultBaseRef: snapshot.git.defaultBaseRef,
      baseRefBranch: snapshot.git.baseRefBranch,
      aheadBehind: snapshot.git.aheadBehind ?? null,
      upstreamRef: snapshot.git.upstreamRef ?? null,
      aheadOfOrigin: snapshot.git.aheadOfOrigin ?? null,
      behindOfOrigin: snapshot.git.behindOfOrigin ?? null,
      upstreamState: snapshot.git.upstreamState,
      hasRemote: snapshot.git.hasRemote,
      pullRemote: snapshot.git.pullRemote,
      pushRemote: snapshot.git.pushRemote,
      firstPushRemote: snapshot.git.firstPushRemote,
      remoteUrl: snapshot.git.remoteUrl,
      isRenOwnedWorktree: true,
      error: null,
      requestId,
    };
  }

  return {
    cwd,
    isGit: true,
    repoRoot: snapshot.git.repoRoot,
    mainRepoRoot: snapshot.git.mainRepoRoot,
    worktreeRelativeCwd: snapshot.git.worktreeRelativeCwd,
    currentBranch: snapshot.git.currentBranch ?? null,
    isDirty: snapshot.git.isDirty,
    baseRef: wireBaseRef(snapshot.git),
    baseRefExact: snapshot.git.baseRefExact,
    comparisonBaseRef: snapshot.git.comparisonBaseRef,
    defaultBaseRef: snapshot.git.defaultBaseRef,
    baseRefBranch: snapshot.git.baseRefBranch,
    aheadBehind: snapshot.git.aheadBehind ?? null,
    upstreamRef: snapshot.git.upstreamRef ?? null,
    aheadOfOrigin: snapshot.git.aheadOfOrigin ?? null,
    behindOfOrigin: snapshot.git.behindOfOrigin ?? null,
    upstreamState: snapshot.git.upstreamState,
    hasRemote: snapshot.git.hasRemote,
    pullRemote: snapshot.git.pullRemote,
    pushRemote: snapshot.git.pushRemote,
    firstPushRemote: snapshot.git.firstPushRemote,
    remoteUrl: snapshot.git.remoteUrl,
    isRenOwnedWorktree: false,
    error: null,
    requestId,
  };
}
