import type { PluginServerContext } from "@ren/plugin/server";
import { THREAD_TITLES_PLUGIN_ID } from "@ren/protocol/ren/auto-model";
import { handleAutoRpc } from "../auto-rpc.js";
import {
  generateThreadTitle,
  HELPER_TIMEOUT_MS,
  LOG_PREFIX,
  shouldTitle,
} from "./title-generator.js";
import { findCuratedFallbacks } from "../warm-helper/curated-models.js";
import { createWarmHelper } from "../warm-helper/warm-helper.js";

const HELPER_MAX_USES = 15;

interface ThreadTitlesHost {
  renameThread(threadId: string, title: string): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
}

export function createThreadTitles(host: ThreadTitlesHost) {
  return (server: PluginServerContext) => {
    const warmHelper = createWarmHelper({
      logPrefix: LOG_PREFIX,
      timeoutMs: HELPER_TIMEOUT_MS,
      maxUses: HELPER_MAX_USES,
      deleteThread: (threadId) => host.deleteThread(threadId),
    });
    const inFlight = new Map<string, AbortController>();

    const removeTurnHook = server.addHook(
      "agent.turn.before",
      async ({ agent, turnId }, { ren }) => {
        if (!shouldTitle(agent) || inFlight.has(agent.id)) return;

        const controller = new AbortController();
        inFlight.set(agent.id, controller);

        void generateThreadTitle(
          agent,
          turnId,
          ren,
          controller.signal,
          warmHelper,
          (threadId, title) => host.renameThread(threadId, title),
        )
          .catch((error: unknown) => {
            if (!controller.signal.aborted) {
              console.error(`${LOG_PREFIX} Failed for thread ${agent.id}:`, error);
            }
          })
          .finally(() => {
            if (inFlight.get(agent.id) === controller) inFlight.delete(agent.id);
          });
      },
    );

    const stopTitling = async ({ agent }: { agent: { id: string } }) => {
      inFlight.get(agent.id)?.abort();
      inFlight.delete(agent.id);
    };
    const removeCloseHook = server.addHook("agent.close.after", stopTitling);
    const removeArchiveHook = server.addHook("agent.archive.after", stopTitling);

    handleAutoRpc(server, THREAD_TITLES_PLUGIN_ID, warmHelper, findCuratedFallbacks);

    return () => {
      removeTurnHook();
      removeCloseHook();
      removeArchiveHook();
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      return warmHelper.dispose();
    };
  };
}
