import type { RenAgent } from "@ren/client";
import type { GitTab } from "../git/locationDiff";
import type { SWARM_PLUGIN_ID, SwarmRun } from "@ren/protocol/ren/swarm";
import { createContext, createSignal } from "solid-js";
import { invokeRenRpc } from "../daemon/daemonRpc";
import { hostIdFromKey, parseHostKey, type HostId } from "../daemon/hostRef";
import { createPluginSnapshots, type PluginHosts } from "../daemon/pluginHosts";
import { t } from "../i18n/runtime";

const plugin: typeof SWARM_PLUGIN_ID = "ren-swarm";

export interface SwarmTarget {
  hostId: HostId | null;
  runId: string;
  byKeyboard: boolean;
  trigger: HTMLElement | null;
}

export interface SwarmGitTarget {
  hostId: HostId | null;
  run: SwarmRun;
  tab: GitTab;
  trigger: HTMLElement;
  sha?: string | null;
}

export function createSwarmStore(
  options: PluginHosts,
  threads: () => readonly RenAgent[] = () => [],
) {
  const [gitTarget, setGitTarget] = createSignal<SwarmGitTarget | null>(null);
  const { hostState, clientFor, available, pending } = createPluginSnapshots(options, plugin);
  const [target, setTarget] = createSignal<SwarmTarget | null>(null);
  const open = (
    thread: string,
    runId: string,
    byKeyboard = false,
    trigger: HTMLElement | null = null,
  ) => setTarget({ hostId: hostIdFromKey(thread), runId, byKeyboard, trigger });
  const close = () => setTarget(null);

  const runsFor = (thread: string | null) => {
    if (!thread) return [];
    const { hostId, rawId } = parseHostKey(thread);
    return (
      hostState(hostId)?.snapshot?.runs.filter(
        (run) => run.originAgentId === rawId || run.peers.some((peer) => peer.agentId === rawId),
      ) ?? []
    );
  };
  const peerActivity = (thread: string | null) => {
    if (!thread) return undefined;
    const { hostId, rawId } = parseHostKey(thread);
    for (const run of hostState(hostId)?.snapshot?.runs ?? []) {
      const peer = run.peers.find((item) => item.agentId === rawId);
      if (peer) return peer.activity ?? peer.status;
    }
    return undefined;
  };
  const lookup = (host: string | null, runId: string) =>
    hostState(host)?.snapshot?.runs.find((run) => run.id === runId);
  const client = (host: string | null) => {
    const match = clientFor(host);
    if (!match || !available(host)) throw new Error(t("timeline.swarm.unavailable"));
    return match;
  };
  const stop = async (host: string | null, runId: string) =>
    invokeRenRpc(client(host), plugin, "stop", { runId });
  const postNote = async (host: string | null, runId: string, body: string) =>
    invokeRenRpc(client(host), plugin, "post-note", { runId, body: body.trim() });
  const getMessages = async (host: string | null, runId: string, cursor: number) =>
    invokeRenRpc(client(host), plugin, "get-messages", { runId, cursor, limit: 100 });
  return {
    threads,
    gitTarget,
    setGitTarget,
    runsFor,
    peerActivity,
    lookup,
    pending,
    available,
    stop,
    postNote,
    getMessages,
    target,
    open,
    close,
  };
}

export type SwarmStore = ReturnType<typeof createSwarmStore>;
export const SwarmContext = createContext<SwarmStore | null>(null);
