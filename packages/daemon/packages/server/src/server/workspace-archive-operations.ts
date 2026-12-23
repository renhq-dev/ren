import { resolve } from "node:path";

import type { WorkspaceArchiveWarning } from "@ren/protocol/messages";

import { getRelativePathInsideRoot, normalizePathForIdentity } from "../utils/path.js";
import type { ArchivedWorkspaceResult, ArchiveResult } from "./workspace-archive-service.js";

export type WorkspaceArchiveOutcome =
  | { kind: "archived"; result: ArchivedWorkspaceResult }
  | { kind: "blocked"; warnings: WorkspaceArchiveWarning[] };

export type PendingRecoveryWaitResult = "none" | "settled" | "queued";

type LaneEntry =
  | { kind: "archiving"; force: boolean; done: Promise<WorkspaceArchiveOutcome> }
  | {
      kind: "restoring";
      pendingArchive: Promise<WorkspaceArchiveOutcome> | null;
      done: Promise<void>;
    };

/**
 * Daemon-wide coordinator for workspace archive and restore operations.
 *
 * Per-workspace lanes:
 * - An archive while one runs joins it if both requests use the same removal policy.
 * - A restore while an archive runs waits for the archive, then restores.
 * - An archive while a restore runs waits for it, then archives.
 * - A duplicate restore while recovery runs joins it.
 *
 * Per-checkout gates:
 * - Any archive or recovery mutating the same backing checkout directory (including CLI worktree
 *   archives covering multiple workspace records, and sibling workspaces
 *   sharing one checkout) serializes through `withCheckout` so a restore cannot inspect or unarchive
 *   a checkout while an archive is still deleting it.
 * - Lock order is strictly workspace lane -> checkout gate, preventing deadlocks.
 */
export class WorkspaceArchiveOperations {
  private readonly lanes = new Map<string, LaneEntry>();
  private readonly activeBackingGates = new Set<{ key: string; gate: Promise<void> }>();

  // Project removal can overlap a checkout-scoped archive of the same workspace.
  private readonly archiving = new Map<string, { startedAt: string; count: number }>();

  getArchivingAt(workspaceId: string): string | null {
    return this.archiving.get(workspaceId)?.startedAt ?? null;
  }

  markArchiving(workspaceIds: Iterable<string>, startedAt: string): void {
    for (const id of workspaceIds) {
      const current = this.archiving.get(id);
      if (current) current.count += 1;
      else this.archiving.set(id, { startedAt, count: 1 });
    }
  }

  clearArchiving(workspaceIds: Iterable<string>): void {
    for (const id of workspaceIds) {
      const current = this.archiving.get(id);
      if (!current) continue;
      current.count -= 1;
      if (current.count === 0) this.archiving.delete(id);
    }
  }

  archive(
    workspaceId: string,
    run: () => Promise<ArchiveResult>,
    force = false,
  ): Promise<WorkspaceArchiveOutcome> {
    const current = this.lanes.get(workspaceId);
    if (current?.kind === "archiving") {
      if (current.force === force) return current.done;
      return Promise.reject(
        new Error("An archive with different force settings is already running."),
      );
    }
    const done = (async (): Promise<WorkspaceArchiveOutcome> => {
      await settled(current?.done);
      const result = await run();
      if (result.status === "blocked") {
        return { kind: "blocked", warnings: result.warnings };
      }
      return { kind: "archived", result };
    })();
    this.claim(workspaceId, { kind: "archiving", force, done });
    return done;
  }

  /**
   * Run a workspace recovery restore on the per-workspace lane so concurrent restores
   * across daemon sessions share one outcome and wait for checkout + validation to settle.
   */
  restore(workspaceId: string, run: () => Promise<void>): Promise<void> {
    const current = this.lanes.get(workspaceId);
    if (current?.kind === "restoring") {
      return current.done;
    }
    const pendingArchive = current?.kind === "archiving" ? current.done : null;
    const entry: Extract<LaneEntry, { kind: "restoring" }> = {
      kind: "restoring",
      pendingArchive,
      done: Promise.resolve(),
    };
    entry.done = (async () => {
      if (pendingArchive) {
        await settled(pendingArchive);
        entry.pendingArchive = null;
      }
      await run();
    })();
    this.claim(workspaceId, entry);
    return entry.done;
  }

  /**
   * Read-only wait for any actively running `restore` on this workspace to settle.
   * - `"none"`: no recovery was in flight.
   * - `"settled"`: an active recovery finished.
   * - `"queued"`: a recovery is queued behind an in-flight archive (e.g. running teardown) and
   *   cannot settle until that archive finishes; callers inspecting safety should inspect the
   *   current persisted record without blocking on the prior archive.
   */
  async waitForPendingRecovery(workspaceId: string): Promise<PendingRecoveryWaitResult> {
    let waited = false;
    while (true) {
      const current = this.lanes.get(workspaceId);
      if (current?.kind !== "restoring") {
        return waited ? "settled" : "none";
      }
      if (current.pendingArchive !== null) {
        return "queued";
      }
      waited = true;
      await settled(current.done);
    }
  }

  /**
   * Serialize mutations touching the same or overlapping (ancestor/descendant) backing identity
   * across all daemon callers (UI archive, CLI worktree archive,
   * and recovery restore). Waiting only on already-registered overlapping gates keeps the wait
   * graph strictly acyclic (deadlock-free).
   */
  withBacking<T>(backingKey: string, run: () => Promise<T>): Promise<T> {
    const key = backingKey;
    const waitFor: Promise<void>[] = [];
    for (const active of this.activeBackingGates) {
      if (backingKeysOverlap(active.key, key)) {
        waitFor.push(active.gate);
      }
    }
    let release!: () => void;
    const current = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const gate =
      waitFor.length > 0 ? Promise.all(waitFor.map(settled)).then(() => current) : current;
    const entry = { key, gate };
    this.activeBackingGates.add(entry);
    const cleanup = () => {
      this.activeBackingGates.delete(entry);
    };
    void gate.then(cleanup, cleanup);

    return (async () => {
      if (waitFor.length > 0) {
        await Promise.all(waitFor.map(settled));
      }
      try {
        return await run();
      } finally {
        release();
      }
    })();
  }

  /**
   * Serialize mutations touching the same backing checkout directory across all daemon callers
   * (UI archive, CLI worktree archive, and recovery restore).
   */
  withCheckout<T>(checkoutPath: string, run: () => Promise<T>): Promise<T> {
    return this.withBacking(normalizePathForIdentity(resolve(checkoutPath)), run);
  }

  private claim(workspaceId: string, entry: LaneEntry): void {
    this.lanes.set(workspaceId, entry);
    const release = () => {
      if (this.lanes.get(workspaceId) === entry) this.lanes.delete(workspaceId);
    };
    void (entry.done as Promise<unknown>).then(release, release);
  }
}

function backingKeysOverlap(left: string, right: string): boolean {
  return (
    left === right ||
    getRelativePathInsideRoot(left, right) !== null ||
    getRelativePathInsideRoot(right, left) !== null
  );
}

async function settled(promise: Promise<unknown> | undefined): Promise<void> {
  if (!promise) return;
  try {
    await promise;
  } catch {
    // The earlier request reports its own failure; this one only waits for the lane.
  }
}
