import type { WorkspaceSetupSnapshot } from "@ren/protocol/messages";
import type { DaemonClient } from "@ren/client/internal/daemon-client";

export async function readWorkspaceSetup(
  client: DaemonClient,
  workspaceId: string,
): Promise<WorkspaceSetupSnapshot | null> {
  const observation = client.observeWorkspaceSetup(workspaceId);
  try {
    return (await observation.ready).snapshot;
  } finally {
    await observation.release();
  }
}
