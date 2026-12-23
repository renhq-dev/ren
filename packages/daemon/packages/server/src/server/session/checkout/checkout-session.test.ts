import { describe, expect, it } from "vitest";
import {
  type CheckoutDiffSubscriber,
  CheckoutSession,
  type CheckoutSessionHost,
} from "./checkout-session.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitService,
} from "../../workspace-git-service.js";
import { createNoopWorkspaceGitService } from "../../test-utils/workspace-git-service-stub.js";

function makeCheckoutSession(options?: {
  git?: Partial<WorkspaceGitService>;
  host?: Partial<CheckoutSessionHost>;
}) {
  const emitted: SessionOutboundMessage[] = [];
  const checkoutDiffManager: CheckoutDiffSubscriber = { readCommitFile: async () => null };
  const checkout = new CheckoutSession({
    host: {
      emit: (msg) => emitted.push(msg),
      isWorkspaceObserved: () => true,
      noteWorkspaceDemand: () => {},
      ...options?.host,
    },
    workspaceGitService: createNoopWorkspaceGitService(options?.git),
    checkoutDiffManager,
    renHome: "/tmp/ren-home",
    worktreesRoot: undefined,
  });
  return { checkout, emitted };
}

function createGitSnapshot(
  cwd: string,
  currentBranch: string,
  overrides?: { isDirty?: boolean },
): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: cwd,
      currentBranch,
      remoteUrl: null,
      isRenOwnedWorktree: false,
      isDirty: overrides?.isDirty ?? false,
      baseRef: null,
      aheadBehind: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      hasRemote: false,
      diffStat: null,
    },
  };
}

describe("CheckoutSession", () => {
  describe("status", () => {
    it("emits a checkout status response built from the git snapshot", async () => {
      const { checkout, emitted } = makeCheckoutSession({
        git: { getSnapshot: async () => createGitSnapshot("/repo", "main") },
      });

      await checkout.handleStatusRequest({
        type: "checkout_status_request",
        cwd: "/repo",
        requestId: "r1",
      });

      expect(emitted).toEqual([
        {
          type: "checkout_status_response",
          payload: expect.objectContaining({
            cwd: "/repo",
            requestId: "r1",
            isGit: true,
            currentBranch: "main",
          }),
        },
      ]);
    });

    it("emits an error status response when the git snapshot read fails", async () => {
      const { checkout, emitted } = makeCheckoutSession({
        git: {
          getSnapshot: async () => {
            throw new Error("boom");
          },
        },
      });

      await checkout.handleStatusRequest({
        type: "checkout_status_request",
        cwd: "/repo",
        requestId: "r2",
      });

      expect(emitted).toEqual([
        {
          type: "checkout_status_response",
          payload: expect.objectContaining({
            cwd: "/repo",
            requestId: "r2",
            isGit: false,
            error: { code: "UNKNOWN", message: "boom" },
          }),
        },
      ]);
    });

    it("promotes unobserved workspaces and forces a fresh catch-up read on status request", async () => {
      const demandCalls: Array<{ cwd: string; ensureObserved?: boolean }> = [];
      const snapshotCalls: Array<{ cwd: string; options: unknown }> = [];
      let observed = false;

      const { checkout } = makeCheckoutSession({
        host: {
          isWorkspaceObserved: () => observed,
          noteWorkspaceDemand: (cwd, options) => {
            demandCalls.push({ cwd, ensureObserved: options?.ensureObserved });
            observed = true;
          },
        },
        git: {
          getSnapshot: async (cwd, options) => {
            snapshotCalls.push({ cwd, options });
            return createGitSnapshot(cwd, "caught-up");
          },
        },
      });

      await checkout.handleStatusRequest({
        type: "checkout_status_request",
        cwd: "/repo",
        requestId: "r-cold",
      });
      expect(demandCalls).toEqual([{ cwd: "/repo", ensureObserved: true }]);
      expect(snapshotCalls).toEqual([
        { cwd: "/repo", options: { force: true, reason: "checkout-status-catchup" } },
      ]);

      await checkout.handleStatusRequest({
        type: "checkout_status_request",
        cwd: "/repo",
        requestId: "r-warm",
      });
      expect(demandCalls).toEqual([
        { cwd: "/repo", ensureObserved: true },
        { cwd: "/repo", ensureObserved: false },
      ]);
      expect(snapshotCalls).toEqual([
        { cwd: "/repo", options: { force: true, reason: "checkout-status-catchup" } },
        { cwd: "/repo", options: undefined },
      ]);
    });
  });

  describe("branch suggestions", () => {
    it("emits branch names and details", async () => {
      const { checkout, emitted } = makeCheckoutSession({
        git: {
          suggestBranchesForCwd: async () => [
            { name: "main", committerDate: 1, hasLocal: true, hasRemote: true },
            { name: "dev", committerDate: 2, hasLocal: true, hasRemote: false },
          ],
        },
      });

      await checkout.handleBranchSuggestionsRequest({
        type: "branch_suggestions_request",
        cwd: "/repo",
        requestId: "r6",
      });

      expect(emitted).toEqual([
        {
          type: "branch_suggestions_response",
          payload: {
            branches: ["main", "dev"],
            branchDetails: [
              { name: "main", committerDate: 1, hasLocal: true, hasRemote: true },
              { name: "dev", committerDate: 2, hasLocal: true, hasRemote: false },
            ],
            error: null,
            requestId: "r6",
          },
        },
      ]);
    });
  });
});
