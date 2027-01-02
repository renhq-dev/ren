import type { SwarmRun } from "@ren/protocol/ren/swarm";
import { createMemo, createSignal, type Accessor } from "solid-js";
import type { HostId } from "../daemon/hostRef";
import { createGitHistoryStore } from "../git/gitHistory";
import { createLocationDiffStore, type ChangesView, type GitTab } from "../git/locationDiff";
import type { DaemonStore, RenDaemonClient } from "../daemon/daemon";

type SwarmGitClient = Pick<RenDaemonClient, "observeDiff"> & {
  git: Pick<RenDaemonClient["git"], "listCheckoutCommits" | "getCommitFileDiff">;
};

type SwarmGitDaemon = Pick<DaemonStore, "connState" | "epochForHost"> & {
  getClientForHost: (hostId: HostId | null) => SwarmGitClient | null;
};

export function createSwarmGit(
  daemon: SwarmGitDaemon,
  hostId: HostId | null,
  run: Accessor<SwarmRun>,
) {
  const [view, setView] = createSignal<ChangesView | null>(null);
  const client = createMemo(() => daemon.getClientForHost(hostId));
  const cwd = createMemo(() => run().worktree);
  const checkout = { cwd, hostId: () => hostId };
  const connState = createMemo(() => {
    const state = daemon.connState();
    const disconnected = "reconnecting";
    return state === "connected" && !client() ? disconnected : state;
  });
  const diff = createLocationDiffStore({
    ...checkout,
    client,
    clientEpoch: () => daemon.epochForHost(hostId),
    connState,
    enabled: () => view() !== null,
    includeBodies: () => view()?.tab === "changes",
    baseRef: () => run().baseCommit,
  });
  const history = createGitHistoryStore({
    ...checkout,
    client: () => client()?.git ?? null,
    connected: () => daemon.connState() === "connected" && Boolean(client()),
  });
  let trigger: HTMLElement | null = null;
  const open = (tab: GitTab, button: HTMLElement, sha: string | null = null) => {
    trigger = button;
    diff.setMode("branch");
    setView({ tab, path: null, sha });
    void history.load();
  };
  return { view, setView, diff, history, open, returnFocus: () => trigger };
}
