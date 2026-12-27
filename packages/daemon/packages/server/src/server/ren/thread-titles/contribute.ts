import type { PluginServerContext } from "@ren/plugin/server";
import {
  generateThreadTitle,
  HELPER_TIMEOUT_MS,
  LOG_PREFIX,
  shouldTitle,
} from "./title-generator.js";
import type { LimitSkips } from "../warm-helper/limits.js";
import { createThreadTasks } from "../warm-helper/thread-tasks.js";
import { createWarmHelper } from "../warm-helper/warm-helper.js";

const HELPER_MAX_USES = 15;

interface ThreadTitlesHost {
  renameThread(threadId: string, title: string): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
}

export function createThreadTitles(host: ThreadTitlesHost, limits?: LimitSkips) {
  return (server: PluginServerContext) => {
    const warmHelper = createWarmHelper({
      logPrefix: LOG_PREFIX,
      timeoutMs: HELPER_TIMEOUT_MS,
      maxUses: HELPER_MAX_USES,
      deleteThread: (threadId) => host.deleteThread(threadId),
      ...(limits !== undefined ? { limits } : {}),
    });
    const tasks = createThreadTasks(server, LOG_PREFIX);

    const removeTurnHook = server.addHook(
      "agent.turn.before",
      async ({ agent, turnId }, { ren }) => {
        if (!shouldTitle(agent)) return;
        tasks.run(agent.id, (signal) =>
          generateThreadTitle(agent, turnId, ren, signal, warmHelper, (threadId, title) =>
            host.renameThread(threadId, title),
          ),
        );
      },
    );

    return () => {
      removeTurnHook();
      tasks.dispose();
      return warmHelper.dispose();
    };
  };
}
