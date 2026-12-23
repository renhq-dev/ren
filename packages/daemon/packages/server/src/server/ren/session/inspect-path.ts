import { getErrorMessage } from "@ren/protocol/error-utils";
import type { PathInspectRequest, PathInspectResponse } from "@ren/protocol/messages";
import { DAEMON_STATE_ACCESS_MESSAGE, type DaemonStateGuard } from "../../daemon-state-guard.js";
import { inspectPath, resolveInspectedPath } from "../../path-inspection.js";
import type { WorkspaceGitService } from "../../workspace-git-service.js";

export async function answerPathInspect(
  { path: requested, requestId }: PathInspectRequest,
  daemonState: Pick<DaemonStateGuard, "reachesDaemonState">,
  git: Pick<WorkspaceGitService, "getCheckout">,
): Promise<PathInspectResponse> {
  let path = requested;
  try {
    path = resolveInspectedPath(requested);
    if (daemonState.reachesDaemonState({ cwd: path })) {
      throw new Error(DAEMON_STATE_ACCESS_MESSAGE);
    }
    const inspection = await inspectPath({ path, getCheckout: (cwd) => git.getCheckout(cwd) });
    return { type: "path.inspect.response", payload: { ...inspection, error: null, requestId } };
  } catch (error) {
    return {
      type: "path.inspect.response",
      payload: {
        path,
        exists: false,
        isDirectory: false,
        isGit: false,
        branch: null,
        repoRoot: null,
        error: getErrorMessage(error),
        requestId,
      },
    };
  }
}
