import { defineSubscription } from "@ren/plugin";
import type { PluginServerContext } from "@ren/plugin/server";
import { PROMPT_PREDICTIONS_PLUGIN_ID } from "@ren/protocol/ren/prompt-predictions";
import { z } from "zod";
import { generatePromptPredictions, LOG_PREFIX, shouldPredictHook } from "./predictor.js";
import { handleAutoRpc } from "../auto-rpc.js";
import { findCuratedFallbacks } from "../warm-helper/curated-models.js";
import { createWarmHelper } from "../warm-helper/warm-helper.js";
import { createPredictionStore, defaultPredictionsFile } from "./store.js";

interface PromptPredictionsHost {
  deleteThread(threadId: string): Promise<void>;
}

const HELPER_TIMEOUT_MS = 20_000;
const HELPER_MAX_USES = 5;

const stateSubscription = defineSubscription({
  name: "state",
  input: z.object({}),
  event: z.unknown(),
});

export function createPromptPredictions(host: PromptPredictionsHost) {
  return (server: PluginServerContext) => {
    const warmHelper = createWarmHelper({
      logPrefix: LOG_PREFIX,
      timeoutMs: HELPER_TIMEOUT_MS,
      maxUses: HELPER_MAX_USES,
      deleteThread: (threadId) => host.deleteThread(threadId),
    });
    const store = createPredictionStore(defaultPredictionsFile());
    const generations = new Map<string, number>();
    const inFlight = new Map<string, AbortController>();

    const bump = (threadId: string): number => {
      const next = (generations.get(threadId) ?? 0) + 1;
      generations.set(threadId, next);
      const prev = inFlight.get(threadId);
      if (prev) {
        prev.abort();
        inFlight.delete(threadId);
      }
      return next;
    };

    const removeBeforeHook = server.addHook("agent.turn.before", async ({ agent }) => {
      if (agent.background) return;
      bump(agent.id);
    });

    const removeAfterHook = server.addHook(
      "agent.turn.after",
      async ({ agent, turnId, outcome }, { ren }) => {
        if (!shouldPredictHook(agent, outcome)) return;

        const gen = bump(agent.id);
        const controller = new AbortController();
        inFlight.set(agent.id, controller);

        void generatePromptPredictions(
          agent,
          turnId,
          ren,
          warmHelper,
          store,
          controller.signal,
          () => controller.signal.aborted || generations.get(agent.id) !== gen,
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

    handleAutoRpc(server, PROMPT_PREDICTIONS_PLUGIN_ID, warmHelper, findCuratedFallbacks);

    server.handle(stateSubscription, async (_input, ctx) =>
      store.subscribe((changes) => void ctx.push(changes).catch(() => undefined)),
    );

    return () => {
      removeBeforeHook();
      removeAfterHook();
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      generations.clear();
      return warmHelper.dispose();
    };
  };
}
