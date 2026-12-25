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
  let reconnecting: Promise<void> | null = null;
  return onWake(() => {
    if (daemon.connState() === "error") {
      if (reconnecting) return;
      const attempt = daemon
        .connect()
        .catch(() => {})
        .finally(() => {
          if (reconnecting === attempt) reconnecting = null;
        });
      reconnecting = attempt;
      return;
    }
    daemon.verifyConnection();
  });
}
