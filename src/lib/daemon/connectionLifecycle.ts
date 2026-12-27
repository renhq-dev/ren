import { onCleanup, onMount } from "solid-js";
import { onWake } from "../platform/wake";
import type { DaemonStore } from "./daemon";
import { recoverOnWake } from "./wakeRecovery";

interface ConnectionLifecycleOptions {
  daemon: Pick<DaemonStore, "connect" | "connState" | "verifyConnection" | "dispose">;
  disposables: readonly { dispose: () => void }[];
}

export function createConnectionLifecycle(options: ConnectionLifecycleOptions): void {
  const { daemon, disposables } = options;
  onMount(() => {
    void daemon.connect();
    const stopRecovering = recoverOnWake({ onWake, daemon });

    onCleanup(() => {
      stopRecovering();
      daemon.dispose();
      for (const store of disposables) store.dispose();
    });
  });
}
