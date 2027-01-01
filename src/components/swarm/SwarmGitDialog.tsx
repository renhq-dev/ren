import { onSettled, untrack } from "solid-js";
import type { SwarmGitTarget } from "../../lib/swarm/swarmStore";
import { createSwarmGit } from "../../lib/swarm/swarmGit";
import { GitDialog } from "../git/GitDialog";
import type { SwarmEnvironment } from "./environment";

export default function SwarmGitDialog(props: {
  env: SwarmEnvironment;
  target: SwarmGitTarget;
  visible: boolean;
  onClose: () => void;
}) {
  const app = untrack(() => props.env);
  const { hostId, run, tab, trigger, sha } = untrack(() => props.target);
  const git = createSwarmGit(app.daemon, hostId, () => run);
  onSettled(() => {
    git.open(tab, trigger, sha);
  });
  return (
    <GitDialog
      view={props.visible ? git.view() : null}
      diff={git.diff}
      history={git.history}
      branch={run.branch}
      host={app.daemon.hostPool.hostInfoFor(hostId)}
      ahead={0}
      behind={0}
      isMobile={app.mobile()}
      noticeScope="swarm-git"
      getReturnFocusEl={git.returnFocus}
      onViewChange={git.setView}
      onOfflinePaneChange={app.onSwarmGitOfflinePaneChange}
      onClose={props.onClose}
    />
  );
}
