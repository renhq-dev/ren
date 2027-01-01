import type { PluginServerContext } from "@ren/plugin/server";
import { PromptPredictionsEventSchema } from "@ren/protocol/ren/prompt-predictions-schemas";
import { handleStateSubscription } from "../rpc.js";
import { z } from "zod";
import { generatePromptPredictions, LOG_PREFIX, shouldPredictHook } from "./predictor.js";
import type { LimitSkips } from "../warm-helper/limits.js";
import { createThreadTasks } from "../warm-helper/thread-tasks.js";
import { createWarmHelper } from "../warm-helper/warm-helper.js";
import { createPredictionStore, defaultPredictionsFile } from "./store.js";

interface PromptPredictionsHost {
  deleteThread(threadId: string): Promise<void>;
}

const HELPER_TIMEOUT_MS = 20_000;
const HELPER_MAX_USES = 5;

export function createPromptPredictions(host: PromptPredictionsHost, limits?: LimitSkips) {
  return (server: PluginServerContext) => {
    const warmHelper = createWarmHelper({
      logPrefix: LOG_PREFIX,
      timeoutMs: HELPER_TIMEOUT_MS,
      maxUses: HELPER_MAX_USES,
      deleteThread: (threadId) => host.deleteThread(threadId),
      ...(limits !== undefined ? { limits } : {}),
    });
    const store = createPredictionStore(defaultPredictionsFile());
    const tasks = createThreadTasks(server, LOG_PREFIX);

    const removeBeforeHook = server.addHook("agent.turn.before", async ({ agent }) => {
      if (agent.background) return;
      tasks.cancel(agent.id);
    });

    const removeAfterHook = server.addHook(
      "agent.turn.after",
      async ({ agent, turnId, outcome }, { ren }) => {
        if (!shouldPredictHook(agent, outcome)) return;
        tasks.cancel(agent.id);
        tasks.run(agent.id, (signal) =>
          generatePromptPredictions(agent, turnId, ren, warmHelper, store, signal),
        );
      },
    );

    handleStateSubscription(server, z.object({}), PromptPredictionsEventSchema, (_input, push) =>
      store.subscribe(push),
    );

    return () => {
      removeBeforeHook();
      removeAfterHook();
      tasks.dispose();
      return warmHelper.dispose();
    };
  };
}
