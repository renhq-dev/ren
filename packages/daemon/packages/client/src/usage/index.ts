import type { UsageReportEntry } from "@ren/protocol/messages";
import {
  assertOneUsageSelector,
  // The core module, not `daemon-client.js`: that one carries the strict codec, which lean entry
  // points must not load.
  type DaemonClientCore,
} from "../daemon-client-core.js";
import { requireHostFeature } from "../host-features/index.js";
import { toRequestOptions, type RenRequestOptions } from "../request-options/index.js";

/** One account's usage, as the host last reported it. */
export type RenUsageReportEntry = UsageReportEntry;

interface RenUsageListBaseOptions extends RenRequestOptions {
  /** Skips the host's cache. */
  forceRefresh?: boolean;
  /** Called with each report as it arrives, before the list resolves. */
  onReport?: (report: RenUsageReportEntry) => void;
}

/** Selects the host's own accounts, one agent's accounts, or reports by ID. */
export type RenUsageListOptions = RenUsageListBaseOptions &
  ({ agentId?: string; reportIds?: never } | { agentId?: never; reportIds?: string[] });

export interface RenUsageActions {
  list(options?: RenUsageListOptions): Promise<{ reports: RenUsageReportEntry[] }>;
}

/** @package */
export function createUsageActions(client: DaemonClientCore): RenUsageActions {
  return {
    list: async (options) => {
      // Checked before the host's features, so every host gives an untyped caller the same error.
      assertOneUsageSelector(options);
      requireHostFeature(client, "usageSources", "Update the host to see usage.");
      const { reports } = await client.listUsageReports(
        {
          ...toRequestOptions(options),
          agentId: options?.agentId,
          reportIds: options?.reportIds,
          forceRefresh: options?.forceRefresh,
        },
        options?.onReport,
      );
      return { reports };
    },
  };
}
