import { createMemo, createRoot, getOwner, onCleanup, runWithOwner } from "solid-js";
import type { DaemonStore } from "../daemon/daemon";
import type { HostId, HostIdInput } from "../daemon/hostRef";
import type { PluginHosts } from "../daemon/pluginHosts";
import { createPrimaryCatalog } from "../harnesses/hostCatalog";
import { createHostSelector, createHostState, type HostScopeDaemon } from "../harnesses/hostScope";
import { createSidebarStore, createSyncedSidebar } from "../sidebar/sidebarStore";

type RegistryDaemon = HostScopeDaemon &
  Pick<DaemonStore, "primaryHostId" | "remoteHostId" | "getClient">;

export function createHostRegistry(
  daemon: RegistryDaemon,
  harnessCatalog = createPrimaryCatalog(daemon.getClient),
) {
  const pool = daemon.hostPool;
  const { owner, dispose } = createRoot((dispose) => ({ owner: getOwner(), dispose }));
  onCleanup(dispose);
  const primary = createHostState(daemon, null, harnessCatalog);
  const createPeer = (id: HostId) => {
    const host = createHostState(daemon, id, harnessCatalog);
    const sidebarSync = createMemo(() => {
      const client = host.pluginClient();
      return client ? createSyncedSidebar(() => client) : null;
    });
    return { ...host, sidebarSync };
  };
  const peers = new Map<HostId, ReturnType<typeof createPeer>>();
  const peer = (id: HostId) => {
    let host = peers.get(id);
    if (!host) {
      host = runWithOwner(owner, () => createPeer(id));
      peers.set(id, host);
    }
    return host;
  };
  const connectedPeers = createMemo(() =>
    pool.connectedChannels().map(({ hostId }) => peer(hostId)),
  );
  const sidebar = createSidebarStore(primary.pluginClient, (id) => {
    const store = connectedPeers()
      .find((host) => host.id === id)
      ?.sidebarSync();
    return store?.initialSettled() ? store : null;
  });
  const self = { ...primary, sidebarSync: () => sidebar };
  const get = (input: HostIdInput | null) => {
    const id = daemon.remoteHostId(input);
    return id ? peer(id) : self;
  };
  const select = createHostSelector(daemon, get);
  const hosts = createMemo(() =>
    [self, ...connectedPeers()].flatMap((host) => {
      const serverId = host.id ?? daemon.primaryHostId();
      const client = host.pluginClient();
      return serverId && client ? [{ serverId, client }] : [];
    }),
  );
  const pluginHosts: PluginHosts = {
    hosts,
    primaryHostId: daemon.primaryHostId,
    registeredPeers: () =>
      pool
        .hosts()
        .flatMap((host) =>
          host.enabled && host.status !== "disabled" && host.serverId ? [host.serverId] : [],
        ),
    connected: () => daemon.connState() === "connected",
  };
  const usage = {
    getClient: primary.client,
    clientEpoch: primary.epoch,
    connState: daemon.connState,
    getPeers: () =>
      connectedPeers().flatMap((host) => {
        const client = host.client();
        return host.id && client
          ? [
              {
                serverId: host.id,
                get hostLabel() {
                  return pool.hostLabelFor(host.id);
                },
                client,
              },
            ]
          : [];
      }),
    isPeerExpected: pool.isPeerExpected,
  };
  return { get, select, sidebar, pluginHosts, harnessCatalog, usage };
}
