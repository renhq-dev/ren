import { DaemonRpcError, type DaemonClient } from "@ren/client/internal/daemon-client";
import { isRecord } from "@ren/protocol/ren/records";
import type { PR_WATCH_PLUGIN_ID, WatchSnapshot } from "@ren/protocol/ren/pr-watch";
import type { SWARM_PLUGIN_ID, SwarmStateEvent } from "@ren/protocol/ren/swarm";
import type { WORKFLOWS_PLUGIN_ID, WorkflowSnapshot } from "@ren/protocol/ren/workflows";
import type {
  PROMPT_PREDICTIONS_PLUGIN_ID,
  PromptPredictionsEvent,
} from "@ren/protocol/ren/prompt-predictions";
import type { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import type { INSTRUCTIONS_PLUGIN_ID, InstructionsFile } from "@ren/protocol/ren/instructions";
import { subscribeWithRenewal } from "./subscriptionRenewal";

export type PluginRpcClient = Pick<
  DaemonClient,
  "invokePluginRpc" | "observePluginRpc" | "subscribeConnectionStatus"
>;

export function isDaemonRejection(err: unknown): boolean {
  return err instanceof DaemonRpcError;
}

const RETRY_MS = [5_000, 15_000, 60_000];

export interface PluginEvents {
  [PR_WATCH_PLUGIN_ID]: WatchSnapshot;
  [SWARM_PLUGIN_ID]: SwarmStateEvent;
  [WORKFLOWS_PLUGIN_ID]: WorkflowSnapshot;
  [PROMPT_PREDICTIONS_PLUGIN_ID]: PromptPredictionsEvent;
  [SIDEBAR_PLUGIN_ID]: unknown;
  [INSTRUCTIONS_PLUGIN_ID]: InstructionsFile;
}

function isPluginEvent<P extends keyof PluginEvents>(
  plugin: P,
  event: unknown,
): event is PluginEvents[P] {
  switch (plugin) {
    case "ren-sidebar":
      return true;
    case "ren-instructions":
      return (
        isRecord(event) &&
        isRecord(event.harnesses) &&
        isRecord(event.families) &&
        isRecord(event.models)
      );
    case "ren-pr-watch":
      return isRecord(event) && Array.isArray(event.watches);
    case "ren-swarm":
      return (
        isRecord(event) &&
        (Array.isArray(event.runs) ||
          (event.type === "upsert" && isRecord(event.run)) ||
          (event.type === "delete" && Array.isArray(event.runIds)))
      );
    case "ren-workflows":
      return isRecord(event) && Array.isArray(event.runs);
    case "ren-prompt-predictions":
      return (
        isRecord(event) &&
        ((event.type === "snapshot" && isRecord(event.entries)) ||
          (event.type === "update" && isRecord(event.changes)))
      );
  }
}

export function subscribePlugin<P extends keyof PluginEvents>(
  client: PluginRpcClient,
  pluginId: P,
  handlers: {
    onStart?: () => void;
    onEvent: (event: PluginEvents[P]) => void;
    onUnavailable?: () => void;
  },
): () => void {
  return subscribeWithRenewal(
    client,
    (lost, _renewed, resetBackoff) => {
      handlers.onStart?.();
      let active = true;
      let sub: ReturnType<PluginRpcClient["observePluginRpc"]>;
      try {
        sub = client.observePluginRpc(pluginId, "state", {});
      } catch {
        lost();
        return () => {};
      }
      const fail = () => {
        if (!active) return;
        active = false;
        lost();
      };
      const stop = sub.subscribe({
        snapshot: () => undefined,
        update: (message) => {
          if (!active) return;
          if (message.type === "plugin.rpc.event") {
            resetBackoff();
            const { event } = message.payload;
            if (isPluginEvent(pluginId, event)) handlers.onEvent(event);
          } else if (message.type === "plugin.rpc.closed") {
            fail();
          }
        },
        error: fail,
      });
      sub.ready.catch(fail);
      return () => {
        active = false;
        stop();
        void sub.release().catch(() => undefined);
      };
    },
    {
      retryDelaysMs: RETRY_MS,
      ...(handlers.onUnavailable ? { onLost: handlers.onUnavailable } : {}),
    },
  );
}
