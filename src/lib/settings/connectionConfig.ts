import { createEffect, untrack } from "solid-js";
import type { DaemonStore } from "../daemon/daemon";
import {
  getHostConfigStore,
  primaryHostConfigStore,
  setPrimaryHostConfigStore,
} from "../daemon/hostConfigStore";
import type { InstructionsStore } from "./instructionsStore";

export function createConnectionConfigSync(options: {
  daemon: Pick<DaemonStore, "connState" | "getClientForHost">;
  instructions: Pick<InstructionsStore, "reload">;
}): void {
  const { daemon, instructions } = options;
  createEffect(
    () => ({
      client: daemon.getClientForHost(null),
      connState: daemon.connState(),
    }),
    ({ client, connState }) => {
      if (client && connState === "reconnecting") {
        const store = getHostConfigStore(client);
        store.cancelPending();
        if (untrack(primaryHostConfigStore) !== store) setPrimaryHostConfigStore(store);
        return undefined;
      }
      if (!client || connState !== "connected") {
        untrack(primaryHostConfigStore)?.clear();
        setPrimaryHostConfigStore(null);
        return undefined;
      }
      const store = getHostConfigStore(client);
      setPrimaryHostConfigStore(store);
      void untrack(instructions.reload);
      void store.refresh().catch(() => {});
      return () => {
        store.cancelPending();
      };
    },
  );
}
