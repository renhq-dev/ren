import type { RenDaemonClient } from "../daemon/daemon";
import { loadServerMode } from "../daemon/reachability";
import { getSystemStore } from "./systemStore";

export const warm = (client: RenDaemonClient) => {
  void loadServerMode();
  return getSystemStore(client).open();
};

export const prime = (client: RenDaemonClient) => {
  const store = getSystemStore(client);
  if (!store.loaded()) void store.load();
};
