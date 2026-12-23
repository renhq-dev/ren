import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceGitRuntimeSnapshot } from "../../workspace-git-service.js";
import { createGitMutationService } from "./git-mutation-service.js";

const logger = pino({ level: "silent" });

describe("notifyGitMutation", () => {
  it("reports the mutation and force-refreshes the git snapshot", async () => {
    const getSnapshot = vi.fn(async (cwd: string) => ({ cwd }) as WorkspaceGitRuntimeSnapshot);
    const onGitMutation = vi.fn();
    const service = createGitMutationService({
      workspaceGitService: { getSnapshot },
      logger,
      onGitMutation,
    });

    await service.notifyGitMutation("/repo", "rename-branch");

    expect(onGitMutation).toHaveBeenCalledWith("/repo");
    expect(getSnapshot.mock.calls).toEqual([["/repo", { force: true, reason: "rename-branch" }]]);
  });

  it("swallows a snapshot-refresh failure", async () => {
    const service = createGitMutationService({
      workspaceGitService: {
        getSnapshot: async () => {
          throw new Error("snapshot boom");
        },
      },
      logger,
    });

    await expect(service.notifyGitMutation("/repo", "create-worktree")).resolves.toBeUndefined();
  });
});
