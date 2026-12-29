import { isAbsolute } from "node:path";
import type {
  BranchSuggestionsRequest,
  CheckoutCommitsListRequest,
  CheckoutCommitFileDiffRequest,
  CheckoutStatusRequest,
  SessionOutboundMessage,
} from "../../messages.js";
import { toCheckoutError } from "../../checkout-git-utils.js";
import { buildCheckoutStatusPayloadFromSnapshot } from "../../checkout/status-projection.js";
import type { WorkspaceGitService } from "../../workspace-git-service.js";
import { assertSafeGitRef } from "../../worktree-session.js";
import { listCheckoutCommits } from "../../../utils/checkout-git.js";
import { expandTilde } from "../../../utils/path.js";

export interface CheckoutSessionHost {
  emit(msg: SessionOutboundMessage): void;
  isWorkspaceObserved(cwd: string): boolean;
  noteWorkspaceDemand(cwd: string, options?: { ensureObserved?: boolean }): Promise<void> | void;
  isPathAllowed?(cwd: string): boolean;
}

export interface CheckoutDiffSubscriber {
  readCommitFile: import("../../diff/index.js").DiffSubscriptions["readCommitFile"];
}

export interface CheckoutSessionOptions {
  host: CheckoutSessionHost;
  workspaceGitService: WorkspaceGitService;
  checkoutDiffManager: CheckoutDiffSubscriber;
  renHome: string;
  worktreesRoot: string | undefined;
}

/** A client's read-only checkout view: status, commits, commit file diffs and branch suggestions. */
export class CheckoutSession {
  private readonly host: CheckoutSessionHost;
  private readonly workspaceGitService: WorkspaceGitService;
  private readonly checkoutDiffManager: CheckoutDiffSubscriber;
  private readonly renHome: string;
  private readonly worktreesRoot: string | undefined;

  constructor(options: CheckoutSessionOptions) {
    this.host = options.host;
    this.workspaceGitService = options.workspaceGitService;
    this.checkoutDiffManager = options.checkoutDiffManager;
    this.renHome = options.renHome;
    this.worktreesRoot = options.worktreesRoot;
  }

  async handleStatusRequest(msg: CheckoutStatusRequest): Promise<void> {
    const { cwd, requestId } = msg;
    const resolvedCwd = expandTilde(cwd);

    try {
      const wasLiveObserved = this.host.isWorkspaceObserved(resolvedCwd);
      await this.host.noteWorkspaceDemand(resolvedCwd, { ensureObserved: !wasLiveObserved });
      const snapshot = wasLiveObserved
        ? await this.workspaceGitService.getSnapshot(resolvedCwd)
        : await this.workspaceGitService.getSnapshot(resolvedCwd, {
            force: true,
            reason: "checkout-status-catchup",
          });
      this.host.emit({
        type: "checkout_status_response",
        payload: buildCheckoutStatusPayloadFromSnapshot({
          cwd,
          requestId,
          snapshot,
        }),
      });
    } catch (error) {
      this.host.emit({
        type: "checkout_status_response",
        payload: {
          cwd,
          isGit: false,
          repoRoot: null,
          currentBranch: null,
          isDirty: null,
          baseRef: null,
          aheadBehind: null,
          aheadOfOrigin: null,
          behindOfOrigin: null,
          hasRemote: false,
          remoteUrl: null,
          isRenOwnedWorktree: false,
          error: toCheckoutError(error),
          requestId,
        },
      });
    }
  }

  async handleCommitsListRequest(msg: CheckoutCommitsListRequest): Promise<void> {
    const { cwd, requestId } = msg;

    try {
      const { baseRef, commits } = await listCheckoutCommits({
        cwd: expandTilde(cwd),
        context: { renHome: this.renHome, worktreesRoot: this.worktreesRoot },
      });
      this.host.emit({
        type: "checkout.commits.list.response",
        payload: { cwd, baseRef, commits, error: null, requestId },
      });
    } catch (error) {
      this.host.emit({
        type: "checkout.commits.list.response",
        payload: { cwd, baseRef: null, commits: [], error: toCheckoutError(error), requestId },
      });
    }
  }

  async handleCommitFileDiffRequest(
    msg: CheckoutCommitFileDiffRequest,
    signal: AbortSignal,
  ): Promise<void> {
    const { cwd, sha, path, requestId } = msg;

    try {
      assertSafeGitRef(sha, "commit");
      if (path.length === 0 || isAbsolute(path) || path.split(/[\\/]/).includes("..")) {
        throw new Error(`Invalid path: ${path}`);
      }
      const file = await this.checkoutDiffManager.readCommitFile({
        cwd: expandTilde(cwd),
        sha,
        path,
        ignoreWhitespace: msg.ignoreWhitespace,
        signal,
      });
      this.host.emit({
        type: "checkout.commits.file_diff.response",
        payload: { cwd, sha, path, file, error: null, requestId },
      });
    } catch (error) {
      this.host.emit({
        type: "checkout.commits.file_diff.response",
        payload: { cwd, sha, path, file: null, error: toCheckoutError(error), requestId },
      });
    }
  }

  async handleBranchSuggestionsRequest(msg: BranchSuggestionsRequest): Promise<void> {
    const { cwd, query, limit, refMode, requestId } = msg;

    try {
      const resolvedCwd = expandTilde(cwd);
      const branchDetails = await this.workspaceGitService.suggestBranchesForCwd(resolvedCwd, {
        query,
        limit,
        refMode,
      });
      this.host.emit({
        type: "branch_suggestions_response",
        payload: {
          branches: branchDetails.map((branch) => branch.name),
          branchDetails,
          error: null,
          requestId,
        },
      });
    } catch (error) {
      this.host.emit({
        type: "branch_suggestions_response",
        payload: {
          branches: [],
          branchDetails: [],
          error: error instanceof Error ? error.message : String(error),
          requestId,
        },
      });
    }
  }
}
