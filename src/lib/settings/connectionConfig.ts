import { createEffect, onCleanup, untrack } from "solid-js";
import type { createDaemonStore } from "../daemon/daemon";
import {
  getHostConfigStore,
  primaryHostConfigStore,
  setPrimaryHostConfigStore,
} from "../daemon/hostConfigStore";
import type { InstructionsStore } from "./instructionsStore";

export function createConnectionConfigSync(options: {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    "connState" | "getClient" | "getClientForHost"
  >;
  instructions: Pick<InstructionsStore, "reload">;
}): void {
  const { daemon, instructions } = options;
  createEffect(() => {
    const client = daemon.getClientForHost(null) ?? daemon.getClient();
    const connState = daemon.connState();
    if (client && connState === "reconnecting") {
      const store = getHostConfigStore(client);
      store.cancelPending();
      if (untrack(primaryHostConfigStore) !== store) setPrimaryHostConfigStore(store);
      return;
    }
    if (!client || connState !== "connected") {
      untrack(primaryHostConfigStore)?.clear();
      setPrimaryHostConfigStore(null);
      return;
    }
    const store = getHostConfigStore(client);
    setPrimaryHostConfigStore(store);
    void untrack(instructions.reload);
    void store.refresh().catch(() => {});
    onCleanup(() => {
      store.cancelPending();
    });
  });
  onCleanup(() => {
    setPrimaryHostConfigStore(null);
  });
}
