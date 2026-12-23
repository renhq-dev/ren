import { resolve } from "node:path";
import {
  getWorkspaceStateBucketPriority,
  type WorkspaceStateBucket,
} from "@ren/protocol/agent-state-bucket";
import type { WorkspaceDescriptorPayload } from "../../messages.js";
import {
  compareWorkspaceObservationPriority,
  latestWorkspaceActivityMs,
  type WorkspaceObservationPriorityInput,
} from "../../workspace-directory.js";

export const ACTIVE_WORKSPACE_POLICY_DEFAULTS = {
  /** Explicit checkout/mutation demand keeps a workspace live-watched this long without focus. */
  demandLeaseMs: 5 * 60_000,
  /** Maximum concurrent low-priority one-shot Git refreshes per session. */
  oneShotRefreshConcurrency: 2,
} as const;

export interface ActiveWorkspaceCandidate extends WorkspaceObservationPriorityInput {
  id: string;
  workspaceDirectory: string;
  workspaceKind: WorkspaceDescriptorPayload["workspaceKind"];
  /**
   * True when any active agent or working terminal in this workspace is currently running,
   * even if a higher-priority display bucket (`needs_input`, `failed`) masks `status`.
   */
  hasRunningActivity?: boolean;
  /**
   * True when the workspace already has an authoritative hydrated snapshot, or is currently
   * suppressed from ambient hydration in this session (e.g. awaiting transient retry backoff or
   * after a fatal non-retryable refresh failure).
   */
  hasHydratedSnapshot?: boolean;
  /**
   * True when the workspace recently exited Mode 1 live watch and needs one forced
   * background read to pick up commits pushed right before exit.
   */
  needsForcedRefresh?: boolean;
}

export interface WorkspaceObservationPlanInput {
  candidates: Iterable<ActiveWorkspaceCandidate>;
  /** Directly viewed, subscribed, or recently demanded workspace IDs. */
  demandedWorkspaceIds: ReadonlySet<string>;
  /** Directly subscribed or recently demanded workspace directories (resolved paths). */
  demandedCwds?: ReadonlySet<string>;
}

export interface WorkspaceObservationPlan {
  /**
   * Mode 1 (Full Live Watch, uncapped): workspaces that hold working-tree + `.git` + `ren.json`
   * watches. Covers directly demanded workspaces and foreground running workspaces.
   */
  liveWatch: ActiveWorkspaceCandidate[];
  /**
   * Mode 2 (Prioritized One-Shot Refresh, zero persistent watchers): unwatched foreground Git
   * workspaces that need one-shot Git hydration (or a forced post-live-watch flush),
   * deduplicated by resolved directory.
   */
  oneShotRefresh: ActiveWorkspaceCandidate[];
}

const ATTENTION_REFRESH_BUCKETS: ReadonlySet<WorkspaceStateBucket> = new Set([
  "needs_input",
  "failed",
  "waiting",
  "attention",
]);

function isCandidateDemanded(
  candidate: ActiveWorkspaceCandidate,
  demandedWorkspaceIds: ReadonlySet<string>,
  demandedCwds: ReadonlySet<string> | undefined,
): boolean {
  if (demandedWorkspaceIds.has(candidate.id)) {
    return true;
  }
  if (!demandedCwds || demandedCwds.size === 0) {
    return false;
  }
  return demandedCwds.has(resolve(candidate.workspaceDirectory));
}

function isCandidateActivelyRunning(candidate: ActiveWorkspaceCandidate): boolean {
  return candidate.status === "running" || candidate.hasRunningActivity === true;
}

function isAttentionRefreshCandidate(
  candidate: ActiveWorkspaceCandidate,
): candidate is ActiveWorkspaceCandidate & { status: WorkspaceStateBucket } {
  return candidate.status !== undefined && ATTENTION_REFRESH_BUCKETS.has(candidate.status);
}

function compareRecencyDescending(
  left: ActiveWorkspaceCandidate,
  right: ActiveWorkspaceCandidate,
): number {
  const leftActivity = latestWorkspaceActivityMs(left);
  const rightActivity = latestWorkspaceActivityMs(right);
  if (leftActivity !== rightActivity) {
    return rightActivity - leftActivity;
  }
  return left.id.localeCompare(right.id);
}

function compareLiveWatchOrder(
  left: ActiveWorkspaceCandidate,
  right: ActiveWorkspaceCandidate,
): number {
  const priorityOrder = compareWorkspaceObservationPriority(left, right);
  if (priorityOrder !== 0) {
    return priorityOrder;
  }
  return left.id.localeCompare(right.id);
}

/**
 * Orders Mode 2 one-shot refresh candidates so the highest-value sidebar rows hydrate first:
 * 1. Workspaces needing a forced post-live-watch flush (just exited running/demanded)
 * 2. Attention / paused workspaces (`needs_input`, `failed`, `waiting`, `attention`)
 * 3. Pinned workspaces (`pinnedAt != null`)
 * 4. Recently active and remaining foreground workspaces (descending by `latestWorkspaceActivityMs`)
 */
export function compareOneShotRefreshPriority(
  left: ActiveWorkspaceCandidate,
  right: ActiveWorkspaceCandidate,
): number {
  const forcedOrder = Number(!left.needsForcedRefresh) - Number(!right.needsForcedRefresh);
  if (forcedOrder !== 0) {
    return forcedOrder;
  }

  const leftAttention = isAttentionRefreshCandidate(left);
  const rightAttention = isAttentionRefreshCandidate(right);
  if (leftAttention !== rightAttention) {
    return leftAttention ? -1 : 1;
  }

  if (leftAttention && rightAttention) {
    const leftBucket = getWorkspaceStateBucketPriority(left.status);
    const rightBucket = getWorkspaceStateBucketPriority(right.status);
    if (leftBucket !== rightBucket) {
      return leftBucket - rightBucket;
    }
  }

  const pinnedOrder = Number(!left.pinnedAt) - Number(!right.pinnedAt);
  if (pinnedOrder !== 0) {
    return pinnedOrder;
  }

  return compareRecencyDescending(left, right);
}

/**
 * Splits workspace candidates into two modes:
 * - Mode 1 (`liveWatch`, uncapped): directly demanded workspaces and foreground running workspaces.
 * - Mode 2 (`oneShotRefresh`, prioritized, zero persistent watchers): unwatched foreground Git
 *   workspaces that need initial hydration or a forced post-live-watch flush.
 */
export function planWorkspaceObservation(
  input: WorkspaceObservationPlanInput,
): WorkspaceObservationPlan {
  const { demandedWorkspaceIds, demandedCwds } = input;

  const demanded: ActiveWorkspaceCandidate[] = [];
  const running: ActiveWorkspaceCandidate[] = [];
  const refreshCandidates: ActiveWorkspaceCandidate[] = [];
  const liveGitCwds = new Set<string>();
  const seenIds = new Set<string>();

  for (const candidate of input.candidates) {
    if (seenIds.has(candidate.id)) {
      continue;
    }
    seenIds.add(candidate.id);

    const resolvedCwd = resolve(candidate.workspaceDirectory);
    if (isCandidateDemanded(candidate, demandedWorkspaceIds, demandedCwds)) {
      demanded.push(candidate);
      if (candidate.workspaceKind !== "directory") {
        liveGitCwds.add(resolvedCwd);
      }
      continue;
    }

    if (candidate.background) {
      continue;
    }

    if (isCandidateActivelyRunning(candidate)) {
      running.push(candidate);
      if (candidate.workspaceKind !== "directory") {
        liveGitCwds.add(resolvedCwd);
      }
      continue;
    }

    if (candidate.workspaceKind === "directory") {
      continue;
    }

    if (!candidate.hasHydratedSnapshot || candidate.needsForcedRefresh) {
      refreshCandidates.push(candidate);
    }
  }

  demanded.sort(compareLiveWatchOrder);
  running.sort(compareLiveWatchOrder);
  refreshCandidates.sort(compareOneShotRefreshPriority);

  const oneShotRefresh: ActiveWorkspaceCandidate[] = [];
  const queuedCwds = new Set<string>();
  for (const candidate of refreshCandidates) {
    const resolvedCwd = resolve(candidate.workspaceDirectory);
    if (liveGitCwds.has(resolvedCwd) || queuedCwds.has(resolvedCwd)) {
      continue;
    }
    queuedCwds.add(resolvedCwd);
    oneShotRefresh.push(candidate);
  }

  return {
    liveWatch: [...demanded, ...running],
    oneShotRefresh,
  };
}
