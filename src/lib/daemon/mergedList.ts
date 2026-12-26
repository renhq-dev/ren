import type { Accessor } from "solid-js";
import type { PeerChannel } from "./hostPool";
import type { HostId } from "./hostRef";

interface MergedListDeps<T> {
  local: Accessor<T[]>;
  peers: Accessor<readonly PeerChannel[]>;
  peerItems: (peer: PeerChannel) => T[];
  primaryHostId: () => HostId | null;
  scope: (item: T, hostId: HostId, primaryHostId: HostId | null) => T;
  sort?: (items: T[]) => T[];
}

export function createMergedList<T extends object>(deps: MergedListDeps<T>) {
  const scopedCache = new WeakMap<T, { key: string; value: T }>();
  let last: {
    local: T[];
    primaryId: HostId | null;
    peers: { hostId: HostId; items: T[] }[];
    result: T[];
  } | null = null;

  const scopeItem = (item: T, hostId: HostId, primaryId: HostId | null): T => {
    const key = `${hostId}\0${primaryId ?? ""}`;
    const hit = scopedCache.get(item);
    if (hit?.key === key) return hit.value;
    const value = deps.scope(item, hostId, primaryId);
    scopedCache.set(item, { key, value });
    return value;
  };

  const items = (): T[] => {
    const local = deps.local();
    const channels = deps.peers();
    if (channels.length === 0 && !deps.sort) return local;
    const primaryId = deps.primaryHostId();
    const peers = channels.map((peer) => ({ hostId: peer.hostId, items: deps.peerItems(peer) }));
    const previous = last;
    if (
      previous?.local === local &&
      previous.primaryId === primaryId &&
      previous.peers.length === peers.length &&
      previous.peers.every((p, i) => {
        const peer = peers[i];
        return peer !== undefined && p.hostId === peer.hostId && p.items === peer.items;
      })
    ) {
      return previous.result;
    }
    const merged =
      peers.length === 0
        ? local
        : [
            ...local,
            ...peers.flatMap((peer) =>
              peer.items.map((item) => scopeItem(item, peer.hostId, primaryId)),
            ),
          ];
    const result = deps.sort ? deps.sort(merged) : merged;
    last = { local, primaryId, peers, result };
    return result;
  };

  return { items, scopeItem };
}
