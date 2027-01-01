import type { RenApi } from "../daemon/domain";
import type { AdminClient } from "../daemon/client";
import {
  archiveWorktreeSafely,
  type ArchiveConfirm,
  type SafeArchiveClient,
} from "./archiveWarnings";

export interface WorktreeArchiveClient extends SafeArchiveClient {
  agents: Pick<RenApi["agents"], "list">;
  terminals: Pick<RenApi["terminals"], "list">;
  isActive: (worktreeId: string) => Promise<boolean>;
  isConnectionLost: (err: unknown) => boolean;
  subscribeConnectionStatus: AdminClient["subscribeConnectionStatus"];
}

async function untilReconnected(
  client: WorktreeArchiveClient,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  let unsubscribe = () => {};
  let cancel = () => {};
  try {
    return await new Promise<boolean>((resolve) => {
      cancel = () => resolve(false);
      signal?.addEventListener("abort", cancel);
      unsubscribe = client.subscribeConnectionStatus(({ status }) => {
        if (status === "connected") resolve(true);
        else if (status === "disposed") resolve(false);
      });
    });
  } finally {
    signal?.removeEventListener("abort", cancel);
    unsubscribe();
  }
}

async function isEmptyWorktree(
  client: WorktreeArchiveClient,
  worktreeId: string,
): Promise<boolean> {
  const [threads, terminals] = await Promise.all([
    client.agents.list({ filter: { workspaceId: worktreeId, includeBackground: true } }),
    client.terminals.list({ workspaceId: worktreeId }),
  ]);
  if (terminals.entries.length > 0 || threads.pageInfo.hasMore) return false;
  return !threads.entries.some(
    ({ agent }) =>
      !agent.background || agent.status === "running" || agent.status === "initializing",
  );
}

export async function archiveWorktreeIfEmpty(
  client: WorktreeArchiveClient,
  worktreeId: string,
  guard: { name: string; confirm: ArchiveConfirm; signal?: AbortSignal },
): Promise<void> {
  let reconnected = false;
  const canArchive = async () =>
    !guard.signal?.aborted &&
    (await isEmptyWorktree(client, worktreeId)) &&
    (!reconnected || (await client.isActive(worktreeId))) &&
    !guard.signal?.aborted;
  do {
    try {
      if (!(await canArchive())) return;
      await archiveWorktreeSafely({
        client,
        worktreeId,
        name: guard.name,
        confirm: guard.confirm,
        canArchive,
      });
      return;
    } catch (err) {
      if (!client.isConnectionLost(err)) throw err;
    }
    reconnected = await untilReconnected(client, guard.signal);
  } while (reconnected);
}
