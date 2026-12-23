import type pino from "pino";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import type { WorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { DiffSubscriptions, type CommitFileRead } from "./diff/index.js";

export interface CheckoutDiffMetrics {
  checkoutDiffTargetCount: number;
  checkoutDiffSubscriptionCount: number;
  checkoutDiffWatcherCount: number;
  checkoutDiffFallbackRefreshTargetCount: number;
}
export class CheckoutDiffManager {
  readonly streams: DiffSubscriptions;
  constructor(options: {
    logger: pino.Logger;
    workspaceGitService: Pick<WorkspaceGitService, "requestWorkingTreeWatch">;
    workspaceRuntimeStore: WorkspaceRuntimeStore;
  }) {
    this.streams = new DiffSubscriptions(
      options.workspaceGitService,
      options.logger.child({ module: "checkout-diff" }),
    );
  }
  readCommitFile(input: CommitFileRead) {
    return this.streams.readCommitFile(input);
  }
  getMetrics(): CheckoutDiffMetrics {
    const metrics = this.streams.getMetrics();
    return {
      checkoutDiffTargetCount: metrics.targets,
      checkoutDiffSubscriptionCount: metrics.subscriptions,
      checkoutDiffWatcherCount: metrics.metadataObservers,
      checkoutDiffFallbackRefreshTargetCount: metrics.fallbackTargets,
    };
  }
  async dispose(): Promise<void> {
    await this.streams.close();
  }
}

