import { describe, expect, test } from "vitest";

import { CheckoutStatusResponseSchema } from "@ren/protocol/messages";
import type { WorkspaceGitRuntimeSnapshot } from "../workspace-git-service.js";
import { buildCheckoutStatusPayloadFromSnapshot } from "./status-projection.js";

describe("checkout status projection", () => {
  test("publishes the repository default and the branch the worktree base stands for", () => {
    const snapshot: WorkspaceGitRuntimeSnapshot = {
      cwd: "/repo/.ren-daemon/worktrees/on-main",
      git: {
        isGit: true,
        repoRoot: "/repo/.ren-daemon/worktrees/on-main",
        mainRepoRoot: "/repo",
        worktreeRelativeCwd: "",
        currentBranch: "main",
        remoteUrl: "git@github.com:acme/repo.git",
        isRenOwnedWorktree: true,
        isDirty: false,
        baseRef: "main",
        baseRefExact: "refs/remotes/origin/main",
        defaultBaseRef: "refs/remotes/origin/main",
        baseRefBranch: { branch: "main", remote: "origin", isCurrent: true },
        aheadBehind: null,
        upstreamRef: "refs/remotes/origin/main",
        aheadOfOrigin: 0,
        behindOfOrigin: 0,
        hasRemote: true,
        diffStat: null,
      },
    };

    const payload = buildCheckoutStatusPayloadFromSnapshot({
      cwd: snapshot.cwd,
      requestId: "req-1",
      snapshot,
    });

    expect(
      CheckoutStatusResponseSchema.parse({ type: "checkout_status_response", payload }).payload,
    ).toMatchObject({
      defaultBaseRef: "refs/remotes/origin/main",
      baseRefBranch: { branch: "main", remote: "origin", isCurrent: true },
    });
  });

  test.each([
    { comparisonBaseRef: "refs/remotes/origin/main", baseRef: "refs/remotes/origin/main" },
    { comparisonBaseRef: "refs/heads/main", baseRef: "main" },
    { comparisonBaseRef: undefined, baseRef: "main" },
  ])("names a base that is $comparisonBaseRef as $baseRef", ({ comparisonBaseRef, baseRef }) => {
    for (const isRenOwnedWorktree of [true, false]) {
      const snapshot = {
        cwd: "/repo",
        git: {
          isGit: true,
          repoRoot: "/repo",
          mainRepoRoot: "/main",
          worktreeRelativeCwd: "",
          currentBranch: "feature",
          remoteUrl: null,
          isRenOwnedWorktree,
          isDirty: false,
          baseRef: "main",
          comparisonBaseRef,
          aheadBehind: null,
          upstreamRef: null,
          aheadOfOrigin: null,
          behindOfOrigin: null,
          hasRemote: true,
          diffStat: null,
        },
      } as WorkspaceGitRuntimeSnapshot;

      expect(
        buildCheckoutStatusPayloadFromSnapshot({ cwd: "/repo", requestId: "r", snapshot }).baseRef,
      ).toBe(baseRef);
    }
  });

  test("projects worktreeRelativeCwd onto the checkout status wire payload", () => {
    const snapshot: WorkspaceGitRuntimeSnapshot = {
      cwd: "/symlink/repo/packages/foo",
      git: {
        isGit: true,
        repoRoot: "/real/repo",
        mainRepoRoot: null,
        worktreeRelativeCwd: "packages/foo",
        currentBranch: "main",
        remoteUrl: null,
        isRenOwnedWorktree: false,
        isDirty: false,
        baseRef: null,
        aheadBehind: null,
        upstreamRef: null,
        aheadOfOrigin: null,
        behindOfOrigin: null,
        upstreamState: "none",
        hasRemote: false,
        pullRemote: null,
        pushRemote: null,
        firstPushRemote: null,
        diffStat: null,
      },
    };

    const payload = buildCheckoutStatusPayloadFromSnapshot({
      cwd: snapshot.cwd,
      requestId: "req-1",
      snapshot,
    });

    expect(
      CheckoutStatusResponseSchema.parse({ type: "checkout_status_response", payload }).payload,
    ).toMatchObject({
      worktreeRelativeCwd: "packages/foo",
    });
  });
});
