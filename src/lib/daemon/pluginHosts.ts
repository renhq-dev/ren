import { createMemo, type Accessor } from "solid-js";
import type { createDaemonStore } from "./daemon";
import type { PluginRpcClient } from "./pluginSubscription";

export interface PluginHost {
  serverId: string;
  client: PluginRpcClient;
}

export function createPluginHosts(
  daemon: Pick<ReturnType<typeof createDaemonStore>, "getClientForHost" | "hostPool">,
  primaryHostId: Accessor<string | null>,
) {
  return createMemo<PluginHost[]>(() => {
    const selfId = primaryHostId();
    const self = daemon.getClientForHost(selfId);
    return [
      ...(self && selfId ? [{ serverId: selfId, client: self.admin }] : []),
      ...daemon.hostPool
        .connectedChannels()
        .map((channel) => ({ serverId: channel.hostId, client: channel.client.admin })),
    ];
  });
}
