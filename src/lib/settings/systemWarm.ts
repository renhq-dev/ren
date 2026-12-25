import type { RenDaemonClient } from "../daemon/daemon";
import { loadServerMode } from "../daemon/reachability";
import { getRemoteAccessStore } from "../platform/remoteAccessStore";
import { getSystemStore } from "./systemStore";

export const warm = (client: RenDaemonClient) => {
  void loadServerMode();
  const stopSystem = getSystemStore(client).open();
  const stopRemoteAccess = getRemoteAccessStore().open();
  return () => {
    stopSystem();
    stopRemoteAccess();
  };
};

export const prime = (client: RenDaemonClient) => {
  const store = getSystemStore(client);
  if (!store.loaded()) void store.load({ reuseConfig: true });
};
