import type { ArchivedWorkspacePayload, WorkspaceRecoveryState } from "@ren/protocol/messages";
import type { DaemonClient } from "../daemon-client.js";
import { requireHostFeature } from "../host-features/index.js";
import { toRequestOptions, type RenRequestOptions } from "../request-options/index.js";

/** Whether an archived workspace can be restored, and what restoring it does. */
export type RenWorkspaceRecoveryState = WorkspaceRecoveryState;
export type RenArchivedWorkspace = ArchivedWorkspacePayload;

export interface RenWorkspaceArchivedListOptions extends RenRequestOptions {
  /** Page size, at most 200. Defaults to 50. */
  limit?: number;
  query?: string;
  workspaceId?: string;
  includeBackground?: boolean;
  /** Returns rows archived before this one. Pass the last row of the previous page. */
  before?: { archivedAt: string; workspaceId: string };
  signal?: AbortSignal;
}

export interface RenWorkspaceArchivedListResult {
  /** Latest archive first. */
  workspaces: RenArchivedWorkspace[];
  hasMore: boolean;
}

const DEFAULT_ARCHIVED_PAGE_SIZE = 50;

export async function listArchivedWorkspaces(
  client: DaemonClient,
  options: RenWorkspaceArchivedListOptions = {},
): Promise<RenWorkspaceArchivedListResult> {
  const { requestId, timeoutMs, limit = DEFAULT_ARCHIVED_PAGE_SIZE, ...query } = options;
  // COMPAT(workspaceArchiveList): added in v0.21.0, remove gate after 2027-06-07.
  requireHostFeature(
    client,
    "workspaceArchiveList",
    "Update the host to list archived workspaces.",
  );
  return client.listArchivedWorkspaces({ ...query, limit, timeout: timeoutMs }, requestId);
}

export async function inspectWorkspaceRecovery(
  client: DaemonClient,
  workspaceId: string,
  options?: RenRequestOptions,
): Promise<RenWorkspaceRecoveryState> {
  requireWorkspaceRecovery(client);
  const { requestId, timeout } = toRequestOptions(options);
  return client.inspectWorkspaceRecovery(workspaceId, requestId, timeout);
}

export async function restoreWorkspace(
  client: DaemonClient,
  workspaceId: string,
  options?: RenRequestOptions,
): Promise<void> {
  requireWorkspaceRecovery(client);
  const { requestId, timeout } = toRequestOptions(options);
  await client.restoreWorkspace(workspaceId, requestId, timeout);
}

function requireWorkspaceRecovery(client: DaemonClient): void {
  // COMPAT(workspaceRecovery): added in v0.1.105, remove gate after 2027-01-11.
  requireHostFeature(client, "workspaceRecovery", "Update the host to restore workspaces.");
}
