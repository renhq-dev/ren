import type { WakeSource } from "../platform/wake";
import type { DaemonConnState } from "./daemon";

export function recoverOnWake(options: {
  onWake: WakeSource;
  daemon: {
    connState: () => DaemonConnState;
    connect: () => Promise<void>;
    verifyConnection: () => void;
  };
}): () => void {
  const { onWake, daemon } = options;
  return onWake(() => {
    if (daemon.connState() === "error") void daemon.connect();
    else daemon.verifyConnection();
  });
}
