import type { RenApi } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { reportActionFailure } from "../actionFailure";
import { firstLine } from "../timeline/daemonTools";
import { subscribeScopedEvent } from "./client";
import { subscribeWithRenewal } from "./subscriptionRenewal";

export function observePluginNotices(
  daemon: Pick<DaemonClient, "subscribeConnectionStatus">,
  api: RenApi,
): () => void {
  return subscribeWithRenewal(
    daemon,
    (lost) =>
      subscribeScopedEvent(
        api,
        "plugin.notification",
        (msg) => {
          if (msg.type !== "plugin.notification") return;
          const { title, body } = msg.payload;
          reportActionFailure([title, firstLine(body)].filter(Boolean).join(". "));
        },
        lost,
      ).release,
  );
}
