import type {
  WorkflowHistory,
  WorkflowRun,
  WorkflowSnapshot,
  WORKFLOWS_PLUGIN_ID,
} from "@ren/protocol/ren/workflows";
import { createEffect, createSignal, type Accessor } from "solid-js";
import { invokeRenRpc } from "../daemon/daemonRpc";
import { parseHostKey } from "../daemon/hostRef";
import { observeHosts } from "../daemon/observeHosts";
import type { PluginHost } from "../daemon/pluginHosts";
import { subscribePlugin } from "../daemon/pluginSubscription";
import { t } from "../i18n/runtime";

const plugin: typeof WORKFLOWS_PLUGIN_ID = "ren-workflows";

export function createWorkflowStore(options: {
  hosts: Accessor<readonly PluginHost[]>;
  primaryHostId: Accessor<string | null>;
  registeredPeers?: Accessor<readonly string[]>;
  connected?: Accessor<boolean>;
}) {
  type State = { available: boolean; runs: WorkflowRun[] };
  const [states, setStates] = createSignal(new Map<string, State>());
  observeHosts(
    () => options.hosts().map((host) => ({ key: host.serverId, ...host })),
    ({ key, client }, current) => {
      const update = (snapshot?: WorkflowSnapshot) => {
        if (current())
          setStates((prev) =>
            new Map(prev).set(key, {
              available: Boolean(snapshot),
              runs: snapshot?.runs ?? prev.get(key)?.runs ?? [],
            }),
          );
      };
      const close = subscribePlugin(client, plugin, {
        onEvent: (event) => update(event as WorkflowSnapshot),
        onUnavailable: () => update(),
      });
      return () => {
        close();
        setStates((prev) => {
          const last = prev.get(key);
          return last ? new Map(prev).set(key, { ...last, available: false }) : prev;
        });
      };
    },
  );
  createEffect(
    () =>
      new Set([
        options.primaryHostId(),
        ...options.hosts().map((h) => h.serverId),
        ...(options.registeredPeers?.() ?? []),
      ]),
    (retained) => {
      setStates((prev) => {
        const next = new Map(prev);
        for (const key of next.keys()) if (!retained.has(key)) next.delete(key);
        return next.size === prev.size ? prev : next;
      });
    },
  );
  const resolve = (host: string | null) => host || options.primaryHostId() || "";
  const state = (host: string | null) => states().get(resolve(host));
  const available = (host: string | null) =>
    Boolean(state(host)?.available && (options.connected?.() ?? true));
  const runsFor = (threadKey: string | null) => {
    if (!threadKey) return [];
    const { hostId, rawId } = parseHostKey(threadKey);
    return state(hostId)?.runs.filter((run) => run.originAgentId === rawId) ?? [];
  };
  const clientFor = (host: string | null) => {
    const match = options.hosts().find((h) => h.serverId === resolve(host));
    if (!match || !available(host)) throw new Error(t("timeline.workflow.unavailable"));
    return match.client;
  };
  const result = async (host: string | null, runId: string) => {
    const client = clientFor(host);
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: WorkflowHistory = await invokeRenRpc(client, plugin, "get-history", {
        runId,
        cursor,
        limit: 20,
      });
      const entry = page.entries.find((e) => e.kind === "result");
      if (entry) return entry.result;
      cursor = page.nextCursor;
    }
    throw new Error(t("timeline.workflow.unavailable"));
  };
  const stop = async (host: string | null, runId: string) =>
    invokeRenRpc(clientFor(host), plugin, "stop", { runId });
  const resume = async (host: string | null, runId: string) =>
    invokeRenRpc(clientFor(host), plugin, "resume", { runId });
  return { runsFor, available, result, stop, resume };
}

export type WorkflowStore = ReturnType<typeof createWorkflowStore>;
