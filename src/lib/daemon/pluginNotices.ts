import type { RenApi } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { reportActionFailure } from "../actionFailure";
import { subscribeScopedEvent } from "./clientSubscriptions";
import { subscribeWithRenewal } from "./subscriptionRenewal";

const firstLine = (text: string) => text.trim().split("\n", 1)[0];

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
